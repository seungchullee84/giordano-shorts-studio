import fs from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

/**
 * 내장 고속 30fps 모션그래픽 엔진 (외부 CLI 의존 0% · Playwright + FFmpeg 투명 오버레이)
 * - 자막 큐별: 골드 액센트 바 와이프 → 배지 탄성 팝업 → 메인 카피 키네틱 슬라이드업 → 가격/취소선 애니메이션 → 컬러칩 도미노 등장
 * - 엔딩 카드: 2.5초 백화점 CF 시네마틱 풀 시퀀스 (로고 → 골드 라인 확장 → 상품명/가격/컬러칩/CTA 순차 등장)
 */

const MOTION_FPS = 30;
const CAPTION_INTRO_FRAMES = 15; // 0.50초 등장 모션
const ENDING_INTRO_FRAMES = 34;  // 1.13초 시네마틱 엔딩 모션

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 자막 1개 큐의 등장 모션 프레임(15장 투명 PNG)을 단일 Playwright 탭에서 초고속 캡처하고,
 * FFmpeg로 [등장 0.50초 + 유지 + 부드러운 퇴장 0.35초] 투명 알파 영상(.mov)으로 인코딩한다.
 */
export async function renderMotionCaptionClip({
  page,
  runFFmpeg,
  workDir,
  index,
  cue,
  durationSec,
  baseCss,
  headSize,
  headInner,
  subInner,
  cleanColors,
  isBlackBandMode,
  priceInfo,
  fps = MOTION_FPS,
}) {
  const cueDir = path.join(workDir, `mg-cue-${String(index).padStart(2, '0')}`);
  await mkdir(cueDir, {recursive: true});

  const showPriceStrike = Boolean(priceInfo?.show && priceInfo?.strikeText && cue.subText && cue.subText.includes(priceInfo.highlightText));

  const motionCss = `
    .mg-accent-line {
      width: 68px;
      height: 3.5px;
      border-radius: 999px;
      background: linear-gradient(90deg, #f3d299 0%, #fff4db 65%, rgba(243, 210, 153, 0.25) 100%);
      transform-origin: left center;
      box-shadow: 0 0 12px rgba(243, 210, 153, 0.55);
      margin-bottom: 2px;
    }
    .mg-price-row {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .mg-strike-wrap {
      position: relative;
      display: inline-block;
      color: rgba(255, 248, 238, 0.62);
      font-size: 28px;
      font-weight: 500;
    }
    .mg-strike-line {
      position: absolute;
      left: -3px;
      right: -3px;
      top: 52%;
      height: 2.5px;
      background: #f87171;
      transform-origin: left center;
      transform: scaleX(0);
    }
    .mg-price-badge {
      display: inline-flex;
      align-items: center;
      padding: 4px 12px;
      border-radius: 999px;
      background: #f3d299;
      color: #161412;
      font-size: 22px;
      font-weight: 800;
      letter-spacing: -0.01em;
    }
    .mg-anim { will-change: transform, opacity; }
  `;

  const colorChipsHtml = cue.renderColorRow
    ? `<div class="color-row">${cleanColors.map((col, ci) =>
      `<span class="color-chip mg-anim" data-mg="chip" data-ci="${ci}"><span class="swatch" style="background:${escapeHtml(col.hex || '#888')}"></span>${escapeHtml(col.name)}</span>`
    ).join('')}</div>`
    : '';

  const priceExtraHtml = showPriceStrike
    ? `<div class="mg-price-row mg-anim" data-mg="price">${priceInfo.badgeText ? `<span class="mg-price-badge">${escapeHtml(priceInfo.badgeText)}</span>` : ''}<span class="mg-strike-wrap">${escapeHtml(priceInfo.strikeText)}<span class="mg-strike-line" data-mg="strike"></span></span></div>`
    : '';

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}\n${motionCss}</style></head><body>
    <div class="bottom-grad mg-anim" data-mg="grad"></div>
    <div class="caption-box">
      ${!isBlackBandMode ? '<div class="mg-accent-line mg-anim" data-mg="line"></div>' : ''}
      ${cue.badge ? `<div class="eyebrow mg-anim" data-mg="badge">${escapeHtml(cue.badge)}</div>` : ''}
      ${cue.mainText ? `<div class="headline mg-anim" data-mg="head" style="font-size:${headSize}px;">${headInner}</div>` : ''}
      ${priceExtraHtml}
      ${cue.subText ? `<div class="subline mg-anim" data-mg="sub">${subInner}</div>` : ''}
      ${colorChipsHtml}
    </div>
    <script>
      function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
      function easeOutCubic(x) { return 1 - Math.pow(1 - clamp01(x), 3); }
      function easeOutBack(x) {
        const t = clamp01(x);
        const c1 = 1.45;
        const c3 = c1 + 1;
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      }
      window.__setMGProgress = function(sec) {
        const grad = document.querySelector('[data-mg="grad"]');
        if (grad) grad.style.opacity = String(easeOutCubic(sec / 0.25));

        const line = document.querySelector('[data-mg="line"]');
        if (line) {
          const p = easeOutCubic(sec / 0.22);
          line.style.transform = 'scaleX(' + p.toFixed(4) + ')';
          line.style.opacity = String(clamp01(sec / 0.10));
        }

        const badge = document.querySelector('[data-mg="badge"]');
        if (badge) {
          const p = easeOutBack((sec - 0.03) / 0.26);
          const o = easeOutCubic((sec - 0.03) / 0.18);
          badge.style.opacity = String(o);
          badge.style.transform = 'translateY(' + ((1 - p) * 14).toFixed(2) + 'px) scale(' + (0.9 + 0.1 * p).toFixed(4) + ')';
        }

        const head = document.querySelector('[data-mg="head"]');
        if (head) {
          const p = easeOutCubic((sec - 0.08) / 0.30);
          head.style.opacity = String(p);
          head.style.transform = 'translateY(' + ((1 - p) * 28).toFixed(2) + 'px)';
        }

        const price = document.querySelector('[data-mg="price"]');
        if (price) {
          const p = easeOutBack((sec - 0.16) / 0.28);
          const o = easeOutCubic((sec - 0.16) / 0.20);
          price.style.opacity = String(o);
          price.style.transform = 'translateY(' + ((1 - p) * 18).toFixed(2) + 'px)';
        }
        const strike = document.querySelector('[data-mg="strike"]');
        if (strike) {
          const p = easeOutCubic((sec - 0.24) / 0.22);
          strike.style.transform = 'scaleX(' + p.toFixed(4) + ')';
        }

        const sub = document.querySelector('[data-mg="sub"]');
        if (sub) {
          const p = easeOutCubic((sec - 0.18) / 0.28);
          sub.style.opacity = String(p);
          sub.style.transform = 'translateY(' + ((1 - p) * 20).toFixed(2) + 'px)';
        }

        document.querySelectorAll('[data-mg="chip"]').forEach(el => {
          const ci = Number(el.getAttribute('data-ci') || 0);
          const start = 0.18 + ci * 0.055;
          const p = easeOutBack((sec - start) / 0.24);
          const o = easeOutCubic((sec - start) / 0.16);
          el.style.opacity = String(o);
          el.style.transform = 'translateY(' + ((1 - p) * 16).toFixed(2) + 'px) scale(' + (0.86 + 0.14 * p).toFixed(4) + ')';
        });
      };
    </script>
  </body></html>`;

  await page.setContent(html, {waitUntil: 'load'});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});

  for (let f = 0; f < CAPTION_INTRO_FRAMES; f++) {
    const sec = f === CAPTION_INTRO_FRAMES - 1 ? 1.0 : (f / fps);
    await page.evaluate(s => window.__setMGProgress(s), sec);
    const frameFile = path.join(cueDir, `f_${String(f).padStart(3, '0')}.png`);
    await page.screenshot({path: frameFile, omitBackground: true});
  }

  const span = Math.max(0.8, Number(durationSec) || 2.2);
  const introSec = CAPTION_INTRO_FRAMES / fps;
  const holdPadSec = Math.max(0.05, Number((span - introSec).toFixed(3)));
  const fadeOutDur = Number(Math.min(0.36, Math.max(0.22, span * 0.18)).toFixed(2));
  const fadeOutSt = Number(Math.max(introSec, span - fadeOutDur).toFixed(3));
  const outMov = path.join(workDir, `mg-cue-${String(index).padStart(2, '0')}.mov`);

  await runFFmpeg([
    '-y',
    '-framerate', String(fps),
    '-i', path.join(cueDir, 'f_%03d.png'),
    '-vf', `format=rgba,tpad=stop_mode=clone:stop_duration=${holdPadSec},fade=t=out:st=${fadeOutSt}:d=${fadeOutDur}:alpha=1`,
    '-t', String(Number(span.toFixed(3))),
    '-c:v', 'qtrle',
    '-r', String(fps),
    outMov,
  ]);

  return outMov;
}

/**
 * 2.5초 시네마틱 엔딩 카드 풀 모션그래픽 영상(seg-ending.mp4)을 생성한다.
 * - 로고 → 중앙 골드 라인 확장 → 상품명/품번 키네틱 등장 → 정가 취소선 + 골드 행사가 팝업 → 컬러칩 도미노 → CTA 등장
 */
export async function renderMotionEndingVideo({
  page,
  runFFmpeg,
  workDir,
  endingSec = 2.5,
  width = 1080,
  height = 1920,
  fps = MOTION_FPS,
  theme,
  sansFont,
  endingPadCss,
  endingGapCss,
  endNameSize,
  showLogo,
  logoDataUrl,
  storeName,
  cleanName,
  cleanStyle,
  showPrice,
  priceInfo,
  cleanPrice,
  cleanMaterial,
  showColors,
  cleanColors,
  storeUrl,
}) {
  const endDir = path.join(workDir, 'mg-ending-frames');
  await mkdir(endDir, {recursive: true});

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px; height: ${height}px;
      background: ${theme.endingBg};
      font-family: ${sansFont};
      color: #f6f1e9;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      padding: ${endingPadCss}; text-align: center; gap: ${endingGapCss};
      -webkit-font-smoothing: antialiased;
      font-synthesis: none;
      overflow: hidden;
    }
    .store-pill {
      font-family: ${sansFont};
      font-size: 21px; font-weight: 500; letter-spacing: 0.16em;
      color: rgba(236, 212, 174, 0.92);
      padding: 9px 26px; border-radius: 999px;
      border: 1px solid rgba(236, 212, 174, 0.34);
      background: rgba(255, 255, 255, 0.03);
    }
    .logo-card {
      background: rgba(255, 255, 255, 0.96);
      padding: 18px 42px; border-radius: 999px;
      box-shadow: 0 18px 46px rgba(0,0,0,0.38);
    }
    .logo-card img { height: 28px; display: block; }
    .divider {
      width: 92px; height: 2px;
      background: linear-gradient(90deg, transparent, #f3d299, transparent);
      transform-origin: center center;
    }
    .name {
      font-family: ${theme.endingNameFont};
      font-size: ${endNameSize}px; font-weight: ${theme.endingNameWeight};
      line-height: 1.35; letter-spacing: -0.02em;
      word-break: keep-all; text-wrap: balance; color: #fffbf4;
    }
    .meta { font-size: 25px; color: rgba(218, 206, 189, 0.88); letter-spacing: 0.12em; font-weight: 400; }
    .price {
      font-family: ${theme.endingNameFont};
      font-size: 46px; font-weight: 700; color: #f3d299; letter-spacing: 0.01em;
      display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 14px;
    }
    .price-strike-wrap {
      position: relative; display: inline-block;
      font-size: 28px; font-weight: 500; color: rgba(235, 224, 208, 0.58);
    }
    .price-strike-bar {
      position: absolute; left: -4px; right: -4px; top: 52%; height: 2.5px;
      background: #f87171; transform-origin: left center; transform: scaleX(0);
    }
    .price-badge-pill {
      font-family: ${sansFont}; font-size: 22px; font-weight: 800;
      color: #161412; background: #f3d299; padding: 6px 16px; border-radius: 999px;
    }
    .material {
      font-size: 24px; font-weight: 400; color: rgba(240, 232, 220, 0.9);
      padding: 11px 26px; border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.04);
    }
    .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; max-width: 860px; }
    .chip { display: inline-flex; align-items: center; gap: 9px; font-size: 22px; font-weight: 500; padding: 9px 18px; border-radius: 999px; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.16); }
    .dot { width: 20px; height: 20px; border-radius: 50%; border: 1.5px solid rgba(255,255,255,0.82); }
    .ending-cta {
      margin-top: 8px; padding: 15px 34px; border-radius: 999px;
      background: rgba(235, 208, 166, 0.16); border: 1.5px solid rgba(235, 208, 166, 0.58);
      color: #f9e6c6; font-family: ${sansFont}; font-size: 24px; font-weight: 600;
      letter-spacing: 0.01em; word-break: keep-all;
    }
  </style></head><body>
    ${showLogo ? `<div class="store-pill" data-em="store">${escapeHtml(storeName || '동탄롯데 지오다노')}</div>` : ''}
    ${showLogo && logoDataUrl ? `<div class="logo-card" data-em="logo"><img src="${logoDataUrl}" alt="GIORDANO"></div>` : ''}
    <div class="divider" data-em="div"></div>
    ${cleanName ? `<div class="name" data-em="name">${escapeHtml(cleanName)}</div>` : ''}
    ${cleanStyle ? `<div class="meta" data-em="meta">STYLE NO. ${escapeHtml(cleanStyle)}</div>` : ''}
    ${showPrice ? `<div class="price" data-em="price">${priceInfo.badgeText ? `<span class="price-badge-pill">${escapeHtml(priceInfo.badgeText)}</span>` : ''}${priceInfo.strikeText ? `<span class="price-strike-wrap">${escapeHtml(priceInfo.strikeText)}<span class="price-strike-bar" data-em="strike"></span></span>` : ''}<span>${escapeHtml(cleanPrice)}</span></div>` : ''}
    ${cleanMaterial ? `<div class="material" data-em="mat">${escapeHtml(cleanMaterial)}</div>` : ''}
    ${showColors ? `<div class="chips">${cleanColors.map((c, ci) => `<span class="chip" data-em="chip" data-ci="${ci}"><span class="dot" style="background:${escapeHtml(c.hex || '#888')}"></span>${escapeHtml(c.name)}</span>`).join('')}</div>` : ''}
    ${storeUrl ? `<div class="ending-cta" data-em="cta">${escapeHtml(cleanStyle ? `프로필 · 아래 링크에서 품번 ${cleanStyle} 바로 구매` : `프로필 · 아래 링크에서 ${storeName || '동탄롯데 지오다노'} 바로 구매`)}</div>` : ''}
    <script>
      function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
      function easeOutCubic(x) { return 1 - Math.pow(1 - clamp01(x), 3); }
      function easeOutBack(x) {
        const t = clamp01(x);
        const c1 = 1.45;
        const c3 = c1 + 1;
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
      }
      function animRise(sel, sec, start, dur, dist, useBack) {
        const el = document.querySelector(sel);
        if (!el) return;
        const p = useBack ? easeOutBack((sec - start) / dur) : easeOutCubic((sec - start) / dur);
        const o = easeOutCubic((sec - start) / (dur * 0.72));
        el.style.opacity = String(o);
        el.style.transform = 'translateY(' + ((1 - p) * dist).toFixed(2) + 'px) scale(' + (useBack ? (0.92 + 0.08 * p) : 1).toFixed(4) + ')';
      }
      window.__setEndProgress = function(sec) {
        animRise('[data-em="store"]', sec, 0.00, 0.28, 16, false);
        animRise('[data-em="logo"]', sec, 0.08, 0.30, 18, true);
        const div = document.querySelector('[data-em="div"]');
        if (div) {
          const p = easeOutCubic((sec - 0.16) / 0.34);
          div.style.opacity = String(p);
          div.style.transform = 'scaleX(' + p.toFixed(4) + ')';
        }
        animRise('[data-em="name"]', sec, 0.24, 0.34, 24, false);
        animRise('[data-em="meta"]', sec, 0.34, 0.28, 16, false);
        animRise('[data-em="price"]', sec, 0.42, 0.34, 22, true);
        const strike = document.querySelector('[data-em="strike"]');
        if (strike) {
          strike.style.transform = 'scaleX(' + easeOutCubic((sec - 0.56) / 0.26).toFixed(4) + ')';
        }
        animRise('[data-em="mat"]', sec, 0.52, 0.28, 16, false);
        document.querySelectorAll('[data-em="chip"]').forEach(el => {
          const ci = Number(el.getAttribute('data-ci') || 0);
          const st = 0.58 + ci * 0.06;
          const p = easeOutBack((sec - st) / 0.26);
          const o = easeOutCubic((sec - st) / 0.18);
          el.style.opacity = String(o);
          el.style.transform = 'translateY(' + ((1 - p) * 16).toFixed(2) + 'px) scale(' + (0.86 + 0.14 * p).toFixed(4) + ')';
        });
        animRise('[data-em="cta"]', sec, 0.78, 0.32, 18, false);
      };
    </script>
  </body></html>`;

  await page.setContent(html, {waitUntil: 'load'});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});

  for (let f = 0; f < ENDING_INTRO_FRAMES; f++) {
    const sec = f === ENDING_INTRO_FRAMES - 1 ? 2.0 : (f / fps);
    await page.evaluate(s => window.__setEndProgress(s), sec);
    await page.screenshot({path: path.join(endDir, `e_${String(f).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 94});
  }

  const introSec = ENDING_INTRO_FRAMES / fps;
  const padSec = Math.max(0.2, Number((endingSec - introSec).toFixed(3)));
  const fadeOutSt = Math.max(0.6, Number((endingSec - 0.45).toFixed(3)));
  const outMp4 = path.join(workDir, 'seg-ending.mp4');

  await runFFmpeg([
    '-y',
    '-framerate', String(fps),
    '-i', path.join(endDir, 'e_%03d.jpg'),
    '-f', 'lavfi',
    '-t', String(endingSec),
    '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-vf', `tpad=stop_mode=clone:stop_duration=${padSec},fade=t=out:st=${fadeOutSt}:d=0.45,format=yuv420p`,
    '-t', String(endingSec),
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '19',
    '-r', String(fps),
    '-c:a', 'aac',
    '-b:a', '192k',
    '-shortest',
    outMp4,
  ]);

  return fs.existsSync(outMp4) ? outMp4 : null;
}
