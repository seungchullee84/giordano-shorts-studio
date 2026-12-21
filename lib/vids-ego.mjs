import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {findEgoBrowserExe, isFlatlayProductOnlyImage, prepareMultiAngleStartFrame} from './flow-multi-angle.mjs';
import {classifyGarmentCategory} from './flow-engine.mjs';

let activeVidsChild = null;
let vidsCancelRequested = false;

export const VIDS_CREATE_URL = 'https://vids.google.com/create';
export const DEFAULT_VIDS_DURATION_SEC = 10;

export function cancelActiveEgoVids() {
  vidsCancelRequested = true;
  if (activeVidsChild && !activeVidsChild.killed) {
    const pid = activeVidsChild.pid;
    try { activeVidsChild.kill('SIGTERM'); } catch {}
    if (process.platform === 'win32' && pid) {
      try { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], {windowsHide: true}, () => {}); } catch {}
    }
    return true;
  }
  return false;
}

async function sampleStudioEdgeColor(srcPath) {
  try {
    const {data, info} = await sharp(srcPath)
      .rotate()
      .resize(24, 24, {fit: 'fill'})
      .removeAlpha()
      .raw()
      .toBuffer({resolveWithObject: true});
    const pts = [0, info.width - 1, (info.height - 1) * info.width, info.width * info.height - 1];
    let r = 0, g = 0, b = 0;
    for (const p of pts) {
      r += data[p * 3];
      g += data[p * 3 + 1];
      b += data[p * 3 + 2];
    }
    return {r: Math.round(r / pts.length), g: Math.round(g / pts.length), b: Math.round(b / pts.length), alpha: 1};
  } catch {
    return {r: 242, g: 241, b: 238, alpha: 1};
  }
}

/**
 * 홍보 상품 전체가 한눈에 편하고 선명하게 들어오도록 9:16 무손상 시작 프레임을 생성한다.
 * - 절대 원칙: 모델 얼굴 비주얼 중심 구도 금지 + 과도한 클로즈업 금지 + 옷 원본 변형 0%.
 * - 기존 extendWith:'copy'의 가장자리 픽셀 늘어짐(영상 하단 일그러짐 유발)을 완전히 제거하고,
 *   원본 스튜디오 모서리 배경색을 샘플링해 깨끗한 단색으로 자연스럽게 확장한다.
 */
export async function prepareGarmentHeroStartFrame(srcPath, outPath, garmentCategory = 'top') {
  const WIDTH = 1080;
  const HEIGHT = 1920;
  const meta = await sharp(srcPath).rotate().metadata();
  const w = meta.width || 0;
  const h = meta.height || 0;
  const edgeBg = await sampleStudioEdgeColor(srcPath);

  if (w >= 420 && h >= 540) {
    // 상·하의 모두 원본을 칼로 자른 단면 위에 빈 패딩을 올리면 수평 절단선이 생기므로,
    // 원본 프레임(topCrop=0, bottomCrop=0)을 가로 1080 풀폭으로 100% 무손상 유지하고
    // 상·하단 부족한 여백만 원본 최상단/최하단 스튜디오 스트립 + 48px 소프트 알파 페더링으로 이음새 없이 확장한다.
    const resized = await sharp(srcPath)
      .rotate()
      .resize({width: WIDTH, height: Math.round(HEIGHT * 0.86), fit: 'inside', withoutEnlargement: false})
      .ensureAlpha()
      .toBuffer({resolveWithObject: true});

    const fgW = resized.info.width;
    const fgH = resized.info.height;
    const topRatio = garmentCategory === 'bottom' ? 0.30 : 0.42;
    const padTop = Math.floor(Math.max(0, HEIGHT - fgH) * topRatio);
    const padBottom = Math.max(0, HEIGHT - fgH - padTop);
    const padLeft = Math.floor(Math.max(0, WIDTH - fgW) / 2);

    const stripH = Math.max(8, Math.min(28, Math.round(h * 0.03)));
    const featherPx = Math.min(52, Math.floor(fgH * 0.06));
    const [topStrip, botStrip] = await Promise.all([
      sharp(srcPath).rotate().extract({left: 0, top: 0, width: w, height: stripH})
        .resize(WIDTH, Math.max(1, padTop + featherPx + 12), {fit: 'fill'}).blur(18).toBuffer(),
      sharp(srcPath).rotate().extract({left: 0, top: Math.max(0, h - stripH), width: w, height: stripH})
        .resize(WIDTH, Math.max(1, padBottom + featherPx + 12), {fit: 'fill'}).blur(18).toBuffer(),
    ]);

    const maskSvg = Buffer.from(`
      <svg width="${fgW}" height="${fgH}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="vmask" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="white" stop-opacity="${padTop > 0 ? '0' : '1'}"/>
            <stop offset="${((featherPx / fgH) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="${(100 - (featherPx / fgH) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="100%" stop-color="white" stop-opacity="${padBottom > 0 ? '0' : '1'}"/>
          </linearGradient>
        </defs>
        <rect width="${fgW}" height="${fgH}" fill="url(#vmask)"/>
      </svg>
    `);
    const featheredFg = await sharp(resized.data)
      .composite([{input: maskSvg, blend: 'dest-in'}])
      .png()
      .toBuffer();

    const baseCanvas = await sharp({
      create: {width: WIDTH, height: HEIGHT, channels: 3, background: edgeBg},
    }).png().toBuffer();

    const botTop = Math.max(0, padTop + fgH - featherPx - 12);
    await sharp(baseCanvas)
      .composite([
        {input: topStrip, left: 0, top: 0},
        {input: botStrip, left: 0, top: botTop},
        {input: featheredFg, left: padLeft, top: padTop},
      ])
      .jpeg({quality: 96})
      .toFile(outPath);
    return outPath;
  }

  return await prepareMultiAngleStartFrame(srcPath, outPath);
}

