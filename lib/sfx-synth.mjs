import fs from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

/**
 * 지오다노 숏츠등록기 v2.0 — 저작권 0% · 초고속 로컬 9종 효과음(SFX) 합성 및 랜덤 배정 엔진
 * - 외부 파일·저작권 걱정 없이 48kHz 스테레오 PCM WAV를 0.05초 만에 정밀 합성한다.
 * - 성우 목소리를 방해하지 않는 세련된 백화점 패션 CF 톤의 9종 효과음 제공:
 *   1) soft-whoosh   : 부드러운 에어 우쉬 (컷 전환)
 *   2) silk-swish    : 옷감 스치는 실크 스와이프 (의류 컬러 와이프)
 *   3) camera-shutter: 고급 필름 카메라 셔터 (매장 실물 사진 전환)
 *   4) glass-chime   : 맑은 유리 딩 차임 (오프닝 훅 / 포인트 등장)
 *   5) pop-bubble    : 경쾌한 탄성 팝 (스펙 칩 / 배지 팝업)
 *   6) subtle-tick   : 미니멀 에디토리얼 틱 (모션그래픽 리듬)
 *   7) warm-swell    : 따뜻한 시네마틱 스웰 (막판 모델 피날레 / 엔딩 진입)
 *   8) sparkle-bell  : 은은한 샴페인 스파클 벨 (행사가 / 엔딩 마무리)
 *   9) deep-snap     : 절제된 매거진 핑거 스냅 (8초 영상 -> 매장 실물 전환)
 */

const SAMPLE_RATE = 48000;

export const SFX_PRESETS = {
  'soft-whoosh': {id: 'soft-whoosh', label: '소프트 에어 우쉬', role: 'transition', durationSec: 0.42},
  'silk-swish': {id: 'silk-swish', label: '실크 패브릭 스와이프', role: 'transition', durationSec: 0.36},
  'camera-shutter': {id: 'camera-shutter', label: '필름 카메라 셔터', role: 'photo', durationSec: 0.24},
  'glass-chime': {id: 'glass-chime', label: '클린 글래스 차임', role: 'accent', durationSec: 0.55},
  'pop-bubble': {id: 'pop-bubble', label: '경쾌한 탄성 팝', role: 'accent', durationSec: 0.20},
  'subtle-tick': {id: 'subtle-tick', label: '에디토리얼 미니멀 틱', role: 'accent', durationSec: 0.14},
  'warm-swell': {id: 'warm-swell', label: '시네마틱 웜 스웰', role: 'ending', durationSec: 0.68},
  'sparkle-bell': {id: 'sparkle-bell', label: '샴페인 스파클 벨', role: 'ending', durationSec: 0.65},
  'deep-snap': {id: 'deep-snap', label: '매거진 핑거 스냅', role: 'photo', durationSec: 0.22},
};

export const ALL_SFX_IDS = Object.keys(SFX_PRESETS);

function writeStereoWav(samplesL, samplesR, outPath) {
  const numSamples = samplesL.length;
  const dataSize = numSamples * 4; // 16-bit stereo = 4 bytes/frame
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const l = Math.max(-1, Math.min(1, samplesL[i]));
    const r = Math.max(-1, Math.min(1, samplesR[i]));
    buf.writeInt16LE(Math.round(l * 32767), offset);
    buf.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  fs.writeFileSync(outPath, buf);
  return outPath;
}

