import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  buildShowhostScript,
  DEFAULT_SHOWHOST_SPEED,
  DEFAULT_SHOWHOST_VOICE,
  estimateLineTimings,
  getShowhostVoiceSpec,
  normalizeKoreanShoppingText,
  normalizeShowhostSpeed,
  SHOWHOST_VOICES,
} from '../lib/showhost-tts.mjs';
import {
  alignPhotoClipsToNarration,
  buildDynamicPhotoZoompanExpr,
  canSafelyUse25DParallax,
  createOriginalGarmentMacroCrop,
  pickDynamicPhotoTransition,
} from '../lib/photo-cinema-engine.mjs';

test('여성 쇼호스트 기본 설정은 안나 김(Eleven v4 Turbo) · 1.12x이며 7선 목록(ElevenLabs 2 + Gemini 5)을 제공한다', () => {
  assert.equal(DEFAULT_SHOWHOST_VOICE, 'AnnaKim');
  assert.equal(DEFAULT_SHOWHOST_SPEED, 1.12);
  assert.equal(SHOWHOST_VOICES.length, 7);
  const anna = getShowhostVoiceSpec('AnnaKim');
  assert.equal(anna.id, 'AnnaKim');
  assert.equal(anna.provider, 'elevenlabs');
  assert.equal(anna.elevenVoiceId, 'uyVNoMrnUku1dZyVEXwD');
  assert.equal(getShowhostVoiceSpec('Sora').provider, 'elevenlabs');
  assert.equal(getShowhostVoiceSpec('Aoede').provider, 'gemini');
  assert.equal(normalizeShowhostSpeed(1.12), 1.12);
  assert.equal(normalizeShowhostSpeed(99), 1.3);
});

test('쇼호스트 대본은 확인된 팩트만 사용하고 미확인 정보는 넣지 않는다', () => {
  const res = buildShowhostScript({
    headline: '남성 기모 스트레이트 팬츠',
    hookText: '겨울 바지 따뜻하면 둔해 보여서 고민이셨죠?',
    price: '59,800원',
    priceDisplayMode: 'consumer',
    sellingPoints: ['안감 기모로 보온성 우수', '깔끔한 일자 핏'],
    colors: [{name: '블랙'}, {name: '차콜'}, {name: '네이비'}],
  });
  assert.ok(res.lines.length >= 3 && res.lines.length <= 5);
  assert.match(res.fullText, /겨울 바지/);
  assert.match(res.fullText, /5만 9천 8백원/);
  assert.match(res.fullText, /세 가지 컬러/);
  assert.match(res.fullText, /동탄롯데 지오다노/);
  // 가격 숨김 모드에서는 가격이 포함되지 않아야 함
  const hiddenPrice = buildShowhostScript({
    headline: '라운드 니트',
    price: '49,800원',
    priceDisplayMode: 'hide',
    sellingPoints: [],
    colors: [],
  });
  assert.doesNotMatch(hiddenPrice.fullText, /4만|49,800/);
});

test('한국어 TTS 발음 정규화 및 문장 타임코드 추정이 정상 동작한다', () => {
  assert.match(normalizeKoreanShoppingText('GIORDANO 59,800원 100%'), /지오다노 5만 9천 8백원 백 퍼센트/);
  assert.equal(normalizeKoreanShoppingText('1가지 2가지 3가지 4가지 10가지 11가지 12가지 20가지'), '한 가지 두 가지 세 가지 네 가지 열 가지 열한 가지 열두 가지 스무 가지');
  assert.equal(normalizeKoreanShoppingText('다양한 2가지 컬러'), '다양한 두 가지 컬러');
  assert.equal(normalizeKoreanShoppingText('다양한 11가지 컬러와 12가지 색상'), '다양한 열한 가지 컬러와 열두 가지 색상');
  assert.equal(normalizeKoreanShoppingText('19,800원'), '만 9천 8백원');
  assert.equal(normalizeKoreanShoppingText('19800원'), '만 9천 8백원');
  assert.equal(normalizeKoreanShoppingText('1만 9천 8백원'), '만 9천 8백원');
  assert.equal(normalizeKoreanShoppingText('일만 구천 팔백원'), '만 구천 팔백원');
  assert.equal(normalizeKoreanShoppingText('11,100원'), '만 천 백원');
  assert.equal(normalizeKoreanShoppingText('119,000원'), '11만 9천원');
  const timings = estimateLineTimings(['첫 문장입니다.', '두 번째 핵심 설명입니다.', '마지막 확인해 보세요!'], 12.0, [
    {start: 3.1, end: 3.4, mid: 3.25, dur: 0.3},
    {start: 8.2, end: 8.6, mid: 8.4, dur: 0.4},
  ]);
  assert.equal(timings.length, 3);
  assert.equal(timings[0].startSec, 0);
  assert.equal(timings[2].endSec, 12);
  assert.ok(timings[0].endSec > 2 && timings[0].endSec < 5);
});

