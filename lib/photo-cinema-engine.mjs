import fs from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {createOfficialCutout} from './cutout.mjs';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;

function escapeXml(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 공식몰 스튜디오 사진이 2.5D 배경 분리(패럴랙스)에 100% 안전한지 자동 판별한다.
 * - 매장 마네킨/일반 배경, 흰 옷 + 흰 배경(대비 부족)은 자동으로 false 반환 → 원본 풀프레임 카메라 모션 유지.
 * - 옷 경계 손상·구멍 위험 0%를 최우선으로 한다.
 */
export async function canSafelyUse25DParallax(asset) {
  if (!asset || asset.mediaType !== 'image' || !asset.filePath || !fs.existsSync(asset.filePath)) {
    return {safe: false, reason: 'no-image'};
  }
  if (asset.kind === 'mannequin' || asset.kind === 'split-showcase' || asset.isPrebuiltCanvas) {
    return {safe: false, reason: 'keep-original-scene'};
  }
  if (asset.kind !== 'official' && !asset.useCutout) {
    return {safe: false, reason: 'non-official'};
  }

  try {
    const {data, info} = await sharp(asset.filePath)
      .rotate()
      .resize(120, 160, {fit: 'fill'})
      .removeAlpha()
      .raw()
      .toBuffer({resolveWithObject: true});
    const {width: w, height: h, channels: ch} = info;

    // 1) 4면 가장자리 배경색 균일도 측정
    const edgeSamples = [];
    const pushPixel = (x, y) => {
      const i = (y * w + x) * ch;
      edgeSamples.push([data[i], data[i + 1], data[i + 2]]);
    };
    for (let x = 0; x < w; x += 2) {
      pushPixel(x, 0);
      pushPixel(x, 2);
      pushPixel(x, h - 1);
    }
    for (let y = 0; y < h; y += 2) {
      pushPixel(0, y);
      pushPixel(w - 1, y);
    }

    const avgBg = [0, 0, 0];
    for (const s of edgeSamples) {
      avgBg[0] += s[0];
      avgBg[1] += s[1];
      avgBg[2] += s[2];
    }
    avgBg[0] /= edgeSamples.length || 1;
    avgBg[1] /= edgeSamples.length || 1;
    avgBg[2] /= edgeSamples.length || 1;

    let bgDev = 0;
    for (const s of edgeSamples) {
      bgDev += Math.hypot(s[0] - avgBg[0], s[1] - avgBg[1], s[2] - avgBg[2]);
    }
    bgDev /= edgeSamples.length || 1;
    const bgLuma = avgBg[0] * 0.299 + avgBg[1] * 0.587 + avgBg[2] * 0.114;

    if (bgDev > 22 || bgLuma < 165) {
      return {safe: false, reason: 'backdrop-not-uniform', bgDev: Number(bgDev.toFixed(1)), bgLuma: Number(bgLuma.toFixed(1))};
    }

    // 2) 중앙 의류 영역과 배경색 대비 측정 (흰옷 + 흰배경 안전 차단)
    let centerDiffSum = 0;
    let centerCount = 0;
    let veryCloseCount = 0;
    for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.72); y += 2) {
      for (let x = Math.floor(w * 0.30); x < Math.floor(w * 0.70); x += 2) {
        const i = (y * w + x) * ch;
        const d = Math.hypot(data[i] - avgBg[0], data[i + 1] - avgBg[1], data[i + 2] - avgBg[2]);
        centerDiffSum += d;
        centerCount++;
        if (d < 28) veryCloseCount++;
      }
    }
    const meanContrast = centerDiffSum / (centerCount || 1);
    const closeRatio = veryCloseCount / (centerCount || 1);

    if (meanContrast < 38 || closeRatio > 0.48) {
      return {
        safe: false,
        reason: 'low-garment-contrast',
        meanContrast: Number(meanContrast.toFixed(1)),
        closeRatio: Number(closeRatio.toFixed(2)),
      };
    }

    return {
      safe: true,
      bgHex: `#${[avgBg[0], avgBg[1], avgBg[2]].map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`,
      meanContrast: Number(meanContrast.toFixed(1)),
    };
  } catch {
    return {safe: false, reason: 'analyze-error'};
  }
}

