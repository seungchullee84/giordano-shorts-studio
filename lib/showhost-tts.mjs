import fs from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {findFFmpegTools} from './runtime.mjs';
import {classifyGarmentCategory} from './flow-engine.mjs';

const execFileAsync = promisify(execFile);
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io/v1';
const DEFAULT_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const DEFAULT_ELEVENLABS_MODEL = 'eleven_v4_turbo';
const DEFAULT_SCRIPT_MODEL = 'gemini-3.5-flash-lite';
const TTS_SETTINGS_PATH = path.join(DATA_DIR, 'tts-settings.json');

export const DEFAULT_SHOWHOST_VOICE = 'AnnaKim';
export const DEFAULT_SHOWHOST_SPEED = 1.12;
export const SEVEN_DAY_SHIPPING_CTA = '주말에도 공휴일에도 출고되는 주 7일 배송, 동탄롯데 지오다노에서 지금 확인해 보세요!';
export const SEVEN_DAY_SHIPPING_BADGE = '주말·공휴일 출고 · 주 7일 배송 (백화점 정기휴무 제외)';

export const SHOWHOST_VOICES = [
  {
    id: 'AnnaKim',
    provider: 'elevenlabs',
    elevenVoiceId: 'uyVNoMrnUku1dZyVEXwD',
    elevenModel: DEFAULT_ELEVENLABS_MODEL,
    elevenSettings: {
      stability: 0.32,
      similarity_boost: 0.80,
      nativeSpeedMax: 1.16,
      snappyAtempo: 1.06,
      tightPauseThresholdDb: -34,
      tightPauseDetectSec: 0.18,
      tightPauseSec: 0.11,
      brightEqGain: 2.8,
      highShelfGain: 1.8,
    },
    name: '안나 김 (Anna Kim · Eleven v4 Turbo)',
    badge: '기본 추천',
    desc: '서울 억양 · 늘어짐 없이 밝고 경쾌한 백화점 숏츠 여성 톤',
    style: '',
  },
  {
    id: 'Sora',
    provider: 'elevenlabs',
    elevenVoiceId: '5noSSKG5KQwana5XWuBY',
    elevenModel: DEFAULT_ELEVENLABS_MODEL,
    elevenSettings: {
      stability: 0.38,
      similarity_boost: 0.78,
      speedMultiplier: 1.0,
      tightPauseSec: 0.15,
      brightEqGain: 2.2,
      highShelfGain: 1.0,
    },
    name: '소라 (Sora · Eleven v4 Turbo)',
    badge: '쇼핑 숏츠',
    desc: '부드럽고 친근한 쇼핑 숏츠 전용 여성 톤',
    style: '',
  },
  {
    id: 'Aoede',
    provider: 'gemini',
    name: '아오이데 (Aoede · Gemini)',
    badge: 'Gemini 기본',
    desc: '세련된 백화점 룩북 · 매거진 에디터 여성 톤',
    style:
      'Speak as a stylish, refined Korean female fashion editor and department-store stylist in her late 20s introducing a Giordano lookbook Short. Crystal-clear modern Seoul Korean articulation, crisp consonant pronunciation and clean sentence endings, never slurring or swallowing final syllables. Keep natural short breaths between sentences. Read ONLY the Korean script naturally:',
  },
  {
    id: 'Kore',
    provider: 'gemini',
    name: '코레 (Kore · Gemini)',
    badge: '프리미엄',
    desc: '또렷하고 단정한 신뢰감 여성 쇼호스트 톤',
    style:
      'Speak as a clear, poised, trustworthy Korean female luxury department-store showhost in her early 30s. Crisp articulation, firm confident tone, clean broadcasting rhythm ideal for coats, outerwear, and basics. Natural Seoul Korean intonation, never stiff. Read ONLY the Korean script naturally:',
  },
  {
    id: 'Zephyr',
    provider: 'gemini',
    name: '제피르 (Zephyr · Gemini)',
    badge: '활기찬 톤',
    desc: '시원하고 텐션 있는 쇼핑 숏폼 여성 톤',
    style:
      'Speak as an energetic, bright, engaging Korean female shopping Shorts creator and live-commerce host. Crisp lively rhythm, upbeat hook energy that stops viewers scrolling in the first 3 seconds, friendly and articulate without shouting. Natural Seoul Korean. Read ONLY the Korean script naturally:',
  },
  {
    id: 'Leda',
    provider: 'gemini',
    name: '레다 (Leda · Gemini)',
    badge: '산뜻한 톤',
    desc: '산뜻하고 발랄한 20대 릴스 크리에이터 여성 톤',
    style:
      'Speak as a bright, youthful, charming Korean female fashion Reels creator in her mid 20s recommending a favorite daily outfit to followers. Light cheerful energy, natural conversational Seoul Korean rhythm, crisp ending. Read ONLY the Korean script naturally:',
  },
  {
    id: 'Despina',
    provider: 'gemini',
    name: '데스피나 (Despina · Gemini)',
    badge: '포근한 톤',
    desc: '부드럽고 포근한 친근 추천 여성 톤',
    style:
      'Speak as a warm, smooth, approachable Korean female fashion stylist gently recommending comfortable daily wear to a close friend. Soft pleasant vocal tone, natural Seoul Korean intonation, steady crisp pace with warm smile in the voice. Read ONLY the Korean script naturally:',
  },
];

export function getShowhostVoiceSpec(voiceId = DEFAULT_SHOWHOST_VOICE) {
  const key = String(voiceId || DEFAULT_SHOWHOST_VOICE).trim();
  return SHOWHOST_VOICES.find(v => v.id.toLowerCase() === key.toLowerCase()) || SHOWHOST_VOICES[0];
}

export function normalizeShowhostSpeed(raw = DEFAULT_SHOWHOST_SPEED) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SHOWHOST_SPEED;
  return Number(Math.max(0.95, Math.min(1.30, n)).toFixed(2));
}

function getApiSettingsCandidates() {
  return [
    {file: TTS_SETTINGS_PATH, source: 'local'},
    {file: path.resolve(DATA_DIR, '..', '..', 'shorts-studio', 'data', 'settings.json'), source: 'shorts-studio'},
    {
      file: path.join(process.env.USERPROFILE || '', '.gemini', 'antigravity', 'scratch', 'shorts-studio', 'data', 'settings.json'),
      source: 'shorts-studio-home',
    },
    {
      file: path.join(process.env.USERPROFILE || '', 'OneDrive', 'Desktop', 'ON_Studio_다른PC_설치용', 'data', 'settings.json'),
      source: 'on-studio-desktop',
    },
  ];
}

/**
 * ElevenLabs API 키를 안전하게 읽기 전용으로 탐색한다.
 * 우선순위: 1) 환경변수 ELEVENLABS_API_KEY -> 2) 로컬 data/tts-settings.json -> 3) 형제 설정(읽기 전용)
 * (키는 절대 반환 JSON/로그/GitHub에 노출하지 않는다.)
 */
