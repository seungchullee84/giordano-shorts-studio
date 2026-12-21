import fs from 'node:fs';
import {copyFile, mkdir, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {execFile, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {findFFmpegTools, findSystemChrome} from './runtime.mjs';
import {analyzeBackdropCleanliness, classifyGarmentCategory} from './flow-engine.mjs';
import {generateBuiltinBgmWav} from './bgm-synth.mjs';
import {buildRandomSfxCuePlan, generateSfxWav} from './sfx-synth.mjs';
import {
  detectCaptionZoneBrightness,
  renderBbcHighlightCaptionPng,
  renderDetailCalloutMotionOverlay,
  renderMotionCaptionClip,
  renderMotionEndingVideo,
  renderShortsCoverThumbnailJpg,
  resolveBbcColorPalette,
  resolveMotionStyle,
} from './motion-graphics.mjs';
import {
  alignPhotoClipsToNarration,
  buildDynamicPhotoZoompanExpr,
  canSafelyUse25DParallax,
  createOriginalGarmentMacroCrop,
  encodeDynamic25DSegment,
  pickDynamicPhotoTransition,
} from './photo-cinema-engine.mjs';
import {
  alignCaptionsWithWhisper,
  buildShowhostScript,
  DEFAULT_SHOWHOST_SPEED,
  DEFAULT_SHOWHOST_VOICE,
  formatPriceForKoreanSpeech,
  generateShowhostScriptWithGemini,
  normalizeKoreanShoppingText,
  replaceKoreanCounterUnits,
  toKoreanNativeCounter,
  purifyShoppingTerms,
  synthesizeShowhostAudio,
} from './showhost-tts.mjs';

const execFileAsync = promisify(execFile);

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;

/**
 * 사계절 전 상품의 실물 디테일·원단·밴딩·소재 클로즈업 컷에 붙일 30fps 콜아웃 2종을
 * 확인된 상품 팩트(상품명·소재·소구점·사진 라벨)에서만 자동 구성한다. (미확인 기능 창작 금지)
 */
export function buildSmartDetailCallouts(facts = {}, asset = {}) {
  const headline = String(facts?.headline || facts?.name || '').trim();
  const material = String(facts?.material || '').trim();
  const points = (Array.isArray(facts?.sellingPoints) ? facts.sellingPoints : [])
    .map(p => purifyShoppingTerms(String(p || '').replace(/^POINT\s*\d+\s*[:.\-]?\s*/i, '').replace(/^\([^)]*\)\s*/g, '').trim()))
    .filter(Boolean);
  const assetHint = `${asset?.label || ''} ${asset?.colorName || ''} ${asset?.originalName || ''}`;
  const combined = `${headline} ${material} ${points.join(' ')} ${assetHint}`;

  const isCorduroy = /코듀로이|골덴/i.test(combined);
  const isFleeceOrLining = /후리스|플리스|본딩|기모|브러[시쉬]드|안감/i.test(combined);

  // 1) 겨울 기모 · 후리스 · 본딩 안감 상품 (겉면 + 안감 2단 강조)
  if (isFleeceOrLining) {
    return [
      {
        tag: 'OUTER FABRIC',
        title: isCorduroy ? '포근한 코듀로이 겉면' : (/데님|청바지/.test(combined) ? '탄탄한 데님 겉면' : '탄탄한 겉면 원단'),
        targetX: 280,
        targetY: 500,
        labelX: 520,
        labelY: 420,
        accent: false,
      },
      {
        tag: 'WARM LINING',
        title: /후리스|플리스|본딩/.test(combined) ? '도톰한 후리스 기모 안감' : '부드러운 안쪽 기모',
        targetX: 330,
        targetY: 960,
        labelX: 495,
        labelY: 855,
        accent: true,
      },
    ];
  }

  const picked = [];
  const pushItem = (tag, title, accent = false) => {
    const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!cleanTitle || picked.some(x => x.title === cleanTitle)) return;
    picked.push({tag, title: cleanTitle, accent});
  };

  // 2) 사계절 확인된 소재 팩트 우선 매칭 (거짓 소재 창작 0%)
  if (/린넨|리넨/i.test(combined)) pushItem('COOL FABRIC', '통기성 좋은 린넨 원단', false);
  else if (/냉감|쿨링|쿨\s*터치/i.test(combined)) pushItem('COOL TOUCH', '쾌적한 냉감 터치 원단', false);
  else if (/시어서커/i.test(combined)) pushItem('SUMMER FABRIC', '가벼운 시어서커 원단', false);
  else if (/캐시미어/i.test(combined)) pushItem('PREMIUM KNIT', '부드러운 캐시미어 혼방', false);
  else if (/메리노|울\s*\d|울\s*혼방/i.test(combined)) pushItem('WOOL BLEND', '포근한 울 혼방 원단', false);
  else if (/옥스포드/i.test(combined)) pushItem('OXFORD WEAVE', '탄탄한 옥스포드 조직감', false);
  else if (/경량|다운|구스|덕다운|패딩/i.test(combined)) pushItem('LIGHT WARMTH', '가벼운 보온 충전재', false);
  else if (/데님|청바지/i.test(combined)) pushItem('DENIM FABRIC', '탄탄한 데님 원단', false);
  else if (isCorduroy) pushItem('OUTER FABRIC', '포근한 코듀로이 원단', false);
  else if (material) {
    const shortMat = material.split(/[,/·]/)[0].trim().slice(0, 14);
    if (shortMat) pushItem('FABRIC DETAIL', `${shortMat} 원단`, false);
  }

  // 3) 확인된 기능·디테일·핏 소구점 2번째 포인트 매칭
  if (/허리\s*밴딩|이중\s*밴딩|밴드|허리\s*끈|이지\s*웨이스트/i.test(combined)) {
    pushItem('WAIST DETAIL', '편안한 허리 밴딩 디테일', true);
  } else if (/스판|신축성|스트레치|폴리우레탄/i.test(combined)) {
    pushItem('STRETCH FIT', '탄력 있는 편안한 신축성', true);
  } else if (/와이드\s*핏|세미\s*와이드/i.test(combined)) {
    pushItem('SILHOUETTE', '여유로운 와이드 실루엣', true);
  } else if (/일자\s*핏|스트레이트/i.test(combined)) {
    pushItem('SILHOUETTE', '깔끔한 일자 핏 라인', true);
  } else if (points[0]) {
    const shortPt = points[0].split(/[.!?,]/)[0].trim().slice(0, 15);
    if (shortPt.length >= 4) pushItem('KEY DETAIL', shortPt, true);
  }

  // 1개만 잡혔고 두 번째 소구점이 있으면 보완
  if (picked.length === 1 && points[1]) {
    const shortPt2 = points[1].split(/[.!?,]/)[0].trim().slice(0, 15);
    if (shortPt2.length >= 4) pushItem('FIT & DETAIL', shortPt2, true);
  }

  if (!picked.length) return [];
  const anchors = [
    {targetX: 280, targetY: 500, labelX: 520, labelY: 420},
    {targetX: 330, targetY: 960, labelX: 495, labelY: 855},
  ];
  return picked.slice(0, 2).map((item, idx) => ({
    ...item,
    ...anchors[idx],
    accent: idx === 1 || (picked.length === 1 && true),
  }));
}

let _cachedHwCodec = null;
function detectHwVideoCodec() {
  if (_cachedHwCodec) return _cachedHwCodec;
  if (process.env.GIORDANO_FORCE_CPU === '1') {
    _cachedHwCodec = 'libx264';
    return _cachedHwCodec;
  }
  const {ffmpeg, available} = findFFmpegTools();
  if (!available) {
    _cachedHwCodec = 'libx264';
    return _cachedHwCodec;
  }
  const cands = [
    {codec: 'h264_amf', pixFmt: 'yuv420p'},
    {codec: 'h264_nvenc', pixFmt: 'yuv420p'},
    {codec: 'h264_qsv', pixFmt: 'nv12'},
  ];
  for (const c of cands) {
    const r = spawnSync(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=0.1:r=30', '-c:v', c.codec, '-pix_fmt', c.pixFmt, '-f', 'null', '-'],
      {stdio: 'ignore', windowsHide: true, timeout: 5000}
    );
    if (r.status === 0) {
      _cachedHwCodec = c.codec;
      return _cachedHwCodec;
    }
  }
  _cachedHwCodec = 'libx264';
  return _cachedHwCodec;
}

function getSegVideoCodecArgs() {
  const c = detectHwVideoCodec();
  if (c === 'h264_amf') return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '18'];
  if (c === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'constqp', '-qp', '18'];
  if (c === 'h264_qsv') return ['-c:v', 'h264_qsv', '-global_quality', '19'];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19'];
}