function makeSeededRand(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/**
 * 지정한 SFX 프리셋 1종의 48kHz 스테레오 WAV 파일을 합성한다.
 */
export async function generateSfxWav(sfxId, outPath) {
  const spec = SFX_PRESETS[sfxId] || SFX_PRESETS['soft-whoosh'];
  await mkdir(path.dirname(outPath), {recursive: true});
  const total = Math.max(1200, Math.round(spec.durationSec * SAMPLE_RATE));
  const L = new Float32Array(total);
  const R = new Float32Array(total);
  const rand = makeSeededRand(sfxId.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7));

  let lp1 = 0;
  let lp2 = 0;
  let hpPrev = 0;

  for (let i = 0; i < total; i++) {
    const t = i / SAMPLE_RATE;
    const u = i / total;
    let sL = 0;
    let sR = 0;

    if (spec.id === 'soft-whoosh') {
      const env = Math.sin(Math.PI * u) * Math.pow(1 - u * 0.4, 1.5);
      const n = rand();
      const cutoff = 0.04 + 0.24 * Math.sin(Math.PI * u);
      lp1 += cutoff * (n - lp1);
      lp2 += cutoff * (lp1 - lp2);
      const tone = Math.sin(2 * Math.PI * (180 + 260 * u) * t) * 0.14;
      sL = (lp2 * 1.6 + tone) * env * 0.72;
      sR = (lp2 * 1.45 + tone) * env * 0.72;
    } else if (spec.id === 'silk-swish') {
      const env = Math.pow(Math.sin(Math.PI * u), 1.4);
      const n = rand();
      const hp = n - hpPrev * 0.85;
      hpPrev = n;
      lp1 += (0.14 + 0.35 * u) * (hp - lp1);
      const panL = 1 - 0.35 * u;
      const panR = 0.65 + 0.35 * u;
      sL = lp1 * env * 0.85 * panL;
      sR = lp1 * env * 0.85 * panR;
    } else if (spec.id === 'camera-shutter') {
      // 2단 미러/셔터 클릭 (0.00s + 0.065s)
      const c1 = t < 0.05 ? Math.exp(-t * 95) * (rand() * 0.7 + Math.sin(2 * Math.PI * 1900 * t) * 0.35) : 0;
      const t2 = t - 0.068;
      const c2 = t2 >= 0 && t2 < 0.09 ? Math.exp(-t2 * 70) * (rand() * 0.6 + Math.sin(2 * Math.PI * 1350 * t2) * 0.4) : 0;
      sL = (c1 + c2 * 0.88) * 0.78;
      sR = (c1 * 0.92 + c2) * 0.78;
    } else if (spec.id === 'glass-chime') {
      const env = Math.min(1, t / 0.008) * Math.exp(-t * 6.5);
      const v =
        Math.sin(2 * Math.PI * 1046.5 * t) * 0.45 +
        Math.sin(2 * Math.PI * 1568.0 * t) * 0.30 +
        Math.sin(2 * Math.PI * 2093.0 * t) * 0.16;
      sL = v * env * 0.58;
      sR = (v * 0.95 + Math.sin(2 * Math.PI * 1571.0 * t) * 0.12) * env * 0.58;
    } else if (spec.id === 'pop-bubble') {
      const env = Math.min(1, t / 0.006) * Math.exp(-t * 24);
      const freq = 320 + 520 * Math.min(1, t / 0.07);
      const v = Math.sin(2 * Math.PI * freq * t);
      sL = v * env * 0.72;
      sR = v * env * 0.72;
    } else if (spec.id === 'subtle-tick') {
      const env = Math.exp(-t * 65);
      const v = Math.sin(2 * Math.PI * 2400 * t) * 0.55 + Math.sin(2 * Math.PI * 4100 * t) * 0.25 + rand() * 0.15;
      sL = v * env * 0.55;
      sR = v * env * 0.55;
    } else if (spec.id === 'warm-swell') {
      const env = Math.pow(u, 1.8) * Math.min(1, (1 - u) * 7);
      const chord =
        Math.sin(2 * Math.PI * 261.63 * t) * 0.34 +
        Math.sin(2 * Math.PI * 329.63 * t) * 0.28 +
        Math.sin(2 * Math.PI * 392.00 * t) * 0.24 +
        Math.sin(2 * Math.PI * 523.25 * t) * 0.18;
      sL = chord * env * 0.62;
      sR = (chord * 0.94 + Math.sin(2 * Math.PI * 394.0 * t) * 0.1) * env * 0.62;
    } else if (spec.id === 'sparkle-bell') {
      const notes = [1318.5, 1568.0, 2093.0];
      let v = 0;
      for (let k = 0; k < notes.length; k++) {
        const dt = t - k * 0.065;
        if (dt >= 0) {
          v += Math.sin(2 * Math.PI * notes[k] * dt) * Math.exp(-dt * 7.5) * 0.32;
        }
      }
      sL = v * 0.65;
      sR = v * 0.65;
    } else {
      // deep-snap: 절제된 매거진 핑거 스냅
      const click = Math.exp(-t * 110) * (rand() * 0.55 + Math.sin(2 * Math.PI * 1650 * t) * 0.45);
      const body = Math.exp(-t * 36) * Math.sin(2 * Math.PI * (420 - 180 * u) * t) * 0.55;
      sL = (click + body) * 0.80;
      sR = (click * 0.94 + body) * 0.80;
    }

    L[i] = sL;
    R[i] = sR;
  }

  return writeStereoWav(L, R, outPath);
}

