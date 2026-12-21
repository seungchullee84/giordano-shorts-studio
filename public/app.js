const $ = (id) => document.getElementById(id);

let appState = null;
let selectedAssetId = null;
let previewOverride = null; // { type: 'video'|'image', url, title, isCutout }
let pollTimer = null;
let toastTimer = null;

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body && !(options.body instanceof ArrayBuffer) && !(options.body instanceof Blob)
      ? {'Content-Type': 'application/json'}
      : undefined,
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

function kindLabel(kind) {
  if (kind === 'flow') return 'Flow AI';
  if (kind === 'mannequin') return '마네킨 원본';
  if (kind === 'video') return '내 동영상';
  return '공식몰';
}

function renderEnv(env) {
  const wrap = $('envPills') || document.createElement('div');
  const items = [
    {label: 'FFmpeg', ok: env.ffmpeg},
    {label: 'Chrome', ok: env.chrome},
    {label: '등록기 연동', ok: env.registrarLinked},
    {label: '사진폴더', ok: env.photoFolderLinked},
  ];
  wrap.innerHTML = items.map(it =>
    `<span class="env-chip ${it.ok ? 'ok' : ''}">${it.ok ? '●' : '○'} ${it.label}</span>`
  ).join('');
}

function renderRecentStyles(list) {
  const wrap = $('recentStylesWrap');
  const container = $('recentStyleChips');
  if (!list || !list.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  container.innerHTML = '';
  for (const item of list.slice(0, 8)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'style-chip';
    btn.textContent = `${item.style} · ${String(item.name || '').slice(0, 14)}`;
    btn.addEventListener('click', () => {
      $('styleInput').value = item.style;
      loadProduct();
    });
    container.appendChild(btn);
  }
}

function renderFlowModels(models, currentId) {
  const sel = $('flowModelSelect');
  if (!sel || !models) return;
  if (sel.options.length !== models.length) {
    sel.innerHTML = models.map(m => `<option value="${m.id}">${m.label}</option>`).join('');
  }
  sel.value = currentId;
}

let selectedPresetCategory = null;
let lastSyncedGarmentGroup = null;

function renderFlowPresets(presets, currentPresetId) {
  const wrap = $('flowPresetButtons');
  const tabsWrap = $('presetCatTabs');
  if (!wrap || !presets) return;

  const resolvedCat = appState?.flow?.resolvedCategory || 'top';
  const desiredGroup = resolvedCat === 'bottom' ? '👖 하의' : '👕 상의·아우터';
  if (!selectedPresetCategory || lastSyncedGarmentGroup !== desiredGroup) {
    selectedPresetCategory = desiredGroup;
    lastSyncedGarmentGroup = desiredGroup;
  }

  const categories = [...new Set(presets.map(p => p.category).filter(Boolean)), '전체'];
  if (tabsWrap) {
    tabsWrap.innerHTML = '';
    for (const cat of categories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-cat-btn ${cat === selectedPresetCategory ? 'active' : ''}`;
      const count = cat === '전체' ? presets.length : presets.filter(p => p.category === cat).length;
      btn.textContent = `${cat} ${count}`;
      btn.addEventListener('click', () => {
        selectedPresetCategory = cat;
        renderFlowPresets(appState.flowPresets, appState.flow.presetId);
      });
      tabsWrap.appendChild(btn);
    }
  }

  const filtered = selectedPresetCategory === '전체'
    ? presets
    : presets.filter(p => p.category === selectedPresetCategory);

  wrap.innerHTML = '';
  for (const preset of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `preset-pill-btn ${preset.id === currentPresetId ? 'active' : ''}`;
    btn.textContent = preset.label;
    btn.addEventListener('click', async () => {
      try {
        appState = await api('/api/facts/update', {
          method: 'POST',
          body: JSON.stringify({
            flow: {
              modelId: $('flowModelSelect')?.value || appState?.flow?.modelId || 'omni-1.2-flash-1080p',
              garmentCategory: $('flowGarmentCategorySelect')?.value || 'auto',
              durationSec: Number($('flowDurationSelect')?.value || 12),
              presetId: preset.id,
              customDirection: $('flowCustomDirection')?.value ?? (appState?.flow?.customDirection || ''),
            },
          }),
        });
        renderFactsAndOptions();
        showToast(`연출 프리셋 적용됨: ${preset.label}`);
      } catch (err) {
        showToast(err.message);
      }
    });
    wrap.appendChild(btn);
  }
}

function renderFilmStrip(assets) {
  const wrap = $('filmStrip');
  const enabledCount = (assets || []).filter(a => a.enabled !== false).length;
  const countEl = $('assetCountLabel');
  if (countEl) countEl.textContent = `총 ${(assets || []).length}개 (사용 ${enabledCount}개)`;

  if (!assets || !assets.length) {
    wrap.innerHTML = `<div class="empty-stage-note">품번을 불러오거나 매장 마네킨 샷 · 동영상을 올려두면 이곳에 필름 컷이 차곡차곡 쌓입니다.</div>`;
    return;
  }
  wrap.innerHTML = '';
  assets.forEach((asset, idx) => {
    const isHero = asset.mediaType === 'image' && appState?.flow?.heroAssetId === asset.id;
    const isHero2 = asset.mediaType === 'image' && appState?.flow?.secondaryHeroAssetId === asset.id;

    const card = document.createElement('div');
    card.className = `asset-card ${asset.id === selectedAssetId ? 'selected' : ''} ${asset.enabled === false ? 'disabled' : ''} ${isHero ? 'is-start' : ''} ${isHero2 ? 'is-end' : ''}`;

    const thumbHtml = asset.mediaType === 'video'
      ? `<video src="${asset.url}" muted playsinline preload="metadata"></video>`
      : `<img src="${asset.url}" alt="${asset.label}">`;

    const ribbonHtml = isHero
      ? `<span class="asset-role-ribbon start">10초 영상 선택됨</span>`
      : (asset.kind === 'vids'
        ? `<span class="asset-role-ribbon flow">10초 Vids</span>`
        : (asset.kind === 'flow' ? `<span class="asset-role-ribbon flow">AI 영상</span>` : ''));

    card.innerHTML = `
      <div class="asset-thumb-box">
        ${thumbHtml}
        ${ribbonHtml}
        <button type="button" class="asset-del-float del-asset" title="삭제">✕</button>
      </div>
      <div class="asset-body">
        <div class="asset-name" title="${asset.label}">${idx + 1}. ${asset.label}</div>
        ${asset.mediaType === 'video' ? `
          <div class="trim-row">
            <label>시작<input type="number" class="trim-start" min="0" step="0.5" value="${asset.trimStart ?? 0}"></label>
            <label>끝<input type="number" class="trim-end" min="0.5" step="0.5" value="${asset.trimEnd ?? ''}" placeholder="전체"></label>
          </div>
        ` : ''}
        ${asset.mediaType === 'image' ? `
          <div class="frame-role-single" role="group" aria-label="10초 영상 사진 선택">
            <button type="button" class="role-seg-btn hero-pin ${isHero ? 'start-on' : ''}" title="이 사진 1장을 10초 영상 재료로 선택">${isHero ? '✓ 이 사진으로 영상 생성' : '이 사진 선택'}</button>
          </div>
        ` : ''}
        <div class="asset-util-row">
          <button type="button" class="mini-btn toggle-enable ${asset.enabled !== false ? 'active' : ''}">${asset.enabled === false ? '제외' : '사용'}</button>
          <button type="button" class="mini-btn icon-only move-left" title="앞으로" ${idx === 0 ? 'disabled' : ''}>◀</button>
          <button type="button" class="mini-btn icon-only move-right" title="뒤로" ${idx === assets.length - 1 ? 'disabled' : ''}>▶</button>
        </div>
      </div>
    `;

    card.querySelector('.asset-thumb-box').addEventListener('click', (e) => {
      if (e.target.closest('.del-asset')) return;
      selectedAssetId = asset.id;
      previewOverride = null;
      renderAll();
    });

    card.querySelector('.hero-pin')?.addEventListener('click', async () => {
      try {
        selectedAssetId = asset.id;
        previewOverride = null;
        appState = await api('/api/assets/update', {
          method: 'POST',
          body: JSON.stringify({action: 'set-hero', id: asset.id}),
        });
        renderAll();
        showToast(`10초 영상 사진으로 선택: ${asset.label}`);
      } catch (err) {
        showToast(err.message);
      }
    });

    card.querySelector('.hero-pin-2')?.addEventListener('click', async () => {
      try {
        const wasSelected = appState?.flow?.secondaryHeroAssetId === asset.id;
        selectedAssetId = asset.id;
        previewOverride = null;
        appState = await api('/api/assets/update', {
          method: 'POST',
          body: JSON.stringify({action: 'set-hero-2', id: asset.id}),
        });
        renderAll();
        showToast(wasSelected ? '종료 프레임 해제 (1장 단독 모드)' : `종료 프레임 지정: ${asset.label}`);
      } catch (err) {
        showToast(err.message);
      }
    });

    card.querySelector('.move-left')?.addEventListener('click', () => reorderAsset(idx, idx - 1));
    card.querySelector('.move-right')?.addEventListener('click', () => reorderAsset(idx, idx + 1));
    card.querySelector('.toggle-enable')?.addEventListener('click', () => updateAsset(asset.id, {enabled: asset.enabled === false}));
    card.querySelector('.del-asset')?.addEventListener('click', () => deleteAsset(asset.id));

    const startInput = card.querySelector('.trim-start');
    const endInput = card.querySelector('.trim-end');
    startInput?.addEventListener('change', () => updateAsset(asset.id, {trimStart: Number(startInput.value || 0)}));
    endInput?.addEventListener('change', () => updateAsset(asset.id, {trimEnd: endInput.value === '' ? '' : Number(endInput.value)}));

    wrap.appendChild(card);
  });
}

let showSafeGuide = true;

function buildSafeGuideOverlayHtml() {
  if (!showSafeGuide) return '';
  return `
    <div class="safe-guide-overlay" aria-hidden="true">
      <div class="safe-guide-top">
        <span class="safe-guide-tag">상단 가림 260px · 스토어 프로필 / 알림받기 / 닫기</span>
      </div>
      <div class="safe-guide-right">
        <span class="safe-guide-vtag">우측 버튼 205px</span>
      </div>
      <div class="safe-guide-golden">
        <span class="safe-guide-ok">✓ 쇼핑라이브 황금 안전 영역 (안 가림)</span>
      </div>
      <div class="safe-guide-bottom">
        <div class="safe-guide-product-card">🛍 하단 가림 560px · 상품 구매 카드 · 제목 · 진행바</div>
      </div>
    </div>
  `;
}

function syncSafeGuideButtons() {
  const label = showSafeGuide ? '가림선 ON' : '가림선 OFF';
  for (const id of ['toggleSafeGuideBtn', 'toggleLightboxGuideBtn']) {
    const btn = $(id);
    if (!btn) continue;
    btn.textContent = label;
    btn.classList.toggle('active', showSafeGuide);
  }
}

function refreshSafeGuideInContainer(container) {
  if (!container) return;
  container.querySelectorAll('.safe-guide-overlay').forEach(el => el.remove());
  if (showSafeGuide && container.querySelector('video, img')) {
    container.insertAdjacentHTML('beforeend', buildSafeGuideOverlayHtml());
  }
}

function renderPreview() {
  const screen = $('previewStage');
  const titleEl = $('stageTitle');
  if (!screen || !titleEl) return;

  const setStageMedia = (key, title, html) => {
    titleEl.textContent = title;
    if (screen.dataset.previewKey === key) return;
    screen.dataset.previewKey = key;
    screen.innerHTML = html;
  };

  if (previewOverride) {
    const title = previewOverride.title || '미리보기';
    const key = `override:${previewOverride.type}:${previewOverride.url}`;
    if (previewOverride.type === 'video') {
      const loopAttr = previewOverride.loop === false ? '' : ' loop';
      setStageMedia(key, title, `<video src="${previewOverride.url}" controls autoplay playsinline${loopAttr}></video>${buildSafeGuideOverlayHtml()}`);
    } else {
      setStageMedia(key, title, `<img src="${previewOverride.url}" alt="미리보기">${buildSafeGuideOverlayHtml()}`);
    }
    return;
  }

  const selected = appState.assets.find(a => a.id === selectedAssetId) || appState.assets[0];
  if (appState.render.lastOutput && !selectedAssetId) {
    const out = appState.render.lastOutput;
    const key = `output:${out.filename || out.url}`;
    setStageMedia(key, `완성 필름 · ${out.durationSec}초`, `<video src="${out.url}" controls playsinline></video>${buildSafeGuideOverlayHtml()}`);
    return;
  }

  if (!selected) {
    setStageMedia('empty', '9:16 필름 미리보기', `
      <div class="preview-placeholder">
        <div class="film-emblem">✦</div>
        <p>재료나 완성된 숏츠가<br>이 프레임에 표시됩니다</p>
        <span>스마트스토어 9:16 세로 규격</span>
      </div>`);
    return;
  }

  const key = `asset:${selected.id}:${selected.url}`;
  if (selected.mediaType === 'video') {
    setStageMedia(key, selected.label, `<video src="${selected.url}" controls playsinline></video>${buildSafeGuideOverlayHtml()}`);
  } else {
    setStageMedia(key, selected.label, `<img src="${selected.url}" alt="${selected.label}">${buildSafeGuideOverlayHtml()}`);
  }
}

let bgmPreviewAudio = null;
let bgmPreviewPlayingId = '';

function stopBgmPreview() {
  if (bgmPreviewAudio) {
    try {
      bgmPreviewAudio.pause();
      bgmPreviewAudio.currentTime = 0;
    } catch {}
    bgmPreviewAudio = null;
  }
  bgmPreviewPlayingId = '';
  const btn = $('previewBgmBtn');
  if (btn) {
    btn.classList.remove('active');
    btn.textContent = '▶ 듣기';
  }
}

async function toggleBgmPreview(forceTrackId = '') {
  const sel = $('builtinBgmSelect');
  let targetId = forceTrackId || sel?.value || 'auto-random';
  if (targetId === 'auto-random') {
    const presets = (appState?.builtinBgmPresets || []).filter(p => p.id !== 'none');
    const picked = presets[Math.floor(Math.random() * presets.length)];
    targetId = picked?.id || 'lounge-pad';
    showToast(`🎲 랜덤 미리듣기: ${picked?.label || targetId}`);
  }
  const btn = $('previewBgmBtn');
  if (!targetId || targetId === 'none') {
    stopBgmPreview();
    return showToast('무음 상태입니다. 다른 배경 음악을 선택해 주세요.');
  }
  if (!forceTrackId && bgmPreviewAudio && bgmPreviewPlayingId === targetId && !bgmPreviewAudio.paused) {
    stopBgmPreview();
    return;
  }
  stopBgmPreview();
  if (btn) {
    btn.classList.add('active');
    btn.textContent = '⏳ 준비 중…';
  }
  try {
    const audio = new Audio(`/api/bgm/preview?id=${encodeURIComponent(targetId)}`);
    audio.volume = 0.8;
    bgmPreviewAudio = audio;
    bgmPreviewPlayingId = targetId;
    audio.addEventListener('ended', () => {
      if (bgmPreviewAudio === audio) stopBgmPreview();
    });
    audio.addEventListener('error', () => {
      if (bgmPreviewAudio === audio) {
        stopBgmPreview();
        showToast('배경 음악 미리듣기를 불러오지 못했습니다.');
      }
    });
    await audio.play();
    if (bgmPreviewAudio === audio && btn) {
      btn.textContent = '■ 정지';
    }
  } catch (err) {
    stopBgmPreview();
    showToast('미리듣기 재생 오류: ' + (err?.message || '잠시 후 다시 시도해 주세요.'));
  }
}

function renderBgmSelect(state) {
  const sel = $('builtinBgmSelect');
  if (!sel || !state) return;
  const presets = state.builtinBgmPresets || [];
  const customs = state.customBgmTracks || [];
  const desired = state.options?.builtinBgm ?? 'auto-random';
  const sig = JSON.stringify({p: presets.map(x => x.id), c: customs.map(x => [x.id, x.label])});
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto-random';
    autoOpt.textContent = '🎲 자동 랜덤 (상품 분위기 맞춤 · 매번 다른 곡)';
    sel.appendChild(autoOpt);
    if (customs.length) {
      const grpCustom = document.createElement('optgroup');
      grpCustom.label = `내 MP3/WAV 보관함 (${customs.length}곡 · 구글드라이브 _BGM 연동)`;
      for (const tr of customs) {
        const opt = document.createElement('option');
        opt.value = tr.id;
        opt.textContent = tr.label;
        grpCustom.appendChild(opt);
      }
      sel.appendChild(grpCustom);
    }
    if (presets.length) {
      const grpBuiltin = document.createElement('optgroup');
      grpBuiltin.label = '내장 저작권 무료 BGM (8종)';
      for (const pr of presets) {
        const opt = document.createElement('option');
        opt.value = pr.id;
        opt.textContent = pr.label;
        grpBuiltin.appendChild(opt);
      }
      sel.appendChild(grpBuiltin);
    }
  }
  if ([...sel.options].some(o => o.value === desired)) {
    sel.value = desired;
  }
}

function renderTrendStrategy(strategy) {
  const box = $('trendCardBox');
  if (!box) return;
  if (!strategy || !strategy.recommended) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  if ($('trendBadgeText')) $('trendBadgeText').textContent = strategy.badge || '';
  if ($('trendClicheLine')) $('trendClicheLine').textContent = `🚫 피할 클리셰: ${strategy.clicheAvoid || ''}`;
  if ($('trendFormatTip')) $('trendFormatTip').textContent = strategy.formatTip || '';
  if ($('trendCaptionTip')) $('trendCaptionTip').textContent = strategy.captionTip || '';
  if ($('trendTimingTip')) $('trendTimingTip').textContent = strategy.timingTip || '';
  if ($('trendBgmTip')) $('trendBgmTip').textContent = strategy.bgmTip || '';
  const pills = $('trendRecPills');
  if (pills) {
    const r = strategy.recommended;
    const shortPreset = String(r.presetLabel || '').replace(/\s*\([^)]*\)/g, '');
    const shortBgm = String(r.builtinBgmLabel || '').replace(/\s*\([^)]*\)/g, '');
    pills.innerHTML = [
      `연출: ${shortPreset}`,
      `자막: ${r.captionStyleLabel}`,
      `위치: ${r.captionPositionLabel}`,
      `속도: ${r.videoSpeed}배`,
      `전환: ${r.transitionLabel}`,
      `BGM: ${shortBgm}`,
    ].map(t => `<span class="trend-rec-chip">${t}</span>`).join('');
  }
}

function renderHookCandidates(candidates, currentHook) {
  const box = $('hookCandidatesBox');
  if (!box) return;
  if (!candidates || !candidates.length) {
    box.innerHTML = '<div class="hook-empty-note">품번을 먼저 불러오면 확인된 상품 팩트 기반 후킹 멘트 10개가 자동 생성됩니다.</div>';
    return;
  }
  box.innerHTML = '';
  candidates.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSelected = String(currentHook || '').trim() === String(item.text || '').trim();
    btn.className = 'hook-candidate-item' + (isSelected ? ' active' : '');
    btn.innerHTML = `<span class="hook-type-tag ${item.type === '문제제기' ? 'problem' : 'curiosity'}">${idx + 1}. ${item.type}</span><span class="hook-item-text">${item.text}</span>`;
    btn.addEventListener('click', () => {
      if ($('factHookText')) $('factHookText').value = item.text;
      scheduleSaveFactsAndOptions();
      box.hidden = true;
      if ($('toggleHookPickerBtn')) $('toggleHookPickerBtn').textContent = '추천 10개';
      showToast(`🪝 ${idx + 1}번 후킹 멘트가 영상 첫 3초 자막에 적용되었습니다!`);
    });
    box.appendChild(btn);
  });
}

function collectSellingPointItemsFromUi() {
  const wrap = $('sellingPointsChecklist');
  if (!wrap) {
    const raw = ($('factPoints')?.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 5);
    return raw.map(text => ({text, enabled: true}));
  }
  const items = [];
  wrap.querySelectorAll('.sp-item-row').forEach(row => {
    const chk = row.querySelector('.sp-item-check');
    const inp = row.querySelector('.sp-item-input');
    const text = String(inp?.value || '').trim();
    if (text) items.push({text, enabled: chk ? chk.checked : true});
  });
  return items.slice(0, 8);
}

function syncHiddenPointsTextarea() {
  const items = collectSellingPointItemsFromUi();
  if ($('factPoints')) {
    $('factPoints').value = items.filter(it => it.enabled).map(it => it.text).slice(0, 5).join('\n');
  }
}

function renderSellingPointsChecklist(facts) {
  const wrap = $('sellingPointsChecklist');
  if (!wrap) return;
  if (wrap.contains(document.activeElement)) return;

  const items = (Array.isArray(facts.sellingPointItems) && facts.sellingPointItems.length)
    ? facts.sellingPointItems
    : (facts.sellingPoints || []).map(text => ({text, enabled: true}));

  wrap.innerHTML = '';
  if (!items.length) {
    wrap.innerHTML = `<div class="sp-empty-note">소구점이 없습니다. 우측 [+ 소구점 추가]로 직접 넣을 수 있습니다.</div>`;
    syncHiddenPointsTextarea();
    return;
  }

  items.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = `sp-item-row ${item.enabled === false ? 'unchecked' : ''}`;
    row.innerHTML = `
      <input type="checkbox" class="sp-item-check" ${item.enabled !== false ? 'checked' : ''} title="이 소구점을 영상 자막에 포함">
      <input type="text" class="sp-item-input" value="${String(item.text || '').replace(/"/g, '&quot;')}" placeholder="소구점 ${idx + 1} 문구 수정">
      <button type="button" class="mini-btn sp-item-del" title="소구점 삭제">✕</button>
    `;
    const chk = row.querySelector('.sp-item-check');
    const inp = row.querySelector('.sp-item-input');
    const del = row.querySelector('.sp-item-del');
    chk.addEventListener('change', () => {
      row.classList.toggle('unchecked', !chk.checked);
      syncHiddenPointsTextarea();
      scheduleSaveFactsAndOptions();
    });
    inp.addEventListener('input', () => {
      syncHiddenPointsTextarea();
      scheduleSaveFactsAndOptions();
    });
    del.addEventListener('click', () => {
      row.remove();
      syncHiddenPointsTextarea();
      scheduleSaveFactsAndOptions();
    });
    wrap.appendChild(row);
  });
  syncHiddenPointsTextarea();
}

function renderOfficialColorAngles(groups = [], selectedTag = '') {
  const wrap = $('colorAngleChips');
  if (!wrap) return;
  if (!groups || !groups.length) {
    wrap.innerHTML = `<span class="mini-label">품번을 불러오거나 우측 [🔄 구도 불러오기]를 누르면 공식몰 컬러별 멀티구도가 표시됩니다.</span>`;
    return;
  }
  wrap.innerHTML = '';
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `color-angle-chip ${!selectedTag ? 'active' : ''}`;
  allBtn.textContent = '전 컬러 균형';
  allBtn.addEventListener('click', () => applyOfficialColorAngles(''));
  wrap.appendChild(allBtn);

  groups.forEach(g => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `color-angle-chip ${String(selectedTag) === String(g.colorTag) ? 'active' : ''}`;
    btn.innerHTML = `<span class="swatch-dot" style="background:${g.hex || '#888'}"></span><span>${g.cleanName || g.colorName} (${g.count}구도)</span>`;
    btn.addEventListener('click', () => applyOfficialColorAngles(g.colorTag));
    wrap.appendChild(btn);
  });
}

async function applyOfficialColorAngles(colorTag) {
  showLiveBanner('running', colorTag ? '공식몰 대표 1컬러 멀티구도 원본 불러오는 중…' : '전 컬러 균형 구성으로 전환 중…', '수집 중');
  try {
    appState = await api('/api/apply-color-angles', {
      method: 'POST',
      body: JSON.stringify({colorTag}),
    });
    selectedAssetId = appState.assets?.[0]?.id || null;
    previewOverride = null;
    renderAll();
    showLiveBanner('done', colorTag ? '대표 1컬러 멀티구도 원본 로드 완료! (1·2구도 자동 지정)' : '전 컬러 균형 모드로 전환되었습니다.', '완료', 3200);
  } catch (err) {
    showLiveBanner('error', err.message, '', 4000);
    showToast(err.message);
  }
}

function syncPriceFieldsVisibility() {
  const mode = $('priceDisplayModeSelect')?.value || 'consumer';
  const consumerField = $('consumerPriceField');
  const saleField = $('salePriceField');
  const badgeField = $('priceBadgeField');
  if (consumerField) consumerField.hidden = (mode === 'hide' || mode === 'sale-only');
  if (saleField) saleField.hidden = (mode !== 'sale' && mode !== 'sale-only');
  if (badgeField) badgeField.hidden = (mode !== 'sale' && mode !== 'sale-only');
}

function renderFactsAndOptions() {
  const {facts, product, options, bgm, flow} = appState;
  if ($('factSourcePill')) $('factSourcePill').textContent = product?.sourceLabel || '직접 입력';
  if ($('factStyle') && document.activeElement !== $('factStyle')) $('factStyle').value = facts.style || '';
  if ($('factPrice') && document.activeElement !== $('factPrice')) $('factPrice').value = facts.price || '';
  if ($('factMaterial') && document.activeElement !== $('factMaterial')) $('factMaterial').value = facts.material || '';
  if ($('factSalePrice') && document.activeElement !== $('factSalePrice')) $('factSalePrice').value = facts.salePrice || '';
  if ($('factPriceBadge') && document.activeElement !== $('factPriceBadge')) $('factPriceBadge').value = facts.priceBadge || '';
  if ($('priceDisplayModeSelect')) $('priceDisplayModeSelect').value = facts.priceDisplayMode || (facts.showPrice === false ? 'hide' : 'consumer');
  syncPriceFieldsVisibility();
  if ($('factHookText') && document.activeElement !== $('factHookText')) $('factHookText').value = facts.hookText || '';
  renderTrendStrategy(appState.trendStrategy || null);
  renderHookCandidates(appState.hookCandidates || [], facts.hookText || '');
  if ($('factHeadline') && document.activeElement !== $('factHeadline')) $('factHeadline').value = facts.headline || facts.name || '';
  renderSellingPointsChecklist(facts);
  renderOfficialColorAngles(appState.officialColorGroups || [], appState.selectedColorTag || '');

  const colorWrap = $('colorPreviewWrap');
  const colorRow = $('colorChipRow');
  if (colorWrap && colorRow) {
    if (facts.colors && facts.colors.length) {
      colorWrap.hidden = false;
      colorRow.innerHTML = facts.colors.map(c =>
        `<span class="swatch-pill"><span class="swatch-dot" style="background:${c.hex || '#888'}"></span>${c.name}</span>`
      ).join('');
    } else {
      colorWrap.hidden = true;
    }
  }

  if ($('bgmCustomRow')) $('bgmCustomRow').hidden = !bgm;
  if ($('bgmStatus')) {
    $('bgmStatus').textContent = bgm ? `업로드 BGM: ${bgm.originalName}` : '';
  }
  if ($('removeBgmBtn')) $('removeBgmBtn').hidden = !bgm;

  if ($('frameLayoutSelect')) {
    const validFrame = ['shoppinglive-safe', 'top-header-full', 'letterbox-black', 'fullscreen'].includes(options.frameLayout) ? options.frameLayout : 'shoppinglive-safe';
    $('frameLayoutSelect').value = validFrame;
  }
  if ($('captionStyleSelect')) {
    const validStyle = ['reels-highlight', 'shopping-card', 'lookbook-center'].includes(options.captionStyle) ? options.captionStyle : 'reels-highlight';
    $('captionStyleSelect').value = validStyle;
  }
  if ($('captionPositionSelect')) $('captionPositionSelect').value = options.captionPosition || 'safe-lower';
  if ($('transitionStyleSelect')) $('transitionStyleSelect').value = options.transitionStyle || 'fade';
  renderBgmSelect(appState);
  if ($('includeSplitShowcaseCheck')) $('includeSplitShowcaseCheck').checked = options.includeSplitShowcase !== false;
  if ($('videoSpeedSelect')) $('videoSpeedSelect').value = String(options.videoSpeed ?? 1.3);
  if ($('targetDurationInput')) $('targetDurationInput').value = options.targetDurationSec ?? 17.5;
  if ($('bgmVolumeInput')) $('bgmVolumeInput').value = options.bgmVolume ?? 0.65;
  if ($('bgmVolLabel')) $('bgmVolLabel').textContent = `${Math.round((options.bgmVolume ?? 0.65) * 100)}%`;
  if ($('origVolumeInput')) $('origVolumeInput').value = options.originalVolume ?? 0.8;
  if ($('origVolLabel')) $('origVolLabel').textContent = `${Math.round((options.originalVolume ?? 0.8) * 100)}%`;
  if ($('keepOriginalAudioCheck')) $('keepOriginalAudioCheck').checked = Boolean(options.keepOriginalAudio);
  if ($('showLogoCheck')) $('showLogoCheck').checked = facts.showLogo !== false;
  if ($('showPriceCheck')) $('showPriceCheck').checked = facts.showPrice !== false;
  if ($('showColorsCheck')) $('showColorsCheck').checked = facts.showColors !== false;

  const shEnabled = options.showhostEnabled !== false;
  const shVoice = options.showhostVoice || 'AnnaKim';
  const shSpeed = String(options.showhostSpeed ?? 1.12);
  if ($('showhostEnabledCheck')) $('showhostEnabledCheck').checked = shEnabled;
  if ($('showhostVoiceSelect')) $('showhostVoiceSelect').value = shVoice;
  if ($('showhostSpeedSelect')) $('showhostSpeedSelect').value = shSpeed;
  if ($('showhostControlsWrap')) $('showhostControlsWrap').hidden = !shEnabled;
  if ($('showhostScriptInput') && document.activeElement !== $('showhostScriptInput')) {
    $('showhostScriptInput').value = options.showhostScript || appState.autoShowhostScript || '';
  }
  if ($('includeSevenDayShippingCheck')) {
    $('includeSevenDayShippingCheck').checked = options.includeSevenDayShipping !== false;
  }
  if ($('embedCoverThumbnailCheck')) {
    $('embedCoverThumbnailCheck').checked = options.embedCoverThumbnail !== false;
  }
  if ($('motionStyleSelect')) {
    $('motionStyleSelect').value = options.motionStyle || 'auto-random';
  }
  if ($('sfxEnabledCheck')) {
    $('sfxEnabledCheck').checked = options.sfxEnabled !== false;
  }
  if ($('vidsMotionPresetSelect')) {
    const sel = $('vidsMotionPresetSelect');
    const allMap = appState.vidsMotionPresets || {};
    const cat = flow?.resolvedCategory || (flow?.garmentCategory !== 'auto' ? flow?.garmentCategory : 'top') || 'top';
    const catList = Array.isArray(allMap[cat]) ? allMap[cat] : (allMap.top || []);
    const curVal = options.vidsMotionPreset || 'auto-random';
    const nextHtml = `<option value="auto-random">자동 랜덤 (의류별 6종 중 직전 구도 제외)</option>`
      + catList.map((p, idx) => `<option value="${p.id}">${idx + 1}. ${p.label}</option>`).join('');
    if (sel.dataset.renderedCat !== cat || sel.options.length <= 1) {
      sel.innerHTML = nextHtml;
      sel.dataset.renderedCat = cat;
    }
    sel.value = [...sel.options].some(o => o.value === curVal) ? curVal : 'auto-random';
  }
  updateShowhostLengthHint();
  if ($('showhostStatusPill')) {
    const ttsOk = appState.showhostTts?.available !== false;
    $('showhostStatusPill').textContent = !shEnabled
      ? 'BGM 전용'
      : (ttsOk ? `${shVoice} · ${shSpeed}x` : 'Gemini 키 미연결');
  }
  if ($('includeEndingCheck')) $('includeEndingCheck').checked = options.includeEnding !== false;

  renderFlowModels(appState.flowModels, flow.modelId);
  renderFlowPresets(appState.flowPresets, flow.presetId);
  if ($('flowCustomDirection') && document.activeElement !== $('flowCustomDirection')) {
    $('flowCustomDirection').value = flow.customDirection || '';
  }
  if ($('flowDurationSelect')) $('flowDurationSelect').value = String(flow.durationSec || 12);
  if ($('flowGarmentCategorySelect')) {
    $('flowGarmentCategorySelect').value = flow.garmentCategory || 'auto';
  }
  if ($('garmentResolvedTag')) {
    const catMap = {top: '상의', outer: '아우터', bottom: '하의'};
    $('garmentResolvedTag').textContent = catMap[flow.resolvedCategory] ? `· ${catMap[flow.resolvedCategory]}` : '';
  }
  if ($('autoChainRenderCheck')) $('autoChainRenderCheck').checked = flow.autoChainRender !== false;
  if ($('vids8sAutoBtn')) {
    const vbtn = $('vids8sAutoBtn');
    vbtn.disabled = Boolean(flow.busy || appState.render?.busy);
    vbtn.textContent = flow.busy
      ? 'Google Vids 10초 생성 중…'
      : 'Google Vids 10초(교차편집) → 25초 숏츠 원클릭 제작';
  }
  if ($('flowOneTake12sBtn')) {
    const btn = $('flowOneTake12sBtn');
    const hasEnd = Boolean(flow.secondaryHeroAssetId && flow.secondaryHeroAssetId !== flow.heroAssetId);
    btn.disabled = Boolean(flow.busy || appState.render?.busy);
    btn.textContent = flow.busy
      ? '12초 움직이는 영상 제작 중…'
      : (hasEnd ? '시작 → 종료 12초 움직이는 영상 만들기 (1080p)' : '12초 움직이는 영상 만들기 (1080p)');
  }
  renderFrameStoryboardDock();
  if ($('flowRemoteCancelBtn')) {
    $('flowRemoteCancelBtn').hidden = !flow.busy;
  }
  if ($('flowCreditBadge')) $('flowCreditBadge').textContent = `12초 · 1080p · 약 ${flow.estimatedCredits} 크레딧`;

  const statusBox = $('flowStatusBox');
  if (statusBox) {
    if (flow.message) {
      statusBox.hidden = false;
      const actionsHtml = (flow.actions || []).length
        ? `<div style="margin-top:6px;opacity:0.85;">· ${flow.actions.join('<br>· ')}</div>`
        : '';
      statusBox.innerHTML = `${flow.message}${actionsHtml}`;
    } else {
      statusBox.hidden = true;
    }
  }
}

let activePublishPlatform = 'clip';
let publishEditsStyleKey = '';
let publishManualEdits = {
  clip: {title: null, body: null},
  shorts: {title: null, body: null, tags: null, comment: null},
  reels: {body: null},
};

function resetPublishManualEdits(styleKey = '') {
  publishEditsStyleKey = styleKey;
  publishManualEdits = {
    clip: {title: null, body: null},
    shorts: {title: null, body: null, tags: null, comment: null},
    reels: {body: null},
  };
}

async function copyTextSafe(text, label) {
  const val = String(text || '').trim();
  if (!val) return showToast('복사할 내용이 없습니다.');
  try {
    await navigator.clipboard.writeText(val);
    showToast(`📋 ${label} 복사 완료! 업로드 화면에 Ctrl+V 하세요.`);
  } catch {
    showToast('복사에 실패했습니다. 텍스트를 직접 선택해 복사해 주세요.');
  }
}

function renderPublishKit() {
  const kit = appState?.publishKit;
  const settings = appState?.publishSettings || {};
  const badge = $('publishStoreBadge');
  if (badge) {
    badge.textContent = kit?.effectiveUrl
      ? (kit.usingProductUrl ? '✓ 개별 상품 URL 적용' : '통합 스토어 주소 사용 중')
      : '스토어 URL 미설정';
    badge.className = 'mini-label ' + (kit?.usingProductUrl ? 'url-badge-direct' : '');
  }
  const styleTag = $('productUrlStyleTag');
  if (styleTag) {
    const st = appState?.facts?.style || '';
    styleTag.textContent = st ? `(품번 ${st} 자동 기억)` : '(품번별 자동 기억)';
  }
  const searchLink = $('searchInMyStoreLink');
  if (searchLink) {
    searchLink.href = kit?.baseStoreUrl || settings.storeUrl || kit?.storeSearchUrl || 'https://shopping.naver.com/';
  }
  const topStoreLink = $('topbarStoreLink');
  if (topStoreLink) {
    topStoreLink.href = kit?.effectiveUrl || kit?.baseStoreUrl || settings.storeUrl || 'https://shopping.naver.com/';
    topStoreLink.title = kit?.usingProductUrl ? '현재 상품 스토어 페이지 바로가기' : '동탄롯데 지오다노 스토어 바로가기';
  }
  if ($('publishStoreUrlInput') && document.activeElement !== $('publishStoreUrlInput')) {
    $('publishStoreUrlInput').value = settings.storeUrl || '';
  }
  if ($('factProductUrlInput') && document.activeElement !== $('factProductUrlInput')) {
    $('factProductUrlInput').value = appState?.facts?.productUrl || '';
  }
  if (!kit) return;

  document.querySelectorAll('#publishPlatformTabs button[data-platform]').forEach(b => {
    b.classList.toggle('active', b.dataset.platform === activePublishPlatform);
  });

  const tipEl = $('publishPlatformTip');
  const titleWrap = $('publishTitleWrap');
  const titleOut = $('publishTitleOut');
  const bodyLabel = $('publishBodyLabel');
  const bodyOut = $('publishBodyOut');
  const commentWrap = $('publishCommentWrap');
  const commentOut = $('publishCommentOut');
  const uploadLink = $('openPlatformUploadLink');
  const metaLink = $('openMetaSuiteLink');

  const curKey = `${appState?.facts?.style || ''}::${kit.effectiveUrl || ''}`;
  if (publishEditsStyleKey && publishEditsStyleKey !== curKey) {
    resetPublishManualEdits(curKey);
  } else if (!publishEditsStyleKey) {
    publishEditsStyleKey = curKey;
  }

  if (activePublishPlatform === 'clip') {
    if (tipEl) tipEl.textContent = `💡 ${kit.clip.tip}`;
    if (titleWrap) titleWrap.hidden = false;
    if (titleOut && document.activeElement !== titleOut) {
      titleOut.value = publishManualEdits.clip.title ?? (kit.clip.title || '');
    }
    if (bodyLabel) bodyLabel.textContent = '클립 본문 · 스토어 URL · 해시태그 (직접 수정 가능)';
    if (bodyOut && document.activeElement !== bodyOut) {
      bodyOut.value = publishManualEdits.clip.body ?? (kit.clip.body || '');
    }
    if (commentWrap) commentWrap.hidden = true;
    if (uploadLink) {
      uploadLink.href = kit.clip.uploadUrl;
      uploadLink.textContent = '🟢 네이버 클립 열기';
    }
    if (metaLink) metaLink.hidden = true;
  } else if (activePublishPlatform === 'shorts') {
    if (tipEl) tipEl.textContent = `💡 ${kit.shorts.tip}`;
    if (titleWrap) titleWrap.hidden = false;
    if (titleOut && document.activeElement !== titleOut) {
      titleOut.value = publishManualEdits.shorts.title ?? (kit.shorts.title || '');
    }
    if (bodyLabel) bodyLabel.textContent = '쇼츠 설명란 · 스토어 URL · 해시태그 (직접 수정 가능)';
    if (bodyOut && document.activeElement !== bodyOut) {
      bodyOut.value = publishManualEdits.shorts.body ?? (kit.shorts.description || '');
    }
    if (commentWrap) commentWrap.hidden = false;
    if (commentOut && document.activeElement !== commentOut) {
      commentOut.value = publishManualEdits.shorts.comment ?? (kit.shorts.pinnedComment || '');
    }
    if (uploadLink) {
      uploadLink.href = kit.shorts.uploadUrl;
      uploadLink.textContent = '🔴 YouTube Studio 열기';
    }
    if (metaLink) metaLink.hidden = true;
  } else {
    if (tipEl) tipEl.textContent = `💡 ${kit.reels.tip}`;
    if (titleWrap) titleWrap.hidden = true;
    if (bodyLabel) bodyLabel.textContent = '릴스 캡션 · 프로필 품번 안내 · 해시태그 (직접 수정 가능)';
    if (bodyOut && document.activeElement !== bodyOut) {
      bodyOut.value = publishManualEdits.reels.body ?? (kit.reels.caption || '');
    }
    if (commentWrap) commentWrap.hidden = true;
    if (uploadLink) {
      uploadLink.href = kit.reels.uploadUrl;
      uploadLink.textContent = '🟣 인스타그램 열기';
    }
    if (metaLink) {
      metaLink.hidden = false;
      metaLink.href = kit.reels.metaSuiteUrl;
    }
  }

  // 넓은 2단 클립 · 쇼츠 배포 스튜디오 모달 동기화
  syncPublishStudioModal(kit, settings);
}

function updateShortsTitleCounter(val = '') {
  const el = $('pubStudioShortsTitleCount');
  if (!el) return;
  const len = String(val || '').length;
  el.textContent = `${len}자`;
  el.style.color = len > 72 ? '#dc2626' : '#0d6832';
}

function syncPublishStudioModal(kit, settings = {}) {
  const st = appState?.facts?.style || '';
  if ($('pubStudioStyleTag')) {
    $('pubStudioStyleTag').textContent = st ? `(${st})` : '';
  }
  const targetFilename = (previewOverride?.type === 'video' && previewOverride?.title && /\.mp4$/i.test(previewOverride.title))
    ? previewOverride.title
    : (appState?.render?.lastOutput?.filename || appState?.outputs?.[0]?.filename || '');
  if ($('pubStudioVideoBadge')) {
    $('pubStudioVideoBadge').textContent = targetFilename || '영상 없음';
  }

  const urlInput = $('pubStudioUrlInput');
  if (urlInput && document.activeElement !== urlInput) {
    urlInput.value = appState?.facts?.productUrl || '';
  }
  const baseInput = $('pubStudioBaseStoreInput');
  if (baseInput && document.activeElement !== baseInput) {
    baseInput.value = settings.storeUrl || '';
  }
  if ($('pubStudioSearchStoreLink')) {
    $('pubStudioSearchStoreLink').href = kit?.baseStoreUrl || settings.storeUrl || kit?.storeSearchUrl || 'https://shopping.naver.com/';
  }

  const urlStatus = $('pubStudioUrlStatus');
  if (urlStatus) {
    if (kit?.usingProductUrl && kit?.productId) {
      urlStatus.className = 'pub-url-status-pill ok';
      urlStatus.textContent = `✓ #${kit.productId} 연결됨`;
    } else if (kit?.usingProductUrl) {
      urlStatus.className = 'pub-url-status-pill info';
      urlStatus.textContent = '✓ URL 저장됨';
    } else {
      urlStatus.className = 'pub-url-status-pill warn';
      urlStatus.textContent = 'URL 미입력';
    }
  }

  const shopChip = $('pubStudioShopTagChip');
  if (shopChip) {
    shopChip.textContent = kit?.productId ? `쇼핑태그 #${kit.productId}` : '쇼핑태그 수동확인';
    shopChip.className = 'pub-chip' + (kit?.productId ? ' ready' : '');
  }
  const aiChip = $('pubStudioAiTagChip');
  if (aiChip) {
    const hasAi = (appState?.assets || []).some(a => a.enabled !== false && a.mediaType === 'video' && (a.kind === 'vids' || a.kind === 'flow'));
    aiChip.textContent = hasAi ? 'AI활용 ON (AI영상)' : 'AI활용 OFF (실사)';
    aiChip.className = 'pub-chip' + (hasAi ? ' ready' : '');
  }

  const coverUrl = appState?.render?.lastOutput?.coverUrl || '';
  const coverFilename = appState?.render?.lastOutput?.coverFilename || 'shorts-thumbnail.jpg';
  const coverWrap = $('pubStudioCoverWrap');
  const coverImg = $('pubStudioCoverImg');
  if (coverWrap && coverImg) {
    if (coverUrl) {
      coverWrap.hidden = false;
      if (coverImg.getAttribute('src') !== coverUrl) coverImg.src = coverUrl;
    } else {
      coverWrap.hidden = true;
    }
  }
  const ytThumbWrap = $('pubStudioYtThumbWrap');
  const ytThumbImg = $('pubStudioYtThumbImg');
  const ytThumbDown = $('pubStudioYtThumbDown');
  if (ytThumbWrap && ytThumbImg) {
    if (coverUrl) {
      ytThumbWrap.hidden = false;
      if (ytThumbImg.getAttribute('src') !== coverUrl) ytThumbImg.src = coverUrl;
      if (ytThumbDown) {
        ytThumbDown.hidden = false;
        ytThumbDown.href = coverUrl;
        ytThumbDown.setAttribute('download', coverFilename);
      }
    } else {
      ytThumbWrap.hidden = true;
      if (ytThumbDown) ytThumbDown.hidden = true;
    }
  }

  if (!kit) return;
  const clipBodyEl = $('pubStudioClipBody');
  if (clipBodyEl && document.activeElement !== clipBodyEl) {
    clipBodyEl.value = publishManualEdits.clip.body ?? (kit.clip?.body || '');
  }
  const sTitleEl = $('pubStudioShortsTitle');
  const sTitleVal = publishManualEdits.shorts.title ?? (kit.shorts?.title || '');
  if (sTitleEl && document.activeElement !== sTitleEl) {
    sTitleEl.value = sTitleVal;
  }
  updateShortsTitleCounter(sTitleEl ? sTitleEl.value : sTitleVal);

  const sDescEl = $('pubStudioShortsDesc');
  if (sDescEl && document.activeElement !== sDescEl) {
    sDescEl.value = publishManualEdits.shorts.body ?? (kit.shorts?.description || '');
  }
  const sTagsEl = $('pubStudioShortsTags');
  if (sTagsEl && document.activeElement !== sTagsEl) {
    sTagsEl.value = publishManualEdits.shorts.tags ?? (kit.shorts?.tagsText || '');
  }
  const sCommentEl = $('pubStudioShortsComment');
  if (sCommentEl && document.activeElement !== sCommentEl) {
    sCommentEl.value = publishManualEdits.shorts.comment ?? (kit.shorts?.pinnedComment || '');
  }
  const reelsEl = $('pubStudioReelsBody');
  if (reelsEl && document.activeElement !== reelsEl) {
    reelsEl.value = publishManualEdits.reels.body ?? (kit.reels?.caption || '');
  }
}