function getFinalVideoCodecArgs() {
  const c = detectHwVideoCodec();
  // 1080x1920 30fps 숏츠 표준 화질·용량 균형 (4.0~4.8Mbps, 24초 기준 약 11~14MB로 전송/업로드 고속화)
  if (c === 'h264_amf') return ['-c:v', 'h264_amf', '-quality', 'quality', '-profile:v', 'high', '-rc', 'vbr_peak', '-b:v', '4000k', '-maxrate', '4800k', '-bufsize', '9600k'];
  if (c === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-profile:v', 'high', '-b:v', '4000k', '-maxrate', '4800k', '-bufsize', '9600k'];
  if (c === 'h264_qsv') return ['-c:v', 'h264_qsv', '-profile:v', 'high', '-b:v', '4000k', '-maxrate', '4800k', '-bufsize', '9600k'];
  return ['-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-maxrate', '4800k', '-bufsize', '9600k'];
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CAMPAIGN_MODEL_NAMES_RE = /(?:^|[\s_])(?:변우석|문가영|박현지|한소희|차은우|정우성|신민아|전지현)(?=[\s_]|$)/g;

function sanitizeFilenamePart(text, fallback = 'giordano') {
  const cleaned = String(text || '')
    .replace(/\[[^\]]{1,18}\]\s*/g, ' ')
    .replace(CAMPAIGN_MODEL_NAMES_RE, ' ')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .trim()
    .slice(0, 36);
  return cleaned || fallback;
}

export function buildShortsOutputFilename({style = '', headline = '', name = '', date = new Date()} = {}) {
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}_${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}${String(date.getSeconds()).padStart(2, '0')}`;
  const stylePart = sanitizeFilenamePart(style, 'shorts');
  const rawTitle = cleanCaptionProductName(headline || name || '');
  const namePart = sanitizeFilenamePart(rawTitle, 'giordano');
  return `${stylePart}_${namePart}_${stamp}.mp4`;
}

export async function probeMedia(filePath) {
  const {ffprobe, available} = findFFmpegTools();
  if (!available) throw new Error('FFmpeg/FFprobe가 설치되어 있지 않습니다.');
  const {stdout} = await execFileAsync(ffprobe, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ], {timeout: 20000, windowsHide: true});
  const parsed = JSON.parse(stdout);
  const videoStream = (parsed.streams || []).find(s => s.codec_type === 'video');
  const audioStream = (parsed.streams || []).find(s => s.codec_type === 'audio');
  const duration = Number(parsed.format?.duration || videoStream?.duration || 0);
  return {
    duration: Number.isFinite(duration) ? Number(duration.toFixed(2)) : 0,
    width: Number(videoStream?.width || 0),
    height: Number(videoStream?.height || 0),
    hasAudio: Boolean(audioStream),
  };
}

/**
 * 15~20초 자동 시나리오 구성:
 * - 사용자가 순서를 직접 변경하지 않은 경우, 움직임이 있는 Flow 영상/사용자 동영상을 먼저 배치하고
 *   매장 마네킨 샷과 공식몰 컷을 리듬감 있게 교차 배치한다.
 */
export function normalizeVideoSpeed(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 1.3;
  return Number(Math.max(0.75, Math.min(1.75, num)).toFixed(2));
}

export function buildAutoClipPlan(assets = [], options = {}) {
  const active = assets.filter(a => a && a.enabled !== false && a.filePath && fs.existsSync(a.filePath));
  if (!active.length) throw new Error('영상에 넣을 사진 또는 동영상을 1개 이상 추가해 주세요.');

  const preserveOrder = Boolean(options.preserveOrder);
  let ordered = [...active];

  if (!preserveOrder) {
    const vidsVideos = active.filter(a => a.kind === 'vids');
    const flowVideos = active.filter(a => a.kind === 'flow');
    const userVideos = active.filter(a => a.mediaType === 'video' && a.kind !== 'vids' && a.kind !== 'flow');
    const mannequins = active.filter(a => (a.kind === 'mannequin' || a.kind === 'upload' || a.kind === 'manual') && a.mediaType === 'image');
    const officials = active.filter(a => a.kind === 'official' && a.mediaType === 'image');
    const others = active.filter(a => !vidsVideos.includes(a) && !flowVideos.includes(a) && !userVideos.includes(a) && !mannequins.includes(a) && !officials.includes(a));

    // 확정 4막 구성: ① 초반 8초 Vids/영상 -> ② 중반 매장 실물 사진(최우선!) -> ③ 막판 공식몰 메인 모델 착용 컷(없으면 일반 사진 대체)
    const openingVideos = [...vidsVideos, ...flowVideos, ...userVideos];
    if (mannequins.length > 0) {
      const finaleOfficials = officials.length > 0 ? officials.slice(0, 2) : others.slice(0, 2);
      const restOthers = others.filter(o => !finaleOfficials.includes(o));
      ordered = [...openingVideos, ...mannequins, ...finaleOfficials, ...restOthers];
    } else {
      ordered = [...openingVideos, ...officials, ...others];
    }
  }

  const hasVidsOpening = ordered.some(a => a.kind === 'vids');
  const includeEnding = options.includeEnding !== false;
  const endingSec = includeEnding ? 4.0 : 0;
  const splitReserveSec = options.includeSplitShowcase !== false ? 2.4 : 0;
  const targetTotal = hasVidsOpening
    ? Math.max(22.0, Math.min(28.5, Number(options.targetDurationSec) || 25.0))
    : Math.max(14.0, Math.min(28.0, Number(options.targetDurationSec) || 20.0));

  const videoSpeed = normalizeVideoSpeed(options.videoSpeed);

  // Google Vids 오프닝이 있을 때:
  // 대표 컬러 옆·뒷모습 구도 + 매장/직접 업로드 실물(기모 안감 등) + 타 컬러 착장을 최대 7장까지 확보!
  if (hasVidsOpening && !preserveOrder) {
    const vidsAndVideos = ordered.filter(a => a.mediaType === 'video');
    const isLiningImg = (a) => a.kind === 'upload' || /기모|안감|후리스|원단|디테일|소재|밴딩|클로즈업|lining|detail|fabric|close/i.test(`${a.label || ''} ${a.colorName || ''} ${a.originalName || ''}`);
    const isAngleImg = (a) => Boolean(a.isAngleCut) || /옆면|뒷면|측면|후면|옆모습|뒷모습/i.test(`${a.label || ''} ${a.colorName || ''}`);
    const imgAngles = ordered.filter(a => a.mediaType === 'image' && isAngleImg(a) && !isLiningImg(a));
    const imgLinings = ordered.filter(a => a.mediaType === 'image' && isLiningImg(a));
    const imgMannequins = ordered.filter(a => a.mediaType === 'image' && a.kind === 'mannequin' && !isLiningImg(a) && !isAngleImg(a));
    const imgOfficials = ordered.filter(a => a.mediaType === 'image' && a.kind === 'official' && !isAngleImg(a) && !isLiningImg(a));
    const imgOthers = ordered.filter(a => a.mediaType === 'image' && !imgAngles.includes(a) && !imgLinings.includes(a) && !imgMannequins.includes(a) && !imgOfficials.includes(a));

    if (imgAngles.length > 0 || imgLinings.length > 0) {
      // 앞·옆·뒤 구도(초반 핏/실루엣) -> 기모/원단 디테일(중반 소재 설명) -> 매장 실물 -> 타 컬러(후반 컬러 설명)
      const keptAngles = imgAngles.slice(0, 2);
      const keptLinings = imgLinings.slice(0, 2);
      const keptMannequins = imgMannequins.slice(0, 2);
      const remainSlots = Math.max(2, 7 - keptAngles.length - keptLinings.length - keptMannequins.length);
      const keptColors = [...imgOfficials, ...imgOthers].slice(0, remainSlots);
      ordered = [...vidsAndVideos, ...keptAngles, ...keptLinings, ...keptMannequins, ...keptColors];
    } else if (imgMannequins.length > 0) {
      const keptMannequins = imgMannequins.slice(0, 4);
      const finaleSlot = imgOfficials.length > 0
        ? imgOfficials.slice(0, Math.max(1, 5 - keptMannequins.length))
        : imgOthers.slice(0, Math.max(1, 5 - keptMannequins.length));
      ordered = [...vidsAndVideos, ...keptMannequins, ...finaleSlot];
    } else {
      ordered = [...vidsAndVideos, ...[...imgOfficials, ...imgOthers].slice(0, 6)];
    }
  }

  // 영상 클립의 배속 적용 후 실제 재생 시간 먼저 합산 (Google Vids 10초는 1.0x 실물 템포 유지)
  let videoSum = 0;
  const rawVideoClips = [];
  const imageClips = [];
  let plan = ordered.map((asset, index) => {
    if (asset.mediaType === 'video') {
      const start = Math.max(0, Number(asset.trimStart) || 0);
      const rawEnd = asset.trimEnd != null && asset.trimEnd !== '' ? Number(asset.trimEnd) : null;
      const sourceDur = Number(asset.sourceDurationSec || asset.durationSec || (asset.kind === 'vids' ? 10 : 6));
      const end = rawEnd && rawEnd > start ? Math.min(rawEnd, sourceDur || rawEnd) : sourceDur;
      const sourceSpan = Math.max(1.0, Math.min(20, Number((end - start).toFixed(2)) || 10));
      const clipSpeed = asset.kind === 'vids'
        ? normalizeVideoSpeed(asset.preferredSpeed ?? 1.0)
        : videoSpeed;
      const clipDur = Math.max(1.2, Math.min(13.5, Number((sourceSpan / clipSpeed).toFixed(2)) || 10));
      videoSum += clipDur;
      const vClip = {asset, index, start, sourceDuration: sourceSpan, speed: clipSpeed, duration: clipDur};
      rawVideoClips.push(vClip);
      return vClip;
    }
    const item = {asset, index, start: 0, duration: Number(asset.durationSec) || 0};
    imageClips.push(item);
    return item;
  });

  if (imageClips.length) {
    // 움직이는 메인 영상(8~10초)이 있으면 사진 1장당 1.35~1.85초 고속 릴스 템포로 경쾌하게 전환!
    const hasMainVideo = videoSum >= 4;
    const minPerImg = hasMainVideo ? 1.35 : 2.0;
    const maxPerImg = hasMainVideo ? 1.85 : 3.2;
    const budget = Math.max(imageClips.length * minPerImg, targetTotal - endingSec - splitReserveSec - videoSum);
    const autoPerImage = Math.max(minPerImg, Math.min(maxPerImg, Number((budget / imageClips.length).toFixed(2))));
    for (const item of imageClips) {
      if (!options.preserveDurations || !item.duration) {
        item.duration = autoPerImage;
      } else {
        item.duration = Math.max(1.2, Math.min(5, item.duration));
      }
    }
  }

  // 🎬 교차 편집(Intercut): 움직이는 메인 영상 1개(6초 이상) + 사진 1장 이상이면
  // 영상을 2~3토막으로 분할해 사진 컷과 리듬감 있게 교차 배치한다!
  // 사진이 5장 이상이면 [토막1 -> 옆모습 -> 토막2 -> 뒷모습 -> 기모안감(중반 멘트 싱크!) -> 토막3 -> 타컬러1 -> 타컬러2] 구조로 배치!
  const allowIntercut = !preserveOrder && options.intercutVideo !== false;
  if (allowIntercut && rawVideoClips.length === 1 && imageClips.length >= 1) {
    const mainVid = rawVideoClips[0];
    if (mainVid.sourceDuration >= 6.0) {
      const requestedChunks = Number(options.intercutChunks || 0);
      const chunkCount = requestedChunks === 2 || requestedChunks === 3
        ? requestedChunks
        : (imageClips.length >= 3 && mainVid.sourceDuration >= 7.5 ? 3 : 2);
      const ratios = chunkCount === 3 ? [0.34, 0.33, 0.33] : [0.5, 0.5];
      const videoChunks = [];
      let cursor = mainVid.start;
      for (let k = 0; k < chunkCount; k++) {
        const isLast = k === chunkCount - 1;
        const segSrcDur = isLast
          ? Number(Math.max(1.2, mainVid.start + mainVid.sourceDuration - cursor).toFixed(2))
          : Number(Math.max(1.2, mainVid.sourceDuration * ratios[k]).toFixed(2));
        const segPlayDur = Number(Math.max(1.2, segSrcDur / mainVid.speed).toFixed(2));
        videoChunks.push({
          ...mainVid,
          start: Number(cursor.toFixed(2)),
          sourceDuration: segSrcDur,
          duration: segPlayDur,
          segmentPart: k + 1,
          segmentTotal: chunkCount,
        });
        cursor += segSrcDur;
      }

      const interleaved = [];
      const liningIdx = imageClips.findIndex(c => c.asset?.kind === 'upload' || /기모|안감|후리스|원단|lining/i.test(`${c.asset?.label || ''} ${c.asset?.colorName || ''} ${c.asset?.originalName || ''}`));
      if (chunkCount === 3 && liningIdx >= 0 && imageClips.length >= 3) {
        // 기모/안감 실물 컷이 있을 때:
        // [토막1(오프닝)] -> [앞/옆/뒤 구도(핏·실루엣 멘트)] -> [토막2(중반 무빙)] -> [★기모안감+화살표(9~12초 소재 멘트 칼싱크)] -> [토막3(후반 무빙)] -> [타 컬러(컬러 멘트)]
        const liningClip = imageClips[liningIdx];
        const beforeLining = imageClips.slice(0, liningIdx);
        const afterLining = imageClips.slice(liningIdx + 1);
        const earlyAngles = beforeLining.length ? beforeLining.slice(0, 2) : afterLining.splice(0, 1);
        const lateColors = [...beforeLining.slice(2), ...afterLining];
        interleaved.push(videoChunks[0], ...earlyAngles, videoChunks[1], liningClip, videoChunks[2], ...lateColors);
      } else {
        // 일반 2~4장: [토막1] -> [사진1] -> [토막2] -> [사진2] -> [토막3] -> [나머지 사진...]
        let imgIdx = 0;
        for (let k = 0; k < videoChunks.length; k++) {
          interleaved.push(videoChunks[k]);
          if (imgIdx < imageClips.length) {
            interleaved.push(imageClips[imgIdx++]);
          }
        }
        while (imgIdx < imageClips.length) {
          interleaved.push(imageClips[imgIdx++]);
        }
      }
      plan = interleaved.map((c, idx) => ({...c, index: idx}));
    }
  }

  const totalSec = Number((plan.reduce((acc, c) => acc + c.duration, 0) + endingSec).toFixed(2));
  return {clips: plan, includeEnding, endingSec, totalSec};
}

export const FRAME_LAYOUT_KEYS = [
  'shoppinglive-safe',
  'top-header-full',
  'letterbox-black',
  'fullscreen',
];

export function resolveFrameLayout(frameLayout = 'shoppinglive-safe') {
  const key = FRAME_LAYOUT_KEYS.includes(frameLayout) ? frameLayout : 'shoppinglive-safe';
  if (key === 'shoppinglive-safe') {
    return {
      key,
      topBarH: 0,
      stageY: 0,
      stageH: HEIGHT,
      descY: 0,
      descH: 0,
      topSafeH: 260,
      bottomSafeH: 560,
      rightSafeW: 205,
    };
  }
  if (key === 'letterbox-black') {
    return {
      key,
      topBarH: 210,
      stageY: 210,
      stageH: 1065,
      descY: 1286,
      descH: 184,
      topSafeH: 210,
      bottomSafeH: 448,
      rightSafeW: 184,
    };
  }
  if (key === 'top-header-full') {
    return {
      key,
      topBarH: 355,
      stageY: 355,
      stageH: 1565,
      descY: 152,
      descH: 190,
      topSafeH: 355,
      bottomSafeH: 0,
      rightSafeW: 180,
    };
  }
  return {
    key: 'fullscreen',
    topBarH: 0,
    stageY: 0,
    stageH: HEIGHT,
    descY: 0,
    descH: 0,
    topSafeH: 195,
    bottomSafeH: 470,
    rightSafeW: 184,
  };
}

/**
 * 이미지 1장을 현재 프레임 규격(shoppinglive-safe / top-header-full / letterbox-black / fullscreen)
 * 무손상 캔버스로 준비한다.
 * - shoppinglive-safe (기본): 1080x1920 풀화면 유지 + 상단(260px)·하단(560px) 가림을 피해 황금 안전 존(260~1360px) 중심 배치
 * - top-header-full: 상단 검정 헤더 아래 1080x1565 무대에 하단 검은 바 0px로 전신 풀폭 배치
 * - letterbox-black: 상·하단 검정 레터박스 중앙 무대(1080x1065)에 배치
 * - fullscreen: 기존 1080x1920 9:16 풀화면 캔버스
 */
async function prepareImageCanvas(asset, outPath, studioTone = '#efeae2', frameLayout = 'shoppinglive-safe', garmentCategory = 'top') {
  const layout = resolveFrameLayout(frameLayout);
  const useCutout = asset.kind === 'official' && asset.useCutout && asset.cutoutPath && fs.existsSync(asset.cutoutPath);
  const srcPath = useCutout ? asset.cutoutPath : asset.filePath;

  if (layout.key === 'shoppinglive-safe') {
    const safeTop = layout.topSafeH || 260;
    const safeBottom = layout.bottomSafeH || 560;
    const safeH = HEIGHT - safeTop - safeBottom; // 1100px 황금 안전 존

    if (useCutout) {
      const fg = await sharp(srcPath)
        .rotate()
        .resize({width: 880, height: safeH, fit: 'inside'})
        .png()
        .toBuffer({resolveWithObject: true});
      const fgTop = Math.max(safeTop - 10, Math.round(safeTop + (safeH - fg.info.height) / 2));
      const fgLeft = Math.round((WIDTH - fg.info.width) / 2);

      const bgSvg = Buffer.from(`
        <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <radialGradient id="studio" cx="50%" cy="42%" r="72%">
              <stop offset="0%" stop-color="#fbf9f6"/>
              <stop offset="65%" stop-color="${studioTone}"/>
              <stop offset="100%" stop-color="#ddd5c8"/>
            </radialGradient>
          </defs>
          <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#studio)"/>
          <ellipse cx="540" cy="${Math.min(HEIGHT - 480, fgTop + fg.info.height + 16)}" rx="260" ry="30" fill="#000000" fill-opacity="0.08"/>
        </svg>
      `);

      await sharp(bgSvg)
        .composite([{input: fg.data, top: fgTop, left: fgLeft}])
        .jpeg({quality: 94})
        .toFile(outPath);
      return outPath;
    }

    const bgInfo = await analyzeBackdropCleanliness(srcPath);
    let cornerRgb = null;
    try {
      const {data: px, info: pi} = await sharp(srcPath).rotate().resize(24, 24, {fit: 'fill'}).removeAlpha().raw().toBuffer({resolveWithObject: true});
      // 좌상단·우상단·좌하단·우하단 중 가장 밝은 상위 2개 꼭짓점을 스튜디오 배경색으로 샘플링 (매크로 컷·하단 옷 닿음 대응)
      const corners = [0, pi.width - 1, (pi.height - 1) * pi.width, pi.width * pi.height - 1].map(idx => ({
        r: px[idx * 3], g: px[idx * 3 + 1], b: px[idx * 3 + 2],
        luma: (px[idx * 3] + px[idx * 3 + 1] + px[idx * 3 + 2]) / 3,
      })).sort((a, b) => b.luma - a.luma);
      const top2 = corners.slice(0, 2);
      cornerRgb = {
        r: Math.round((top2[0].r + top2[1].r) / 2),
        g: Math.round((top2[0].g + top2[1].g) / 2),
        b: Math.round((top2[0].b + top2[1].b) / 2),
        luma: (top2[0].luma + top2[1].luma) / 2,
      };
    } catch {}
    const useCleanStudioExtend = Boolean(bgInfo.isCleanStudio || (asset.kind !== 'mannequin' && cornerRgb && cornerRgb.luma >= 195));
    if (useCleanStudioExtend) {
      // 스튜디오 배경 사진: 어두운 블러 번짐과 사각 테두리를 0%로 없애기 위해
      // 모서리 스튜디오 단색 베이스 + 상·하단 소프트 알파 페더링(56px)으로 이음새 없이 자연 확장!
      const targetMaxH = Math.min(safeH + 180, 1280);
      const resized = await sharp(srcPath)
        .rotate()
        .resize({width: WIDTH, height: targetMaxH, fit: 'inside', withoutEnlargement: false})
        .ensureAlpha()
        .toBuffer({resolveWithObject: true});
      const fgW = resized.info.width;
      const fgH = resized.info.height;
      const padTotal = Math.max(0, HEIGHT - fgH);
      const desiredTop = garmentCategory === 'bottom'
        ? Math.max(safeTop - 40, Math.round(safeTop + (safeH - fgH) * 0.42))
        : Math.max(safeTop - 50, Math.round(safeTop + (safeH - fgH) * 0.34));
      const padTop = Math.max(0, Math.min(padTotal, desiredTop));
      const padBottom = padTotal - padTop;
      const padLeft = Math.floor(Math.max(0, WIDTH - fgW) / 2);

      const baseR = Math.max(236, Math.min(252, cornerRgb?.r ?? 246));
      const baseG = Math.max(236, Math.min(252, cornerRgb?.g ?? 246));
      const baseB = Math.max(236, Math.min(252, cornerRgb?.b ?? 245));
      const featherY = Math.min(56, Math.floor(fgH * 0.065));
      const featherX = padLeft > 8 ? Math.min(28, Math.floor(fgW * 0.04)) : 0;

      const baseBg = await sharp({
        create: {width: WIDTH, height: HEIGHT, channels: 3, background: {r: baseR, g: baseG, b: baseB}},
      }).png().toBuffer();

      const maskSvg = Buffer.from(`
        <svg width="${fgW}" height="${fgH}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="pvmask" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="white" stop-opacity="${padTop > 0 ? '0' : '1'}"/>
              <stop offset="${((featherY / fgH) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
              <stop offset="${(100 - (featherY / fgH) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
              <stop offset="100%" stop-color="white" stop-opacity="${padBottom > 0 ? '0' : '1'}"/>
            </linearGradient>
            ${featherX > 0 ? `<linearGradient id="phmask" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="white" stop-opacity="0"/>
              <stop offset="${((featherX / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
              <stop offset="${(100 - (featherX / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
              <stop offset="100%" stop-color="white" stop-opacity="0"/>
            </linearGradient>` : ''}
          </defs>
          <rect width="${fgW}" height="${fgH}" fill="url(#pvmask)"/>
        </svg>
      `);
      let featheredFg = await sharp(resized.data)
        .composite([{input: maskSvg, blend: 'dest-in'}])
        .png()
        .toBuffer();
      if (featherX > 0) {
        const hMaskSvg = Buffer.from(`
          <svg width="${fgW}" height="${fgH}" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="phm" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="white" stop-opacity="0"/>
                <stop offset="${((featherX / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
                <stop offset="${(100 - (featherX / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
                <stop offset="100%" stop-color="white" stop-opacity="0"/>
              </linearGradient>
            </defs>
            <rect width="${fgW}" height="${fgH}" fill="url(#phm)"/>
          </svg>
        `);
        featheredFg = await sharp(featheredFg).composite([{input: hMaskSvg, blend: 'dest-in'}]).png().toBuffer();
      }

      await sharp(baseBg)
        .composite([{input: featheredFg, left: padLeft, top: padTop}])
        .jpeg({quality: 94})
        .toFile(outPath);
      return outPath;
    }

    // 일반 배경/매장 사진: 세로 비율이 9:16에 가까우면 풀화면, 아니면 상·하단 36px 소프트 페더링으로 사각 경계 제거
    const meta = await sharp(srcPath).rotate().metadata();
    const aspect = (meta.width || 1) / (meta.height || 1);
    if (aspect >= 0.48 && aspect <= 0.68) {
      await sharp(srcPath)
        .rotate()
        .resize(WIDTH, HEIGHT, {fit: 'cover', position: garmentCategory === 'bottom' ? 'south' : 'north'})
        .jpeg({quality: 94})
        .toFile(outPath);
      return outPath;
    }

    const blurredBg = await sharp(srcPath)
      .rotate()
      .resize(WIDTH, HEIGHT, {fit: 'cover', position: 'center'})
      .blur(44)
      .modulate({brightness: 0.92, saturation: 0.75})
      .toBuffer();

    const fg = await sharp(srcPath)
      .rotate()
      .resize({width: WIDTH, height: Math.min(safeH + 200, 1320), fit: 'inside'})
      .ensureAlpha()
      .toBuffer({resolveWithObject: true});

    const fgTop = Math.max(
      160,
      Math.min(HEIGHT - fg.info.height - 240, Math.round(safeTop + (safeH - fg.info.height) * 0.42))
    );
    const fgLeft = Math.round((WIDTH - fg.info.width) / 2);
    const softEdge = Math.min(36, Math.floor(fg.info.height * 0.05));
    const softMask = Buffer.from(`
      <svg width="${fg.info.width}" height="${fg.info.height}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="smask" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="white" stop-opacity="0"/>
            <stop offset="${((softEdge / fg.info.height) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="${(100 - (softEdge / fg.info.height) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="100%" stop-color="white" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <rect width="${fg.info.width}" height="${fg.info.height}" fill="url(#smask)"/>
      </svg>
    `);
    const softFg = await sharp(fg.data).composite([{input: softMask, blend: 'dest-in'}]).png().toBuffer();

    await sharp(blurredBg)
      .composite([{input: softFg, top: fgTop, left: fgLeft}])
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  if (layout.key === 'letterbox-black') {
    const stageH = layout.stageH;
    await sharp(srcPath)
      .rotate()
      .resize(WIDTH, stageH, {fit: 'cover', position: sharp.strategy.attention})
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  if (layout.key === 'top-header-full') {
    const stageH = layout.stageH;
    const meta = await sharp(srcPath).rotate().metadata();
    const aspect = (meta.width || 1) / (meta.height || 1);
    const cropPosition = aspect > 1.15
      ? sharp.strategy.attention
      : (garmentCategory === 'bottom' ? 'south' : 'north');
    await sharp(srcPath)
      .rotate()
      .resize(WIDTH, stageH, {fit: 'cover', position: cropPosition})
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  if (useCutout) {
    const fg = await sharp(srcPath)
      .rotate()
      .resize({width: 960, height: 1520, fit: 'inside'})
      .png()
      .toBuffer();

    const bgSvg = Buffer.from(`
      <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="studio" cx="50%" cy="40%" r="70%">
            <stop offset="0%" stop-color="#fbf9f6"/>
            <stop offset="65%" stop-color="${studioTone}"/>
            <stop offset="100%" stop-color="#ddd5c8"/>
          </radialGradient>
        </defs>
        <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#studio)"/>
        <ellipse cx="540" cy="1585" rx="280" ry="34" fill="#000000" fill-opacity="0.09"/>
      </svg>
    `);

    await sharp(bgSvg)
      .composite([{input: fg, gravity: 'center'}])
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  // 원본 그대로 유지 (과도한 색보정 금지)
  const meta = await sharp(srcPath).rotate().metadata();
  const aspect = (meta.width || 1) / (meta.height || 1);
  // 이미 9:16에 매우 가까우면 여백 없이 깔끔하게 맞춤
  if (aspect >= 0.5 && aspect <= 0.62) {
    await sharp(srcPath)
      .rotate()
      .resize(WIDTH, HEIGHT, {fit: 'cover', position: 'center'})
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  const bgInfo = await analyzeBackdropCleanliness(srcPath);
  if (bgInfo.isCleanStudio) {
    const resized = await sharp(srcPath)
      .rotate()
      .resize({width: WIDTH, height: HEIGHT, fit: 'inside', withoutEnlargement: false})
      .toBuffer({resolveWithObject: true});
    const padTotal = Math.max(0, HEIGHT - resized.info.height);
    const padTop = Math.floor(padTotal / 2);
    const padBottom = padTotal - padTop;
    const padHoriz = Math.max(0, WIDTH - resized.info.width);
    const padLeft = Math.floor(padHoriz / 2);
    const padRight = padHoriz - padLeft;

    await sharp(resized.data)
      .extend({
        top: padTop,
        bottom: padBottom,
        left: padLeft,
        right: padRight,
        extendWith: 'copy',
      })
      .jpeg({quality: 94})
      .toFile(outPath);
    return outPath;
  }

  const blurredBg = await sharp(srcPath)
    .rotate()
    .resize(WIDTH, HEIGHT, {fit: 'cover', position: 'center'})
    .blur(40)
    .modulate({brightness: 0.85})
    .toBuffer();

  const fg = await sharp(srcPath)
    .rotate()
    .resize({width: WIDTH, height: HEIGHT, fit: 'inside'})
    .toBuffer();

  await sharp(blurredBg)
    .composite([{input: fg, gravity: 'center'}])
    .jpeg({quality: 94})
    .toFile(outPath);
  return outPath;
}

function hexToRgb(hex) {
  const m = String(hex || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/**
 * 수집된 사진 중 서로 다른 컬러 최대 4장(한 화면 마지노선: 2·3·4분할)을 선별해
 * 스마트폰에서도 큼직하고 선명한 [멀티 컬러 한눈에 보기] 콜라주 캔버스를 무손상으로 생성한다.
 */
export async function createMultiColorSplitCanvas(imageAssets, outPath, frameLayout = 'shoppinglive-safe', garmentCategory = 'top') {
  const layout = resolveFrameLayout(frameLayout);
  const targetH = layout.stageH;
  const splitCropPos = garmentCategory === 'bottom' ? 'south' : 'north';
  const valid = (imageAssets || []).filter(a => a?.filePath && fs.existsSync(a.filePath));
  if (valid.length < 2) return null;

  // 서로 다른 컬러(colorTag / colorName 중복 제거) 우선 최대 4장 선택 (한 화면 최대 2x2 = 4분할 상한!)
  const picked = [];
  const usedColorKeys = new Set();
  const rest = [];
  for (const a of valid) {
    const ck = String(a.colorTag || a.colorName || '').trim().toLowerCase();
    if (ck && !usedColorKeys.has(ck) && picked.length < 4) {
      usedColorKeys.add(ck);
      picked.push(a);
    } else {
      rest.push(a);
    }
  }
  const targetCap = Math.min(4, valid.length);
  if (!picked.length && rest.length) picked.push(rest.shift());
  while (picked.length < targetCap && rest.length) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < rest.length; i++) {
      const rgbA = hexToRgb(rest[i].garmentHex);
      let score = rest[i].kind !== picked[picked.length - 1].kind ? 25 : 0;
      if (rgbA) {
        const dists = picked.map(p => {
          const rgbB = hexToRgb(p.garmentHex);
          return rgbB ? Math.hypot(rgbA[0] - rgbB[0], rgbA[1] - rgbB[1], rgbA[2] - rgbB[2]) : 60;
        });
        score += Math.min(...dists);
      } else {
        score += 40;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    picked.push(rest.splice(bestIdx, 1)[0]);
  }

  const count = picked.length;
  const gap = 8;

  // 타일 1장 + 하단 미니 컬러 라벨(선택적) 합성 헬퍼
  const buildLabeledTile = async (asset, tileW, tileH) => {
    const rawTile = await sharp(asset.filePath)
      .rotate()
      .resize(tileW, tileH, {fit: 'cover', position: splitCropPos})
      .jpeg({quality: 94})
      .toBuffer();
    const rawColor = String(asset.colorName || '').replace(/\([^)]*\)/g, '').trim();
    if (!rawColor) return rawTile;
    const labelText = rawColor.slice(0, 10);
    const fontSize = 23;
    const pillH = fontSize + 14;
    const pillW = Math.min(tileW - 18, Math.max(92, labelText.length * (fontSize * 0.92) + 30));
    const pillX = Math.max(12, tileW - pillW - 18);
    const pillSvg = Buffer.from(`
      <svg width="${tileW}" height="${tileH}" xmlns="http://www.w3.org/2000/svg">
        <rect x="${pillX}" y="18" width="${pillW}" height="${pillH}" rx="${Math.round(pillH / 2)}" fill="rgba(14,14,16,0.78)"/>
        <text x="${pillX + Math.round(pillW / 2)}" y="${18 + Math.round(pillH * 0.70)}" text-anchor="middle" font-family="'Noto Sans KR','Malgun Gothic',sans-serif" font-size="${fontSize}" font-weight="800" fill="#ffffff">${escapeHtml(labelText)}</text>
      </svg>
    `);
    return sharp(rawTile).composite([{input: pillSvg, left: 0, top: 0}]).jpeg({quality: 94}).toBuffer();
  };

  // 4분할(2x2) 전용 그리드 생성기 (각 칸 약 536x538px 큼직한 사이즈 보장)
  const build2x2Grid = async (gridTop, gridH) => {
    const rowSizes = [2, 2];
    const numRows = 2;
    const baseRowH = Math.floor((gridH - gap) / numRows);
    const outComposites = [];
    let itemIdx = 0;
    let curY = gridTop;
    for (let r = 0; r < numRows; r++) {
      const cols = rowSizes[r];
      const rowH = r === numRows - 1 ? (gridTop + gridH - curY) : baseRowH;
      const baseColW = Math.floor((WIDTH - gap * (cols - 1)) / cols);
      let curX = 0;
      for (let c = 0; c < cols && itemIdx < count; c++) {
        const colW = c === cols - 1 ? (WIDTH - curX) : baseColW;
        const tileBuf = await buildLabeledTile(picked[itemIdx++], colW, rowH);
        outComposites.push({input: tileBuf, left: curX, top: curY});
        curX += colW + gap;
      }
      curY += rowH + gap;
    }
    return outComposites;
  };

  if (layout.key === 'shoppinglive-safe') {
    // 풀-에디토리얼 2x2 매거진 그리드: 상·하단 칙칙한 단색 여백을 대폭 줄이고(gridH 1012->1280px)
    // 깔끔한 순백 스튜디오 화이트(#f7f7f6)와 6px 얇은 그리드 라인으로 시원한 룩북 비율 구현
    const safeTop = 224;
    const safeGridH = 1280;
    let bgR = 247, bgG = 247, bgB = 246;
    try {
      const m0 = await sharp(picked[0].filePath).rotate().metadata();
      const s0 = await sharp(picked[0].filePath)
        .rotate()
        .extract({left: Math.min(Math.max(0, Math.round((m0.width || 100) * 0.08)), Math.max(0, (m0.width || 100) - 24)), top: Math.min(Math.max(0, (m0.height || 100) - 24), Math.round((m0.height || 100) * 0.08)), width: Math.min(24, m0.width || 24), height: Math.min(24, m0.height || 24)})
        .stats();
      const rawR = Math.round(s0.channels?.[0]?.mean ?? 247);
      const rawG = Math.round(s0.channels?.[1]?.mean ?? 247);
      const rawB = Math.round(s0.channels?.[2]?.mean ?? 246);
      if (rawR >= 190 && rawG >= 190 && rawB >= 190) {
        bgR = Math.max(246, Math.min(252, rawR + 4));
        bgG = Math.max(246, Math.min(252, rawG + 4));
        bgB = Math.max(245, Math.min(252, rawB + 4));
      }
    } catch {
      // 기본 순백 스튜디오 화이트 유지
    }
    const studioBgSvg = Buffer.from(`
      <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="spbg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="rgb(${bgR},${bgG},${bgB})"/>
            <stop offset="82%" stop-color="rgb(${bgR},${bgG},${bgB})"/>
            <stop offset="100%" stop-color="rgb(${Math.max(0, bgR - 6)},${Math.max(0, bgG - 6)},${Math.max(0, bgB - 6)})"/>
          </linearGradient>
        </defs>
        <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#spbg)"/>
      </svg>
    `);
    const cleanStudioBg = await sharp(studioBgSvg).jpeg({quality: 94}).toBuffer();

    let gridComposites = [];
    if (count === 4) {
      gridComposites = await build2x2Grid(safeTop, safeGridH);
    } else {
      const leftW = Math.floor((WIDTH - gap) / 2);
      const rightW = WIDTH - gap - leftW;
      if (count === 2) {
        const lBuf = await buildLabeledTile(picked[0], leftW, safeGridH);
        const rBuf = await buildLabeledTile(picked[1], rightW, safeGridH);
        gridComposites.push({input: lBuf, left: 0, top: safeTop});
        gridComposites.push({input: rBuf, left: leftW + gap, top: safeTop});
      } else {
        const topH = Math.floor((safeGridH - gap) / 2);
        const botH = safeGridH - gap - topH;
        const lBuf = await buildLabeledTile(picked[0], leftW, safeGridH);
        const rtBuf = await buildLabeledTile(picked[1], rightW, topH);
        const rbBuf = await buildLabeledTile(picked[2], rightW, botH);
        gridComposites.push({input: lBuf, left: 0, top: safeTop});
        gridComposites.push({input: rtBuf, left: leftW + gap, top: safeTop});
        gridComposites.push({input: rbBuf, left: leftW + gap, top: safeTop + topH + gap});
      }
    }

    await sharp(cleanStudioBg)
      .composite(gridComposites)
      .jpeg({quality: 94})
      .toFile(outPath);
    return {path: outPath, count};
  }

  let composites = [];
  const bgRgb = layout.key === 'fullscreen' ? {r: 245, g: 241, b: 235} : {r: 0, g: 0, b: 0};

  if (count === 4) {
    composites = await build2x2Grid(0, targetH);
  } else if (layout.key === 'letterbox-black') {
    const leftW = Math.floor((WIDTH - gap) / 2);
    const rightW = WIDTH - gap - leftW;
    if (count === 2) {
      const lBuf = await sharp(picked[0].filePath).rotate().resize(leftW, targetH, {fit: 'cover', position: 'center'}).jpeg({quality: 94}).toBuffer();
      const rBuf = await sharp(picked[1].filePath).rotate().resize(rightW, targetH, {fit: 'cover', position: 'center'}).jpeg({quality: 94}).toBuffer();
      composites.push({input: lBuf, left: 0, top: 0});
      composites.push({input: rBuf, left: leftW + gap, top: 0});
    } else {
      const topH = Math.floor((targetH - gap) / 2);
      const botH = targetH - gap - topH;
      const lBuf = await sharp(picked[0].filePath).rotate().resize(leftW, targetH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
      const rtBuf = await sharp(picked[1].filePath).rotate().resize(rightW, topH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
      const rbBuf = await sharp(picked[2].filePath).rotate().resize(rightW, botH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
      composites.push({input: lBuf, left: 0, top: 0});
      composites.push({input: rtBuf, left: leftW + gap, top: 0});
      composites.push({input: rbBuf, left: leftW + gap, top: topH + gap});
    }
  } else if (count === 2) {
    const h1 = Math.floor((targetH - gap) / 2);
    const h2 = targetH - gap - h1;
    const topBuf = await sharp(picked[0].filePath).rotate().resize(WIDTH, h1, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
    const botBuf = await sharp(picked[1].filePath).rotate().resize(WIDTH, h2, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
    composites.push({input: topBuf, left: 0, top: 0});
    composites.push({input: botBuf, left: 0, top: h1 + gap});
  } else {
    const topH = Math.round(targetH * 0.48);
    const botH = targetH - topH - gap;
    const leftW = Math.floor((WIDTH - gap) / 2);
    const rightW = WIDTH - gap - leftW;

    const topBuf = await sharp(picked[0].filePath).rotate().resize(WIDTH, topH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
    const blBuf = await sharp(picked[1].filePath).rotate().resize(leftW, botH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();
    const brBuf = await sharp(picked[2].filePath).rotate().resize(rightW, botH, {fit: 'cover', position: 'north'}).jpeg({quality: 94}).toBuffer();

    composites.push({input: topBuf, left: 0, top: 0});
    composites.push({input: blBuf, left: 0, top: topH + gap});
    composites.push({input: brBuf, left: leftW + gap, top: topH + gap});
  }

  await sharp({
    create: {
      width: WIDTH,
      height: targetH,
      channels: 3,
      background: bgRgb,
    },
  })
    .composite(composites)
    .jpeg({quality: 95})
    .toFile(outPath);

  return {path: outPath, count};
}

/**
 * 컷 순서와 의류 구분(상의/아우터 vs 하의)에 맞춰 부드러운 짐벌 가감속(Ease-in-out)
 * 카메라 무빙 6종을 자동 순환 생성한다.
 */
function buildGimbalZoompanExpr(clipIndex, frames, garmentCategory = 'top') {
  const N = Math.max(30, frames);
  const p = `(0.5-0.5*cos(PI*on/${N}))`;
  const mode = clipIndex % 6;
  // 모델 얼굴이 아니라 옷(상의=상체 몸판·원단, 하의=허리~밑단 바지 핏)이 화면 주인공으로 돋보이도록 초점 Y 중심을 의류별 최적화
  const focusY = garmentCategory === 'bottom'
    ? `(ih-ih/zoom)*0.68`
    : `(ih-ih/zoom)*0.36`;

  if (mode === 0) {
    // 1. 의류 핵심 부위 시네마 슬로우 푸시인 (상의=몸판·퀼팅 / 하의=허리·핏 강조)
    return {
      z: `1+0.085*${p}`,
      x: `iw/2-(iw/zoom/2)`,
      y: focusY,
    };
  }
  if (mode === 1) {
    // 2. 의류 질감 수평 짐벌 패닝
    return {
      z: `1.075`,
      x: `(iw-iw/zoom)*(0.18+0.64*${p})`,
      y: focusY,
    };
  }
  if (mode === 2) {
    // 3. 의류 맞춤 수직 틸트 (하의: 허리→밑단 틸트다운 / 상의·아우터: 밑단→카라 틸트업)
    const yExpr = garmentCategory === 'bottom'
      ? `(ih-ih/zoom)*(0.38+0.46*${p})`
      : `(ih-ih/zoom)*(0.56-0.30*${p})`;
    return {
      z: `1.085`,
      x: `iw/2-(iw/zoom/2)`,
      y: yExpr,
    };
  }
  if (mode === 3) {
    // 4. 의류 디테일 → 전체 실루엣 슬로우 줌아웃
    return {
      z: `1.085-0.085*${p}`,
      x: `iw/2-(iw/zoom/2)`,
      y: focusY,
    };
  }
  if (mode === 4) {
    // 5. 의류 중심 대각선 시네마 드리프트
    const yDrift = garmentCategory === 'bottom'
      ? `(ih-ih/zoom)*(0.55+0.22*${p})`
      : `(ih-ih/zoom)*(0.32+0.16*${p})`;
    return {
      z: `1.075`,
      x: `(iw-iw/zoom)*(0.82-0.64*${p})`,
      y: yDrift,
    };
  }
  // 6. 안정 호흡 푸시인 (멀티컬러 스플릿 등)
  return {
    z: `1+0.055*${p}`,
    x: `iw/2-(iw/zoom/2)`,
    y: `ih/2-(ih/zoom/2)`,
  };
}

function pickXfadeTransition(style, stepIdx, isBeforeEnding) {
  if (isBeforeEnding) return 'fade';
  if (!style || style === 'fade') return 'fade';
  if (style === 'slide-left') return 'smoothleft';
  if (style === 'slide-up') return 'smoothup';
  // 믹스('mix')에서도 노이즈가 튀는 dissolve를 제외하고 부드러운 fade 위주로 절제된 리듬 구성
  const cycle = ['fade', 'fade', 'smoothleft', 'fade', 'smoothup'];
  return cycle[stepIdx % cycle.length];
}

export const PRICE_DISPLAY_MODES = ['consumer', 'sale', 'sale-only', 'hide'];

export function formatWonPriceDisplay(raw = '') {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  // 숫자·쉼표·공백·'원'만으로 구성된 가격 문자열은 표준 '19,800원' 형태로 자동 포맷
  if (/^[\d,\s]+원?$/.test(s)) {
    const digits = s.replace(/[^\d]/g, '');
    if (!digits) return '';
    const num = Number(digits);
    if (Number.isFinite(num) && num > 0) {
      return `${num.toLocaleString('ko-KR')}원`;
    }
  }
  return s;
}

export function cleanCaptionProductName(raw = '') {
  return String(raw || '')
    .replace(/\[[^\]]{1,16}\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanCaptionSellingPoint(raw = '') {
  const stripped = String(raw || '')
    .replace(/^\([^)]{1,14}\)\s*/g, '')
    .replace(/^\[[^\]]{1,14}\]\s*/g, '')
    .replace(/^POINT\s*\d+\s*[:.\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return purifyShoppingTerms(stripped);
}

/**
 * 사용자가 선택한 금액 표시 방식(소비자가 / 행사가+정가취소선 / 행사가만 / 숨김)과 혜택 배지를 계산한다.
 * - 자동 추측 금지: 사용자가 직접 입력한 행사가/혜택 문구만 반영한다.
 */
export function resolveEffectivePriceInfo(facts = {}) {
  const mode = PRICE_DISPLAY_MODES.includes(facts.priceDisplayMode) ? facts.priceDisplayMode : 'consumer';
  const consumer = formatWonPriceDisplay(facts.price || '');
  const sale = formatWonPriceDisplay(facts.salePrice || '');
  const badge = String(facts.priceBadge || '').trim();

  if (facts.showPrice === false || mode === 'hide') {
    return {show: false, mode: 'hide', displayText: '', strikeText: '', highlightText: '', badgeText: ''};
  }
  if (mode === 'sale' && sale) {
    const strikeText = consumer && consumer !== sale ? consumer : '';
    const displayText = [badge, sale].filter(Boolean).join(' ');
    return {show: true, mode, displayText, strikeText, highlightText: sale, badgeText: badge};
  }
  if (mode === 'sale-only' && sale) {
    const displayText = [badge, sale].filter(Boolean).join(' ');
    return {show: true, mode, displayText, strikeText: '', highlightText: sale, badgeText: badge};
  }
  if (consumer) {
    const displayText = [badge, consumer].filter(Boolean).join(' ');
    return {show: true, mode: 'consumer', displayText, strikeText: '', highlightText: consumer, badgeText: badge};
  }
  if (sale) {
    const displayText = [badge, sale].filter(Boolean).join(' ');
    return {show: true, mode: 'sale-only', displayText, strikeText: '', highlightText: sale, badgeText: badge};
  }
  return {show: false, mode, displayText: '', strikeText: '', highlightText: '', badgeText: ''};
}

/**
 * 체크박스로 선택된 소구점 목록을 반환한다 (sellingPointItems 우선, 없으면 sellingPoints 폴백).
 */
export function resolveSelectedSellingPoints(facts = {}) {
  if (Array.isArray(facts.sellingPointItems) && facts.sellingPointItems.length) {
    return facts.sellingPointItems
      .filter(item => item && item.enabled !== false && String(item.text || '').trim())
      .map(item => String(item.text || '').trim())
      .slice(0, 5);
  }
  return (Array.isArray(facts.sellingPoints) ? facts.sellingPoints : [])
    .map(s => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 5);
}

/**
 * 클립 구성과 소구점(최대 5개)을 분석해, 중복 없이 모든 소구점이 시간 순서대로 부드럽게 전환되는 자막 큐를 생성한다.
 * - 긴 영상(예: 15초 Flow AI 영상) 안에서는 약 3.5~4초마다 소구점 1 -> 2 -> 3 -> 4(최대 5)가 릴레이로 전환된다.
 * - 뒤이어 나오는 사진 컷들에는 이미 나온 소구점을 반복하지 않고 소재·가격·컬러칩·실물 핏 정보를 배분한다.
 */
export function buildCaptionTimelineSpecs(clips, facts) {
  const cleanHook = purifyShoppingTerms(String(facts.hookText || '').trim());
  const cleanName = cleanCaptionProductName(facts.headline || facts.name || '');
  const cleanStyle = String(facts.style || '').trim();
  const priceInfo = resolveEffectivePriceInfo(facts);
  const cleanPrice = priceInfo.displayText;
  const cleanMaterial = String(facts.material || '').trim();
  const cleanPoints = resolveSelectedSellingPoints(facts).map(cleanCaptionSellingPoint).filter(Boolean);
  const cleanColors = (Array.isArray(facts.colors) ? facts.colors : [])
    .filter(c => c && c.name)
    .slice(0, 10);
  const showColors = facts.showColors !== false && cleanColors.length > 0;
  const showPrice = priceInfo.show;

  let pointCursor = 0;
  let materialShown = false;
  let colorsShown = false;
  let priceShown = false;

  const perClipCues = [];

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const dur = Math.max(1.2, Number(clip.duration) || 2.8);
    const cues = [];

    // 6.5초 이상의 긴 영상 클립(예: 12~15초 Flow AI 영상)은 내부에서 소구점을 릴레이 전환!
    if (clip.asset?.mediaType === 'video' && dur >= 6.5) {
      const relayCards = [];
      // 1번 슬롯(첫 0~3초): 후킹 멘트가 있으면 후킹 멘트를 메인 자막, 아래에 상품명·가격 표기
      if (cleanHook) {
        const hookSub = [cleanName, showPrice ? cleanPrice : ''].filter(Boolean).join(' · ');
        relayCards.push({
          badge: cleanStyle ? `품번 ${cleanStyle}` : '지오다노 실착',
          mainText: cleanHook,
          subText: hookSub,
          renderColorRow: false,
        });
      } else {
        relayCards.push({
          badge: cleanStyle ? `품번 ${cleanStyle}` : '지오다노 신상',
          mainText: cleanName || cleanPoints[0] || '',
          subText: cleanName ? (cleanPoints[pointCursor++] || '') : '',
          renderColorRow: false,
        });
      }

      // 나머지 확인된 소구점 전부(2, 3, 4, 5번) 순차 배정
      const maxSlots = Math.min(5, Math.max(2, Math.floor(dur / 3.0)));
      while (pointCursor < cleanPoints.length && relayCards.length < maxSlots) {
        const ptIdx = pointCursor + 1;
        relayCards.push({
          badge: `포인트 0${ptIdx}`,
          mainText: cleanPoints[pointCursor++],
          subText: '',
          renderColorRow: false,
        });
      }

      // 소구점이 적어서 슬롯에 여유가 있으면 소재·컬러칩 보충
      if (relayCards.length < maxSlots && cleanMaterial && !materialShown) {
        materialShown = true;
        relayCards.push({
          badge: '소재 정보',
          mainText: cleanMaterial,
          subText: showPrice && !priceShown ? ((priceShown = true), `소비자가 ${cleanPrice}`) : '',
          renderColorRow: false,
        });
      }
      if (relayCards.length < maxSlots && showColors && !colorsShown && clips.length === 1) {
        colorsShown = true;
        relayCards.push({
          badge: `${cleanColors.length}가지 컬러`,
          mainText: cleanName,
          subText: '',
          renderColorRow: true,
        });
      }

      const marginStart = 0.35;
      const marginEnd = 0.55;
      const usable = Math.max(2, dur - marginStart - marginEnd);
      const slotDur = usable / relayCards.length;

      relayCards.forEach((card, idx) => {
        const st = Number((marginStart + idx * slotDur).toFixed(2));
        const en = Number((marginStart + (idx + 1) * slotDur - (idx < relayCards.length - 1 ? 0.03 : 0)).toFixed(2));
        cues.push({...card, startSec: st, endSec: Math.max(st + 0.8, en)});
      });
    } else {
      // 짧은 사진/영상 컷 (1.8~4.5초): 중복 없이 새로운 정보 1장씩 깔끔하게 배정
      let card = null;
      if (clip.asset?.kind === 'split-showcase') {
        colorsShown = true;
        card = {
          badge: showColors ? `${cleanColors.length}가지 컬러 한눈에 보기` : '멀티 컬러 룩북',
          mainText: showPrice ? `${cleanName} · ${cleanPrice}` : cleanName,
          subText: '',
          renderColorRow: showColors,
        };
      } else if (i === 0) {
        if (cleanHook) {
          const hookSub = [cleanName, showPrice ? cleanPrice : ''].filter(Boolean).join(' · ');
          card = {
            badge: cleanStyle ? `품번 ${cleanStyle}` : '',
            mainText: cleanHook,
            subText: hookSub,
            renderColorRow: false,
          };
        } else {
          card = {
            badge: cleanStyle ? `품번 ${cleanStyle}` : '',
            mainText: cleanName,
            subText: cleanPoints[pointCursor++] || '',
            renderColorRow: false,
          };
        }
      } else if (i === clips.length - 1 && showColors && !colorsShown) {
        colorsShown = true;
        card = {
          badge: `${cleanColors.length}가지 컬러`,
          mainText: cleanPoints[pointCursor++] || (showPrice && !priceShown ? ((priceShown = true), `${cleanName} · ${cleanPrice}`) : cleanName),
          subText: '',
          renderColorRow: true,
        };
      } else if (pointCursor < cleanPoints.length) {
        const ptIdx = pointCursor + 1;
        const isMannequinShot = clip.asset?.kind === 'mannequin';
        card = {
          badge: isMannequinShot ? '동탄롯데 매장 실물' : `포인트 0${ptIdx}`,
          mainText: cleanPoints[pointCursor++],
          subText: '',
          renderColorRow: false,
        };
      } else if (clip.asset?.kind === 'mannequin' && !materialShown && cleanMaterial) {
        materialShown = true;
        card = {
          badge: '동탄롯데 매장 실물',
          mainText: cleanMaterial,
          subText: showPrice && !priceShown ? ((priceShown = true), cleanPrice) : '',
          renderColorRow: false,
        };
      } else if (cleanMaterial && !materialShown) {
        materialShown = true;
        card = {
          badge: '소재 정보',
          mainText: cleanMaterial,
          subText: '',
          renderColorRow: false,
        };
      } else if (showPrice && !priceShown) {
        priceShown = true;
        card = {
          badge: cleanStyle ? `품번 ${cleanStyle}` : '공식 소비자가',
          mainText: cleanPrice,
          subText: cleanName,
          renderColorRow: false,
        };
      } else if (showColors && !colorsShown) {
        colorsShown = true;
        card = {
          badge: `${cleanColors.length}가지 컬러`,
          mainText: cleanName,
          subText: '',
          renderColorRow: true,
        };
      } else {
        // 모든 팩트 정보를 이미 보여준 추가 실물/마네킨 컷은 깔끔한 실물 핏 라벨만 은은하게 표기
        card = {
          badge: clip.asset?.kind === 'mannequin' ? '매장 실물 핏' : '착용 룩북',
          mainText: cleanName,
          subText: showPrice ? cleanPrice : '',
          renderColorRow: false,
        };
      }

      const st = i === 0 ? 0.28 : 0.38;
      const en = Number(Math.max(st + 1.0, dur - 0.44).toFixed(2));
      cues.push({...card, startSec: st, endSec: en});
    }

    perClipCues.push(cues);
  }

  return perClipCues;
}

/**
 * 100% 팩트 기반 투명 PNG 그래픽 오버레이 및 엔딩 카드 렌더링 (Playwright + 설치된 Chrome 사용).
 * - 상단 로고는 중앙의 튀는 흰색 알약 대신 우측 상단에 은은한 [동탄롯데 지오다노] 워터마크로 표기한다.
 * - 각 클립별 릴레이 자막 PNG를 개별 렌더링해 FFmpeg에서 부드럽게 페이드 인/아웃한다.
 */
/**
 * 각 클립별 로컬 자막 큐를 전체 영상의 전역 타임라인(xfade 겹침 반영)으로 변환하고,
 * 연속된 구간에서 본문(mainText + subText + 컬러칩 여부)이 동일한 자막은
 * 끄고 다시 띄우지 않고 하나의 연속 자막으로 자동 병합·유지한다.
 */
export function buildGlobalMergedCaptions(specsPerClip = [], clipGlobalWindows = [], contentEndSec = 0) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const rawGlobal = [];

  for (let i = 0; i < specsPerClip.length; i++) {
    const win = clipGlobalWindows[i];
    if (!win) continue;
    const cues = specsPerClip[i] || [];
    for (const c of cues) {
      const hasCaption = Boolean(c.badge || c.mainText || c.subText || c.renderColorRow);
      if (!hasCaption) continue;
      const gStart = Number((win.start + (Number(c.startSec) || 0)).toFixed(2));
      const gEndRaw = Number((win.start + (Number(c.endSec) || win.duration)).toFixed(2));
      const maxEnd = contentEndSec > 0 ? Math.max(0.5, contentEndSec - 0.12) : gEndRaw;
      const gEnd = Number(Math.min(maxEnd, gEndRaw).toFixed(2));
      if (gEnd - gStart < 0.35) continue;
      rawGlobal.push({
        badge: String(c.badge || '').trim(),
        mainText: String(c.mainText || '').trim(),
        subText: String(c.subText || '').trim(),
        renderColorRow: Boolean(c.renderColorRow),
        startSec: gStart,
        endSec: gEnd,
      });
    }
  }

  // 연속 동일 문구 자막 병합 (화면이 전환돼도 같은 글씨면 끄지 않고 그대로 유지!)
  const merged = [];
  for (const cue of rawGlobal) {
    const prev = merged[merged.length - 1];
    const sameContent = prev
      && norm(prev.mainText) === norm(cue.mainText)
      && norm(prev.subText) === norm(cue.subText)
      && prev.renderColorRow === cue.renderColorRow;

    if (sameContent && cue.startSec - prev.endSec <= 1.2) {
      prev.endSec = Math.max(prev.endSec, cue.endSec);
      if (prev.badge !== cue.badge && /실물|룩북/.test(prev.badge) && /실물|룩북/.test(cue.badge)) {
        prev.badge = '착용 룩북 · 매장 실물 핏';
      }
    } else {
      merged.push({...cue});
    }
  }

  // 서로 다른 자막끼리 전환 시 겹쳐 뭉개지지 않도록 깔끔한 경계 정렬
  for (let i = 0; i < merged.length - 1; i++) {
    const cur = merged[i];
    const next = merged[i + 1];
    if (cur.endSec > next.startSec - 0.04) {
      const mid = Number(((cur.endSec + next.startSec) / 2).toFixed(2));
      cur.endSec = Number(Math.max(cur.startSec + 0.5, mid - 0.02).toFixed(2));
      next.startSec = Number(Math.max(cur.endSec + 0.04, mid + 0.02).toFixed(2));
    }
  }

  return merged.filter(c => c.endSec - c.startSec >= 0.4);
}

/**
 * 대본 속 순한글·혼합 한글 가격 표현('만 구천 삼백원', '만 9천 3백원', '삼만 사천 팔백원' 등)을
 * 화면 자막용 직관적 숫자('19,300원', '34,800원')로 자동 변환한다.
 */
export function replaceKoreanSpokenPricesWithWon(text = '') {
  const digitMap = {
    '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
    '일': 1, '이': 2, '삼': 3, '사': 4, '오': 5, '육': 6, '칠': 7, '팔': 8, '구': 9,
  };
  const parseUnderTenThousand = (seg = '') => {
    let total = 0;
    const mSip = seg.match(/([1-9일이삼사오육칠팔구])?십/);
    if (mSip) total += (mSip[1] ? digitMap[mSip[1]] : 1) * 10;
    const afterSip = mSip ? seg.slice((mSip.index || 0) + mSip[0].length) : seg;
    const mOne = afterSip.match(/([1-9일이삼사오육칠팔구])/);
    if (mOne) total += digitMap[mOne[1]];
    return total || 1;
  };
  const re = /(?:(?:[1-9일이삼사오육칠팔구십]+\s*)?만(?:\s*(?:[1-9일이삼사오육칠팔구]\s*)?천)?(?:\s*(?:[1-9일이삼사오육칠팔구]\s*)?백)?|(?:[1-9일이삼사오육칠팔구]\s*)?천(?:\s*(?:[1-9일이삼사오육칠팔구]\s*)?백)?)\s*원/g;

  return String(text || '').replace(re, (full) => {
    const body = full.replace(/\s*원$/, '').replace(/\s+/g, '');
    if (!body) return full;
    let amount = 0;
    let rest = body;
    const mMan = rest.match(/^([1-9일이삼사오육칠팔구십]*)만/);
    if (mMan) {
      amount += (mMan[1] ? parseUnderTenThousand(mMan[1]) : 1) * 10000;
      rest = rest.slice(mMan[0].length);
    }
    const mCheon = rest.match(/^([1-9일이삼사오육칠팔구]?)천/);
    if (mCheon) {
      amount += (mCheon[1] ? digitMap[mCheon[1]] : 1) * 1000;
      rest = rest.slice(mCheon[0].length);
    }
    const mBaek = rest.match(/^([1-9일이삼사오육칠팔구]?)백/);
    if (mBaek) {
      amount += (mBaek[1] ? digitMap[mBaek[1]] : 1) * 100;
      rest = rest.slice(mBaek[0].length);
    }
    if (amount >= 1000 && !rest) {
      return `${amount.toLocaleString('ko-KR')}원`;
    }
    return full;
  });
}

const ATOMIC_CAPTION_PHRASES = [
  /주\s+7일\s+배송/g,
  /주말·?공휴일\s+출고/g,
  /동탄롯데\s+지오다노/g,
  /매장\s+실물/g,
  /안쪽\s+기모/g,
  /안감\s+기모/g,
  /부드러운\s+촉감/g,
  /(?:(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)|(?:열|스물|서른|마흔|쉰)(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)?|스무|\d+)\s+가지\s+컬러/g,
  /(?:일자|슬림한|와이드|레귤러|루즈한)\s+(?:핏|실루엣)/g,
  /지금\s+확인/g,
  /바로\s+확인/g,
];

/**
 * 한 문장을 16~20자(최대 22자) 여유 있는 1~2줄 호흡 토막으로 균형 있게 분절한다.
 * - '주 7일 배송', '19,300원', '안쪽 기모', '열한 가지 컬러' 등 핵심 복합 구문은 절대 중간에 쪼개지지 않도록 묶음 보호한다.
 */
export function splitLineIntoShortChunks(rawText = '', maxChars = 19) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars + 3) return [clean];

  // 핵심 구문 내부 공백을 NBSP(\u00A0)로 임시 묶음 보호해 중간 끊김 원천 차단
  let guarded = clean;
  for (const re of ATOMIC_CAPTION_PHRASES) {
    guarded = guarded.replace(re, (m) => m.replace(/\s+/g, '\u00A0'));
  }

  const words = guarded.split(' ').filter(Boolean);
  if (words.length <= 1) return [clean];

  // 먼저 쉼표/구두점 절 경계를 살리며 1차 그룹핑
  const chunks = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    const hitPause = /[,?!.]$/.test(cur);
    if (cur && (next.length > maxChars || (hitPause && cur.length >= 10))) {
      chunks.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) chunks.push(cur);

  // 마지막 토막이 너무 짧으면(6자 이하) 앞 토막과 어절 재분배
  if (chunks.length >= 2 && chunks[chunks.length - 1].replace(/\s+/g, '').length <= 6) {
    const last = chunks.pop();
    const prev = chunks.pop();
    const combined = `${prev} ${last}`;
    if (combined.length <= maxChars + 5) {
      chunks.push(combined);
    } else {
      const wAll = combined.split(' ');
      const mid = Math.ceil(wAll.length / 2);
      chunks.push(wAll.slice(0, mid).join(' '));
      chunks.push(wAll.slice(mid).join(' '));
    }
  }

  return chunks
    .map(c => c.replace(/\u00A0/g, ' ').replace(/,\s*$/, '').trim())
    .filter(Boolean);
}

/**
 * [방식 A + 인사이드온 42화 1줄 하이라이트]
 * 쇼호스트 실제 발화 문장 타임코드(lineTimings)를 8~12자 짧은 어절 토막으로 정밀 분절해
 * 1.0~1.6초 리듬으로 착착 넘어가는 중앙 1줄 하이라이트 자막 큐를 생성한다.
 */
export function buildNarrationSyncedCaptions({
  lineTimings = [],
  clips = [],
  clipGlobalWindows = [],
  facts = {},
  contentEndSec = 0,
  audioDelaySec = 0.16,
  includeSevenDayShipping = true,
} = {}) {
  if (!Array.isArray(lineTimings) || !lineTimings.length) return [];

  const cleanName = cleanCaptionProductName(facts.headline || facts.name || '');
  const cleanStyle = String(facts.style || '').trim();
  const priceInfo = resolveEffectivePriceInfo(facts);
  const cleanPrice = priceInfo.displayText;
  const showPrice = priceInfo.show;
  const cleanColors = (Array.isArray(facts.colors) ? facts.colors : [])
    .filter(c => c && c.name)
    .slice(0, 10);
  const showColors = facts.showColors !== false && cleanColors.length > 0;

  // TTS 발음용 한글 가격('만 9천 8백원')을 화면 자막에서는 직관적인 숫자('19,800원')로 표시
  const consumerSpoken = formatPriceForKoreanSpeech(facts.price || facts.consumerPrice || '');
  const saleSpoken = formatPriceForKoreanSpeech(facts.salePrice || '');
  const consumerDisplay = formatWonPriceDisplay(facts.price || facts.consumerPrice || '');
  const saleDisplay = formatWonPriceDisplay(facts.salePrice || '');

  const formatLineForScreen = (raw = '') => {
    let s = purifyShoppingTerms(String(raw || '').trim());
    if (saleSpoken && saleDisplay) {
      s = s.split(saleSpoken).join(saleDisplay);
    }
    if (consumerSpoken && consumerDisplay) {
      s = s.split(consumerSpoken).join(consumerDisplay);
    }
    // 순한글 가격('만 구천 삼백원', '삼만 사천 팔백원' 등)도 화면 자막에서는 직관적인 '19,300원'으로 통일
    s = replaceKoreanSpokenPricesWithWon(s);
    // 컬러 수량('2가지', '11가지', '12가지' 등)도 자막에서 '두 가지', '열한 가지', '열두 가지'로 통일
    s = replaceKoreanCounterUnits(s);
    return s.replace(/\s+/g, ' ').trim();
  };

  const findClipAtSec = (sec) => {
    for (let i = 0; i < clipGlobalWindows.length; i++) {
      const w = clipGlobalWindows[i];
      if (!w) continue;
      if (sec >= w.start - 0.05 && sec <= w.start + w.duration + 0.05) {
        return clips[i] || null;
      }
    }
    return null;
  };

  const maxEnd = contentEndSec > 0 ? Math.max(0.8, Number((contentEndSec - 0.18).toFixed(2))) : 999;
  const total = lineTimings.length;
  let colorChipAssigned = false;

  // 컬러/가격 언급 문장 인덱스 사전 탐색 (마지막 CTA 문장 제외)
  let colorPriceIdx = -1;
  for (let i = 1; i < total - 1; i++) {
    const t = String(lineTimings[i]?.text || '');
    if (/컬러|색상|원\b|가격|정가|행사가|특가/.test(t)) {
      colorPriceIdx = i;
    }
  }
  if (colorPriceIdx === -1 && total >= 4) colorPriceIdx = total - 2;

  const synced = [];
  for (let i = 0; i < total; i++) {
    const lt = lineTimings[i];
    const lineText = formatLineForScreen(lt?.text || '');
    if (!lineText) continue;

    const rawStart = Number(((Number(lt.startSec) || 0) + audioDelaySec).toFixed(2));
    const rawEnd = Number(((Number(lt.endSec) || rawStart + 2.0) + audioDelaySec).toFixed(2));
    const lineStart = Math.max(0.12, rawStart);
    const lineEnd = Math.min(maxEnd, rawEnd);

    // 엔딩 카드 직전(남은 본편 0.7초 미만)에 시작하는 마지막 CTA 문장은 엔딩 카드가 대신 표시
    if (i === total - 1 && lineEnd - lineStart < 0.75) continue;
    if (lineEnd - lineStart < 0.45) continue;

    const midSec = (lineStart + lineEnd) / 2;
    const activeClip = findClipAtSec(midSec);
    const clipKind = activeClip?.asset?.kind || '';

    let badge = '';
    let lineSubText = '';
    let lineRenderColorRow = false;

    if (i === 0) {
      // 첫 구간: 품번/8초 실착 핏 등 군더더기 배지 없이 1줄 하이라이트 자막만 시원하게 표시
      badge = '';
      lineSubText = '';
    } else if (i === total - 1) {
      // 마지막 CTA 구간: 배지 없이 자막만 깔끔히 표시 (엔딩 카드에서 주 7일 배송 배지 표기)
      badge = '';
      lineSubText = '';
    } else if (i === colorPriceIdx) {
      const badgeParts = [];
      if (showColors) badgeParts.push(`${toKoreanNativeCounter(cleanColors.length) || cleanColors.length} 가지 컬러`);
      if (showPrice) badgeParts.push(cleanPrice);
      badge = badgeParts.join(' · ') || '';
      if (showPrice && priceInfo.strikeText) {
        lineSubText = priceInfo.highlightText;
      }
      if (showColors && !colorChipAssigned) {
        lineRenderColorRow = true;
        colorChipAssigned = true;
      }
    } else if (clipKind === 'mannequin' || /매장|실물/.test(lineText)) {
      badge = '동탄롯데 매장 실물';
    } else {
      badge = '';
    }

    // 16~20자 여유 있는 호흡 토막으로 분절 (문장당 1~2토막, Whisper 정렬용 matchText 함께 기록)
    const chunks = splitLineIntoShortChunks(lineText, 19);
    const lineSpan = Math.max(0.5, lineEnd - lineStart);
    const chunkWeights = chunks.map(c => Math.max(3, c.replace(/\s+/g, '').length));
    const totalWeight = chunkWeights.reduce((a, b) => a + b, 0) || 1;

    let curT = lineStart;
    chunks.forEach((chunkText, ci) => {
      const dur = ci === chunks.length - 1
        ? Math.max(0.45, lineEnd - curT)
        : Math.max(0.55, Number(((chunkWeights[ci] / totalWeight) * lineSpan).toFixed(2)));
      const cStart = Number(curT.toFixed(2));
      const cEnd = Number(Math.min(lineEnd, curT + dur).toFixed(2));
      curT = cEnd;
      if (cEnd - cStart < 0.32) return;

      const isPriceOrColorChunk = /컬러|원\b|가격|정가|행사가/.test(chunkText) || ci === chunks.length - 1;
      synced.push({
        badge,
        mainText: chunkText,
        matchText: normalizeKoreanShoppingText(chunkText),
        subText: (i === 0 && ci === 0) ? lineSubText : (i === colorPriceIdx && lineSubText && isPriceOrColorChunk ? lineSubText : ''),
        renderColorRow: Boolean(lineRenderColorRow && isPriceOrColorChunk),
        bbcHighlight: true,
        sentenceIndex: i,
        startSec: cStart,
        endSec: cEnd,
      });
    });
  }

  // 토막 간 전환 시 자막 겹침 원천 차단 (최소 0.04초 클린 컷 경계)
  for (let i = 0; i < synced.length - 1; i++) {
    const cur = synced[i];
    const next = synced[i + 1];
    if (cur.endSec > next.startSec - 0.04) {
      const boundary = Number(((cur.endSec + next.startSec) / 2).toFixed(2));
      cur.endSec = Number(Math.max(cur.startSec + 0.35, boundary - 0.02).toFixed(2));
      next.startSec = Number(Math.max(cur.endSec + 0.04, boundary + 0.02).toFixed(2));
    }
  }

  return synced.filter(c => c.endSec - c.startSec >= 0.32);
}

export const CAPTION_STYLE_KEYS = [
  'reels-highlight',
  'shopping-card',
  'lookbook-center',
];

export const CAPTION_POSITION_KEYS = [
  'safe-lower',
  'mid-lower',
  'upper-title',
];

export function resolveCaptionLayout({captionStyle = 'reels-highlight', captionPosition = 'safe-lower', frameLayout = 'shoppinglive-safe'} = {}) {
  const styleKey = CAPTION_STYLE_KEYS.includes(captionStyle) ? captionStyle : 'reels-highlight';
  const posKey = CAPTION_POSITION_KEYS.includes(captionPosition) ? captionPosition : 'safe-lower';
  const frame = resolveFrameLayout(frameLayout);
  const isUpper = posKey === 'upper-title';
  const isCentered = styleKey === 'lookbook-center';
  const isShoppingLiveSafe = frame.key === 'shoppinglive-safe';
  const bottomPx = isShoppingLiveSafe
    ? (posKey === 'mid-lower' ? 680 : 580)
    : (posKey === 'mid-lower' ? 570 : 470);
  const topPx = isShoppingLiveSafe ? 275 : 195;
  const rightPx = frame.rightSafeW || 184;
  return {styleKey, posKey, frameLayout: frame.key, frame, isUpper, isCentered, bottomPx, topPx, rightPx};
}

/**
 * 엔딩 중앙 오픈 윈도우(1080x1046)에 공식 모델 전신 컷이 머리~발끝 잘림 없이
 * 이음새 없는 스튜디오 배경으로 깔끔하게 담기도록 data URL을 생성한다.
 */
async function buildEndingHeroDataUrl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const outW = 900;
    const outH = 872;
    const meta = await sharp(filePath).rotate().metadata();
    const w = Number(meta.width || 0);
    const h = Number(meta.height || 0);
    if (!w || !h) return '';

    const isPortraitModel = (w / h) <= 0.92;
    if (!isPortraitModel) {
      const buf = await sharp(filePath)
        .rotate()
        .resize(outW, outH, {fit: 'cover', position: 'north'})
        .jpeg({quality: 90})
        .toBuffer();
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    }

    // 3:4 세로 모델 전신 컷:
    // 1) 좌·우 양끝 세로 경계선 0% 제거를 위해 원본의 세로 조명 그라데이션을 그대로 살린 소프트 블러 배경 생성
    // 2) 중앙 전신 원본(fit:'inside')의 좌·우 끝 44px만 부드럽게 알파 페더링해 배경과 이음새 없이 완벽 합성
    const fg = await sharp(filePath)
      .rotate()
      .resize(outW, outH, {fit: 'inside', withoutEnlargement: false})
      .ensureAlpha()
      .toBuffer({resolveWithObject: true});

    const fgW = fg.info.width;
    const fgH = fg.info.height;
    const padLeft = Math.max(0, Math.floor((outW - fgW) / 2));
    const padTop = 0;

    // 좌·우 끝 스트립을 잡아 늘려 배경 생성 (모델 실루엣이 옆으로 번지지 않도록 바깥쪽 스튜디오 여백만 활용)
    const stripW = Math.max(8, Math.min(28, Math.round(w * 0.04)));
    const [leftStrip, rightStrip] = await Promise.all([
      sharp(filePath).rotate().extract({left: 0, top: 0, width: stripW, height: h})
        .resize(Math.max(1, padLeft + 48), outH, {fit: 'fill'}).blur(18).toBuffer(),
      sharp(filePath).rotate().extract({left: Math.max(0, w - stripW), top: 0, width: stripW, height: h})
        .resize(Math.max(1, outW - padLeft - fgW + 48), outH, {fit: 'fill'}).blur(18).toBuffer(),
    ]);

    const featherPx = Math.min(48, Math.floor(fgW * 0.08));
    const maskSvg = Buffer.from(`
      <svg width="${fgW}" height="${fgH}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="hmask" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="white" stop-opacity="0"/>
            <stop offset="${((featherPx / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="${(100 - (featherPx / fgW) * 100).toFixed(2)}%" stop-color="white" stop-opacity="1"/>
            <stop offset="100%" stop-color="white" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <rect width="${fgW}" height="${fgH}" fill="url(#hmask)"/>
      </svg>
    `);
    const featheredFg = await sharp(fg.data)
      .composite([{input: maskSvg, blend: 'dest-in'}])
      .png()
      .toBuffer();

    const baseBg = await sharp(filePath)
      .rotate()
      .resize(outW, outH, {fit: 'cover', position: 'north'})
      .blur(35)
      .toBuffer();

    const rightX = Math.max(0, padLeft + fgW - 48);
    const buf = await sharp(baseBg)
      .composite([
        {input: leftStrip, left: 0, top: 0},
        {input: rightStrip, left: rightX, top: 0},
        {input: featheredFg, left: padLeft, top: padTop},
      ])
      .jpeg({quality: 92})
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

export function computeEndingSignature(facts = {}, options = {}, frameLayoutKey = 'shoppinglive-safe') {
  const priceInfo = resolveEffectivePriceInfo(facts);
  return createHash('sha1').update(JSON.stringify({
    headline: String(facts.headline || facts.name || '').trim(),
    style: String(facts.style || '').trim(),
    price: priceInfo,
    material: String(facts.material || '').trim(),
    colors: (Array.isArray(facts.colors) ? facts.colors : []).slice(0, 10).map(c => `${c?.name}:${c?.hex}`),
    showLogo: facts.showLogo !== false,
    showColors: facts.showColors !== false,
    storeName: facts.storeName || '',
    storeUrl: facts.storeUrl || '',
    captionStyle: options.captionStyle || 'reels-highlight',
    motionStyle: options.motionStyle || 'auto-random',
    includeSevenDayShipping: options.includeSevenDayShipping !== false ? 'v7-editorial-ending' : 'v7-editorial-ending-no7',
    frameLayout: frameLayoutKey,
  })).digest('hex').slice(0, 16);
}

function makeSegmentCacheKey(asset, duration, frameLayoutKey, garmentCategory, extra = '') {
  const fp = String(asset?.filePath || '');
  let mtime = 0;
  try {
    if (fp && fs.existsSync(fp)) mtime = Math.floor(fs.statSync(fp).mtimeMs);
  } catch {}
  return createHash('sha1').update(`${fp}|${mtime}|${Number(duration).toFixed(2)}|${frameLayoutKey}|${garmentCategory}|${extra}`).digest('hex').slice(0, 16);
}

async function renderOverlaysWithBrowser({
  workDir,
  logoPath,
  facts,
  globalCaptions = [],
  detailCalloutCues = [],
  includeEnding,
  endingSec = 4.0,
  captionStyle = 'reels-highlight',
  captionPosition = 'safe-lower',
  frameLayout = 'shoppinglive-safe',
  motionStyleId = 'editorial-mag',
  bbcPaletteId = '',
  isLightGarment = false,
  heroBgDataUrl = '',
  includeSevenDayShipping = true,
  prebakedBrandPath = null,
  prebakedEndingPath = null,
}) {
  const canReuseBrand = Boolean(prebakedBrandPath && fs.existsSync(prebakedBrandPath));
  const canReuseEnding = !includeEnding || Boolean(prebakedEndingPath && fs.existsSync(prebakedEndingPath));
  const needCaptions = Array.isArray(globalCaptions) && globalCaptions.some(c => Boolean(c.badge || c.mainText || c.subText || c.renderColorRow));
  const needCallouts = Array.isArray(detailCalloutCues) && detailCalloutCues.length > 0;
  if (canReuseBrand && canReuseEnding && !needCaptions && !needCallouts) {
    return {
      brandOverlayPath: prebakedBrandPath,
      globalOverlayCues: [],
      endingPath: includeEnding ? prebakedEndingPath : null,
      endingVideoPath: includeEnding ? prebakedEndingPath : null,
    };
  }

  const systemChrome = findSystemChrome();
  const browser = await chromium.launch({
    headless: true,
    ...(systemChrome ? {executablePath: systemChrome} : {}),
    args: [
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--enable-features=Vulkan',
      '--disable-features=SkiaGraphite',
      '--ignore-gpu-blocklist',
    ],
  });

  try {
    const page = await browser.newPage({viewport: {width: WIDTH, height: HEIGHT}, deviceScaleFactor: 1});
    const logoDataUrl = logoPath && fs.existsSync(logoPath)
      ? `data:image/png;base64,${fs.readFileSync(logoPath).toString('base64')}`
      : '';

    const cleanName = cleanCaptionProductName(facts.headline || facts.name || '');
    const cleanStyle = String(facts.style || '').trim();
    const priceInfo = resolveEffectivePriceInfo(facts);
    const cleanPrice = priceInfo.highlightText || priceInfo.displayText;
    const cleanMaterial = String(facts.material || '').trim();
    const cleanColors = (Array.isArray(facts.colors) ? facts.colors : [])
      .filter(c => c && c.name)
      .slice(0, 10);
    const showLogo = facts.showLogo !== false;
    const showColors = facts.showColors !== false && cleanColors.length > 0;
    const showPrice = priceInfo.show;

    const {styleKey, frame, isUpper, isCentered, bottomPx, topPx, rightPx} = resolveCaptionLayout({captionStyle, captionPosition, frameLayout});
    const isLetterbox = frame.key === 'letterbox-black';
    const isTopHeaderFull = frame.key === 'top-header-full';
    const isShoppingLiveSafe = frame.key === 'shoppinglive-safe';
    const isBlackBandMode = isLetterbox || isTopHeaderFull;

    const sansFont = `'Noto Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif`;
    const serifFont = `'Noto Serif KR', 'HANBatang', 'Batang', serif`;

    const themes = {
      'reels-highlight': {
        bodyFont: sansFont,
        headFont: sansFont,
        headWeight: 800,
        headTracking: '-0.028em',
        subFont: sansFont,
        subWeight: 500,
        gradDirColor: 'rgba(14, 14, 16, 0.44) 0%, rgba(14, 14, 16, 0.14) 55%, rgba(14, 14, 16, 0) 100%',
        boxExtra: 'gap: 16px;',
        eyebrowCss: `
          display: inline-flex; align-self: flex-start;
          padding: 8px 20px; border-radius: 999px;
          background: rgba(18, 17, 16, 0.42);
          border: 1.5px solid rgba(242, 214, 172, 0.62);
          color: #f8e2be;
          font-family: ${sansFont};
          font-size: 26px; font-weight: 700; letter-spacing: 0.05em;
          text-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
        `,
        headlineWrap: true,
        headlineSpanCss: `
          display: inline;
          background: rgba(18, 17, 16, 0.46);
          color: #fffdf9;
          padding: 8px 22px;
          border-radius: 14px;
          box-decoration-break: clone;
          -webkit-box-decoration-break: clone;
          text-shadow: 0 2px 10px rgba(0, 0, 0, 0.38);
          box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14), 0 8px 24px rgba(0, 0, 0, 0.22);
        `,
        headlineLineHeight: '1.56',
        subWrap: true,
        subSpanCss: `
          display: inline;
          background: rgba(18, 17, 16, 0.36);
          color: rgba(255, 250, 243, 0.96);
          padding: 7px 18px;
          border-radius: 11px;
          box-decoration-break: clone;
          -webkit-box-decoration-break: clone;
          text-shadow: 0 1px 8px rgba(0, 0, 0, 0.35);
          box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.10), 0 4px 16px rgba(0, 0, 0, 0.18);
        `,
        subLineHeight: '1.62',
        subSize: 36,
        endingBg: 'radial-gradient(circle at 50% 36%, #24211e 0%, #101012 100%)',
        endingNameFont: sansFont,
        endingNameWeight: 800,
      },
      'shopping-card': {
        bodyFont: sansFont,
        headFont: sansFont,
        headWeight: 700,
        headTracking: '-0.025em',
        subFont: sansFont,
        subWeight: 500,
        gradDirColor: 'rgba(14, 13, 12, 0.36) 0%, rgba(14, 13, 12, 0.10) 55%, rgba(14, 13, 12, 0) 100%',
        boxExtra: `
          background: rgba(18, 17, 16, 0.48);
          border: 1.5px solid rgba(242, 214, 172, 0.34);
          border-radius: 22px;
          padding: 26px 30px;
          gap: 14px;
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 14px 36px rgba(0, 0, 0, 0.28);
        `,
        eyebrowCss: `
          display: inline-flex; align-self: flex-start;
          padding: 6px 18px; border-radius: 999px;
          background: rgba(242, 214, 172, 0.20);
          border: 1px solid rgba(242, 214, 172, 0.56);
          color: #f8e2be;
          font-family: ${sansFont};
          font-size: 25px; font-weight: 700; letter-spacing: 0.05em;
        `,
        headlineWrap: false,
        headlineSpanCss: '',
        headlineLineHeight: '1.34',
        subWrap: false,
        subSpanCss: '',
        subLineHeight: '1.46',
        subSize: 37,
        endingBg: 'radial-gradient(circle at 50% 36%, #23201c 0%, #100f0e 100%)',
        endingNameFont: sansFont,
        endingNameWeight: 700,
      },
      'lookbook-center': {
        bodyFont: sansFont,
        headFont: serifFont,
        headWeight: 700,
        headTracking: '-0.02em',
        subFont: sansFont,
        subWeight: 500,
        gradDirColor: 'rgba(14, 13, 12, 0.44) 0%, rgba(14, 13, 12, 0.14) 55%, rgba(14, 13, 12, 0) 100%',
        boxExtra: 'align-items: center; text-align: center; gap: 16px;',
        eyebrowCss: `
          display: inline-flex; align-self: center;
          padding: 7px 22px; border-radius: 999px;
          background: rgba(18, 17, 16, 0.40);
          border: 1px solid rgba(242, 214, 172, 0.58);
          color: #f7e1bc;
          font-family: ${sansFont};
          font-size: 25px; font-weight: 600; letter-spacing: 0.1em;
          text-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
        `,
        headlineWrap: true,
        headlineSpanCss: `
          display: inline;
          background: rgba(18, 17, 16, 0.40);
          color: #fffdf9;
          padding: 8px 26px;
          border-radius: 14px;
          box-decoration-break: clone;
          -webkit-box-decoration-break: clone;
          text-shadow: 0 2px 12px rgba(0, 0, 0, 0.42);
          box-shadow: inset 0 0 0 1px rgba(242, 214, 172, 0.22), 0 8px 24px rgba(0, 0, 0, 0.22);
        `,
        headlineLineHeight: '1.58',
        subWrap: true,
        subSpanCss: `
          display: inline;
          background: rgba(18, 17, 16, 0.32);
          color: rgba(255, 250, 243, 0.96);
          padding: 6px 18px;
          border-radius: 11px;
          box-decoration-break: clone;
          -webkit-box-decoration-break: clone;
          text-shadow: 0 1px 8px rgba(0, 0, 0, 0.35);
        `,
        subLineHeight: '1.62',
        subSize: 36,
        endingBg: 'radial-gradient(circle at 50% 35%, #24201b 0%, #11100e 100%)',
        endingNameFont: serifFont,
        endingNameWeight: 700,
      },
    };

    const theme = themes[styleKey] || themes['reels-highlight'];

    const pickHeadlineSize = (txt = '') => {
      const len = String(txt || '').trim().length;
      if (isBlackBandMode) {
        return len <= 14 ? 42 : len <= 22 ? 38 : len <= 30 ? 34 : 30;
      }
      if (isShoppingLiveSafe) {
        return len <= 12 ? 52 : len <= 20 ? 46 : len <= 28 ? 40 : 35;
      }
      return len <= 12 ? 60 : len <= 20 ? 52 : len <= 28 ? 46 : 42;
    };

    const gradPosCss = isBlackBandMode
      ? 'display: none;'
      : (isShoppingLiveSafe
        ? (isUpper
          ? `top: 0; height: 740px; background: linear-gradient(to bottom, rgba(14, 14, 16, 0.34) 0%, rgba(14, 14, 16, 0.24) 55%, rgba(14, 14, 16, 0) 100%);`
          : `bottom: 0; height: 960px; background: linear-gradient(to top, rgba(14, 14, 16, 0.28) 0%, rgba(14, 14, 16, 0.24) 62%, rgba(14, 14, 16, 0) 100%);`)
        : (isUpper
          ? `top: 0; height: 600px; background: linear-gradient(to bottom, ${theme.gradDirColor});`
          : `bottom: 0; height: ${bottomPx + 420}px; background: linear-gradient(to top, ${theme.gradDirColor});`));

    const safeUpperTop = isShoppingLiveSafe && showLogo ? topPx + 62 : topPx;
    const captionPosCss = isLetterbox
      ? `top: ${frame.descY}px; height: ${frame.descH}px; left: 68px; right: 184px; justify-content: center;`
      : (isTopHeaderFull
        ? `top: ${frame.descY}px; height: ${frame.descH}px; left: 68px; right: 180px; justify-content: center;`
        : (isShoppingLiveSafe
          ? (isUpper
            ? `top: ${safeUpperTop}px; left: 64px; right: ${rightPx}px;`
            : `bottom: ${bottomPx}px; left: 64px; right: ${rightPx}px;`)
          : (isUpper
            ? `top: ${topPx}px; left: ${isCentered ? 88 : 68}px; right: 184px;`
            : `bottom: ${bottomPx}px; left: ${isCentered ? 88 : 68}px; right: 184px;`)));

    const blackBandBoxCss = isBlackBandMode ? `
      background: transparent !important;
      border: none !important;
      padding: 0 !important;
      box-shadow: none !important;
      gap: 10px !important;
      align-items: ${isCentered ? 'center' : 'flex-start'};
      text-align: ${isCentered ? 'center' : 'left'};
    ` : '';

    const baseCss = `
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: ${WIDTH}px;
        height: ${HEIGHT}px;
        background: transparent;
        font-family: ${theme.bodyFont};
        color: #ffffff;
        overflow: hidden;
        -webkit-font-smoothing: antialiased;
        font-synthesis: none;
      }
      .top-store-mark {
        position: absolute;
        top: ${isShoppingLiveSafe ? 168 : 112}px;
        left: ${isShoppingLiveSafe ? 56 : 64}px;
        display: inline-flex;
        align-items: center;
        gap: 9px;
        padding: ${isShoppingLiveSafe ? '6px 16px' : '8px 18px'};
        border-radius: 999px;
        background: rgba(16, 16, 18, 0.30);
        border: 1px solid rgba(255, 255, 255, 0.24);
        backdrop-filter: blur(8px);
        color: rgba(255, 252, 246, 0.95);
        font-family: ${sansFont};
        font-size: ${isShoppingLiveSafe ? 19 : 21}px;
        font-weight: 600;
        letter-spacing: 0.12em;
        text-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
      }
      .top-store-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: rgba(240, 208, 162, 0.95);
      }
      .letterbox-header {
        position: absolute;
        top: 0; left: 0; right: 0;
        height: ${frame.topBarH}px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-end;
        padding-bottom: 18px;
        gap: 10px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.14);
      }
      .letterbox-logo-img {
        height: 34px;
        display: block;
        filter: brightness(0) invert(1);
        opacity: 0.96;
      }
      .letterbox-logo-fallback {
        font-family: ${sansFont};
        font-size: 36px;
        font-weight: 800;
        letter-spacing: 0.26em;
        color: #ffffff;
      }
      .letterbox-sub-store {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-family: ${sansFont};
        font-size: 19px;
        font-weight: 600;
        letter-spacing: 0.22em;
        color: rgba(238, 214, 174, 0.92);
      }
      .letterbox-stage-bottom-line {
        position: absolute;
        top: ${frame.stageY + frame.stageH}px;
        left: 0; right: 0;
        height: 1px;
        background: rgba(255, 255, 255, 0.14);
      }
      .topheader-brand-row {
        position: absolute;
        top: 98px;
        left: 68px;
        right: 180px;
        display: flex;
        align-items: center;
        gap: 14px;
      }
      .topheader-logo-img {
        height: 24px;
        display: block;
        filter: brightness(0) invert(1);
        opacity: 0.95;
      }
      .topheader-divider {
        width: 1px;
        height: 16px;
        background: rgba(238, 214, 174, 0.45);
      }
      .topheader-store {
        font-family: ${sansFont};
        font-size: 19px;
        font-weight: 600;
        letter-spacing: 0.14em;
        color: rgba(238, 214, 174, 0.92);
      }
      .topheader-bottom-line {
        position: absolute;
        top: ${frame.topBarH - 1}px;
        left: 0; right: 0;
        height: 1px;
        background: rgba(255, 255, 255, 0.14);
      }
      .bottom-grad {
        position: absolute;
        left: 0;
        right: 0;
        ${gradPosCss}
      }
      .caption-box {
        position: absolute;
        ${captionPosCss}
        display: flex;
        flex-direction: column;
        gap: 16px;
        ${theme.boxExtra}
        ${blackBandBoxCss}
      }
      .eyebrow {
        ${isBlackBandMode ? `
          display: inline-flex; align-self: ${isCentered ? 'center' : 'flex-start'};
          padding: 4px 15px; border-radius: 999px;
          background: rgba(242, 214, 172, 0.14);
          border: 1px solid rgba(242, 214, 172, 0.52);
          color: #f4d8ab;
          font-family: ${sansFont};
          font-size: 21px; font-weight: 700; letter-spacing: 0.06em;
        ` : theme.eyebrowCss}
      }
      .headline {
        font-family: ${theme.headFont};
        line-height: ${isBlackBandMode ? '1.30' : theme.headlineLineHeight};
        font-weight: ${theme.headWeight};
        letter-spacing: ${theme.headTracking};
        color: #ffffff;
        text-shadow: ${isBlackBandMode ? 'none' : '0 4px 22px rgba(0, 0, 0, 0.68), 0 2px 6px rgba(0, 0, 0, 0.55)'};
        word-break: keep-all;
        text-wrap: balance;
      }
      .hl-text {
        ${isBlackBandMode ? 'display: inline; background: transparent; padding: 0; box-shadow: none;' : theme.headlineSpanCss}
      }
      .subline {
        font-family: ${theme.subFont};
        font-size: ${isBlackBandMode ? 26 : theme.subSize}px;
        line-height: ${isBlackBandMode ? '1.38' : theme.subLineHeight};
        font-weight: ${theme.subWeight};
        letter-spacing: -0.01em;
        color: ${isBlackBandMode ? 'rgba(235, 226, 212, 0.90)' : 'rgba(252, 246, 236, 0.96)'};
        text-shadow: ${isBlackBandMode ? 'none' : '0 3px 16px rgba(0, 0, 0, 0.68), 0 1px 4px rgba(0, 0, 0, 0.5)'};
        word-break: keep-all;
      }
      .sub-text {
        ${isBlackBandMode ? 'display: inline; background: transparent; padding: 0; box-shadow: none;' : theme.subSpanCss}
      }
      .color-row {
        display: flex;
        flex-wrap: wrap;
        gap: ${isBlackBandMode ? 8 : 12}px;
        align-items: center;
        justify-content: ${isCentered ? 'center' : 'flex-start'};
        margin-top: ${isBlackBandMode ? 4 : 8}px;
      }
      .color-chip {
        display: inline-flex;
        align-items: center;
        gap: ${isBlackBandMode ? 8 : 11}px;
        padding: ${isBlackBandMode ? '6px 14px' : '10px 20px'};
        border-radius: 999px;
        background: ${isBlackBandMode ? 'rgba(255, 255, 255, 0.10)' : 'rgba(16, 16, 18, 0.78)'};
        border: 1.5px solid rgba(255, 255, 255, 0.30);
        font-family: ${sansFont};
        font-size: ${isBlackBandMode ? 21 : 28}px;
        font-weight: 600;
        letter-spacing: 0.01em;
        color: #ffffff;
        box-shadow: ${isBlackBandMode ? 'none' : '0 4px 14px rgba(0, 0, 0, 0.32)'};
      }
      .swatch {
        width: ${isBlackBandMode ? 18 : 24}px;
        height: ${isBlackBandMode ? 18 : 24}px;
        border-radius: 50%;
        border: 2px solid rgba(255, 255, 255, 0.9);
        flex-shrink: 0;
      }
    `;

    // 1) 상단 공식 GIORDANO 로고 헤더 (레터박스/상단헤더) 또는 모바일 안전 좌측 상단 워터마크 생성
    let brandOverlayPath = canReuseBrand ? prebakedBrandPath : null;
    if (!brandOverlayPath && (showLogo || isBlackBandMode)) {
      let brandInner = '';
      if (isLetterbox) {
        const logoTag = logoDataUrl
          ? `<img class="letterbox-logo-img" src="${logoDataUrl}" alt="GIORDANO">`
          : `<div class="letterbox-logo-fallback">GIORDANO</div>`;
        brandInner = `
          <div class="letterbox-header">
            ${showLogo ? logoTag : ''}
            <div class="letterbox-sub-store"><span class="top-store-dot"></span><span>${escapeHtml(facts.storeName || '동탄롯데 지오다노')}</span></div>
          </div>
          <div class="letterbox-stage-bottom-line"></div>
        `;
      } else if (isTopHeaderFull) {
        const logoTag = logoDataUrl
          ? `<img class="topheader-logo-img" src="${logoDataUrl}" alt="GIORDANO">`
          : `<span class="letterbox-logo-fallback" style="font-size:24px;">GIORDANO</span>`;
        brandInner = `
          <div class="topheader-brand-row">
            ${showLogo ? logoTag : ''}
            ${showLogo ? '<span class="topheader-divider"></span>' : ''}
            <span class="topheader-store">${escapeHtml(facts.storeName || '동탄롯데 지오다노')}</span>
          </div>
          <div class="topheader-bottom-line"></div>
        `;
      } else if (showLogo) {
        brandInner = `<div class="top-store-mark"><span class="top-store-dot"></span><span>${escapeHtml(facts.storeName || '동탄롯데 지오다노')}</span></div>`;
      }
      if (brandInner) {
        const brandHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body>${brandInner}</body></html>`;
        await page.setContent(brandHtml, {waitUntil: 'load'});
        await page.evaluate(() => document.fonts?.ready).catch(() => {});
        brandOverlayPath = path.join(workDir, 'brand-top.png');
        await page.screenshot({path: brandOverlayPath, omitBackground: true});
      }
    }

    // 2) 전역 타임라인 자막 렌더링 (인사이드온 42화 1줄 하이라이트 초고속 PNG 또는 30fps 모션 자막)
    const globalOverlayCues = [];
    for (let i = 0; i < globalCaptions.length; i++) {
      const c = globalCaptions[i];
      const hasCaption = Boolean(c.badge || c.mainText || c.subText || c.renderColorRow);
      if (!hasCaption) continue;

      if (c.bbcHighlight) {
        const bbcPngPath = await renderBbcHighlightCaptionPng({
          page,
          workDir,
          index: i,
          cue: c,
          cleanColors,
          motionStyleId,
          bbcPaletteId,
          isShoppingLiveSafe,
          priceInfo,
        });
        globalOverlayCues.push({
          path: bbcPngPath,
          isMotionVideo: false,
          fastPop: true,
          startSec: c.startSec,
          endSec: c.endSec,
        });
        continue;
      }

      const headSize = pickHeadlineSize(c.mainText);
      const headInner = theme.headlineWrap
        ? `<span class="hl-text">${escapeHtml(c.mainText)}</span>`
        : escapeHtml(c.mainText);
      const subInner = theme.subWrap
        ? `<span class="sub-text">${escapeHtml(c.subText)}</span>`
        : escapeHtml(c.subText);

      const motionMovPath = await renderMotionCaptionClip({
        page,
        runFFmpeg,
        workDir,
        index: i,
        cue: c,
        durationSec: Math.max(0.8, c.endSec - c.startSec),
        baseCss,
        headSize,
        headInner,
        subInner,
        cleanColors,
        isBlackBandMode,
        priceInfo,
        motionStyleId,
        isLightGarment,
        fps: FPS,
      });

      globalOverlayCues.push({
        path: motionMovPath,
        isMotionVideo: true,
        startSec: c.startSec,
        endSec: c.endSec,
      });
    }

    // 2-b) 실물 디테일(기모 안감·원단) 클립 전용 30fps 애니메이션 모션그래픽 화살표·펄스 링 콜아웃 오버레이 생성
    if (Array.isArray(detailCalloutCues) && detailCalloutCues.length) {
      for (let ci = 0; ci < detailCalloutCues.length; ci++) {
        const dc = detailCalloutCues[ci];
        if (!dc?.callouts?.length || dc.endSec - dc.startSec < 0.7) continue;
        const calloutMov = await renderDetailCalloutMotionOverlay({
          page,
          runFFmpeg,
          workDir,
          index: ci,
          durationSec: Math.max(0.9, dc.endSec - dc.startSec),
          callouts: dc.callouts,
          motionStyleId,
          width: WIDTH,
          height: HEIGHT,
        }).catch(() => null);
        if (calloutMov) {
          globalOverlayCues.push({
            path: calloutMov,
            isMotionVideo: true,
            startSec: dc.startSec,
            endSec: dc.endSec,
          });
        }
      }
    }

    let endingPath = null;
    let endingVideoPath = null;
    if (includeEnding) {
      if (prebakedEndingPath && fs.existsSync(prebakedEndingPath)) {
        endingVideoPath = prebakedEndingPath;
        endingPath = prebakedEndingPath;
      } else {
        const endNameSize = isShoppingLiveSafe
          ? (cleanName.length <= 14 ? 46 : cleanName.length <= 24 ? 40 : 34)
          : (cleanName.length <= 14 ? 58 : cleanName.length <= 24 ? 48 : 40);
        const endingPadCss = isShoppingLiveSafe
          ? '268px 104px 568px 104px'
          : '140px 140px 465px 140px';
        const endingGapCss = isShoppingLiveSafe ? '14px' : '22px';
        endingVideoPath = await renderMotionEndingVideo({
          page,
          runFFmpeg,
          workDir,
          videoCodecArgs: getSegVideoCodecArgs(),
          endingSec,
          width: WIDTH,
          height: HEIGHT,
          fps: FPS,
          theme,
          sansFont,
          endingPadCss,
          endingGapCss,
          endNameSize,
          showLogo,
          logoDataUrl,
          heroBgDataUrl,
          storeName: facts.storeName || '동탄롯데 지오다노',
          cleanName,
          cleanStyle,
          showPrice,
          priceInfo,
          cleanPrice,
          cleanMaterial,
          showColors,
          cleanColors,
          storeUrl: facts.storeUrl,
          includeSevenDayShipping,
          motionStyleId,
          isLightGarment,
        });
        endingPath = endingVideoPath;
      }
    }

    // 9:16 고클릭 전용 커버 썸네일(.jpg) 1장 동시 생성 (약 0.35초, 피드 정지 썸네일용)
    let coverTmpPath = null;
    try {
      const coverTarget = path.join(workDir, 'cover-thumb.jpg');
      const hookForCover = String(
        globalCaptions.find(c => c?.mainText)?.mainText
        || facts.hookText
        || cleanName
        || ''
      ).trim();
      coverTmpPath = await renderShortsCoverThumbnailJpg({
        page,
        outJpgPath: coverTarget,
        logoDataUrl,
        heroBgDataUrl,
        showLogo,
        storeName: facts.storeName || '동탄롯데 지오다노',
        cleanName,
        hookLine: hookForCover,
        priceInfo,
        cleanColors,
        includeSevenDayShipping,
        motionStyleId,
        width: WIDTH,
        height: HEIGHT,
      });
    } catch {
      coverTmpPath = null;
    }

    return {brandOverlayPath, globalOverlayCues, endingPath, endingVideoPath, coverTmpPath};
  } finally {
    await browser.close().catch(() => {});
  }
}

async function runFFmpeg(args) {
  const {ffmpeg, available} = findFFmpegTools();
  if (!available) throw new Error('FFmpeg 실행 파일을 찾지 못했습니다.');
  try {
    await execFileAsync(ffmpeg, args, {timeout: 300000, maxBuffer: 16 * 1024 * 1024, windowsHide: true});
  } catch (err) {
    const tail = String(err.stderr || err.message || '').split(/\r?\n/).slice(-8).join('\n');
    throw new Error(`영상 인코딩 중 오류가 발생했습니다:\n${tail}`);
  }
}

async function encodeImageSegment({asset, duration, motionIndex, frameLayoutObj, frameLayoutKey, garmentCategory, studioTone, workDir, segOut, dynamicPhotoCinema = false, use25DParallax = false}) {
  // 원본 배경 100% 유지 원칙: 기본은 배경 분리(2.5D 누끼/가상 GIORDANO 벽)를 사용하지 않고
  // 원본 사진 그대로에 절제된 8~12% 스피드 램프 무빙만 적용한다.
  if (use25DParallax && dynamicPhotoCinema && !asset.isPrebuiltCanvas && !asset.isMacroDetail && motionIndex % 2 === 0) {
    const check = await canSafelyUse25DParallax(asset);
    if (check.safe) {
      try {
        return await encodeDynamic25DSegment({
          asset,
          duration,
          motionIndex,
          frameLayoutObj,
          frameLayoutKey,
          garmentCategory,
          studioTone: studioTone || '#efeae2',
          workDir,
          segOut,
          runFFmpeg,
          segVideoCodecArgs: getSegVideoCodecArgs(),
        });
      } catch {
        // 안전 가드: 2.5D 처리 중 예기치 못한 오류 시 원본 풀프레임 스냅 카메라 모션으로 무결점 폴백
      }
    }
  }

  const canvasPath = asset.isPrebuiltCanvas
    ? asset.filePath
    : path.join(workDir, `canvas-${path.basename(segOut, '.mp4')}.jpg`);
  if (!asset.isPrebuiltCanvas) {
    await prepareImageCanvas(asset, canvasPath, studioTone || '#efeae2', frameLayoutKey, garmentCategory);
  }
  const frames = Math.max(30, Math.round(duration * FPS));
  const motion = dynamicPhotoCinema
    ? buildDynamicPhotoZoompanExpr(motionIndex, frames, garmentCategory, Boolean(asset.isMacroDetail))
    : buildGimbalZoompanExpr(motionIndex, frames, garmentCategory);
  const stageH = frameLayoutObj.stageH;
  const stageY = frameLayoutObj.stageY;
  const imgPadExpr = (frameLayoutKey === 'fullscreen' || frameLayoutKey === 'shoppinglive-safe')
    ? ''
    : `,pad=${WIDTH}:${HEIGHT}:0:${stageY}:color=black`;

  // 단독 컬러 착용 컷 우측 상단(좌측 동탄롯데 워터마크 y=268과 수평 대칭) 고정 컬러 배지:
  // zoompan 이후 최종 1080x1920 프레임 위에 오버레이해 줌·패닝 시 글자 잘림·흔들림 0% 보장!
  const cleanColorLabel = (frameLayoutKey === 'shoppinglive-safe' && !asset.isPrebuiltCanvas && !asset.isMacroDetail && asset.kind !== 'split-showcase')
    ? String(asset.colorName || '').replace(/\([^)]*\)/g, '').replace(/^split-page-\d+$/i, '').trim().slice(0, 10)
    : '';
  let colorBadgePath = null;
  if (cleanColorLabel) {
    colorBadgePath = path.join(workDir, `cbadge-${path.basename(segOut, '.mp4')}.png`);
    const fontSize = 21;
    const pillH = 38;
    const pillW = Math.min(340, Math.max(92, cleanColorLabel.length * (fontSize * 0.95) + 34));
    const pillX = WIDTH - 64 - pillW;
    const pillY = 268;
    const badgeSvg = Buffer.from(`
      <svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
        <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(pillH / 2)}" fill="rgba(18,17,15,0.52)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
        <text x="${pillX + Math.round(pillW / 2)}" y="${pillY + 26}" text-anchor="middle" font-family="'Noto Sans KR','Malgun Gothic',sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff">${escapeHtml(cleanColorLabel)}</text>
      </svg>
    `);
    await sharp(badgeSvg).png().toFile(colorBadgePath);
  }

  const args = [
    '-y',
    '-i', canvasPath,
    '-f', 'lavfi', '-t', String(duration), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
  ];
  let filterComplex;
  if (colorBadgePath) {
    args.push('-i', colorBadgePath);
    filterComplex = `[0:v]scale=${WIDTH * 2}:${stageH * 2}:flags=lanczos,zoompan=z='${motion.z}':x='${motion.x}':y='${motion.y}':d=${frames}:s=${WIDTH}x${stageH}:fps=${FPS}${imgPadExpr},setsar=1[vbase];[vbase][2:v]overlay=0:0:shortest=0,format=yuv420p[vout]`;
  } else {
    filterComplex = `[0:v]scale=${WIDTH * 2}:${stageH * 2}:flags=lanczos,zoompan=z='${motion.z}':x='${motion.x}':y='${motion.y}':d=${frames}:s=${WIDTH}x${stageH}:fps=${FPS}${imgPadExpr},setsar=1,format=yuv420p[vout]`;
  }
  args.push(
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '1:a',
    '-t', String(duration),
    ...getSegVideoCodecArgs(),
    '-r', String(FPS),
    '-c:a', 'aac',
    '-b:a', '192k',
    segOut,
  );
  await runFFmpeg(args);
  return segOut;
}

async function encodeVideoSegment({clip, frameLayoutObj, frameLayoutKey, garmentCategory, keepOriginalAudio, originalVolume, videoSpeed, segOut}) {
  const probe = await probeMedia(clip.asset.filePath).catch(() => ({hasAudio: false}));
  const useClipAudio = keepOriginalAudio && probe.hasAudio;
  const clipSpeed = normalizeVideoSpeed(clip.speed ?? videoSpeed);
  const inputReadSec = Number(clip.sourceDuration || (clip.duration * clipSpeed));
  const args = [
    '-y',
    '-ss', String(clip.start),
    '-t', String(Number(inputReadSec.toFixed(2))),
    '-i', clip.asset.filePath,
  ];
  let silenceIdx = null;
  if (!useClipAudio) {
    args.push('-f', 'lavfi', '-t', String(clip.duration), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
    silenceIdx = 1;
  }

  const speedVideoExpr = Math.abs(clipSpeed - 1) > 0.01 ? `setpts=(PTS-STARTPTS)/${clipSpeed},fps=${FPS},` : 'setpts=PTS-STARTPTS,';
  const speedAudioExpr = Math.abs(clipSpeed - 1) > 0.01 ? `atempo=${clipSpeed},` : '';
  const isVidsClip = clip.asset?.kind === 'vids';
  let videoFilter;
  if (frameLayoutKey === 'letterbox-black') {
    const sH = frameLayoutObj.stageH;
    const sY = frameLayoutObj.stageY;
    const cropYFactor = garmentCategory === 'bottom' ? '0.62' : '0.03';
    videoFilter = `[0:v]${speedVideoExpr}scale=${WIDTH}:${sH}:force_original_aspect_ratio=increase,crop=${WIDTH}:${sH}:(iw-${WIDTH})/2:round((ih-${sH})*${cropYFactor}),pad=${WIDTH}:${HEIGHT}:0:${sY}:color=black,fps=${FPS},setsar=1,format=yuv420p[vout]`;
  } else if (frameLayoutKey === 'top-header-full') {
    const sH = frameLayoutObj.stageH;
    const sY = frameLayoutObj.stageY;
    const cropYFactor = garmentCategory === 'bottom' ? '0.62' : '0.06';
    videoFilter = `[0:v]${speedVideoExpr}scale=${WIDTH}:${sH}:force_original_aspect_ratio=increase,crop=${WIDTH}:${sH}:(iw-${WIDTH})/2:round((ih-${sH})*${cropYFactor}),pad=${WIDTH}:${HEIGHT}:0:${sY}:color=black,fps=${FPS},setsar=1,format=yuv420p[vout]`;
  } else if (frameLayoutKey === 'shoppinglive-safe') {
    if (isVidsClip) {
      // Google Vids 우측 하단 제미나이 ✦ 워터마크(하단 약 6~7%)를 정중앙 구도·옷 전체를 지키면서 깔끔하게 화면 밖으로 제거!
      videoFilter = `[0:v]${speedVideoExpr}scale=1252:2226:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT}:(iw-${WIDTH})/2:10,fps=${FPS},setsar=1,format=yuv420p[vout]`;
    } else {
      videoFilter = [
        `[0:v]${speedVideoExpr}split=2[bg0][fg0]`,
        `[bg0]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=24:4[bg]`,
        `[fg0]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease[fg]`,
        `[bg][fg]overlay=(W-w)/2:round((H-h)*0.36),fps=${FPS},setsar=1,format=yuv420p[vout]`,
      ].join(';');
    }
  } else {
    if (isVidsClip) {
      videoFilter = `[0:v]${speedVideoExpr}scale=1252:2226:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT}:(iw-${WIDTH})/2:10,fps=${FPS},setsar=1,format=yuv420p[vout]`;
    } else {
      videoFilter = [
        `[0:v]${speedVideoExpr}split=2[bg0][fg0]`,
        `[bg0]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=24:4[bg]`,
        `[fg0]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease[fg]`,
        `[bg][fg]overlay=(W-w)/2:(H-h)/2,fps=${FPS},setsar=1,format=yuv420p[vout]`,
      ].join(';');
    }
  }

  const audioFilter = useClipAudio
    ? `;[0:a]${speedAudioExpr}volume=${originalVolume},aresample=48000,aformat=channel_layouts=stereo[aout]`
    : `;[${silenceIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo[aout]`;

  args.push(
    '-filter_complex', videoFilter + audioFilter,
    '-map', '[vout]',
    '-map', '[aout]',
    '-t', String(clip.duration),
    ...getSegVideoCodecArgs(),
    '-r', String(FPS),
    '-c:a', 'aac',
    '-b:a', '192k',
    segOut,
  );
  await runFFmpeg(args);
  return segOut;
}

/**
 * 패스트트랙(Fast-Track) 사전 제작 엔진:
 * Google Flow가 클라우드에서 12초 AI 영상을 생성하는 90~120초 동안
 * 내 PC가 놀지 않고 타 컬러 사진 컷 · 전 컬러 3분할 컷 · 30fps 시네마틱 엔딩 · 브랜드 워터마크 · BGM을
 * 완전 병렬로 미리 제작해 대기한다. (AI 영상 도착 즉시 6~10초 만에 최종 완성!)
 */
export async function prebakeFastTrackAssets({
  photoAssets = [],
  splitColorAssets = [],
  facts = {},
  options = {},
  bgmPath = null,
  prebakeDir,
  logoPath,
  onProgress = () => {},
}) {
  const ff = findFFmpegTools();
  if (!ff.available || !prebakeDir) return null;
  await mkdir(prebakeDir, {recursive: true});

  const frameLayoutObj = resolveFrameLayout(options.frameLayout || 'shoppinglive-safe');
  const frameLayoutKey = frameLayoutObj.key;
  const garmentCategory = classifyGarmentCategory(facts);
  const endingSig = computeEndingSignature(facts, options, frameLayoutKey);
  const includeEnding = options.includeEnding !== false;
  const endingSec = 4.0;
  const studioTone = options.studioTone || '#efeae2';

  const result = {
    dir: prebakeDir,
    frameLayoutKey,
    garmentCategory,
    endingSig,
    photoSegsByKey: {},
    videoSegsByKey: {},
    splitSegPath: null,
    splitKey: '',
    brandOverlayPath: null,
    endingVideoPath: null,
    bgmWavPath: null,
    builtinBgm: options.builtinBgm || 'lounge-pad',
    readyAt: 0,
  };

  const tasks = [];

  // 1) 타 컬러 사진 컷 병렬 사전 인코딩 (1.9초~2.3초 규격)
  const validPhotos = (photoAssets || []).filter(a => a && a.mediaType === 'image' && a.filePath && fs.existsSync(a.filePath)).slice(0, 3);
  const estPhotoDur = validPhotos.length === 1 ? 2.45 : (validPhotos.length === 2 ? 2.2 : 1.9);
  validPhotos.forEach((asset, idx) => {
    const motionIdx = idx + 1; // 0번이 메인 AI 영상이므로 사진은 1번부터 시작
    const key = makeSegmentCacheKey(asset, estPhotoDur, frameLayoutKey, garmentCategory, `img:${motionIdx}`);
    const segOut = path.join(prebakeDir, `pre-photo-${idx + 1}.mp4`);
    tasks.push(
      encodeImageSegment({
        asset,
        duration: estPhotoDur,
        motionIndex: motionIdx,
        frameLayoutObj,
        frameLayoutKey,
        garmentCategory,
        studioTone,
        workDir: prebakeDir,
        segOut,
      }).then(() => {
        result.photoSegsByKey[key] = segOut;
        // 실제 최종 plan.clips에서 duration이 약간 달라질 수도 있으므로 파일 경로 기준 폴백 키도 저장
        result.photoSegsByKey[`file:${asset.filePath}|${frameLayoutKey}|${garmentCategory}`] = {path: segOut, duration: estPhotoDur};
      }).catch(() => {})
    );
  });

  // 2) 전 컬러 3분할 컷 사전 인코딩
  const splitSources = (splitColorAssets || []).filter(a => a?.filePath && fs.existsSync(a.filePath));
  const splitInput = splitSources.length >= 2 ? splitSources : validPhotos;
  if (options.includeSplitShowcase !== false && splitInput.length >= 2) {
    const splitCanvasPath = path.join(prebakeDir, 'pre-split-canvas.jpg');
    const splitSegOut = path.join(prebakeDir, 'pre-split.mp4');
    const splitKey = createHash('sha1').update(`${splitInput.map(x => x.filePath).join('|')}|${frameLayoutKey}|${garmentCategory}`).digest('hex').slice(0, 16);
    tasks.push(
      createMultiColorSplitCanvas(splitInput, splitCanvasPath, frameLayoutKey, garmentCategory)
        .then(async (splitRes) => {
          if (!splitRes?.path) return;
          await encodeImageSegment({
            asset: {filePath: splitRes.path, isPrebuiltCanvas: true, kind: 'split-showcase'},
            duration: 2.5,
            motionIndex: 5,
            frameLayoutObj,
            frameLayoutKey,
            garmentCategory,
            studioTone,
            workDir: prebakeDir,
            segOut: splitSegOut,
          });
          result.splitSegPath = splitSegOut;
          result.splitKey = splitKey;
        })
        .catch(() => {})
    );
  }

  // 3) 30fps 시네마틱 엔딩 + 브랜드 워터마크 사전 렌더링
  tasks.push(
    renderOverlaysWithBrowser({
      workDir: prebakeDir,
      logoPath,
      facts,
      globalCaptions: [],
      includeEnding,
      endingSec,
      captionStyle: options.captionStyle || 'reels-highlight',
      captionPosition: options.captionPosition || 'safe-lower',
      frameLayout: frameLayoutKey,
    }).then((ov) => {
      result.brandOverlayPath = ov.brandOverlayPath;
      result.endingVideoPath = ov.endingVideoPath;
    }).catch(() => {})
  );

  // 4) 스마트 랜덤 BGM WAV 사전 합성
  const effectiveCustomBgm = (bgmPath && fs.existsSync(bgmPath)) ? bgmPath : null;
  if (!effectiveCustomBgm && result.builtinBgm && result.builtinBgm !== 'none') {
    const bgmOut = path.join(prebakeDir, `pre-bgm-${result.builtinBgm}.wav`);
    tasks.push(
      generateBuiltinBgmWav(result.builtinBgm, bgmOut, 26)
        .then((p) => { if (p) result.bgmWavPath = p; })
        .catch(() => {})
    );
  }

  onProgress('⚡ 패스트트랙 사전 제작 시작 (사진 컷 · 3분할 · 30fps 엔딩 · BGM 병렬 준비 중)…');
  await Promise.all(tasks);
  result.readyAt = Date.now();
  const readyCount = Object.keys(result.photoSegsByKey).filter(k => !k.startsWith('file:')).length;
  onProgress(`⚡ 패스트트랙 사전 제작 완료! (사진 ${readyCount}컷${result.splitSegPath ? ' · 3분할' : ''}${result.endingVideoPath ? ' · 30fps 엔딩' : ''}${result.bgmWavPath ? ' · BGM' : ''} 대기 중)`);
  return result;
}

/**
 * ⚡ Google Vids 8초 병렬 사전 제작 파이프라인 (Vids 클라우드 대기 35~45초 동안 내 PC 사전 완료):
 *   1) 여성 쇼호스트 대본 + Gemini TTS 음성(WAV) + 5문장 실측 타임코드 선행 생성
 *   2) 확정 타임라인 기준 후반 매장 실물·착장 사진 컷 전체 역동 무빙 MP4 선행 인코딩
 *   3) 전 컬러 3분할 컷 + 30fps 반투명 엔딩 카드 + 상단 워터마크 + BGM WAV 병렬 선행 완료
 * → Vids 8초가 내려오는 순간 남은 작업은 Vids 1컷 인코딩 + 1줄 자막 PNG + 최종 합치기(약 6~8초)!
 */
export async function prebakeVidsHybridAssets({
  assets = [],
  splitColorAssets = [],
  facts = {},
  options = {},
  bgmPath = null,
  prebakeDir,
  logoPath,
  vidsDurationSec = 8.0,
  onProgress = () => {},
} = {}) {
  const ff = findFFmpegTools();
  if (!ff.available || !prebakeDir) return null;
  await mkdir(prebakeDir, {recursive: true});

  const frameLayoutObj = resolveFrameLayout(options.frameLayout || 'shoppinglive-safe');
  const frameLayoutKey = frameLayoutObj.key;
  const garmentCategory = classifyGarmentCategory(facts);
  const dynamicPhotoCinema = options.dynamicPhotoCinema !== false;
  const includeSevenDayShipping = options.includeSevenDayShipping !== false;
  const includeEnding = options.includeEnding !== false;
  const includeSplitShowcase = options.includeSplitShowcase !== false;
  const endingSec = 4.0;

  const motionResolved = resolveMotionStyle({
    requestedStyle: options.motionStyle || 'auto-random',
    facts,
    lastRandomStyle: options.lastRandomMotionStyle || '',
  });
  const activeMotionStyleId = motionResolved.styleId;
  const endingSig = computeEndingSignature(facts, {...options, motionStyle: activeMotionStyleId}, frameLayoutKey);

  const result = {
    dir: prebakeDir,
    frameLayoutKey,
    garmentCategory,
    endingSig,
    motionStyleId: activeMotionStyleId,
    photoSegsByKey: {},
    videoSegsByKey: {},
    splitSegPath: null,
    splitKey: '',
    brandOverlayPath: null,
    endingVideoPath: null,
    bgmWavPath: null,
    builtinBgm: options.builtinBgm ?? 'lounge-pad',
    showhostResult: null,
    readyAt: 0,
  };

  // 가상 Vids 8초 클립을 맨 앞에 둔 동일 타임라인 계획으로 사진 컷 구성을 선행 산출
  const activeImages = (Array.isArray(assets) ? assets : [])
    .filter(a => a && a.enabled !== false && a.mediaType === 'image' && a.filePath && fs.existsSync(a.filePath));
  const virtualVids = {
    id: '__virtual_vids_prebake__',
    kind: 'vids',
    mediaType: 'video',
    filePath: activeImages[0]?.filePath || '',
    enabled: true,
    sourceDurationSec: vidsDurationSec,
    durationSec: vidsDurationSec,
    preferredSpeed: 1.0,
  };
  const plan = buildAutoClipPlan(activeImages.length ? [virtualVids, ...activeImages] : [], {
    ...options,
    targetDurationSec: 25.0,
    includeEnding,
  });

  // 1) BGM WAV + 엔딩 카드 + 워터마크 + (동시에!) 쇼호스트 TTS를 즉시 병렬 착수!
  onProgress('⚡ 병렬 사전 제작 시작: Vids 대기 중 성우 음성·엔딩·BGM·사진 컷을 미리 완성합니다…');

  const refPhotoAsset = activeImages.find(a => a.kind === 'official' && /model/i.test(a.id || a.label || ''))
    || activeImages.find(a => a.kind === 'official')
    || activeImages.find(a => a.kind === 'mannequin')
    || activeImages[0]
    || null;
  const brightnessPromise = refPhotoAsset
    ? detectCaptionZoneBrightness(refPhotoAsset.filePath).catch(() => ({luma: 110, isLightGarment: false}))
    : Promise.resolve({luma: 110, isLightGarment: false});
  const heroBgPromise = buildEndingHeroDataUrl(refPhotoAsset?.filePath || '');

  const showhostTask = (async () => {
    if (options.showhostEnabled === false) return null;
    if (options.prebakedShowhostResult?.wavPath && fs.existsSync(options.prebakedShowhostResult.wavPath)) {
      result.showhostResult = options.prebakedShowhostResult;
      onProgress(`⚡ 사전 제작 1/3 완료: 미리듣기 쇼호스트 음성(${options.prebakedShowhostResult.durationSec}초) 즉시 재사용`);
      return options.prebakedShowhostResult;
    }
    try {
      let scriptText = String(options.showhostScript || '').trim();
      if (!scriptText) {
        const hasMannequinPhotos = activeImages.some(a => a.kind === 'mannequin');
        const gen = await generateShowhostScriptWithGemini(facts, {
          includeSevenDayShipping,
          hasMannequinPhotos,
          storeName: facts.storeName || '동탄롯데 지오다노',
        });
        scriptText = gen.fullText;
      }
      const narrationOut = path.join(prebakeDir, 'pre-showhost-narration.wav');
      const res = await synthesizeShowhostAudio({
        scriptText,
        voice: options.showhostVoice || DEFAULT_SHOWHOST_VOICE,
        speed: options.showhostSpeed ?? DEFAULT_SHOWHOST_SPEED,
        outWavPath: narrationOut,
        workDir: prebakeDir,
      });
      result.showhostResult = res;
      onProgress(`⚡ 사전 제작 1/3 완료: 쇼호스트 음성(${res.durationSec}초) 준비 끝`);
      return res;
    } catch {
      return null;
    }
  })();

  const bgmTask = (async () => {
    const effectiveCustomBgm = (bgmPath && fs.existsSync(bgmPath)) ? bgmPath : null;
    if (!effectiveCustomBgm && result.builtinBgm && result.builtinBgm !== 'none') {
      const bgmOut = path.join(prebakeDir, `pre-bgm-${result.builtinBgm}.wav`);
      const p = await generateBuiltinBgmWav(result.builtinBgm, bgmOut, 34).catch(() => null);
      if (p) result.bgmWavPath = p;
    }
  })();

  const endingTask = (async () => {
    const [bCheck, heroBgDataUrl] = await Promise.all([brightnessPromise, heroBgPromise]);
    const ov = await renderOverlaysWithBrowser({
      workDir: prebakeDir,
      logoPath,
      facts,
      globalCaptions: [],
      includeEnding,
      endingSec,
      captionStyle: options.captionStyle || 'reels-highlight',
      captionPosition: options.captionPosition || 'safe-lower',
      frameLayout: frameLayoutKey,
      motionStyleId: activeMotionStyleId,
      isLightGarment: Boolean(bCheck?.isLightGarment),
      heroBgDataUrl,
      includeSevenDayShipping,
    }).catch(() => null);
    if (ov) {
      result.brandOverlayPath = ov.brandOverlayPath;
      result.endingVideoPath = ov.endingVideoPath;
    }
  })();

  // 쇼호스트 음성 길이가 확정되자마자(약 4~5초) 정확한 각 사진 컷 duration으로 후반 사진 + 3분할 일괄 병렬 인코딩!
  const shRes = await showhostTask;
  const splitExtra = Array.isArray(splitColorAssets) ? splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath)) : [];
  const imageAssetsForSplit = splitExtra.length >= 2 ? splitExtra : activeImages;
  const hasSplit = Boolean(includeSplitShowcase && imageAssetsForSplit.length >= 2);
  const photoClipsOnly = plan.clips.filter(c => c.asset?.mediaType === 'image');
  const totalPhotoSlots = photoClipsOnly.length + (hasSplit ? 1 : 0);

  const plannedXfadeTarget = dynamicPhotoCinema ? 0.30 : 0.56;
  const targetTotalWithEnd = Math.max(
    25.5,
    shRes?.durationSec ? Number((shRes.durationSec + endingSec + 0.6).toFixed(2)) : 27.5
  );
  const totalOverlaps = plannedXfadeTarget * Math.max(0, totalPhotoSlots + 1);
  const photoBudget = Math.max(totalPhotoSlots * 2.1, targetTotalWithEnd - endingSec - vidsDurationSec + totalOverlaps);
  const perPhoto = totalPhotoSlots > 0
    ? Number(Math.max(2.1, Math.min(6.0, photoBudget / totalPhotoSlots)).toFixed(2))
    : 2.5;
  const splitDur = Number(Math.max(2.2, Math.min(4.2, perPhoto)).toFixed(2));

  const modeTag = dynamicPhotoCinema ? 'dynorig3' : 'img3';
  const photoTasks = photoClipsOnly.map((clip, idx) => {
    const motionIndex = idx + 1; // index 0은 Vids 8초 영상이므로 사진은 1부터 시작
    const dur = perPhoto;
    const key = makeSegmentCacheKey(clip.asset, dur, frameLayoutKey, garmentCategory, `${modeTag}:${motionIndex}`);
    const segOut = path.join(prebakeDir, `pre-vids-photo-${idx}-${key}.mp4`);
    return encodeImageSegment({
      asset: clip.asset,
      duration: dur,
      motionIndex,
      frameLayoutObj,
      frameLayoutKey,
      garmentCategory,
      studioTone: options.studioTone || '#efeae2',
      workDir: prebakeDir,
      segOut,
      dynamicPhotoCinema,
    }).then(() => {
      result.photoSegsByKey[key] = segOut;
      result.photoSegsByKey[`file:${modeTag}:${clip.asset.filePath}|${frameLayoutKey}|${garmentCategory}`] = {
        path: segOut,
        duration: dur,
      };
    }).catch(() => {});
  });

  if (hasSplit) {
    const splitKey = createHash('sha1')
      .update(`${imageAssetsForSplit.map(x => x.filePath).join('|')}|${frameLayoutKey}|${garmentCategory}`)
      .digest('hex')
      .slice(0, 16);
    const splitCanvasPath = path.join(prebakeDir, `pre-vids-split-${splitKey}.jpg`);
    const splitSegOut = path.join(prebakeDir, `pre-vids-split-${splitKey}.mp4`);
    photoTasks.push(
      createMultiColorSplitCanvas(imageAssetsForSplit, splitCanvasPath, frameLayoutKey, garmentCategory)
        .then(async (sRes) => {
          if (!sRes?.path) return;
          await encodeImageSegment({
            asset: {
              id: 'auto-split-showcase',
              kind: 'split-showcase',
              mediaType: 'image',
              filePath: sRes.path,
              isPrebuiltCanvas: true,
            },
            duration: splitDur,
            motionIndex: 5,
            frameLayoutObj,
            frameLayoutKey,
            garmentCategory,
            studioTone: options.studioTone || '#efeae2',
            workDir: prebakeDir,
            segOut: splitSegOut,
            dynamicPhotoCinema,
          });
          result.splitSegPath = splitSegOut;
          result.splitKey = splitKey;
        })
        .catch(() => {})
    );
  }

  await Promise.all([bgmTask, endingTask, ...photoTasks]);
  result.readyAt = Date.now();
  const readyCount = Object.keys(result.photoSegsByKey).filter(k => !k.startsWith('file:')).length;
  onProgress(`⚡ 병렬 사전 제작 100% 완료! (성우${result.showhostResult ? ' ✓' : ''} · 사진 ${readyCount}컷${result.splitSegPath ? ' · 3분할' : ''}${result.endingVideoPath ? ' · 엔딩' : ''}${result.bgmWavPath ? ' · BGM' : ''}) — Vids 완료 즉시 초고속 합치기 대기 중`);
  return result;
}

/**
 * 15~20초 스마트스토어 9:16 하이브리드 MP4 최종 렌더링 (패스트트랙 병렬 + 캐시 재사용).
 */
export async function renderShortsVideo({
  assets,
  facts = {},
  options = {},
  bgmPath = null,
  workDir,
  outputsDir,
  logoPath,
  prebaked = null,
  cacheDir = '',
  onProgress = () => {},
}) {
  const ff = findFFmpegTools();
  if (!ff.available) {
    throw new Error('이 PC에서 FFmpeg를 찾지 못했습니다. FFmpeg 설치 후 다시 시도해 주세요.');
  }

  await mkdir(workDir, {recursive: true});
  await mkdir(outputsDir, {recursive: true});
  if (cacheDir) await mkdir(cacheDir, {recursive: true}).catch(() => {});

  onProgress('장면 순서 및 15~20초 타임라인 계산 중…', 10);
  const plan = buildAutoClipPlan(assets, options);

  const frameLayoutObj = resolveFrameLayout(options.frameLayout || 'shoppinglive-safe');
  const frameLayoutKey = frameLayoutObj.key;

  const garmentCategory = classifyGarmentCategory(facts);
  const endingSig = computeEndingSignature(facts, options, frameLayoutKey);

  // 사진 단독 + 초반 8초 Vids 하이브리드 모두 후반 착장·디테일 사진에 '원본 100% 역동 사진 시네마' 기본 적용!
  // (확정 규칙: 과도한 매크로 클로즈업 크롭 금지 → 옷 전체 디테일이 한눈에 보이도록 원본 착장 그대로 유지!)
  const hasAnyVideoClip = plan.clips.some(c => c.asset?.mediaType === 'video');
  const hasVidsOpening = plan.clips.some(c => c.asset?.kind === 'vids');
  const dynamicPhotoCinema = options.dynamicPhotoCinema !== false;
  const includeSevenDayShipping = options.includeSevenDayShipping !== false;

  // 6종 시그니처 모션그래픽 자동 배정 (사전 제작 테마가 있으면 엔딩·자막 통일을 위해 우선 유지)
  const motionResolved = (prebaked?.motionStyleId && (!options.motionStyle || options.motionStyle === 'auto-random'))
    ? resolveMotionStyle({requestedStyle: prebaked.motionStyleId, facts})
    : resolveMotionStyle({
      requestedStyle: options.motionStyle || 'auto-random',
      facts,
      lastRandomStyle: options.lastRandomMotionStyle || '',
    });
  const activeMotionStyleId = motionResolved.styleId;
  const bbcPaletteResolved = resolveBbcColorPalette({
    requestedPalette: options.bbcPalette || 'auto-random',
    facts,
    lastRandomPalette: options.lastRandomBbcPalette || '',
  });
  const activeBbcPaletteId = bbcPaletteResolved.paletteId;
  const effectiveEndingSig = computeEndingSignature(facts, {...options, motionStyle: activeMotionStyleId}, frameLayoutKey);

  // 화이트/밝은 옷 자동 대비(Adaptive Contrast) + 엔딩 배경용 대표 착장 이미지 추출 (공식 모델 착장 컷 최우선)
  const officialModelRef = assets.find(a => a?.mediaType === 'image' && a?.kind === 'official' && /model/i.test(a?.id || a?.label || '') && a?.filePath && fs.existsSync(a.filePath))
    || assets.find(a => a?.mediaType === 'image' && a?.kind === 'official' && a?.filePath && fs.existsSync(a.filePath))
    || plan.clips.find(c => c.asset?.mediaType === 'image' && c.asset?.kind === 'official' && c.asset?.filePath && fs.existsSync(c.asset.filePath))?.asset;
  const refPhotoAsset = officialModelRef
    || plan.clips.find(c => c.asset?.mediaType === 'image' && c.asset?.filePath && fs.existsSync(c.asset.filePath))?.asset
    || assets.find(a => a?.mediaType === 'image' && a?.filePath && fs.existsSync(a.filePath));
  const brightnessCheck = refPhotoAsset
    ? await detectCaptionZoneBrightness(refPhotoAsset.filePath)
    : {luma: 110, isLightGarment: false};
  const isLightGarment = Boolean(brightnessCheck.isLightGarment);
  const heroBgDataUrl = await buildEndingHeroDataUrl(refPhotoAsset?.filePath || '');

  // 여성 쇼호스트 Gemini TTS 음성 준비 (사전 병렬 완성본이 있으면 0초 즉시 재사용!)
  let showhostResult = null;
  let showhostWarning = '';
  const showhostEnabled = Boolean(options.showhostEnabled);
  if (showhostEnabled) {
    if (prebaked?.showhostResult?.wavPath && fs.existsSync(prebaked.showhostResult.wavPath)) {
      showhostResult = prebaked.showhostResult;
      onProgress(`⚡ 사전 완성된 쇼호스트 음성 즉시 재사용 (${showhostResult.durationSec}초)`, 18);
    } else if (options.narrationWavPath && fs.existsSync(options.narrationWavPath)) {
      const pDur = await probeMedia(options.narrationWavPath).then(p => p.duration || 0).catch(() => 0);
      showhostResult = {
        wavPath: options.narrationWavPath,
        voice: options.showhostVoice || DEFAULT_SHOWHOST_VOICE,
        speed: Number(options.showhostSpeed || DEFAULT_SHOWHOST_SPEED),
        durationSec: Number((pDur || 22).toFixed(2)),
      };
    } else {
      onProgress('여성 쇼호스트(Aoede · 1.12x) 음성 생성 중…', 16);
      try {
        let scriptText = String(options.showhostScript || '').trim();
        if (!scriptText) {
          const hasMannequinPhotos = plan.clips.some(c => c.asset?.kind === 'mannequin');
          const gen = await generateShowhostScriptWithGemini(facts, {
            includeSevenDayShipping,
            hasMannequinPhotos,
            storeName: facts.storeName || '동탄롯데 지오다노',
          });
          scriptText = gen.fullText;
        }
        const narrationOut = path.join(workDir, 'showhost-narration.wav');
        showhostResult = await synthesizeShowhostAudio({
          scriptText,
          voice: options.showhostVoice || DEFAULT_SHOWHOST_VOICE,
          speed: options.showhostSpeed ?? DEFAULT_SHOWHOST_SPEED,
          outWavPath: narrationOut,
          workDir,
        });
      } catch (ttsErr) {
        showhostWarning = String(ttsErr?.message || '쇼호스트 음성 생성 실패');
        onProgress(`쇼호스트 음성 생략(BGM 단독 진행): ${showhostWarning.slice(0, 60)}`, 20);
      }
    }
  }

  // 킬러 장면: 서로 다른 컬러가 2~4개면 최대 4분할 1컷, 5~8개면 4분할 이하 2컷으로 나눠 큼직하게 표시!
  const includeSplitShowcase = options.includeSplitShowcase !== false;
  const splitExtra = Array.isArray(options.splitColorAssets) ? options.splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath)) : [];
  const imageAssetsForSplit = splitExtra.length >= 2
    ? splitExtra
    : assets.filter(a => a && a.enabled !== false && a.mediaType === 'image');
  let splitCacheKey = '';
  if (includeSplitShowcase && imageAssetsForSplit.length >= 2) {
    // 서로 다른 컬러 최대 8장 선별 → 5~8컬러는 2페이지(예: 4+4, 4+3, 3+3, 3+2)로 나눠 작은 화면 가독성 보장!
    const uniqueColorImgs = [];
    const seenCk = new Set();
    for (const a of imageAssetsForSplit) {
      const ck = String(a.colorTag || a.colorName || a.filePath || '').trim().toLowerCase();
      if (!seenCk.has(ck)) {
        seenCk.add(ck);
        uniqueColorImgs.push(a);
      }
      if (uniqueColorImgs.length >= 8) break;
    }
    const pages = uniqueColorImgs.length >= 5
      ? [
        uniqueColorImgs.slice(0, Math.ceil(uniqueColorImgs.length / 2)),
        uniqueColorImgs.slice(Math.ceil(uniqueColorImgs.length / 2)),
      ]
      : [uniqueColorImgs];

    splitCacheKey = createHash('sha1').update(`v6-editorial-grid-max4|${uniqueColorImgs.map(x => x.filePath).join('|')}|${frameLayoutKey}|${garmentCategory}`).digest('hex').slice(0, 16);
    const hasPrebakedSplit = Boolean(
      pages.length === 1
      && prebaked?.splitSegPath && fs.existsSync(prebaked.splitSegPath)
      && prebaked.splitKey === splitCacheKey
      && prebaked.frameLayoutKey === frameLayoutKey
      && prebaked.garmentCategory === garmentCategory
    );
    if (hasPrebakedSplit) {
      plan.clips.push({
        asset: {
          id: 'auto-split-showcase',
          kind: 'split-showcase',
          mediaType: 'image',
          label: `전 컬러 ${Math.min(4, uniqueColorImgs.length)}분할 한눈에 보기`,
          filename: 'split-multicolor.jpg',
          filePath: prebaked.splitSegPath,
          isPrebuiltSegment: true,
        },
        index: plan.clips.length,
        start: 0,
        duration: 2.5,
      });
      plan.totalSec = Number((plan.totalSec + 2.5).toFixed(2));
    } else {
      const pageDur = pages.length >= 2 ? 2.1 : 2.5;
      for (let pi = 0; pi < pages.length; pi++) {
        const pageImgs = pages[pi];
        if (pageImgs.length < 2) continue;
        const splitCanvasPath = path.join(workDir, `canvas-split-multicolor-p${pi + 1}.jpg`);
        const splitRes = await createMultiColorSplitCanvas(pageImgs, splitCanvasPath, frameLayoutKey, garmentCategory).catch(() => null);
        if (splitRes?.path) {
          plan.clips.push({
            asset: {
              id: `auto-split-showcase-${pi + 1}`,
              kind: 'split-showcase',
              mediaType: 'image',
              colorName: `split-page-${pi + 1}`,
              label: pages.length >= 2
                ? `컬러 모아보기 ${pi + 1}/${pages.length} (${splitRes.count}분할)`
                : `전 컬러 ${splitRes.count}분할 한눈에 보기`,
              filename: `split-multicolor-p${pi + 1}.jpg`,
              filePath: splitRes.path,
              isPrebuiltCanvas: true,
            },
            index: plan.clips.length,
            start: 0,
            duration: pageDur,
          });
          plan.totalSec = Number((plan.totalSec + pageDur).toFixed(2));
        }
      }
    }
  }

  const keepOriginalAudio = Boolean(options.keepOriginalAudio);
  const originalVolume = Math.max(0, Math.min(1.5, Number(options.originalVolume ?? 0.85)));

  // 타임라인 길이 정밀 동기화:
  // ① 순수 사진 모드: 쇼호스트 음성 길이에 맞춰 전체 사진 컷 자동 배분
  // ② 초반 8초 Vids + 후반 착장 사진 하이브리드 모드: 영상(8초)은 100% 보존하고, 남은 구간(약 9.5초)을 사진 컷들이 정확히 20초에 맞춰 채움!
  const plannedXfadeTarget = dynamicPhotoCinema ? 0.30 : 0.56;
  if (!hasAnyVideoClip && dynamicPhotoCinema && showhostResult?.durationSec > 3) {
    plan.clips = alignPhotoClipsToNarration(plan.clips, showhostResult.durationSec, plan.endingSec, plannedXfadeTarget);
  } else if (hasVidsOpening) {
    const videoClipsOnly = plan.clips.filter(c => c.asset?.mediaType === 'video');
    const photoClipsOnly = plan.clips.filter(c => c.asset?.mediaType === 'image');
    const videoTotal = videoClipsOnly.reduce((a, c) => a + Number(c.duration || 8), 0);
    // 본편 길이가 반드시 [성우 실제 음성 길이 + 0.55초] 이상 되도록 확보하되,
    // 성우가 간결(17~20초)하면 전체 22~24초 쇼핑 숏폼 골든존으로 타이트하게 유지!
    const targetTotalWithEnd = Math.max(
      21.5,
      showhostResult?.durationSec ? Number((showhostResult.durationSec + plan.endingSec + 0.55).toFixed(2)) : 23.5
    );
    // 후반 정지 사진이 3장 이하이고 컷당 길이가 3.5초 이상 길어지면, 원본 원단·허리 디테일 클로즈업 1컷을 자동 삽입해 리듬감 강화!
    const nonSplitPhotos = photoClipsOnly.filter(c => c.asset?.kind !== 'split-showcase' && !c.asset?.isMacroDetail);
    const estPhotoSpan = targetTotalWithEnd - plan.endingSec - videoTotal;
    if (dynamicPhotoCinema && nonSplitPhotos.length >= 1 && nonSplitPhotos.length <= 3 && (estPhotoSpan / Math.max(1, photoClipsOnly.length)) >= 3.55) {
      const macroSrc = nonSplitPhotos[0]?.asset;
      if (macroSrc?.filePath && fs.existsSync(macroSrc.filePath)) {
        const macroOut = path.join(workDir, `macro-detail-${Date.now()}.jpg`);
        const macroAsset = await createOriginalGarmentMacroCrop(macroSrc, macroOut, garmentCategory).catch(() => null);
        if (macroAsset?.filePath) {
          const splitIdx = plan.clips.findIndex(c => c.asset?.kind === 'split-showcase');
          const insertIdx = splitIdx >= 0 ? splitIdx : plan.clips.length;
          const macroClip = {asset: macroAsset, index: insertIdx, start: 0, duration: 2.4};
          plan.clips.splice(insertIdx, 0, macroClip);
          photoClipsOnly.push(macroClip);
        }
      }
    }
    if (photoClipsOnly.length) {
      const totalOverlaps = plannedXfadeTarget * Math.max(0, plan.clips.length);
      const photoBudget = Math.max(photoClipsOnly.length * 1.45, targetTotalWithEnd - plan.endingSec - videoTotal + totalOverlaps);
      // 사진 컷 수가 많을수록 1.4~2.0초 고속 리듬 템포 유지, 기모/원단 디테일 컷은 콜아웃 가독을 위해 +0.7초 여유 배분
      const detailClips = photoClipsOnly.filter(pc => pc.asset?.kind === 'upload' || /기모|안감|후리스|원단|lining|detail/i.test(`${pc.asset?.label || ''} ${pc.asset?.colorName || ''}`));
      const detailBonus = detailClips.length * 0.75;
      const neededPerPhoto = Math.max(1.35, (photoBudget - detailBonus) / photoClipsOnly.length);
      const maxPerPhoto = showhostResult?.durationSec ? Math.max(2.6, Math.min(8.0, neededPerPhoto + 0.25)) : 2.6;
      const perPhoto = Number(Math.max(1.35, Math.min(maxPerPhoto, neededPerPhoto)).toFixed(2));
      for (const pc of photoClipsOnly) {
        const isDetail = detailClips.includes(pc);
        const splitCap = showhostResult?.durationSec ? Math.max(2.6, Math.min(4.2, perPhoto + 0.6)) : 3.2;
        pc.duration = pc.asset?.kind === 'split-showcase'
          ? Number(Math.max(2.2, Math.min(splitCap, perPhoto + 0.45)).toFixed(2))
          : (isDetail
            ? Number(Math.max(2.3, Math.min(3.4, perPhoto + 0.75)).toFixed(2))
            : (pc.asset?.isMacroDetail ? Number(Math.max(1.8, Math.min(2.4, perPhoto)).toFixed(2)) : perPhoto));
      }
    }
  } else if (dynamicPhotoCinema && !hasAnyVideoClip) {
    // 음성 없이 역동 사진 모드만 쓸 때도 1.8~2.2초 경쾌한 템포 유지
    plan.clips = plan.clips.map((c, idx) => ({
      ...c,
      duration: c.asset?.kind === 'split-showcase' ? 2.1 : (idx === 0 ? 2.15 : 1.85),
    }));
  }

  // 패스트트랙: 세그먼트 길이 예측 타임라인 먼저 산출 → [세그먼트 병렬 인코딩] ∥ [30fps 모션그래픽 자막 생성] 완전 동시 실행!
  const estClipDurations = plan.clips.map(c => Math.max(1.0, Number(c.duration || 2.0)));
  const hasEndingPlanned = Boolean(plan.includeEnding);
  const allEstDurs = hasEndingPlanned ? [...estClipDurations, plan.endingSec] : [...estClipDurations];
  const minEstDur = Math.min(...allEstDurs);
  const estXfadeDur = allEstDurs.length > 1
    ? (dynamicPhotoCinema
      ? Number(Math.max(0.24, Math.min(0.36, minEstDur * 0.20)).toFixed(2))
      : Number(Math.max(0.45, Math.min(0.68, minEstDur * 0.28)).toFixed(2)))
    : 0;
  const estClipWindows = [];
  let estCursor = 0;
  for (let i = 0; i < estClipDurations.length; i++) {
    const dur = estClipDurations[i];
    estClipWindows.push({start: Number(estCursor.toFixed(2)), duration: dur});
    estCursor = estCursor + dur - estXfadeDur;
  }
  const estContentEndSec = Number((estCursor + (hasEndingPlanned ? 0 : estXfadeDur)).toFixed(2));
  const useNarrationSyncCaptions = Boolean(
    showhostResult?.lineTimings?.length && showhostEnabled
  );
  let globalCaptions = useNarrationSyncCaptions
    ? buildNarrationSyncedCaptions({
      lineTimings: showhostResult.lineTimings,
      clips: plan.clips,
      clipGlobalWindows: estClipWindows,
      facts,
      contentEndSec: estContentEndSec,
      audioDelaySec: 0.16,
      includeSevenDayShipping,
    })
    : buildGlobalMergedCaptions(buildCaptionTimelineSpecs(plan.clips, facts), estClipWindows, estContentEndSec);

  // 🎯 faster-whisper 0.01초 단어 단위 강제 정렬: 실제 성우 WAV에 맞춰 각 자막 토막의 시작·끝 시간을 정밀 교정!
  if (useNarrationSyncCaptions && showhostResult?.wavPath && fs.existsSync(showhostResult.wavPath) && globalCaptions.length) {
    onProgress('🎯 Whisper 0.01초 성우 음성-자막 정밀 싱크 정렬 중…', 26);
    const alignedRes = await alignCaptionsWithWhisper({
      wavPath: showhostResult.wavPath,
      cues: globalCaptions,
      workDir,
      audioDelaySec: 0.16,
      maxEndSec: estContentEndSec > 0 ? Number((estContentEndSec - 0.18).toFixed(2)) : 999,
      model: 'small',
    });
    if (alignedRes.aligned && alignedRes.cues?.length) {
      globalCaptions = alignedRes.cues;
    }
  }

  const canReuseEnding = Boolean((prebaked?.endingSig === endingSig || prebaked?.endingSig === effectiveEndingSig) && prebaked?.endingVideoPath && fs.existsSync(prebaked.endingVideoPath));
  const canReuseBrand = Boolean((prebaked?.endingSig === endingSig || prebaked?.endingSig === effectiveEndingSig) && prebaked?.brandOverlayPath && fs.existsSync(prebaked.brandOverlayPath));

  const nextCache = {
    dir: cacheDir || prebaked?.dir || '',
    frameLayoutKey,
    garmentCategory,
    endingSig: effectiveEndingSig,
    motionStyleId: activeMotionStyleId,
    photoSegsByKey: {...(prebaked?.photoSegsByKey || {})},
    videoSegsByKey: {...(prebaked?.videoSegsByKey || {})},
    splitSegPath: prebaked?.splitSegPath || null,
    splitKey: splitCacheKey || prebaked?.splitKey || '',
    brandOverlayPath: canReuseBrand ? prebaked.brandOverlayPath : null,
    endingVideoPath: canReuseEnding ? prebaked.endingVideoPath : null,
    bgmWavPath: prebaked?.bgmWavPath || null,
    builtinBgm: options.builtinBgm ?? prebaked?.builtinBgm ?? 'lounge-pad',
    readyAt: Date.now(),
  };

  let cacheHits = 0;
  onProgress('⚡ 패스트트랙 병렬 합성 시작 (영상 세그먼트 ∥ 30fps 모션그래픽 자막 동시 생성)…', 30);

  const segPromises = plan.clips.map(async (clip, i) => {
    const segOut = path.join(workDir, `seg-${String(i).padStart(2, '0')}.mp4`);

    if (clip.asset.isPrebuiltSegment && clip.asset.filePath && fs.existsSync(clip.asset.filePath)) {
      cacheHits++;
      return clip.asset.filePath;
    }

    if (clip.asset.mediaType === 'video') {
      const clipSpeed = normalizeVideoSpeed(clip.speed ?? options.videoSpeed);
      const vKey = makeSegmentCacheKey(clip.asset, clip.duration, frameLayoutKey, garmentCategory, `vid-nowm4:${clip.start}:${clip.sourceDuration || clip.duration}:${clipSpeed}:${keepOriginalAudio}:${originalVolume}`);
      const cachedVid = prebaked?.videoSegsByKey?.[vKey];
      if (cachedVid && fs.existsSync(cachedVid)) {
        cacheHits++;
        return cachedVid;
      }
      await encodeVideoSegment({
        clip,
        frameLayoutObj,
        frameLayoutKey,
        garmentCategory,
        keepOriginalAudio,
        originalVolume,
        videoSpeed: options.videoSpeed,
        segOut,
      });
      if (cacheDir) {
        const savedPath = path.join(cacheDir, `cache-vid-${vKey}.mp4`);
        await copyFile(segOut, savedPath).then(() => { nextCache.videoSegsByKey[vKey] = savedPath; }).catch(() => {});
      }
      return segOut;
    }

    // 이미지 세그먼트: 사전 제작(prebaked) 캐시 우선 히트! (단독 컬러 배지·무줄무늬 캔버스 v2 캐시 분리)
    const motionIndex = clip.asset.kind === 'split-showcase' ? 5 : i;
    const modeTag = dynamicPhotoCinema ? 'dynorig5' : 'img5';
    const pKey = makeSegmentCacheKey(clip.asset, clip.duration, frameLayoutKey, garmentCategory, `${modeTag}:${motionIndex}`);
    const exactHit = prebaked?.photoSegsByKey?.[pKey];
    if (exactHit && fs.existsSync(exactHit)) {
      cacheHits++;
      return exactHit;
    }
    const fileFallbackKey = `file:${modeTag}:${clip.asset.filePath}|${frameLayoutKey}|${garmentCategory}`;
    const fileFallback = prebaked?.photoSegsByKey?.[fileFallbackKey];
    if (fileFallback?.path && fs.existsSync(fileFallback.path) && Math.abs(Number(fileFallback.duration || 0) - Number(clip.duration || 0)) <= 0.35) {
      cacheHits++;
      return fileFallback.path;
    }

    await encodeImageSegment({
      asset: clip.asset,
      duration: clip.duration,
      motionIndex,
      frameLayoutObj,
      frameLayoutKey,
      garmentCategory,
      studioTone: options.studioTone || '#efeae2',
      workDir,
      segOut,
      dynamicPhotoCinema,
    });
    if (cacheDir && !clip.asset.isMacroDetail) {
      if (clip.asset.kind === 'split-showcase') {
        const savedSplit = path.join(cacheDir, `cache-split-${modeTag}-${splitCacheKey || i}.mp4`);
        await copyFile(segOut, savedSplit).then(() => { nextCache.splitSegPath = savedSplit; }).catch(() => {});
      } else {
        const savedImg = path.join(cacheDir, `cache-${modeTag}-${pKey}.mp4`);
        await copyFile(segOut, savedImg).then(() => {
          nextCache.photoSegsByKey[pKey] = savedImg;
          nextCache.photoSegsByKey[fileFallbackKey] = {path: savedImg, duration: clip.duration};
        }).catch(() => {});
      }
    }
    return segOut;
  });

  // 🎯 실물 디테일(기모 안감·원단·밴딩·소재 클로즈업 등 사계절 전 상품) 30fps 모션그래픽 콜아웃 큐 자동 생성
  const detailCalloutCues = [];
  if (options.detailCalloutEnabled !== false) {
    for (let ci = 0; ci < plan.clips.length; ci++) {
      const clip = plan.clips[ci];
      const a = clip?.asset;
      const isDetailTarget = Boolean(
        a?.mediaType === 'image'
        && (a.kind === 'upload' || /기모|안감|후리스|원단|디테일|소재|밴딩|클로즈업|lining|detail|fabric|close/i.test(`${a.label || ''} ${a.colorName || ''} ${a.originalName || ''}`))
      );
      if (!isDetailTarget || !estClipWindows[ci]) continue;
      const win = estClipWindows[ci];
      const startSec = Number((win.start + 0.08).toFixed(2));
      const endSec = Number(Math.max(startSec + 0.9, win.start + win.duration - 0.10).toFixed(2));
      const customCallouts = Array.isArray(a.detailCallouts) && a.detailCallouts.length
        ? a.detailCallouts
        : buildSmartDetailCallouts(facts, a);
      if (customCallouts.length) {
        detailCalloutCues.push({startSec, endSec, callouts: customCallouts});
      }
    }
  }

  // 세그먼트 병렬 인코딩 + 30fps 모션그래픽 자막 & 화살표 콜아웃 렌더링 동시 실행!
  const [segmentPaths, overlayResult] = await Promise.all([
    Promise.all(segPromises),
    renderOverlaysWithBrowser({
      workDir,
      logoPath,
      facts,
      globalCaptions,
      detailCalloutCues,
      includeEnding: plan.includeEnding,
      endingSec: plan.endingSec,
      captionStyle: options.captionStyle || 'reels-highlight',
      captionPosition: options.captionPosition || 'safe-lower',
      frameLayout: frameLayoutKey,
      motionStyleId: activeMotionStyleId,
      bbcPaletteId: activeBbcPaletteId,
      isLightGarment,
      heroBgDataUrl,
      includeSevenDayShipping,
      prebakedBrandPath: canReuseBrand ? prebaked.brandOverlayPath : null,
      prebakedEndingPath: canReuseEnding ? prebaked.endingVideoPath : null,
    }),
  ]);

  const {brandOverlayPath, globalOverlayCues, endingPath, endingVideoPath, coverTmpPath} = overlayResult;
  if (cacheDir) {
    if (brandOverlayPath && !canReuseBrand && fs.existsSync(brandOverlayPath)) {
      const savedBrand = path.join(cacheDir, `cache-brand-${endingSig}.png`);
      await copyFile(brandOverlayPath, savedBrand).then(() => { nextCache.brandOverlayPath = savedBrand; }).catch(() => {});
    }
    if (endingVideoPath && !canReuseEnding && fs.existsSync(endingVideoPath)) {
      const savedEnd = path.join(cacheDir, `cache-ending-${endingSig}.mp4`);
      await copyFile(endingVideoPath, savedEnd).then(() => { nextCache.endingVideoPath = savedEnd; }).catch(() => {});
    }
  }

  // 실제 세그먼트 길이 측정 (xfade 오프셋 정밀 보정)
  const clipDurations = await Promise.all(
    segmentPaths.map(seg => probeMedia(seg).then(p => Math.max(1.0, p.duration || 2.4)).catch(() => 2.4))
  );
  const allPlannedDurs = hasEndingPlanned ? [...clipDurations, plan.endingSec] : [...clipDurations];
  const minSegDur = Math.min(...allPlannedDurs);
  const xfadeDur = allPlannedDurs.length > 1
    ? (dynamicPhotoCinema
      ? Number(Math.max(0.24, Math.min(0.36, minSegDur * 0.20)).toFixed(2))
      : Number(Math.max(0.45, Math.min(0.68, minSegDur * 0.28)).toFixed(2)))
    : 0;
  let contentEndSec = 0;
  for (let i = 0; i < clipDurations.length; i++) {
    contentEndSec = contentEndSec + clipDurations[i] - xfadeDur;
  }
  contentEndSec = Number((contentEndSec + (hasEndingPlanned ? 0 : xfadeDur)).toFixed(2));

  const segDurations = [...clipDurations];
  if (plan.includeEnding && endingVideoPath) {
    segmentPaths.push(endingVideoPath);
    const ep = await probeMedia(endingVideoPath).catch(() => ({duration: plan.endingSec}));
    segDurations.push(Math.max(1.0, ep.duration || plan.endingSec));
  }

  onProgress(`⚡ 시네마 최종 병합 중${cacheHits > 0 ? ` (패스트트랙 ${cacheHits}컷 즉시 재사용)` : ''}…`, 84);
  const mergedPath = path.join(workDir, 'merged.mp4');
  const totalMergedDur = Number((segDurations.reduce((a, b) => a + b, 0) - xfadeDur * Math.max(0, segDurations.length - 1)).toFixed(2));
  const overlayLoopDur = String(Number((totalMergedDur + 1.5).toFixed(2)));

  const mergeArgs = ['-y'];
  for (const seg of segmentPaths) {
    mergeArgs.push('-i', seg);
  }
  let nextInIdx = segmentPaths.length;
  let brandInIdx = null;
  if (brandOverlayPath) {
    mergeArgs.push('-loop', '1', '-t', overlayLoopDur, '-i', brandOverlayPath);
    brandInIdx = nextInIdx++;
  }
  let progressBarInIdx = null;
  const showProgressBar = options.showProgressBar !== false && contentEndSec >= 3.0;
  if (showProgressBar) {
    mergeArgs.push('-f', 'lavfi', '-t', String(Number((contentEndSec + 0.2).toFixed(2))), '-i', `color=c=0xf5d79e@0.90:s=${WIDTH}x4:r=${FPS}`);
    progressBarInIdx = nextInIdx++;
  }
  const cueOverlayInputs = globalOverlayCues.map(cue => {
    if (cue.isMotionVideo) {
      mergeArgs.push('-itsoffset', String(Number(cue.startSec.toFixed(3))), '-i', cue.path);
    } else if (cue.fastPop) {
      const cueDur = Math.max(0.4, Number((cue.endSec - cue.startSec + 0.12).toFixed(3)));
      mergeArgs.push(
        '-loop', '1',
        '-framerate', String(FPS),
        '-t', String(cueDur),
        '-itsoffset', String(Number(cue.startSec.toFixed(3))),
        '-i', cue.path
      );
    } else {
      mergeArgs.push('-loop', '1', '-t', overlayLoopDur, '-i', cue.path);
    }
    return {...cue, inputIdx: nextInIdx++};
  });

  // 유튜브 쇼츠 썸네일 프레임 확보: 영상 맨 앞 0.10초(3프레임)에 9:16 고클릭 커버 자동 삽입 (음성·자막 싱크 0.00초 유지)
  const embedCoverThumbnail = options.embedCoverThumbnail !== false;
  let coverInIdx = null;
  if (embedCoverThumbnail && coverTmpPath && fs.existsSync(coverTmpPath)) {
    mergeArgs.push('-loop', '1', '-framerate', String(FPS), '-t', '0.20', '-i', coverTmpPath);
    coverInIdx = nextInIdx++;
  }

  const filterLines = [];
  for (let k = 0; k < segmentPaths.length; k++) {
    filterLines.push(`[${k}:v]fps=${FPS},settb=AVTB,format=yuv420p[sv${k}]`);
    filterLines.push(`[${k}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[sa${k}]`);
  }

  let curV = 'sv0';
  let curA = 'sa0';
  if (segmentPaths.length > 1) {
    const transitionStyle = options.transitionStyle || 'fade';
    let accDur = segDurations[0];
    for (let k = 1; k < segmentPaths.length; k++) {
      const offset = Math.max(0.1, Number((accDur - xfadeDur).toFixed(3)));
      const nextV = `xv${k}`;
      const nextA = `xa${k}`;
      const isBeforeEnding = Boolean(plan.includeEnding && endingPath && k === segmentPaths.length - 1);
      const transName = dynamicPhotoCinema
        ? pickDynamicPhotoTransition(plan.clips[k - 1], plan.clips[k], k - 1, isBeforeEnding)
        : pickXfadeTransition(transitionStyle, k - 1, isBeforeEnding);
      filterLines.push(`[${curV}][sv${k}]xfade=transition=${transName}:duration=${xfadeDur}:offset=${offset}[${nextV}]`);
      filterLines.push(`[${curA}][sa${k}]acrossfade=d=${xfadeDur}:c1=tri:c2=tri[${nextA}]`);
      curV = nextV;
      curA = nextA;
      accDur = accDur + segDurations[k] - xfadeDur;
    }
  }

  // 전역 상단 [동탄롯데 지오다노] 워터마크 (엔딩 카드 진입 직전 완전 퇴장해 겹침 방지)
  if (brandInIdx != null) {
    const brandEnd = Math.max(1.0, Number((hasEndingPlanned ? contentEndSec - 0.15 : contentEndSec).toFixed(2)));
    const brandFadeOut = Math.max(0.5, Number((brandEnd - 0.45).toFixed(2)));
    filterLines.push(`[${brandInIdx}:v]format=rgba,fade=t=in:st=0:d=0.4:alpha=1,fade=t=out:st=${brandFadeOut}:d=0.45:alpha=1[brandv]`);
    filterLines.push(`[${curV}][brandv]overlay=x=0:y=0:enable='between(t,0,${brandEnd})':eof_action=pass[ovbrand]`);
    curV = 'ovbrand';
  }

  // 초슬림 4px 시네마 진행바 (화면 최상단 y=8에 배치해 모델 발목·신발·의류를 절대 가리지 않고 완주율 유도)
  if (progressBarInIdx != null) {
    const barEnd = Math.max(1.0, Number((hasEndingPlanned ? contentEndSec - 0.12 : contentEndSec).toFixed(2)));
    const barY = 8;
    filterLines.push(`[${progressBarInIdx}:v]format=rgba[pbarv]`);
    filterLines.push(`[${curV}][pbarv]overlay=x='-W+(W*min(1,t/${barEnd}))':y=${barY}:enable='between(t,0,${barEnd})':eof_action=pass[ovpbar]`);
    curV = 'ovpbar';
  }

  // 전역 30fps 모션그래픽 / 1줄 하이라이트 자막 트랙 합성
  cueOverlayInputs.forEach((cue, k) => {
    const st = cue.startSec;
    const nextV = `gov${k}`;
    if (cue.isMotionVideo) {
      filterLines.push(`[${cue.inputIdx}:v]format=rgba[gcap${k}]`);
      filterLines.push(`[${curV}][gcap${k}]overlay=x=0:y=0:enable='between(t,${st},${cue.endSec})':eof_action=pass[${nextV}]`);
    } else if (cue.fastPop) {
      const fadeIn = 0.08;
      const fadeOut = 0.06;
      const fadeOutSt = Number(Math.max(st + fadeIn, cue.endSec - fadeOut).toFixed(2));
      const yPopExpr = `if(lt(t-${st},0.10),round(8*(1-(t-${st})/0.10)),0)`;
      filterLines.push(
        `[${cue.inputIdx}:v]format=rgba,fade=t=in:st=${st}:d=${fadeIn}:alpha=1,fade=t=out:st=${fadeOutSt}:d=${fadeOut}:alpha=1[gcap${k}]`
      );
      filterLines.push(`[${curV}][gcap${k}]overlay=x=0:y='${yPopExpr}':enable='between(t,${st},${cue.endSec})':eof_action=pass[${nextV}]`);
    } else {
      const span = Math.max(0.6, cue.endSec - cue.startSec);
      const fadeDur = Number(Math.min(0.58, Math.max(0.32, span * 0.25)).toFixed(2));
      const fadeOutSt = Number(Math.max(cue.startSec + fadeDur, cue.endSec - fadeDur).toFixed(2));
      const slideDur = 0.56;
      const ySlideExpr = `if(lt(t-${st},${slideDur}),round(10*pow(1-(t-${st})/${slideDur},3)),0)`;
      filterLines.push(
        `[${cue.inputIdx}:v]format=rgba,fade=t=in:st=${st}:d=${fadeDur}:alpha=1,fade=t=out:st=${fadeOutSt}:d=${fadeDur}:alpha=1[gcap${k}]`
      );
      filterLines.push(`[${curV}][gcap${k}]overlay=x=0:y='${ySlideExpr}':enable='between(t,${st},${cue.endSec})':eof_action=pass[${nextV}]`);
    }
    curV = nextV;
  });

  if (coverInIdx != null) {
    filterLines.push(`[${coverInIdx}:v]scale=${WIDTH}:${HEIGHT},format=yuv420p[coverthumbv]`);
    filterLines.push(`[${curV}][coverthumbv]overlay=x=0:y=0:enable='lt(t,0.10)':eof_action=pass[ovcover]`);
    curV = 'ovcover';
  }

  filterLines.push(`[${curV}]format=yuv420p[vout]`);

  mergeArgs.push(
    '-filter_complex', filterLines.join(';'),
    '-map', '[vout]',
    '-map', `[${curA}]`,
    '-t', String(totalMergedDur),
    ...getFinalVideoCodecArgs(),
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    mergedPath,
  );
  await runFFmpeg(mergeArgs);

  const now = new Date();
  const outputFilename = buildShortsOutputFilename({
    style: facts.style,
    headline: facts.headline,
    name: facts.name,
    date: now,
  });
  const finalOutputPath = path.join(outputsDir, outputFilename);

  // 사용자 직접 업로드 BGM 최우선, 없으면 패스트트랙 사전 합성 BGM 또는 내장 BGM 합성!
  let effectiveBgmPath = (bgmPath && fs.existsSync(bgmPath)) ? bgmPath : null;
  const builtinBgmId = options.builtinBgm ?? 'lounge-pad';
  if (!effectiveBgmPath && builtinBgmId && builtinBgmId !== 'none') {
    if (prebaked?.bgmWavPath && prebaked?.builtinBgm === builtinBgmId && fs.existsSync(prebaked.bgmWavPath)) {
      effectiveBgmPath = prebaked.bgmWavPath;
      nextCache.bgmWavPath = prebaked.bgmWavPath;
    } else {
      const mergedProbeTmp = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
      const synthPath = path.join(workDir, `builtin-bgm-${builtinBgmId}.wav`);
      effectiveBgmPath = await generateBuiltinBgmWav(builtinBgmId, synthPath, Math.ceil((mergedProbeTmp.duration || plan.totalSec) + 2)).catch(() => null);
      if (effectiveBgmPath && cacheDir) {
        const savedBgm = path.join(cacheDir, `cache-bgm-${builtinBgmId}.wav`);
        await copyFile(effectiveBgmPath, savedBgm).then(() => { nextCache.bgmWavPath = savedBgm; }).catch(() => {});
      }
    }
  }

  const hasShowhostAudio = Boolean(showhostResult?.wavPath && fs.existsSync(showhostResult.wavPath));
  const hasBgmAudio = Boolean(effectiveBgmPath && fs.existsSync(effectiveBgmPath));

  // 저작권 0% 9종 효과음(SFX) 랜덤 타임라인 트랙 생성 (기본 ON · 직전 사용 SFX 제외 랜덤)
  const sfxEnabled = options.sfxEnabled !== false;
  let sfxTrackPath = null;
  let usedSfxIds = [];
  if (sfxEnabled) {
    try {
      const mergedProbeForSfx = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
      const totalDurForSfx = Math.max(2, mergedProbeForSfx.duration || plan.totalSec);
      const actualClipWindows = [];
      let curT = 0;
      for (let i = 0; i < clipDurations.length; i++) {
        actualClipWindows.push({start: Number(curT.toFixed(2)), duration: clipDurations[i]});
        curT = curT + clipDurations[i] - xfadeDur;
      }
      const sfxPlan = buildRandomSfxCuePlan({
        clipWindows: actualClipWindows,
        clips: plan.clips,
        contentEndSec,
        includeEnding: Boolean(plan.includeEnding),
        lastUsedSfxIds: options.lastUsedSfxIds || [],
      });
      if (sfxPlan.cues.length) {
        const sfxDir = path.join(workDir, 'sfx');
        await mkdir(sfxDir, {recursive: true});
        const uniqueIds = [...new Set(sfxPlan.cues.map(c => c.sfxId))];
        const sfxFileMap = {};
        await Promise.all(uniqueIds.map(async (id) => {
          const fp = path.join(sfxDir, `${id}.wav`);
          await generateSfxWav(id, fp);
          sfxFileMap[id] = fp;
        }));
        const sfxArgs = ['-y', '-f', 'lavfi', '-t', String(totalDurForSfx), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'];
        const sfxFilters = ['[0:a]aresample=48000,aformat=channel_layouts=stereo[sbase]'];
        const mixLabels = ['[sbase]'];
        sfxPlan.cues.forEach((cue, ci) => {
          const inIdx = ci + 1;
          sfxArgs.push('-i', sfxFileMap[cue.sfxId]);
          const delayMs = Math.max(0, Math.round(cue.timeSec * 1000));
          const gain = Number((cue.gain ?? 0.30).toFixed(2));
          sfxFilters.push(`[${inIdx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gain},adelay=${delayMs}|${delayMs}[sfx${ci}]`);
          mixLabels.push(`[sfx${ci}]`);
        });
        sfxFilters.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.92[sfxout]`);
        const builtSfxPath = path.join(sfxDir, 'sfx-track.wav');
        sfxArgs.push('-filter_complex', sfxFilters.join(';'), '-map', '[sfxout]', '-t', String(totalDurForSfx), '-c:a', 'pcm_s16le', builtSfxPath);
        await runFFmpeg(sfxArgs);
        if (fs.existsSync(builtSfxPath)) {
          sfxTrackPath = builtSfxPath;
          usedSfxIds = sfxPlan.usedSfxIds;
        }
      }
    } catch {
      sfxTrackPath = null;
    }
  }
  const hasSfxTrack = Boolean(sfxTrackPath && fs.existsSync(sfxTrackPath));

  if (hasShowhostAudio && hasBgmAudio) {
    // 쇼호스트 여성 음성 + BGM 자동 덕킹(sidechaincompress) + 9종 랜덤 SFX 마스터링!
    const mergedProbe = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
    const totalDur = Math.max(2, mergedProbe.duration || plan.totalSec);
    const bgmVol = Math.max(0.1, Math.min(1.2, Number(options.bgmVolume ?? 0.55) * 0.72));
    const fadeOutStart = Math.max(0.5, Number((totalDur - 1.2).toFixed(2)));
    const voicePadDur = Number((totalDur + 0.5).toFixed(2));

    const mixInputs = hasSfxTrack
      ? ['[vmain]', '[bgm_duck]', '[sfx_in]']
      : ['[vmain]', '[bgm_duck]'];
    const audioMixParts = [
      `[2:a]adelay=160|160,apad=whole_dur=${voicePadDur},aresample=48000,aformat=channel_layouts=stereo,volume=1.18,asplit=2[vmain][vsc]`,
      `[1:a]volume=${bgmVol.toFixed(3)},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.2,aresample=48000,aformat=channel_layouts=stereo[bgm_base]`,
      `[bgm_base][vsc]sidechaincompress=threshold=0.028:ratio=4.5:attack=35:release=320:makeup=1[bgm_duck]`,
    ];
    if (hasSfxTrack) {
      audioMixParts.push('[3:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.88[sfx_in]');
    }
    audioMixParts.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[aout]`);

    const finalAudioArgs = [
      '-y',
      '-i', mergedPath,
      '-stream_loop', '-1',
      '-i', effectiveBgmPath,
      '-i', showhostResult.wavPath,
    ];
    if (hasSfxTrack) finalAudioArgs.push('-i', sfxTrackPath);
    finalAudioArgs.push(
      '-filter_complex', audioMixParts.join(';'),
      '-map', '0:v',
      '-map', '[aout]',
      '-t', String(totalDur),
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      finalOutputPath,
    );
    await runFFmpeg(finalAudioArgs);
  } else if (hasShowhostAudio) {
    const mergedProbe = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
    const totalDur = Math.max(2, mergedProbe.duration || plan.totalSec);
    const voicePadDur = Number((totalDur + 0.5).toFixed(2));
    const args = ['-y', '-i', mergedPath, '-i', showhostResult.wavPath];
    if (hasSfxTrack) args.push('-i', sfxTrackPath);
    const fc = hasSfxTrack
      ? `[1:a]adelay=160|160,apad=whole_dur=${voicePadDur},aresample=48000,aformat=channel_layouts=stereo,volume=1.15[vmain];[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.85[sfx_in];[vmain][sfx_in]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[aout]`
      : `[1:a]adelay=160|160,apad=whole_dur=${voicePadDur},aresample=48000,aformat=channel_layouts=stereo,volume=1.15,alimiter=limit=0.95[aout]`;
    args.push('-filter_complex', fc, '-map', '0:v', '-map', '[aout]', '-t', String(totalDur), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalOutputPath);
    await runFFmpeg(args);
  } else if (hasBgmAudio) {
    const mergedProbe = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
    const totalDur = Math.max(2, mergedProbe.duration || plan.totalSec);
    const bgmVol = Math.max(0.1, Math.min(1.5, Number(options.bgmVolume ?? 0.65)));
    const fadeOutStart = Math.max(0.5, Number((totalDur - 1.2).toFixed(2)));
    const args = ['-y', '-i', mergedPath, '-stream_loop', '-1', '-i', effectiveBgmPath];
    if (hasSfxTrack) args.push('-i', sfxTrackPath);

    let audioMix;
    if (hasSfxTrack) {
      audioMix = keepOriginalAudio
        ? `[1:a]volume=${bgmVol},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.2,aresample=48000[bgm];[0:a]aresample=48000[orig];[2:a]aresample=48000,volume=0.92[sfx_in];[orig][bgm][sfx_in]amix=inputs=3:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[aout]`
        : `[1:a]volume=${bgmVol},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.2,aresample=48000[bgm];[2:a]aresample=48000,volume=0.95[sfx_in];[bgm][sfx_in]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[aout]`;
    } else {
      audioMix = keepOriginalAudio
        ? `[1:a]volume=${bgmVol},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.2,aresample=48000[bgm];[0:a]aresample=48000[orig];[orig][bgm]amix=inputs=2:duration=first:dropout_transition=2,dynaudnorm[aout]`
        : `[1:a]volume=${bgmVol},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.2,aresample=48000[aout]`;
    }

    args.push('-filter_complex', audioMix, '-map', '0:v', '-map', '[aout]', '-t', String(totalDur), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalOutputPath);
    await runFFmpeg(args);
  } else if (hasSfxTrack) {
    const mergedProbe = await probeMedia(mergedPath).catch(() => ({duration: plan.totalSec}));
    const totalDur = Math.max(2, mergedProbe.duration || plan.totalSec);
    await runFFmpeg([
      '-y', '-i', mergedPath, '-i', sfxTrackPath,
      '-map', '0:v', '-map', '1:a', '-t', String(totalDur),
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalOutputPath,
    ]);
  } else {
    fs.copyFileSync(mergedPath, finalOutputPath);
  }

  const finalProbe = await probeMedia(finalOutputPath).catch(() => ({duration: plan.totalSec, width: WIDTH, height: HEIGHT}));
  const finalSize = fs.statSync(finalOutputPath).size;

  // 9:16 고클릭 커버 썸네일(.jpg)을 완성 영상과 나란히 outputs/에 영구 저장
  let coverFilename = '';
  let coverPath = '';
  if (coverTmpPath && fs.existsSync(coverTmpPath)) {
    coverFilename = outputFilename.replace(/\.mp4$/i, '_커버.jpg');
    coverPath = path.join(outputsDir, coverFilename);
    await copyFile(coverTmpPath, coverPath).catch(() => {
      coverFilename = '';
      coverPath = '';
    });
  }

  // 임시 세그먼트만 정리 (원본·누끼·출력 영상·커버는 유지)
  await rm(workDir, {recursive: true, force: true}).catch(() => {});

  onProgress('스마트스토어 9:16 숏츠 제작이 완료되었습니다!', 100);
  return {
    outputPath: finalOutputPath,
    filename: outputFilename,
    coverPath: coverPath || null,
    coverFilename: coverFilename || null,
    coverUrl: coverFilename ? `/media/outputs/${encodeURIComponent(coverFilename)}?v=${Date.now()}` : null,
    durationSec: finalProbe.duration || plan.totalSec,
    width: finalProbe.width || WIDTH,
    height: finalProbe.height || HEIGHT,
    sizeBytes: finalSize,
    clipCount: plan.clips.length,
    fastTrackCache: nextCache,
    cacheHits,
    dynamicPhotoCinema,
    motionStyleId: activeMotionStyleId,
    motionStyleLabel: motionResolved.preset?.label || activeMotionStyleId,
    bbcPaletteId: activeBbcPaletteId,
    bbcPaletteLabel: bbcPaletteResolved.palette?.label || activeBbcPaletteId,
    isLightGarment,
    usedSfxIds,
    showhostVoice: showhostResult?.voice || null,
    showhostDurationSec: showhostResult?.durationSec || 0,
    showhostWarning: showhostWarning || null,
  };
}
