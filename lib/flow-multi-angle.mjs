import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';

let activeEgoChild = null;
let egoCancelRequested = false;

export function cancelActiveEgoFlow() {
  egoCancelRequested = true;
  if (activeEgoChild && !activeEgoChild.killed) {
    const pid = activeEgoChild.pid;
    try { activeEgoChild.kill('SIGTERM'); } catch {}
    if (process.platform === 'win32' && pid) {
      try { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], {windowsHide: true}, () => {}); } catch {}
    }
    return true;
  }
  return false;
}

/**
 * 방식 B: 대표 1컬러 2구도(예: 전신 6초 + 측면/디테일 6초 = 총 12초)
 * Ego Lite 2팀 병렬 Omni 1.2 Flash + 무료 1080p 업스케일 자동 실행기.
 * - 원본 옷·모델·얼굴을 1픽셀도 창작/변형하지 않고 9:16 쇼핑라이브 안전 풀화면 시작프레임으로만 보정해 투입한다.
 */
export function findEgoBrowserExe() {
  const candidates = [
    path.join(os.homedir(), '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ego', 'ego-browser.exe'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'ego-browser';
}

export function findFlowEgoTurboPath() {
  const p = path.join(os.homedir(), '.gemini', 'config', 'skills', 'google-flow-ego', 'scripts', 'flow-ego-turbo.mjs');
  return fs.existsSync(p) ? p : null;
}

/**
 * 사진이 '사람 없는 단품(바닥/누끼) 제품 컷'인지 판별한다.
 * - 단품 컷은 상단 14%와 하단 14%가 모두 균일한 배경(피사체 닿음 0%)으로 비어 있는 반면,
 *   실제 모델 착장 컷은 하단(바지/다리/신발) 또는 상단(머리/어깨)에 피사체가 뚜렷하게 존재한다.
 */
export async function isFlatlayProductOnlyImage(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const {data, info} = await sharp(filePath)
      .rotate()
      .resize(64, 96, {fit: 'fill'})
      .removeAlpha()
      .raw()
      .toBuffer({resolveWithObject: true});
    const w = info.width;
    const h = info.height;
    const ch = info.channels;

    // 4개 모서리 평균 배경색 추출
    const corners = [
      [1, 1], [w - 2, 1], [1, h - 2], [w - 2, h - 2],
      [Math.floor(w / 2), 1], [Math.floor(w / 2), h - 2],
    ];
    let bgR = 0, bgG = 0, bgB = 0;
    for (const [cx, cy] of corners) {
      const idx = (cy * w + cx) * ch;
      bgR += data[idx];
      bgG += data[idx + 1];
      bgB += data[idx + 2];
    }
    bgR /= corners.length;
    bgG /= corners.length;
    bgB /= corners.length;

    const bandNonBgRatio = (yStart, yEnd) => {
      let total = 0;
      let nonBg = 0;
      for (let y = yStart; y < yEnd; y++) {
        for (let x = 2; x < w - 2; x++) {
          const idx = (y * w + x) * ch;
          const dist = Math.hypot(data[idx] - bgR, data[idx + 1] - bgG, data[idx + 2] - bgB);
          total++;
          if (dist > 22) nonBg++;
        }
      }
      return total ? nonBg / total : 0;
    };

    const topRatio = bandNonBgRatio(0, Math.floor(h * 0.14));
    const bottomRatio = bandNonBgRatio(Math.floor(h * 0.84), h);
    const centerRatio = bandNonBgRatio(Math.floor(h * 0.25), Math.floor(h * 0.72));
    // 상단·하단이 모두 거의 텅 비어 있고(< 3.5%), 중앙에만 옷이 둥둥 떠 있으면 단품 컷!
    return topRatio < 0.035 && bottomRatio < 0.035 && centerRatio > 0.15;
  } catch {
    return false;
  }
}

/**
 * 스튜디오 배경 사진은 원본을 100% 보존하면서 위아래만 자연 복사 확장해 1080x1920 시작프레임을 만든다.
 */
export async function prepareMultiAngleStartFrame(srcPath, outPath) {
  const WIDTH = 1080;
  const HEIGHT = 1920;
  const meta = await sharp(srcPath).rotate().metadata();
  const aspect = (meta.width || 1) / (meta.height || 1);
  if (aspect >= 0.5 && aspect <= 0.62) {
    await sharp(srcPath).rotate().resize(WIDTH, HEIGHT, {fit: 'cover', position: 'north'}).jpeg({quality: 95}).toFile(outPath);
    return outPath;
  }

  // 모서리 픽셀 분산으로 깔끔한 스튜디오 배경인지 검사
  const small = await sharp(srcPath).rotate().resize(48, 64, {fit: 'fill'}).raw().toBuffer({resolveWithObject: true});
  const {data, info} = small;
  const ch = info.channels;
  const samples = [];
  for (let x = 2; x < info.width - 2; x += 4) {
    for (const y of [1, info.height - 2]) {
      const idx = (y * info.width + x) * ch;
      samples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }
  const avg = samples.reduce((acc, s) => [acc[0] + s[0], acc[1] + s[1], acc[2] + s[2]], [0, 0, 0]).map(v => v / Math.max(1, samples.length));
  const spread = samples.reduce((acc, s) => acc + Math.hypot(s[0] - avg[0], s[1] - avg[1], s[2] - avg[2]), 0) / Math.max(1, samples.length);

  if (spread < 26) {
    const resized = await sharp(srcPath).rotate().resize({width: WIDTH, height: 1260, fit: 'inside', withoutEnlargement: false}).toBuffer({resolveWithObject: true});
    const padTotal = Math.max(0, HEIGHT - resized.info.height);
    const padTop = Math.max(0, Math.min(padTotal, Math.round(250 + (1120 - resized.info.height) * 0.35)));
    const padBottom = padTotal - padTop;
    const padHoriz = Math.max(0, WIDTH - resized.info.width);
    const padLeft = Math.floor(padHoriz / 2);
    const padRight = padHoriz - padLeft;
    await sharp(resized.data)
      .extend({top: padTop, bottom: padBottom, left: padLeft, right: padRight, extendWith: 'copy'})
      .jpeg({quality: 95})
      .toFile(outPath);
    return outPath;
  }

  // 일반/클로즈업 사진은 원본 그대로 전달해 Flow가 자연스럽게 9:16 확장
  await sharp(srcPath).rotate().jpeg({quality: 95}).toFile(outPath);
  return outPath;
}

export function sanitizeProductNameForFlow(raw = '') {
  return String(raw || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/변우석|문가영|차은우|한소희|김우빈|신민아|정우성|전지현|소지섭|공효진|Byeon\s*Woo[-\s]?seok|Moon\s*Ga[-\s]?young/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildDualAnglePrompts({garmentCategory = 'top', productName = '', customDirection = ''} = {}) {
  const extra = String(customDirection || '').trim();
  const extraEn = extra ? ` Additional direction: ${extra}.` : '';
  const safeName = sanitizeProductNameForFlow(productName);
  const itemHint = safeName ? ` (${safeName})` : '';

  if (garmentCategory === 'bottom') {
    return [
      `Garment-focused product showcase video: keep the visual spotlight strictly on the trousers${itemHint} rather than the model's face. Starting immediately from frame 1, the model takes two smooth natural steps forward and gently pivots 45 degrees sideways to highlight the waist fit, leg drape, straight/wide silhouette, and hem movement of the trousers${itemHint}. Steady lower-body-centered gimbal back-tracking. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no store interior, no racks or props). Zero distortion or alteration to the original garment color, fabric texture, seams, pockets, and fit — 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, soft studio footsteps SFX only, no background music, no dialogue, no text, no watermark.`,
      `Garment-focused detail video: keep the camera focused strictly on the trousers${itemHint} fit and fabric rather than the model's face. Starting immediately from frame 1, the model shifts posture smoothly and lightly brushes one hand along the side pocket and leg fabric of the trousers${itemHint} to clearly showcase real fabric texture, stretch recovery, and clean tailoring. Smooth slow 85mm gimbal push-in toward the trousers. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no props). Original garment design, color, and details must remain 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, subtle fabric rustle SFX only, no background music, no dialogue, no text, no watermark.`,
      `Garment-focused silhouette video: keep the visual spotlight strictly on the full-length trousers${itemHint} silhouette rather than the model's face. Starting immediately from frame 1, the model pivots smoothly 60 degrees sideways and returns forward to clearly display the clean leg line and ankle drape. Gentle arc-orbit gimbal movement. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no props). Keep original garment color and design 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, soft footsteps SFX only, no background music, no dialogue, no text, no watermark.`,
    ];
  }

  return [
    `Garment-focused product showcase video: keep the visual spotlight strictly on the upper garment${itemHint} (shoulder line, chest silhouette, fabric volume, length, and collar) rather than the model's face. Starting immediately from frame 1, the model takes two graceful confident steps forward and smoothly turns 45 degrees sideways to clearly showcase the garment's real silhouette, lightweight drape, and clean structure${itemHint}. Steady garment-centered gimbal back-tracking. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no store interior, no racks or props). Zero distortion or alteration to the original garment design, quilting, buttons, zipper, logo, or color — 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, soft studio footsteps and fabric SFX only, no background music, no dialogue, no text, no watermark.`,
    `Garment-focused detail video: keep the camera focused strictly on the upper garment${itemHint} fabric and craftsmanship rather than the model's face. Starting immediately from frame 1, the model smoothly rotates shoulders 40 degrees left and right and lightly touches the front fabric, collar, or pocket area of the garment${itemHint} so viewers clearly see real quilting, texture, stitching, and refined finish. Smooth slow 85mm gimbal push-in toward the garment torso. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no props). Original garment design, buttons, stitching, and exact color must remain 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, subtle natural fabric rustle SFX only, no background music, no dialogue, no text, no watermark.`,
    `Garment-focused full-fit video: keep the visual spotlight strictly on the upper garment${itemHint} overall styling fit and volume rather than the model's face. Starting immediately from frame 1, the model turns smoothly 60 degrees sideways and returns front-facing so viewers see the clean side profile, waist length, and lightweight warmth of the garment${itemHint}. Gentle arc-orbit gimbal camera movement. Keep the exact original clean minimalist studio backdrop from frame 1 100% unchanged (no background change, no props). Original garment design, buttons, and exact color must remain 100% unchanged.${extraEn} 9:16 vertical aspect ratio, photorealistic clean studio lookbook video, subtle natural fabric SFX only, no background music, no dialogue, no text, no watermark.`,
  ];
}

/**
 * 3단계 감독 핵심 프리셋 10종과 연동되는 '액션 최우선' 역동적 패션 CF 영문 콘티 생성기.
 * - AI 정적 동결을 막기 위해 앞부분 반복 제약 문구를 없애고, 0.2초 즉각 동작 + 과감한 짐벌 카메라 워크를 최상단에 배치한다.
 * - 의류 원본 100% 보존 + 프레임 1 원본 스튜디오 배경 고정(배경 변경 금지) 규칙은 맨 뒤 1줄로 압축 고정한다.
 */
export function buildSingle12sPrompt({garmentCategory = 'top', presetId = '', productName = '', customDirection = '', isCloseUp = false} = {}) {
  const extra = String(customDirection || '').trim();
  const extraEn = extra ? ` ${extra}.` : '';
  const safeName = sanitizeProductNameForFlow(productName);
  const itemHint = safeName ? ` (${safeName})` : '';

  if (isCloseUp) {
    return `[0-4s] Breaking stillness in 0.2 seconds, the model briskly turns shoulders 90 degrees left then right with lively runway energy while the camera performs a rapid smooth dolly-out pullback to reveal the full upper silhouette and volume of the garment${itemHint}. [4-8s] The model confidently adjusts the collar and taps the front placket as the gimbal sweeps in a dynamic 100-degree arc orbit, letting crisp studio light ripple across the real fabric texture and quilting. [8-12s] Model steps half a pace closer with poised runway confidence as the camera pushes smoothly onto the garment chest and stitching details.${extraEn} Keep the exact model, original garment color, quilting, buttons, and exact clean minimalist studio backdrop from frame 1 100% unchanged (strictly no background change, no store interior, no racks or props), 9:16 vertical aspect ratio, dynamic clean studio fashion lookbook, crisp natural fabric SFX only, no music, no dialogue, no text, no watermark.`;
  }

  const presetMap = {
    'top-360-spin': `[0-3s] Breaking stillness in 0.2 seconds, the model strides confidently forward two energetic runway steps toward the camera, displaying the crisp front silhouette of the garment${itemHint}. [3-8s] The model executes a fluid, lively 360-degree full runway spin (front -> side profile -> full back length -> opposite side -> front) so the garment hem and structure swing with natural momentum while the gimbal counter-orbits dynamically around the torso. [8-12s] Landing cleanly front-facing, the model briskly flicks the collar/hem with one hand as the camera pushes in dynamically toward the upper garment texture.${extraEn}`,
    'top-outer-detail': `[0-4s] Breaking stillness in 0.2 seconds, the model tucks hands lightly at the pockets and power-walks three lively runway steps straight toward the camera with dynamic gimbal back-tracking, showcasing the lightweight loft and clean shoulder line of the outer garment${itemHint}. [4-8s] Pulling one hand out to sweep across the collar and front closure, the model executes a crisp, energetic 180-degree half-turn and snaps back smoothly so the outer silhouette and side pockets shine under low-angle arc-orbit gimbal motion. [8-12s] Stepping into a confident hero stop, the camera pushes smoothly into the quilted torso details.${extraEn}`,
    'top-stretch-span': `[0-3s] Breaking stillness in 0.2 seconds, the model steps forward with an athletic upbeat rhythm and rolls both shoulders back smoothly. [3-8s] The model raises and extends both arms wide, bends elbows dynamically, and twists the upper torso 60 degrees left and right to prove effortless mobility and instant silhouette recovery of the garment${itemHint}, tracked by lively gimbal side-sweeps. [8-12s] Landing cleanly forward, the camera pushes smoothly into the clean front fit.${extraEn}`,
    'top-fabric-macro': `[0-3s] Breaking stillness in 0.2 seconds, the model steps briskly forward and pivots 45 degrees so studio highlights sculpt the garment surface${itemHint}. [3-8s] The gimbal glides swiftly into a crisp 85mm close-up as the model confidently sweeps one hand down the quilted front fabric and taps the snap/zipper finish to showcase authentic texture and lightweight puffiness. [8-12s] Fast smooth gimbal pullback reveals the full stylish outfit fit as the model shifts pose with lively poise.${extraEn}`,
    'bottom-fit-silhouette': `[0-4s] Breaking stillness in 0.2 seconds, the model power-walks three long confident runway steps forward toward the camera with low-angle gimbal back-tracking, showcasing the fluid leg drape and clean straight/wide silhouette of the trousers${itemHint}. [4-8s] The model pivots briskly 90 degrees left and right in an energetic runway turn so the side leg line, hip fit, and ankle length sweep cleanly through dynamic arc-orbit camera motion. [8-12s] Stepping into a sleek hero stance, the camera glides smoothly along the trousers fit.${extraEn}`,
    'bottom-360-spin': `[0-3s] Breaking stillness in 0.2 seconds, the model strides forward confidently to establish the clean front trouser silhouette${itemHint}. [3-8s] Executing a continuous fluid 360-degree runway spin, the model showcases front, side, full back hip fit, and opposite side while the low-angle gimbal sweeps in a wide counter-orbit. [8-12s] Finishing cleanly front-facing with a sharp confident stance.${extraEn}`,
    'bottom-stretch-squat': `[0-3s] Breaking stillness in 0.2 seconds, the model takes a wide confident stride forward to show unrestricted leg movement of the trousers${itemHint}. [3-8s] The model smoothly bends knees into a crisp half-squat and rises swiftly back up, proving real stretch elasticity and instant wrinkle-free recovery as the gimbal tracks vertically with dynamic energy. [8-12s] Striding one step closer to showcase the crisp restored silhouette.${extraEn}`,
  };

  const defaultTop = `[0-4s] Breaking stillness in 0.2 seconds, the model strides forward three lively confident fashion runway steps straight toward the camera with dynamic gimbal back-tracking, making the garment${itemHint} silhouette and lightweight volume move with real energy. [4-8s] Pivoting crisply 90 degrees left then 180 degrees through side profile and back to front, the model slips one hand briefly near the pocket and sweeps the collar while the camera executes a sweeping 110-degree arc-orbit gimbal move around the garment. [8-12s] Stepping into a sharp campaign hero pose, the camera pushes smoothly into the upper garment quilting, buttons, and clean fit.${extraEn}`;
  const defaultBottom = presetMap['bottom-fit-silhouette'];

  const actionBody = presetMap[presetId] || (garmentCategory === 'bottom' ? defaultBottom : defaultTop);
  return `${actionBody} Keep the exact original garment color, fabric, buttons, quilting, design, and the exact clean minimalist studio backdrop from frame 1 100% unchanged (strictly do NOT change the background, no store interior, no racks, no furniture, no extra props), 9:16 vertical aspect ratio, vibrant clean studio fashion lookbook, crisp footsteps and natural fabric SFX only, no background music, no dialogue, no text, no watermark.`;
}

/**
 * 시작(First Frame) + 종료(Last Frame) 2장 보간 전용 12초 역동적 패션 CF 프롬프트.
 * - 시작 구도에서 0.2초 즉각 동작 → 4.5~9.5초 경쾌한 턴/카메라 오빗 → 9.5~12초 종료 구도(뒷모습·측면·디테일)에 정확히 안착.
 */
export function buildStartToEnd12sPrompt({garmentCategory = 'top', presetId = '', productName = '', customDirection = ''} = {}) {
  const extra = String(customDirection || '').trim();
  const extraEn = extra ? ` ${extra}.` : '';
  const safeName = sanitizeProductNameForFlow(productName);
  const itemHint = safeName ? ` (${safeName})` : '';
  const focusPart = garmentCategory === 'bottom' ? `trousers${itemHint}` : `upper garment${itemHint}`;

  let midMove = `executes a brisk, fluid runway turn and sweeping 120-degree arc-orbit gimbal move to smoothly transition from the opening pose into the exact closing pose and camera framing`;
  if (presetId === 'top-360-spin' || presetId === 'bottom-360-spin') {
    midMove = `performs an energetic, fluid runway spin with dynamic counter-orbit gimbal tracking that reveals the full garment silhouette and lands smoothly into the exact closing frame`;
  } else if (presetId === 'top-fabric-macro') {
    midMove = `pivots briskly as the gimbal performs a sleek push-in/pull-out camera glide showcasing authentic fabric texture and seams, landing seamlessly into the exact closing frame`;
  } else if (presetId === 'top-outer-detail') {
    midMove = `sweeps one hand lightly across the collar/hem and performs a crisp confident runway turn with sweeping arc-orbit gimbal motion, transitioning smoothly into the exact closing frame`;
  }

  return `[0-4.5s] Breaking stillness in 0.2 seconds from the opening frame, the model moves with lively runway energy (two confident steps and natural posture shift) while dynamic gimbal motion highlights the real fit, drape, and clean silhouette of the ${focusPart}. [4.5-9.5s] The model ${midMove}, ensuring seamless physical motion with zero morphing or flicker. [9.5-12s] The model settles cleanly and confidently into the exact ending frame pose and framing so the garment details in the final angle shine clearly.${extraEn} Keep the exact same model, exact original garment color, fabric texture, seams, buttons, and clean minimalist studio backdrop 100% consistent between start and end frames (strictly no background change, no store interior, no racks, no extra props), 9:16 vertical aspect ratio, vibrant clean studio fashion lookbook, crisp footsteps and natural fabric SFX only, no background music, no dialogue, no text, no watermark.`;
}

// 전역 flow-ego-turbo.mjs가 구버전이거나 덮어쓰여도 숏츠등록기 단독으로 신버전 Flow UI(/chat→전체 미디어, /animate, 동적 textbox, 크레딧 경고)를 100% 처리하는 내장 폴백
const FLOW_UI_COMPAT_HELPERS = `
async function dismissFlowOverlaysSafe(page) {
  if (typeof FlowEgo.dismissFlowOverlays === 'function') return FlowEgo.dismissFlowOverlays(page);
  for (let i = 0; i < 4; i++) {
    const clicked = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(el => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || el.closest('[inert]')) return false;
        return /^(시작하기|건너뛰기|Skip|Get started)$/i.test((el.innerText || '').replace(/\\s+/g, ' ').trim());
      });
      if (b) { b.click(); return true; }
      return false;
    });
    if (!clicked) break;
    await FlowEgo.waitMs(450);
  }
}

async function ensureAllMediaSafe(page) {
  if (typeof FlowEgo.ensureAllMediaView === 'function') return FlowEgo.ensureAllMediaView(page);
  await dismissFlowOverlaysSafe(page);
  const curUrl = await page.url();
  if (/\\/project\\/[^/?#]+\\/chat\\b/i.test(curUrl)) {
    const clicked = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll('a, button, [role="tab"]')).find(x => {
        const r = x.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !x.closest('[inert]') && /전체 미디어|All media/i.test((x.innerText || '') + ' ' + (x.getAttribute('aria-label') || ''));
      });
      if (el) { el.click(); return true; }
      return false;
    });
    if (clicked) await FlowEgo.waitMs(1400);
    else {
      const base = curUrl.replace(/\\/chat(?:\\/.*)?$/i, '');
      if (base !== curUrl) { await page.goto(base, {timeout: 30000}); await FlowEgo.waitMs(1400); }
    }
    await dismissFlowOverlaysSafe(page);
  }
  return await page.url();
}

async function checkLowCreditsSafe(page) {
  if (typeof FlowEgo.checkLowCredits === 'function') return FlowEgo.checkLowCredits(page);
  return await page.evaluate(() => {
    const warn = document.querySelector('button[aria-label="크레딧 부족 경고"], button[aria-label*="credit" i][aria-label*="warn" i]');
    const warnVisible = Boolean(warn && warn.getBoundingClientRect().width > 0);
    const submit = document.querySelector('button[aria-label="생성 시작"]');
    const submitVisible = Boolean(submit && submit.getBoundingClientRect().width > 0);
    const hasBanner = /크레딧이 부족합니다|out of credits|insufficient credits|not enough credits/i.test(document.body.innerText || '');
    return {lowCredits: warnVisible || (hasBanner && !submitVisible), warnVisible, hasBanner, submitVisible};
  });
}

async function ensureAnimateModeSafe(page) {
  if (typeof FlowEgo.ensureDirectMode === 'function') return FlowEgo.ensureDirectMode(page, 'animate');
  await ensureAllMediaSafe(page);
  await FlowEgo.closePopovers(page);
  await dismissFlowOverlaysSafe(page);
  const inspect = () => page.evaluate(() => {
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || el.closest('[inert], [aria-hidden="true"]')) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
    };
    const trigger = document.querySelector('button[aria-label="설정 트리거"], button[aria-label="Settings trigger"]');
    const clearCmd = document.querySelector('button[aria-label="명령어 삭제"], button[aria-label*="Remove command" i]');
    const agent = document.querySelector('button[aria-label*="Agent settings"], button[aria-label*="에이전트"]');
    const minTop = (window.innerHeight || 900) * 0.52;
    const hasStart = Array.from(document.querySelectorAll('button')).some(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= minTop && /^(시작|Start)$/i.test((b.innerText || '').trim());
    });
    return {
      triggerVisible: isVis(trigger),
      hasCmdChip: isVis(clearCmd),
      cmdText: clearCmd?.parentElement ? (clearCmd.parentElement.innerText || '') : '',
      isAgent: isVis(agent),
      hasStart,
    };
  });
  const cur = await inspect();
  if (cur.triggerVisible && !cur.hasCmdChip && !cur.isAgent) return {ok: true, legacy: true};
  if (cur.triggerVisible && cur.hasCmdChip && /애니메이션|Animate/i.test(cur.cmdText) && cur.hasStart) return {ok: true, legacy: false};
  if (cur.hasCmdChip) {
    await page.evaluate(() => {
      const b = document.querySelector('button[aria-label="명령어 삭제"], button[aria-label*="Remove command" i]');
      if (b && b.getBoundingClientRect().width > 0) b.click();
    });
    await FlowEgo.waitMs(400);
  }
  for (let t = 0; t < 3; t++) {
    await dismissFlowOverlaysSafe(page);
    const coord = await page.evaluate(() => {
      const boxes = Array.from(document.querySelectorAll('[role="textbox"][contenteditable="true"], [role="textbox"], textarea')).filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 10 && !el.closest('[inert], [aria-hidden="true"]');
      });
      const b = boxes[boxes.length - 1];
      if (!b) return null;
      b.focus();
      const r = b.getBoundingClientRect();
      return {x: Math.round(r.x + Math.min(40, r.width / 2)), y: Math.round(r.y + r.height / 2)};
    });
    if (!coord) { await FlowEgo.waitMs(600); continue; }
    await page.mouse.click(coord.x, coord.y);
    await FlowEgo.waitMs(220);
    await page.keyboard.type('/');
    await FlowEgo.waitMs(750);
    const picked = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="listbox"] button, [data-radix-popper-content-wrapper] button, [role="menu"] button')).filter(el => el.getBoundingClientRect().width > 0 && !el.closest('[inert]'));
      const target = items.find(el => /\\/animate|시작 및 종료 프레임|애니메이션/i.test((el.innerText || '').replace(/\\s+/g, ' ')));
      if (target) { target.click(); return true; }
      return false;
    });
    if (picked) {
      await FlowEgo.waitMs(900);
      const next = await inspect();
      if (next.triggerVisible) return {ok: true, legacy: false};
    }
    await FlowEgo.closePopovers(page);
    await FlowEgo.waitMs(350);
  }
  throw new Error('DIRECT_MODE_SWITCH_FAILED: Google Flow 직접 프레임 생성 모드(/animate) 전환 실패');
}

async function typePromptDynamicSafe(page, text) {
  if (typeof FlowEgo.ensureDirectMode === 'function') {
    return FlowEgo.typePromptSafe(page, text);
  }
  await FlowEgo.closePopovers(page);
  const coord = await page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('[role="textbox"][contenteditable="true"], [role="textbox"], textarea')).filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 10 && !el.closest('[inert], [aria-hidden="true"]');
    });
    const b = boxes[boxes.length - 1];
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return {x: Math.round(r.x + Math.min(48, r.width / 2)), y: Math.round(r.y + r.height / 2)};
  });
  if (coord) await page.mouse.click(coord.x, coord.y);
  await FlowEgo.waitMs(150);
  const focused = await page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('[role="textbox"][contenteditable="true"], [role="textbox"], textarea')).filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 10 && !el.closest('[inert], [aria-hidden="true"]');
    });
    const el = boxes[boxes.length - 1];
    if (!el) return false;
    if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    return document.activeElement === el || el.contains(document.activeElement);
  });
  if (!focused) throw new Error('프롬프트 입력창 포커스 실패');
  await page.keyboard.insertText(text);
  await FlowEgo.waitMs(180);
}
`;

/**
 * 대표 1컬러 12초 원테이크 1080p 단일 탭 고속 생성기 (약 36크레딧 고정).
 */
export async function runSingle12sEgoFlow({
  framePath,
  endFramePath = '',
  durationSec = 12,
  garmentCategory = 'top',
  presetId = '',
  productName = '',
  customDirection = '',
  workDir,
  downloadsDir = path.join(os.homedir(), 'Downloads'),
  onStatus = () => {},
}) {
  if (!framePath || !fs.existsSync(framePath)) {
    throw new Error('12초 원테이크 시작 사진이 준비되지 않았습니다.');
  }
  const turboPath = findFlowEgoTurboPath();
  if (!turboPath) {
    throw new Error('이 PC에서 Ego Lite Flow 엔진(flow-ego-turbo.mjs)을 찾지 못했습니다.');
  }

  await mkdir(workDir, {recursive: true});
  const safeDurSec = Math.max(8, Math.min(12, Math.round(Number(durationSec) || 12)));
  const durStr = `${safeDurSec}초`;
  const hasEndFrame = Boolean(endFramePath && fs.existsSync(endFramePath) && path.resolve(endFramePath) !== path.resolve(framePath));

  onStatus(hasEndFrame ? '시작 + 종료 2장 9:16 무손상 프레임 준비 중…' : '대표 1컬러 9:16 무손상 시작 프레임 준비 중…');
  const preparedStart = path.join(workDir, 'onetake-start-916.jpg');
  await prepareMultiAngleStartFrame(framePath, preparedStart);
  let preparedEnd = '';
  if (hasEndFrame) {
    preparedEnd = path.join(workDir, 'onetake-end-916.jpg');
    await prepareMultiAngleStartFrame(endFramePath, preparedEnd);
  }

  const prompt = hasEndFrame
    ? buildStartToEnd12sPrompt({garmentCategory, presetId, productName, customDirection})
    : buildSingle12sPrompt({garmentCategory, presetId, productName, customDirection});
  const resultJsonPath = path.join(workDir, 'onetake_12s_result.json');
  const progressJsonPath = path.join(workDir, 'onetake_progress.json');
  const liveSnapPath = path.join(workDir, 'live-flow.png');
  const scriptPath = path.join(workDir, 'run_onetake_12s_ego.mjs');

  const scriptSource = `
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const FlowEgo = await import(${JSON.stringify(pathToFileURL(turboPath).href)});
const startImg = ${JSON.stringify(preparedStart)};
const endImg = ${JSON.stringify(preparedEnd)};
const promptText = ${JSON.stringify(prompt)};
const targetSec = ${safeDurSec};
const durStr = ${JSON.stringify(durStr)};
const downloadsDir = ${JSON.stringify(downloadsDir)};
const workDir = ${JSON.stringify(workDir)};
const resultJsonPath = ${JSON.stringify(resultJsonPath)};
const progressJsonPath = ${JSON.stringify(progressJsonPath)};
const liveSnapPath = ${JSON.stringify(liveSnapPath)};
const startedAt = Date.now();

function report(step, pct, message) {
  const payload = {step, pct, message, ts: Date.now(), elapsedSec: Math.round((Date.now() - startedAt) / 1000)};
  try { fs.writeFileSync(progressJsonPath, JSON.stringify(payload), 'utf8'); } catch {}
  console.log('STATUS:' + message);
}

async function captureLive(page) {
  if (!page) return;
  try {
    await page.screenshot({path: liveSnapPath});
  } catch {}
}

const beforeFiles = new Set(fs.readdirSync(downloadsDir));
${FLOW_UI_COMPAT_HELPERS}

report(2, 14, 'Google Flow 작업 공간 연결 및 새 프로젝트 여는 중…');
const {task, spaceId} = await FlowEgo.openFlowSpace(null, 'Giordano 12s One-Take 1080p');
let pages = [];
for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const initRes = await FlowEgo.init4Teams(task, [], 1);
    pages = initRes.pages;
    await FlowEgo.waitMs(1400);
    await ensureAllMediaSafe(pages[0]);
    await pages[0].waitForSelector('css:[role="textbox"]', {timeout: 20000}).catch(() => {});
    await FlowEgo.waitMs(800);
    break;
  } catch (err) {
    if (attempt === 1) throw err;
    report(2, 18, 'Flow 페이지 리다이렉트 안정화 대기 후 재연결 중…');
    await FlowEgo.waitMs(2500);
  }
}
const p = pages[0];

await FlowEgo.focusPage(p);
await FlowEgo.closePopovers(p);
await FlowEgo.waitMs(350);

// 신버전 Google Flow 직접 프레임 생성 모드(/animate) 진입 + 구버전 UI 자동 호환
report(2, 22, 'Google Flow 직접 프레임 생성 모드(/animate) 전환 중…');
const directModeInfo = await ensureAnimateModeSafe(p);
await captureLive(p);

// 설정 열기: 9:16 세로 · Omni 1.2 Flash · 720p · x1 · targetSec초
report(2, 24, '9:16 세로 · Omni 1.2 Flash · ' + targetSec + '초 옵션 설정 중…');
await p.click('css:button[aria-label="설정 트리거"]', {label: 'open settings'});
await FlowEgo.waitMs(500);
if (directModeInfo.legacy) {
  await p.click('loc=role:radio[name="동영상"]', {label: 'video radio'}).catch(() =>
    p.click('loc=role:tab[name*="동영상"]', {label: 'video tab'}).catch(() => {})
  );
  await FlowEgo.waitMs(250);
  await p.click('loc=role:radio[name="프레임"]', {label: 'frame radio'}).catch(() =>
    p.click('loc=role:tab[name*="프레임"]', {label: 'frame tab'}).catch(() => {})
  );
  await FlowEgo.waitMs(250);
}
await p.click('loc=role:radio[name*="9:16"]', {label: '9:16 radio'}).catch(async () => {
  await p.click('loc=role:tab[name*="세로"]', {label: '9:16 tab'}).catch(async () => {
    await p.evaluate(() => {
      const b = Array.from(document.querySelectorAll('[role="radio"], [role="tab"], button')).find(
        el => el.getBoundingClientRect().width > 0 && /9:16|세로/.test(el.innerText || '') && el.getAttribute('aria-label') !== '설정 트리거'
      );
      if (b) b.click();
    });
  });
});
await FlowEgo.waitMs(250);
await p.click('loc=role:radio[name*="720p"]', {label: '720p radio'}).catch(() => {});
await FlowEgo.waitMs(200);
await p.click('loc=role:radio[name="x1"]', {label: 'x1 radio'}).catch(() =>
  p.click('loc=role:tab[name="x1"]', {label: 'x1 tab'}).catch(() => {})
);
await FlowEgo.waitMs(250);

const curModelText = await p.evaluate(() => {
  const b = document.querySelector('button[aria-label="모델 제품군 선택"], button[aria-label*="Model"]');
  return b && b.getBoundingClientRect().width > 0 ? (b.innerText || '').trim() : '';
});
if (curModelText && !/Omni\\s*1\\.2/i.test(curModelText)) {
  await p.evaluate(() => {
    const b = document.querySelector('button[aria-label="모델 제품군 선택"], button[aria-label*="Model"]')
      || Array.from(document.querySelectorAll('button, [role="combobox"]')).find(
        el => el.getBoundingClientRect().width > 0 && /Veo|Omni|Nano/i.test(el.innerText || '') && el.getAttribute('aria-label') !== '설정 트리거'
      );
    if (b) b.click();
  });
  await FlowEgo.waitMs(350);
  await p.evaluate(() => {
    const opt = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"], button')).find(
      el => el.getBoundingClientRect().width > 0 && /Omni\\s*1\\.2\\s*Flash/i.test(el.innerText || '')
    );
    if (opt) opt.click();
  });
  await FlowEgo.waitMs(350);
}

const durInfo = await p.evaluate((secNum, durLabel) => {
  // 1) 최신 Flow UI: input[type="range"][aria-label="길이"] (opacity:0, min=0, max=12 → secNum - 3 인덱스 매핑!)
  const range = document.querySelector('input[type="range"][aria-label="길이"], input[type="range"][aria-label*="Duration" i]')
    || Array.from(document.querySelectorAll('input[type="range"]')).find(el => el.getBoundingClientRect().width > 0);
  if (range) {
    const min = Number(range.min ?? 0);
    const max = Number(range.max ?? 12);
    const targetVal = (min === 0 && max === 12)
      ? Math.max(0, Math.min(12, secNum - 3))
      : Math.max(min, Math.min(max, secNum));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(range, String(targetVal));
    else range.value = String(targetVal);
    range.dispatchEvent(new Event('input', {bubbles: true}));
    range.dispatchEvent(new Event('change', {bubbles: true}));
    return {via: 'range', min, max, targetVal, val: range.value};
  }
  // 2) 드롭다운/버튼에 "15초" 또는 "8초" 등 현재 길이가 표시되어 있으면 클릭해 메뉴 오픈
  const durBtn = Array.from(document.querySelectorAll('button, [role="combobox"]')).find(el => {
    if (el.getBoundingClientRect().width === 0 || el.getAttribute('aria-label') === '설정 트리거') return false;
    const t = (el.innerText || '').trim();
    return /^\\d{1,2}초$/.test(t) || /길이|duration/i.test(el.getAttribute('aria-label') || '');
  });
  if (durBtn && (durBtn.innerText || '').trim() !== durLabel) {
    durBtn.click();
    return {via: 'dropdown'};
  }
  const slider = Array.from(document.querySelectorAll('[role="slider"]')).find(el => el.getBoundingClientRect().width > 0);
  if (slider) return {via: 'slider', now: Number(slider.getAttribute('aria-valuenow') || 15)};
  const exact = Array.from(document.querySelectorAll('[role="radio"], [role="tab"], button')).find(el => el.getBoundingClientRect().width > 0 && (el.innerText || '').trim() === durLabel);
  if (exact) { exact.click(); return {via: 'exact'}; }
  return {via: 'default'};
}, targetSec, durStr);

if (durInfo.via === 'dropdown') {
  await FlowEgo.waitMs(350);
  await p.evaluate((durLabel) => {
    const opt = Array.from(document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], [role="radio"], button')).find(
      el => el.getBoundingClientRect().width > 0 && (el.innerText || '').trim() === durLabel
    );
    if (opt) opt.click();
  }, durStr);
} else if (durInfo.via === 'slider') {
  await p.click('css:[role="slider"]', {label: 'focus slider'}).catch(() => {});
  const diff = targetSec - (durInfo.now || 15);
  const key = diff < 0 ? 'ArrowLeft' : 'ArrowRight';
  for (let k = 0; k < Math.abs(diff); k++) {
    await p.keyboard.press(key);
    await FlowEgo.waitMs(65);
  }
}
await FlowEgo.waitMs(350);
await FlowEgo.closePopovers(p);
await FlowEgo.waitMs(300);
const appliedChip = await p.evaluate(() => {
  const b = document.querySelector('button[aria-label="설정 트리거"]');
  return b ? (b.innerText || '').replace(/\\s+/g, ' ').trim() : '';
});
report(2, 28, 'Flow 옵션 확인 완료: ' + (appliedChip || ('Omni 1.2 Flash · ' + durStr)));

// 1) 프롬프트 먼저 입력 (시작 사진 증발 방지!)
report(3, 32, '원본 보존 + 역동적 12초 연출 프롬프트 입력 중…');
await typePromptDynamicSafe(p, promptText);
await FlowEgo.waitMs(350);

// 공통 슬롯(시작/종료) 사진 업로드 및 장착 헬퍼 (업로드 전/후 차집합으로 2번째 종료 사진 100% 정확 매칭!)
async function attachFrameSlot(slotName, imgFilePath) {
  await p.click('loc=role:button[name="' + slotName + '"]', {label: 'open ' + slotName});
  await FlowEgo.waitMs(650);
  const beforeOptKeys = await p.evaluate(() =>
    Array.from(document.querySelectorAll('[role="option"]'))
      .filter(x => x.offsetParent !== null)
      .map(x => ((x.innerText || '').trim() + '|' + (x.querySelector('img')?.src || '')).slice(0, 140))
  );
  const existingCount = beforeOptKeys.length;
  const targetBaseName = path.basename(imgFilePath).toLowerCase();
  const [chooser] = await Promise.all([
    p.waitForFileChooser({timeout: 12000}),
    p.click('loc=role:button[name*="미디어 업로드"]', {label: 'upload ' + slotName}),
  ]);
  await chooser.setFiles(imgFilePath);

  for (let w = 0; w < 30; w++) {
    await FlowEgo.waitMs(800);
    const st = await p.evaluate((prevCnt, prevKeys) => {
      const busy = document.querySelectorAll('[role="progressbar"], [aria-busy="true"]').length;
      const opts = Array.from(document.querySelectorAll('[role="option"]')).filter(x => x.offsetParent !== null);
      const uploading = opts.some(x => /업로드 중|uploading/i.test(x.innerText || ''));
      const newReady = opts.some(x => {
        const txt = (x.innerText || '').trim();
        const key = (txt + '|' + (x.querySelector('img')?.src || '')).slice(0, 140);
        return txt.length > 0 && !/업로드 중|uploading/i.test(txt) && !prevKeys.includes(key);
      });
      const ready = opts.some(x => !/업로드 중|uploading/i.test(x.innerText || '') && (x.innerText || '').trim().length > 0);
      return {busy, uploading, ready, newReady, grown: opts.length > prevCnt};
    }, existingCount, beforeOptKeys);
    if (st.busy === 0 && !st.uploading && (st.newReady || (existingCount === 0 && st.ready) || (st.grown && st.ready) || (w >= 6 && st.ready))) break;
  }
  await FlowEgo.waitMs(650);

  const optRect = await p.evaluate((prevKeys, baseName) => {
    const opts = Array.from(document.querySelectorAll('[role="option"]')).filter(x => x.offsetParent !== null && !/업로드 중|uploading/i.test(x.innerText || ''));
    const byName = opts.find(x => (x.innerText || '').toLowerCase().includes(baseName));
    const byNew = opts.find(x => {
      const key = ((x.innerText || '').trim() + '|' + (x.querySelector('img')?.src || '')).slice(0, 140);
      return !prevKeys.includes(key);
    });
    const opt = byName || byNew || opts[0] || null;
    if (!opt) return null;
    const r = opt.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width)};
  }, beforeOptKeys, targetBaseName);
  if (optRect && optRect.w > 0) await p.mouse.click(optRect.x, optRect.y);
  await FlowEgo.waitMs(900);

  const addRect = await p.evaluate(() => {
    const addBtn = Array.from(document.querySelectorAll('button')).find(b => b.offsetParent !== null && (b.innerText || '').trim() === '프롬프트에 추가' && !b.disabled);
    if (!addBtn) return null;
    const r = addBtn.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width)};
  });
  if (addRect && addRect.w > 0) {
    await p.mouse.click(addRect.x, addRect.y);
    await FlowEgo.waitMs(900);
  }
  await FlowEgo.closePopovers(p);
  await FlowEgo.waitMs(450);

  const stillEmpty = await p.evaluate((name) =>
    Array.from(document.querySelectorAll('button')).some(b => b.offsetParent !== null && (b.innerText || '').trim() === name && !b.querySelector('img'))
  , slotName);
  if (stillEmpty) {
    await task.finish({keep: []});
    throw new Error('FRAME_SLOT_NOT_ATTACHED: [' + slotName + '] 프레임 원본 사진 장착 검증 실패');
  }
}

// 2) 시작 프레임 (및 선택 시 종료 프레임) 업로드 & 장착
report(3, 38, '본사 원본 시작 사진 업로드 및 [시작] 슬롯 장착 중…');
await attachFrameSlot('시작', startImg);
if (endImg) {
  report(3, 44, '본사 원본 종료 사진 업로드 및 [종료] 슬롯 장착 중…');
  await attachFrameSlot('종료', endImg);
}

// 3) 생성 발사 전 기존 완료 영상 수 기록
const beforeVidState = await FlowEgo.countCompletedVideos(p);
const beforePlayCount = beforeVidState.playCount || 0;

report(4, 48, '시작 사진 장착 확인 완료! Omni 1.2 Flash ' + targetSec + '초 생성 발사…');
await captureLive(p);
const creditCheck = await checkLowCreditsSafe(p).catch(() => ({lowCredits: false}));
if (creditCheck.lowCredits) {
  await task.finish({keep: []});
  throw new Error('Google Flow 크레딧이 부족하여 영상을 생성할 수 없습니다. Flow에서 AI 크레딧을 충전하거나 월간 리셋 후 다시 시도해 주세요.');
}
const fired = await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button')).find(
    b => b.getBoundingClientRect().width > 0 && ((b.getAttribute('aria-label') || '') === '생성 시작' || (b.innerText || '').includes('arrow_forward'))
  );
  if (btn && !btn.disabled) { btn.click(); return true; }
  return false;
});
if (!fired) {
  await task.finish({keep: []});
  throw new Error('생성 시작 버튼이 비활성화 상태입니다. 프롬프트/시작 사진 또는 Google Flow 잔여 크레딧을 확인해 주세요.');
}
await FlowEgo.waitMs(2500);
if (await FlowEgo.checkBot(p)) {
  await task.finish({keep: []});
  throw new Error('Google Flow 봇 확인이 감지되어 즉시 중단했습니다.');
}

// 4) 완료 대기 (최소 8초 대기해 스피너 생성 전 조기 탈출 원천 차단 + 정책 차단 즉시 감지!)
const genStart = Date.now();
report(4, 52, 'AI 12초 움직이는 영상 렌더링 대기 시작…');
await captureLive(p);
await FlowEgo.waitMs(8000);
const genDeadline = Date.now() + 240000;
let zeroIdleStreak = 0;
while (Date.now() < genDeadline) {
  const st = await FlowEgo.countCompletedVideos(p);
  if (st.playCount > beforePlayCount && st.inProgressCount === 0) break;
  const pageDiag = await p.evaluate(() => {
    const txt = document.body.innerText || '';
    const m = txt.match(/(\\d{1,3})\\s*%/);
    const policy = /정책|위반|차단|생성할 수 없|공공인물|유명인|violat|policy|unable to generate|prominent/i.test(txt);
    return {pct: m ? Number(m[1]) : null, policy};
  }).catch(() => ({pct: null, policy: false}));
  if (pageDiag.policy && st.inProgressCount === 0) {
    await task.finish({keep: []});
    throw new Error('Google Flow 안전 정책으로 영상 생성이 거절되었습니다. (유명인 이름·얼굴 또는 시작 사진을 변경해 주세요)');
  }
  if (st.inProgressCount === 0 && st.playCount <= beforePlayCount && pageDiag.pct == null) {
    zeroIdleStreak++;
    if (zeroIdleStreak >= 4) {
      await task.finish({keep: []});
      throw new Error('Google Flow에서 영상 생성이 시작되지 않거나 차단되었습니다. 시작 사진(다른 구도)으로 다시 시도해 주세요.');
    }
  } else {
    zeroIdleStreak = 0;
  }
  const waitSec = Math.round((Date.now() - genStart) / 1000);
  const mappedPct = pageDiag.pct != null ? Math.min(82, Math.max(52, Math.round(50 + pageDiag.pct * 0.32))) : Math.min(80, 52 + Math.round(waitSec / 3));
  report(4, mappedPct, pageDiag.pct != null ? ('AI 12초 영상 렌더링 중 (' + pageDiag.pct + '% · ' + waitSec + '초 경과)') : ('AI 12초 영상 렌더링 중 (' + waitSec + '초 경과)…'));
  await captureLive(p);
  await FlowEgo.waitMs(4000);
}

// 5) 무료 1080p 업스케일 다운로드 (상세 /edit/ 진입 검증 + 3회 재시도)
report(5, 86, 'AI 영상 생성 완료! 상세 화면 진입 및 1080p 다운로드 요청 중…');
await captureLive(p);
let triggered1080 = false;
for (let dlTry = 0; dlTry < 3 && !triggered1080; dlTry++) {
  try {
    if (dlTry > 0) {
      report(5, 88 + dlTry, '1080p 다운로드 버튼 재시도 중 (' + (dlTry + 1) + '/3)…');
      await FlowEgo.waitMs(5000);
    }
    // 5-1) 아직 /edit/ 상세 화면이 아니면 동영상 카드 정중앙 클릭으로 확실히 진입
    const curUrl = await p.url();
    if (!curUrl.includes('/edit/')) {
      await p.evaluate(() => {
        const tab = Array.from(document.querySelectorAll('button, a, [role="tab"]')).find(
          el => (el.innerText || '').trim() === '동영상' && el.getBoundingClientRect().left < 320
        );
        if (tab) tab.click();
      });
      await FlowEgo.waitMs(700);

      const cardCoord = await p.evaluate(() => {
        const vid = Array.from(document.querySelectorAll('video')).find(v => {
          const r = v.getBoundingClientRect();
          return r.width >= 100 && r.height >= 120 && r.top >= 60;
        });
        if (vid) {
          const r = vid.getBoundingClientRect();
          return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
        }
        const icon = Array.from(document.querySelectorAll('*')).find(
          e => e.children.length === 0 && (e.innerText || '').trim() === 'play_circle'
        );
        if (icon) {
          let cur = icon;
          while (cur && cur.parentElement) {
            const r = cur.getBoundingClientRect();
            if (r.width >= 100 && r.height >= 150) {
              return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
            }
            cur = cur.parentElement;
          }
          const card = icon.closest('[role="group"], [role="button"], a, div') || icon;
          const r = card.getBoundingClientRect();
          return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
        }
        return null;
      });
      if (cardCoord) {
        await p.mouse.click(cardCoord.x, cardCoord.y);
        await FlowEgo.waitMs(900);
        if (!(await p.url()).includes('/edit/')) {
          await p.mouse.click(cardCoord.x, cardCoord.y, {clickCount: 2});
          await FlowEgo.waitMs(1400);
        }
      }
      await p.waitForSelector('css:button[aria-label="미디어 다운로드"]', {timeout: 6000}).catch(() => {});
      await captureLive(p);
    }

    // 5-2) 상세 화면의 미디어 다운로드 버튼 직접 클릭 → 1080p 메뉴 선택
    const hasDlBtn = await p.evaluate(() => Boolean(document.querySelector('button[aria-label="미디어 다운로드"]')));
    if (hasDlBtn) {
      await p.click('css:button[aria-label="미디어 다운로드"]', {label: 'open 1080p download menu'});
      await FlowEgo.waitMs(450);
      const picked1080 = await p.evaluate(() => {
        const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [data-radix-popper-content-wrapper] button, [role="menu"] button'));
        const item = items.find(el => /1080p/i.test(el.innerText || '')) || items.find(el => /720p|원본|다운로드/i.test(el.innerText || ''));
        if (item) { item.click(); return (item.innerText || '').trim(); }
        return '';
      });
      if (picked1080) {
        triggered1080 = true;
        report(5, 91, '1080p 다운로드 클릭 완료 (' + picked1080.replace(/\\s+/g, ' ').slice(0, 24) + ')');
        break;
      }
      await p.keyboard.press('Escape').catch(() => {});
    }

    // 5-3) 폴백: FlowEgo.trigger1080pAll
    const manifest = await FlowEgo.trigger1080pAll(
      [p],
      [['ONETAKE_12S', 'Breaking stillness'], ['ONETAKE_12S', 'studio fashion lookbook']],
      1,
      path.join(workDir, 'flow_manifest.json')
    );
    if (Array.isArray(manifest) && manifest.some(m => m.triggered)) {
      triggered1080 = true;
      break;
    }
  } catch (dlErr) {
    report(5, 88 + dlTry, '다운로드 버튼 재탐색 중… (' + (dlTry + 1) + '/3)');
  }
}

let downloadedPath = null;
const dlDeadline = Date.now() + 90000;
while (Date.now() < dlDeadline) {
  const now = fs.readdirSync(downloadsDir).filter(f => !beforeFiles.has(f) && /\\.mp4$/i.test(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
  if (now.length >= 1) {
    await FlowEgo.waitMs(1500);
    downloadedPath = path.join(downloadsDir, now[0]);
    break;
  }
  const hasCr = fs.readdirSync(downloadsDir).some(f => !beforeFiles.has(f) && f.endsWith('.crdownload'));
  report(5, hasCr ? 94 : 91, hasCr ? '1080p MP4 파일 내려받는 중…' : '1080p 업스케일 완료 및 다운로드 대기 중…');
  await captureLive(p);
  await FlowEgo.waitMs(2500);
}

report(5, 98, '1080p 영상 확보 완료! 최종 숏츠 합성으로 넘기는 중…');
fs.writeFileSync(resultJsonPath, JSON.stringify({spaceId, downloadedPath}, null, 2), 'utf8');
await task.finish({keep: []});
console.log('ONETAKE_DONE:' + (downloadedPath || 'NONE'));
`;

  await writeFile(scriptPath, scriptSource, 'utf8');
  onStatus(`Ego Lite 12초 원테이크 (1080p · 약 36크레딧) 시작…`, {step: 1, progress: 10, liveSnapPath});

  const egoExe = findEgoBrowserExe();
  const importExpr = `await import(${JSON.stringify(pathToFileURL(scriptPath).href)})`;

  egoCancelRequested = false;
  await new Promise((resolve, reject) => {
    const child = spawn(egoExe, ['nodejs', '-e', importExpr], {
      cwd: workDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeEgoChild = child;
    let stderr = '';
    let lastProgressTs = 0;
    const pollProgress = setInterval(() => {
      try {
        if (!fs.existsSync(progressJsonPath)) return;
        const pInfo = JSON.parse(fs.readFileSync(progressJsonPath, 'utf8'));
        if (pInfo && pInfo.ts && pInfo.ts !== lastProgressTs) {
          lastProgressTs = pInfo.ts;
          onStatus(pInfo.message || '', {
            step: pInfo.step || 2,
            progress: pInfo.pct || 20,
            liveSnapPath: fs.existsSync(liveSnapPath) ? liveSnapPath : '',
          });
        }
      } catch {}
    }, 1000);
    child.stdout.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.startsWith('STATUS:')) onStatus(line.slice(7).trim());
      }
    });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const timer = setTimeout(() => {
      clearInterval(pollProgress);
      if (activeEgoChild === child) activeEgoChild = null;
      try { child.kill(); } catch {}
      reject(new Error('12초 원테이크 생성 제한 시간(5분)을 초과했습니다.'));
    }, 300000);
    child.on('error', err => {
      clearInterval(pollProgress);
      clearTimeout(timer);
      if (activeEgoChild === child) activeEgoChild = null;
      reject(err);
    });
    child.on('exit', code => {
      clearInterval(pollProgress);
      clearTimeout(timer);
      if (activeEgoChild === child) activeEgoChild = null;
      if (egoCancelRequested) reject(new Error('CANCELLED_BY_USER: 사용자가 AI 영상 생성을 중지했습니다.'));
      else if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Ego Lite 실행 오류 (종료 코드 ${code})`));
    });
  });

  if (!fs.existsSync(resultJsonPath)) throw new Error('12초 원테이크 결과 파일을 확인하지 못했습니다.');
  const parsed = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
  if (!parsed.downloadedPath || !fs.existsSync(parsed.downloadedPath)) {
    throw new Error('1080p 영상 다운로드를 감지하지 못했습니다. Downloads 폴더를 확인해 주세요.');
  }
  return {filePath: parsed.downloadedPath, durationSec: safeDurSec};
}

export async function runDualAngleEgoFlow({
  framePaths = [],
  durationSec = 4,
  garmentCategory = 'top',
  productName = '',
  customDirection = '',
  workDir,
  downloadsDir = path.join(os.homedir(), 'Downloads'),
  onStatus = () => {},
}) {
  const validInputs = (framePaths || []).filter(p => p && fs.existsSync(p)).slice(0, 2);
  if (!validInputs.length) {
    throw new Error('방식 B 멀티구도 시작 사진이 최소 1장 이상 필요합니다.');
  }
  const turboPath = findFlowEgoTurboPath();
  if (!turboPath) {
    throw new Error('이 PC에서 Ego Lite Flow 엔진(flow-ego-turbo.mjs)을 찾지 못했습니다.');
  }

  await mkdir(workDir, {recursive: true});
  const safeDurSec = Math.max(4, Math.min(6, Math.round(Number(durationSec) || 6)));
  const durStr = `${safeDurSec}초`;

  onStatus(`대표 1컬러 ${validInputs.length}개 구도 9:16 무손상 시작프레임 준비 중…`);
  const preparedFrames = [];
  for (let i = 0; i < validInputs.length; i++) {
    const out = path.join(workDir, `angle-start-${i + 1}.jpg`);
    await prepareMultiAngleStartFrame(validInputs[i], out);
    preparedFrames.push(out);
  }

  const prompts = buildDualAnglePrompts({garmentCategory, productName, customDirection}).slice(0, preparedFrames.length);
  const resultJsonPath = path.join(workDir, 'dual_angle_result.json');
  const scriptPath = path.join(workDir, 'run_dual_angle_ego.mjs');

  const scriptSource = `
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const FlowEgo = await import(${JSON.stringify(pathToFileURL(turboPath).href)});
const frames = ${JSON.stringify(preparedFrames)};
const prompts = ${JSON.stringify(prompts)};
const durStr = ${JSON.stringify(durStr)};
const downloadsDir = ${JSON.stringify(downloadsDir)};
const workDir = ${JSON.stringify(workDir)};
const resultJsonPath = ${JSON.stringify(resultJsonPath)};

const beforeFiles = new Set(fs.readdirSync(downloadsDir));
${FLOW_UI_COMPAT_HELPERS}

async function setVideoSettingsSafe(p, targetSecNum, targetDurStr) {
  await FlowEgo.focusPage(p);
  await FlowEgo.closePopovers(p);
  await FlowEgo.waitMs(300);

  const directModeInfo = await ensureAnimateModeSafe(p);
  await p.click('css:button[aria-label="설정 트리거"]', {label: 'open settings'});
  await FlowEgo.waitMs(500);

  if (directModeInfo.legacy) {
    await p.click('loc=role:radio[name="동영상"]', {label: 'video radio'}).catch(() =>
      p.click('loc=role:tab[name*="동영상"]', {label: 'video tab'}).catch(() => {})
    );
    await FlowEgo.waitMs(250);
    await p.click('loc=role:radio[name="프레임"]', {label: 'frame radio'}).catch(() =>
      p.click('loc=role:tab[name*="프레임"]', {label: 'frame tab'}).catch(() => {})
    );
    await FlowEgo.waitMs(250);
  }
  await p.click('loc=role:radio[name*="9:16"]', {label: '9:16 radio'}).catch(async () => {
    await p.click('loc=role:tab[name*="세로"]', {label: '9:16 tab'}).catch(async () => {
      await p.evaluate(() => {
        const b = Array.from(document.querySelectorAll('[role="radio"], [role="tab"], button')).find(
          el => el.getBoundingClientRect().width > 0 && /9:16|세로/.test(el.innerText || '') && el.getAttribute('aria-label') !== '설정 트리거'
        );
        if (b) b.click();
      });
    });
  });
  await FlowEgo.waitMs(250);
  await p.click('loc=role:radio[name*="720p"]', {label: '720p radio'}).catch(() => {});
  await FlowEgo.waitMs(200);
  await p.click('loc=role:radio[name="x1"]', {label: 'x1 radio'}).catch(() =>
    p.click('loc=role:tab[name="x1"]', {label: 'x1 tab'}).catch(() => {})
  );
  await FlowEgo.waitMs(250);

  // 모델이 Omni가 아니면 Omni 1.2 Flash 선택
  const curModelText = await p.evaluate(() => {
    const b = document.querySelector('button[aria-label="모델 제품군 선택"], button[aria-label*="Model"]');
    return b && b.getBoundingClientRect().width > 0 ? (b.innerText || '').trim() : '';
  });
  if (curModelText && !/Omni\\s*1\\.2/i.test(curModelText)) {
    await p.evaluate(() => {
      const mBtn = document.querySelector('button[aria-label="모델 제품군 선택"], button[aria-label*="Model"]')
        || Array.from(document.querySelectorAll('button, [role="combobox"]')).find(el =>
          el.getBoundingClientRect().width > 0 && /Veo|Omni|Nano/i.test(el.innerText || '') && el.getAttribute('aria-label') !== '설정 트리거'
        );
      if (mBtn) mBtn.click();
    });
    await FlowEgo.waitMs(350);
    await p.evaluate(() => {
      const opt = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"], button')).find(el =>
        el.getBoundingClientRect().width > 0 && /Omni\\s*1\\.2\\s*Flash/i.test(el.innerText || '')
      );
      if (opt) opt.click();
    });
    await FlowEgo.waitMs(350);
  }

  // 길이 설정 3중 대응: ① input[type="range"] 슬라이더(min=0,max=12 → secNum-3 매핑, opacity:0 허용) → ② 라디오/버튼 → ③ role="slider"
  const durResult = await p.evaluate((secNum, durLabel) => {
    // 1) HTML range input (React native value setter)
    const range = document.querySelector('input[type="range"][aria-label="길이"], input[type="range"][aria-label*="Duration" i]')
      || Array.from(document.querySelectorAll('input[type="range"]')).find(el => el.getBoundingClientRect().width > 0);
    if (range) {
      const min = Number(range.min ?? 0);
      const max = Number(range.max ?? 12);
      const targetVal = (min === 0 && max === 12)
        ? Math.max(0, Math.min(12, secNum - 3))
        : Math.max(min, Math.min(max, secNum));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(range, String(targetVal));
      else range.value = String(targetVal);
      range.dispatchEvent(new Event('input', {bubbles: true}));
      range.dispatchEvent(new Event('change', {bubbles: true}));
      return {via: 'input-range', min, max, targetVal, val: range.value};
    }
    // 2) Radix / ARIA radio or button with exact durLabel
    const exact = Array.from(document.querySelectorAll('[role="radio"], [role="tab"], button')).find(el =>
      el.getBoundingClientRect().width > 0 && (el.innerText || '').trim() === durLabel
    );
    if (exact) {
      exact.click();
      return {via: 'exact-btn', val: durLabel};
    }
    // 3) role="slider" (Radix Slider)
    const slider = Array.from(document.querySelectorAll('[role="slider"]')).find(el => el.getBoundingClientRect().width > 0);
    if (slider) {
      return {via: 'aria-slider', now: Number(slider.getAttribute('aria-valuenow') || 0), min: Number(slider.getAttribute('aria-valuemin') || 3), max: Number(slider.getAttribute('aria-valuemax') || 15)};
    }
    return {via: 'none'};
  }, targetSecNum, targetDurStr);

  if (durResult.via === 'aria-slider') {
    await p.click('css:[role="slider"]', {label: 'focus slider'}).catch(() => {});
    const diff = targetSecNum - (durResult.now || 12);
    const key = diff < 0 ? 'ArrowLeft' : 'ArrowRight';
    for (let k = 0; k < Math.abs(diff); k++) {
      await p.keyboard.press(key);
      await FlowEgo.waitMs(60);
    }
  } else if (durResult.via === 'none') {
    // 콤보박스 드롭다운 폴백
    const opened = await p.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button, [role="combobox"]')).find(el => el.offsetParent !== null && /\d+초/.test(el.innerText || ''));
      if (btn) { btn.click(); return true; }
      return false;
    });
    if (opened) {
      await FlowEgo.waitMs(300);
      await p.evaluate((durLabel) => {
        const opt = Array.from(document.querySelectorAll('[role="menuitemradio"], [role="option"], [role="menuitem"], button')).find(el => el.offsetParent !== null && (el.innerText || '').trim().includes(durLabel));
        if (opt) opt.click();
      }, targetDurStr);
    }
  }

  await FlowEgo.waitMs(350);
  await FlowEgo.closePopovers(p);
  await FlowEgo.waitMs(300);

  const chipText = await p.evaluate(() => {
    const b = document.querySelector('button[aria-label="설정 트리거"]');
    return b ? (b.innerText || '').trim() : '';
  });
  console.log('STATUS:Flow 설정 확인 → ' + chipText.replace(/\\s+/g, ' '));
  return chipText;
}

async function uploadStartAndFire(p, filePath, promptText, label) {
  await FlowEgo.focusPage(p);
  await FlowEgo.closePopovers(p);
  await FlowEgo.waitMs(250);

  // ★ 핵심 순서: 1) 프롬프트를 먼저 입력한다! (typePromptSafe 내부 '프롬프트 지우기'가 시작 사진을 날리는 사고 원천 차단!)
  await typePromptDynamicSafe(p, promptText);
  await FlowEgo.waitMs(350);

  // 2) '시작' 슬롯 열어 원본 이미지 업로드 & 장착
  await p.click('loc=role:button[name="시작"]', {label: label + ' open start'});
  await FlowEgo.waitMs(650);

  const [chooser] = await Promise.all([
    p.waitForFileChooser({timeout: 12000}),
    p.click('loc=role:button[name*="미디어 업로드"]', {label: label + ' upload'}),
  ]);
  await chooser.setFiles(filePath);

  // 업로드 완료 대기 ('업로드 중' 사라지고 '프롬프트에 추가' 또는 실제 이미지 썸네일이 뜰 때까지)
  for (let w = 0; w < 30; w++) {
    await FlowEgo.waitMs(800);
    const st = await p.evaluate(() => {
      const busy = document.querySelectorAll('[role="progressbar"], [aria-busy="true"]').length;
      const opts = Array.from(document.querySelectorAll('[role="option"]')).filter(x => x.offsetParent !== null);
      const uploadingOpt = opts.some(x => /업로드 중|uploading/i.test(x.innerText || ''));
      const readyOpt = opts.some(x => !/업로드 중|uploading/i.test(x.innerText || '') && (x.innerText || '').trim().length > 0);
      const addBtn = Array.from(document.querySelectorAll('button')).find(b => b.offsetParent !== null && (b.innerText || '').trim() === '프롬프트에 추가');
      return {busy, uploadingOpt, readyOpt, addReady: Boolean(addBtn && !addBtn.disabled)};
    });
    if (st.busy === 0 && !st.uploadingOpt && (st.readyOpt || st.addReady)) break;
  }
  await FlowEgo.waitMs(600);

  // [role="option"] 중앙 실제 마우스 클릭
  const optRect = await p.evaluate(() => {
    const opt = Array.from(document.querySelectorAll('[role="option"]')).find(x => x.offsetParent !== null && !/업로드 중|uploading/i.test(x.innerText || ''));
    if (!opt) return null;
    const r = opt.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width)};
  });
  if (optRect && optRect.w > 0) {
    await p.mouse.click(optRect.x, optRect.y);
  }
  await FlowEgo.waitMs(900);

  // 혹시 팝업이 안 닫혔으면 '프롬프트에 추가' 버튼 실제 마우스 클릭
  const addRect = await p.evaluate(() => {
    const addBtn = Array.from(document.querySelectorAll('button')).find(b => b.offsetParent !== null && (b.innerText || '').trim() === '프롬프트에 추가' && !b.disabled);
    if (!addBtn) return null;
    const r = addBtn.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width)};
  });
  if (addRect && addRect.w > 0) {
    await p.mouse.click(addRect.x, addRect.y);
    await FlowEgo.waitMs(900);
  }
  await FlowEgo.closePopovers(p);
  await FlowEgo.waitMs(450);

  // 3) 절대 안전 가드: 빈 '시작' 버튼이 아직 남아 있으면 무조건 미장착 → 즉시 에러 중단!
  const hasEmptyStart = await p.evaluate(() => {
    return Array.from(document.querySelectorAll('button')).some(b =>
      b.offsetParent !== null && (b.innerText || '').trim() === '시작' && !b.querySelector('img')
    );
  });
  if (hasEmptyStart) {
    throw new Error('START_FRAME_NOT_ATTACHED: 시작 프레임 원본 사진이 장착되지 않아 엉뚱한 영상 생성을 차단했습니다.');
  }

  // 4) 장착 완료 즉시 생성 시작 클릭 (더 이상 프롬프트 지우기 호출 안 함!)
  const creditCheck = await checkLowCreditsSafe(p).catch(() => ({lowCredits: false}));
  if (creditCheck.lowCredits) {
    throw new Error('Google Flow 크레딧이 부족하여 영상을 생성할 수 없습니다. Flow에서 AI 크레딧을 충전하거나 월간 리셋 후 다시 시도해 주세요.');
  }
  const fired = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(
      b => b.getBoundingClientRect().width > 0 && ((b.getAttribute('aria-label') || '') === '생성 시작' || (b.innerText || '').includes('arrow_forward'))
    );
    if (btn && !btn.disabled) { btn.click(); return true; }
    return false;
  });
  await FlowEgo.waitMs(800);
  const bot = await FlowEgo.checkBot(p);
  return {label, fired, bot};
}