function renderPublishRemoteStatus() {
  const pr = appState?.publishRemote || {};
  const busy = Boolean(pr.busy);
  const btn = $('multiUploadPrepareBtn');
  if (btn) {
    btn.disabled = busy;
    btn.textContent = busy ? '⏳ 전용 Chrome 자동 입력 중…' : '🚀 선택 플랫폼 동시 자동 준비';
  }
  for (const [id, idleText] of [
    ['pubStudioRunClipBtn', '클립 자동 준비'],
    ['pubStudioRunYoutubeBtn', '쇼츠 자동 준비'],
    ['pubStudioRunBothBtn', '클립 + 쇼츠 동시 준비'],
  ]) {
    const b = $(id);
    if (b) {
      b.disabled = busy;
      b.textContent = busy ? '준비 중…' : idleText;
    }
  }

  const rows = Array.isArray(pr.results) ? pr.results : [];
  const labelMap = {youtube: '🔴 쇼츠', clip: '🟢 클립', reels: '🟣 릴스'};
  const linesHtml = rows.map(r => {
    const cls = r.status === 'ready_for_review' ? 'ok' : (r.status === 'login_required' ? 'warn' : 'err');
    return `<div class="pub-rem-row ${cls}"><strong>${labelMap[r.platform] || r.platform}</strong> <span>${r.message}</span></div>`;
  }).join('');
  const html = (pr.message ? `<div class="pub-rem-summary">${pr.message}</div>` : '') + linesHtml;

  for (const boxId of ['publishRemoteResults', 'pubStudioRemoteResults']) {
    const box = $(boxId);
    if (!box) continue;
    if (!pr.message && !rows.length) {
      box.hidden = true;
    } else {
      box.hidden = false;
      box.innerHTML = html;
    }
  }
}

