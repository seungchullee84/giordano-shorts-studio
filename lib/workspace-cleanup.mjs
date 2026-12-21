import fs from 'node:fs';
import path from 'node:path';

const TEMP_SUBDIR_RE = /^(?:vids-prebake-|vids-8s-|flow-12s-|flow-multi-|render-|fast-track-\d)/;

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function calcSize(targetPath) {
  const st = safeStat(targetPath);
  if (!st) return 0;
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(targetPath, {withFileTypes: true});
  } catch {
    return 0;
  }
  for (const e of entries) {
    total += calcSize(path.join(targetPath, e.name));
  }
  return total;
}

function normalizePath(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

const SESSION_CONTAINER_KEYS = new Set(['dir', 'sourcesDir', 'flowPrepDir']);

/**
 * 현재 세션 객체에서 참조 중인 실제 파일·캐시 폴더 경로를 모두 수집해 삭제 대상에서 100% 보호한다.
 * (세션 최상위 컨테이너 dir/sourcesDir/flowPrepDir 자체는 활성 워크스페이스 분기에서 별도 보호하므로 제외)
 */
export function collectProtectedPaths(session, rootDir) {
  const rootNorm = normalizePath(rootDir);
  const refs = new Set();
  const visit = (val, key = '') => {
    if (!val) return;
    if (typeof val === 'string') {
      if (SESSION_CONTAINER_KEYS.has(key)) return;
      if (!val.includes(path.sep) && !val.includes('/')) return;
      try {
        const norm = normalizePath(val);
        if (norm === rootNorm || norm.startsWith(rootNorm + path.sep)) {
          refs.add(norm);
        }
      } catch {}
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) visit(item, '');
      return;
    }
    if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val)) visit(v, k);
    }
  };
  visit(session);
  return refs;
}

function isProtectedPath(targetPath, protectedPaths) {
  const norm = normalizePath(targetPath);
  for (const ref of protectedPaths) {
    if (ref === norm || ref.startsWith(norm + path.sep) || norm.startsWith(ref + path.sep)) {
      return true;
    }
  }
  return false;
}

/**
 * showhost-preview 폴더에서 임시 raw WAV는 즉시 제거하고, 미리듣기 WAV는 최신 keepMax개 + 참조본만 유지한다.
 */
export function prunePreviewDir(previewDir, {keepMax = 2, protectedPaths = new Set()} = {}) {
  let removedFiles = 0;
  let freedBytes = 0;
  if (!previewDir || !fs.existsSync(previewDir)) return {removedFiles, freedBytes};
  let entries = [];
  try {
    entries = fs.readdirSync(previewDir, {withFileTypes: true});
  } catch {
    return {removedFiles, freedBytes};
  }
  const previewFiles = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const full = path.join(previewDir, e.name);
    if (isProtectedPath(full, protectedPaths)) continue;
    if (/^showhost-raw-.*\.wav$/i.test(e.name)) {
      const sz = safeStat(full)?.size || 0;
      try {
        fs.rmSync(full, {force: true});
        removedFiles++;
        freedBytes += sz;
      } catch {}
      continue;
    }
    if (/\.wav$/i.test(e.name)) {
      const st = safeStat(full);
      if (st) previewFiles.push({full, mtimeMs: st.mtimeMs, size: st.size});
    }
  }
  previewFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const item of previewFiles.slice(Math.max(0, keepMax))) {
    try {
      fs.rmSync(item.full, {force: true});
      removedFiles++;
      freedBytes += item.size;
    } catch {}
  }
  return {removedFiles, freedBytes};
}

/**
 * 숏츠등록기 workspaces/ 및 outputs/의 미참조 임시 캐시와 오래된 잔여 파일을 안전하게 자동 정리한다.
 * - 현재 세션에서 참조 중인 모든 파일·폴더(assets, fastTrackCache, lastShowhostPreview, lastOutput 등)는 100% 보존한다.
 * - 제작/Vids/연속 큐 진행 중(isBusy=true)에는 정리를 건너뛴다.
 */