const {task, spaceId} = await FlowEgo.openFlowSpace(null, 'Giordano Dual-Angle 1080p');
let pages = [];
for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const initRes = await FlowEgo.init4Teams(task, [], frames.length);
    pages = initRes.pages;
    await FlowEgo.waitMs(1400);
    await Promise.all(pages.map(async pg => {
      await ensureAllMediaSafe(pg);
      await pg.waitForSelector('css:[role="textbox"]', {timeout: 20000}).catch(() => {});
    }));
    await FlowEgo.waitMs(800);
    break;
  } catch (err) {
    if (attempt === 1) throw err;
    console.log('STATUS:Flow 페이지 리다이렉트 안정화 대기 후 재연결 중…');
    await FlowEgo.waitMs(2500);
  }
}
for (let i = 0; i < pages.length; i++) {
  await setVideoSettingsSafe(pages[i], ${safeDurSec}, durStr);
}

for (let i = 0; i < frames.length; i++) {
  console.log('STATUS:구도 ' + (i + 1) + '/' + frames.length + ' 시작 프레임 업로드 및 생성 발사 중…');
  const r = await uploadStartAndFire(pages[i], frames[i], prompts[i], 'ANGLE_' + (i + 1));
  if (r.bot) {
    await task.finish({keep: []});
    throw new Error('Google Flow 봇 확인이 감지되어 즉시 중단했습니다.');
  }
}