function renderStorageAndSync() {
  const storage = appState?.storage || {};
  const sync = appState?.sync || {};
  const autoCheck = $('autoSyncStorageCheck');
  if (autoCheck) {
    autoCheck.checked = storage.autoCopyDesktop !== false || storage.autoSyncGoogleDrive !== false;
  }
  const driveLink = $('openGoogleDriveLink');
  if (driveLink) {
    driveLink.href = storage.driveFolderUrl || 'https://drive.google.com/drive/my-drive';
    driveLink.title = `Google 드라이브 [${storage.driveFolderName || '지오다노_숏츠'}] 폴더 열기`;
  }
  if ($('driveFolderUrlInput') && document.activeElement !== $('driveFolderUrlInput')) {
    $('driveFolderUrlInput').value = storage.driveFolderUrl || '';
  }
  if ($('driveFolderNameInput') && document.activeElement !== $('driveFolderNameInput')) {
    $('driveFolderNameInput').value = storage.driveFolderName || '지오다노_숏츠';
  }
  if ($('desktopFolderNameInput') && document.activeElement !== $('desktopFolderNameInput')) {
    $('desktopFolderNameInput').value = storage.desktopFolderName || '숏츠완성영상';
  }
  const line = $('syncStatusLine');
  if (line) {
    if (sync.message) {
      line.hidden = false;
      line.className = 'sync-status-line ' + (sync.busy ? 'running' : (sync.status === 'completed' ? 'done' : (sync.status === 'error' || sync.status === 'login_required' ? 'error' : '')));
      line.textContent = sync.message;
    } else {
      line.hidden = true;
    }
  }
}