/**
 * 원본 고해상도 사진에서 옷의 핵심 영역(상의 몸판·카라 / 하의 허리·핏)을
 * 픽셀 왜곡 없이 깨끗하게 크롭한 '매크로 디테일 컷'을 생성한다.
 */
export async function createOriginalGarmentMacroCrop(asset, outPath, garmentCategory = 'top') {
  if (!asset?.filePath || !fs.existsSync(asset.filePath)) return null;
  try {
    const meta = await sharp(asset.filePath).rotate().metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w < 480 || h < 600) return null;

    // 상의·아우터는 상체 몸판/넥라인 중심, 하의는 허리~허벅지 핏 중심
    const cropW = Math.max(360, Math.round(w * 0.68));
    const cropH = Math.max(460, Math.round(h * 0.56));
    const left = Math.max(0, Math.min(w - cropW, Math.round((w - cropW) / 2)));
    const topRatio = garmentCategory === 'bottom' ? 0.36 : 0.16;
    const top = Math.max(0, Math.min(h - cropH, Math.round(h * topRatio)));

    await sharp(asset.filePath)
      .rotate()
      .extract({left, top, width: cropW, height: cropH})
      .jpeg({quality: 96})
      .toFile(outPath);

    return {
      ...asset,
      id: `${asset.id || 'asset'}-macro`,
      label: `${asset.label || '의류'} 디테일 클로즈업`,
      filePath: outPath,
      isMacroDetail: true,
      useCutout: false,
      cutoutPath: null,
    };
  } catch {
    return null;
  }
}

/**
 * 역동적 사진 시네마 모드 전용 (옷 중심 탄성 클로즈업 ↔ 와이드 펀치 줌 1.0x ↔ 1.26x):
 * - 얼굴이 잘려도 상관없이 '홍보하는 옷'을 화면 주인공으로 두고,
 *   초반 24% 구간에 탄력 있게 치고 들어오는 릴스 스타일 클로즈업↔와이드 스피드 램프 무빙을 적용한다.
 * - 옷 픽셀 변형 0%, 강체 카메라 줌/이동만 사용.
 */