function pickRandomFrom(list = [], excludeSet = new Set()) {
  const pool = list.filter(x => !excludeSet.has(x));
  const cands = pool.length ? pool : list;
  return cands[Math.floor(Math.random() * cands.length)];
}

/**
 * 숏츠 타임라인 이벤트(오프닝 · 8초->매장 실물 전환 · 컷 전환 · 엔딩 진입)에 맞춰
 * 9종 효과음 중 직전 사용 ID를 피하며 4~5개 SFX 큐를 자동 랜덤 배정한다.
 */
export function buildRandomSfxCuePlan({
  clipWindows = [],
  clips = [],
  contentEndSec = 22,
  includeEnding = true,
  lastUsedSfxIds = [],
} = {}) {
  const exclude = new Set(Array.isArray(lastUsedSfxIds) ? lastUsedSfxIds : []);
  const cues = [];
  const usedThisVideo = [];

  const choose = (pool) => {
    const picked = pickRandomFrom(pool, new Set([...exclude, ...usedThisVideo]));
    usedThisVideo.push(picked);
    return picked;
  };

  // 1) 오프닝 첫 0.12초: 경쾌한 어텐션 포인트
  cues.push({
    sfxId: choose(['glass-chime', 'pop-bubble', 'subtle-tick']),
    timeSec: 0.12,
    gain: 0.28,
    reason: 'opening-hook',
  });

  // 2) 컷 전환 지점 중 핵심 최대 3곳에 랜덤 배정 (8초->매장 실물, 컬러/구도 전환)
  const transitionIndices = [];
  for (let i = 1; i < Math.min(clipWindows.length, clips.length); i++) {
    transitionIndices.push(i);
  }
  const selectedTransitions = transitionIndices.slice(0, 3);
  for (const idx of selectedTransitions) {
    const win = clipWindows[idx];
    const clip = clips[idx];
    if (!win || win.start < 1.2) continue;
    const isMannequin = clip?.asset?.kind === 'mannequin';
    const pool = isMannequin
      ? ['camera-shutter', 'deep-snap', 'silk-swish']
      : ['soft-whoosh', 'silk-swish', 'pop-bubble', 'subtle-tick'];
    cues.push({
      sfxId: choose(pool),
      timeSec: Number(Math.max(0.5, win.start - 0.08).toFixed(2)),
      gain: isMannequin ? 0.34 : 0.30,
      reason: isMannequin ? 'store-real-photo' : 'cut-transition',
    });
  }

  // 3) 엔딩 카드 진입 시 시네마틱 스웰/벨
  if (includeEnding && contentEndSec > 4) {
    cues.push({
      sfxId: choose(['warm-swell', 'sparkle-bell', 'glass-chime']),
      timeSec: Number(Math.max(1.0, contentEndSec - 0.18).toFixed(2)),
      gain: 0.30,
      reason: 'ending-reveal',
    });
  }

  return {cues, usedSfxIds: usedThisVideo};
}
