import fs from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

/**
 * 지오다노 숏츠등록기 v2.0 — 6종 시그니처 30fps 모션그래픽 엔진
 * - 일반 상품 5종 자동 랜덤(직전 스타일 제외) + 행사 상품 '백화점 스페셜 딜' 전용 자동 배정
 * - 화이트/밝은 옷 자동 대비(Adaptive Contrast): 컷별 자막 구역 휘도를 측정해 다크/라이트 폰트 자동 전환
 * - 상단 가로선 없음 · 중앙 의류 영역 100% 보존 · 엔딩 '주 7일 배송 (백화점 정기휴무 제외)' 동시 표기
 */

const MOTION_FPS = 30;
const CAPTION_INTRO_FRAMES = 15; // 0.50초 등장 모션
const ENDING_INTRO_FRAMES = 54;  // 1.80초 살아있는 시네마 엔딩(등장 + 배경 호흡 줌인 + 골드 배지 광택)

export const REGULAR_MOTION_STYLE_IDS = [
  'editorial-mag',
  'luxury-serif',
  'active-pop',
  'minimal-atelier',
  'film-studio',
];

export const DEAL_MOTION_STYLE_ID = 'special-deal';

export const MOTION_STYLE_PRESETS = {
  'auto-random': {
    id: 'auto-random',
    label: '자동 맞춤 (상품 분위기별 자동 선택 · 행사 전용)',
    desc: '상품명·소재·카테고리에 가장 어울리는 모션 스타일을 자동 매칭 (행사가 입력 시 스페셜 딜 전용)',
    isDeal: false,
  },
  'editorial-mag': {
    id: 'editorial-mag',
    label: '1. 에디토리얼 매거진',
    desc: '곡선 화살표 + 샴페인 골드 언더라인 · 코듀로이/패딩/아우터 추천',
    isDeal: false,
  },
  'luxury-serif': {
    id: 'luxury-serif',
    label: '2. 럭셔리 세리프 룩북',
    desc: '직각 헤어라인 지시선 + 명조 화보 타이포 · 코트/니트/슬랙스 추천',
    isDeal: false,
  },
  'active-pop': {
    id: 'active-pop',
    label: '3. 액티브 릴스 팝',
    desc: '탄성 팝업 배지 + 경쾌한 포인트 칩 · 후드/맨투맨/트레이닝 추천',
    isDeal: false,
  },
  'minimal-atelier': {
    id: 'minimal-atelier',
    label: '4. 미니멀 아뜰리에',
    desc: '박스 없는 초슬림 직선 + 01/02 인덱스 · 셔츠/린넨/베이직 추천',
    isDeal: false,
  },
  'film-studio': {
    id: 'film-studio',
    label: '5. 패션 필름 스튜디오',
    desc: '카메라 초점 브래킷([+]) + 스펙 태그 · 데님/카고/실루엣 강조 추천',
    isDeal: false,
  },
  'special-deal': {
    id: 'special-deal',
    label: '6. 백화점 스페셜 딜 (행사 전용)',
    desc: '레드·골드 강조 포인터 + 정가 취소선 스냅 · 행사가 특가 전용',
    isDeal: true,
  },
};

export function isSaleEventProduct(facts = {}) {
  const mode = String(facts?.priceDisplayMode || 'consumer').trim();
  const hasSale = Boolean(String(facts?.salePrice || '').replace(/[^\d]/g, ''));
  return (mode === 'sale' || mode === 'sale-only') && hasSale;
}

/**
 * 상품명·소재·소구점 문맥을 분석해 가장 잘 어울리는 모션그래픽 스타일 풀(1~2순위)을 추천한다.
 * - 키워드가 특정되지 않으면 일반 5종 전체를 반환해 기존 직전 제외 랜덤과 100% 호환한다.
 */
export function recommendMotionStylePool(facts = {}) {
  if (isSaleEventProduct(facts)) {
    return {pool: [DEAL_MOTION_STYLE_ID], reason: '행사가 특가 상품 전용'};
  }
  const text = [
    facts?.headline,
    facts?.rawName,
    facts?.productName,
    facts?.material,
    ...(Array.isArray(facts?.sellingPoints) ? facts.sellingPoints : []),
  ].filter(Boolean).join(' ').toLowerCase();

  if (!text.trim()) {
    return {pool: [...REGULAR_MOTION_STYLE_IDS], reason: '일반 5종 자동 교차'};
  }

  // 1) 포멀·고급 소재/실루엣 -> 럭셔리 세리프 / 미니멀 아뜰리에
  if (/(캐시미어|울\s*\d|메리노|트렌치|코트|블레이저|슬랙스|터틀넥|니트|가디건|스웨터|스커트|원피스|정장|테일러드)/.test(text)) {
    return {pool: ['luxury-serif', 'minimal-atelier'], reason: '포멀·니트·고급 룩북 맞춤'};
  }
  // 2) 액티브·캐주얼·스포티 -> 액티브 릴스 팝 / 패션 필름
  if (/(후드|맨투맨|스웻|트레이닝|조거|레깅스|g-?motion|지모션|운동|스포츠|저지|하프집업|집업|버뮤다|쇼츠|반바지)/.test(text)) {
    return {pool: ['active-pop', 'film-studio'], reason: '액티브·캐주얼 릴스 맞춤'};
  }
  // 3) 질감·겨울 아우터·데님·코듀로이 -> 에디토리얼 매거진 / 패션 필름
  if (/(코듀로이|골덴|데님|청바지|패딩|다운|푸퍼|점퍼|바람막이|아노락|카고|워크|기모|후리스|플리스|본딩|자켓|재킷)/.test(text)) {
    return {pool: ['editorial-mag', 'film-studio'], reason: '질감·아우터 에디토리얼 맞춤'};
  }
  // 4) 베이직·셔츠·린넨·여름 -> 미니멀 아뜰리에 / 에디토리얼 매거진
  if (/(옥스포드|셔츠|린넨|리넨|반팔|티셔츠|카라티|폴로|피케|냉감|베이직|코튼|면\s*100)/.test(text)) {
    return {pool: ['minimal-atelier', 'editorial-mag'], reason: '미니멀·베이직 룩북 맞춤'};
  }

  return {pool: [...REGULAR_MOTION_STYLE_IDS], reason: '일반 5종 자동 교차'};
}

/**
 * 상품 분위기에 맞는 모션그래픽 스타일을 자동 배정(직전 스타일 회피)하고,
 * 수동 지정 시 해당 스타일을 그대로 적용한다.
 */
export function resolveMotionStyle({requestedStyle = 'auto-random', facts = {}, lastRandomStyle = ''} = {}) {
  const req = String(requestedStyle || 'auto-random').trim();
  if (req && req !== 'auto-random' && MOTION_STYLE_PRESETS[req]) {
    return {styleId: req, preset: MOTION_STYLE_PRESETS[req], isAuto: false, matchReason: '수동 지정'};
  }
  if (isSaleEventProduct(facts)) {
    return {
      styleId: DEAL_MOTION_STYLE_ID,
      preset: MOTION_STYLE_PRESETS[DEAL_MOTION_STYLE_ID],
      isAuto: true,
      matchReason: '행사가 특가 상품 전용',
    };
  }
  const {pool, reason} = recommendMotionStylePool(facts);
  const filtered = pool.filter(id => id !== lastRandomStyle);
  const candidates = filtered.length ? filtered : pool;
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  return {styleId: picked, preset: MOTION_STYLE_PRESETS[picked], isAuto: true, matchReason: reason};
}

/**
 * 사진의 자막 배치 영역(하단 안전 존) 실제 평균 밝기를 측정해
 * 화이트/밝은 옷일 때 다크 폰트 테마(isLightGarment=true)로 자동 전환한다.
 */
export async function detectCaptionZoneBrightness(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) return {luma: 110, isLightGarment: false};
  try {
    const {data, info} = await sharp(imagePath)
      .rotate()
      .resize(72, 128, {fit: 'cover'})
      .removeAlpha()
      .raw()
      .toBuffer({resolveWithObject: true});
    const {width: w, height: h, channels: ch} = info;
    let sum = 0;
    let cnt = 0;
    const yStart = Math.floor(h * 0.56);
    const yEnd = Math.floor(h * 0.78);
    const xStart = Math.floor(w * 0.08);
    const xEnd = Math.floor(w * 0.80);
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = (y * w + x) * ch;
        sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        cnt++;
      }
    }
    const luma = cnt ? sum / cnt : 110;
    return {luma: Number(luma.toFixed(1)), isLightGarment: luma >= 158};
  } catch {
    return {luma: 110, isLightGarment: false};
  }
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 인사이드온 42화 방식 1줄 하이라이트 자막 10종 멀티 컬러 팔레트 (한 영상당 3색 문맥 교차).
 * - 일반 상품: 9종(1~9번) 중 직전 편 사용 팔레트 제외 자동 랜덤 선택
 * - 행사 상품(행사가 입력): 10번 'special-deal-red' 전용 자동 배정
 */
