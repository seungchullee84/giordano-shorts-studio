import fs from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {classifyGarmentCategory} from './flow-engine.mjs';
import {getGoogleDriveConfigDir, isTempTestDataDir} from './storage-sync.mjs';

export const DEFAULT_PUBLISH_SETTINGS = {
  storeName: '동탄롯데 지오다노',
  storeUrl: '',
  instagramHandle: '',
  productUrls: {},
};

const TRACKING_QUERY_KEYS = new Set([
  'napm', 'nt_source', 'nt_medium', 'nt_detail', 'nt_keyword', 'nt_alias',
  'fbclid', 'igshid', 'gclid', 'ref', 'from', 'tr', 'ci', 'ct', 'hk', 'nv_ad',
]);

export function normalizeHttpUrl(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    // 네이버 쇼핑 ?NaPm=... 및 utm_* 등 불필요한 추적 꼬리표 자동 제거
    for (const key of [...u.searchParams.keys()]) {
      const low = key.toLowerCase();
      if (TRACKING_QUERY_KEYS.has(low) || low.startsWith('utm_') || low.startsWith('nt_')) {
        u.searchParams.delete(key);
      }
    }
    return u.href;
  } catch {
    return '';
  }
}

export function extractNaverProductId(rawUrl = '') {
  const clean = normalizeHttpUrl(rawUrl);
  if (!clean) return '';
  const m = clean.match(/\/(?:window-products\/[^/]+|products|itemdetail|catalog)\/(\d{7,15})(?:[/?#]|$)/i);
  return m ? m[1] : '';
}

function normalizeProductUrlMap(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object') return out;
  for (const [k, v] of Object.entries(rawMap)) {
    const styleKey = String(k || '').trim();
    const cleanUrl = normalizeHttpUrl(v || '');
    if (styleKey && cleanUrl) out[styleKey] = cleanUrl;
  }
  return out;
}

function readPublishJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      storeName: String(raw.storeName || DEFAULT_PUBLISH_SETTINGS.storeName).trim() || DEFAULT_PUBLISH_SETTINGS.storeName,
      storeUrl: normalizeHttpUrl(raw.storeUrl || ''),
      instagramHandle: String(raw.instagramHandle || '').replace(/^@+/, '').trim(),
      productUrls: normalizeProductUrlMap(raw.productUrls),
    };
  } catch {
    return null;
  }
}

export function loadPublishSettingsSync(dataDir) {
  const localPath = path.join(dataDir, 'publish-settings.json');
  const local = readPublishJsonSafe(localPath);
  const driveCfgDir = isTempTestDataDir(dataDir) ? null : getGoogleDriveConfigDir();
  const drivePath = driveCfgDir ? path.join(driveCfgDir, 'publish-settings.json') : '';
  const drive = drivePath ? readPublishJsonSafe(drivePath) : null;

  if (!local && !drive) return {...DEFAULT_PUBLISH_SETTINGS, productUrls: {}};
  if (!drive) return local;
  if (!local) return drive;

  // 로컬과 구글드라이브 설정 자동 병합 (최신 수정 파일 우선 + 품번별 URL 합집합)
  let driveNewer = false;
  try {
    driveNewer = fs.statSync(drivePath).mtimeMs > fs.statSync(localPath).mtimeMs;
  } catch {}
  const primary = driveNewer ? drive : local;
  const secondary = driveNewer ? local : drive;
  return {
    storeName: primary.storeName || secondary.storeName || DEFAULT_PUBLISH_SETTINGS.storeName,
    storeUrl: primary.storeUrl || secondary.storeUrl || '',
    instagramHandle: primary.instagramHandle || secondary.instagramHandle || '',
    productUrls: {
      ...(secondary.productUrls || {}),
      ...(primary.productUrls || {}),
    },
  };
}

export function getSavedProductUrl(dataDir, style = '') {
  const key = String(style || '').trim();
  if (!key) return '';
  const settings = loadPublishSettingsSync(dataDir);
  return settings.productUrls?.[key] || '';
}