export function buildDynamicPhotoZoompanExpr(clipIndex, frames, garmentCategory = 'top', isMacroDetail = false) {
  const N = Math.max(24, frames);
  const snapFrames = Math.max(7, Math.round(N * 0.24));
  const u = `min(1,on/${snapFrames})`;
  const p = `(0.70*(1-pow(1-${u},3))+0.30*(on/${N}))`;
  // 옷 중심 포커스 (얼굴은 잘려도 OK, 상의는 가슴/몸통, 하의는 허리~무릎 중심)
  const focusY = garmentCategory === 'bottom'
    ? `(ih-ih/zoom)*0.68`
    : `(ih-ih/zoom)*0.42`;

  if (isMacroDetail) {
    return {
      z: `1.04+0.18*${p}`,
      x: `(iw-iw/zoom)*(0.45+0.10*${p})`,
      y: `(ih-ih/zoom)*(0.50-0.06*${p})`,
    };
  }

  const mode = clipIndex % 6;
  if (mode === 0) {
    // 1. 와이드 → 옷 미디엄 클로즈업 펀치 줌인 (1.00 -> 1.26)
    return {
      z: `1+0.26*${p}`,
      x: `iw/2-(iw/zoom/2)`,
      y: focusY,
    };
  }
  if (mode === 1) {
    // 2. 옷 클로즈업 → 시원한 와이드 풀백 리빌 (1.26 -> 1.00)
    return {
      z: `1.26-0.26*${p}`,
      x: `iw/2-(iw/zoom/2)`,
      y: focusY,
    };
  }
  if (mode === 2) {
    // 3. 의류 주인공 수직 룩북 스윕 (하의: 허리→밑단 / 상의: 밑단→목선)
    const yExpr = garmentCategory === 'bottom'
      ? `(ih-ih/zoom)*(0.28+0.56*${p})`
      : `(ih-ih/zoom)*(0.66-0.42*${p})`;
    return {
      z: `1.22`,
      x: `iw/2-(iw/zoom/2)`,
      y: yExpr,
    };
  }
  if (mode === 3) {
    // 4. 클로즈업 대각선 슬라이드 + 푸시인 (좌→우)
    return {
      z: `1.12+0.12*${p}`,
      x: `(iw-iw/zoom)*(0.15+0.70*${p})`,
      y: focusY,
    };
  }
  if (mode === 4) {
    // 5. 역방향 와이드아웃 팬 (1.24 -> 1.04, 우→좌)
    return {
      z: `1.24-0.20*${p}`,
      x: `(iw-iw/zoom)*(0.85-0.70*${p})`,
      y: focusY,
    };
  }
  // 6. 멀티컬러 4분할 스냅 안착 (1.08 -> 1.00, 각 타일 안 잘림)
  return {
    z: `1.08-0.08*${p}`,
    x: `iw/2-(iw/zoom/2)`,
    y: `ih/2-(ih/zoom/2)`,
  };
}

/**
 * 역동적 사진 시네마 전용 전환 선택:
 * - 다른 컬러로 바뀔 때는 화면이 쓱 밀리며 색이 교체되는 wipeleft / wiperight (컬러 와이프 리빌)
 * - 같은 컬러 구도 변경은 smoothleft / smoothup / slideleft 로 경쾌한 리듬 유지
 */
export function pickDynamicPhotoTransition(prevClip, nextClip, stepIdx, isBeforeEnding) {
  if (isBeforeEnding) return 'fade';
  const prevColor = String(prevClip?.asset?.colorName || prevClip?.asset?.colorCode || '').trim();
  const nextColor = String(nextClip?.asset?.colorName || nextClip?.asset?.colorCode || '').trim();
  if (prevColor && nextColor && prevColor !== nextColor) {
    return stepIdx % 2 === 0 ? 'wipeleft' : 'wiperight';
  }
  if (nextClip?.asset?.isMacroDetail) {
    return 'smoothup';
  }
  const cycle = ['smoothleft', 'smoothup', 'smoothright', 'wipeleft'];
  return cycle[stepIdx % cycle.length];
}

/**
 * 2.5D 입체 패럴랙스 세그먼트 생성:
 * - 배경 레이어(따뜻한 스튜디오 그라데이션 + 은은한 GIORDANO 에디토리얼 워터마크)와
 *   전경 레이어(원본 모델·의류 100% 무손상 투명 PNG)를 분리해 서로 다른 방향·속도로 이동시킨다.
 * - 옷 픽셀은 단 1%도 변형·재창작하지 않는다.
 */