/**
 * 의류 구분별 6종씩 (총 18종) [자연 1~2스텝 워킹·최대 45° 룩북 포즈 + 본격 시네마 카메라 기법] 황금 밸런스 프리셋.
 * - 모델: 세련된 한국 패션 모델의 자연스러운 1~2스텝 워킹, 최대 45° 숄더/스탠스 턴, 활기찬 룩북 포즈 전환!
 * - 카메라: 스피드 램프 크래시 줌, 85mm 래크 포커스, 로우 크레인 라이즈, 더치 틸트 롤, 래터럴 트럭-인 브레이크, 로우 슬라이더 등 18종!
 * - 절대 철칙: 옷이 주인공(클로즈업 시 얼굴 잘림 OK), 금지어는 핵심 3개(로봇 걸음·180° 뒤돌기·원본 변형 금지)로 슬림화!
 */
export const VIDS_MOTION_PRESETS = {
  top: [
    {
      id: 'top-step-angle',
      label: '스피드 램프 크래시 줌 & 45° 숄더 턴',
      direction:
        '[0-2.2s] Start medium-wide as the model takes one effortless confident half-step forward and angles the shoulders stylishly 40 degrees while the camera punches briskly into a crisp chest-and-neckline close-up (face cropped out); [2.2-5.4s] decelerate into a silky 30-degree studio orbit as the model smoothly shifts to a 45-degree opposite editorial pose; [5.4-8.0s] pull back swiftly to full-top wide framing.',
    },
    {
      id: 'top-stretch-ease',
      label: '85mm 래크 포커스 & 포물선 크레인 포즈',
      direction:
        '[0-2.5s] Open with an 85mm cinema lens shallow-DOF rack focus pulling from the sleeve edge onto the razor-sharp center knit texture (head cropped out) as the model shifts shoulders with lively natural rhythm; [2.5-5.6s] swoop outward along a graceful parabolic crane arc while the model steps lightly into a confident 45-degree lookbook stance; [5.6-8.0s] glide smoothly across the front silhouette.',
    },
    {
      id: 'top-hem-touch',
      label: '로우 앵글 크레인 라이즈 & 45° 룩북 턴',
      direction:
        '[0-2.8s] Begin at a sleek low pedestal angle near the hem and ascend smoothly on a vertical crane across the top torso as the model takes a light graceful fashion step and turns 40 degrees showing shoulder-to-hem drape; [2.8-5.5s] tilt into a crisp high-angle shoulder showcase as the model transitions naturally to the opposite 35-degree stance; [5.5-8.0s] glide back to eye-level wide framing.',
    },
    {
      id: 'top-runway-stop',
      label: '더치 틸트 룩북 & 런웨이 스텝 브레이크',
      direction:
        '[0-2.6s] Enter with a stylish 9-degree Dutch tilt tracking laterally while the model takes two smooth relaxed runway steps with natural arm rhythm; [2.6-5.4s] rotate smoothly back to razor-level horizon as the model stops cleanly and pivots 45 degrees into a crisp editorial lookbook pose (closeup focus on top fit); [5.4-8.0s] finish with a sweeping 30-degree front gimbal orbit.',
    },
    {
      id: 'top-arc-showcase',
      label: '래터럴 트럭-인 브레이크 & 45° 핏 전환',
      direction:
        '[0-2.4s] Execute a brisk lateral slider truck-in from the right side with studio parallax, braking smoothly onto the centered top as the model takes a confident step and turns 45 degrees; [2.4-5.4s] push smoothly inward on a cinema dolly highlighting knit weave and clean shoulder drape (head cropped out); [5.4-8.0s] float diagonally back out into wide lookbook framing.',
    },
    {
      id: 'top-casual-sway',
      label: '2단 비트 펀치 줌 & 활기찬 스텝-턴',
      direction:
        '[0-2.2s] Open wide as the model takes a lively relaxed step and shifts weight cleanly, hitting beat-1 medium framing; [2.2-4.8s] hit beat-2 sharp torso close-up gliding across the neckline and fabric grain as the model pivots stylishly 40 degrees (face out of frame); [4.8-8.0s] sweep out along a diagonal floating gimbal arc showing the complete top silhouette.',
    },
  ],
  outer: [
    {
      id: 'outer-runway-step',
      label: '로우 크레인 라이즈 & 런웨이 45° 턴',
      direction:
        '[0-2.8s] Start at a bold low hero perspective ascending on a vertical studio crane as the model takes one confident effortless runway step and pivots 45 degrees letting the outerwear drape swing subtly; [2.8-5.8s] sweep into a 35-degree parabolic orbit highlighting shoulder volume and lapel lines (face cropped out); [5.8-8.0s] glide outward into commanding full-outerwear wide framing.',
    },
    {
      id: 'outer-lapel-adjust',
      label: '85mm 래크 포커스 & 스피드 램프 풀백',
      direction:
        '[0-2.4s] Open tight with an 85mm cinema rack-focus pull from the lapel edge onto the sharp quilting, seams, and fabric grain (head out of frame) as the model turns shoulders 35 degrees naturally; [2.4-5.4s] execute a dramatic speed-ramp pull-back revealing full collar-to-hem length as the model steps smoothly into a 45-degree editorial pose; [5.4-8.0s] track sideways with rich depth.',
    },
    {
      id: 'outer-pocket-motion',
      label: '더치 앵글 매거진 롤 & 45° 스탠스',
      direction:
        '[0-2.6s] Glide in with an edgy 8-degree Dutch angle roll moving diagonally across the structured outerwear as the model takes a relaxed fashion step and turns 40 degrees with lively poise; [2.6-5.5s] level the horizon smoothly while sweeping vertically from collar down to hem; [5.5-8.0s] pull back cleanly into crisp wide lookbook framing.',
    },
    {
      id: 'outer-light-swing',
      label: '래터럴 슬라이더 브레이크 & 45° 숄더 스윙',
      direction:
        '[0-2.5s] Track swiftly sideways on a studio slider from left to right braking crisply onto center framing as the model steps lightly and rotates 45 degrees showing lightweight outerwear mobility; [2.5-5.5s] push smoothly into a medium fabric detail angle (face cropped out); [5.5-8.0s] orbit 30 degrees cleanly back to wide view.',
    },
    {
      id: 'outer-studio-arc',
      label: '하이 앵글 숄더 스윕 → 아이레벨 포즈',
      direction:
        '[0-2.8s] Open from a sleek 16-degree elevated high angle swooping across the collar, shoulders, and sleeve volume as the model shifts smoothly into a 45-degree pose; [2.8-5.6s] descend gracefully along a curved jib path down to eye-level as the model takes a relaxed half-step forward; [5.6-8.0s] finish with a smooth cinema dolly-in.',
    },
    {
      id: 'outer-walk-pause',
      label: '2단 비트 크래시 줌 & 런웨이 스텝 스톱',
      direction:
        '[0-2.4s] Start wide as the model takes two smooth effortless fashion steps and pauses in a confident 40-degree stance; [2.4-5.2s] punch briskly inward on a 2-beat rhythm to a sharp fabric-and-closure close-up (face cropped out); [5.2-8.0s] float diagonally outward along a sweeping cinema arc.',
    },
  ],
  bottom: [
    {
      id: 'bottom-runway-walk',
      label: '로우 플로어 슬라이더 & 자연 스텝 45° 턴',
      direction:
        '[0-2.8s] Glide along a low-floor cinema slider near shoe level moving left-to-right as the wearer takes two natural, fluid, unhurried fashion steps showing clean straight trouser drape and effortless knee movement; [2.8-5.8s] rise smoothly on a vertical crane tilting up to the waistband as the wearer stops cleanly and pivots 40 degrees showing crisp front-side leg line; [5.8-8.0s] settle outward into full waistband-to-shoes wide framing.',
    },
    {
      id: 'bottom-knee-flex',
      label: '85mm 원단 래크 포커스 & 스피드 램프 와이드',
      direction:
        '[0-2.4s] Open tight with an 85mm cinema rack-focus pull across the waistband, drawstring, and soft thigh fabric weave as the wearer shifts weight naturally; [2.4-5.4s] execute a dramatic speed-ramp pull-back revealing the full trouser silhouette down to the shoes as the wearer takes one relaxed half-step into a stylish 45-degree stance; [5.4-8.0s] orbit 30 degrees smoothly across the front.',
    },
    {
      id: 'bottom-diagonal-step',
      label: '더치 틸트 롱다리 롤 & 45° 사선 스탠스',
      direction:
        '[0-2.6s] Start with a stylish 8-degree Dutch tilt low editorial angle sweeping upward along the trouser legs as the wearer pivots gracefully 45 degrees left into a dynamic fashion stance; [2.6-5.6s] level smoothly while orbiting along a 35-degree parabolic studio arc as the wearer shifts crisply to a 35-degree right stance; [5.6-8.0s] settle cleanly in full-trouser wide view.',
    },
    {
      id: 'bottom-waist-pocket',
      label: '하이-투-로우 수직 지브 스윕 & 자연 스텝',
      direction:
        '[0-3.0s] Begin slightly elevated focusing on the waistband and thigh fit and descend smoothly on a vertical jib sweep down to the ankles and shoes as the wearer takes one relaxed confident step forward; [3.0-5.8s] truck laterally sideways with sharp parallax as the wearer angles hips 45 degrees naturally; [5.8-8.0s] pull back cleanly to full-trouser wide showcase.',
    },
    {
      id: 'bottom-low-angle-walk',
      label: '래터럴 트럭-인 브레이크 & 2단 펀치 줌',
      direction:
        '[0-2.5s] Track swiftly sideways at low-angle full-trouser framing emphasizing long clean leg proportions while the wearer takes two smooth effortless runway steps and brakes cleanly at center; [2.5-5.3s] hit a sharp 2-beat push-in onto the knee-to-thigh drape as the wearer turns 40 degrees; [5.3-8.0s] glide smoothly back out to complete waistband-to-shoes framing.',
    },
    {
      id: 'bottom-sway-drape',
      label: '대각선 시네마 돌리 & 45° 스탠스 32° 아크',
      direction:
        '[0-2.8s] Float along a sweeping diagonal cinema dolly rising from ankle-left toward waist-right as the wearer steps smoothly into a confident 45-degree lookbook stance letting the trouser fabric drape naturally; [2.8-5.6s] swing cleanly into a 32-degree front studio arc at medium-wide framing; [5.6-8.0s] settle crisp and steady showing full trouser proportions.',
    },
  ],
};