export const BBC_COLOR_PALETTES = {
  'amber-sky-red': {
    id: 'amber-sky-red',
    label: '1. 앰버 골드 × 스카이 × 레드',
    primary: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    secondary: {bg: '#38bdf8', color: '#09090b', border: 'none'},
    accent: {bg: '#ef4444', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(18,16,14,0.74)', pillColor: '#fde68a',
  },
  'emerald-gold-coral': {
    id: 'emerald-gold-coral',
    label: '2. 에메랄드 × 골드 × 코랄',
    primary: {bg: '#34d399', color: '#09090b', border: 'none'},
    secondary: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    accent: {bg: '#fb7185', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(10,22,18,0.74)', pillColor: '#a7f3d0',
  },
  'sky-amber-rose': {
    id: 'sky-amber-rose',
    label: '3. 스카이 블루 × 앰버 × 로즈',
    primary: {bg: '#38bdf8', color: '#09090b', border: 'none'},
    secondary: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    accent: {bg: '#f43f5e', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(10,18,28,0.74)', pillColor: '#7dd3fc',
  },
  'violet-mint-gold': {
    id: 'violet-mint-gold',
    label: '4. 바이올렛 × 민트 × 골드',
    primary: {bg: '#a78bfa', color: '#09090b', border: 'none'},
    secondary: {bg: '#34d399', color: '#09090b', border: 'none'},
    accent: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    pillBg: 'rgba(20,14,32,0.76)', pillColor: '#ddd6fe',
  },
  'coral-cyan-amber': {
    id: 'coral-cyan-amber',
    label: '5. 코랄 오렌지 × 시안 × 앰버',
    primary: {bg: '#fb923c', color: '#09090b', border: 'none'},
    secondary: {bg: '#22d3ee', color: '#09090b', border: 'none'},
    accent: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    pillBg: 'rgba(24,14,10,0.74)', pillColor: '#fed7aa',
  },
  'lime-blue-orange': {
    id: 'lime-blue-orange',
    label: '6. 라임 그린 × 코발트 × 오렌지',
    primary: {bg: '#a3e635', color: '#09090b', border: 'none'},
    secondary: {bg: '#60a5fa', color: '#09090b', border: 'none'},
    accent: {bg: '#f97316', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(14,22,10,0.74)', pillColor: '#d9f99d',
  },
  'champagne-charcoal-red': {
    id: 'champagne-charcoal-red',
    label: '7. 샴페인 골드 × 다크 차콜 × 버건디',
    primary: {bg: '#181512', color: '#f3d299', border: '2px solid #f3d299'},
    secondary: {bg: '#f3d299', color: '#161310', border: 'none'},
    accent: {bg: '#dc2626', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(18,16,14,0.78)', pillColor: '#f3d299',
  },
  'rose-teal-gold': {
    id: 'rose-teal-gold',
    label: '8. 로즈 핑크 × 틸 민트 × 골드',
    primary: {bg: '#f472b6', color: '#09090b', border: 'none'},
    secondary: {bg: '#2dd4bf', color: '#09090b', border: 'none'},
    accent: {bg: '#facc15', color: '#09090b', border: 'none'},
    pillBg: 'rgba(28,12,20,0.74)', pillColor: '#fbcfe8',
  },
  'cobalt-yellow-crimson': {
    id: 'cobalt-yellow-crimson',
    label: '9. 로얄 블루 × 레몬 옐로우 × 크림슨',
    primary: {bg: '#3b82f6', color: '#ffffff', border: 'none'},
    secondary: {bg: '#fde047', color: '#09090b', border: 'none'},
    accent: {bg: '#e11d48', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(12,18,34,0.76)', pillColor: '#bfdbfe',
  },
  'special-deal-red': {
    id: 'special-deal-red',
    label: '10. 백화점 스페셜 레드 × 앰버 (행사 전용)',
    primary: {bg: '#ef4444', color: '#ffffff', border: 'none'},
    secondary: {bg: '#fbbf24', color: '#09090b', border: 'none'},
    accent: {bg: '#dc2626', color: '#ffffff', border: 'none'},
    pillBg: 'rgba(185,28,28,0.88)', pillColor: '#ffffff',
  },
};

export const REGULAR_BBC_PALETTE_IDS = [
  'amber-sky-red',
  'emerald-gold-coral',
  'sky-amber-rose',
  'violet-mint-gold',
  'coral-cyan-amber',
  'lime-blue-orange',
  'champagne-charcoal-red',
  'rose-teal-gold',
  'cobalt-yellow-crimson',
];
export const DEAL_BBC_PALETTE_ID = 'special-deal-red';

export const BBC_HIGHLIGHT_PALETTES = {
  'editorial-mag': BBC_COLOR_PALETTES['amber-sky-red'],
  'luxury-serif': BBC_COLOR_PALETTES['champagne-charcoal-red'],
  'active-pop': BBC_COLOR_PALETTES['sky-amber-rose'],
  'minimal-atelier': BBC_COLOR_PALETTES['emerald-gold-coral'],
  'film-studio': BBC_COLOR_PALETTES['coral-cyan-amber'],
  'special-deal': BBC_COLOR_PALETTES['special-deal-red'],
  ...BBC_COLOR_PALETTES,
};

/**
 * 10종 멀티 컬러 팔레트 자동 선택 (행사 상품은 10번 전용, 일반 상품은 9종 중 직전 제외 랜덤).
 */
export function resolveBbcColorPalette({requestedPalette = 'auto-random', facts = {}, lastRandomPalette = ''} = {}) {
  const mode = String(facts.priceDisplayMode || 'consumer').trim();
  const hasSale = (mode === 'sale' || mode === 'sale-only') && Boolean(String(facts.salePrice || '').trim());
  const req = String(requestedPalette || 'auto-random').trim();

  if (req && req !== 'auto-random' && BBC_COLOR_PALETTES[req]) {
    return {paletteId: req, palette: BBC_COLOR_PALETTES[req], isDeal: req === DEAL_BBC_PALETTE_ID, isAuto: false};
  }
  if (hasSale) {
    return {paletteId: DEAL_BBC_PALETTE_ID, palette: BBC_COLOR_PALETTES[DEAL_BBC_PALETTE_ID], isDeal: true, isAuto: true};
  }
  const pool = REGULAR_BBC_PALETTE_IDS.filter(id => id !== lastRandomPalette);
  const candidates = pool.length ? pool : REGULAR_BBC_PALETTE_IDS;
  const pickedId = candidates[Math.floor(Math.random() * candidates.length)];
  return {paletteId: pickedId, palette: BBC_COLOR_PALETTES[pickedId], isDeal: false, isAuto: true};
}

const BBC_KEYWORD_RULES = [
  // accent (가격·할인·주7일 배송·공휴일 출고 → 가장 눈에 띄는 포인트 컬러)
  {re: /\d{1,3}(?:,\d{3})+\s*원/, role: 'accent'},
  {re: /주\s*7일\s*배송/, role: 'accent'},
  {re: /주말·?공휴일|주말에도|공휴일에도/, role: 'accent'},
  {re: /행사가|특가|할인/, role: 'accent'},
  // secondary (컬러 수·매장 실물·동탄롯데 → 두 번째 조화 컬러)
  {re: /(?:(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)|(?:열|스물|서른|마흔|쉰)(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉)?|스무|\d+)\s*가지\s*컬러/, role: 'secondary'},
  {re: /동탄롯데\s*지오다노|동탄롯데|매장\s*실물/, role: 'secondary'},
  {re: /지금\s*확인|바로\s*확인/, role: 'secondary'},
  // primary (소재·핏·실루엣 핵심 소구점 → 메인 컬러)
  {re: /안쪽\s*기모|안감\s*기모|기모\s*안감|기모/, role: 'primary'},
  {re: /슬림한\s*실루엣|슬림\s*실루엣|슬림한\s*핏|일자\s*핏|와이드\s*핏|레귤러\s*핏/, role: 'primary'},
  {re: /부드러운\s*촉감|포근한\s*촉감|보온성|톡톡한\s*두께감|톡톡한/, role: 'primary'},
  {re: /터틀넥|레이어드|허리\s*밴딩|밴딩|스판|골지|캐시미어|덕다운|구스다운/, role: 'primary'},
  {re: /움직이는\s*실루엣|실루엣|착용감|데일리/, role: 'primary'},
  // 오프닝 3초 훅 시선 고정용 의류·시즌 핵심어 폴백 (위 규칙 미매칭 시에도 첫 훅에 시각 포인트 부여)
  {re: /트레이닝\s*팬츠|경량\s*패딩|겨울\s*바지|겨울\s*아우터|추운\s*날씨|슬랙스|트레이닝|팬츠|패딩|니트|맨투맨|후드티|후드|가디건|코트|자켓|티셔츠|셔츠|원피스/, role: 'primary'},
];

/**
 * 인사이드온 42화(BBC 하이라이트) 방식: 8~12자 1줄 자막 안에서 핵심 키워드 최대 1곳만
 * 문맥별 멀티 컬러 하이라이트 박스(<span class="bbc-hl bbc-hl-{role}">)로 감싸 시선을 집중시킨다.
 * - 한 영상 안에서 소재/핏(primary) · 매장/컬러(secondary) · 가격/배송(accent) 3색이 자연스럽게 교차!
 */
export function applyInlineKeywordHighlightHtml(rawText = '', cueIndex = 0) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  for (const rule of BBC_KEYWORD_RULES) {
    const m = text.match(rule.re);
    if (m && m.index != null) {
      const hit = m[0];
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + hit.length);
      // primary 키워드가 연속 나올 때도 짝/홀 리듬으로 primary↔secondary 자연 분산
      const role = (rule.role === 'primary' && cueIndex % 2 === 1) ? 'secondary' : rule.role;
      return `${escapeHtml(before)}<span class="bbc-hl bbc-hl-${role}">${escapeHtml(hit)}</span>${escapeHtml(after)}`;
    }
  }
  return escapeHtml(text);
}

/**
 * 인사이드온 42화(hud-bbcHighlight) 스타일의 초고속 1줄 투명 PNG 자막을 렌더링한다.
 * - 배경 박스 0% · 중앙 1줄 대형 고딕 + 외곽선/그림자 (흰 옷/검은 옷 모두 선명)
 * - 한 영상 내 2~3색 조화 멀티 컬러 하이라이트 (소재·핏 / 매장·컬러 / 가격·배송)
 * - 쇼핑라이브 하단 상품 카드(560px) 위 안전 영역(bottom: 592px) 고정 배치
 */
export async function renderBbcHighlightCaptionPng({
  page,
  workDir,
  index,
  cue,
  cleanColors = [],
  motionStyleId = 'editorial-mag',
  bbcPaletteId = '',
  isShoppingLiveSafe = true,
  priceInfo = null,
}) {
  const palette = (bbcPaletteId && BBC_COLOR_PALETTES[bbcPaletteId])
    || BBC_HIGHLIGHT_PALETTES[motionStyleId]
    || BBC_COLOR_PALETTES['amber-sky-red'];
  const plain = String(cue.mainText || '').trim();
  const len = plain.length;
  const isOpeningHook = index === 0 || (Number(cue.sentenceIndex) === 0 && Number(cue.startSec || 0) < 2.6);
  const baseFontSize = len <= 11 ? 64 : (len <= 16 ? 56 : (len <= 22 ? 50 : 44));
  const fontSize = isOpeningHook ? Math.min(68, baseFontSize + 5) : baseFontSize;
  const bottomPx = isShoppingLiveSafe ? 592 : 460;
  const lineHtml = applyInlineKeywordHighlightHtml(plain, index);

  const showPriceStrike = Boolean(
    priceInfo?.show && priceInfo?.strikeText && cue.subText && cue.subText.includes(priceInfo.highlightText)
  );
  const priceStrikeHtml = showPriceStrike
    ? `<div class="bbc-price-row">${priceInfo.badgeText ? `<span class="bbc-deal-tag">${escapeHtml(priceInfo.badgeText)}</span>` : ''}<span class="bbc-strike">${escapeHtml(priceInfo.strikeText)}</span><span class="bbc-now-price">${escapeHtml(priceInfo.highlightText)}</span></div>`
    : '';
  const colorChipsHtml = cue.renderColorRow && cleanColors.length
    ? `<div class="bbc-color-row">${cleanColors.slice(0, 6).map(col =>
      `<span class="bbc-chip"><span class="bbc-dot" style="background:${escapeHtml(col.hex || '#888')}"></span>${escapeHtml(col.name)}</span>`
    ).join('')}</div>`
    : '';

  const styleClass = `style-${MOTION_STYLE_PRESETS[motionStyleId] ? motionStyleId : 'editorial-mag'}`;
  const isFilmStudio = motionStyleId === 'film-studio';
  const filmCornerHtml = isFilmStudio
    ? `<div class="film-frame" aria-hidden="true">
        <span class="fc tl"></span><span class="fc tr"></span>
        <span class="fc bl"></span><span class="fc br"></span>
      </div>`
    : '';

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 1080px; height: 1920px; background: transparent; overflow: hidden;
      font-family: 'Noto Sans KR', 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .bbc-scrim {
      position: absolute;
      left: 0; right: 0;
      bottom: 0;
      height: 1020px;
      background: linear-gradient(
        0deg,
        rgba(10, 10, 14, 0.28) 0%,
        rgba(10, 10, 14, 0.34) 48%,
        rgba(10, 10, 14, 0.14) 76%,
        rgba(10, 10, 14, 0) 100%
      );
      pointer-events: none;
    }
    .bbc-wrap {
      position: absolute;
      left: 48px; right: 48px;
      bottom: ${bottomPx}px;
      display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
      gap: 12px;
      text-align: center;
    }
    .bbc-pill {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 5px 16px; border-radius: 999px;
      background: rgba(14, 14, 18, 0.64);
      border: 1px solid rgba(245, 218, 165, 0.42);
      color: #f6e2be;
      font-size: 20px; font-weight: 700; letter-spacing: 0.06em;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
    }
    .bbc-line {
      max-width: 920px;
      font-size: ${fontSize}px;
      font-weight: 800;
      line-height: 1.32;
      letter-spacing: -0.025em;
      color: #ffffff;
      word-break: keep-all;
      text-wrap: balance;
      text-shadow: 0 4px 22px rgba(0, 0, 0, 0.85), 0 2px 8px rgba(0, 0, 0, 0.78), 0 0 2px rgba(0, 0, 0, 0.65);
    }
    .bbc-hl {
      display: inline;
      color: #f7d996;
      font-weight: 900;
      padding: 0 2px;
      border-bottom: 3.5px solid rgba(247, 217, 150, 0.82);
      text-shadow: 0 4px 22px rgba(0, 0, 0, 0.90), 0 2px 8px rgba(0, 0, 0, 0.84);
    }
    .bbc-hl-secondary {
      color: #ffe2b8;
      border-bottom-color: rgba(255, 226, 184, 0.72);
    }
    .bbc-hl-accent {
      color: #ffd996;
      border-bottom-color: rgba(255, 217, 150, 0.90);
    }
    .bbc-sub {
      font-size: 24px; font-weight: 600; letter-spacing: -0.015em;
      color: rgba(255, 252, 245, 0.94);
      text-shadow: 0 3px 14px rgba(0, 0, 0, 0.84), 0 1px 4px rgba(0, 0, 0, 0.72);
    }

    /* 2. 럭셔리 세리프 룩북: 명조체 화보 자막 + 골드 세로 포인트 */
    body.style-luxury-serif .bbc-line {
      font-family: 'Noto Serif KR', 'Batang', Georgia, serif;
      font-weight: 700;
      letter-spacing: 0.01em;
      padding: 0 18px;
      border-left: 4px solid rgba(235, 206, 148, 0.9);
      text-align: left;
      max-width: 860px;
    }
    body.style-luxury-serif .bbc-hl {
      color: #f3dfb6;
      border-bottom: none;
      font-weight: 800;
      letter-spacing: 0.02em;
    }
    body.style-luxury-serif .bbc-pill {
      background: rgba(20, 17, 14, 0.56);
      border: 1px solid rgba(235, 206, 148, 0.65);
      border-radius: 4px;
      letter-spacing: 0.16em;
    }

    /* 3. 액티브 릴스 팝: 경쾌한 소프트 필 하이라이트 + 생동감 배지 */
    body.style-active-pop .bbc-line {
      font-weight: 900;
      letter-spacing: -0.03em;
    }
    body.style-active-pop .bbc-hl {
      color: #111315;
      background: linear-gradient(135deg, #d9f99d 0%, #bef264 100%);
      border-bottom: none;
      border-radius: 12px;
      padding: 2px 12px 4px;
      text-shadow: none;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.34);
    }
    body.style-active-pop .bbc-hl-secondary {
      background: linear-gradient(135deg, #bae6fd 0%, #7dd3fc 100%);
      color: #0b1320;
    }
    body.style-active-pop .bbc-hl-accent {
      background: linear-gradient(135deg, #fed7aa 0%, #fdba74 100%);
      color: #1c1008;
    }
    body.style-active-pop .bbc-pill {
      background: rgba(17, 20, 24, 0.78);
      border: 1.5px solid #bef264;
      color: #ecfccb;
    }

    /* 4. 미니멀 아뜰리에: 초슬림 헤어라인 + 옷 노출 최대화 */
    body.style-minimal-atelier .bbc-scrim {
      height: 820px;
      background: linear-gradient(0deg, rgba(10,10,12,0.22) 0%, rgba(10,10,12,0.20) 44%, rgba(10,10,12,0) 100%);
    }
    body.style-minimal-atelier .bbc-line {
      font-weight: 700;
      letter-spacing: 0.015em;
    }
    body.style-minimal-atelier .bbc-hl {
      color: #ffffff;
      font-weight: 800;
      border-bottom: 2px solid rgba(255, 255, 255, 0.88);
      padding-bottom: 2px;
    }
    body.style-minimal-atelier .bbc-pill {
      background: transparent;
      border: none;
      border-bottom: 1.5px solid rgba(255,255,255,0.68);
      border-radius: 0;
      padding: 3px 6px;
      color: #ffffff;
      letter-spacing: 0.18em;
      box-shadow: none;
    }

    /* 5. 패션 필름 스튜디오: 시네마틱 룩북 뷰파인더 코너 브래킷 + 실버·골드 자막 */
    body.style-film-studio .film-frame {
      position: absolute; inset: 40px 36px; pointer-events: none;
    }
    body.style-film-studio .film-frame .fc {
      position: absolute; width: 32px; height: 32px;
      border-color: rgba(255, 255, 255, 0.42); border-style: solid;
    }
    body.style-film-studio .film-frame .tl { top: 0; left: 0; border-width: 2.5px 0 0 2.5px; }
    body.style-film-studio .film-frame .tr { top: 0; right: 0; border-width: 2.5px 2.5px 0 0; }
    body.style-film-studio .film-frame .bl { bottom: 0; left: 0; border-width: 0 0 2.5px 2.5px; }
    body.style-film-studio .film-frame .br { bottom: 0; right: 0; border-width: 0 2.5px 2.5px 0; }
    body.style-film-studio .bbc-line {
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    body.style-film-studio .bbc-hl {
      color: #e2e8f0;
      background: rgba(15, 23, 42, 0.62);
      border-bottom: 2.5px solid #93c5fd;
      padding: 1px 8px 3px;
      border-radius: 6px;
    }
    body.style-film-studio .bbc-pill {
      border-radius: 6px;
      background: rgba(12, 16, 24, 0.72);
      border: 1px solid rgba(147, 197, 253, 0.52);
      color: #dbeafe;
      font-family: 'Consolas', 'Noto Sans KR', monospace;
    }

    /* 6. 백화점 스페셜 딜: 레드·골드 임팩트 강조 */
    body.style-special-deal .bbc-hl {
      color: #fde047;
      border-bottom: 4px solid rgba(248, 113, 113, 0.92);
    }
    body.style-special-deal .bbc-pill {
      background: rgba(153, 27, 27, 0.82);
      border: 1px solid rgba(253, 224, 71, 0.65);
      color: #fef08a;
    }
    .bbc-price-row {
      display: inline-flex; align-items: center; gap: 10px;
      padding: 6px 18px; border-radius: 999px;
      background: rgba(14, 14, 16, 0.72);
      border: 1.5px solid rgba(255, 255, 255, 0.25);
    }
    .bbc-deal-tag {
      background: #ef4444; color: #fff; font-size: 20px; font-weight: 800;
      padding: 3px 11px; border-radius: 999px;
    }
    .bbc-strike {
      color: rgba(255, 255, 255, 0.65); font-size: 24px; font-weight: 600;
      text-decoration: line-through; text-decoration-color: #f87171; text-decoration-thickness: 3px;
    }
    .bbc-now-price {
      color: #fde047; font-size: 28px; font-weight: 900;
    }
    .bbc-color-row {
      display: flex; flex-wrap: wrap; justify-content: center; gap: 8px;
      max-width: 900px; margin-top: 2px;
    }
    .bbc-chip {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 6px 14px; border-radius: 999px;
      background: rgba(14, 14, 16, 0.74);
      border: 1.5px solid rgba(255, 255, 255, 0.28);
      color: #ffffff; font-size: 22px; font-weight: 700;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.34);
    }
    .bbc-dot {
      width: 17px; height: 17px; border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.9);
      flex-shrink: 0;
    }
  </style></head><body class="${styleClass}">
    ${filmCornerHtml}
    <div class="bbc-scrim"></div>
    <div class="bbc-wrap">
      ${cue.badge ? `<div class="bbc-pill">${escapeHtml(cue.badge)}</div>` : ''}
      ${plain ? `<div class="bbc-line">${lineHtml}</div>` : ''}
      ${priceStrikeHtml}
      ${!priceStrikeHtml && cue.subText ? `<div class="bbc-sub">${escapeHtml(cue.subText)}</div>` : ''}
      ${colorChipsHtml}
    </div>
  </body></html>`;

  const outPng = path.join(workDir, `bbc-cap-${String(index).padStart(2, '0')}.png`);
  await page.setContent(html, {waitUntil: 'load'});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.screenshot({path: outPng, omitBackground: true});
  return outPng;
}

function buildStyleOverrideCss(motionStyleId = 'editorial-mag', isLight = false) {
  const darkText = '#161310';
  const darkGold = '#8a5612';
  const lightGlass = 'rgba(255, 255, 255, 0.68)';
  const darkGlass = 'rgba(18, 16, 14, 0.36)';

  const singleBoxBase = `
    .headline span, .subline span {
      display: inline-block !important;
      max-width: 100%;
      box-decoration-break: slice !important;
      -webkit-box-decoration-break: slice !important;
    }
    .headline span {
      padding: 12px 22px !important;
      line-height: 1.36 !important;
    }
    .subline span {
      padding: 8px 18px !important;
      line-height: 1.38 !important;
    }
  `;

  const adaptiveCommon = singleBoxBase + (isLight ? `
    .bottom-grad {
      background: linear-gradient(to top, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.06) 55%, rgba(255,255,255,0) 100%) !important;
    }
    .eyebrow {
      background: ${lightGlass} !important;
      color: ${darkGold} !important;
      border-color: rgba(22, 19, 16, 0.18) !important;
      text-shadow: none !important;
    }
    .headline span {
      background: ${lightGlass} !important;
      color: ${darkText} !important;
      text-shadow: none !important;
      box-shadow: inset 0 0 0 1px rgba(22, 19, 16, 0.14), 0 6px 18px rgba(0, 0, 0, 0.08) !important;
    }
    .subline span {
      background: rgba(255, 255, 255, 0.62) !important;
      color: #2b2520 !important;
      text-shadow: none !important;
    }
    .color-chip {
      background: ${lightGlass} !important;
      color: ${darkText} !important;
      border-color: rgba(22, 19, 16, 0.22) !important;
    }
    .mg-accent-line {
      background: linear-gradient(90deg, ${darkGold} 0%, #c49245 100%) !important;
      box-shadow: none !important;
    }
    .mg-strike-wrap { color: rgba(22, 19, 16, 0.56) !important; }
    .mg-price-badge { background: #1c1815 !important; color: #f6e1ba !important; }
  ` : `
    .bottom-grad {
      background: linear-gradient(to top, rgba(14,12,10,0.26) 0%, rgba(14,12,10,0.06) 55%, rgba(14,12,10,0) 100%) !important;
    }
    .headline span {
      background: ${darkGlass} !important;
      color: #ffffff !important;
      text-shadow: none !important;
    }
    .subline span {
      background: rgba(18, 16, 14, 0.32) !important;
      color: #faf5ec !important;
      text-shadow: none !important;
    }
  `);

  if (motionStyleId === 'luxury-serif') {
    return `${adaptiveCommon}
      .caption-box {
        border-left: 5px solid ${isLight ? darkGold : '#e8cfa3'} !important;
        padding-left: 26px !important;
        background: transparent !important;
        box-shadow: none !important;
      }
      .eyebrow {
        background: transparent !important;
        border: none !important;
        padding: 0 !important;
        letter-spacing: 0.2em !important;
        color: ${isLight ? darkGold : '#f3d299'} !important;
        text-shadow: ${isLight ? '0 2px 10px rgba(255,255,255,0.9)' : '0 2px 10px rgba(0,0,0,0.65)'} !important;
      }
      .headline {
        font-family: 'Noto Serif KR', 'Batang', Georgia, serif !important;
      }
      .headline span {
        background: transparent !important;
        box-shadow: none !important;
        padding: 0 !important;
        color: ${isLight ? darkText : '#ffffff'} !important;
        text-shadow: ${isLight ? '0 2px 14px rgba(255,255,255,0.92)' : '0 3px 16px rgba(0,0,0,0.65)'} !important;
      }
      .subline span {
        background: transparent !important;
        padding: 0 !important;
        color: ${isLight ? '#2a241e' : 'rgba(255,250,242,0.95)'} !important;
        text-shadow: ${isLight ? '0 2px 10px rgba(255,255,255,0.9)' : '0 2px 12px rgba(0,0,0,0.62)'} !important;
      }
      .mg-accent-line { display: none !important; }
    `;
  }

  if (motionStyleId === 'active-pop') {
    return `${adaptiveCommon}
      .eyebrow {
        background: ${isLight ? '#1c1815' : '#f3d299'} !important;
        color: ${isLight ? '#f6e1ba' : '#161310'} !important;
        border: none !important;
        font-weight: 800 !important;
        padding: 8px 22px !important;
      }
      .headline span {
        border-radius: 22px !important;
        padding: 10px 26px !important;
        border: 2px solid ${isLight ? 'rgba(22,19,16,0.22)' : 'rgba(255,255,255,0.34)'} !important;
      }
      .mg-accent-line { display: none !important; }
    `;
  }

  if (motionStyleId === 'minimal-atelier') {
    return `${adaptiveCommon}
      .eyebrow {
        background: transparent !important;
        border: none !important;
        padding: 0 !important;
        letter-spacing: 0.24em !important;
        color: ${isLight ? darkGold : '#f3d299'} !important;
        text-shadow: ${isLight ? '0 2px 10px rgba(255,255,255,0.92)' : '0 2px 10px rgba(0,0,0,0.62)'} !important;
      }
      .headline span {
        background: transparent !important;
        box-shadow: none !important;
        padding: 0 !important;
        color: ${isLight ? darkText : '#ffffff'} !important;
        text-shadow: ${isLight ? '0 2px 14px rgba(255,255,255,0.95)' : '0 3px 16px rgba(0,0,0,0.68)'} !important;
      }
      .subline span {
        background: transparent !important;
        padding: 0 !important;
        color: ${isLight ? '#2a241e' : '#faf4ea'} !important;
        text-shadow: ${isLight ? '0 2px 10px rgba(255,255,255,0.92)' : '0 2px 12px rgba(0,0,0,0.65)'} !important;
      }
      .mg-accent-line {
        width: 110px !important;
        height: 4px !important;
        background: ${isLight ? darkText : '#ffffff'} !important;
      }
    `;
  }

  if (motionStyleId === 'film-studio') {
    return `${adaptiveCommon}
      .vf-frame {
        position: fixed;
        top: 335px; left: 54px; right: 205px; bottom: 860px;
        pointer-events: none;
      }
      .vf-corner {
        position: absolute; width: 38px; height: 38px;
        border-color: ${isLight ? 'rgba(22,19,16,0.45)' : 'rgba(243,210,153,0.72)'};
        border-style: solid;
      }
      .vf-tl { top: 0; left: 0; border-width: 4px 0 0 4px; }
      .vf-tr { top: 0; right: 0; border-width: 4px 4px 0 0; }
      .vf-bl { bottom: 0; left: 0; border-width: 0 0 4px 4px; }
      .vf-br { bottom: 0; right: 0; border-width: 0 4px 4px 0; }
      .eyebrow {
        border-radius: 8px !important;
        letter-spacing: 0.16em !important;
      }
      .headline span {
        border-radius: 12px !important;
        border-left: 6px solid ${isLight ? darkGold : '#f3d299'} !important;
      }
    `;
  }

  if (motionStyleId === 'special-deal') {
    return `${adaptiveCommon}
      .eyebrow {
        background: #d9483b !important;
        color: #ffffff !important;
        border: none !important;
        border-radius: 10px !important;
        font-weight: 800 !important;
        padding: 8px 20px !important;
      }
      .headline span {
        border-radius: 16px !important;
        border: 2px solid ${isLight ? darkGold : 'rgba(243,210,153,0.58)'} !important;
      }
      .mg-price-badge {
        background: #d9483b !important;
        color: #ffffff !important;
      }
    `;
  }

  // 기본: editorial-mag
  return `${adaptiveCommon}
    .headline span {
      border-left: 6px solid ${isLight ? darkGold : '#f3d299'} !important;
      border-radius: 14px !important;
    }
  `;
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
  motionStyleId = 'editorial-mag',
  isLightGarment = false,
  fps = MOTION_FPS,
}) {
  const cueDir = path.join(workDir, `mg-cue-${String(index).padStart(2, '0')}`);
  await mkdir(cueDir, {recursive: true});

  const showPriceStrike = Boolean(priceInfo?.show && priceInfo?.strikeText && cue.subText && cue.subText.includes(priceInfo.highlightText));
  const styleOverrideCss = buildStyleOverrideCss(motionStyleId, isLightGarment);

  const motionCss = `
    .mg-accent-line {
      width: 68px;
      height: 4px;
      border-radius: 999px;
      background: linear-gradient(90deg, #f3d299 0%, #fff4db 65%, rgba(243, 210, 153, 0.25) 100%);
      transform-origin: left center;
      margin-bottom: 2px;
    }
    .mg-price-row {
      display: inline-flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .mg-strike-wrap {
      position: relative;
      display: inline-block;
      color: rgba(255, 248, 238, 0.72);
      font-size: 30px;
      font-weight: 600;
    }
    .mg-strike-line {
      position: absolute;
      left: -4px;
      right: -4px;
      top: 52%;
      height: 3px;
      background: #f87171;
      transform-origin: left center;
      transform: scaleX(0);
    }
    .mg-price-badge {
      display: inline-flex;
      align-items: center;
      padding: 6px 16px;
      border-radius: 999px;
      background: #f3d299;
      color: #161412;
      font-size: 24px;
      font-weight: 800;
      letter-spacing: -0.01em;
    }
    .mg-anim { will-change: transform, opacity; }
    ${styleOverrideCss}
  `;

  const colorChipsHtml = cue.renderColorRow
    ? `<div class="color-row">${cleanColors.map((col, ci) =>
      `<span class="color-chip mg-anim" data-mg="chip" data-ci="${ci}"><span class="swatch" style="background:${escapeHtml(col.hex || '#888')}"></span>${escapeHtml(col.name)}</span>`
    ).join('')}</div>`
    : '';

  const priceExtraHtml = showPriceStrike
    ? `<div class="mg-price-row mg-anim" data-mg="price">${priceInfo.badgeText ? `<span class="mg-price-badge">${escapeHtml(priceInfo.badgeText)}</span>` : ''}<span class="mg-strike-wrap">${escapeHtml(priceInfo.strikeText)}<span class="mg-strike-line" data-mg="strike"></span></span></div>`
    : '';

  const vfHtml = motionStyleId === 'film-studio'
    ? '<div class="vf-frame mg-anim" data-mg="vf"><span class="vf-corner vf-tl"></span><span class="vf-corner vf-tr"></span><span class="vf-corner vf-bl"></span><span class="vf-corner vf-br"></span></div>'
    : '';

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}\n${motionCss}</style></head><body>
    <div class="bottom-grad mg-anim" data-mg="grad"></div>
    ${vfHtml}
    <div class="caption-box">
      ${!isBlackBandMode ? '<div class="mg-accent-line mg-anim" data-mg="line"></div>' : ''}
      ${cue.badge ? `<div class="eyebrow mg-anim" data-mg="badge">${escapeHtml(cue.badge)}</div>` : ''}
      ${cue.mainText ? `<div class="headline mg-anim" data-mg="head" style="font-size:${Math.round(headSize)}px;">${headInner}</div>` : ''}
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

        const vf = document.querySelector('[data-mg="vf"]');
        if (vf) {
          const p = easeOutCubic(sec / 0.28);
          vf.style.opacity = String(p);
          vf.style.transform = 'scale(' + (1.03 - 0.03 * p).toFixed(4) + ')';
        }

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
 * - 옷이 은은하게 비치는 반투명 에디토리얼 카드 + 로고 + 가격 취소선/행사가 + 컬러칩 도미노
 * - '주 7일 배송 (백화점 정기휴무 제외)' 자막 배지 동시 표기 (includeSevenDayShipping 기본 ON)
 */
export async function renderMotionEndingVideo({
  page,
  runFFmpeg,
  workDir,
  videoCodecArgs = null,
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
  heroBgDataUrl = '',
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
  includeSevenDayShipping = true,
  motionStyleId = 'editorial-mag',
  isLightGarment = false,
}) {
  const endDir = path.join(workDir, 'mg-ending-frames');
  await mkdir(endDir, {recursive: true});

  const hasHeroBg = Boolean(heroBgDataUrl);
  const useLightCard = hasHeroBg && isLightGarment;
  const cardBg = hasHeroBg
    ? (useLightCard ? 'rgba(255, 255, 255, 0.80)' : 'rgba(14, 13, 12, 0.56)')
    : 'rgba(18, 16, 14, 0.72)';
  const cardBorder = hasHeroBg
    ? (useLightCard ? '1.5px solid rgba(22, 19, 16, 0.18)' : '1.5px solid rgba(243, 210, 153, 0.34)')
    : '1.5px solid rgba(243, 210, 153, 0.28)';
  const textMain = useLightCard ? '#161310' : '#fffbf4';
  const priceColor = useLightCard ? '#8a5612' : '#f5d79e';
  const nameFont = motionStyleId === 'luxury-serif' ? "'Noto Serif KR', 'Batang', Georgia, serif" : theme.endingNameFont;
  const shortStoreLabel = String(storeName || '동탄롯데 지오다노')
    .replace(/지오다노/g, '')
    .replace(/\s+/g, ' ')
    .trim() || '동탄롯데';

  // 확인된 공식 팩트만으로 엔딩 미니 칩 1줄 구성 (거짓·미확인 정보 0%)
  const nativeCounter = (n) => {
    const k = Math.floor(Number(n));
    if (!Number.isFinite(k) || k <= 0) return '';
    if (k === 20) return '스무';
    const ones = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
    const tens = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔'];
    return k <= 99 ? `${tens[Math.floor(k / 10)]}${ones[k % 10]}` : String(k);
  };
  const endingFactChips = [];
  if (cleanColors.length >= 2) {
    endingFactChips.push(`${nativeCounter(cleanColors.length) || cleanColors.length} 가지 컬러`);
  }
  const matRaw = String(cleanMaterial || '').trim();
  if (matRaw) {
    const mainFiber = matRaw
      .split(/[,/]/)[0]
      .replace(/([가-힣])(\d)/g, '$1 $2')
      .trim()
      .slice(0, 16);
    if (mainFiber) endingFactChips.push(mainFiber);
  }
  endingFactChips.push(`${shortStoreLabel} 정품 출고`);
  const endingFactsHtml = endingFactChips.length
    ? `<div class="ending-fact-row" data-em="facts">${endingFactChips.slice(0, 3).map(t => `<span class="ending-fact-chip">${escapeHtml(t)}</span>`).join('')}</div>`
    : '';

  // 1번 확정: A안 슬림 4줄 + 상·하단 시네마 블랙바 3단 분리형
  // - 상단 블랙바(0~270px): GIORDANO · 동탄롯데 1줄 통합 헤더
  // - 중앙 오픈 윈도우(270~1310px): 옷 배경 100% 노출 + 상품명 & 큰 가격 얇은 반투명 바
  // - 하단 블랙바(1310~1920px): 모바일 UI(하단 560px) 바로 위 안전선에 주 7일 배송 배지 + 작은 각주
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px; height: ${height}px;
      background: #0b0b0d;
      font-family: ${sansFont};
      color: ${textMain};
      position: relative;
      -webkit-font-smoothing: antialiased;
      font-synthesis: none;
      overflow: hidden;
    }
    /* 중앙 오픈 윈도우 (옷 배경이 시원하게 보이는 구간) */
    .cinema-window {
      position: absolute;
      top: 264px; left: 0; right: 0; height: 1046px;
      overflow: hidden;
      background: ${theme.endingBg};
    }
    .hero-bg {
      position: absolute; inset: 0; z-index: 0;
      background: url('${heroBgDataUrl}') center top / cover no-repeat;
      filter: ${useLightCard ? 'brightness(1.01)' : 'brightness(0.88)'};
      transform-origin: center 35%;
      will-change: transform;
    }
    .window-vignette {
      position: absolute; inset: 0; z-index: 1;
      background: linear-gradient(180deg, rgba(11,11,13,0.18) 0%, rgba(11,11,13,0.02) 34%, rgba(11,11,13,0.08) 70%, rgba(11,11,13,0.44) 100%);
    }
    /* 상단 시네마 블랙바: GIORDANO · 동탄롯데 1줄 통합 */
    .cinema-bar-top {
      position: absolute; top: 0; left: 0; right: 0; height: 264px; z-index: 4;
      background: linear-gradient(180deg, #09090b 0%, #0e0e11 100%);
      border-bottom: 1.5px solid rgba(243, 210, 153, 0.30);
      display: flex; align-items: center; justify-content: center;
      padding: 58px 56px 18px 56px;
    }
    .top-brand-row {
      display: inline-flex; align-items: center; justify-content: center; gap: 18px;
    }
    .logo-pill {
      background: rgba(255, 255, 255, 0.96);
      padding: 13px 30px; border-radius: 999px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      display: inline-flex; align-items: center;
    }
    .logo-pill img { height: 24px; display: block; }
    .brand-sep {
      width: 6px; height: 6px; border-radius: 50%;
      background: #f3d299; opacity: 0.85;
    }
    .store-label {
      font-family: ${sansFont};
      font-size: 28px; font-weight: 800; letter-spacing: 0.10em;
      color: #f5e2bf;
    }
    /* 중앙 하단 얇은 반투명 유리 바: 상품명 + 큰 가격 (단 2줄!) */
    .center-info-wrap {
      position: absolute; left: 56px; right: 56px; bottom: 26px; z-index: 3;
      display: flex; justify-content: center;
    }
    .center-glass-bar {
      width: 100%; max-width: 900px;
      background: ${cardBg};
      border: ${cardBorder};
      border-radius: 26px;
      padding: 20px 32px 18px 32px;
      backdrop-filter: blur(12px);
      text-align: center;
      display: flex; flex-direction: column; align-items: center; gap: 10px;
      box-shadow: 0 16px 38px rgba(0, 0, 0, 0.26);
    }
    .name {
      font-family: ${nameFont};
      font-size: ${Math.max(36, Math.min(44, Math.round(endNameSize + 4)))}px;
      font-weight: ${theme.endingNameWeight};
      line-height: 1.24; letter-spacing: -0.02em;
      word-break: keep-all; text-wrap: balance; color: ${textMain};
    }
    .price {
      font-family: ${nameFont};
      font-size: 56px; font-weight: 800; color: ${priceColor}; letter-spacing: 0.01em;
      display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 14px;
      line-height: 1.08;
    }
    .price-strike-wrap {
      position: relative; display: inline-block;
      font-size: 32px; font-weight: 600; color: ${useLightCard ? 'rgba(22,19,16,0.50)' : 'rgba(235, 224, 208, 0.66)'};
    }
    .price-strike-bar {
      position: absolute; left: -4px; right: -4px; top: 52%; height: 3.5px;
      background: #f87171; transform-origin: left center; transform: scaleX(0);
    }
    .price-badge-pill {
      font-family: ${sansFont}; font-size: 24px; font-weight: 800;
      color: ${motionStyleId === 'special-deal' ? '#ffffff' : '#161412'};
      background: ${motionStyleId === 'special-deal' ? '#d9483b' : '#f3d299'};
      padding: 7px 20px; border-radius: 999px;
    }
    .ending-fact-row {
      display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 10px;
      margin-top: 2px;
    }
    .ending-fact-chip {
      font-family: ${sansFont}; font-size: 20px; font-weight: 700; letter-spacing: -0.01em;
      color: ${useLightCard ? '#2e2720' : 'rgba(250, 240, 224, 0.92)'};
      background: ${useLightCard ? 'rgba(22, 19, 16, 0.08)' : 'rgba(255, 255, 255, 0.12)'};
      border: 1px solid ${useLightCard ? 'rgba(22, 19, 16, 0.14)' : 'rgba(243, 210, 153, 0.28)'};
      padding: 5px 15px; border-radius: 999px;
    }
    /* 하단 시네마 블랙바: 최상단 안전선(y=1310~1480px)에 주 7일 배송 배지 + 작은 각주 */
    .cinema-bar-bottom {
      position: absolute; left: 0; right: 0; bottom: 0; height: 610px; z-index: 4;
      background: linear-gradient(180deg, #0e0e11 0%, #09090b 35%, #070709 100%);
      border-top: 1.5px solid rgba(243, 210, 153, 0.30);
      display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
      padding: 36px 56px 0 56px; gap: 14px;
      text-align: center;
    }
    .shipping-pill {
      position: relative; overflow: hidden;
      display: inline-flex; align-items: center; justify-content: center; gap: 10px;
      padding: 15px 38px; border-radius: 999px;
      background: linear-gradient(135deg, #f5d89e 0%, #e4be7b 100%);
      color: #14120f;
      font-family: ${sansFont}; font-size: 27px; font-weight: 900;
      letter-spacing: -0.02em; white-space: nowrap;
      box-shadow: 0 10px 28px rgba(243, 210, 153, 0.22);
    }
    .ship-shimmer {
      position: absolute; top: -20%; bottom: -20%; width: 110px; left: -140px;
      background: linear-gradient(105deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.68) 50%, rgba(255,255,255,0) 100%);
      transform: skewX(-18deg);
      pointer-events: none;
    }
    .shipping-footnote {
      font-family: ${sansFont};
      font-size: 19px; font-weight: 600; letter-spacing: 0.02em;
      color: rgba(235, 226, 212, 0.68);
    }
  </style></head><body>
    <div class="cinema-bar-top">
      <div class="top-brand-row" data-em="brand">
        ${showLogo && logoDataUrl ? `<div class="logo-pill"><img src="${logoDataUrl}" alt="GIORDANO"></div><span class="brand-sep"></span>` : ''}
        <span class="store-label">${escapeHtml(showLogo && logoDataUrl ? shortStoreLabel : (storeName || '동탄롯데 지오다노'))}</span>
      </div>
    </div>
    <div class="cinema-window">
      ${hasHeroBg ? '<div class="hero-bg"></div>' : ''}
      <div class="window-vignette"></div>
      <div class="center-info-wrap">
        <div class="center-glass-bar" data-em="card">
          ${cleanName ? `<div class="name" data-em="name">${escapeHtml(cleanName)}</div>` : ''}
          ${showPrice ? `<div class="price" data-em="price">${priceInfo.badgeText ? `<span class="price-badge-pill">${escapeHtml(priceInfo.badgeText)}</span>` : ''}${priceInfo.strikeText ? `<span class="price-strike-wrap">${escapeHtml(priceInfo.strikeText)}<span class="price-strike-bar" data-em="strike"></span></span>` : ''}<span>${escapeHtml(cleanPrice)}</span></div>` : ''}
          ${endingFactsHtml}
        </div>
      </div>
    </div>
    <div class="cinema-bar-bottom">
      ${includeSevenDayShipping ? `<div class="shipping-pill" data-em="ship">주말·공휴일 출고 · 주 7일 배송<span class="ship-shimmer" data-em="shimmer"></span></div><div class="shipping-footnote" data-em="note">(백화점 정기휴무 제외)</div>` : ''}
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
      function animRise(sel, sec, start, dur, dist, useBack) {
        const el = document.querySelector(sel);
        if (!el) return;
        const p = useBack ? easeOutBack((sec - start) / dur) : easeOutCubic((sec - start) / dur);
        const o = easeOutCubic((sec - start) / (dur * 0.72));
        el.style.opacity = String(o);
        el.style.transform = 'translateY(' + ((1 - p) * dist).toFixed(2) + 'px) scale(' + (useBack ? (0.94 + 0.06 * p) : 1).toFixed(4) + ')';
      }
      window.__setEndProgress = function(sec) {
        const bg = document.querySelector('.hero-bg');
        if (bg) {
          const z = 1.0 + 0.042 * easeOutCubic(sec / 1.80);
          bg.style.transform = 'scale(' + z.toFixed(4) + ')';
        }
        animRise('[data-em="brand"]', sec, 0.00, 0.30, 14, false);
        animRise('[data-em="card"]', sec, 0.14, 0.34, 24, false);
        animRise('[data-em="name"]', sec, 0.20, 0.30, 14, false);
        animRise('[data-em="price"]', sec, 0.30, 0.34, 18, true);
        animRise('[data-em="facts"]', sec, 0.38, 0.30, 12, false);
        const strike = document.querySelector('[data-em="strike"]');
        if (strike) {
          strike.style.transform = 'scaleX(' + easeOutCubic((sec - 0.46) / 0.26).toFixed(4) + ')';
        }
        animRise('[data-em="ship"]', sec, 0.42, 0.32, 18, true);
        const shimmer = document.querySelector('[data-em="shimmer"]');
        if (shimmer) {
          const sp = clamp01((sec - 0.92) / 0.72);
          shimmer.style.left = (-140 + sp * 820).toFixed(1) + 'px';
        }
        animRise('[data-em="note"]', sec, 0.56, 0.28, 10, false);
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

  const encArgs = Array.isArray(videoCodecArgs) && videoCodecArgs.length > 0
    ? videoCodecArgs
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '19'];

  await runFFmpeg([
    '-y',
    '-framerate', String(fps),
    '-i', path.join(endDir, 'e_%03d.jpg'),
    '-f', 'lavfi',
    '-t', String(endingSec),
    '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-vf', `tpad=stop_mode=clone:stop_duration=${padSec},fade=t=out:st=${fadeOutSt}:d=0.45,format=yuv420p`,
    '-t', String(endingSec),
    ...encArgs,
    '-r', String(fps),
    '-c:a', 'aac',
    '-b:a', '192k',
    '-shortest',
    outMp4,
  ]);

  return fs.existsSync(outMp4) ? outMp4 : null;
}

/**
 * 9:16 고클릭 전용 커버 썸네일(.jpg) 1장을 Playwright 1프레임(약 0.35초)으로 자동 생성한다.
 * - 유튜브 쇼츠·인스타 릴스·네이버 클립 피드 정지 커버용 (확인된 공식 팩트 100% 기준)
 */
export async function renderShortsCoverThumbnailJpg({
  page,
  outJpgPath,
  logoDataUrl = '',
  heroBgDataUrl = '',
  showLogo = true,
  storeName = '동탄롯데 지오다노',
  cleanName = '',
  hookLine = '',
  priceInfo = {},
  cleanColors = [],
  includeSevenDayShipping = true,
  motionStyleId = 'editorial-mag',
  width = 1080,
  height = 1920,
}) {
  if (!page || !outJpgPath) return null;
  const sansFont = "'Noto Sans KR', 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
  const shortStore = String(storeName || '동탄롯데 지오다노').replace(/지오다노/g, '').trim() || '동탄롯데';
  const showPrice = Boolean(priceInfo?.show && priceInfo?.displayText);
  const priceText = String(priceInfo?.displayText || '').trim();
  const isDeal = motionStyleId === 'special-deal' || Boolean(priceInfo?.strikeText);
  const rawTitle = String(hookLine || cleanName || '').replace(/\s+/g, ' ').trim().slice(0, 32);
  const subTitle = (hookLine && cleanName && hookLine !== cleanName) ? String(cleanName).slice(0, 28) : '';
  const colorBadge = cleanColors.length >= 2 ? `${cleanColors.length}가지 컬러` : '';

  // 유튜브 쇼츠 3열 그리드(작은 세로 카드)에서도 한눈에 읽히는 2줄 초대형 헤드라인 분할 + 2번째 줄 골드 포인트 강조
  const words = rawTitle.split(/\s+/).filter(Boolean);
  let line1 = rawTitle;
  let line2 = '';
  if (words.length >= 3 && rawTitle.length >= 11) {
    const mid = Math.ceil(words.length / 2);
    line1 = words.slice(0, mid).join(' ');
    line2 = words.slice(mid).join(' ');
  } else if (words.length === 2 && rawTitle.length >= 9) {
    line1 = words[0];
    line2 = words[1];
  }
  const maxLineLen = Math.max(line1.length, line2.length);
  const headFontSize = maxLineLen <= 8 ? 92 : (maxLineLen <= 12 ? 80 : (maxLineLen <= 16 ? 68 : 58));

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px; height: ${height}px;
      background: #141312;
      font-family: ${sansFont};
      position: relative; overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }
    .bg {
      position: absolute; inset: 0;
      background: ${heroBgDataUrl ? `url('${heroBgDataUrl}') center 18% / cover no-repeat` : 'radial-gradient(circle at 50% 35%, #2a2723 0%, #11100f 100%)'};
    }
    .scrim-top {
      position: absolute; top: 0; left: 0; right: 0; height: 340px;
      background: linear-gradient(180deg, rgba(10,10,12,0.56) 0%, rgba(10,10,12,0.16) 60%, rgba(10,10,12,0) 100%);
    }
    .scrim-bottom {
      position: absolute; left: 0; right: 0; bottom: 0; height: 1080px;
      background: linear-gradient(0deg, rgba(8,8,10,0.92) 0%, rgba(8,8,10,0.72) 52%, rgba(8,8,10,0.18) 82%, rgba(8,8,10,0) 100%);
    }
    .top-brand {
      position: absolute; top: 36px; left: 0; right: 0;
      display: flex; align-items: center; justify-content: center; gap: 12px;
    }
    .logo-pill {
      background: rgba(255,255,255,0.96); padding: 8px 22px; border-radius: 999px;
      box-shadow: 0 8px 22px rgba(0,0,0,0.28); display: inline-flex; align-items: center;
    }
    .logo-pill img { height: 18px; display: block; }
    .store-pill {
      padding: 7px 20px; border-radius: 999px;
      background: rgba(16,15,14,0.72); border: 1.5px solid rgba(243,210,153,0.52);
      color: #f6e2be; font-size: 20px; font-weight: 800; letter-spacing: 0.05em;
    }
    .cover-stack {
      position: absolute; left: 52px; right: 52px; bottom: 430px;
      display: flex; flex-direction: column; align-items: center; text-align: center; gap: 20px;
    }
    .hook-headline {
      max-width: 960px;
      font-size: ${headFontSize}px;
      font-weight: 900; line-height: 1.18; letter-spacing: -0.03em;
      color: #ffffff; word-break: keep-all;
      text-shadow: 0 10px 34px rgba(0,0,0,0.92), 0 3px 12px rgba(0,0,0,0.88);
    }
    .hook-line-accent {
      display: block;
      color: ${isDeal ? '#fde047' : '#f7d996'};
      margin-top: 6px;
    }
    .sub-name {
      font-size: 30px; font-weight: 800; color: #fffdf8;
      padding: 10px 28px; border-radius: 999px;
      background: rgba(14,13,12,0.74); border: 1.5px solid rgba(255,255,255,0.28);
      box-shadow: 0 8px 22px rgba(0,0,0,0.38);
    }
    .meta-row {
      display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 14px;
    }
    .price-pill {
      display: inline-flex; align-items: center; gap: 12px;
      padding: 14px 34px; border-radius: 999px;
      background: ${isDeal ? 'linear-gradient(135deg,#ef4444,#b91c1c)' : 'linear-gradient(135deg,#f5d89e,#e4be7b)'};
      color: ${isDeal ? '#ffffff' : '#14120f'};
      font-size: 42px; font-weight: 900; letter-spacing: -0.01em;
      box-shadow: 0 12px 28px rgba(0,0,0,0.45);
    }
    .strike {
      font-size: 26px; font-weight: 600; opacity: 0.78; text-decoration: line-through;
    }
    .tag-pill {
      padding: 11px 24px; border-radius: 999px;
      background: rgba(18,17,15,0.82); border: 1.5px solid rgba(243,210,153,0.52);
      color: #fff8eb; font-size: 24px; font-weight: 800;
    }
  </style></head><body>
    <div class="bg"></div>
    <div class="scrim-top"></div>
    <div class="scrim-bottom"></div>
    <div class="top-brand">
      ${showLogo && logoDataUrl ? `<div class="logo-pill"><img src="${logoDataUrl}" alt="GIORDANO"></div>` : ''}
      <span class="store-pill">${escapeHtml(shortStore)} 공식 매장</span>
    </div>
    <div class="cover-stack">
      ${line1 ? `<div class="hook-headline"><span>${escapeHtml(line1)}</span>${line2 ? `<span class="hook-line-accent">${escapeHtml(line2)}</span>` : ''}</div>` : ''}
      ${subTitle ? `<div class="sub-name">${escapeHtml(subTitle)}</div>` : ''}
      <div class="meta-row">
        ${showPrice ? `<div class="price-pill">${priceInfo.strikeText ? `<span class="strike">${escapeHtml(priceInfo.strikeText)}</span>` : ''}<span>${escapeHtml(priceText)}</span></div>` : ''}
        ${colorBadge ? `<span class="tag-pill">${escapeHtml(colorBadge)}</span>` : ''}
        ${includeSevenDayShipping ? `<span class="tag-pill">주 7일 배송</span>` : ''}
      </div>
    </div>
  </body></html>`;

  await page.setContent(html, {waitUntil: 'load'});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.screenshot({path: outJpgPath, type: 'jpeg', quality: 94});
  return fs.existsSync(outJpgPath) ? outJpgPath : null;
}


/**
 * 30fps 애니메이션 모션그래픽 화살표·펄스 링·콜아웃 라벨 투명 오버레이(.mov, qtrle RGBA)를 생성한다.
 * - 쇼호스트가 기모 안감·원단·디테일을 설명할 때 실물 사진 위 정확한 포인트를 화살표가 그려지며 강조한다.
 */
export async function renderDetailCalloutMotionOverlay({
  page,
  runFFmpeg,
  workDir,
  index = 0,
  durationSec = 2.6,
  callouts = [],
  motionStyleId = 'editorial-mag',
  width = 1080,
  height = 1920,
} = {}) {
  if (!page || typeof runFFmpeg !== 'function' || !workDir || !Array.isArray(callouts) || !callouts.length) return null;

  const styleId = MOTION_STYLE_PRESETS[motionStyleId] ? motionStyleId : 'editorial-mag';
  const fps = 30;
  const animFrames = 36; // 1.2초 동안 스타일별 포인터 + 지시선/화살표 드로잉 + 라벨 모션
  const framesDir = path.join(workDir, `callout-frames-${styleId}-${index}-${Date.now()}`);
  await mkdir(framesDir, {recursive: true});

  const sansFont = "'Noto Sans KR', 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
  const serifFont = "'Noto Serif KR', 'Batang', Georgia, serif";
  const items = callouts.slice(0, 2).map((c, idx) => ({
    idx,
    numLabel: String(idx + 1).padStart(2, '0'),
    targetX: Number(c.targetX ?? (idx === 0 ? 300 : 370)),
    targetY: Number(c.targetY ?? (idx === 0 ? 500 : 940)),
    labelX: Number(c.labelX ?? (idx === 0 ? 530 : 510)),
    labelY: Number(c.labelY ?? (idx === 0 ? 410 : 850)),
    tag: String(c.tag || (idx === 0 ? 'OUTER' : 'LINING')),
    title: String(c.title || ''),
    accent: Boolean(c.accent ?? (idx === 1)),
    delay: idx * 0.24,
  }));

  const paletteByStyle = {
    'editorial-mag': {base: '#ffffff', accent: '#f7d996'},
    'luxury-serif': {base: '#f5efe2', accent: '#e7c98a'},
    'active-pop': {base: '#38bdf8', accent: '#bef264'},
    'minimal-atelier': {base: '#ffffff', accent: '#ffffff'},
    'film-studio': {base: '#cbd5e1', accent: '#93c5fd'},
    'special-deal': {base: '#fde047', accent: '#f87171'},
  };
  const pal = paletteByStyle[styleId] || paletteByStyle['editorial-mag'];

  const svgPaths = items.map(it => {
    const startX = it.labelX + 8;
    const startY = it.labelY + 32;
    const strokeCol = it.accent ? pal.accent : pal.base;

    // 2. 럭셔리 세리프: 직각(엘보) 헤어라인 지시선 + 회전 다이아몬드 타깃
    if (styleId === 'luxury-serif') {
      const elbowX = Math.round(it.targetX + (startX - it.targetX) * 0.36);
      const pathD = `M ${startX} ${startY} L ${elbowX} ${startY} L ${it.targetX + 12} ${it.targetY - 10}`;
      return `
        <g class="co-group" data-idx="${it.idx}">
          <rect class="co-pulse-rect" data-idx="${it.idx}" x="${it.targetX - 13}" y="${it.targetY - 13}" width="26" height="26" fill="none" stroke="${strokeCol}" stroke-width="2.2" transform="rotate(45 ${it.targetX} ${it.targetY})" opacity="0"/>
          <rect class="co-dot-outer" data-idx="${it.idx}" x="${it.targetX - 9}" y="${it.targetY - 9}" width="18" height="18" fill="rgba(18,15,11,0.75)" stroke="${strokeCol}" stroke-width="2.5" transform="rotate(45 ${it.targetX} ${it.targetY})" opacity="0"/>
          <circle class="co-dot-inner" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="3.5" fill="${strokeCol}" opacity="0"/>
          <path class="co-arrow" data-idx="${it.idx}" d="${pathD}" fill="none" stroke="${strokeCol}" stroke-width="2.6" stroke-linecap="square" filter="url(#glow)"/>
        </g>
      `;
    }

    // 4. 미니멀 아뜰리에: 초슬림 직선 + 작은 화이트 도트
    if (styleId === 'minimal-atelier') {
      const pathD = `M ${startX - 4} ${startY + 4} L ${it.targetX + 10} ${it.targetY - 4}`;
      return `
        <g class="co-group" data-idx="${it.idx}">
          <circle class="co-pulse" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="11" fill="none" stroke="#ffffff" stroke-width="2.2" opacity="0"/>
          <circle class="co-dot-outer" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="10" fill="rgba(0,0,0,0.45)" stroke="#ffffff" stroke-width="2.5" opacity="0"/>
          <circle class="co-dot-inner" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="4" fill="#ffffff" opacity="0"/>
          <path class="co-arrow" data-idx="${it.idx}" d="${pathD}" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" filter="url(#glow)"/>
        </g>
      `;
    }

    // 5. 패션 필름 스튜디오: 카메라 초점 브래킷([ + ]) + 직선 스캔 커넥터 (밝은 옷 위에서도 또렷한 이중 대비)
    if (styleId === 'film-studio') {
      const tx = it.targetX;
      const ty = it.targetY;
      const r = 28;
      const arm = 12;
      const elbowX = Math.round(tx + 56);
      const pathD = `M ${startX} ${startY} L ${elbowX} ${startY} L ${tx + r + 4} ${ty}`;
      const bracketPaths = `
        <path d="M ${tx - r} ${ty - r + arm} L ${tx - r} ${ty - r} L ${tx - r + arm} ${ty - r}" fill="none" stroke="${strokeCol}" stroke-width="4"/>
        <path d="M ${tx + r - arm} ${ty - r} L ${tx + r} ${ty - r} L ${tx + r} ${ty - r + arm}" fill="none" stroke="${strokeCol}" stroke-width="4"/>
        <path d="M ${tx - r} ${ty + r - arm} L ${tx - r} ${ty + r} L ${tx - r + arm} ${ty + r}" fill="none" stroke="${strokeCol}" stroke-width="4"/>
        <path d="M ${tx + r - arm} ${ty + r} L ${tx + r} ${ty + r} L ${tx + r} ${ty + r - arm}" fill="none" stroke="${strokeCol}" stroke-width="4"/>
        <line x1="${tx - 9}" y1="${ty}" x2="${tx + 9}" y2="${ty}" stroke="${strokeCol}" stroke-width="3"/>
        <line x1="${tx}" y1="${ty - 9}" x2="${tx}" y2="${ty + 9}" stroke="${strokeCol}" stroke-width="3"/>
      `;
      return `
        <g class="co-group" data-idx="${it.idx}">
          <g class="co-bracket" data-idx="${it.idx}" opacity="0" filter="url(#glow)">
            <rect x="${tx - r - 4}" y="${ty - r - 4}" width="${(r + 4) * 2}" height="${(r + 4) * 2}" rx="6" fill="rgba(10,14,22,0.44)"/>
            ${bracketPaths}
          </g>
          <path class="co-arrow" data-idx="${it.idx}" d="${pathD}" fill="none" stroke="rgba(10,14,22,0.62)" stroke-width="5.5"/>
          <path class="co-arrow" data-idx="${it.idx}" d="${pathD}" fill="none" stroke="${strokeCol}" stroke-width="3" stroke-dasharray="7 5" filter="url(#glow)"/>
        </g>
      `;
    }

    // 1. 에디토리얼 / 3. 액티브 팝 / 6. 스페셜 딜: 곡선 화살표 + 펄스 링 (스타일별 두께·색상·모션 차별화)
    const midX = Math.round((it.targetX + startX) / 2);
    const ctrlY = Math.round((it.targetY + startY) / 2) - (styleId === 'active-pop' ? 54 : 42);
    const endX = it.targetX + 18;
    const endY = it.targetY - 6;
    const angleDeg = Math.round((Math.atan2(endY - ctrlY, endX - midX) * 180) / Math.PI);
    const sw = styleId === 'active-pop' || styleId === 'special-deal' ? 6.2 : 5;
    return `
      <g class="co-group" data-idx="${it.idx}">
        <circle class="co-pulse" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="16" fill="none" stroke="${strokeCol}" stroke-width="4.5" opacity="0"/>
        <circle class="co-dot-outer" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="16" fill="rgba(12,12,16,0.68)" stroke="${strokeCol}" stroke-width="4" opacity="0"/>
        <circle class="co-dot-inner" data-idx="${it.idx}" cx="${it.targetX}" cy="${it.targetY}" r="6.5" fill="${strokeCol}" opacity="0"/>
        <path class="co-arrow" data-idx="${it.idx}" d="M ${startX} ${startY} Q ${midX} ${ctrlY} ${endX} ${endY}" fill="none" stroke="${strokeCol}" stroke-width="${sw}" stroke-linecap="round" filter="url(#glow)"/>
        <polygon class="co-head" data-idx="${it.idx}" points="-4,-11 18,0 -4,11" fill="${strokeCol}" opacity="0"
          transform="translate(${endX}, ${endY}) rotate(${angleDeg})"/>
      </g>
    `;
  }).join('');

  const cardsHtml = items.map(it => {
    const tagPrefix = styleId === 'minimal-atelier'
      ? `${it.numLabel} · `
      : (styleId === 'film-studio' ? `SPEC // ` : (styleId === 'active-pop' ? `✓ ` : ''));
    return `
      <div class="co-card ${it.accent ? 'accent' : ''}" data-idx="${it.idx}" style="left:${it.labelX}px; top:${it.labelY - 22}px;">
        <span class="co-tag">${escapeHtml(tagPrefix + it.tag)}</span>
        <span class="co-title">${escapeHtml(it.title)}</span>
      </div>
    `;
  }).join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px; height: ${height}px;
      background: transparent; overflow: hidden;
      font-family: ${sansFont}; -webkit-font-smoothing: antialiased;
    }
    svg.co-svg { position: absolute; inset: 0; width: ${width}px; height: ${height}px; overflow: visible; }
    .co-card {
      position: absolute;
      display: inline-flex; flex-direction: column; gap: 4px;
      padding: 13px 22px 14px 22px;
      border-radius: 18px;
      background: rgba(14, 14, 18, 0.84);
      border: 1.5px solid rgba(255, 255, 255, 0.42);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.44);
      max-width: 490px;
      opacity: 0;
      transform: translateY(14px) scale(0.92);
    }
    .co-card.accent {
      background: rgba(18, 15, 11, 0.90);
      border: 2px solid rgba(247, 217, 150, 0.94);
      box-shadow: 0 14px 32px rgba(0, 0, 0, 0.54), 0 0 24px rgba(247, 217, 150, 0.28);
    }
    .co-tag {
      font-size: 16px; font-weight: 800; letter-spacing: 0.14em;
      color: rgba(255, 255, 255, 0.76);
    }
    .co-card.accent .co-tag { color: #f7d996; }
    .co-title {
      font-size: 27px; font-weight: 800; letter-spacing: -0.02em;
      color: #ffffff; white-space: nowrap;
    }
    .co-card.accent .co-title { color: #fff6e0; }

    /* 2. 럭셔리 세리프 룩북 */
    body.co-luxury-serif .co-card {
      border-radius: 4px;
      background: rgba(20, 17, 13, 0.84);
      border: 1px solid rgba(231, 201, 138, 0.52);
      border-left: 4px solid #e7c98a;
      padding: 13px 22px;
    }
    body.co-luxury-serif .co-title {
      font-family: ${serifFont};
      font-weight: 700;
      letter-spacing: 0.01em;
      color: #faf3e4;
    }
    body.co-luxury-serif .co-tag {
      color: #e7c98a;
      letter-spacing: 0.20em;
      font-size: 14px;
    }

    /* 3. 액티브 릴스 팝 */
    body.co-active-pop .co-card {
      border-radius: 999px;
      padding: 12px 26px;
      background: rgba(12, 16, 22, 0.90);
      border: 2.5px solid #38bdf8;
      box-shadow: 0 12px 26px rgba(0, 0, 0, 0.48);
    }
    body.co-active-pop .co-card.accent {
      background: #bef264;
      border-color: #14191e;
      box-shadow: 0 12px 26px rgba(0, 0, 0, 0.44);
    }
    body.co-active-pop .co-tag { color: #7dd3fc; font-size: 15px; }
    body.co-active-pop .co-card.accent .co-tag { color: #1f2937; }
    body.co-active-pop .co-card.accent .co-title { color: #0b1014; font-weight: 900; }

    /* 4. 미니멀 아뜰리에 (초슬림 반투명 틴트 + 하단 헤어라인으로 밝은 원단 위 가독성 확보) */
    body.co-minimal-atelier .co-card {
      border-radius: 6px;
      padding: 8px 14px 10px 14px;
      background: rgba(14, 14, 18, 0.50);
      border: none;
      border-bottom: 2.5px solid rgba(255, 255, 255, 0.94);
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.28);
    }
    body.co-minimal-atelier .co-tag {
      color: rgba(255, 255, 255, 0.92);
      letter-spacing: 0.22em;
      font-size: 15px;
      text-shadow: 0 2px 10px rgba(0,0,0,0.85);
    }
    body.co-minimal-atelier .co-title {
      color: #ffffff;
      font-weight: 700;
      text-shadow: 0 3px 16px rgba(0,0,0,0.92), 0 1px 4px rgba(0,0,0,0.85);
    }

    /* 5. 패션 필름 스튜디오 */
    body.co-film-studio .co-card {
      border-radius: 6px;
      background: rgba(10, 14, 22, 0.86);
      border: 1px solid rgba(147, 197, 253, 0.56);
      border-top: 3px solid #93c5fd;
      padding: 11px 20px 13px;
    }
    body.co-film-studio .co-tag {
      font-family: 'Consolas', monospace;
      color: #93c5fd;
      font-size: 15px;
      letter-spacing: 0.12em;
    }
    body.co-film-studio .co-title { color: #f8fafc; font-weight: 700; }

    /* 6. 백화점 스페셜 딜 */
    body.co-special-deal .co-card {
      border-radius: 16px;
      background: rgba(24, 12, 12, 0.90);
      border: 2px solid #fde047;
    }
    body.co-special-deal .co-card.accent {
      background: linear-gradient(135deg, rgba(185, 28, 28, 0.94), rgba(127, 29, 29, 0.94));
      border: 2px solid #fde047;
    }
    body.co-special-deal .co-tag { color: #fde047; }
    body.co-special-deal .co-title { color: #ffffff; }
  </style></head><body class="co-${styleId}">
    <svg class="co-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000000" flood-opacity="0.72"/>
        </filter>
      </defs>
      ${svgPaths}
    </svg>
    ${cardsHtml}
    <script>
      const ITEMS = ${JSON.stringify(items)};
      const STYLE_ID = ${JSON.stringify(styleId)};
      const arrows = Array.from(document.querySelectorAll('.co-arrow'));
      const lengths = arrows.map(el => el.getTotalLength());
      if (STYLE_ID !== 'film-studio') {
        arrows.forEach((el, i) => {
          el.style.strokeDasharray = String(lengths[i]);
          el.style.strokeDashoffset = String(lengths[i]);
        });
      }
      const easeOut = t => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
      const easeBack = t => {
        const x = Math.max(0, Math.min(1, t));
        const c1 = 1.70158; const c3 = c1 + 1;
        return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
      };
      window.__setCalloutT = (tSec) => {
        for (const it of ITEMS) {
          const lt = tSec - it.delay;
          const dotP = easeOut(lt / 0.22);
          const arrowP = easeOut((lt - 0.10) / 0.42);
          const cardP = STYLE_ID === 'active-pop' ? easeBack((lt - 0.22) / 0.36) : easeOut((lt - 0.24) / 0.34);
          const pulsePhase = Math.max(0, lt - 0.12) * 2.2;
          const pulseFrac = pulsePhase % 1;

          const dotO = document.querySelector('.co-dot-outer[data-idx="' + it.idx + '"]');
          const dotI = document.querySelector('.co-dot-inner[data-idx="' + it.idx + '"]');
          const pulse = document.querySelector('.co-pulse[data-idx="' + it.idx + '"]');
          const pulseRect = document.querySelector('.co-pulse-rect[data-idx="' + it.idx + '"]');
          const bracket = document.querySelector('.co-bracket[data-idx="' + it.idx + '"]');
          const arrow = document.querySelector('.co-arrow[data-idx="' + it.idx + '"]');
          const head = document.querySelector('.co-head[data-idx="' + it.idx + '"]');
          const card = document.querySelector('.co-card[data-idx="' + it.idx + '"]');

          if (dotO) dotO.setAttribute('opacity', String(dotP.toFixed(3)));
          if (dotI) dotI.setAttribute('opacity', String(dotP.toFixed(3)));
          if (pulse) {
            pulse.setAttribute('r', String((14 + pulseFrac * 36).toFixed(1)));
            pulse.setAttribute('opacity', String((lt > 0.12 ? (1 - pulseFrac) * 0.88 : 0).toFixed(3)));
          }
          if (pulseRect) {
            const sc = (1 + pulseFrac * 1.15).toFixed(3);
            pulseRect.setAttribute('opacity', String((lt > 0.12 ? (1 - pulseFrac) * 0.8 : 0).toFixed(3)));
            pulseRect.setAttribute('transform', 'translate(' + it.targetX + ' ' + it.targetY + ') scale(' + sc + ') rotate(45) translate(' + (-it.targetX) + ' ' + (-it.targetY) + ')');
          }
          if (bracket) {
            const bScale = (1.35 - 0.35 * dotP).toFixed(3);
            bracket.setAttribute('opacity', String(dotP.toFixed(3)));
            bracket.setAttribute('transform', 'translate(' + it.targetX + ' ' + it.targetY + ') scale(' + bScale + ') translate(' + (-it.targetX) + ' ' + (-it.targetY) + ')');
          }
          const itemArrows = document.querySelectorAll('.co-arrow[data-idx="' + it.idx + '"]');
          itemArrows.forEach((arrow, aIdx) => {
            if (STYLE_ID === 'film-studio') {
              arrow.setAttribute('opacity', String(arrowP.toFixed(3)));
            } else {
              const len = lengths[it.idx] || 200;
              arrow.style.strokeDashoffset = String((len * (1 - arrowP)).toFixed(1));
            }
          });
          if (head) head.setAttribute('opacity', String(arrowP > 0.72 ? ((arrowP - 0.72) / 0.28).toFixed(3) : '0'));
          if (card) {
            const op = Math.max(0, Math.min(1, cardP));
            card.style.opacity = String(op.toFixed(3));
            card.style.transform = 'translateY(' + ((1 - cardP) * 14).toFixed(1) + 'px) scale(' + (0.90 + cardP * 0.10).toFixed(3) + ')';
          }
        }
      };
    </script>
  </body></html>`;

  await page.setContent(html, {waitUntil: 'load'});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});

  for (let f = 0; f < animFrames; f++) {
    const tSec = f / fps;
    await page.evaluate((t) => window.__setCalloutT(t), tSec);
    const framePath = path.join(framesDir, `f-${String(f).padStart(3, '0')}.png`);
    await page.screenshot({path: framePath, omitBackground: true});
  }

  const outMov = path.join(workDir, `callout-motion-${styleId}-${index}.mov`);
  const holdSec = Math.max(0.3, Number((durationSec - animFrames / fps).toFixed(2)));
  await runFFmpeg([
    '-y', '-loglevel', 'error',
    '-framerate', String(fps),
    '-i', path.join(framesDir, 'f-%03d.png'),
    '-vf', `tpad=stop_mode=clone:stop_duration=${holdSec},format=rgba`,
    '-t', String(Number(durationSec.toFixed(2))),
    '-c:v', 'qtrle',
    '-pix_fmt', 'argb',
    outMov,
  ]);

  return fs.existsSync(outMov) ? outMov : null;
}