export async function saveProductUrlForStyle(dataDir, style = '', rawUrl = '') {
  const key = String(style || '').trim();
  if (!key) return loadPublishSettingsSync(dataDir);
  const cur = loadPublishSettingsSync(dataDir);
  const nextMap = {...(cur.productUrls || {})};
  const cleanUrl = normalizeHttpUrl(rawUrl || '');
  if (cleanUrl) nextMap[key] = cleanUrl;
  else delete nextMap[key];
  return await savePublishSettings(dataDir, {productUrls: nextMap});
}

export function buildStoreSearchUrl(baseStoreUrl = '') {
  const cleanBase = normalizeHttpUrl(baseStoreUrl);
  return cleanBase || 'https://shopping.naver.com/';
}

export async function savePublishSettings(dataDir, patch = {}) {
  await mkdir(dataDir, {recursive: true});
  const cur = loadPublishSettingsSync(dataDir);
  const next = {...cur};
  if (patch.storeName !== undefined) {
    const clean = String(patch.storeName || '').trim();
    if (clean) next.storeName = clean;
  }
  if (patch.storeUrl !== undefined) {
    next.storeUrl = normalizeHttpUrl(patch.storeUrl);
  }
  if (patch.instagramHandle !== undefined) {
    next.instagramHandle = String(patch.instagramHandle || '').replace(/^@+/, '').trim();
  }
  if (patch.productUrls && typeof patch.productUrls === 'object') {
    next.productUrls = normalizeProductUrlMap(patch.productUrls);
  }
  const jsonText = JSON.stringify(next, null, 2);
  await writeFile(path.join(dataDir, 'publish-settings.json'), jsonText, 'utf8');
  if (!isTempTestDataDir(dataDir)) {
    const driveCfgDir = getGoogleDriveConfigDir();
    if (driveCfgDir) {
      try {
        await mkdir(driveCfgDir, {recursive: true});
        await writeFile(path.join(driveCfgDir, 'publish-settings.json'), jsonText, 'utf8');
      } catch {}
    }
  }
  return next;
}