test('2.5D 패럴랙스 안전 가드: 매장 마네킨·저대비(흰옷+흰배경)는 차단하고 고대비 스튜디오 컷만 허용한다', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'giordano-25d-test-'));
  try {
    // 1) 고대비 스튜디오 컷 (밝은 배경 + 중앙 어두운 옷)
    const darkGarmentSvg = Buffer.from(
      '<svg width="600" height="800" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="800" fill="#f3f1ed"/><rect x="170" y="180" width="260" height="460" fill="#22252a"/></svg>'
    );
    const highContrastPath = path.join(tmpDir, 'studio-dark.jpg');
    await sharp(darkGarmentSvg).jpeg({quality: 95}).toFile(highContrastPath);

    const resHigh = await canSafelyUse25DParallax({kind: 'official', mediaType: 'image', filePath: highContrastPath});
    assert.equal(resHigh.safe, true);

    // 2) 매장 마네킨 컷은 배경 제거 절대 금지
    const resMannequin = await canSafelyUse25DParallax({kind: 'mannequin', mediaType: 'image', filePath: highContrastPath});
    assert.equal(resMannequin.safe, false);

    // 3) 흰옷 + 흰배경(저대비)은 안전 차단
    const whiteOnWhiteSvg = Buffer.from(
      '<svg width="600" height="800" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="800" fill="#f5f5f5"/><rect x="170" y="180" width="260" height="460" fill="#ececec"/></svg>'
    );
    const lowContrastPath = path.join(tmpDir, 'studio-white.jpg');
    await sharp(whiteOnWhiteSvg).jpeg({quality: 95}).toFile(lowContrastPath);

    const resLow = await canSafelyUse25DParallax({kind: 'official', mediaType: 'image', filePath: lowContrastPath});
    assert.equal(resLow.safe, false);

    // 4) 원본 고해상도 매크로 디테일 크롭 검증
    const macroOut = path.join(tmpDir, 'macro.jpg');
    const macroAsset = await createOriginalGarmentMacroCrop({id: 'a1', kind: 'official', mediaType: 'image', filePath: highContrastPath}, macroOut, 'top');
    assert.ok(macroAsset?.isMacroDetail);
    assert.ok(fs.existsSync(macroOut));
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('역동 사진 시네마 무빙·컬러 와이프 전환·음성 타임라인 동기화가 정상 동작한다', () => {
  const expr0 = buildDynamicPhotoZoompanExpr(0, 60, 'top', false);
  const exprMacro = buildDynamicPhotoZoompanExpr(1, 60, 'bottom', true);
  assert.match(expr0.z, /0\.26/);
  assert.match(exprMacro.z, /0\.18/);

  const tColorChange = pickDynamicPhotoTransition({asset: {colorName: '블랙'}}, {asset: {colorName: '네이비'}}, 0, false);
  assert.equal(tColorChange, 'dissolve');
  const tEnding = pickDynamicPhotoTransition({asset: {colorName: '블랙'}}, {asset: {colorName: '네이비'}}, 1, true);
  assert.equal(tEnding, 'fade');

  const aligned = alignPhotoClipsToNarration(
    [{asset: {id: '1'}}, {asset: {id: '2'}}, {asset: {id: '3'}}, {asset: {id: '4', kind: 'split-showcase'}}],
    13.5,
    2.5,
    0.3
  );
  assert.equal(aligned.length, 4);
  assert.ok(aligned.every(c => c.duration >= 1.35 && c.duration <= 3.5));
});

import {buildVids8sStylePrompt, DEFAULT_VIDS_DURATION_SEC} from '../lib/vids-ego.mjs';
import {buildAutoClipPlan, buildSmartDetailCallouts} from '../lib/video-renderer.mjs';

test('Google Vids 10초 스타일 프롬프트는 의류 구분별 움직임과 원본 보존 원칙을 포함한다', () => {
  assert.equal(DEFAULT_VIDS_DURATION_SEC, 10);
  const pTop = buildVids8sStylePrompt({facts: {headline: '캐시미어 니트'}, garmentCategory: 'top'});
  const pBot = buildVids8sStylePrompt({facts: {headline: '와이드 슬랙스'}, garmentCategory: 'bottom'});
  assert.match(pTop, /10-second/i);
  assert.match(pTop, /strictly preserve 100% of the exact original garment/i);
  assert.match(pBot, /FULL TROUSER VIEW/i);
});

test('10초 Vids 3토막 교차편집(Intercut) 타임라인: 영상 3분할 + 착장 사진 교차 배치 및 2토막 자동 분기', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'giordano-vids10s-'));
  try {
    const fakeVid = path.join(tmpDir, 'vids10s.mp4');
    const fakeImg1 = path.join(tmpDir, 'a1.jpg');
    const fakeImg2 = path.join(tmpDir, 'a2.jpg');
    const fakeImg3 = path.join(tmpDir, 'a3.jpg');
    for (const f of [fakeVid, fakeImg1, fakeImg2, fakeImg3]) fs.writeFileSync(f, 'x');

    // 사진 3장 + 10초 Vids -> 3토막 교차편집
    const plan3 = buildAutoClipPlan(
      [
        {id: 'i1', kind: 'official', mediaType: 'image', filePath: fakeImg1, enabled: true},
        {id: 'v1', kind: 'vids', mediaType: 'video', filePath: fakeVid, sourceDurationSec: 10, durationSec: 10, preferredSpeed: 1.0, enabled: true},
        {id: 'i2', kind: 'mannequin', mediaType: 'image', filePath: fakeImg2, enabled: true},
        {id: 'i3', kind: 'official', mediaType: 'image', filePath: fakeImg3, enabled: true},
      ],
      {targetDurationSec: 22.0, videoSpeed: 1.3, includeEnding: true, includeSplitShowcase: true}
    );
    const vidsChunks3 = plan3.clips.filter(c => c.asset.kind === 'vids');
    assert.equal(vidsChunks3.length, 3, '사진 3장 + 10초 영상은 3토막으로 분할되어야 합니다');
    assert.deepEqual(plan3.clips.map(c => c.asset.kind), ['vids', 'mannequin', 'vids', 'official', 'vids', 'official']);
    assert.equal(vidsChunks3[0].start, 0);
    assert.ok(vidsChunks3[1].start > 2.5 && vidsChunks3[2].start > 5.5);
    const sumDur3 = Number(vidsChunks3.reduce((a, c) => a + c.duration, 0).toFixed(2));
    assert.equal(sumDur3, 10);
    assert.ok(plan3.totalSec >= 18 && plan3.totalSec <= 25);

    // 사진 2장 + 10초 Vids -> 2토막 교차편집
    const plan2 = buildAutoClipPlan(
      [
        {id: 'v1', kind: 'vids', mediaType: 'video', filePath: fakeVid, sourceDurationSec: 10, durationSec: 10, preferredSpeed: 1.0, enabled: true},
        {id: 'i2', kind: 'mannequin', mediaType: 'image', filePath: fakeImg2, enabled: true},
        {id: 'i3', kind: 'official', mediaType: 'image', filePath: fakeImg3, enabled: true},
      ],
      {targetDurationSec: 22.0, includeEnding: true}
    );
    const vidsChunks2 = plan2.clips.filter(c => c.asset.kind === 'vids');
    assert.equal(vidsChunks2.length, 2, '사진 2장 + 10초 영상은 2토막으로 분할되어야 합니다');
    assert.deepEqual(plan2.clips.map(c => c.asset.kind), ['vids', 'mannequin', 'vids', 'official']);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

import {
  hasLegacyScriptDefect,
  purifyShoppingTerms,
  SEVEN_DAY_SHIPPING_CTA,
  validateScriptAgainstFacts,
} from '../lib/showhost-tts.mjs';
import {
  DEAL_MOTION_STYLE_ID,
  recommendMotionStylePool,
  REGULAR_MOTION_STYLE_IDS,
  resolveMotionStyle,
} from '../lib/motion-graphics.mjs';

test('어휘 순화 규칙: 터틀넥·밴딩·스판·실루엣·레이어드는 유지하고 브러시드·스트레이트·립·텍스처는 순화한다', () => {
  const out = purifyShoppingTerms('브러시드 스트레이트 핏 터틀넥 밴딩 스판 실루엣 레이어드 립 원단 텍스처');
  assert.match(out, /안쪽 기모/);
  assert.match(out, /일자 핏/);
  assert.match(out, /터틀넥/);
  assert.match(out, /밴딩/);
  assert.match(out, /스판/);
  assert.match(out, /실루엣/);
  assert.match(out, /레이어드/);
  assert.match(out, /골지 원단/);
  assert.match(out, /촉감/);
  assert.equal(purifyShoppingTerms('안감 기모에 허리 스트링까지.'), '안감 기모에 허리 끈까지.');
  assert.doesNotMatch(purifyShoppingTerms('허리 스트링 디테일과 허리 스트링'), /허리\s+허리/);
});

test('116955 장문 개조식 소구점에서도 중복·비문(허리 허리, 따뜻하고까지) 없이 간결한 대본이 생성된다', () => {
  const res = buildShowhostScript({
    headline: '기모 테리 스트레이트 트레이닝 팬츠',
    hookText: '추운 날 편한 트레이닝 팬츠 찾고 있다면? 안감 기모에 허리 스트링까지.',
    price: '34,800원',
    priceDisplayMode: 'consumer',
    sellingPoints: [
      '스트레이트 핏 다리 라인을 따라 일자로 자연스럽게 떨어지는 스트레이트 핏',
      '허리 밴드와 스트링 디테일 체형에 맞게 사이즈 조절 가능, 장시간 착용에도 편안한 착용감',
      '부담 없이 가볍게 착용 가능 원단 안쪽에 기모 가공을 더해 부드러운 촉감과 따뜻하고 포근한 착용감',
    ],
    colors: [{name: '블랙'}, {name: '다크그레이'}, {name: '미드헤더그레이'}, {name: '라이트헤더그레이'}],
  });
  assert.doesNotMatch(res.fullText, /허리\s+허리/);
  assert.doesNotMatch(res.fullText, /따뜻하고까지|하고까지|더해까지|자연스럽게로/);
  assert.ok(res.fullText.length <= 230, `로컬 대본이 너무 깁니다: ${res.fullText.length}자`);
  assert.equal(hasLegacyScriptDefect('안감 기모에 허리 허리 끈까지.'), true);
  assert.equal(hasLegacyScriptDefect('부드러운 촉감과 따뜻하고까지 챙겼어요.'), true);
  assert.equal(hasLegacyScriptDefect('신축성과 자연스러운과 코듀로이 소재의 부드럽고 따뜻한까지 편안하게 챙겼어요.'), true);
  assert.equal(hasLegacyScriptDefect(res.fullText), false);

  // 116930 실전 비문 재발 방지 검증 (관형사형 어미 + 조사 중복 차단)
  const res116930 = buildShowhostScript({
    headline: '코듀로이 본딩 후리스 와이드 이지 팬츠',
    priceDisplayMode: 'hide',
    sellingPoints: [
      '14골 코듀로이와 이면 신축성',
      '신축성과 자연스러운 실루엣이 돋보이는 와이드 핏',
      '코듀로이 소재의 부드럽고 따뜻한 후리스 본딩 안감',
    ],
    colors: [{name: '블랙'}, {name: '브라운'}, {name: '아이보리'}, {name: '카키'}],
  });
  assert.equal(hasLegacyScriptDefect(res116930.fullText), false);
  assert.doesNotMatch(res116930.fullText, /자연스러운과|따뜻한까지/);
});

test('사계절 전 상품 디테일 콜아웃(buildSmartDetailCallouts): 확인된 팩트만 사용해 시즌별 라벨을 자동 생성한다', () => {
  // 1) 겨울 코듀로이 + 후리스 기모
  const winter = buildSmartDetailCallouts({
    headline: '코듀로이 본딩 후리스 와이드 이지 팬츠',
    material: '레이온 60%, 폴리에스터 37%',
  });
  assert.equal(winter.length, 2);
  assert.equal(winter[0].tag, 'OUTER FABRIC');
  assert.equal(winter[1].tag, 'WARM LINING');

  // 2) 여름 린넨 + 허리 밴딩 (기모/보온 문구 0% 혼입 검증)
  const summer = buildSmartDetailCallouts({
    headline: '린넨 블렌드 이지 와이드 팬츠',
    material: '린넨 55%, 면 45%',
    sellingPoints: ['허리 밴딩과 끈 조절로 편안한 착용감'],
  });
  assert.equal(summer.length, 2);
  assert.equal(summer[0].tag, 'COOL FABRIC');
  assert.equal(summer[1].tag, 'WAIST DETAIL');
  assert.doesNotMatch(JSON.stringify(summer), /기모|후리스|보온/);

  // 3) 봄·가을 옥스포드 셔츠 + 신축성 스판
  const spring = buildSmartDetailCallouts({
    headline: '옥스포드 스판 레귤러 셔츠',
    material: '면 98%, 폴리우레탄 2%',
  });
  assert.equal(spring.length, 2);
  assert.equal(spring[0].tag, 'OXFORD WEAVE');
  assert.equal(spring[1].tag, 'STRETCH FIT');
});

test('주 7일 배송 변주 3 CTA 및 사후 팩트 가드가 정상 동작한다', () => {
  const sOn = buildShowhostScript({headline: '터틀넥', colors: [{name: '블랙'}, {name: '화이트'}]}, {includeSevenDayShipping: true});
  assert.ok(sOn.fullText.includes('주말에도 공휴일에도 출고되는 주 7일 배송'));
  assert.ok(sOn.fullText.includes('다양한 두 가지 컬러'));
  assert.equal(SEVEN_DAY_SHIPPING_CTA.includes('주 7일 배송'), true);

  const badCheck = validateScriptAgainstFacts(['따뜻한 안쪽 기모 원단입니다. 아주 편안하게 오래 입으실 수 있는 기본 티셔츠예요.'], {headline: '면 반팔 티셔츠', material: '면 100%'});
  assert.equal(badCheck.ok, false);
});

test('6종 모션그래픽 자동 배정: 행사 상품은 special-deal 전용, 일반 상품은 5종 직전 제외 랜덤', () => {
  assert.equal(REGULAR_MOTION_STYLE_IDS.length, 5);
  const saleRes = resolveMotionStyle({
    requestedStyle: 'auto-random',
    facts: {priceDisplayMode: 'sale', salePrice: '39,800원'},
    lastRandomStyle: 'editorial-mag',
  });
  assert.equal(saleRes.styleId, DEAL_MOTION_STYLE_ID);

  for (let i = 0; i < 10; i++) {
    const regRes = resolveMotionStyle({
      requestedStyle: 'auto-random',
      facts: {priceDisplayMode: 'consumer', price: '49,800원'},
      lastRandomStyle: 'editorial-mag',
    });
    assert.ok(REGULAR_MOTION_STYLE_IDS.includes(regRes.styleId));
    assert.notEqual(regRes.styleId, 'editorial-mag');
  }

  // 상품 분위기별 스마트 자동 매칭 검증
  assert.deepEqual(recommendMotionStylePool({headline: '캐시미어 블렌드 코트'}).pool, ['luxury-serif', 'minimal-atelier']);
  assert.deepEqual(recommendMotionStylePool({headline: '기모 헤비웨이트 후드티'}).pool, ['active-pop', 'film-studio']);
  assert.deepEqual(recommendMotionStylePool({headline: '코듀로이 본딩 후리스 와이드 팬츠'}).pool, ['editorial-mag', 'film-studio']);
  assert.deepEqual(recommendMotionStylePool({headline: '옥스포드 레귤러 셔츠'}).pool, ['minimal-atelier', 'editorial-mag']);
  const smartCoat = resolveMotionStyle({
    requestedStyle: 'auto-random',
    facts: {headline: '울 캐시미어 슬랙스', priceDisplayMode: 'hide'},
    lastRandomStyle: 'minimal-atelier',
  });
  assert.equal(smartCoat.styleId, 'luxury-serif');
});

test('교차편집 확정 우선순위: Vids 3토막 사이에 매장 실물 사진 최우선 배치 + 막판 공식 메인 모델 착용 컷', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'giordano-4act-'));
  try {
    const fVid = path.join(tmpDir, 'v.mp4');
    const fOff1 = path.join(tmpDir, 'o1.jpg');
    const fOff2 = path.join(tmpDir, 'o2.jpg');
    const fMan1 = path.join(tmpDir, 'm1.jpg');
    const fMan2 = path.join(tmpDir, 'm2.jpg');
    for (const f of [fVid, fOff1, fOff2, fMan1, fMan2]) fs.writeFileSync(f, 'x');

    const plan = buildAutoClipPlan(
      [
        {id: 'o1', kind: 'official', mediaType: 'image', filePath: fOff1, enabled: true},
        {id: 'o2', kind: 'official', mediaType: 'image', filePath: fOff2, enabled: true},
        {id: 'v1', kind: 'vids', mediaType: 'video', filePath: fVid, sourceDurationSec: 10, durationSec: 10, preferredSpeed: 1.0, enabled: true},
        {id: 'm1', kind: 'mannequin', mediaType: 'image', filePath: fMan1, enabled: true},
        {id: 'm2', kind: 'mannequin', mediaType: 'image', filePath: fMan2, enabled: true},
      ],
      {targetDurationSec: 25.0, includeEnding: true}
    );
    const kinds = plan.clips.map(c => c.asset.kind);
    assert.deepEqual(kinds, ['vids', 'mannequin', 'vids', 'mannequin', 'vids', 'official', 'official']);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

import {resolveVidsMotionPreset, VIDS_MOTION_PRESETS} from '../lib/vids-ego.mjs';
import {ALL_SFX_IDS, buildRandomSfxCuePlan, generateSfxWav} from '../lib/sfx-synth.mjs';

test('Google Vids 8초 구도 프리셋: 의류 구분별 6종(총 18종) 제공 및 직전 구도 제외 랜덤 선택', () => {
  assert.equal(VIDS_MOTION_PRESETS.top.length, 6);
  assert.equal(VIDS_MOTION_PRESETS.outer.length, 6);
  assert.equal(VIDS_MOTION_PRESETS.bottom.length, 6);
  for (let i = 0; i < 10; i++) {
    const picked = resolveVidsMotionPreset({
      garmentCategory: 'bottom',
      requestedPreset: 'auto-random',
      lastRandomPreset: 'bottom-runway-walk',
    });
    assert.equal(picked.category, 'bottom');
    assert.notEqual(picked.id, 'bottom-runway-walk');
  }
});

test('저작권 무료 9종 효과음(SFX) WAV 합성 및 직전 사용 제외 랜덤 큐 배정 검증', async () => {
  assert.ok(ALL_SFX_IDS.length >= 9);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'giordano-sfx-'));
  try {
    for (const id of ALL_SFX_IDS) {
      const outPath = path.join(tmpDir, `${id}.wav`);
      await generateSfxWav(id, outPath);
      assert.ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 4000, `${id} WAV 생성 실패`);
    }
    const plan = buildRandomSfxCuePlan({
      clipWindows: [{start: 0}, {start: 7.7}, {start: 11.2}, {start: 15.0}],
      clips: [{asset: {kind: 'vids'}}, {asset: {kind: 'mannequin'}}, {asset: {kind: 'mannequin'}}, {asset: {kind: 'official'}}],
      contentEndSec: 19.5,
      includeEnding: true,
      lastUsedSfxIds: ['glass-chime', 'camera-shutter'],
    });
    assert.ok(plan.cues.length >= 4);
    assert.ok(plan.usedSfxIds.length >= 4);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

import {
  applyInlineKeywordHighlightHtml,
  BBC_COLOR_PALETTES,
  DEAL_BBC_PALETTE_ID,
  REGULAR_BBC_PALETTE_IDS,
  resolveBbcColorPalette,
} from '../lib/motion-graphics.mjs';
import {
  buildNarrationSyncedCaptions,
  cleanCaptionProductName,
  cleanCaptionSellingPoint,
  createMultiColorSplitCanvas,
  formatWonPriceDisplay,
  replaceKoreanSpokenPricesWithWon,
  resolveEffectivePriceInfo,
  splitLineIntoShortChunks,
} from '../lib/video-renderer.mjs';

test('화면 자막 가격 포맷(19800→19,800원) 및 [모델명]/(실루엣)/(원단)/텍스처 자동 정리 검증', () => {
  assert.equal(formatWonPriceDisplay('19800'), '19,800원');
  assert.equal(formatWonPriceDisplay('19,800'), '19,800원');
  assert.equal(formatWonPriceDisplay('19800원'), '19,800원');
  assert.equal(formatWonPriceDisplay('59,800원'), '59,800원');
  assert.equal(resolveEffectivePriceInfo({price: '19800', priceDisplayMode: 'consumer'}).displayText, '19,800원');

  assert.equal(cleanCaptionProductName('[박현지] 웜 립 터틀넥 긴팔티'), '웜 립 터틀넥 긴팔티');
  assert.equal(
    cleanCaptionSellingPoint('(원단) 레이온 스판 립 원단으로 부드러운 텍스처와 톡톡한 두께감'),
    '레이온 스판 골지 원단으로 부드러운 촉감과 톡톡한 두께감'
  );
  assert.equal(
    cleanCaptionSellingPoint('(실루엣) 몸에 자연스럽게 밀착되는 슬림한 실루엣'),
    '몸에 자연스럽게 밀착되는 슬림한 실루엣'
  );
});

test('[방식 A + 인사이드온 42화] 16~20자 여유 어절 분절 · 핵심 키워드 자동 하이라이트 · 겹침 0% 검증', () => {
  // 순한글 가격 자동 치환 및 '주 7일 배송' 비분리 묶음 보호 검증
  assert.equal(replaceKoreanSpokenPricesWithWon('다양한 열한 가지 컬러와 만 구천 삼백원의 합리적인 가격'), '다양한 열한 가지 컬러와 19,300원의 합리적인 가격');
  assert.equal(replaceKoreanSpokenPricesWithWon('정가 삼만 사천 팔백원입니다.'), '정가 34,800원입니다.');
  assert.equal(replaceKoreanSpokenPricesWithWon('지금 십이만 구천원'), '지금 129,000원');

  const chunks = splitLineIntoShortChunks('주말에도 공휴일에도 출고되는 주 7일 배송, 동탄롯데 지오다노에서 지금 확인해 보세요!', 19);
  assert.ok(chunks.length >= 2 && chunks.length <= 4);
  assert.ok(chunks.some(c => c.includes('주 7일 배송')), '주 7일 배송 구문은 절대 중간에 끊기면 안 됨: ' + JSON.stringify(chunks));
  assert.ok(chunks.every(c => c.length <= 28));

  const hl1 = applyInlineKeywordHighlightHtml('정가 19,800원입니다', 0);
  assert.ok(hl1.includes('<span class="bbc-hl bbc-hl-accent">19,800원</span>'));
  const hl2 = applyInlineKeywordHighlightHtml('지금 보시는 매장 실물', 1);
  assert.ok(hl2.includes('<span class="bbc-hl bbc-hl-secondary">매장 실물</span>'));
  const hl3 = applyInlineKeywordHighlightHtml('안쪽 기모 원단으로', 0);
  assert.ok(hl3.includes('<span class="bbc-hl bbc-hl-primary">안쪽 기모</span>'));
  const hlPlain = applyInlineKeywordHighlightHtml('부드럽게 풀리는데', 2);
  assert.equal(hlPlain, '부드럽게 풀리는데');

  const synced = buildNarrationSyncedCaptions({
    lineTimings: [
      {index: 0, text: '두꺼운 옷은 둔하고 얇으면 춥다면 이거 보세요!', startSec: 0, endSec: 3.8},
      {index: 1, text: '지금 움직이는 실루엣 보세요. 슬림하게 착 감기는 핏이에요.', startSec: 3.8, endSec: 8.1},
      {index: 2, text: '지금 보시는 매장 실물 그대로 부드러운 촉감이 살아 있어요.', startSec: 8.1, endSec: 13.4},
      {index: 3, text: '다양한 다섯 가지 컬러, 정가 만 9천 8백원입니다.', startSec: 13.4, endSec: 18.2},
      {index: 4, text: '주말에도 공휴일에도 출고되는 주 7일 배송, 동탄롯데 지오다노에서 지금 확인해 보세요!', startSec: 18.2, endSec: 22.8},
    ],
    clips: [
      {asset: {kind: 'vids'}},
      {asset: {kind: 'mannequin'}},
      {asset: {kind: 'official'}},
      {asset: {kind: 'split-showcase'}},
    ],
    clipGlobalWindows: [
      {start: 0, duration: 8.0},
      {start: 7.7, duration: 5.5},
      {start: 12.9, duration: 4.5},
      {start: 17.1, duration: 4.4},
    ],
    facts: {
      style: '326921',
      headline: '[박현지] 웜 립 터틀넥 긴팔티',
      price: '19800',
      priceDisplayMode: 'consumer',
      colors: [{name: '화이트'}, {name: '블랙'}, {name: '그레이지'}, {name: '그린'}, {name: '블루'}],
    },
    contentEndSec: 21.5,
    audioDelaySec: 0.16,
    includeSevenDayShipping: true,
  });

  assert.ok(synced.length >= 6 && synced.length <= 13, `16~20자 여유 분절로 6~13개 토막이 나와야 함 (실제 ${synced.length})`);
  assert.ok(synced.every(c => c.bbcHighlight === true && Boolean(c.matchText)));
  assert.equal(synced[0].badge, '');
  assert.equal(synced[0].subText, '');
  assert.ok(!synced.some(c => /품번|8초 실착/.test(c.badge)), '품번/8초 실착 배지는 표시하지 않아야 함');
  assert.ok(synced.some(c => c.badge === '동탄롯데 매장 실물'));
  assert.ok(synced.some(c => c.badge === '다섯 가지 컬러 · 19,800원' && c.renderColorRow === true));
  assert.ok(synced.some(c => c.mainText.includes('19,800원')), '화면 자막에 19,800원이 포함되어야 함');
  assert.ok(synced[synced.length - 1].endSec <= 21.35, '엔딩 카드 진입 직전 본편 자막이 완전히 종료되어야 함');
  for (let i = 0; i < synced.length - 1; i++) {
    assert.ok(synced[i].endSec < synced[i + 1].startSec, `자막 ${i}와 ${i + 1}이 서로 겹치면 안 됩니다`);
  }
});

test('1줄 하이라이트 자막 10종 멀티 컬러 팔레트(일반 9종 직전 제외 랜덤 · 행사 10번 전용) 검증', () => {
  assert.equal(Object.keys(BBC_COLOR_PALETTES).length, 10);
  assert.equal(REGULAR_BBC_PALETTE_IDS.length, 9);
  for (const p of Object.values(BBC_COLOR_PALETTES)) {
    assert.ok(p.primary?.bg && p.secondary?.bg && p.accent?.bg, `${p.id}에 3색 조화 팔레트가 있어야 함`);
  }
  const deal = resolveBbcColorPalette({
    requestedPalette: 'auto-random',
    facts: {priceDisplayMode: 'sale', salePrice: '29,800원'},
  });
  assert.equal(deal.paletteId, DEAL_BBC_PALETTE_ID);
  assert.equal(deal.isDeal, true);

  for (let i = 0; i < 15; i++) {
    const reg = resolveBbcColorPalette({
      requestedPalette: 'auto-random',
      facts: {priceDisplayMode: 'consumer', price: '34,800원'},
      lastRandomPalette: 'emerald-gold-coral',
    });
    assert.equal(reg.isDeal, false);
    assert.notEqual(reg.paletteId, 'emerald-gold-coral');
  }
});

test('멀티 컬러 자동 분할 콜라주: 한 화면 최대 4분할(2x2) 상한 보장 검증', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'giordano-split4-'));
  try {
    const colors = [
      {name: '블랙', hex: '#1a1a1a'},
      {name: '화이트', hex: '#f4f4f4'},
      {name: '네이비', hex: '#1e2c4a'},
      {name: '차콜', hex: '#4a4e54'},
      {name: '딥바이올렛', hex: '#4b2a5a'},
      {name: '베이지', hex: '#d8c5aa'},
      {name: '카키', hex: '#5c664a'},
      {name: '버건디', hex: '#6e2330'},
    ];
    const assets = [];
    for (let i = 0; i < colors.length; i++) {
      const fp = path.join(tmpDir, `c${i}.jpg`);
      await sharp({create: {width: 400, height: 600, channels: 3, background: colors[i].hex}})
        .jpeg({quality: 90})
        .toFile(fp);
      assets.push({id: `c${i}`, filePath: fp, colorTag: `t${i}`, colorName: colors[i].name, garmentHex: colors[i].hex});
    }
    const out1 = path.join(tmpDir, 'split4_p1.jpg');
    const out2 = path.join(tmpDir, 'split4_p2.jpg');
    const res1 = await createMultiColorSplitCanvas(assets.slice(0, 4), out1, 'shoppinglive-safe', 'top');
    const res2 = await createMultiColorSplitCanvas(assets.slice(4, 8), out2, 'shoppinglive-safe', 'top');
    assert.equal(res1.count, 4);
    assert.equal(res2.count, 4);
    assert.ok(fs.existsSync(out1) && fs.existsSync(out2));
    // 8장을 한 번에 넣어도 한 화면 최대 4분할(2x2)을 넘지 않아야 함
    const outCap = path.join(tmpDir, 'split4_cap.jpg');
    const resCap = await createMultiColorSplitCanvas(assets, outCap, 'shoppinglive-safe', 'top');
    assert.equal(resCap.count, 4);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