export async function encodeDynamic25DSegment({
  asset,
  duration,
  motionIndex,
  frameLayoutObj,
  frameLayoutKey,
  garmentCategory,
  studioTone = '#efeae2',
  workDir,
  segOut,
  runFFmpeg,
  segVideoCodecArgs,
}) {
  const stageH = frameLayoutObj.stageH || HEIGHT;
  const stageY = frameLayoutObj.stageY || 0;
  const isShoppingSafe = frameLayoutKey === 'shoppinglive-safe';
  const safeTop = isShoppingSafe ? (frameLayoutObj.topSafeH || 260) : 80;
  const safeBottom = isShoppingSafe ? (frameLayoutObj.bottomSafeH || 560) : 120;
  const usableH = Math.max(640, stageH - (isShoppingSafe ? safeTop + safeBottom : 140));

  const segTag = path.basename(segOut, '.mp4');
  let cutoutOut = asset.cutoutPath && fs.existsSync(asset.cutoutPath) ? asset.cutoutPath : '';

  if (!cutoutOut) {
    const cutRes = await createOfficialCutout(asset.filePath, workDir, `cutout25d-${segTag}`);
    if (cutRes?.warning) {
      throw new Error(`2.5D 누끼 안전 가드 폴백: ${cutRes.warning}`);
    }
    cutoutOut = cutRes?.cutoutPath || '';
  }
  if (!cutoutOut || !fs.existsSync(cutoutOut)) {
    throw new Error('2.5D 전경 분리 파일 없음');
  }

  // 전경 PNG(모델+옷 원본 그대로, 투명 여백 자동 트림 후 황금 안전존 규격으로 무손상 리사이즈)
  const fgPngPath = path.join(workDir, `fg25d-${segTag}.png`);
  const targetFgH = Math.min(stageH - 60, Math.round(usableH * 1.12));
  const fgMeta = await sharp(cutoutOut)
    .rotate()
    .trim({threshold: 10})
    .resize({width: 980, height: targetFgH, fit: 'inside', withoutEnlargement: false})
    .png()
    .toFile(fgPngPath);

  // 배경 레이어 (1320 x (stageH+220) 여유 캔버스 → 패럴랙스 반대 이동용)
  const bgW = WIDTH + 240;
  const bgH = stageH + 220;
  const colorLabel = escapeXml(String(asset.colorName || '').toUpperCase().slice(0, 18));
  const bgSvgPath = path.join(workDir, `bg25d-${segTag}.jpg`);
  const bgSvg = Buffer.from(`
    <svg width="${bgW}" height="${bgH}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="g" cx="50%" cy="38%" r="74%">
          <stop offset="0%" stop-color="#fdfbf8"/>
          <stop offset="55%" stop-color="${escapeXml(studioTone)}"/>
          <stop offset="100%" stop-color="#d7cec0"/>
        </radialGradient>
        <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.45"/>
          <stop offset="100%" stop-color="#c4b6a2" stop-opacity="0.18"/>
        </linearGradient>
      </defs>
      <rect width="${bgW}" height="${bgH}" fill="url(#g)"/>
      <circle cx="${Math.round(bgW * 0.5)}" cy="${Math.round(bgH * 0.36)}" r="460" fill="url(#accent)"/>
      <text x="${Math.round(bgW * 0.5)}" y="${Math.round(bgH * 0.30)}" text-anchor="middle"
            font-family="Georgia, 'Times New Roman', serif" font-size="148" font-weight="700"
            letter-spacing="18" fill="#1e1a16" fill-opacity="0.065">GIORDANO</text>
      ${colorLabel ? `<text x="${Math.round(bgW * 0.5)}" y="${Math.round(bgH * 0.37)}" text-anchor="middle"
            font-family="Arial, sans-serif" font-size="44" font-weight="700"
            letter-spacing="12" fill="#1e1a16" fill-opacity="0.09">${colorLabel}</text>` : ''}
    </svg>
  `);
  await sharp(bgSvg).jpeg({quality: 94}).toFile(bgSvgPath);

  // 시차(Parallax) 방향: 짝수 컷은 모델 우→중앙 스냅 진입 + 배경 좌 이동, 홀수 컷은 좌→중앙 스냅 진입 + 배경 우 이동
  const dir = motionIndex % 2 === 0 ? 1 : -1;
  const dur = Math.max(1.0, Number(duration || 2.0));
  const baseFgX = Math.round((WIDTH - fgMeta.width) / 2);
  const baseFgY = isShoppingSafe
    ? Math.max(safeTop - 40, Math.round(safeTop + (usableH - fgMeta.height) * (garmentCategory === 'bottom' ? 0.44 : 0.36)))
    : Math.max(20, Math.round((stageH - fgMeta.height) / 2));

  // 스피드 램프 커브: 초반 0.42초에 빠르게 스냅 안착 후 천천히 18px 드리프트
  const snapEase = `(1-pow(1-min(1,t/0.42),3))`;
  const drift = `(t/${dur.toFixed(2)})`;
  // 배경은 반대 방향으로 천천히 이동 (110px 범위)
  const bgCropX = `round(120+(${-dir})*(36*${snapEase}+44*${drift}))`;
  const bgCropY = `round(110-28*${drift})`;

  // 전경(모델+옷 원본)은 1.00 -> 1.09 부드럽게 앞으로 다가오면서 반대 방향 스냅 진입
  const fgXExpr = `${baseFgX}+round((${dir})*(78*(1-${snapEase})-22*${drift}))`;
  const fgYExpr = `${baseFgY}+round(18*(1-${snapEase})-12*${drift})`;

  // 배경은 반대 방향으로 이동 + 미세 스케일 패럴랙스, 전경(모델+옷)은 알파 100% 무손실 원본 픽셀 그대로 스피드 램프 시차 슬라이드
  const padExpr = (frameLayoutKey === 'fullscreen' || frameLayoutKey === 'shoppinglive-safe')
    ? ''
    : `,pad=${WIDTH}:${HEIGHT}:0:${stageY}:color=black`;

  const filterComplex = [
    `[0:v]crop=${WIDTH}:${stageH}:x='${bgCropX}':y='${bgCropY}',fps=${FPS}[bg]`,
    `[1:v]format=rgba,fps=${FPS}[fg]`,
    `[bg][fg]overlay=x='${fgXExpr}':y='${fgYExpr}':shortest=1${padExpr},setsar=1,format=yuv420p[vout]`,
  ].join(';');

  const args = [
    '-y',
    '-loop', '1', '-t', String(dur), '-i', bgSvgPath,
    '-loop', '1', '-t', String(dur), '-i', fgPngPath,
    '-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '2:a',
    '-t', String(dur),
    ...segVideoCodecArgs,
    '-r', String(FPS),
    '-c:a', 'aac',
    '-b:a', '192k',
    segOut,
  ];
  await runFFmpeg(args);
  return segOut;
}