/**
 * 의류 구분에 맞는 Vids 8초 구도를 선택한다.
 * - requestedPreset이 'auto-random'(기본)이면 직전 편에 사용한 구도(lastRandomPreset)를 제외하고 6종 중 자동 랜덤 선택!
 */
export function resolveVidsMotionPreset({garmentCategory = 'top', requestedPreset = 'auto-random', lastRandomPreset = ''} = {}) {
  const cat = ['top', 'outer', 'bottom'].includes(garmentCategory) ? garmentCategory : 'top';
  const list = VIDS_MOTION_PRESETS[cat] || VIDS_MOTION_PRESETS.top;
  const req = String(requestedPreset || 'auto-random').trim();
  if (req && req !== 'auto-random') {
    const exact = list.find(p => p.id === req);
    if (exact) return {...exact, category: cat, isAuto: false};
  }
  const pool = list.filter(p => p.id !== lastRandomPreset);
  const candidates = pool.length ? pool : list;
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  return {...picked, category: cat, isAuto: true};
}

/**
 * 지오다노 홍보 의류를 절대 주인공으로 세우고,
 * 자연스러운 1~2스텝 패션 워킹 + 최대 45° 세련된 룩북 턴 + 18종 본격 시네마 카메라 워크를 결합하는
 * Google Vids 8초 전용 영문 프롬프트 (금지어 핵심 3개로 슬림화해 역동성 극대화).
 */