console.log('STATUS:' + frames.length + '개 구도 ' + durStr + ' 영상 병렬 렌더링 대기 중…');
const genDeadline = Date.now() + 180000;
while (Date.now() < genDeadline) {
  const states = await Promise.all(pages.map(p => FlowEgo.countCompletedVideos(p)));
  if (states.every(s => s.playCount >= 1 && s.inProgressCount === 0)) break;
  await FlowEgo.waitMs(4000);
}

console.log('STATUS:무료 1080p 업스케일 일괄 다운로드 시작…');
const promptRules = [
  ['ANGLE_1', 'steps forward'],
  ['ANGLE_2', '85mm gimbal push-in'],
  ['ANGLE_3', 'arc-orbit gimbal'],
];
await FlowEgo.trigger1080pAll(pages, promptRules, 1, path.join(workDir, 'flow_manifest.json'));

const downloaded = [];
const dlDeadline = Date.now() + 90000;
while (Date.now() < dlDeadline) {
  const now = fs.readdirSync(downloadsDir).filter(f => !beforeFiles.has(f) && /\\.mp4$/i.test(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
  if (now.length >= frames.length) {
    await FlowEgo.waitMs(1500);
    for (const f of now.sort()) downloaded.push(path.join(downloadsDir, f));
    break;
  }
  await FlowEgo.waitMs(2500);
}
if (!downloaded.length) {
  const now = fs.readdirSync(downloadsDir).filter(f => !beforeFiles.has(f) && /\\.mp4$/i.test(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
  for (const f of now.sort()) downloaded.push(path.join(downloadsDir, f));
}

fs.writeFileSync(resultJsonPath, JSON.stringify({spaceId, downloaded}, null, 2), 'utf8');
await task.finish({keep: []});
console.log('DUAL_ANGLE_DONE:' + downloaded.length);
`;

  await writeFile(scriptPath, scriptSource, 'utf8');
  onStatus(`Ego Lite ${preparedFrames.length}팀 병렬 Flow ${durStr} × ${preparedFrames.length}구도 (1080p) 실행 중…`);

  const egoExe = findEgoBrowserExe();
  const importExpr = `await import(${JSON.stringify(pathToFileURL(scriptPath).href)})`;

  await new Promise((resolve, reject) => {
    const child = spawn(egoExe, ['nodejs', '-e', importExpr], {
      cwd: workDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stdout.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.startsWith('STATUS:')) onStatus(line.slice(7).trim());
      }
    });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('멀티구도 Flow 생성 제한 시간(5분)을 초과했습니다.'));
    }, 300000);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Ego Lite 실행 오류 (종료 코드 ${code})`));
    });
  });

  if (!fs.existsSync(resultJsonPath)) {
    throw new Error('멀티구도 Flow 다운로드 결과 파일을 확인하지 못했습니다.');
  }
  const parsed = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
  const files = (parsed.downloaded || []).filter(p => p && fs.existsSync(p));
  if (!files.length) {
    throw new Error('1080p 영상 다운로드를 감지하지 못했습니다. Downloads 폴더를 확인해 주세요.');
  }
  return {files, durationSec: Math.max(4, Math.min(6, Math.round(Number(durationSec) || 6)))};
}