/**
 * 쇼호스트 음성 길이(초)에 맞춰 사진 컷 타임라인 길이를 정밀 동기화한다.
 * - 각 사진 컷이 1.35초~2.6초 사이의 경쾌한 숏폼 리듬을 유지하면서
 *   전체 콘텐츠 길이가 쇼호스트 음성 길이와 딱 맞아떨어지도록 배분한다.
 */
export function alignPhotoClipsToNarration(clips = [], narrationDurationSec = 0, endingSec = 2.5, xfadeDur = 0.30) {
  if (!Array.isArray(clips) || !clips.length || !narrationDurationSec || narrationDurationSec < 3) {
    return clips;
  }
  // 엔딩 카드 직전~엔딩 초반까지 쇼호스트 멘트가 자연스럽게 끝나도록 본편 길이를 산출
  const targetContentSec = Math.max(8.0, Number(narrationDurationSec) - Math.min(1.6, endingSec * 0.55));
  const totalOverlap = xfadeDur * Math.max(0, clips.length - 1);
  const sumRawNeeded = targetContentSec + totalOverlap;
  const perClip = Number(Math.max(1.35, Math.min(3.4, sumRawNeeded / clips.length)).toFixed(2));

  return clips.map((clip, idx) => ({
    ...clip,
    duration: clip.asset?.kind === 'split-showcase'
      ? Number(Math.max(1.8, Math.min(2.6, perClip)).toFixed(2))
      : (idx === 0 ? Number(Math.max(1.6, perClip + 0.15).toFixed(2)) : perClip),
  }));
}