function renderProgressAndOutputs() {
  const {render, flow, sync, outputs, logs, batchQueue} = appState;
  const anyBusy = Boolean(flow?.busy || render?.busy || sync?.busy || batchQueue?.busy);

  let stageLabel = render.stage || '대기 중';
  let pctValue = Number(render.progress || 0);
  if (flow?.busy) {
    stageLabel = flow.message || 'AI 12초 영상 제작 중…';
    pctValue = Math.max(8, Math.min(98, Number(flow.progress || 25)));
  } else if (render?.busy) {
    stageLabel = render.stage || '최종 숏츠 합성 중…';
    pctValue = Number(render.progress || 10);
  } else if (sync?.busy) {
    stageLabel = sync.message || '바탕화면 · 드라이브 저장 중…';
    pctValue = 96;
  }

  $('renderStageText').textContent = stageLabel;
  $('renderPercentText').textContent = `${pctValue}%`;
  $('renderProgressFill').style.width = `${pctValue}%`;
  $('renderBtn').disabled = Boolean(render.busy || flow?.busy);
  if ($('fastRecomposeBtn')) {
    const hasExistingVideo = Boolean(render.lastOutput?.filename || (appState.assets || []).some(a => a.kind === 'vids' || a.mediaType === 'video'));
    $('fastRecomposeBtn').hidden = !hasExistingVideo;
    $('fastRecomposeBtn').disabled = Boolean(render.busy || flow?.busy || batchQueue?.busy);
  }
  if ($('openCoverThumbLink')) {
    const coverUrl = render.lastOutput?.coverUrl || '';
    $('openCoverThumbLink').hidden = !coverUrl;
    if (coverUrl) $('openCoverThumbLink').href = coverUrl;
  }
  if ($('batchQueueList')) {
    const items = Array.isArray(batchQueue?.items) ? batchQueue.items : [];
    const doneCount = items.filter(x => x.status === 'done').length;
    if ($('batchQueueBadge')) {
      $('batchQueueBadge').textContent = batchQueue?.busy
        ? `진행 ${doneCount}/${items.length}`
        : (items.length ? `${doneCount}/${items.length} 완료` : '대기');
    }
    if ($('startBatchBtn')) $('startBatchBtn').disabled = Boolean(batchQueue?.busy || render.busy || flow?.busy);
    if ($('cancelBatchBtn')) $('cancelBatchBtn').hidden = !batchQueue?.busy;
    $('batchQueueList').innerHTML = items.map(it => {
      const icon = it.status === 'done' ? '✅' : it.status === 'running' ? '⏳' : it.status === 'error' ? '❌' : it.status === 'cancelled' ? '⏹' : '•';
      return `<li class="batch-item batch-${it.status}"><strong>${icon} ${escapeHtml(it.style)}</strong><span>${escapeHtml(it.message || '')}</span></li>`;
    }).join('');
  }
  if ($('renderPhotosOnlyBtn')) $('renderPhotosOnlyBtn').disabled = Boolean(render.busy || flow?.busy);

  // 실시간 진행 모니터 (작업 중 자동 표시)
  const monitor = $('liveMonitorPanel');
  if (monitor) {
    monitor.hidden = !anyBusy;
    if (anyBusy) {
      let activeStep = 1;
      if (render?.busy || sync?.busy) activeStep = 6;
      else if (flow?.step) activeStep = Number(flow.step);
      else if (/1080p|다운로드/i.test(flow?.message || '')) activeStep = 5;
      else if (/렌더링|생성 발사|생성 시작/i.test(flow?.message || '')) activeStep = 4;
      else if (/업로드|장착|프롬프트/i.test(flow?.message || '')) activeStep = 3;
      else if (/접속|프로젝트|옵션|실행 중/i.test(flow?.message || '')) activeStep = 2;

      document.querySelectorAll('#liveStepsBar .live-step').forEach(el => {
        const s = Number(el.dataset.step || 0);
        el.classList.toggle('done', s < activeStep);
        el.classList.toggle('active', s === activeStep);
      });

      const snapWrap = $('liveSnapWrap');
      const snapImg = $('liveSnapImg');
      if (snapWrap && snapImg) {
        if (flow?.busy && flow?.liveSnapUrl) {
          snapWrap.hidden = false;
          snapImg.src = flow.liveSnapUrl;
        } else {
          snapWrap.hidden = true;
          snapImg.removeAttribute('src');
        }
      }

      const miniLogs = $('liveMiniLogs');
      if (miniLogs) {
        miniLogs.innerHTML = (logs || []).slice(0, 6).map(l =>
          `<li><span class="log-time">${l.time}</span><span>${l.message}</span></li>`
        ).join('');
      }
    }
  }

  const errEl = $('renderErrorText');
  if (render.error) {
    errEl.hidden = false;
    errEl.textContent = render.error;
  } else {
    errEl.hidden = true;
  }

  $('outputCountLabel').textContent = `${outputs.length}편`;
  if ($('logCountLabel')) $('logCountLabel').textContent = `${(logs || []).length}건`;
  const listEl = $('outputsList');
  if (!outputs.length) {
    listEl.innerHTML = `<p class="muted-line">아직 완성된 영상이 없습니다.</p>`;
  } else {
    listEl.innerHTML = '';
    for (const out of outputs) {
      const row = document.createElement('div');
      row.className = 'output-item';
      row.innerHTML = `
        <span class="output-name" title="${out.filename}">▶ ${out.filename}</span>
        <span class="output-right-meta">
          <span class="output-size">${(out.sizeBytes / (1024 * 1024)).toFixed(1)}MB</span>
          <button type="button" class="mini-btn output-sync-btn" title="바탕화면 + Google 드라이브로 바로 저장">☁</button>
        </span>
      `;
      row.querySelector('.output-sync-btn')?.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        try {
          showLiveBanner('running', `☁ Google 드라이브로 전송 시작: ${out.filename}`, '연결 중');
          appState = await api('/api/outputs/sync-drive', {
            method: 'POST',
            body: JSON.stringify({filename: out.filename}),
          });
          renderAll();
          refreshState();
        } catch (err) {
          showLiveBanner('error', `드라이브 전송 오류 · ${err.message}`, '', 4500);
          showToast(err.message);
        }
      });
      row.addEventListener('click', () => {
        previewOverride = {type: 'video', url: out.url, title: out.filename};
        renderPreview();
      });
      listEl.appendChild(row);
    }
  }

  if ($('activityLogs')) $('activityLogs').innerHTML = (logs || []).slice(0, 28).map(l =>
    `<li><span class="log-time">${l.time}</span><span>${l.message}</span></li>`
  ).join('');
}


// === 상단 중앙 실시간 제작·완료 알림 팝업 & 완료 시 새 완성본 자동 표시 ===
let prevAnyWorkBusy = false;
let workStartedAtMs = 0;
let liveBannerHideTimer = null;
let lastCompletedFilename = '';
let lastCompletedVidsId = '';
let initializedCompletionTracking = false;

function activateCompletedOutputPreview(out, toastMsg = '') {
  if (!out || !out.url) return;
  selectedAssetId = null;
  const sep = out.url.includes('?') ? '&' : '?';
  previewOverride = {
    type: 'video',
    url: `${out.url}${sep}v=${Date.now()}`,
    title: `완성 필름 · ${out.durationSec}초`,
    loop: false,
  };
  if (toastMsg) showToast(toastMsg);
  const stageCard = $('previewStage');
  if (stageCard && window.innerWidth <= 1120) {
    stageCard.scrollIntoView({behavior: 'smooth', block: 'center'});
  }
}

function checkAndSwitchCompletedPreview(state, prevState = null) {
  if (!state) return;
  const out = state.render?.lastOutput;
  const latestFile = out?.filename || '';
  const vidsAsset = (state.assets || []).find(a => a.kind === 'vids' && a.mediaType === 'video');
  const latestVidsId = vidsAsset?.id || '';

  if (!initializedCompletionTracking) {
    lastCompletedFilename = latestFile;
    lastCompletedVidsId = latestVidsId;
    initializedCompletionTracking = true;
    return;
  }

  // 1) 최종 숏츠 완성 감지 (구글 드라이브 동기화 여부와 무관하게 render 완료 즉시 미리보기 전환)
  const renderJustFinished = Boolean(prevState?.render?.busy && !state.render?.busy);
  if (latestFile && !state.render?.busy && (latestFile !== lastCompletedFilename || renderJustFinished)) {
    lastCompletedFilename = latestFile;
    activateCompletedOutputPreview(out, '완성된 숏츠를 미리보기 화면으로 불러왔습니다.');
    return;
  }

  // 2) Vids 8초 단독 생성 완료 (자동 최종 합성 OFF인 경우)에도 8초 영상으로 자동 전환
  const flowJustFinished = Boolean(prevState?.flow?.busy && !state.flow?.busy && state.flow?.status === 'done');
  if (flowJustFinished && !state.render?.busy && vidsAsset && latestVidsId !== lastCompletedVidsId) {
    lastCompletedVidsId = latestVidsId;
    selectedAssetId = vidsAsset.id;
    previewOverride = {
      type: 'video',
      url: `${vidsAsset.url}${vidsAsset.url.includes('?') ? '&' : '?'}v=${Date.now()}`,
      title: vidsAsset.label || 'Google Vids 10초 영상',
      loop: true,
    };
    showToast('완성된 움직이는 영상을 미리보기 화면으로 불러왔습니다.');
  }
}

function showLiveBanner(mode, text, meta = '', autoHideMs = 0) {
  const el = $('liveWorkBanner');
  if (!el) return;
  if (liveBannerHideTimer) {
    clearTimeout(liveBannerHideTimer);
    liveBannerHideTimer = null;
  }
  el.className = 'live-work-banner ' + mode;
  const icon = $('liveWorkIcon');
  if (icon) {
    icon.textContent = mode === 'done' ? '✓' : mode === 'error' ? '!' : '';
  }
  if ($('liveWorkText')) $('liveWorkText').textContent = text;
  if ($('liveWorkMeta')) $('liveWorkMeta').textContent = meta;
  el.hidden = false;
  if (autoHideMs > 0) {
    liveBannerHideTimer = setTimeout(() => {
      el.hidden = true;
      liveBannerHideTimer = null;
    }, autoHideMs);
  }
}

function syncLiveWorkBanner(state) {
  if (!state) return;
  const render = state.render || {};
  const flow = state.flow || {};
  const sync = state.sync || {};
  const pubRem = state.publishRemote || {};
  const nowBusy = Boolean(render.busy || flow.busy || sync.busy || pubRem.busy);
  const latestFile = render.lastOutput?.filename || '';

  if (nowBusy) {
    if (!prevAnyWorkBusy) {
      workStartedAtMs = Date.now();
    }
    const elapsedSec = Math.max(1, Math.round((Date.now() - (workStartedAtMs || Date.now())) / 1000));
    if (render.busy) {
      showLiveBanner('running', `숏츠 제작 중 · ${render.stage || '렌더링 진행 중…'}`, `${render.progress || 0}% · ${elapsedSec}초`);
    } else if (flow.busy) {
      showLiveBanner('running', `Flow 자동 제작 중 · ${flow.message || '진행 중…'}`, `${elapsedSec}초 경과`);
    } else if (sync.busy) {
      showLiveBanner('running', sync.message || '☁ Google 드라이브 자동 업로드 중…', `${elapsedSec}초 경과`);
    } else if (pubRem.busy) {
      showLiveBanner('running', pubRem.message || '🚀 플랫폼 동시 자동 업로드 준비 중…', `${elapsedSec}초 경과`);
    }
  } else if (prevAnyWorkBusy) {
    // 진행 중 -> 종료 전환 시 최초 1회만 완료/오류 알림 표시 (반복 폴링으로 되살리지 않음)
    if (render.error || flow.status === 'error') {
      showLiveBanner('error', `작업 오류 · ${render.error || flow.message || '확인이 필요합니다.'}`, '', 5200);
    } else if (flow.status === 'login_required') {
      showLiveBanner('error', '전용 Chrome 창에서 Google 로그인을 완료해 주세요.', '', 5200);
    } else if (flow.status === 'cancelled') {
      showLiveBanner('error', '자동 제작이 중지되었습니다.', '', 4000);
    } else {
      // 새 완성본 자동 표시 (미리보기 전환은 checkAndSwitchCompletedPreview가 전담해 덮어쓰기 방지)
      if (latestFile && latestFile !== lastCompletedFilename && !render.busy) {
        lastCompletedFilename = latestFile;
        activateCompletedOutputPreview(render.lastOutput);
      }
      const doneText = (pubRem.status === 'completed' && pubRem.message && !latestFile)
        ? pubRem.message
        : (sync.status === 'completed' && sync.message)
        ? sync.message
        : (sync.status === 'error' || sync.status === 'login_required')
          ? (sync.message || '제작 완료 (드라이브 업로드 확인 필요)')
          : '제작 완료! 완성 필름을 바로 불러왔습니다.';
      const doneMode = (sync.status === 'error' || sync.status === 'login_required') ? 'error' : 'done';
      showLiveBanner(doneMode, doneText, latestFile ? '100%' : '', 4800);
    }
    workStartedAtMs = 0;
  } else {
    if (latestFile && !lastCompletedFilename) {
      lastCompletedFilename = latestFile;
    }
    // 안전장치: 현재 진행 중인 작업이 없는데 running 배너가 남아 있으면 즉시 정리
    const el = $('liveWorkBanner');
    if (el && !el.hidden && el.classList.contains('running')) {
      el.hidden = true;
    }
  }

  prevAnyWorkBusy = nowBusy;
}