export function buildVids8sStylePrompt({
  product = {},
  facts = {},
  garmentCategory = 'auto',
  motionPresetId = 'auto-random',
  lastRandomPreset = '',
  customDirection = '',
  durationSec = DEFAULT_VIDS_DURATION_SEC,
} = {}) {
  const dur = Math.max(4, Math.min(12, Math.round(Number(durationSec) || DEFAULT_VIDS_DURATION_SEC)));
  const merged = {...product, ...facts};
  const category = ['top', 'outer', 'bottom'].includes(garmentCategory)
    ? garmentCategory
    : classifyGarmentCategory(merged);

  const preset = resolveVidsMotionPreset({
    garmentCategory: category,
    requestedPreset: motionPresetId,
    lastRandomPreset,
  });

  const frameLockByCategory = {
    bottom:
      'FULL TROUSER VIEW FOCUS (WAISTBAND TO SHOES) — the trousers are the sole hero; NEVER pan up to the model face/head, and cropping the upper body or head out of frame is completely encouraged.',
    outer:
      'OUTERWEAR HERO FOCUS (COLLAR TO HEM) — the jacket/coat is the sole hero; cropping the model face/head out of frame during close-ups is completely encouraged so the garment commands the entire screen.',
    top:
      'TOP GARMENT HERO FOCUS (NECKLINE TO HEM) — the top is the sole hero; cropping the model face/head out of frame during close-ups is completely encouraged so the garment fit and texture command the entire screen.',
  };

  const extra = String(customDirection || '').trim()
    ? ` Additional direction: ${String(customDirection).trim()}.`
    : '';

  return [
    `High-energy Korean fashion brand commercial film (ZARA/COS editorial style), single continuous ${dur}-second shot, 24fps crisp studio lighting, zero scene cuts, dynamic camera and natural fashion model energy.`,
    frameLockByCategory[category] || frameLockByCategory.top,
    `Lively 3-beat choreography across the full ${dur} seconds (opening active step-in -> mid fabric & silhouette showcase -> closing graceful 45-degree editorial turn) combining natural Korean fashion-model poise with bold cinema camera movement from 0.1s: ${preset.direction}`,
    extra,
    'Keep body motion effortlessly graceful and physically realistic: no awkward robotic gait, no 180-degree back turn, no pulling or grabbing the garment.',
    'ABSOLUTE GARMENT INTEGRITY: strictly preserve 100% of the exact original garment color, fabric weave, seams, waistband, drawstring, pockets, buttons, logo, drape, shoes, hands, and clean studio background from the reference photo with zero morphing or distortion.',
    'No text, no subtitles, no watermark, no background music, no dialogue.',
  ].join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 에고라이트(ego-browser nodejs)를 사용해 Google Vids에서
 * 9:16 세로 · Omni · 8초 스타일 움직이는 영상을 무인 자동 생성하고 로컬 MP4로 저장한다.
 */
export async function runVids8sEgoFlow({
  heroImagePath,
  promptEn,
  workDir,
  durationSec = DEFAULT_VIDS_DURATION_SEC,
  garmentCategory = 'top',
  upscale1080p = false,
  liveSnapPath = '',
  onProgress = () => {},
} = {}) {
  vidsCancelRequested = false;
  if (!heroImagePath || !fs.existsSync(heroImagePath)) {
    throw new Error('Google Vids에 투입할 대표 모델 사진이 없습니다.');
  }

  const dur = Math.max(4, Math.min(12, Math.round(Number(durationSec) || DEFAULT_VIDS_DURATION_SEC)));
  await mkdir(workDir, {recursive: true});

  if (await isFlatlayProductOnlyImage(heroImagePath)) {
    throw new Error('선택된 시작 사진이 사람 없는 단품(바닥/누끼) 컷입니다. 실제 모델 착장 사진을 [시작]으로 선택해 주세요.');
  }

  onProgress('Google Vids용 9:16 옷 전체 무손상 시작 프레임 준비 중…', 8);
  const startFramePath = path.join(workDir, 'vids_start_9x16.jpg');
  await prepareGarmentHeroStartFrame(heroImagePath, startFramePath, garmentCategory);

  const outMp4Path = path.join(workDir, `vids_${dur}s_style.mp4`);
  const runnerScriptPath = path.join(workDir, 'vids-ego-runner.mjs');
  const effectivePrompt = String(promptEn || '').trim() || buildVids8sStylePrompt({});

  const runnerCode = `
import fs from 'node:fs';
import path from 'node:path';

const START_FRAME = ${JSON.stringify(startFramePath)};
const OUT_MP4 = ${JSON.stringify(outMp4Path)};
const LIVE_SNAP = ${JSON.stringify(liveSnapPath || '')};
const PROMPT_EN = ${JSON.stringify(effectivePrompt)};
const TARGET_DUR = ${JSON.stringify(String(dur))};
const UPSCALE_1080P = ${JSON.stringify(Boolean(upscale1080p))};

function emit(tag, msg, pct) {
  console.log('VIDS_EVT ' + JSON.stringify({ tag, msg, pct }));
}

async function saveLiveSnap(p) {
  if (!LIVE_SNAP) return;
  try {
    await p.screenshot({ path: LIVE_SNAP });
  } catch {}
}

let task = null;
try {
  emit('step', '에고라이트로 Google Vids 접속 중…', 14);
  task = await taskSpace('Giordano Vids ' + TARGET_DUR + 's');
  const p = await task.newPage();
  await p.goto(${JSON.stringify(VIDS_CREATE_URL)});

  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const state = await p.evaluate(() => ({
      hasPortrait: Boolean(document.querySelector('button[aria-label="세로 동영상 만들기"]')),
      hasLogin: location.href.includes('accounts.google.com'),
      hasAiTab: Boolean(document.querySelector('button[role="tab"][aria-label="애니메이션 처리"]')),
    })).catch(() => ({ hasPortrait: false, hasLogin: false, hasAiTab: false }));
    if (state.hasLogin) {
      throw new Error('에고라이트 브라우저에서 Google Vids 로그인이 필요합니다. 먼저 로그인 후 다시 실행해 주세요.');
    }
    if (state.hasPortrait || state.hasAiTab) break;
  }
  await new Promise(r => setTimeout(r, 700));
  await saveLiveSnap(p);

  // 1) 세로 모드 선택 -> AI 동영상 만들기 -> 애니메이션 처리 탭
  const hasPortraitBtn = await p.evaluate(() => Boolean(document.querySelector('button[aria-label="세로 동영상 만들기"]'))).catch(() => false);
  if (hasPortraitBtn) {
    await p.click('button[aria-label="세로 동영상 만들기"]');
    await new Promise(r => setTimeout(r, 600));
    await p.evaluate(() => {
      const target = Array.from(document.querySelectorAll('button')).find(b => /AI 동영상 만들기|Generate.*video/i.test(b.innerText || ''));
      if (target) target.click();
    });
    await new Promise(r => setTimeout(r, 2400));
  }

  emit('step', 'Vids 애니메이션 처리(I2V) · 세로 ' + TARGET_DUR + '초 설정 중…', 26);
  const hasAnimTab = await p.evaluate(() => Boolean(document.querySelector('button[role="tab"][aria-label="애니메이션 처리"]'))).catch(() => false);
  if (!hasAnimTab) {
    // 우측 툴바의 AI 동영상 클립 생성 버튼 클릭 폴백
    await p.evaluate(() => {
      const btn = document.querySelector('button[aria-label="AI 동영상 클립 생성"]');
      if (btn) btn.click();
    });
    await new Promise(r => setTimeout(r, 1500));
  }
  await p.click('button[role="tab"][aria-label="애니메이션 처리"]');
  await new Promise(r => setTimeout(r, 900));

  // 2) 생성 설정 팝업 -> 세로 모드 · 변형 1개 · 길이 8초 설정
  await p.click('button[aria-label^="생성 설정:"]');
  await new Promise(r => setTimeout(r, 900));
  await p.evaluate((targetDur) => {
    const radios = Array.from(document.querySelectorAll('button[role="radio"]'));
    const portrait = radios.find(b => /세로 모드|Portrait/i.test(b.innerText || ''));
    if (portrait) portrait.click();
    const x1 = document.querySelector('button[role="radio"][aria-label="변형 1개"]') || radios.find(b => /^×1$|1/.test((b.innerText || '').trim()));
    if (x1) x1.click();

    const slider = document.querySelector('input[type="range"][aria-label="동영상 길이"]') || document.querySelector('input[type="range"]');
    if (slider) {
      const minVal = Number(slider.min) || 4;
      const maxVal = Number(slider.max) || targetDur;
      const appliedDur = Math.max(minVal, Math.min(maxVal, targetDur));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(slider, appliedDur);
      else slider.value = appliedDur;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, TARGET_DUR);
  await new Promise(r => setTimeout(r, 600));
  await p.keyboard.press('Escape');
  await new Promise(r => setTimeout(r, 500));

  const chipAria = await p.evaluate(() => document.querySelector('button[aria-label^="생성 설정:"]')?.getAttribute('aria-label') || '');
  emit('log', 'Vids 설정 확인: ' + chipAria, 32);

  // 3) 대표 모델 사진 첨부
  emit('step', '원본 모델 사진 장착 및 프롬프트 입력 중…', 38);
  await p.click('button[aria-label="이미지 추가"]');
  await new Promise(r => setTimeout(r, 800));
  const [fc] = await Promise.all([
    p.waitForFileChooser({ timeout: 9000 }).catch(() => null),
    p.click('button[aria-label="업로드"]'),
  ]);
  if (fc) {
    await fc.setFiles(START_FRAME);
  } else {
    const fileInp = await p.$('input[type="file"]');
    if (!fileInp) throw new Error('Google Vids 이미지 업로더를 찾지 못했습니다.');
    await fileInp.setInputFiles(START_FRAME);
  }
  await new Promise(r => setTimeout(r, 3200));
  await saveLiveSnap(p);

  // 4) 프롬프트 안전 입력 (Ctrl+A/Delete 금지, insertText 사용)
  await p.click('div[role="textbox"]');
  await new Promise(r => setTimeout(r, 400));
  await p.keyboard.insertText(PROMPT_EN);
  await new Promise(r => setTimeout(r, 700));
  await saveLiveSnap(p);

  const canSubmit = await p.evaluate(() => {
    const b = document.querySelector('button[aria-label="생성"]');
    return Boolean(b && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  });
  if (!canSubmit) {
    throw new Error('Google Vids 생성 버튼이 비활성화 상태입니다. 사진 첨부 또는 크레딧 상태를 확인해 주세요.');
  }

  emit('step', 'Google Vids ' + TARGET_DUR + '초 스타일 영상 생성 중 (약 25~45초)…', 48);
  await p.click('button[aria-label="생성"]');

  // 5) 생성 완료 대기 (최대 180초, 4초마다 폴링 + LIVE 스냅샷 갱신)
  let videoSrc = '';
  for (let sec = 0; sec < 180; sec += 4) {
    await new Promise(r => setTimeout(r, 4000));
    await saveLiveSnap(p);
    const st = await p.evaluate(() => {
      const vids = Array.from(document.querySelectorAll('video'))
        .map(v => {
          const r = v.getBoundingClientRect();
          return { src: v.currentSrc || v.src || '', x: r.x, w: r.width };
        })
        .filter(v => v.x > 440 && v.w > 80 && v.src);
      const txt = (document.body?.innerText || '').slice(0, 1500);
      const generating = /생성 중|만드는 중|Generating/i.test(txt);
      const policyErr = /정책|생성할 수 없|문제가 발생|할당량|limit reached/i.test(txt);
      return { vids, generating, policyErr };
    }).catch(() => ({ vids: [], generating: true, policyErr: false }));

    const pct = Math.min(82, 48 + Math.round((sec / 50) * 32));
    emit('step', 'Google Vids ' + TARGET_DUR + '초 영상 렌더링 중… (' + (sec + 4) + '초 경과)', pct);

    if (st.vids.length > 0 && !st.generating) {
      videoSrc = st.vids[0].src;
      break;
    }
    if (st.policyErr && sec >= 12) {
      throw new Error('Google Vids 생성 제한 또는 정책 경고가 감지되었습니다.');
    }
  }

  if (!videoSrc) {
    throw new Error('Google Vids 영상 생성 제한 시간(180초)을 초과했습니다.');
  }

  // 선택 옵션: 업스케일(1080p)
  if (UPSCALE_1080P) {
    const clickedUpscale = await p.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /업스케일|Upscale/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
      if (btn && !btn.disabled) { btn.click(); return true; }
      return false;
    }).catch(() => false);
    if (clickedUpscale) {
      emit('step', 'Google Vids 1080p 업스케일링 대기 중…', 85);
      const prevSrc = videoSrc;
      for (let sec = 0; sec < 70; sec += 5) {
        await new Promise(r => setTimeout(r, 5000));
        await saveLiveSnap(p);
        const nextSrc = await p.evaluate(() => {
          const vids = Array.from(document.querySelectorAll('video'))
            .filter(v => v.getBoundingClientRect().x > 440 && (v.currentSrc || v.src));
          return vids[0] ? (vids[0].currentSrc || vids[0].src) : '';
        }).catch(() => '');
        if (nextSrc && nextSrc !== prevSrc) {
          videoSrc = nextSrc;
          break;
        }
      }
    }
  }

  // 6) 인증 쿠키 포함 fetch로 MP4 직접 저장
  emit('step', '완성된 Vids ' + TARGET_DUR + '초 MP4 자동 저장 중…', 90);
  const b64 = await p.evaluate(async (u) => {
    const resp = await fetch(u, { credentials: 'include' });
    if (!resp.ok) throw new Error('MP4 다운로드 HTTP ' + resp.status);
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }, videoSrc);

  fs.writeFileSync(OUT_MP4, Buffer.from(b64, 'base64'));
  const sizeBytes = fs.statSync(OUT_MP4).size;
  if (sizeBytes < 100000) {
    throw new Error('저장된 Vids 영상 파일 크기가 비정상적으로 작습니다 (' + sizeBytes + ' bytes).');
  }

  emit('done', JSON.stringify({ mp4Path: OUT_MP4, sizeBytes, durationSec: Number(TARGET_DUR) }), 100);
} finally {
  if (task) {
    try { await task.finish({ keep: [] }); } catch {}
  }
}
`;

  await writeFile(runnerScriptPath, runnerCode, 'utf8');
  const egoExe = findEgoBrowserExe();
  const importUrl = pathToFileURL(runnerScriptPath).href;

  return await new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    let lineRemainder = '';
    let donePayload = null;

    const child = spawn(egoExe, ['nodejs', '-e', `await import(${JSON.stringify(importUrl)})`], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeVidsChild = child;

    const processLine = (line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed) return;
      if (trimmed.startsWith('VIDS_EVT ')) {
        try {
          const evt = JSON.parse(trimmed.slice('VIDS_EVT '.length));
          if (evt.tag === 'done') {
            donePayload = JSON.parse(evt.msg);
          } else if (evt.msg) {
            onProgress(evt.msg, Number(evt.pct || 50));
          }
        } catch {}
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdoutBuf += text;
      const combined = lineRemainder + text;
      const parts = combined.split(/\r?\n/);
      lineRemainder = parts.pop() || '';
      for (const line of parts) processLine(line);
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      activeVidsChild = null;
      reject(new Error(`에고라이트(ego-browser) 실행 오류: ${err.message}`));
    });

    child.on('close', (code) => {
      activeVidsChild = null;
      if (lineRemainder) processLine(lineRemainder);
      if (vidsCancelRequested) {
        reject(new Error('사용자 요청으로 Google Vids 8초 생성을 중지했습니다.'));
        return;
      }
      const savedPath = donePayload?.mp4Path && fs.existsSync(donePayload.mp4Path)
        ? donePayload.mp4Path
        : (fs.existsSync(outMp4Path) && fs.statSync(outMp4Path).size > 100000 ? outMp4Path : '');
      if (code === 0 && savedPath) {
        const sizeBytes = donePayload?.sizeBytes || fs.statSync(savedPath).size;
        resolve({
          mp4Path: savedPath,
          sizeBytes,
          durationSec: donePayload?.durationSec || dur,
          promptEn: effectivePrompt,
          startFramePath,
        });
        return;
      }
      const errTail = `${stderrBuf}\n${stdoutBuf}`
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
        .slice(-8)
        .join('\n');
      reject(new Error(`Google Vids 8초 영상 생성 실패 (코드 ${code}):\n${errTail}`));
    });
  });
}