function cleanProductTitle(raw = '') {
  return String(raw || '')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\b\d{6,8}\b/g, ' ')
    .replace(/변우석|문가영|박현지/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolvePriceLines(facts = {}, product = {}) {
  const mode = String(facts?.priceDisplayMode || 'consumer').trim();
  const rawConsumer = String(facts?.price || (Number.isFinite(product?.consumerPrice) ? `${product.consumerPrice.toLocaleString('ko-KR')}원` : '')).trim();
  const rawSale = String(facts?.salePrice || '').trim();
  const badge = String(facts?.priceBadge || '').trim();
  if (mode === 'hide') {
    return {show: false, inlineText: '', bulletText: '', mode};
  }
  if (mode === 'sale' && rawSale) {
    const label = badge || '행사가';
    return {
      show: true,
      inlineText: rawConsumer ? `${label} ${rawSale} (정가 ${rawConsumer})` : `${label} ${rawSale}`,
      bulletText: rawConsumer ? `• ${label}: ${rawSale} (정가 ${rawConsumer})` : `• ${label}: ${rawSale}`,
      mode,
    };
  }
  if (mode === 'sale-only' && rawSale) {
    const label = badge || '행사가';
    return {
      show: true,
      inlineText: `${label} ${rawSale}`,
      bulletText: `• ${label}: ${rawSale}`,
      mode,
    };
  }
  if (rawConsumer) {
    return {
      show: true,
      inlineText: rawConsumer,
      bulletText: `• 소비자가: ${rawConsumer}`,
      mode,
    };
  }
  return {show: false, inlineText: '', bulletText: '', mode};
}

function buildCategoryTags(name = '', material = '', gender = '', category = 'top', style = '', extraEvidence = '') {
  // 사용자 확정 기본 고정 해시태그: #지오다노 #동탄롯데백화점
  const tags = ['#지오다노', '#동탄롯데백화점'];
  const evidence = `${name} ${material} ${extraEvidence}`;
  const gp = /남성/.test(gender) ? '남자' : /여성/.test(gender) ? '여자' : '';
  const hasBrushed = /기모|브러[시쉬]드|후리스|플리스/.test(evidence);
  const hasCorduroy = /코듀로이|골덴/.test(evidence);
  const hasWide = /와이드/.test(evidence);
  const hasOxford = /옥스포드/.test(evidence);
  const hasLinen = /린넨|리넨/.test(evidence);
  const hasCool = /냉감|쿨링/.test(evidence);
  const hasWool = /울|캐시미어|메리노/.test(evidence);
  const hasSpan = /스판|스트레치|폴리우레탄|엘라스틴/.test(evidence);

  // 주의: '반팔 티셔츠'·'긴팔 티셔츠'·'스웻셔츠'와 '반팔 셔츠'·'긴팔 셔츠'를 정확히 분리 판별!
  const isPureShirt = /셔츠|블라우스/.test(name) && !/티셔츠|스웻셔츠/.test(name);
  if (/반팔/.test(name) && !isPureShirt) {
    tags.push('#지오다노반팔티', gp ? `#${gp}반팔티` : '#반팔티', '#반팔티셔츠', '#기본반팔티');
  } else if (/긴팔/.test(name) && !isPureShirt) {
    tags.push('#지오다노긴팔티', gp ? `#${gp}긴팔티` : '#긴팔티', '#긴팔티셔츠', hasBrushed ? '#기모긴팔티' : '#기본긴팔티');
  } else if (/카라티|폴로/.test(name)) {
    tags.push('#지오다노카라티', gp ? `#${gp}카라티` : '#카라티', '#폴로티');
  } else if (/티셔츠|반팔티|긴팔티/.test(name)) {
    tags.push('#지오다노티셔츠', gp ? `#${gp}티셔츠` : '#티셔츠', '#기본티셔츠');
  } else if (/맨투맨|스웻셔츠/.test(name)) {
    tags.push('#지오다노맨투맨', gp ? `#${gp}맨투맨` : '#맨투맨', hasBrushed ? '#기모맨투맨' : '#기본맨투맨');
  } else if (/후드\s*집업/.test(name)) {
    tags.push('#지오다노후드집업', gp ? `#${gp}후드집업` : '#후드집업', hasBrushed ? '#기모후드집업' : '#집업');
  } else if (/후드티|후디|후드/.test(name)) {
    tags.push('#지오다노후드티', gp ? `#${gp}후드티` : '#후드티', hasBrushed ? '#기모후드티' : '#데일리후드');
  } else if (/가디건/.test(name)) {
    tags.push('#지오다노가디건', gp ? `#${gp}가디건` : '#가디건', hasWool ? '#울가디건' : '#니트가디건');
  } else if (/니트|스웨터|풀오버/.test(name)) {
    tags.push('#지오다노니트', gp ? `#${gp}니트` : '#니트', '#스웨터', hasWool ? '#울니트' : '#데일리니트');
  } else if (/패딩|다운|푸퍼/.test(name)) {
    const isLight = /경량|클라우드/.test(name);
    tags.push(isLight ? '#지오다노경량패딩' : '#지오다노패딩', isLight ? '#경량패딩' : '#패딩', gp ? `#${gp}패딩` : '#겨울아우터');
  } else if (/코트/.test(name)) {
    tags.push('#지오다노코트', gp ? `#${gp}코트` : '#코트', '#겨울코트');
  } else if (/자켓|재킷|블루종|점퍼/.test(name)) {
    tags.push('#지오다노자켓', gp ? `#${gp}자켓` : '#자켓', '#데일리자켓');
  } else if (isPureShirt) {
    tags.push('#지오다노셔츠', gp ? `#${gp}셔츠` : '#셔츠', hasOxford ? '#옥스포드셔츠' : (hasLinen ? '#린넨셔츠' : '#데일리셔츠'));
  } else if (/트레이닝|조거/.test(name)) {
    tags.push('#지오다노트레이닝팬츠', gp ? `#${gp}트레이닝팬츠` : '#트레이닝팬츠', hasBrushed ? '#기모트레이닝팬츠' : '#편한바지');
  } else if (/슬랙스/.test(name)) {
    tags.push('#지오다노슬랙스', gp ? `#${gp}슬랙스` : '#슬랙스', hasSpan ? '#스판슬랙스' : '#데일리슬랙스');
  } else if (/데님|청바지|진/.test(name)) {
    tags.push('#지오다노청바지', gp ? `#${gp}청바지` : '#청바지', '#데님팬츠');
  } else if (/반바지|쇼츠|하프팬츠/.test(name)) {
    tags.push('#지오다노반바지', gp ? `#${gp}반바지` : '#반바지', '#여름반바지');
  } else if (/치노|카고|팬츠|바지/.test(name)) {
    tags.push('#지오다노팬츠', gp ? `#${gp}팬츠` : '#데일리팬츠', hasCorduroy ? '#코듀로이팬츠' : (hasBrushed ? '#기모바지' : '#바지추천'));
  } else if (/스커트|치마/.test(name)) {
    tags.push('#지오다노스커트', '#스커트', '#데일리스커트');
  } else if (category === 'bottom') {
    tags.push('#지오다노팬츠', '#데일리팬츠');
  } else if (category === 'outer') {
    tags.push('#지오다노아우터', '#데일리아우터');
  } else {
    tags.push('#지오다노상의', '#데일리상의');
  }

  if (hasCorduroy && !tags.some(t => t.includes('코듀로이'))) tags.push('#코듀로이');
  if (hasWide && category === 'bottom' && !tags.some(t => t.includes('와이드'))) tags.push('#와이드팬츠');
  if (hasBrushed && !tags.some(t => t.includes('기모'))) tags.push(category === 'bottom' ? '#기모바지' : '#기모');
  if (hasLinen && !tags.some(t => t.includes('린넨'))) tags.push('#린넨');
  if (hasCool && !tags.some(t => t.includes('냉감'))) tags.push('#냉감');
  if (/면\s*100%/.test(material)) tags.push('#면100');
  if (style) tags.push(`#${style}`);
  tags.push('#주7일배송', '#데일리룩');

  return [...new Set(tags)].filter(t => t.length > 1);
}

function cleanClipPointText(raw = '') {
  return String(raw || '')
    .replace(/브러[시쉬]드/g, '안쪽 기모')
    .replace(/플리스\s*텍스처\s*트리코트\s*본딩/g, '도톰한 후리스 본딩 안감')
    .replace(/트리코트\s*본딩/g, '본딩 안감')
    .replace(/플리스/g, '후리스')
    .replace(/텍스처/g, '촉감')
    .replace(/드레이프/g, '떨어지는 실루엣')
    .replace(/허리\s*스트링/g, '허리 끈')
    .replace(/스트링/g, '허리 끈')
    .replace(/\s*(?:제공|유지|확보)\.?$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 네이버 클립 5개 태그 제한 · SEO 검색 유입 기준 최적 5개 해시태그를 선정한다.
 * - 앞 2개: #지오다노 #동탄롯데백화점 영구 고정
 * - 뒤 3개: 품목·소재·시즌·핏 검색 볼륨 최상위 3개 (품번은 본문에 포함되어 5개 슬롯에서 제외)
 */
export function buildNaverClipSeoTags({name = '', material = '', gender = '', category = 'top', extraEvidence = '', allTags = []} = {}) {
  const evidence = `${name} ${material} ${extraEvidence}`;
  const hasCorduroy = /코듀로이|골덴/.test(evidence);
  const hasBrushed = /기모|브러[시쉬]드|후리스|플리스/.test(evidence);
  const hasWide = /와이드/.test(evidence);
  const hasLinen = /린넨|리넨/.test(evidence);
  const hasOxford = /옥스포드/.test(evidence);
  const hasCool = /냉감|쿨링/.test(evidence);
  const isLightPad = /경량|클라우드/.test(name) && /패딩|다운|푸퍼/.test(name);

  const seo = ['#지오다노', '#동탄롯데백화점'];
  const pushTag = (t) => {
    const clean = String(t || '').trim();
    if (!clean || !clean.startsWith('#') || seo.includes(clean)) return;
    if (/^#\d{5,8}$/.test(clean) || clean === '#데일리룩' || clean === '#주7일배송') return;
    if (seo.length < 5) seo.push(clean);
  };

  // 검색 유입력이 가장 큰 세부 조합 키워드 최우선 배치 (예: 코듀로이+기모+와이드 -> #코듀로이팬츠 #기모바지 #와이드팬츠)
  if (category === 'bottom' && hasCorduroy) pushTag('#코듀로이팬츠');
  if (category === 'bottom' && hasBrushed) pushTag('#기모바지');
  if (category === 'bottom' && hasWide) pushTag('#와이드팬츠');
  if (isLightPad) pushTag('#경량패딩');
  if (hasOxford && /셔츠/.test(name)) pushTag('#옥스포드셔츠');
  if (hasLinen && /셔츠/.test(name)) pushTag('#린넨셔츠');
  if (hasCool) pushTag('#냉감의류');

  // 나머지 슬롯은 카테고리 핵심 태그로 채워 정확히 최대 5개 유지
  for (const t of allTags) {
    if (seo.length >= 5) break;
    pushTag(t);
  }
  return seo.slice(0, 5);
}

/**
 * YouTube Studio [자세히 보기 → 태그] 입력용 검색 키워드 배열(최대 14개 · 총 450자 이내)을 생성한다.
 */
export function buildYoutubeSearchTags({cleanName = '', style = '', storeName = '', tags = []} = {}) {
  const raw = [
    '지오다노',
    '동탄롯데백화점',
    storeName || '동탄롯데 지오다노',
    cleanName ? `지오다노 ${cleanName}` : '',
    cleanName,
    style ? `지오다노 ${style}` : '',
    style,
    ...tags.map(t => String(t || '').replace(/^#+/, '').trim()),
    '지오다노 추천',
    '백화점 정품',
  ];
  const dedup = [];
  let totalChars = 0;
  for (const item of raw) {
    const k = String(item || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (!k || k.length < 2 || k.toLowerCase() === 'shorts') continue;
    if (dedup.some(x => x.toLowerCase() === k.toLowerCase())) continue;
    if (totalChars + k.length + 2 > 450) break;
    dedup.push(k);
    totalChars += k.length + 2;
    if (dedup.length >= 14) break;
  }
  return dedup;
}

/**
 * 확인된 공식 상품 팩트 + 사용자 스토어 URL만으로
 * 네이버 클립 · 유튜브 쇼츠 · 인스타 릴스 3대 플랫폼 맞춤 배포 문구를 자동 생성한다.
 */
export function buildPublishKit({product = {}, facts = {}, garmentCategory = 'auto', publishSettings = DEFAULT_PUBLISH_SETTINGS} = {}) {
  const merged = {...(product || {}), ...(facts || {})};
  const style = String(merged.style || '').trim();
  const cleanName = cleanProductTitle(merged.headline || merged.name || merged.rawName || '지오다노 상품');
  const hookText = String(facts?.hookText || '').trim();
  const priceInfo = resolvePriceLines(facts, product);
  const price = priceInfo.show ? priceInfo.inlineText : '';
  const material = String(merged.material || '').trim();
  const gender = String(merged.gender || '').trim();
  const points = (Array.isArray(merged.sellingPoints) ? merged.sellingPoints : [])
    .map(s => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 3);
  const colorCount = Array.isArray(merged.colors) ? merged.colors.filter(Boolean).length : 0;

  const resolvedCat = ['top', 'outer', 'bottom'].includes(garmentCategory)
    ? garmentCategory
    : classifyGarmentCategory(merged);

  const storeName = String(publishSettings?.storeName || DEFAULT_PUBLISH_SETTINGS.storeName).trim() || DEFAULT_PUBLISH_SETTINGS.storeName;
  const savedForStyle = style ? normalizeHttpUrl(publishSettings?.productUrls?.[style] || '') : '';
  const productUrl = normalizeHttpUrl(facts?.productUrl || '') || savedForStyle;
  const baseStoreUrl = normalizeHttpUrl(publishSettings?.storeUrl || '');
  const effectiveUrl = productUrl || baseStoreUrl;
  const storeSearchUrl = buildStoreSearchUrl(baseStoreUrl, style || cleanName);

  const tags = buildCategoryTags(cleanName, material, gender, resolvedCat, style, points.join(' '));
  const clipTagsList = buildNaverClipSeoTags({name: cleanName, material, gender, category: resolvedCat, extraEvidence: points.join(' '), allTags: tags});
  const clipTags = clipTagsList.join(' ');
  const shortsTags = ['#Shorts', ...tags.slice(0, 6)].join(' ');
  const reelsTags = tags.slice(0, 10).join(' ');
  const youtubeSearchTags = buildYoutubeSearchTags({cleanName, style, storeName, tags});

  const factBullets = [];
  if (style) factBullets.push(`• 품번: ${style}`);
  if (priceInfo.show && priceInfo.bulletText) factBullets.push(priceInfo.bulletText);
  if (material) factBullets.push(`• 소재: ${material}`);
  if (colorCount >= 2) factBullets.push(`• 컬러: 총 ${colorCount}가지`);
  factBullets.push('• 배송: 주말·공휴일 출고 · 주 7일 배송 (백화점 정기휴무 제외)');

  const pointLines = points.map(p => `✔ ${p}`);
  const clipPointLines = points.map(p => cleanClipPointText(p)).filter(Boolean).map(p => `✔ ${p}`);

  const naverProductId = extractNaverProductId(effectiveUrl);

  // 1) 네이버 클립 (5개 SEO 태그 제한 · 클릭 안 되는 본문 URL 생략 · 자연스러운 구어체 · 쇼핑 태그 클릭 유도)
  const clipTitle = `${hookText || cleanName}${style ? ` (${style})` : ''}`.slice(0, 70);
  const clipHookLine = cleanClipPointText(hookText) || `지오다노 ${cleanName} 실착 룩북`;
  const clipLeadLine = naverProductId
    ? `하단 [쇼핑 태그]에서 ${storeName} 정품 바로 확인해 보세요 👇`
    : `${storeName} 백화점 정품 · 주말·공휴일 출고 주 7일 배송 👇`;
  const clipBodyParts = [
    [clipHookLine, clipLeadLine].filter(Boolean).join('\n'),
    [
      ...clipPointLines,
      colorCount >= 2 ? `✔ 총 ${colorCount}가지 컬러 구성` : '',
      '✔ 주말·공휴일에도 출고되는 주 7일 배송 (백화점 정기휴무 제외)',
    ].filter(Boolean).join('\n'),
    [
      `🛍 구매는 하단 [쇼핑 태그]에서 바로 확인해 보세요!`,
      `📌 지오다노 ${cleanName}${style ? ` (품번 ${style})` : ''}${price ? ` · ${price}` : ''}`,
    ].join('\n'),
    clipTags,
  ].filter(Boolean);

  // 2) 유튜브 쇼츠 (모바일 40~55자 가독성 제목 — 어절 절단 없이 첫 완결 훅 + 상품명 + #Shorts)
  const firstHookSentence = hookText.split(/(?<=[?!.])\s+/)[0]?.trim() || hookText;
  const shortHook = firstHookSentence.length <= 28
    ? firstHookSentence
    : (firstHookSentence.slice(0, 28).replace(/\s+\S*$/, '').trim() || firstHookSentence.slice(0, 28).trim());
  const shortProdName = cleanName.length <= 22
    ? cleanName
    : (cleanName.slice(0, 22).replace(/\s+\S*$/, '').trim() || cleanName.slice(0, 22).trim());
  const shortsBaseTitle = shortHook
    ? `${shortHook} | 지오다노 ${shortProdName}`
    : `지오다노 ${cleanName}${price ? ` (${price})` : ''}`;
  const shortsTitle = `${shortsBaseTitle.slice(0, 62).trim()} #Shorts`;
  const shortsDescParts = [
    hookText || `지오다노 ${cleanName} 실착 룩북`,
    effectiveUrl
      ? `\n🛍 ${storeName} 구매 바로가기\n💬 구매 링크는 고정 댓글에서도 바로 확인하실 수 있어요!\n\n${effectiveUrl}\n`
      : `\n💬 구매 링크는 고정 댓글에서 확인하세요!\n🛍 네이버에서 "${storeName}${style ? ` ${style}` : ''}" 검색\n`,
    `\n[상품 정보 · ${storeName}]`,
    `• 상품명: 지오다노 ${cleanName}`,
    ...factBullets,
    pointLines.length ? '\n[핵심 포인트]\n' + pointLines.join('\n') : '',
    `\n${shortsTags}`,
  ].filter(v => v !== '');

  const searchHint = style ? `${storeName} ${style}` : `${storeName} ${cleanName}`;
  const shortsPinnedComment = [
    `🛍 ${storeName} 구매 바로가기 👇`,
    effectiveUrl ? effectiveUrl : `👉 채널 상단 링크에서 [${storeName}] 바로 보기`,
    '',
    `💡 링크 클릭이 안 될 땐? 네이버에서 "${searchHint}" 검색!`,
    `📌 지오다노 ${cleanName}${style ? ` (품번 ${style})` : ''}${price ? ` · ${price}` : ''}`,
    `🚚 주말·공휴일 출고 · 주 7일 배송 (백화점 정기휴무 제외)`,
  ].join('\n');

  // 3) 인스타 릴스 (첫 줄 훅 바로 아래 구매 안내·링크 최상단 배치 + 해시태그)
  const reelsCaptionParts = [
    hookText || `지오다노 ${cleanName} 실착 핏 확인해 보세요`,
    '',
    style
      ? `🛍 구매 방법: 프로필 링크 → 품번 [${style}] 검색!`
      : `🛍 구매 방법: 프로필 링크에서 [${storeName}] 바로 보기!`,
    effectiveUrl ? `👉 ${effectiveUrl}` : '',
    '',
    `지오다노 ${cleanName}${style ? ` (${style})` : ''}`,
    price ? `소비자가 ${price}${colorCount >= 2 ? ` · ${colorCount}컬러` : ''}` : (colorCount >= 2 ? `총 ${colorCount}가지 컬러 구성` : ''),
    pointLines.length ? '\n' + pointLines.join('\n') : '',
    material ? `소재: ${material}` : '',
    `• 댓글에 "링크" 남겨주시면 스토어 주소 안내해 드려요`,
    '',
    reelsTags,
  ].filter(v => v !== '');

  return {
    storeName,
    effectiveUrl,
    baseStoreUrl,
    storeSearchUrl,
    productId: naverProductId,
    usingProductUrl: Boolean(productUrl),
    priceDisplayMode: priceInfo.mode,
    clip: {
      platform: '네이버 클립',
      title: clipTitle,
      body: clipBodyParts.join('\n\n'),
      tags: clipTagsList,
      productUrl: effectiveUrl,
      productId: naverProductId,
      style,
      storeName,
      headline: cleanName,
      gender,
      uploadUrl: 'https://clipcreators.naver.com/web/upload',
      tip: naverProductId
        ? `상품번호(${naverProductId}) 확인됨! [정보 태그 → 쇼핑] 자동 연결 + 9:16 커버 썸네일 자동 적용.`
        : '개별 상품 URL을 붙여넣으면 [정보 태그 → 쇼핑]에 우리 매장 상품이 100% 정확히 자동 연결됩니다.',
    },
    shorts: {
      platform: '유튜브 쇼츠',
      title: shortsTitle,
      description: shortsDescParts.join('\n'),
      tags: youtubeSearchTags,
      tagsText: youtubeSearchTags.join(', '),
      categoryName: '노하우/스타일',
      pinnedComment: shortsPinnedComment,
      uploadUrl: 'https://studio.youtube.com/',
      tip: 'YouTube Studio에 제목·설명·검색 태그(10~14개)·카테고리(노하우/스타일)·아동용 아님까지 자동 입력됩니다.',
    },
    reels: {
      platform: '인스타 릴스',
      caption: reelsCaptionParts.join('\n'),
      storyLinkUrl: effectiveUrl,
      uploadUrl: 'https://www.instagram.com/',
      metaSuiteUrl: 'https://business.facebook.com/latest/composer',
      tip: '인스타 캡션 URL은 클릭되지 않으므로 프로필 링크에 스토어 주소를 고정해 두고, 스토리 공유 시 링크 스티커로 붙여주세요.',
    },
  };
}