function renderAll() {
  syncLiveWorkBanner(appState);
  if (!appState) return;
  renderEnv(appState.env);
  renderRecentStyles(appState.recentStyles);
  renderFilmStrip(appState.assets);
  renderFactsAndOptions();
  renderStorageAndSync();
  renderPublishKit();
  renderPublishRemoteStatus();
  renderProgressAndOutputs();
  renderPreview();
}

async function refreshState() {
  const prevState = appState;
  appState = await api('/api/state');
  checkAndSwitchCompletedPreview(appState, prevState);
  renderAll();
  const shouldPoll = Boolean(appState.render.busy || appState.flow?.busy || appState.flow?.watchingDownloads || appState.sync?.busy || appState.publishRemote?.busy || appState.batchQueue?.busy);
  if (shouldPoll && !pollTimer) {
    pollTimer = setInterval(async () => {
      try {
        const beforePoll = appState;
        appState = await api('/api/state');
        const keepPolling = Boolean(appState?.render?.busy || appState?.flow?.busy || appState?.flow?.watchingDownloads || appState?.sync?.busy || appState?.publishRemote?.busy || appState?.batchQueue?.busy);
        checkAndSwitchCompletedPreview(appState, beforePoll);
        renderAll();
        if (!keepPolling) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      } catch {}
    }, 1500);
  }
}

async function loadProduct() {
  const val = $('styleInput').value.trim();
  if (!val) return showToast('품번 6자리 또는 지오다노 공식몰 주소를 입력해 주세요.');
  $('loadProductBtn').disabled = true;
  $('loadProductBtn').textContent = '불러오는 중…';
  try {
    appState = await api('/api/load-product', {
      method: 'POST',
      body: JSON.stringify({input: val, autoCutout: false}),
    });
    selectedAssetId = appState.assets[0]?.id || null;
    previewOverride = null;
    renderAll();
    const activeOff = appState.assets.filter(a => a.kind === 'official' && a.enabled !== false).length;
    const activeMan = appState.assets.filter(a => a.kind === 'mannequin' && a.enabled !== false).length;
    const activeVid = appState.assets.filter(a => a.mediaType === 'video' && a.enabled !== false).length;
    showToast(`자동 수집 완료: 모델 ${activeOff}장 · 마네킨 정면 ${activeMan}장${activeVid ? ` · 영상 ${activeVid}개` : ''}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    $('loadProductBtn').disabled = false;
    $('loadProductBtn').textContent = '불러오기';
  }
}

async function uploadFiles(files, defaultKind) {
  for (const file of files) {
    const ext = file.name.toLowerCase();
    let kind = defaultKind;
    if (/\.(mp3|wav|m4a|aac|ogg)$/.test(ext)) kind = 'bgm';
    else if (/\.(mp4|mov|webm|mkv)$/.test(ext)) kind = defaultKind === 'flow' ? 'flow' : 'video';
    else kind = 'mannequin';

    try {
      showToast(`불러오는 중: ${file.name}`);
      appState = await api(`/api/upload?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        body: file,
      });
      if (kind !== 'bgm') {
        selectedAssetId = appState.assets[kind === 'flow' ? 0 : appState.assets.length - 1]?.id || null;
        previewOverride = null;
      }
      renderAll();
    } catch (err) {
      showToast(err.message);
    }
  }
  showToast('파일을 안전하게 복사해 추가했습니다. (PC 원본 유지)');
}

async function runCutout(targetId) {
  try {
    showToast('공식몰 사진 누끼 추출 중…');
    appState = await api(`/api/cutout/${encodeURIComponent(targetId)}`, {method: 'POST'});
    renderAll();
    showToast('로컬 무료 누끼 추출 완료!');
  } catch (err) {
    showToast(err.message);
  }
}

async function updateAsset(id, patch) {
  try {
    appState = await api('/api/assets/update', {
      method: 'POST',
      body: JSON.stringify({id, ...patch}),
    });
    renderAll();
  } catch (err) {
    showToast(err.message);
  }
}

async function reorderAsset(fromIdx, toIdx) {
  if (toIdx < 0 || toIdx >= appState.assets.length) return;
  const ids = appState.assets.map(a => a.id);
  const [moved] = ids.splice(fromIdx, 1);
  ids.splice(toIdx, 0, moved);
  appState = await api('/api/assets/update', {
    method: 'POST',
    body: JSON.stringify({action: 'reorder', order: ids}),
  });
  renderAll();
}

async function deleteAsset(id) {
  appState = await api('/api/assets/update', {
    method: 'POST',
    body: JSON.stringify({action: 'delete', id}),
  });
  if (selectedAssetId === id) selectedAssetId = appState.assets[0]?.id || null;
  renderAll();
}

let saveTimer = null;
function scheduleSaveFactsAndOptions() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const sellingPointItems = collectSellingPointItemsFromUi();
      const sellingPoints = sellingPointItems.filter(it => it.enabled).map(it => it.text).slice(0, 5);
      const priceDisplayMode = $('priceDisplayModeSelect')?.value || 'consumer';
      if ($('showPriceCheck')) $('showPriceCheck').checked = priceDisplayMode !== 'hide';
      const curFacts = appState?.facts || {};
      const curOpts = appState?.options || {};
      const curFlow = appState?.flow || {};
      appState = await api('/api/facts/update', {
        method: 'POST',
        body: JSON.stringify({
          facts: {
            style: $('factStyle') ? $('factStyle').value : (curFacts.style || ''),
            price: $('factPrice') ? $('factPrice').value : (curFacts.price || ''),
            salePrice: $('factSalePrice') ? $('factSalePrice').value : (curFacts.salePrice || ''),
            priceBadge: $('factPriceBadge') ? $('factPriceBadge').value : (curFacts.priceBadge || ''),
            priceDisplayMode,
            material: $('factMaterial') ? $('factMaterial').value : (curFacts.material || ''),
            headline: $('factHeadline') ? $('factHeadline').value : (curFacts.headline || ''),
            hookText: $('factHookText') ? $('factHookText').value : (curFacts.hookText || ''),
            productUrl: $('factProductUrlInput') ? $('factProductUrlInput').value : (curFacts.productUrl || ''),
            sellingPoints,
            sellingPointItems,
            showLogo: $('showLogoCheck') ? $('showLogoCheck').checked : (curFacts.showLogo !== false),
            showPrice: priceDisplayMode !== 'hide' && ($('showPriceCheck') ? $('showPriceCheck').checked : true),
            showColors: $('showColorsCheck') ? $('showColorsCheck').checked : (curFacts.showColors !== false),
          },
          options: {
            frameLayout: $('frameLayoutSelect')?.value || curOpts.frameLayout || 'shoppinglive-safe',
            captionStyle: $('captionStyleSelect')?.value || curOpts.captionStyle || 'reels-highlight',
            captionPosition: $('captionPositionSelect')?.value || curOpts.captionPosition || 'safe-lower',
            transitionStyle: $('transitionStyleSelect')?.value || curOpts.transitionStyle || 'fade',
            builtinBgm: $('builtinBgmSelect')?.value ?? curOpts.builtinBgm ?? 'lounge-pad',
            includeSplitShowcase: $('includeSplitShowcaseCheck') ? $('includeSplitShowcaseCheck').checked : (curOpts.includeSplitShowcase !== false),
            videoSpeed: Number($('videoSpeedSelect')?.value || curOpts.videoSpeed || 1.3),
            targetDurationSec: Number($('targetDurationInput')?.value || curOpts.targetDurationSec || 17.5),
            bgmVolume: Number($('bgmVolumeInput')?.value || curOpts.bgmVolume || 0.65),
            originalVolume: Number($('origVolumeInput')?.value || curOpts.originalVolume || 0.8),
            keepOriginalAudio: $('keepOriginalAudioCheck') ? $('keepOriginalAudioCheck').checked : Boolean(curOpts.keepOriginalAudio),
            includeEnding: $('includeEndingCheck') ? $('includeEndingCheck').checked : (curOpts.includeEnding !== false),
            dynamicPhotoCinema: true,
            motionStyle: $('motionStyleSelect')?.value || curOpts.motionStyle || 'auto-random',
            vidsMotionPreset: $('vidsMotionPresetSelect')?.value || curOpts.vidsMotionPreset || 'auto-random',
            sfxEnabled: $('sfxEnabledCheck') ? $('sfxEnabledCheck').checked : (curOpts.sfxEnabled !== false),
            includeSevenDayShipping: $('includeSevenDayShippingCheck') ? $('includeSevenDayShippingCheck').checked : (curOpts.includeSevenDayShipping !== false),
            embedCoverThumbnail: $('embedCoverThumbnailCheck') ? $('embedCoverThumbnailCheck').checked : (curOpts.embedCoverThumbnail !== false),
            showhostEnabled: $('showhostEnabledCheck') ? $('showhostEnabledCheck').checked : (curOpts.showhostEnabled !== false),
            showhostVoice: $('showhostVoiceSelect')?.value || curOpts.showhostVoice || 'AnnaKim',
            showhostSpeed: Number($('showhostSpeedSelect')?.value || curOpts.showhostSpeed || 1.12),
            showhostScript: $('showhostScriptInput') ? $('showhostScriptInput').value : (curOpts.showhostScript || ''),
          },
          flow: {
            modelId: $('flowModelSelect')?.value || curFlow.modelId || 'omni-1.2-flash-1080p',
            garmentCategory: $('flowGarmentCategorySelect')?.value || curFlow.garmentCategory || 'auto',
            durationSec: Number($('flowDurationSelect')?.value || curFlow.durationSec || 12),
            presetId: curFlow.presetId || 'top-signature-lookbook',
            customDirection: $('flowCustomDirection') ? $('flowCustomDirection').value : (curFlow.customDirection || ''),
          },
        }),
      });
      renderFactsAndOptions();
    } catch {}
  }, 260);
}

function wireDropZone(zoneEl, inputEl, defaultKind) {
  zoneEl.addEventListener('click', () => inputEl.click());
  inputEl.addEventListener('change', () => {
    if (inputEl.files?.length) uploadFiles([...inputEl.files], defaultKind);
    inputEl.value = '';
  });
  zoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    zoneEl.classList.add('dragover');
  });
  zoneEl.addEventListener('dragleave', () => zoneEl.classList.remove('dragover'));
  zoneEl.addEventListener('drop', (e) => {
    e.preventDefault();
    zoneEl.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) uploadFiles([...e.dataTransfer.files], defaultKind);
  });
}

// 이벤트 연결
$('loadProductBtn').addEventListener('click', loadProduct);
$('styleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadProduct(); });

wireDropZone($('mannequinDrop'), $('mannequinFileInput'), 'mannequin');
wireDropZone($('mediaDrop'), $('mediaFileInput'), 'video');

$('openFlowPrepBtn')?.addEventListener('click', () => api('/api/open-folder', {method: 'POST', body: JSON.stringify({target: 'flow-prep'})}));
$('openOutputsBtn')?.addEventListener('click', () => api('/api/open-folder', {method: 'POST', body: JSON.stringify({target: 'outputs'})}));
$('openDesktopOutputsBtn')?.addEventListener('click', () => api('/api/open-folder', {method: 'POST', body: JSON.stringify({target: 'desktop-outputs'})}));

let storageSaveTimer = null;
function scheduleSaveStorageSettings() {
  clearTimeout(storageSaveTimer);
  storageSaveTimer = setTimeout(async () => {
    try {
      const enabled = $('autoSyncStorageCheck') ? $('autoSyncStorageCheck').checked : true;
      appState = await api('/api/storage/settings', {
        method: 'POST',
        body: JSON.stringify({
          autoCopyDesktop: enabled,
          autoSyncGoogleDrive: enabled,
          driveFolderUrl: $('driveFolderUrlInput')?.value ?? undefined,
          driveFolderName: $('driveFolderNameInput')?.value ?? undefined,
          desktopFolderName: $('desktopFolderNameInput')?.value ?? undefined,
        }),
      });
      renderStorageAndSync();
    } catch {}
  }, 260);
}

$('autoSyncStorageCheck')?.addEventListener('change', () => {
  scheduleSaveStorageSettings();
  showToast($('autoSyncStorageCheck').checked
    ? '💾 바탕화면 + ☁ Google 드라이브 자동 동시 저장을 켰습니다.'
    : '자동 동시 저장을 껐습니다. (필요 시 목록의 ☁ 버튼으로 개별 전송 가능)');
});
['driveFolderUrlInput', 'driveFolderNameInput', 'desktopFolderNameInput'].forEach(id => {
  $(id)?.addEventListener('change', scheduleSaveStorageSettings);
});

$('flowRemoteAutoBtn')?.addEventListener('click', async () => {
  showLiveBanner('running', '원클릭 Flow 자동 제작을 시작합니다…', '연결 중');
  try {
    const btn = $('flowRemoteAutoBtn');
    if (btn) btn.disabled = true;
    appState = await api('/api/flow/remote-auto', {
      method: 'POST',
      body: JSON.stringify({
        modelId: $('flowModelSelect').value,
        garmentCategory: $('flowGarmentCategorySelect')?.value || 'auto',
        durationSec: Number($('flowDurationSelect').value || 15),
        presetId: appState?.flow?.presetId || 'top-signature-lookbook',
        customDirection: $('flowCustomDirection').value,
        promptText: $('flowPromptText').value,
        autoChainRender: $('autoChainRenderCheck').checked,
      }),
    });
    renderAll();
    refreshState();
    showToast('⚡ 원클릭 Flow 끝까지 자동화를 시작했습니다! 전용 Chrome 창에서 진행 상황을 확인하세요.');
  } catch (err) {
    renderAll();
    showLiveBanner('error', `Flow 자동 제작 오류 · ${err.message}`, '', 4500);
    showToast(err.message);
  }
});

$('flowRemoteOpenBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/flow/remote-open', {method: 'POST'});
    renderAll();
    showToast('🌐 전용 Flow Chrome 창을 열었습니다. 최초 1회 Google 로그인 후 원클릭 자동화를 눌러주세요!');
  } catch (err) {
    showToast(err.message);
  }
});

$('flowRemoteCancelBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/flow/remote-cancel', {method: 'POST'});
    renderAll();
    showToast('Flow 자동 실행 중지를 요청했습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

$('flowLaunchBtn')?.addEventListener('click', async () => {
  // <a target="_blank"> 기본 동작으로 평소 쓰시는 브라우저 새 탭에 Flow가 즉시 열리고, 동시에 대표 사진·프롬프트 복사·다운로드 감시가 시작됩니다.
  try {
    const currentPrompt = $('flowPromptText').value || appState?.flow?.promptEn || '';
    if (currentPrompt) {
      navigator.clipboard.writeText(currentPrompt).catch(() => {});
    }
    appState = await api('/api/flow/launch', {
      method: 'POST',
      body: JSON.stringify({
        modelId: $('flowModelSelect').value,
        garmentCategory: $('flowGarmentCategorySelect')?.value || 'auto',
        durationSec: Number($('flowDurationSelect').value || 15),
        presetId: appState?.flow?.presetId || 'top-signature-lookbook',
        customDirection: $('flowCustomDirection').value,
        promptText: $('flowPromptText').value,
        autoChainRender: $('autoChainRenderCheck').checked,
      }),
    });
    renderAll();
    refreshState();
    const nextPrompt = appState?.flow?.promptEn || '';
    if (nextPrompt) {
      navigator.clipboard.writeText(nextPrompt).catch(() => {});
    }
    showToast('프롬프트 복사 + 사진 폴더 열기 + 다운로드 자동 감시가 시작되었습니다!');
  } catch (err) {
    showToast(err.message);
  }
});

$('flowImportBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/flow/import-latest', {method: 'POST'});
    selectedAssetId = appState.assets[0]?.id || null;
    previewOverride = null;
    renderAll();
    showToast('최신 Flow 영상을 불러왔습니다! 원본 변형 여부를 미리보기로 확인해 주세요.');
  } catch (err) {
    showToast(err.message);
  }
});