export function cleanupWorkspaceStorage({
  rootDir,
  workspacesDir,
  outputsDir,
  session = null,
  isBusy = false,
  nowMs = Date.now(),
  maxWorkspaceAgeMs = 72 * 60 * 60 * 1000,
  keepLatestOutputs = 10,
  maxOutputAgeMs = 72 * 60 * 60 * 1000,
  keepPreviewWavs = 2,
  pruneActiveSources = false,
} = {}) {
  const breakdown = {
    oldWorkspaces: 0,
    activeTempDirs: 0,
    previewWavs: 0,
    oldSources: 0,
    oldOutputs: 0,
  };
  if (isBusy) {
    return {ok: true, skipped: true, reason: 'busy', removedDirs: 0, removedFiles: 0, freedBytes: 0, freedMB: 0, breakdown};
  }

  const protectedPaths = collectProtectedPaths(session, rootDir);
  const activeWsNorm = session?.dir ? normalizePath(session.dir) : '';
  let removedDirs = 0;
  let removedFiles = 0;
  let freedBytes = 0;

  // 1) workspaces/ 정리
  if (workspacesDir && fs.existsSync(workspacesDir)) {
    let wsEntries = [];
    try {
      wsEntries = fs.readdirSync(workspacesDir, {withFileTypes: true});
    } catch {}

    for (const entry of wsEntries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(workspacesDir, entry.name);
      const norm = normalizePath(full);

      if (norm !== activeWsNorm) {
        if (isProtectedPath(full, protectedPaths)) continue;
        const st = safeStat(full);
        if (!st || nowMs - st.mtimeMs < maxWorkspaceAgeMs) continue;
        const sz = calcSize(full);
        try {
          fs.rmSync(full, {recursive: true, force: true});
          removedDirs++;
          freedBytes += sz;
          breakdown.oldWorkspaces += sz;
        } catch {}
        continue;
      }

      // 활성 워크스페이스 내부 정리
      let subEntries = [];
      try {
        subEntries = fs.readdirSync(full, {withFileTypes: true});
      } catch {}

      for (const sub of subEntries) {
        if (!sub.isDirectory()) continue;
        const subFull = path.join(full, sub.name);
        if (sub.name === 'showhost-preview') {
          const res = prunePreviewDir(subFull, {keepMax: keepPreviewWavs, protectedPaths});
          removedFiles += res.removedFiles;
          freedBytes += res.freedBytes;
          breakdown.previewWavs += res.freedBytes;
          continue;
        }
        if (sub.name === 'sources' && pruneActiveSources) {
          let srcEntries = [];
          try {
            srcEntries = fs.readdirSync(subFull, {withFileTypes: true});
          } catch {}
          for (const se of srcEntries) {
            if (!se.isFile()) continue;
            const sf = path.join(subFull, se.name);
            if (isProtectedPath(sf, protectedPaths)) continue;
            const sz = safeStat(sf)?.size || 0;
            try {
              fs.rmSync(sf, {force: true});
              removedFiles++;
              freedBytes += sz;
              breakdown.oldSources += sz;
            } catch {}
          }
          continue;
        }
        if (TEMP_SUBDIR_RE.test(sub.name) && !isProtectedPath(subFull, protectedPaths)) {
          const sz = calcSize(subFull);
          try {
            fs.rmSync(subFull, {recursive: true, force: true});
            removedDirs++;
            freedBytes += sz;
            breakdown.activeTempDirs += sz;
          } catch {}
        }
      }
    }
  }

  // 2) outputs/ 정리 (최신 keepLatestOutputs편 + 72시간 이내 파일 + 현재 lastOutput은 100% 보존)
  if (outputsDir && fs.existsSync(outputsDir)) {
    let outEntries = [];
    try {
      outEntries = fs.readdirSync(outputsDir, {withFileTypes: true});
    } catch {}
    const mp4s = [];
    const allFiles = new Map();
    for (const e of outEntries) {
      if (!e.isFile()) continue;
      const full = path.join(outputsDir, e.name);
      const st = safeStat(full);
      if (!st) continue;
      allFiles.set(e.name, {name: e.name, full, mtimeMs: st.mtimeMs, size: st.size});
      if (/\.mp4$/i.test(e.name)) {
        mp4s.push({name: e.name, full, mtimeMs: st.mtimeMs, size: st.size});
      }
    }
    mp4s.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const keepNames = new Set();
    for (const m of mp4s.slice(0, Math.max(1, keepLatestOutputs))) {
      keepNames.add(m.name);
      keepNames.add(m.name.replace(/\.mp4$/i, '_커버.jpg'));
    }
    if (session?.render?.lastOutput?.filename) {
      keepNames.add(session.render.lastOutput.filename);
      keepNames.add(session.render.lastOutput.filename.replace(/\.mp4$/i, '_커버.jpg'));
    }
    if (session?.render?.lastOutput?.coverFilename) {
      keepNames.add(session.render.lastOutput.coverFilename);
    }

    for (const item of allFiles.values()) {
      if (keepNames.has(item.name)) continue;
      if (isProtectedPath(item.full, protectedPaths)) continue;
      if (nowMs - item.mtimeMs < maxOutputAgeMs) continue;
      try {
        fs.rmSync(item.full, {force: true});
        removedFiles++;
        freedBytes += item.size;
        breakdown.oldOutputs += item.size;
      } catch {}
    }
  }

  return {
    ok: true,
    skipped: false,
    removedDirs,
    removedFiles,
    freedBytes,
    freedMB: Number((freedBytes / (1024 * 1024)).toFixed(1)),
    breakdown,
  };
}