export function resolveElevenLabsApiKey() {
  if (process.env.ELEVENLABS_API_KEY && String(process.env.ELEVENLABS_API_KEY).trim()) {
    return {apiKey: String(process.env.ELEVENLABS_API_KEY).trim(), source: 'env'};
  }
  for (const c of getApiSettingsCandidates()) {
    try {
      if (!c.file || !fs.existsSync(c.file)) continue;
      const parsed = JSON.parse(fs.readFileSync(c.file, 'utf8'));
      const key = String(parsed?.elevenlabsApiKey || parsed?.elevenLabsApiKey || '').trim();
      if (key) return {apiKey: key, source: c.source};
    } catch {
      // 다음 후보 계속 탐색
    }
  }
  return {apiKey: '', source: 'none'};
}

/**
 * Gemini API 키를 안전하게 읽기 전용으로 탐색한다.
 * 우선순위: 1) 환경변수 GEMINI_API_KEY -> 2) 로컬 data/tts-settings.json -> 3) 형제 프로젝트 shorts-studio/data/settings.json
 * (키는 절대 반환 JSON/로그/GitHub에 노출하지 않는다.)
 */
export function resolveGeminiApiKey() {
  if (process.env.GEMINI_API_KEY && String(process.env.GEMINI_API_KEY).trim()) {
    return {apiKey: String(process.env.GEMINI_API_KEY).trim(), source: 'env'};
  }
  for (const c of getApiSettingsCandidates()) {
    try {
      if (!c.file || !fs.existsSync(c.file)) continue;
      const parsed = JSON.parse(fs.readFileSync(c.file, 'utf8'));
      const key = String(parsed?.geminiApiKey || parsed?.apiKey || '').trim();
      if (key) return {apiKey: key, source: c.source};
    } catch {
      // 다음 후보 계속 탐색
    }
  }
  return {apiKey: '', source: 'none'};
}

export function getShowhostTtsStatus() {
  const el = resolveElevenLabsApiKey();
  const gem = resolveGeminiApiKey();
  return {
    available: Boolean(el.apiKey || gem.apiKey),
    elevenlabsAvailable: Boolean(el.apiKey),
    geminiAvailable: Boolean(gem.apiKey),
    source: el.apiKey ? `elevenlabs:${el.source}` : gem.source,
    defaultVoice: DEFAULT_SHOWHOST_VOICE,
    defaultSpeed: DEFAULT_SHOWHOST_SPEED,
    voices: SHOWHOST_VOICES.map(({id, provider, name, badge, desc}) => ({id, provider, name, badge, desc})),
  };
}

function cleanProductNameForSpeech(raw = '') {
  return String(raw || '')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\b\d{6,8}\b/g, ' ')
    .replace(/변우석|문가영/g, ' ')
    .replace(/[\/|_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatPriceForKoreanSpeech(raw = '') {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  const n = Number(digits);
  if (!Number.isFinite(n) || n <= 0) return '';
  const man = Math.floor(n / 10000);
  const rest = n % 10000;
  const cheon = Math.floor(rest / 1000);
  const baek = Math.floor((rest % 1000) / 100);
  const parts = [];
  if (man > 0) parts.push(man === 1 ? '만' : `${man}만`);
  if (cheon > 0) parts.push(cheon === 1 ? '천' : `${cheon}천`);
  if (baek > 0) parts.push(baek === 1 ? '백' : `${baek}백`);
  if (parts.length === 0) return `${n.toLocaleString('ko-KR')}원`;
  return `${parts.join(' ')}원`;
}

/**
 * 1~99 정수를 자연스러운 한국어 고유어 수관형사로 변환한다.
 * 예: 1→한, 2→두, 3→세, 4→네, ..., 10→열, 11→열한, 12→열두, 20→스무, 21→스물한, 30→서른
 */
export function toKoreanNativeCounter(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n > 99) return String(n);
  const ones = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
  const tens = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔'];
  if (n === 20) return '스무';
  const t = Math.floor(n / 10);
  const o = n % 10;
  return `${tens[t]}${ones[o]}`;
}

/**
 * '1가지', '2가지', '11가지', '12가지', '20가지' 같은 아라비아 숫자 + '가지' 표현을
 * '한 가지', '두 가지', '열한 가지', '열두 가지', '스무 가지'로 전 구간 자동 변환한다.
 */
export function replaceKoreanCounterUnits(text = '') {
  return String(text || '')
    .replace(/(?<![0-9,])([1-9]\d?)\s*가지/g, (_, num) => {
      const w = toKoreanNativeCounter(num);
      return w ? `${w} 가지` : `${num}가지`;
    })
    // 이미 '열한가지', '두가지'처럼 붙여 쓴 고유어 수관형사도 띄어쓰기 통일 (자막 가독성 + 발음 안정)
    .replace(/(?<![가-힣])(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열한|열두|열세|열네|열다섯|열여섯|열일곱|열여덟|열아홉|열|스무|스물한|스물두|스물세|스물네|스물다섯|서른)가지/g, '$1 가지');
}

function koreanColorCountPhrase(count) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 2) return '';
  const w = toKoreanNativeCounter(n);
  return w ? `${w} 가지 컬러` : `${n}가지 컬러`;
}

/**
 * 귀에 걸리는 전문 외래어만 직관적인 한국어 생활어로 순화한다.
 * - 터틀넥, 밴딩, 스판, 실루엣, 레이어드, 핏, 데일리, 와이드, 슬림, 컬러 등
 *   한국 패션 일상어는 그대로 유지한다.
 */