$('copyPromptBtn')?.addEventListener('click', async () => {
  const txt = $('flowPromptText')?.value || appState?.flow?.promptEn || '';
  if (!txt) return showToast('먼저 프롬프트를 생성해 주세요.');
  try {
    await navigator.clipboard.writeText(txt);
    showToast('원본 보존 프롬프트를 클립보드에 복사했습니다.');
  } catch {
    showToast('프롬프트 복사에 실패했습니다.');
  }
});

$('removeBgmBtn')?.addEventListener('click', async () => {
  appState = await api('/api/assets/update', {method: 'POST', body: JSON.stringify({action: 'remove-bgm'})});
  renderAll();
});

async function triggerRender(photosOnly = false, extraOptions = {}) {
  showLiveBanner('running', photosOnly ? '사진만으로 숏츠 제작을 시작합니다…' : '최종 숏츠 제작을 시작합니다…', '준비 중');
  try {
    const curFacts = appState?.facts || {};
    const curOpts = appState?.options || {};
    const priceDisplayMode = $('priceDisplayModeSelect')?.value || curFacts.priceDisplayMode || 'consumer';
    await api('/api/facts/update', {
      method: 'POST',
      body: JSON.stringify({
        facts: {
          style: $('factStyle') ? $('factStyle').value : (curFacts.style || ''),
          price: $('factPrice') ? $('factPrice').value : (curFacts.price || ''),
          salePrice: $('factSalePrice') ? $('factSalePrice').value : (curFacts.salePrice || ''),
          priceBadge: $('factPriceBadge') ? $('factPriceBadge').value : (curFacts.priceBadge || ''),
          priceDisplayMode,
          material: $('factMaterial') ? $('factMaterial').value : (curFacts.material || ''),
          headline: $('factHeadline') ? $('factHeadline').value : (curFacts.headline || ''),
          hookText: $('factHookText') ? $('factHookText').value : (curFacts.hookText || ''),
          sellingPointItems: collectSellingPointItemsFromUi(),
          sellingPoints: collectSellingPointItemsFromUi().filter(it => it.enabled).map(it => it.text).slice(0, 5),
          showLogo: $('showLogoCheck') ? $('showLogoCheck').checked : (curFacts.showLogo !== false),
          showPrice: priceDisplayMode !== 'hide' && ($('showPriceCheck') ? $('showPriceCheck').checked : true),
          showColors: $('showColorsCheck') ? $('showColorsCheck').checked : (curFacts.showColors !== false),
        },
        options: {
          frameLayout: $('frameLayoutSelect')?.value || curOpts.frameLayout || 'shoppinglive-safe',
          captionStyle: $('captionStyleSelect')?.value || curOpts.captionStyle || 'reels-highlight',
          captionPosition: $('captionPositionSelect')?.value || curOpts.captionPosition || 'safe-lower',
          transitionStyle: $('transitionStyleSelect')?.value || curOpts.transitionStyle || 'fade',
          builtinBgm: $('builtinBgmSelect')?.value ?? curOpts.builtinBgm ?? 'lounge-pad',
          includeSplitShowcase: $('includeSplitShowcaseCheck') ? $('includeSplitShowcaseCheck').checked : (curOpts.includeSplitShowcase !== false),
          videoSpeed: Number($('videoSpeedSelect')?.value || curOpts.videoSpeed || 1.3),
          targetDurationSec: Number($('targetDurationInput')?.value || curOpts.targetDurationSec || 17.5),
          bgmVolume: Number($('bgmVolumeInput')?.value || curOpts.bgmVolume || 0.65),
          originalVolume: Number($('origVolumeInput')?.value || curOpts.originalVolume || 0.8),
          keepOriginalAudio: $('keepOriginalAudioCheck') ? $('keepOriginalAudioCheck').checked : Boolean(curOpts.keepOriginalAudio),
          includeEnding: $('includeEndingCheck') ? $('includeEndingCheck').checked : (curOpts.includeEnding !== false),
          dynamicPhotoCinema: true,
          motionStyle: $('motionStyleSelect')?.value || curOpts.motionStyle || 'auto-random',
          vidsMotionPreset: $('vidsMotionPresetSelect')?.value || curOpts.vidsMotionPreset || 'auto-random',
          sfxEnabled: $('sfxEnabledCheck') ? $('sfxEnabledCheck').checked : (curOpts.sfxEnabled !== false),
          includeSevenDayShipping: $('includeSevenDayShippingCheck') ? $('includeSevenDayShippingCheck').checked : (curOpts.includeSevenDayShipping !== false),
          embedCoverThumbnail: $('embedCoverThumbnailCheck') ? $('embedCoverThumbnailCheck').checked : (curOpts.embedCoverThumbnail !== false),
          showhostEnabled: $('showhostEnabledCheck') ? $('showhostEnabledCheck').checked : (curOpts.showhostEnabled !== false),
          showhostVoice: $('showhostVoiceSelect')?.value || curOpts.showhostVoice || 'AnnaKim',
          showhostSpeed: Number($('showhostSpeedSelect')?.value || curOpts.showhostSpeed || 1.12),
          showhostScript: $('showhostScriptInput') ? $('showhostScriptInput').value : (curOpts.showhostScript || ''),
        },
      }),
    });
    appState = await api('/api/render', {method: 'POST', body: JSON.stringify({photosOnly, dynamicPhotoCinema: true, ...extraOptions})});
    renderAll();
    refreshState();
  } catch (err) {
    renderAll();
    showLiveBanner('error', `제작 오류 · ${err.message}`, '', 4500);
    showToast(err.message);
  }
}

$('renderBtn').addEventListener('click', () => triggerRender(false));
$('renderPhotosOnlyBtn')?.addEventListener('click', () => triggerRender(true));
$('fastRecomposeBtn')?.addEventListener('click', () => triggerRender(false, {fastRecompose: true}));

$('startBatchBtn')?.addEventListener('click', async () => {
  const styles = $('batchStylesInput')?.value || '';
  const mode = $('batchModeSelect')?.value || 'vids-8s';
  if (!/\d{6}/.test(styles)) return showToast('예약할 6자리 품번을 1개 이상 입력해 주세요.');
  try {
    appState = await api('/api/batch/start', {method: 'POST', body: JSON.stringify({styles, mode})});
    renderAll();
    refreshState();
    showToast('📋 다중 품번 연속 자동 제작을 시작했습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

$('cancelBatchBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/batch/cancel', {method: 'POST'});
    renderAll();
    showToast('⏹ 현재 품번 완료 후 연속 제작을 중지합니다.');
  } catch (err) {
    showToast(err.message);
  }
});

function updateShowhostLengthHint() {
  const el = $('showhostLengthHint');
  const txt = $('showhostScriptInput')?.value || '';
  if (!el) return;
  const chars = txt.replace(/\s+/g, '').length;
  const speed = Number($('showhostSpeedSelect')?.value || 1.12);
  // 실측 기준: 한국어 Aoede 1.0x ≈ 5.6자/초 -> 1.12x ≈ 6.3자/초
  const estSec = chars ? Math.max(4, Math.round(chars / (5.6 * speed))) : 0;
  el.textContent = chars ? `${chars}자 · 예상 약 ${estSec}초` : '대본 대기';
}

$('showhostScriptInput')?.addEventListener('input', updateShowhostLengthHint);
$('showhostSpeedSelect')?.addEventListener('change', updateShowhostLengthHint);

$('showhostEnabledCheck')?.addEventListener('change', () => {
  if ($('showhostControlsWrap')) $('showhostControlsWrap').hidden = !$('showhostEnabledCheck').checked;
  scheduleSaveFactsAndOptions();
});

$('regenShowhostScriptBtn')?.addEventListener('click', async () => {
  const btn = $('regenShowhostScriptBtn');
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = '작성 중…';
    }
    const sellingPointItems = collectSellingPointItemsFromUi();
    const res = await api('/api/showhost/regenerate-script', {
      method: 'POST',
      body: JSON.stringify({
        includeSevenDayShipping: $('includeSevenDayShippingCheck') ? $('includeSevenDayShippingCheck').checked : true,
        facts: {
          headline: $('factHeadline')?.value || '',
          hookText: $('factHookText')?.value || '',
          price: $('factPrice')?.value || '',
          salePrice: $('factSalePrice')?.value || '',
          priceBadge: $('factPriceBadge')?.value || '',
          priceDisplayMode: $('priceDisplayModeSelect')?.value || 'consumer',
          sellingPointItems,
          sellingPoints: sellingPointItems.filter(it => it.enabled).map(it => it.text).slice(0, 5),
        },
      }),
    });
    if ($('showhostScriptInput')) $('showhostScriptInput').value = res.script || '';
    if (res.state) appState = res.state;
    updateShowhostLengthHint();
    showToast(res.source === 'gemini' ? 'Gemini AI가 확인된 팩트로 유튜브 쇼츠 대본을 새로 썼습니다.' : '확인된 팩트로 쇼호스트 대본을 새로 작성했습니다.');
  } catch (err) {
    showToast(err.message || '대본 생성 오류');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'AI 대본 생성';
    }
  }
});

$('previewShowhostBtn')?.addEventListener('click', async () => {
  const btn = $('previewShowhostBtn');
  const audioEl = $('showhostPreviewAudio');
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = '생성 중…';
    }
    const res = await api('/api/showhost/preview', {
      method: 'POST',
      body: JSON.stringify({
        voice: $('showhostVoiceSelect')?.value || 'AnnaKim',
        speed: Number($('showhostSpeedSelect')?.value || 1.12),
        script: $('showhostScriptInput')?.value || '',
      }),
    });
    if (audioEl && res.audioUrl) {
      audioEl.src = res.audioUrl;
      audioEl.hidden = false;
      await audioEl.play().catch(() => {});
    }
    showToast(`쇼호스트 미리듣기 준비 완료 (${res.durationSec}초)`);
  } catch (err) {
    showToast(err.message || '쇼호스트 미리듣기 오류');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '▶ 듣기';
    }
  }
});

$('refreshPageBtn')?.addEventListener('click', () => {
  window.location.reload();
});

$('resetBtn').addEventListener('click', async () => {
  try {
    appState = await api('/api/reset', {method: 'POST'});
    selectedAssetId = null;
    previewOverride = null;
    $('styleInput').value = '';
    renderAll();
    showToast('새 작업실을 열었습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

$('themeToggle').addEventListener('click', () => {
  const html = document.documentElement;
  const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  html.setAttribute('data-theme', next);
  localStorage.setItem('atelier-theme-v2', next);
  $('themeToggleText').textContent = next === 'dark' ? '라이트' : '다크';
});

$('dockStartSlot')?.addEventListener('click', () => {
  const startId = appState?.flow?.heroAssetId;
  if (!startId) return;
  selectedAssetId = startId;
  previewOverride = null;
  renderAll();
});

$('dockEndSlot')?.addEventListener('click', (e) => {
  if (e.target.closest('#clearEndFrameBtn')) return;
  const endId = appState?.flow?.secondaryHeroAssetId;
  if (!endId) {
    showToast('위 2단계 사진 카드에서 원하는 구도의 [종료] 버튼을 눌러 지정하세요.');
    return;
  }
  selectedAssetId = endId;
  previewOverride = null;
  renderAll();
});

$('clearEndFrameBtn')?.addEventListener('click', async (e) => {
  e.stopPropagation();
  try {
    appState = await api('/api/assets/update', {
      method: 'POST',
      body: JSON.stringify({action: 'clear-hero-2'}),
    });
    renderAll();
    showToast('종료 프레임을 해제했습니다 (1장 단독 모드).');
  } catch (err) {
    showToast(err.message);
  }
});

$('swapFramesBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/assets/update', {
      method: 'POST',
      body: JSON.stringify({action: 'swap-heroes'}),
    });
    selectedAssetId = appState?.flow?.heroAssetId || selectedAssetId;
    previewOverride = null;
    renderAll();
    showToast('시작 프레임과 종료 프레임을 서로 맞바꿨습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

function renderFrameStoryboardDock() {
  const dock = $('frameStoryboardDock');
  if (!dock || !appState) return;
  const images = (appState.assets || []).filter(a => a.mediaType === 'image');
  const startAsset = images.find(a => a.id === appState.flow?.heroAssetId) || images.find(a => a.enabled !== false) || images[0] || null;
  const endId = appState.flow?.secondaryHeroAssetId;
  const endAsset = (endId && startAsset && endId !== startAsset.id) ? (images.find(a => a.id === endId) || null) : null;

  const startThumb = $('dockStartThumb');
  const startName = $('dockStartName');
  if (startThumb) {
    startThumb.innerHTML = startAsset
      ? `<img src="${startAsset.url}" alt="${startAsset.label}">`
      : `<span class="slot-empty-icon">START</span>`;
  }
  if (startName) {
    startName.textContent = startAsset ? startAsset.label : '아래 사진 중 1장을 선택하세요';
  }

  const endSlot = $('dockEndSlot');
  const endThumb = $('dockEndThumb');
  const endName = $('dockEndName');
  const clearBtn = $('clearEndFrameBtn');
  const swapBtn = $('swapFramesBtn');
  const modeLabel = $('dockModeLabel');

  if (endSlot) endSlot.classList.toggle('empty', !endAsset);
  if (endThumb) {
    endThumb.innerHTML = endAsset
      ? `<img src="${endAsset.url}" alt="${endAsset.label}">`
      : `<span class="slot-empty-icon">+</span>`;
  }
  if (endName) {
    endName.textContent = endAsset ? endAsset.label : '선택 안 함 · 1장으로 자유 연출';
  }
  if (clearBtn) clearBtn.hidden = !endAsset;
  if (swapBtn) swapBtn.hidden = !(startAsset && endAsset);
  if (modeLabel) modeLabel.textContent = endAsset ? '12초 2장 전환' : '12초 1장 단독';
}

const savedTheme = localStorage.getItem('atelier-theme-v2');
if (savedTheme === 'light' || savedTheme === 'dark') {
  document.documentElement.setAttribute('data-theme', savedTheme);
  $('themeToggleText').textContent = savedTheme === 'dark' ? '라이트' : '다크';
} else {
  document.documentElement.setAttribute('data-theme', 'light');
  $('themeToggleText').textContent = '다크';
}

[
  'factStyle', 'factPrice', 'factSalePrice', 'factPriceBadge', 'priceDisplayModeSelect', 'factMaterial', 'factHeadline', 'factHookText', 'factPoints',
  'frameLayoutSelect', 'captionStyleSelect', 'captionPositionSelect', 'transitionStyleSelect', 'builtinBgmSelect', 'includeSplitShowcaseCheck',
  'motionStyleSelect', 'vidsMotionPresetSelect', 'sfxEnabledCheck', 'includeSevenDayShippingCheck', 'embedCoverThumbnailCheck',
  'showhostEnabledCheck', 'showhostVoiceSelect', 'showhostSpeedSelect', 'showhostScriptInput',
  'videoSpeedSelect', 'targetDurationInput', 'bgmVolumeInput', 'origVolumeInput',
  'keepOriginalAudioCheck', 'showLogoCheck', 'showPriceCheck', 'showColorsCheck', 'includeEndingCheck',
  'flowModelSelect', 'flowDurationSelect', 'flowCustomDirection',
].forEach(id => {
  const el = $(id);
  el?.addEventListener('input', () => {
    if (id === 'bgmVolumeInput' && $('bgmVolLabel')) $('bgmVolLabel').textContent = `${Math.round(Number(el.value) * 100)}%`;
    if (id === 'origVolumeInput' && $('origVolLabel')) $('origVolLabel').textContent = `${Math.round(Number(el.value) * 100)}%`;
    if (id === 'priceDisplayModeSelect') syncPriceFieldsVisibility();
    scheduleSaveFactsAndOptions();
  });
  el?.addEventListener('change', () => {
    if (id === 'priceDisplayModeSelect') syncPriceFieldsVisibility();
    scheduleSaveFactsAndOptions();
  });
});

$('addSellingPointBtn')?.addEventListener('click', () => {
  const wrap = $('sellingPointsChecklist');
  if (!wrap) return;
  wrap.querySelectorAll('.sp-empty-note').forEach(el => el.remove());
  const row = document.createElement('div');
  row.className = 'sp-item-row';
  row.innerHTML = `
    <input type="checkbox" class="sp-item-check" checked title="이 소구점을 영상 자막에 포함">
    <input type="text" class="sp-item-input" value="" placeholder="새 소구점을 입력해 주세요 (예: 가볍고 포근한 덕다운 충전재)">
    <button type="button" class="mini-btn sp-item-del" title="소구점 삭제">✕</button>
  `;
  const chk = row.querySelector('.sp-item-check');
  const inp = row.querySelector('.sp-item-input');
  const del = row.querySelector('.sp-item-del');
  chk.addEventListener('change', () => { row.classList.toggle('unchecked', !chk.checked); syncHiddenPointsTextarea(); scheduleSaveFactsAndOptions(); });
  inp.addEventListener('input', () => { syncHiddenPointsTextarea(); scheduleSaveFactsAndOptions(); });
  del.addEventListener('click', () => { row.remove(); syncHiddenPointsTextarea(); scheduleSaveFactsAndOptions(); });
  wrap.appendChild(row);
  inp.focus();
});

  $('refreshOfficialColorsBtn')?.addEventListener('click', async () => {
  showLiveBanner('running', '공식몰에서 컬러별 멀티구도 사진을 불러오는 중…', '조회 중');
  try {
    appState = await api('/api/official-color-gallery', {
      method: 'POST',
      body: JSON.stringify({input: $('factStyle')?.value || $('styleInput')?.value || appState?.facts?.style || ''}),
    });
    renderAll();
    showLiveBanner('done', `공식몰 컬러 ${(appState.officialColorGroups || []).length}종 멀티구도 조회 완료!`, '완료', 3000);
  } catch (err) {
    showLiveBanner('error', err.message, '', 4000);
    showToast(err.message);
  }
});

$('vids8sAutoBtn')?.addEventListener('click', async () => {
  previewOverride = null;
  showLiveBanner('running', 'Google Vids 10초 스타일 무빙(2~3토막 교차편집) + 착장·디테일 숏츠 제작을 시작합니다…', '실행 중');
  try {
    clearTimeout(saveTimer);
    const sellingPointItems = collectSellingPointItemsFromUi();
    const sellingPoints = sellingPointItems.filter(it => it.enabled).map(it => it.text).slice(0, 5);
    const priceDisplayMode = $('priceDisplayModeSelect')?.value || appState?.facts?.priceDisplayMode || 'consumer';
    const curOpts = appState?.options || {};
    await api('/api/facts/update', {
      method: 'POST',
      body: JSON.stringify({
        facts: {
          headline: $('factHeadline') ? $('factHeadline').value : (appState?.facts?.headline || ''),
          hookText: $('factHookText') ? $('factHookText').value : (appState?.facts?.hookText || ''),
          price: $('factPrice') ? $('factPrice').value : (appState?.facts?.price || ''),
          salePrice: $('factSalePrice') ? $('factSalePrice').value : (appState?.facts?.salePrice || ''),
          priceBadge: $('factPriceBadge') ? $('factPriceBadge').value : (appState?.facts?.priceBadge || ''),
          priceDisplayMode,
          sellingPointItems,
          sellingPoints,
        },
        options: {
          ...curOpts,
          targetDurationSec: 25.0,
          dynamicPhotoCinema: true,
          motionStyle: $('motionStyleSelect')?.value || curOpts.motionStyle || 'auto-random',
          vidsMotionPreset: $('vidsMotionPresetSelect')?.value || curOpts.vidsMotionPreset || 'auto-random',
          sfxEnabled: $('sfxEnabledCheck') ? $('sfxEnabledCheck').checked : (curOpts.sfxEnabled !== false),
          includeSevenDayShipping: $('includeSevenDayShippingCheck') ? $('includeSevenDayShippingCheck').checked : (curOpts.includeSevenDayShipping !== false),
          embedCoverThumbnail: $('embedCoverThumbnailCheck') ? $('embedCoverThumbnailCheck').checked : (curOpts.embedCoverThumbnail !== false),
          showhostEnabled: $('showhostEnabledCheck') ? $('showhostEnabledCheck').checked : (curOpts.showhostEnabled !== false),
          showhostVoice: $('showhostVoiceSelect')?.value || curOpts.showhostVoice || 'AnnaKim',
          showhostSpeed: Number($('showhostSpeedSelect')?.value || curOpts.showhostSpeed || 1.12),
          showhostScript: $('showhostScriptInput') ? $('showhostScriptInput').value : (curOpts.showhostScript || ''),
        },
      }),
    });
    const autoChainRender = $('autoChainRenderCheck') ? $('autoChainRenderCheck').checked : true;
    appState = await api('/api/vids/generate-8s', {
      method: 'POST',
      body: JSON.stringify({
        durationSec: 10,
        autoChainRender,
        vidsMotionPreset: $('vidsMotionPresetSelect')?.value || 'auto-random',
        heroAssetId: appState?.flow?.heroAssetId || null,
      }),
    });
    renderAll();
    refreshState();
  } catch (err) {
    showLiveBanner('error', `Google Vids 오류 · ${err.message}`, '', 5000);
    showToast(err.message || 'Google Vids 10초 생성 오류');
  }
});

$('flowOneTake12sBtn')?.addEventListener('click', async () => {
  previewOverride = null;
  showLiveBanner('running', '🎬 대표 1컬러 12초 움직이는 영상 (1080p · 패스트트랙) 생성을 시작합니다…', '실행 중');
  try {
    // 4단계에서 방금 수정한 제목·가격·소구점이 패스트트랙 엔딩에 즉시 반영되도록 선저장
    clearTimeout(saveTimer);
    const sellingPointItems = collectSellingPointItemsFromUi();
    const sellingPoints = sellingPointItems.filter(it => it.enabled).map(it => it.text).slice(0, 5);
    const priceDisplayMode = $('priceDisplayModeSelect')?.value || appState?.facts?.priceDisplayMode || 'consumer';
    await api('/api/facts/update', {
      method: 'POST',
      body: JSON.stringify({
        facts: {
          headline: $('factHeadline') ? $('factHeadline').value : (appState?.facts?.headline || ''),
          hookText: $('factHookText') ? $('factHookText').value : (appState?.facts?.hookText || ''),
          price: $('factPrice') ? $('factPrice').value : (appState?.facts?.price || ''),
          salePrice: $('factSalePrice') ? $('factSalePrice').value : (appState?.facts?.salePrice || ''),
          priceBadge: $('factPriceBadge') ? $('factPriceBadge').value : (appState?.facts?.priceBadge || ''),
          priceDisplayMode,
          sellingPoints,
          sellingPointItems,
          showPrice: priceDisplayMode !== 'hide',
        },
        options: {
          frameLayout: $('frameLayoutSelect')?.value || appState?.options?.frameLayout || 'shoppinglive-safe',
          captionStyle: $('captionStyleSelect')?.value || appState?.options?.captionStyle || 'reels-highlight',
          captionPosition: $('captionPositionSelect')?.value || appState?.options?.captionPosition || 'safe-lower',
          builtinBgm: $('builtinBgmSelect')?.value ?? appState?.options?.builtinBgm ?? 'auto-random',
          videoSpeed: Number($('videoSpeedSelect')?.value || appState?.options?.videoSpeed || 1.3),
        },
      }),
    }).catch(() => {});

    appState = await api('/api/flow/one-take-12s', {
      method: 'POST',
      body: JSON.stringify({
        durationSec: 12,
        autoChainRender: $('autoChainRenderCheck') ? $('autoChainRenderCheck').checked : true,
      }),
    });
    renderAll();
    refreshState();
  } catch (err) {
    showLiveBanner('error', err.message, '', 5200);
    showToast(err.message);
  }
});

$('flowMultiAngleBtn')?.addEventListener('click', async () => {
  showLiveBanner('running', '🎞 대표 1컬러 2구도×6초 (1080p) 병렬 생성을 시작합니다…', '실행 중');
  try {
    appState = await api('/api/flow/multi-angle-auto', {
      method: 'POST',
      body: JSON.stringify({
        angleDurationSec: 6,
        autoChainRender: $('autoChainRenderCheck') ? $('autoChainRenderCheck').checked : true,
      }),
    });
    renderAll();
    refreshState();
  } catch (err) {
    showLiveBanner('error', err.message, '', 4500);
    showToast(err.message);
  }
});

$('flowGarmentCategorySelect')?.addEventListener('change', async () => {
  try {
    appState = await api('/api/facts/update', {
      method: 'POST',
      body: JSON.stringify({
        flow: {
          modelId: $('flowModelSelect')?.value || appState?.flow?.modelId || 'omni-1.2-flash-1080p',
          garmentCategory: $('flowGarmentCategorySelect').value,
          durationSec: Number($('flowDurationSelect')?.value || 12),
          customDirection: $('flowCustomDirection')?.value ?? (appState?.flow?.customDirection || ''),
        },
      }),
    });
    renderFactsAndOptions();
    showToast('선택한 의류 구분에 맞춰 추천 연출을 전환했습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

let promptEditTimer = null;
$('flowPromptText')?.addEventListener('input', () => {
  clearTimeout(promptEditTimer);
  promptEditTimer = setTimeout(async () => {
    try {
      appState = await api('/api/facts/update', {
        method: 'POST',
        body: JSON.stringify({flow: {promptEn: $('flowPromptText').value}}),
      });
    } catch {}
  }, 300);
});

(async () => {
  await refreshState();
  try {
    const incomingStyle = new URLSearchParams(window.location.search).get('style')?.trim() || '';
    if (/^\d{6}$/.test(incomingStyle)) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('style');
      window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
      const currentStyle = String(appState?.product?.style || appState?.facts?.style || '').trim();
      if ($('styleInput')) $('styleInput').value = incomingStyle;
      if (currentStyle !== incomingStyle) {
        await loadProduct();
      }
    }
  } catch {}
})();


// === 초대형 9:16 극장 크게 보기 모달 ===
function closeFilmLightbox() {
  const modal = $('filmLightboxModal');
  const body = $('lightboxBody');
  if (body) body.innerHTML = '';
  if (modal) modal.hidden = true;
}

function openFilmLightbox() {
  const stage = $('previewStage');
  const modal = $('filmLightboxModal');
  const body = $('lightboxBody');
  if (!stage || !modal || !body) return;
  const vid = stage.querySelector('video');
  const img = stage.querySelector('img');
  if (!vid && !img) {
    showToast('먼저 미리보기할 완성 필름이나 재료를 선택해 주세요.');
    return;
  }
  const titleEl = $('lightboxTitle');
  if (titleEl) titleEl.textContent = $('stageTitle')?.textContent || '완성 필름 크게 보기';
  body.innerHTML = '';
  if (vid) {
    try { vid.pause(); } catch {}
    const bigVid = document.createElement('video');
    bigVid.src = vid.currentSrc || vid.src;
    bigVid.controls = true;
    bigVid.autoplay = true;
    bigVid.playsInline = true;
    bigVid.loop = false;
    body.appendChild(bigVid);
  } else if (img) {
    const bigImg = document.createElement('img');
    bigImg.src = img.currentSrc || img.src;
    bigImg.alt = img.alt || '크게 보기';
    body.appendChild(bigImg);
  }
  refreshSafeGuideInContainer(body);
  syncSafeGuideButtons();
  modal.hidden = false;
}

function toggleSafeGuideOverlay() {
  showSafeGuide = !showSafeGuide;
  syncSafeGuideButtons();
  refreshSafeGuideInContainer($('previewStage'));
  refreshSafeGuideInContainer($('lightboxBody'));
  showToast(showSafeGuide ? '👁 쇼핑라이브 UI 가림선을 표시합니다. (실제 영상 파일에는 안 찍힘)' : '👁 쇼핑라이브 가림선을 숨겼습니다.');
}

$('toggleSafeGuideBtn')?.addEventListener('click', toggleSafeGuideOverlay);
$('toggleLightboxGuideBtn')?.addEventListener('click', toggleSafeGuideOverlay);
$('expandPreviewBtn')?.addEventListener('click', openFilmLightbox);
$('closeLightboxBtn')?.addEventListener('click', closeFilmLightbox);
$('lightboxBackdrop')?.addEventListener('click', closeFilmLightbox);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('filmLightboxModal') && !$('filmLightboxModal').hidden) {
    closeFilmLightbox();
  }
});


// === WIRING_COMPLETE_ALL_FEATURE_BUTTONS ===
// 1) 배경 음악 미리듣기 · 내 MP3 보관함 추가 · 바탕화면 숏츠BGM 폴더 열기
$('openBgmFolderBtn')?.addEventListener('click', () => {
  api('/api/open-folder', {method: 'POST', body: JSON.stringify({target: 'bgm-library'})}).catch(err => showToast(err.message));
});
$('previewBgmBtn')?.addEventListener('click', () => toggleBgmPreview());
$('builtinBgmSelect')?.addEventListener('change', () => {
  if (bgmPreviewAudio && !bgmPreviewAudio.paused) {
    const val = $('builtinBgmSelect').value;
    if (val === 'none') stopBgmPreview();
    else toggleBgmPreview(val);
  }
});
$('addLibraryBgmBtn')?.addEventListener('click', () => $('libraryBgmFileInput')?.click());
$('libraryBgmFileInput')?.addEventListener('change', async () => {
  const input = $('libraryBgmFileInput');
  const file = input?.files?.[0];
  if (!file) return;
  try {
    showToast(`내 음악 보관함에 저장 중: ${file.name}`);
    appState = await api(`/api/bgm/library-upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      body: file,
    });
    renderAll();
    showToast(`💿 [${file.name}] 보관함 추가 완료! (구글드라이브 지오다노_숏츠/_BGM 저장)`);
  } catch (err) {
    showToast(err.message);
  } finally {
    input.value = '';
  }
});

// 2) 첫 3초 후킹 멘트 10개 추천 열기/닫기 & 비우기
$('toggleHookPickerBtn')?.addEventListener('click', () => {
  const box = $('hookCandidatesBox');
  const btn = $('toggleHookPickerBtn');
  if (!box) return;
  box.hidden = !box.hidden;
  if (btn) btn.textContent = box.hidden ? '추천 10개' : '닫기';
});
$('clearHookBtn')?.addEventListener('click', () => {
  if ($('factHookText')) $('factHookText').value = '';
  scheduleSaveFactsAndOptions();
  showToast('후킹 멘트를 비웠습니다. (영상 첫 자막은 기본 상품명으로 시작합니다)');
});

// 3) 트렌드 저격 처방 보기 & 6종 원클릭 자동 세팅
$('toggleTrendDetailBtn')?.addEventListener('click', () => {
  const body = $('trendDetailBody');
  const btn = $('toggleTrendDetailBtn');
  if (!body) return;
  body.hidden = !body.hidden;
  if (btn) btn.textContent = body.hidden ? '처방 보기' : '접기';
});
$('applyTrendBtn')?.addEventListener('click', async () => {
  try {
    appState = await api('/api/trend/apply', {method: 'POST'});
    renderAll();
    showToast('⚡ 트렌드 저격 6종(연출·자막·위치·배속·전환·BGM)이 한 번에 적용되었습니다!');
  } catch (err) {
    showToast(err.message);
  }
});

// 4) 개별 상품 구매 URL 원클릭 붙여넣기 · 비우기 · 통합 스토어 주소 저장
async function saveProductUrlImmediate(rawVal, toastMsg) {
  const input = $('factProductUrlInput');
  const studioInput = $('pubStudioUrlInput');
  const trimmed = String(rawVal ?? input?.value ?? '').trim();
  if (trimmed && !/^https?:\/\//i.test(trimmed)) {
    return showToast('https:// 로 시작하는 상품 주소를 붙여넣어 주세요.');
  }
  try {
    appState = await api('/api/facts/update', {
      method: 'POST',
      body: JSON.stringify({facts: {productUrl: trimmed}}),
    });
    const cleaned = appState?.facts?.productUrl || appState?.publishKit?.effectiveUrl || '';
    if (input) input.value = trimmed ? cleaned : '';
    if (studioInput) studioInput.value = trimmed ? cleaned : '';
    // URL이 바뀌면 쇼츠 설명란·클립 본문·고정댓글을 새 개별 상품 URL로 즉시 재반영
    resetPublishManualEdits(`${appState?.facts?.style || ''}::${appState?.publishKit?.effectiveUrl || ''}`);
    renderPublishKit();
    showToast(toastMsg || (trimmed ? '🔗 추적 꼬리표를 제거한 짧은 개별 상품 URL로 저장·반영했습니다!' : '개별 URL을 비웠습니다 (통합 스토어 주소 사용)'));
  } catch (err) {
    showToast(err.message);
  }
}

$('factProductUrlInput')?.addEventListener('change', () => saveProductUrlImmediate());
$('factProductUrlInput')?.addEventListener('paste', () => {
  setTimeout(() => saveProductUrlImmediate(), 40);
});
$('pasteProductUrlBtn')?.addEventListener('click', async () => {
  try {
    const clipText = (await navigator.clipboard.readText()).trim();
    if (!clipText) return showToast('클립보드가 비어 있습니다. 상품 주소를 먼저 복사(Ctrl+C)해 주세요.');
    await saveProductUrlImmediate(clipText, '📋 개별 상품 URL 붙여넣기 & 품번별 저장 완료!');
  } catch {
    $('factProductUrlInput')?.focus();
    showToast('입력칸을 누르고 Ctrl+V로 붙여넣어 주세요.');
  }
});
$('clearProductUrlBtn')?.addEventListener('click', () => {
  saveProductUrlImmediate('', '개별 URL을 비웠습니다. (통합 스토어 주소를 사용합니다)');
});
$('publishStoreUrlInput')?.addEventListener('change', async () => {
  try {
    appState = await api('/api/publish/settings', {
      method: 'POST',
      body: JSON.stringify({storeUrl: $('publishStoreUrlInput').value}),
    });
    renderPublishKit();
    showToast('🔗 내 스토어 기본 URL이 저장되었습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

// 5) 클립 · 쇼츠 · 릴스 탭 전환 · 본문 직접 수정 보존 · 복사 · 다시 생성
document.querySelectorAll('#publishPlatformTabs button[data-platform]').forEach(btn => {
  btn.addEventListener('click', () => {
    activePublishPlatform = btn.dataset.platform || 'clip';
    renderPublishKit();
  });
});
$('copyPublishTitleBtn')?.addEventListener('click', () => copyTextSafe($('publishTitleOut')?.value, '제목'));
$('copyPublishBodyBtn')?.addEventListener('click', () => copyTextSafe($('publishBodyOut')?.value, '본문·URL·해시태그'));
$('copyPublishCommentBtn')?.addEventListener('click', () => copyTextSafe($('publishCommentOut')?.value, '고정 댓글'));
$('publishTitleOut')?.addEventListener('input', () => {
  if (activePublishPlatform === 'clip') publishManualEdits.clip.title = $('publishTitleOut').value;
  else if (activePublishPlatform === 'shorts') publishManualEdits.shorts.title = $('publishTitleOut').value;
});
$('publishBodyOut')?.addEventListener('input', () => {
  if (activePublishPlatform === 'clip') publishManualEdits.clip.body = $('publishBodyOut').value;
  else if (activePublishPlatform === 'shorts') publishManualEdits.shorts.body = $('publishBodyOut').value;
  else publishManualEdits.reels.body = $('publishBodyOut').value;
});
$('publishCommentOut')?.addEventListener('input', () => {
  if (activePublishPlatform === 'shorts') publishManualEdits.shorts.comment = $('publishCommentOut').value;
});
$('resetPublishTextBtn')?.addEventListener('click', () => {
  resetPublishManualEdits(publishEditsStyleKey);
  renderPublishKit();
  showToast('↻ 현재 품번 기준으로 자동 문구와 해시태그를 다시 생성했습니다.');
});

// 6) 전용 Chrome 3대 플랫폼 로그인 창 열기 & 동시 자동 업로드 준비
$('multiUploadLoginBtn')?.addEventListener('click', async () => {
  const btn = $('multiUploadLoginBtn');
  try {
    const platforms = [];
    if ($('chkUploadClip')?.checked) platforms.push('clip');
    if ($('chkUploadYoutube')?.checked) platforms.push('youtube');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ 여는 중…';
    }
    showToast('🔑 전용 Chrome에 클립 · 쇼츠 로그인 창을 여는 중입니다…');
    appState = await api('/api/publish/open-logins', {
      method: 'POST',
      body: JSON.stringify({platforms: platforms.length ? platforms : ['clip', 'youtube']}),
    });
    renderAll();
    showToast('🔑 전용 Chrome에 로그인 창을 열었습니다! 로그인 후 동시 자동 준비를 눌러주세요.');
  } catch (err) {
    showToast('로그인 창 열기 오류: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔑 로그인';
    }
  }
});

async function runPublishRemotePrepare(platforms = []) {
  const targetPlatforms = (Array.isArray(platforms) ? platforms : []).filter(p => ['clip', 'youtube', 'reels'].includes(p));
  if (!targetPlatforms.length) return showToast('자동 준비할 플랫폼(클립·쇼츠·릴스)을 1개 이상 선택해 주세요.');

  const kit = appState?.publishKit || {};
  // 개별 상품 URL 미입력 시 실수로 기본 스토어 메인 주소로 올라가지 않도록 1회 확인 가드
  if (!kit.usingProductUrl && (targetPlatforms.includes('clip') || targetPlatforms.includes('youtube'))) {
    const proceed = window.confirm(
      '개별 상품 URL이 아직 입력되지 않았습니다.\n'
      + '• [확인]: 기본 스토어 주소로 그대로 자동 준비 진행\n'
      + '• [취소]: 지금 개별 상품 URL 입력칸으로 이동'
    );
    if (!proceed) {
      const studioModal = $('publishStudioModal');
      if (studioModal && !studioModal.hidden) {
        $('pubStudioUrlInput')?.focus();
      } else {
        openPublishStudioModal();
        setTimeout(() => $('pubStudioUrlInput')?.focus(), 60);
      }
      return;
    }
  }

  const tagsRaw = publishManualEdits.shorts.tags ?? kit.shorts?.tagsText ?? '';
  const tagsArr = String(tagsRaw || '').split(',').map(s => s.trim()).filter(Boolean);

  const clipPayload = {
    title: publishManualEdits.clip.title ?? kit.clip?.title ?? '',
    body: publishManualEdits.clip.body ?? kit.clip?.body ?? '',
    attachCover: $('pubStudioClipCoverCheck') ? $('pubStudioClipCoverCheck').checked : true,
  };
  const shortsPayload = {
    title: publishManualEdits.shorts.title ?? kit.shorts?.title ?? '',
    description: publishManualEdits.shorts.body ?? kit.shorts?.description ?? '',
    tags: tagsArr,
    pinnedComment: publishManualEdits.shorts.comment ?? kit.shorts?.pinnedComment ?? '',
  };
  const reelsPayload = {
    caption: publishManualEdits.reels.body ?? kit.reels?.caption ?? '',
  };
  const targetFilename = (previewOverride?.type === 'video' && previewOverride?.title && /\.mp4$/i.test(previewOverride.title))
    ? previewOverride.title
    : (appState?.render?.lastOutput?.filename || appState?.outputs?.[0]?.filename || '');

  showLiveBanner('running', '🚀 전용 Chrome에서 선택한 플랫폼 업로드 화면을 자동 준비합니다…', '연결 중');
  try {
    appState = await api('/api/publish/remote-prepare', {
      method: 'POST',
      body: JSON.stringify({
        platforms: targetPlatforms,
        filename: targetFilename,
        clip: clipPayload,
        shorts: shortsPayload,
        reels: reelsPayload,
      }),
    });
    renderAll();
    refreshState();
  } catch (err) {
    renderAll();
    showLiveBanner('error', `자동 업로드 준비 오류 · ${err.message}`, '', 4500);
    showToast(err.message);
  }
}

$('multiUploadPrepareBtn')?.addEventListener('click', () => {
  const platforms = [];
  if ($('chkUploadClip')?.checked) platforms.push('clip');
  if ($('chkUploadYoutube')?.checked) platforms.push('youtube');
  runPublishRemotePrepare(platforms);
});

// 7) 넓은 2단 클립 · 쇼츠 배포 스튜디오 모달 제어 & 양방향 동기화
function openPublishStudioModal() {
  const modal = $('publishStudioModal');
  if (!modal) return;
  syncPublishStudioModal(appState?.publishKit, appState?.publishSettings || {});
  renderPublishRemoteStatus();
  modal.hidden = false;
  if (!appState?.publishKit?.usingProductUrl) {
    setTimeout(() => $('pubStudioUrlInput')?.focus(), 50);
  }
}

function closePublishStudioModal() {
  const modal = $('publishStudioModal');
  if (modal) modal.hidden = true;
}

$('topbarOpenPublishBtn')?.addEventListener('click', openPublishStudioModal);
$('openPublishStudioBtn')?.addEventListener('click', openPublishStudioModal);
$('openPublishStudioFromCardBtn')?.addEventListener('click', openPublishStudioModal);
// 우측 [클립 · 쇼츠 배포] 헤더를 누르면 좁은 아코디언 대신 넓은 2단 배포 창을 바로 연다
$('publishKitSummary')?.addEventListener('click', (e) => {
  e.preventDefault();
  openPublishStudioModal();
});
$('closePublishStudioBtn')?.addEventListener('click', closePublishStudioModal);
$('pubStudioBackdrop')?.addEventListener('click', closePublishStudioModal);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('publishStudioModal') && !$('publishStudioModal').hidden) {
    closePublishStudioModal();
  }
});

$('pubStudioUrlInput')?.addEventListener('change', () => saveProductUrlImmediate($('pubStudioUrlInput').value));
$('pubStudioUrlInput')?.addEventListener('paste', () => {
  setTimeout(() => saveProductUrlImmediate($('pubStudioUrlInput')?.value), 40);
});
$('pubStudioPasteUrlBtn')?.addEventListener('click', async () => {
  try {
    const clipText = (await navigator.clipboard.readText()).trim();
    if (!clipText) return showToast('클립보드가 비어 있습니다. 상품 주소를 먼저 복사(Ctrl+C)해 주세요.');
    await saveProductUrlImmediate(clipText, '📋 개별 상품 URL 붙여넣기 & 클립·쇼츠 반영 완료!');
  } catch {
    $('pubStudioUrlInput')?.focus();
    showToast('입력칸을 누르고 Ctrl+V로 붙여넣어 주세요.');
  }
});
$('pubStudioClearUrlBtn')?.addEventListener('click', () => {
  saveProductUrlImmediate('', '개별 URL을 비웠습니다. (통합 스토어 주소 사용)');
});
$('pubStudioBaseStoreInput')?.addEventListener('change', async () => {
  try {
    appState = await api('/api/publish/settings', {
      method: 'POST',
      body: JSON.stringify({storeUrl: $('pubStudioBaseStoreInput').value}),
    });
    renderPublishKit();
    showToast('🔗 기본 스토어 URL이 저장되었습니다.');
  } catch (err) {
    showToast(err.message);
  }
});

$('pubStudioClipBody')?.addEventListener('input', () => {
  publishManualEdits.clip.body = $('pubStudioClipBody').value;
  if (activePublishPlatform === 'clip' && $('publishBodyOut')) $('publishBodyOut').value = publishManualEdits.clip.body;
});
$('pubStudioShortsTitle')?.addEventListener('input', () => {
  publishManualEdits.shorts.title = $('pubStudioShortsTitle').value;
  updateShortsTitleCounter(publishManualEdits.shorts.title);
  if (activePublishPlatform === 'shorts' && $('publishTitleOut')) $('publishTitleOut').value = publishManualEdits.shorts.title;
});
$('pubStudioShortsDesc')?.addEventListener('input', () => {
  publishManualEdits.shorts.body = $('pubStudioShortsDesc').value;
  if (activePublishPlatform === 'shorts' && $('publishBodyOut')) $('publishBodyOut').value = publishManualEdits.shorts.body;
});
$('pubStudioShortsTags')?.addEventListener('input', () => {
  publishManualEdits.shorts.tags = $('pubStudioShortsTags').value;
});
$('pubStudioShortsComment')?.addEventListener('input', () => {
  publishManualEdits.shorts.comment = $('pubStudioShortsComment').value;
  if (activePublishPlatform === 'shorts' && $('publishCommentOut')) $('publishCommentOut').value = publishManualEdits.shorts.comment;
});
$('pubStudioReelsBody')?.addEventListener('input', () => {
  publishManualEdits.reels.body = $('pubStudioReelsBody').value;
  if (activePublishPlatform === 'reels' && $('publishBodyOut')) $('publishBodyOut').value = publishManualEdits.reels.body;
});

$('pubStudioResetBtn')?.addEventListener('click', () => {
  resetPublishManualEdits(publishEditsStyleKey);
  renderPublishKit();
  showToast('↻ 클립 · 쇼츠 문구와 검색 태그를 최신 팩트 기준으로 초기화했습니다.');
});
$('pubStudioCopyClipBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioClipBody')?.value, '네이버 클립 본문'));
$('pubStudioCopyShortsTitleBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioShortsTitle')?.value, '유튜브 쇼츠 제목'));
$('pubStudioCopyShortsDescBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioShortsDesc')?.value, '유튜브 쇼츠 설명란'));
$('pubStudioCopyShortsTagsBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioShortsTags')?.value, '유튜브 검색 태그'));
$('pubStudioCopyShortsCommentBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioShortsComment')?.value, '유튜브 고정 댓글'));
$('pubStudioCopyReelsBtn')?.addEventListener('click', () => copyTextSafe($('pubStudioReelsBody')?.value, '인스타 릴스 캡션'));

$('pubStudioRunClipBtn')?.addEventListener('click', () => runPublishRemotePrepare(['clip']));
$('pubStudioRunYoutubeBtn')?.addEventListener('click', () => runPublishRemotePrepare(['youtube']));
$('pubStudioRunBothBtn')?.addEventListener('click', () => runPublishRemotePrepare(['clip', 'youtube']));
$('pubStudioRunReelsBtn')?.addEventListener('click', () => runPublishRemotePrepare(['reels']));
$('pubStudioLoginBtn')?.addEventListener('click', () => $('multiUploadLoginBtn')?.click());

$('pubStudioYtCommentBtn')?.addEventListener('click', async () => {
  const btn = $('pubStudioYtCommentBtn');
  const commentText = ($('pubStudioShortsComment')?.value || appState?.publishKit?.shorts?.pinnedComment || '').trim();
  const titleHint = ($('pubStudioShortsTitle')?.value || appState?.publishKit?.shorts?.title || '').trim();
  if (!commentText) return showToast('입력할 고정 댓글 문구가 비어 있습니다.');
  try {
    navigator.clipboard.writeText(commentText).catch(() => {});
  } catch {}
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ 여는 중…';
    }
    showLiveBanner('running', '💬 전용 Chrome에서 최신 유튜브 쇼츠 댓글창에 고정 댓글을 입력하는 중…', '댓글 준비');
    const res = await api('/api/publish/youtube-comment', {
      method: 'POST',
      body: JSON.stringify({commentText, titleHint}),
    });
    appState = res;
    renderAll();
    const cr = res?.commentResult || {};
    showLiveBanner(cr.ok ? 'done' : 'error', cr.message || '유튜브 댓글창을 열었습니다.', cr.ok ? '완료' : '', 5000);
    showToast(cr.message || '유튜브 댓글창에 고정 댓글을 입력했습니다!');
  } catch (err) {
    showLiveBanner('error', `유튜브 댓글 입력 오류 · ${err.message}`, '', 4500);
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '💬 댓글 자동 입력';
    }
  }
});