export function purifyShoppingTerms(text = '') {
  return String(text || '')
    .replace(/브러[시쉬]드/g, '안쪽 기모')
    .replace(/스트레이트\s*핏/g, '일자 핏')
    .replace(/스트레이트/g, '일자')
    .replace(/소프트한\s*텍스처와/g, '부드러운 촉감과')
    .replace(/소프트한\s*텍스처가/g, '부드러운 촉감이')
    .replace(/소프트한\s*텍스처를/g, '부드러운 촉감을')
    .replace(/소프트한\s*텍스처는/g, '부드러운 촉감은')
    .replace(/소프트한\s*텍스처로/g, '부드러운 촉감으로')
    .replace(/소프트한\s*텍스처/g, '부드러운 촉감')
    .replace(/소프트한/g, '부드러운')
    .replace(/텍스처와/g, '촉감과')
    .replace(/텍스처가/g, '촉감이')
    .replace(/텍스처를/g, '촉감을')
    .replace(/텍스처는/g, '촉감은')
    .replace(/텍스처로/g, '촉감으로')
    .replace(/텍스처/g, '촉감')
    .replace(/드레이프와/g, '떨어지는 라인과')
    .replace(/드레이프가/g, '떨어지는 라인이')
    .replace(/드레이프를/g, '떨어지는 라인을')
    .replace(/드레이프는/g, '떨어지는 라인은')
    .replace(/드레이프로/g, '떨어지는 라인으로')
    .replace(/드레이프/g, '떨어지는 라인')
    .replace(/허리\s*스트링\s*디테일/g, '허리 끈 조절')
    .replace(/허리\s*스트링/g, '허리 끈')
    .replace(/스트링\s*디테일/g, '허리 끈 조절')
    .replace(/스트링/g, '허리 끈')
    .replace(/([가-힣]{2,})\s+\1/g, '$1')
    .replace(/(?<![가-힣])립\s*원단/g, '골지 원단')
    .replace(/(?<![가-힣])립\s*터틀넥/g, '골지 터틀넥')
    .replace(/(?<![가-힣])립\s*니트/g, '골지 니트')
    .replace(/테리\s*원단/g, '탄탄한 면 원단')
    .replace(/기모\s*테리/g, '안쪽 기모 면')
    .replace(/280g\s*\/\s*㎡\s*의?/g, '톡톡한 두께의')
    .replace(/\d+g\s*\/\s*㎡\s*의?/g, '')
    .replace(/(?<![0-9,])([1-9]\d?)\s*가지/g, (_, num) => {
      const w = toKoreanNativeCounter(num);
      return w ? `${w} 가지` : `${num}가지`;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function hasFinalConsonant(word = '') {
  const clean = String(word || '').replace(/[^가-힣]/g, '');
  if (!clean) return false;
  const code = clean.charCodeAt(clean.length - 1);
  if (code < 0xac00 || code > 0xd7a3) return false;
  return (code - 0xac00) % 28 !== 0;
}

function withJosa(phrase = '', withBatchim = '', withoutBatchim = '') {
  const t = String(phrase || '').trim();
  if (!t) return '';
  return `${t}${hasFinalConsonant(t) ? withBatchim : withoutBatchim}`;
}

const ADNOMINAL_END_RE = /(?:스러운|스런|로운|적인|부드러운|따뜻한|포근한|편안한|가벼운|시원한|깔끔한|탄탄한|우수한|뛰어난|풍성한|넉넉한|슬림한|세련된|고급진|적당한|쾌적한|도톰한|촉촉한|자연스러운|멋스러운|실용적인|활동적인|감각적인)$/;

function cleanPointForSpeech(raw = '', maxLen = 28) {
  let s = String(raw || '')
    .replace(/^\([^)]{1,14}\)\s*/g, '')
    .replace(/^\[[^\]]{1,14}\]\s*/g, '')
    .replace(/^POINT\s*\d+\s*[:.\-]?\s*/i, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[•·▶►★☆✓✔]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  s = purifyShoppingTerms(s);
  // 개조식 제목+설명 덩어리에서 앞의 중복 라벨 제거 (예: "일자 핏 다리 라인을 따라 ... 일자 핏" -> 설명 구절 우선)
  s = s.replace(/^([가-힣A-Za-z0-9\s]{2,14}?)\s+(?=.+\1$)/, '').trim();
  // 개조식 문장 경계(마침표·쉼표·"착용 가능 " 등)로 첫 완결 구절만 간결하게 선택
  const firstClause = s.split(/[.!?;,]|\s+(?=체형에|장시간|원단\s*안쪽에)/)[0].trim();
  s = firstClause || s;
  if (s.length > maxLen) {
    const cut = s.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(' ');
    s = (lastSpace > 10 ? cut.slice(0, lastSpace) : cut).trim();
  }
  // 잘린 끝 어절이 연결어미/부사/조사/관형사형('따뜻하고', '자연스러운', '따뜻한', '더해', '의', '과' 등)으로 미완결이면 앞 어절에서 깔끔하게 마무리
  const danglingRe = /(?:하고|되고|이며|으며|면서|지만|스럽게|롭게|하게|있게|없게|좋게|더해|따라|맞게|없이|위한|있는|되는|하는|의|과|와|에|로|으로|을|를|은|는|이|가|스러운|스런|로운|적인|부드러운|따뜻한|포근한|편안한|가벼운|시원한|깔끔한|탄탄한|우수한|뛰어난|풍성한|넉넉한|슬림한|세련된|적당한|쾌적한|도톰한)$/;
  const tokens = s.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && danglingRe.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  // 1어절만 남았는데 여전히 관형사형('따뜻한', '자연스러운' 등)이면 미완결 구문이므로 안전하게 빈 값 처리
  if (tokens.length === 1 && danglingRe.test(tokens[0])) {
    return '';
  }
  return tokens.join(' ').replace(/[,;:\-]+$/, '').trim();
}

function ensureSentenceEnding(text = '') {
  const t = String(text || '').trim().replace(/[,;:\-]+$/, '').trim();
  if (!t) return '';
  if (/[?!.]$/.test(t)) return t;
  return `${t}.`;
}

/**
 * 확인된 공식 상품 팩트만 사용해 22~26초 쇼핑 쇼호스트 5문장 대본을 구성한다 (로컬 즉시 폴백 겸용).
 * - 컬러명은 나열하지 않고 '다양한 N가지 컬러'로 간결하게 표현.
 * - 주 7일 배송 소구점(변주 3) 기본 포함 (includeSevenDayShipping 토글).
 */
export function buildShowhostScript(facts = {}, options = {}) {
  const includeSevenDayShipping = options.includeSevenDayShipping !== false;
  const hook = purifyShoppingTerms(String(facts.hookText || '').trim());
  const cleanName = purifyShoppingTerms(cleanProductNameForSpeech(facts.headline || facts.name || ''));
  const category = classifyGarmentCategory(facts);
  const itemFallback = category === 'bottom' ? '지오다노 데일리 팬츠' : category === 'outer' ? '지오다노 아우터' : '지오다노 데일리 상의';
  const spokenName = cleanName ? (cleanName.includes('지오다노') ? cleanName : `지오다노 ${cleanName}`) : itemFallback;

  const rawPoints = Array.isArray(facts.sellingPoints)
    ? facts.sellingPoints
    : String(facts.sellingPoints || '').split(/\r?\n/);
  const points = rawPoints.map(p => cleanPointForSpeech(p, 24)).filter(Boolean);

  const colors = Array.isArray(facts.colors) ? facts.colors.filter(Boolean) : [];
  const colorPhrase = koreanColorCountPhrase(colors.length);
  const material = cleanPointForSpeech(facts.material || '');

  const priceMode = String(facts.priceDisplayMode || 'consumer').trim();
  const consumerSpeech = formatPriceForKoreanSpeech(facts.price || facts.consumerPrice || '');
  const saleSpeech = formatPriceForKoreanSpeech(facts.salePrice || '');
  const badgeText = String(facts.priceBadge || '').trim();

  let pricePhrase = '';
  if (priceMode === 'sale' && saleSpeech) {
    pricePhrase = consumerSpeech
      ? `정가 ${consumerSpeech}에서 지금 ${badgeText ? `${badgeText} ` : '행사가 '}${saleSpeech}`
      : `${badgeText ? `${badgeText} ` : '행사가 '}${saleSpeech}`;
  } else if (priceMode === 'sale-only' && saleSpeech) {
    pricePhrase = `${badgeText ? `${badgeText} ` : ''}${saleSpeech}`;
  } else if (priceMode === 'consumer' && consumerSpeech) {
    pricePhrase = `정가 ${consumerSpeech}`;
  }

  const lines = [];

  // 1문장 (0~4초): 공감 훅
  if (hook) {
    lines.push(ensureSentenceEnding(hook));
  } else if (category === 'bottom') {
    lines.push('데일리로 편하게 입으면서 핏까지 깔끔한 팬츠 찾고 계셨죠?');
  } else {
    lines.push(`${spokenName}, 지금 움직이는 실루엣부터 확인해 보세요.`);
  }

  // 2문장 (4~8초): 초반 8초 활동 무빙 영상 연동
  if (points[0]) {
    const p1 = points[0].replace(/[.?!]+$/, '').trim();
    const p1Ending = /(?:습니다|해요|예요|에요|아요|어요|니다|좋아요)$/.test(p1)
      ? `${p1}.`
      : (/(?:핏|라인|소재|원단|촉감|디자인|착용감|스타일|기모|스판|밴딩|디테일|실루엣|컬러|보온성|신축성)$/.test(p1)
        ? `${withJosa(p1, '으로', '로')} 깔끔하게 입기 좋은 ${spokenName}입니다.`
        : `${p1}, 깔끔하게 입기 좋은 ${spokenName}입니다.`);
    lines.push(`지금 움직이는 실루엣 보세요. ${p1Ending}`);
  } else {
    lines.push(`지금 움직이는 실루엣 보세요. 라인이 깔끔하게 떨어지는 ${spokenName}입니다.`);
  }

  // 3문장 (8~15초): 후반 착장·디테일 설명 (소구점 2~3개 보존 · 형용사 뒤 조사 비문 원천 차단)
  const p2 = (points[1] || '').replace(/[.?!]+$/, '').trim();
  const p3 = (points[2] || '').replace(/[.?!]+$/, '').trim();
  const isSentenceLike = (txt = '') => /(?:습니다|해요|예요|에요|아요|어요|니다|좋아요|가능)$/.test(txt);
  const toSafeNounPhrase = (txt = '') => {
    const t = String(txt || '').trim();
    if (!t) return '';
    return ADNOMINAL_END_RE.test(t) ? `${t} 착용감` : t;
  };
  if (p2 && p3) {
    if (isSentenceLike(p2) || isSentenceLike(p3)) {
      const partA = p2.replace(/가능$/, '가능해요').replace(/[.?!]+$/, '');
      const partB = p3.replace(/가능$/, '가능해요').replace(/[.?!]+$/, '');
      lines.push(`${ensureSentenceEnding(partA)} ${ensureSentenceEnding(partB)}`);
    } else {
      const safeP2 = toSafeNounPhrase(p2);
      const safeP3 = toSafeNounPhrase(p3);
      lines.push(`${withJosa(safeP2, '과', '와')} ${safeP3}까지 편안하게 챙겼어요.`);
    }
  } else if (p2) {
    const safeP2 = toSafeNounPhrase(p2);
    const partA = isSentenceLike(safeP2) ? ensureSentenceEnding(safeP2.replace(/가능$/, '가능해요')) : `${withJosa(safeP2, '으로', '로')} 착용감이 정말 편안해요.`;
    lines.push(`디테일을 보면 ${partA}`);
  } else if (material) {
    lines.push(`원단은 ${material} 소재라 입었을 때 촉감이 부드럽고 편안합니다.`);
  }

  // 4문장 (15~21초): 다양한 N가지 컬러 + 가격 (컬러명 개별 나열 금지!)
  const summaryParts = [];
  if (colorPhrase) summaryParts.push(`다양한 ${colorPhrase}`);
  if (pricePhrase) summaryParts.push(`${pricePhrase}입니다`);
  if (summaryParts.length === 2) {
    lines.push(`${summaryParts[0]}, ${summaryParts[1]}.`);
  } else if (summaryParts.length === 1) {
    lines.push(ensureSentenceEnding(summaryParts[0]));
  }

  // 5문장 (21~25초): 변주 3 주 7일 배송 CTA
  const storeName = String(options.storeName || '동탄롯데 지오다노').trim();
  if (includeSevenDayShipping) {
    lines.push(`주말에도 공휴일에도 출고되는 주 7일 배송, ${storeName}에서 지금 확인해 보세요!`);
  } else {
    lines.push(`지금 ${storeName}에서 바로 확인해 보세요!`);
  }

  return {
    lines,
    fullText: lines.join('\n'),
    source: 'local',
  };
}

/**
 * 생성된 대본에 원 팩트에 없는 금지 기능어(기모·방수·울·캐시미어·할인 등)가
 * 임의로 창작되지 않았는지 사후 검증한다.
 */
export function validateScriptAgainstFacts(lines = [], facts = {}) {
  const joined = (Array.isArray(lines) ? lines : [String(lines || '')]).join(' ');
  const evidence = [
    facts.headline, facts.name, facts.hookText, facts.material,
    facts.price, facts.salePrice, facts.priceBadge, facts.priceDisplayMode,
    ...(Array.isArray(facts.sellingPoints) ? facts.sellingPoints : []),
  ].filter(Boolean).join(' ');

  const guardedTerms = [
    {re: /기모/, allow: /기모|브러[시쉬]드|보온|플리스/},
    {re: /캐시미어/, allow: /캐시미어/},
    {re: /방수|발수/, allow: /방수|발수/},
    {re: /오리털|구스|다운/, allow: /오리털|구스|다운|덕다운/},
    {re: /행사가|할인|세일|특가/, allow: /sale|할인|특가|행사/i},
  ];
  for (const g of guardedTerms) {
    if (g.re.test(joined) && !g.allow.test(evidence)) {
      return {ok: false, reason: `원본 팩트에 없는 표현 감지: ${g.re.source}`};
    }
  }
  if (joined.replace(/\s+/g, '').length < 40) {
    return {ok: false, reason: '대본이 너무 짧습니다.'};
  }
  return {ok: true};
}

/**
 * Gemini 2.5 Flash를 사용해 확인된 공식 팩트만 근거로
 * 자연스러운 유튜브 쇼츠 여성 쇼호스트 5문장 구어체 대본(22~26초)을 생성한다.
 * - API 미연결·오류·팩트 위반 감지 시 자동으로 안전한 로컬 생활어 대본으로 폴백한다.
 */
export async function generateShowhostScriptWithGemini(facts = {}, options = {}) {
  const fallback = buildShowhostScript(facts, options);
  const {apiKey} = options.apiKey ? {apiKey: String(options.apiKey).trim()} : resolveGeminiApiKey();
  if (!apiKey) return fallback;

  const includeSevenDayShipping = options.includeSevenDayShipping !== false;
  const hasMannequinPhotos = options.hasMannequinPhotos !== false;
  const storeName = String(options.storeName || '동탄롯데 지오다노').trim();
  const endingCta = includeSevenDayShipping
    ? `주말에도 공휴일에도 출고되는 주 7일 배송, ${storeName}에서 지금 확인해 보세요!`
    : `지금 ${storeName}에서 바로 확인해 보세요!`;

  const priceMode = String(facts.priceDisplayMode || 'consumer').trim();
  const factPayload = {
    category: classifyGarmentCategory(facts),
    name: purifyShoppingTerms(cleanProductNameForSpeech(facts.headline || facts.name || '')),
    hookReference: purifyShoppingTerms(String(facts.hookText || '').trim()),
    material: purifyShoppingTerms(String(facts.material || '').trim()),
    sellingPoints: (Array.isArray(facts.sellingPoints) ? facts.sellingPoints : [])
      .map(p => cleanPointForSpeech(p, 60)).filter(Boolean).slice(0, 4),
    colorCount: Array.isArray(facts.colors) ? facts.colors.filter(Boolean).length : 0,
    colorCountPhrase: koreanColorCountPhrase(Array.isArray(facts.colors) ? facts.colors.filter(Boolean).length : 0),
    hasStoreRealPhotos: hasMannequinPhotos,
    priceDisplayMode: priceMode,
    consumerPrice: priceMode === 'hide' || priceMode === 'sale-only' ? '' : formatPriceForKoreanSpeech(facts.price || facts.consumerPrice || ''),
    salePrice: (priceMode === 'sale' || priceMode === 'sale-only') ? formatPriceForKoreanSpeech(facts.salePrice || '') : '',
    priceBadge: (priceMode === 'sale' || priceMode === 'sale-only') ? String(facts.priceBadge || '').trim() : '',
  };

  const prompt = `당신은 대한민국 최고 수준의 유튜브 쇼핑 쇼츠·인스타 릴스 전문 카피라이터입니다.
아래 [확인된 공식 팩트]만 근거로, 여성 쇼호스트(안나 김 · Eleven v4 Turbo 1.12배속)가 읽었을 때 총 20~24초 분량(엔딩 포함 전체 24~28초)이 되는 자연스러운 5문장 한국어 구어체 대본을 JSON 배열(["문장1", "문장2", "문장3", "문장4", "문장5"])로만 출력하세요.

[절대 규칙]
1. 거짓 정보 0%: [확인된 공식 팩트]에 없는 소재(기모·캐시미어·울·방수 등), 기능, 가격, 할인, 컬러 수는 절대 지어내지 마세요. 비어 있는 항목은 생략하세요.
2. 어휘 및 문법 규칙:
   - 한국 패션 일상어(터틀넥, 밴딩, 스판, 실루엣, 레이어드, 핏, 데일리, 와이드, 슬림, 컬러)는 자연스럽게 사용하세요.
   - 귀에 걸리는 전문 외래어(브러시드, 테리, 텍스처, 드레이프, 스트레이트, 립, 스트링)는 쓰지 말고 직관적 한국어(안쪽 기모, 촉감, 일자 핏, 골지, 허리 끈 등)로 바꿔 쓰세요.
   - 개조식 문구를 그대로 붙이다 생기는 조사 비문('자연스러운과', '따뜻한까지' 등)을 절대 만들지 말고 자연스러운 구어체 완결 문장으로 쓰세요.
3. 컬러 이름은 일일이 나열하지 말고 colorCount가 2 이상일 때만 반드시 colorCountPhrase(예: "두 가지 컬러", "세 가지 컬러", ..., "열한 가지 컬러", "열두 가지 컬러")처럼 고유어로만 말하세요. "2가지", "11가지" 같은 아라비아 숫자 표기는 절대 금지!
4. 5문장 구성 (공백 포함 전체 150~195자, 핵심 소구점 2~3개를 빠뜨리지 않고 설득력 있게 전달):
   - 1문장(0~3초): 시청자 공감 질문/고민 훅 (20~26자)
   - 2문장(3~8초): 초반 10초 움직이는 영상·앞/옆/뒤 컷 연동 + 핵심 핏·실루엣 소구점 ① (30~40자)
   - 3문장(8~15초): ${hasMannequinPhotos ? '매장 실물·디테일 사진 전환 구간! 원단·소재·안감·허리 등 핵심 소구점 ②~③을 구체적으로 전달 (36~48자)' : '원단·소재·안감·착용감 등 핵심 소구점 ②~③을 구체적이고 쉽게 전달 (36~48자)'}
   - 4문장(15~20초): 다양한 N가지 컬러 활용도 + 가격 간결 표기 (priceDisplayMode가 hide면 가격 언급 절대 금지, 1만 원대는 반드시 '만 9천 8백원'처럼 '만'으로 표기, 26~38자)
   - 5문장(20~24초): 반드시 정확히 다음 문장 사용 -> "${endingCta}"
5. 과장 표현(역대급, 미쳤다, 100% 완판 등) 금지. 마크다운 코드블록 없이 순수 JSON 문자열 배열만 반환.

[확인된 공식 팩트]
${JSON.stringify(factPayload, null, 2)}`;

  try {
    const url = `${GEMINI_API_BASE}/models/${DEFAULT_SCRIPT_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let data;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          contents: [{role: 'user', parts: [{text: prompt}]}],
          generationConfig: {temperature: 0.55, responseMimeType: 'application/json'},
        }),
        signal: controller.signal,
      });
      if (!res.ok) return fallback;
      data = await res.json();
    } finally {
      clearTimeout(timer);
    }

    const rawText = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    const cleanedJson = rawText.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleanedJson);
    if (!Array.isArray(parsed) || parsed.length < 3) return fallback;

    const lines = parsed.map(s => purifyShoppingTerms(String(s || '').trim())).filter(Boolean).slice(0, 5);
    if (lines.length) lines[lines.length - 1] = endingCta;

    const check = validateScriptAgainstFacts(lines, facts);
    if (!check.ok) return fallback;

    return {
      lines,
      fullText: lines.join('\n'),
      source: 'gemini',
    };
  } catch {
    return fallback;
  }
}

/**
 * TTS가 한국어로 자연스럽게 읽도록 기호·가격·단위를 정규화한다.
 */
export function normalizeKoreanShoppingText(text = '') {
  return String(text || '')
    // 19,800원 / 19800원 모두 자연스러운 한국어 가격으로 변환 (1만→만, 1천→천, 1백→백)
    .replace(/(\d{1,3}(?:,\d{3})+|\d{4,7})\s*원/g, (_, num) => formatPriceForKoreanSpeech(num) || `${num}원`)
    // 이미 '1만 9천 8백원' 또는 '일만 구천 팔백원'으로 적힌 대본도 자연 발음으로 자동 교정
    .replace(/(?<![0-9])1만(?=\s|$|[0-9가-힣])/g, '만')
    .replace(/(?<![가-힣])일만(?=\s*(?:원|천|이천|삼천|사천|오천|육천|칠천|팔천|구천|[1-9]천))/g, '만')
    .replace(/(?<![0-9])1천(?=\s|$|[0-9가-힣])/g, '천')
    .replace(/(?<![0-9])1백(?=\s|$|[0-9가-힣])/g, '백')
    // '1가지' -> '한 가지', '2가지' -> '두 가지', ..., '11가지' -> '열한 가지', '12가지' -> '열두 가지' 전 구간 고유어 발음 교정
    .replace(/(?<![0-9,])([1-9]\d?)\s*가지/g, (_, d) => {
      const w = toKoreanNativeCounter(d);
      return w ? `${w} 가지` : `${d}가지`;
    })
    .replace(/(?<![0-9])100\s*%/g, '백 퍼센트')
    .replace(/(\d+)\s*%/g, '$1퍼센트')
    .replace(/360\s*도/g, '삼백육십 도')
    .replace(/\bGIORDANO\b/gi, '지오다노')
    .replace(/[•·▶►★☆✓✔]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pcmToWavBuffer(rawBuf, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + rawBuf.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(rawBuf.length, 40);
  return Buffer.concat([header, rawBuf]);
}

async function probeAudioDuration(filePath) {
  const {ffprobe} = findFFmpegTools();
  if (!ffprobe || !fs.existsSync(filePath)) return 0;
  try {
    const {stdout} = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      {timeout: 15000, windowsHide: true}
    );
    const dur = Number(String(stdout || '').trim());
    return Number.isFinite(dur) ? dur : 0;
  } catch {
    return 0;
  }
}

async function detectAudioSilences(wavPath) {
  const {ffmpeg} = findFFmpegTools();
  if (!ffmpeg || !fs.existsSync(wavPath)) return [];
  try {
    const {stderr} = await execFileAsync(
      ffmpeg,
      ['-hide_banner', '-i', wavPath, '-af', 'silencedetect=noise=-34dB:d=0.22', '-f', 'null', '-'],
      {timeout: 20000, windowsHide: true}
    );
    const silences = [];
    let curStart = null;
    for (const line of String(stderr || '').split(/\r?\n/)) {
      const m1 = line.match(/silence_start:\s*([0-9.]+)/);
      const m2 = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
      if (m1) curStart = parseFloat(m1[1]);
      if (m2) {
        const start = curStart ?? 0;
        const end = parseFloat(m2[1]);
        silences.push({start, end, mid: Number(((start + end) / 2).toFixed(3)), dur: parseFloat(m2[2])});
        curStart = null;
      }
    }
    return silences;
  } catch {
    return [];
  }
}

/**
 * 전체 나레이션 오디오의 실측 길이와 무음 구간을 활용해
 * 각 문장의 시작·종료 타임코드(초)를 정밀 추정한다.
 */
export function estimateLineTimings(lines = [], totalDurationSec = 12, silences = []) {
  const cleanLines = (Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/))
    .map(s => String(s || '').trim())
    .filter(Boolean);
  if (!cleanLines.length) return [];
  const total = Math.max(1.5, Number(totalDurationSec || 12));
  if (cleanLines.length === 1) {
    return [{index: 0, text: cleanLines[0], startSec: 0, endSec: Number(total.toFixed(2)), durationSec: Number(total.toFixed(2))}];
  }

  const weights = cleanLines.map(s => Math.max(4, s.replace(/\s+/g, '').length));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const internalSilences = silences.filter(s => s.mid > 0.4 && s.mid < total - 0.4);

  const cuts = [0];
  let acc = 0;
  for (let i = 0; i < cleanLines.length - 1; i++) {
    acc += weights[i];
    const ideal = (acc / totalWeight) * total;
    // 이상적 경계 근처(±1.2초)에 실제 무음 구간이 있으면 거기에 정확히 스냅!
    let chosen = ideal;
    let bestDiff = 1.2;
    for (const sil of internalSilences) {
      const diff = Math.abs(sil.mid - ideal);
      if (diff < bestDiff && sil.mid > cuts[cuts.length - 1] + 0.7 && sil.mid < total - 0.7) {
        bestDiff = diff;
        chosen = sil.mid;
      }
    }
    cuts.push(Number(chosen.toFixed(2)));
  }
  cuts.push(Number(total.toFixed(2)));

  return cleanLines.map((text, idx) => {
    const startSec = cuts[idx];
    const endSec = Math.max(startSec + 0.6, cuts[idx + 1]);
    return {
      index: idx,
      text,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(endSec.toFixed(2)),
      durationSec: Number((endSec - startSec).toFixed(2)),
    };
  });
}

async function synthesizeWithElevenLabs({
  spokenScript,
  lineArr,
  voiceSpec,
  targetSpeed,
  outWavPath,
  targetDir,
  apiKey,
}) {
  const elCfg = voiceSpec.elevenSettings || {};
  const modelId = voiceSpec.elevenModel || DEFAULT_ELEVENLABS_MODEL;
  const maxNative = Number(elCfg.nativeSpeedMax || 1.16);
  const nativeSpeed = Number(Math.max(0.80, Math.min(maxNative, targetSpeed)).toFixed(2));
  // ElevenLabs 네이티브 speed만으로 차분한 성우가 늘어지는 현상을 보완하기 위해 48kHz 고해상도 미세 atempo 결합
  const baseAtempo = Number(elCfg.snappyAtempo || 1.0);
  const overflowAtempo = targetSpeed > maxNative ? targetSpeed / maxNative : 1.0;
  const finalAtempo = Number((baseAtempo * overflowAtempo).toFixed(3));

  const url = `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceSpec.elevenVoiceId)}?output_format=mp3_44100_128`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  let mp3Buf;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: spokenScript,
        model_id: modelId,
        language_code: 'ko',
        voice_settings: {
          stability: elCfg.stability ?? 0.36,
          similarity_boost: elCfg.similarity_boost ?? 0.80,
          speed: nativeSpeed,
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`ElevenLabs TTS 오류 (${res.status}): ${errBody.slice(0, 240)}`);
    }
    mp3Buf = Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }

  const rawMp3Path = path.join(targetDir, `showhost-el-raw-${Date.now()}.mp3`);
  fs.writeFileSync(rawMp3Path, mp3Buf);

  try {
    const {ffmpeg, available} = findFFmpegTools();
    if (!available) {
      throw new Error('FFmpeg를 찾지 못해 ElevenLabs MP3를 WAV로 변환할 수 없습니다.');
    }

    // 밝고 경쾌한 숏폼 보컬 후처리:
    // 1) 48kHz 리샘플링 + 앞 무음 정리
    // 2) 문장 사이 긴 호흡(0.18초 이상 무음)만 0.11초로 타이트 압축 (어미/자음 무손상 · 늘어짐 제거)
    // 3) 48kHz 미세 atempo로 경쾌한 숏폼 템포 확보 + 95Hz 저음 정리 + 3.4kHz/7.5kHz 밝은 음색 EQ + -15 LUFS
    const pauseDb = Number(elCfg.tightPauseThresholdDb ?? -34);
    const pauseDetect = Number((elCfg.tightPauseDetectSec ?? 0.18).toFixed(2));
    const pauseKeep = Number((elCfg.tightPauseSec ?? 0.11).toFixed(2));
    const brightGain = Number((elCfg.brightEqGain ?? 2.8).toFixed(1));
    const shelfGain = Number((elCfg.highShelfGain ?? 1.8).toFixed(1));
    const filters = [
      'aresample=48000',
      `silenceremove=start_periods=1:start_duration=0.03:start_threshold=${pauseDb}dB:stop_periods=-1:stop_duration=${pauseDetect}:stop_threshold=${pauseDb}dB:stop_silence=${pauseKeep}`,
      'apad=pad_dur=0.12',
    ];
    if (finalAtempo > 1.005) {
      filters.push(`atempo=${finalAtempo}`);
    }
    filters.push(
      'highpass=f=95',
      `equalizer=f=3400:t=q:w=1.1:g=${brightGain}`,
      `highshelf=f=7500:g=${shelfGain}`,
      'loudnorm=I=-15:TP=-1.5:LRA=7.5',
      'aformat=channel_layouts=stereo'
    );

    await execFileAsync(
      ffmpeg,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', rawMp3Path, '-af', filters.join(','), '-c:a', 'pcm_s16le', outWavPath],
      {timeout: 60000, windowsHide: true}
    );

    const durationSec = await probeAudioDuration(outWavPath);
    const silences = await detectAudioSilences(outWavPath);
    const lineTimings = estimateLineTimings(lineArr, durationSec || 12, silences);

    return {
      wavPath: outWavPath,
      voice: voiceSpec.id,
      voiceName: voiceSpec.name,
      provider: 'elevenlabs',
      model: modelId,
      speed: targetSpeed,
      durationSec: Number((durationSec || 12).toFixed(2)),
      lines: lineArr,
      lineTimings,
    };
  } finally {
    try {
      if (fs.existsSync(rawMp3Path)) fs.unlinkSync(rawMp3Path);
    } catch {}
  }
}

/**
 * 여성 쇼호스트(기본 안나 김 · Eleven v4 Turbo 1.12x, 폴백 Gemini Aoede) 음성을 생성하고
 * 앞뒤 무음·늘어지는 호흡 정리 + 방송 라우드니스 정규화를 마쳐 WAV로 저장한다.
 */
export async function synthesizeShowhostAudio({
  scriptText,
  lines,
  voice = DEFAULT_SHOWHOST_VOICE,
  speed = DEFAULT_SHOWHOST_SPEED,
  outWavPath,
  workDir,
  apiKey: overrideKey,
  elevenlabsApiKey: overrideElKey,
  model = DEFAULT_TTS_MODEL,
}) {
  let lineArr = Array.isArray(lines) && lines.length
    ? lines.map(s => String(s || '').trim()).filter(Boolean)
    : String(scriptText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  // 줄바꿈 없이 한 문단으로 입력된 대본도 문장 부호(. ! ?) 기준으로 자동 분리해 문장별 자막 싱크 보장
  if (lineArr.length === 1 && lineArr[0].length > 42) {
    const splitSentences = lineArr[0]
      .split(/(?<=[.!?])\s+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (splitSentences.length >= 2) {
      lineArr = splitSentences;
    }
  }
  if (!lineArr.length) {
    throw new Error('쇼호스트 대본이 비어 있습니다.');
  }

  let voiceSpec = getShowhostVoiceSpec(voice);
  const targetSpeed = normalizeShowhostSpeed(speed);
  const spokenScript = lineArr.map(normalizeKoreanShoppingText).join(' ');
  const targetDir = workDir || path.dirname(outWavPath);
  await mkdir(targetDir, {recursive: true});

  // 1) ElevenLabs v4 Turbo 성우 우선 처리 (키 미설정 또는 크레딧 오류 시 Gemini Aoede 안전 폴백)
  if (voiceSpec.provider === 'elevenlabs') {
    const elKey = overrideElKey ? String(overrideElKey).trim() : resolveElevenLabsApiKey().apiKey;
    if (elKey) {
      try {
        return await synthesizeWithElevenLabs({
          spokenScript,
          lineArr,
          voiceSpec,
          targetSpeed,
          outWavPath,
          targetDir,
          apiKey: elKey,
        });
      } catch (elErr) {
        const gemFallbackKey = overrideKey ? String(overrideKey).trim() : resolveGeminiApiKey().apiKey;
        if (!gemFallbackKey) throw elErr;
        // ElevenLabs 일시 오류/크레딧 소진 시 Gemini Aoede로 무중단 폴백
        voiceSpec = getShowhostVoiceSpec('Aoede');
      }
    } else {
      voiceSpec = getShowhostVoiceSpec('Aoede');
    }
  }

  const {apiKey} = overrideKey ? {apiKey: String(overrideKey).trim()} : resolveGeminiApiKey();
  if (!apiKey) {
    throw new Error('ElevenLabs 또는 Gemini API 키를 찾지 못했습니다. data/tts-settings.json 또는 환경변수를 확인해 주세요.');
  }

  const promptText = `${voiceSpec.style}\n\n${spokenScript}`;

  const url = `${GEMINI_API_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  let data;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        contents: [{role: 'user', parts: [{text: promptText}]}],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {voiceName: voiceSpec.id},
            },
          },
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Gemini TTS 오류 (${res.status}): ${errBody.slice(0, 260)}`);
    }
    data = await res.json();
  } finally {
    clearTimeout(timer);
  }

  const inline = data?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData;
  if (!inline?.data) {
    throw new Error('Gemini TTS 응답에 음성 데이터가 없습니다.');
  }

  const rawBuf = Buffer.from(inline.data, 'base64');
  const mime = String(inline.mimeType || '').toLowerCase();
  const rateMatch = mime.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
  const rawWavBuf = mime.includes('wav') ? rawBuf : pcmToWavBuffer(rawBuf, sampleRate);

  const rawWavPath = path.join(targetDir, `showhost-raw-${Date.now()}.wav`);
  fs.writeFileSync(rawWavPath, rawWavBuf);

  try {
    const {ffmpeg, available} = findFFmpegTools();
    if (!available) {
      fs.copyFileSync(rawWavPath, outWavPath);
      const estDur = Number((rawBuf.length / (sampleRate * 2)).toFixed(2));
      return {
        wavPath: outWavPath,
        voice: voiceSpec.id,
        voiceName: voiceSpec.name,
        provider: 'gemini',
        model,
        speed: 1.0,
        durationSec: estDur,
        lines: lineArr,
        lineTimings: estimateLineTimings(lineArr, estDur, []),
      };
    }

    // 발음 뭉개짐 원천 차단 파이프라인:
    // 1) 24kHz 원본을 먼저 48kHz로 고해상도 업샘플링 (저해상도 atempo 고역 자음 뭉개짐 방지)
    // 2) 맨 앞 무음만 정리 (기존 stop_periods=-1은 문장 중간 자음·어미를 잘라 먹으므로 영구 제거!)
    // 3) apad 0.25초 버퍼 선행 후 atempo 배속 (끝 어미 절단 방지)
    // 4) 85Hz 하이패스 + 3.2kHz 자음 명료도 EQ + 방송 라우드니스(-15 LUFS) + 끝 꼬리만 안전 정리
    const filters = [
      'aresample=48000',
      'silenceremove=start_periods=1:start_duration=0.04:start_threshold=-45dB',
      'apad=pad_dur=0.25',
    ];
    if (Math.abs(targetSpeed - 1.0) > 0.01) {
      filters.push(`atempo=${targetSpeed}`);
    }
    filters.push(
      'highpass=f=85',
      'equalizer=f=3200:t=q:w=1.2:g=2.2',
      'loudnorm=I=-15:TP=-1.5:LRA=9',
      'aformat=channel_layouts=stereo'
    );

    await execFileAsync(
      ffmpeg,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', rawWavPath, '-af', filters.join(','), '-c:a', 'pcm_s16le', outWavPath],
      {timeout: 60000, windowsHide: true}
    );

    const durationSec = await probeAudioDuration(outWavPath);
    const silences = await detectAudioSilences(outWavPath);
    const lineTimings = estimateLineTimings(lineArr, durationSec || 12, silences);

    return {
      wavPath: outWavPath,
      voice: voiceSpec.id,
      voiceName: voiceSpec.name,
      provider: 'gemini',
      model,
      speed: targetSpeed,
      durationSec: Number((durationSec || 12).toFixed(2)),
      lines: lineArr,
      lineTimings,
    };
  } finally {
    try {
      if (fs.existsSync(rawWavPath)) fs.unlinkSync(rawWavPath);
    } catch {}
  }
}

export function computeShowhostVoiceSignature({
  scriptText = '',
  voice = DEFAULT_SHOWHOST_VOICE,
  speed = DEFAULT_SHOWHOST_SPEED,
} = {}) {
  const voiceSpec = getShowhostVoiceSpec(voice);
  const normSpeed = normalizeShowhostSpeed(speed);
  const normScript = String(scriptText || '')
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  if (!normScript) return '';
  return createHash('sha256')
    .update(JSON.stringify({
      script: normScript,
      voice: voiceSpec.id,
      provider: voiceSpec.provider || 'gemini',
      model: voiceSpec.elevenModel || DEFAULT_TTS_MODEL,
      speed: normSpeed,
    }))
    .digest('hex')
    .slice(0, 20);
}

export function hasLegacyScriptDefect(text = '') {
  const s = String(text || '').trim();
  if (!s) return false;
  return /([가-힣]{2,})\s+\1|따뜻하고까지|하고까지|더해까지|자연스럽게로|착용\s*가능\s*원단|(?:자연스러운|부드러운|따뜻한|포근한|편안한|가벼운|시원한|깔끔한|탄탄한|우수한|스러운|스런|로운)(?:과|와|까지|으로|로|을|를)/.test(s);
}

// Whisper 상주 워커 상태 (첫 1회 로드 후 모델 재사용으로 정렬 시간 6~10초 → 1~2초 단축, 유휴 5분 자동 종료)
let _whisperWorker = null;
let _whisperIdleTimer = null;

function disposeWhisperWorker() {
  if (_whisperIdleTimer) {
    clearTimeout(_whisperIdleTimer);
    _whisperIdleTimer = null;
  }
  if (_whisperWorker) {
    try { _whisperWorker.proc.kill(); } catch {}
    _whisperWorker = null;
  }
}

function resetWhisperIdleTimer() {
  if (_whisperIdleTimer) clearTimeout(_whisperIdleTimer);
  _whisperIdleTimer = setTimeout(() => {
    disposeWhisperWorker();
  }, 5 * 60 * 1000);
  if (_whisperIdleTimer.unref) _whisperIdleTimer.unref();
}

function ensureWhisperWorker(scriptPath, model = 'small') {
  if (_whisperWorker && _whisperWorker.model === model && !_whisperWorker.proc.killed && _whisperWorker.proc.exitCode === null) {
    resetWhisperIdleTimer();
    return _whisperWorker.readyPromise.then(() => _whisperWorker);
  }
  disposeWhisperWorker();

  const proc = spawn('python', ['-u', scriptPath, '--daemon', '--model', model], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const waiters = [];
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  readyPromise.catch(() => {});
  let readyDone = false;
  proc.stdin?.on('error', () => {});
  proc.stdout?.on('error', () => {});
  proc.stderr?.on('error', () => {});

  const failAll = (err) => {
    if (!readyDone) {
      readyDone = true;
      rejectReady(err);
    }
    while (waiters.length) {
      const w = waiters.shift();
      w.reject(err);
    }
    if (_whisperWorker?.proc === proc) _whisperWorker = null;
  };

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let parsed = null;
      try { parsed = JSON.parse(line); } catch { continue; }
      if (!readyDone && parsed.ready) {
        readyDone = true;
        resolveReady();
        continue;
      }
      const w = waiters.shift();
      if (w) w.resolve(parsed);
    }
  });
  proc.once('error', (err) => failAll(err));
  proc.once('exit', () => failAll(new Error('whisper daemon exited')));

  const worker = {
    proc,
    model,
    readyPromise,
    request(payload, timeoutMs = 40000) {
      resetWhisperIdleTimer();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex(x => x.resolve === wrappedResolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error('whisper daemon timeout'));
        }, timeoutMs);
        const wrappedResolve = (val) => { clearTimeout(timer); resolve(val); };
        const wrappedReject = (err) => { clearTimeout(timer); reject(err); };
        waiters.push({resolve: wrappedResolve, reject: wrappedReject});
        try {
          proc.stdin.write(`${JSON.stringify(payload)}\n`);
        } catch (err) {
          wrappedReject(err);
        }
      });
    },
  };
  _whisperWorker = worker;
  resetWhisperIdleTimer();
  return readyPromise.then(() => worker);
}

/**
 * 로컬 faster-whisper(scripts/align-captions-whisper.py)를 호출해
 * 실제 성우 WAV의 단어 타임스탬프에 맞춰 화면 자막 토막의 startSec/endSec를 0.01초 단위로 강제 정렬한다.
 * - 상주 워커(--daemon)로 모델 재사용 고속화, 오류 시 1회 실행 폴백 후 기존 타임코드로 무결점 보호.
 */
export async function alignCaptionsWithWhisper({
  wavPath,
  cues = [],
  workDir,
  audioDelaySec = 0.16,
  maxEndSec = 999,
  model = 'small',
} = {}) {
  if (!wavPath || !fs.existsSync(wavPath) || !Array.isArray(cues) || !cues.length) {
    return {cues, aligned: false, stats: null};
  }
  const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'align-captions-whisper.py');
  if (!fs.existsSync(scriptPath)) {
    return {cues, aligned: false, stats: null};
  }
  const dir = workDir || path.dirname(wavPath);
  await mkdir(dir, {recursive: true});
  const inJson = path.join(dir, 'whisper-cues-in.json');
  const outJson = path.join(dir, 'whisper-cues-out.json');
  fs.writeFileSync(inJson, JSON.stringify(cues, null, 2), 'utf8');

  // 1순위: 상주 데몬 워커 (모델 재로딩 0초 → 1~2초 완료)
  try {
    const worker = await ensureWhisperWorker(scriptPath, model);
    const resp = await worker.request({
      wav: wavPath,
      cues: inJson,
      out: outJson,
      model,
      delay: Number(audioDelaySec || 0.16),
      maxEnd: Number(maxEndSec || 999),
    });
    if (resp?.ok && fs.existsSync(outJson)) {
      const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8'));
      if (Array.isArray(parsed?.cues) && parsed.cues.length) {
        return {cues: parsed.cues, aligned: true, stats: parsed.stats || null};
      }
    }
  } catch {
    disposeWhisperWorker();
  }

  // 2순위: 단발 실행 폴백
  try {
    await execFileAsync(
      'python',
      [
        scriptPath,
        '--wav', wavPath,
        '--cues', inJson,
        '--out', outJson,
        '--model', model,
        '--delay', String(Number(audioDelaySec || 0.16)),
        '--max-end', String(Number(maxEndSec || 999)),
      ],
      {timeout: 45000, windowsHide: true}
    );
    if (fs.existsSync(outJson)) {
      const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8'));
      if (Array.isArray(parsed?.cues) && parsed.cues.length) {
        return {cues: parsed.cues, aligned: true, stats: parsed.stats || null};
      }
    }
  } catch {
    // faster-whisper 미설치/오류 시 기존 타임코드로 무결점 폴백
  }
  return {cues, aligned: false, stats: null};
}
