import http from 'node:http';
import fs from 'node:fs';
import {mkdir, readdir, readFile, stat, unlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import sharp from 'sharp';
import {getEnvironmentStatus, listRegistrarStyles} from './lib/runtime.mjs';
import {
  downloadOfficialColorGroupAssets,
  fetchOfficialColorGroupsByStyle,
  loadProductByInput,
} from './lib/product-loader.mjs';
import {cancelActiveEgoFlow, findFlowEgoTurboPath, isFlatlayProductOnlyImage, runDualAngleEgoFlow, runSingle12sEgoFlow} from './lib/flow-multi-angle.mjs';
import {buildVids8sStylePrompt, cancelActiveEgoVids, resolveVidsMotionPreset, runVids8sEgoFlow, VIDS_MOTION_PRESETS} from './lib/vids-ego.mjs';
import {SFX_PRESETS} from './lib/sfx-synth.mjs';
import {loadLocalMannequinAndVideos} from './lib/local-mannequin-loader.mjs';
import {createOfficialCutout} from './lib/cutout.mjs';
import {
  FLOW_MODELS,
  FLOW_PRESETS,
  GARMENT_CATEGORIES,
  buildFlowPrompt,
  classifyGarmentCategory,
  closeFlowChrome,
  estimateFlowCredits,
  importLatestFlowVideo,
  launchAndPrepareFlow,
  prepareFlowReferenceImage,
  recommendDefaultPreset,
  selectBestFlowReferences,
} from './lib/flow-engine.mjs';
import {
  cancelRemoteFlow,
  inspectRemoteFlowPage,
  openOrConnectRemoteChrome,
  runRemoteFlowPipeline,
} from './lib/flow-remote.mjs';
import {prebakeFastTrackAssets, prebakeVidsHybridAssets, probeMedia, renderShortsVideo} from './lib/video-renderer.mjs';
import {MOTION_STYLE_PRESETS, REGULAR_BBC_PALETTE_IDS, REGULAR_MOTION_STYLE_IDS} from './lib/motion-graphics.mjs';
import {
  buildShowhostScript,
  computeShowhostVoiceSignature,
  DEFAULT_SHOWHOST_SPEED,
  DEFAULT_SHOWHOST_VOICE,
  generateShowhostScriptWithGemini,
  getShowhostTtsStatus,
  hasLegacyScriptDefect,
  normalizeShowhostSpeed,
  synthesizeShowhostAudio,
} from './lib/showhost-tts.mjs';
import {cleanupWorkspaceStorage, prunePreviewDir} from './lib/workspace-cleanup.mjs';
import {generateHookMentions} from './lib/hook-generator.mjs';
import {buildTrendStrategy} from './lib/trend-engine.mjs';
import {
  openPlatformLoginTabs,
  prepareYoutubePinnedComment,
  runMultiPlatformPrepare,
} from './lib/multi-upload-remote.mjs';
import {
  buildPublishKit,
  getSavedProductUrl,
  loadPublishSettingsSync,
  normalizeHttpUrl,
  saveProductUrlForStyle,
  savePublishSettings,
} from './lib/publish-kit.mjs';
import {BUILTIN_BGM_PRESETS, generateBuiltinBgmWav, pickSmartRandomBgm} from './lib/bgm-synth.mjs';
import {
  ensureDesktopBgmDir,
  getDesktopBgmDir,
  listCustomBgmTracks,
  resolveCustomBgmTrack,
  saveCustomBgmBuffer,
} from './lib/bgm-library.mjs';
import {
  copyOutputToDesktop,
  findGoogleDriveDesktopRoot,
  getDesktopOutputsDir,
  loadStorageSettingsSync,
  saveStorageSettings,
  uploadOutputToGoogleDrive,
} from './lib/storage-sync.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const dataDir = path.join(root, 'data');
const workspacesDir = path.join(root, 'workspaces');
const outputsDir = path.join(root, 'outputs');
const flowProfileDir = path.join(dataDir, 'flow-chrome-profile');
const flowDownloadsDir = path.join(dataDir, 'flow-downloads');
const sessionFilePath = path.join(dataDir, 'current-session.json');
const logoPath = path.join(publicDir, 'giordano-official-logo.png');
const bgmPreviewCacheDir = path.join(dataDir, 'bgm-preview-cache');

await mkdir(dataDir, {recursive: true});
await mkdir(workspacesDir, {recursive: true});
await mkdir(outputsDir, {recursive: true});
await mkdir(flowDownloadsDir, {recursive: true});
await mkdir(bgmPreviewCacheDir, {recursive: true});
await ensureDesktopBgmDir();

function createInitialSession() {
  const id = `job-${Date.now()}-${randomBytes(3).toString('hex')}`;
  return {
    id,
    dir: path.join(workspacesDir, id),
    sourcesDir: path.join(workspacesDir, id, 'sources'),
    cutoutsDir: path.join(workspacesDir, id, 'cutouts'),
    flowPrepDir: path.join(workspacesDir, id, 'flow-prep'),
    product: null,
    facts: {
      style: '',
      name: '',
      headline: '',
      hookText: '',
      productUrl: '',
      price: '',
      salePrice: '',
      priceBadge: '',
      priceDisplayMode: 'consumer',
      material: '',
      sellingPoints: [],
      sellingPointItems: [],
      colors: [],
      showLogo: true,
      showColors: true,
      showPrice: true,
    },
    officialColorGroups: [],
    selectedColorTag: '',
    splitColorAssets: [],
    assets: [],
    bgm: null,
    flow: {
      modelId: 'omni-1.2-720p',
      multiAngleMode: 'dual-6s', // 'dual-6s' (방식 B: 대표 1컬러 2구도×6초 1080p) | 'single' (기존 1구도 원테이크)
      angleDurationSec: 6,
      durationSec: 15,
      presetId: 'top-signature-lookbook',
      garmentCategory: 'auto',
      customDirection: '',
      heroAssetId: null,
      secondaryHeroAssetId: null,
      preparedImages: [],
      promptEn: '',
      summaryKo: '',
      status: 'idle',
      busy: false,
      watchingDownloads: false,
      autoChainRender: true,
      message: '',
      actions: [],
    },
    options: {
      mode: 'flow-hybrid', // 'flow-hybrid' | 'motion-lookbook' | 'video-upgrade'
      frameLayout: 'shoppinglive-safe', // 'shoppinglive-safe' | 'top-header-full' | 'letterbox-black' | 'fullscreen'
      captionStyle: 'reels-highlight', // 'reels-highlight' | 'shopping-card' | 'magazine-serif' | 'lookbook-center' | 'impact-shorts' | 'editorial'
      captionPosition: 'safe-lower', // 'safe-lower' | 'mid-lower' | 'upper-title'
      transitionStyle: 'fade', // 'fade' | 'mix' | 'slide-left' | 'slide-up'
      builtinBgm: 'auto-random', // 'auto-random' | 'lounge-pad' | ... | 'none'
      lastRandomBgmId: '',
      includeSplitShowcase: true,
      targetDurationSec: 25.0,
      videoSpeed: 1.3,
      includeEnding: true,
      keepOriginalAudio: false,
      originalVolume: 0.8,
      bgmVolume: 0.65,
      preserveOrder: false,
      studioTone: '#efeae2',
      dynamicPhotoCinema: true,
      motionStyle: 'auto-random',
      lastRandomMotionStyle: '',
      lastRandomBbcPalette: '',
      vidsMotionPreset: 'auto-random',
      lastRandomVidsPreset: '',
      sfxEnabled: true,
      lastUsedSfxIds: [],
      includeSevenDayShipping: true,
      embedCoverThumbnail: true,
      showhostEnabled: true,
      showhostVoice: DEFAULT_SHOWHOST_VOICE,
      showhostSpeed: DEFAULT_SHOWHOST_SPEED,
      showhostScript: '',
    },
    render: {
      busy: false,
      progress: 0,
      stage: '대기',
      error: '',
      lastOutput: null,
    },
    sync: {
      busy: false,
      status: 'idle',
      message: '',
      desktopPath: '',
      driveFolderName: '',
      driveFolderUrl: '',
      lastFilename: '',
    },
    publishRemote: {
      busy: false,
      status: 'idle',
      message: '',
      results: [],
    },
    logs: [],
    fastTrackCache: null,
  };
}

function loadPersistedSession() {
  try {
    if (!fs.existsSync(sessionFilePath)) return createInitialSession();
    const saved = JSON.parse(fs.readFileSync(sessionFilePath, 'utf8'));
    if (!saved || typeof saved !== 'object' || !saved.id) return createInitialSession();
    const base = createInitialSession();
    const merged = {
      ...base,
      ...saved,
      facts: {...base.facts, ...(saved.facts || {})},
      flow: {...base.flow, ...(saved.flow || {})},
      options: {
        ...base.options,
        ...(saved.options || {}),
        // 구버전 비문/중복 패턴이 남은 저장 대본은 로드 시 자동 비워 새 규칙으로 생성되도록 보호
        showhostScript: hasLegacyScriptDefect(saved.options?.showhostScript) ? '' : String(saved.options?.showhostScript || ''),
      },
      render: {
        ...base.render,
        ...(saved.render || {}),
        busy: false, // 재시작 시 이전 실행 중 플래그는 해제
        stage: saved.render?.busy ? '대기' : (saved.render?.stage || '대기'),
      },
      assets: Array.isArray(saved.assets) ? saved.assets.filter(a => a?.filePath && fs.existsSync(a.filePath)) : [],
      bgm: saved.bgm?.filePath && fs.existsSync(saved.bgm.filePath) ? saved.bgm : null,
      logs: Array.isArray(saved.logs) ? saved.logs.slice(0, 60) : [],
    };
    merged.flow.busy = false;
    const savedCache = saved.render?.lastOutput?.fastTrackCache;
    merged.fastTrackCache = (savedCache && typeof savedCache === 'object' && savedCache.dir && fs.existsSync(savedCache.dir))
      ? savedCache
      : null;
    merged.lastShowhostPreview = (saved.lastShowhostPreview?.wavPath && fs.existsSync(saved.lastShowhostPreview.wavPath))
      ? saved.lastShowhostPreview
      : null;
    merged.publishRemote = {
      ...base.publishRemote,
      ...(saved.publishRemote || {}),
      busy: false,
      status: saved.publishRemote?.busy ? 'idle' : (saved.publishRemote?.status || 'idle'),
    };
    merged.sync = {
      ...base.sync,
      ...(saved.sync || {}),
      busy: false,
      status: saved.sync?.busy ? 'idle' : (saved.sync?.status || 'idle'),
    };
    merged.flow.watchingDownloads = false;
    merged.flow.preparedImages = Array.isArray(merged.flow.preparedImages)
      ? merged.flow.preparedImages.filter(p => p && fs.existsSync(p))
      : [];
    if (merged.render.lastOutput?.outputPath && !fs.existsSync(merged.render.lastOutput.outputPath)) {
      merged.render.lastOutput = null;
    }
    return merged;
  } catch {
    return createInitialSession();
  }
}

function saveSessionState() {
  try {
    const tmp = `${sessionFilePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf8');
    fs.renameSync(tmp, sessionFilePath);
  } catch {}
}

let session = loadPersistedSession();

function addLog(message) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  session.logs.unshift({time: `${hh}:${mm}:${ss}`, message});
  if (session.logs.length > 60) session.logs.length = 60;
  saveSessionState();
}

if (!session.logs.length) {
  addLog('지오다노 숏츠등록기가 준비되었습니다. 원본 무손상 · 거짓 정보 0% 모드로 동작합니다.');
} else {
  saveSessionState();
}

function toMediaUrl(filePath) {
  if (!filePath) return null;
  const rel = path.relative(root, filePath).split(path.sep).join('/');
  if (rel.startsWith('..')) return null;
  let ver = '';
  try {
    if (fs.existsSync(filePath)) {
      ver = `?v=${Math.floor(fs.statSync(filePath).mtimeMs)}`;
    }
  } catch {}
  return `/media/${rel.split('/').map(encodeURIComponent).join('/')}${ver}`;
}

async function buildPreparedFlowImages() {
  const rawImageAssets = session.assets.filter(a => a.enabled !== false && a.mediaType === 'image');
  if (!rawImageAssets.length) {
    session.flow.preparedImages = [];
    return [];
  }

  await mkdir(session.flowPrepDir, {recursive: true});
  let ordered = await selectBestFlowReferences(rawImageAssets, {preserveOrder: session.options.preserveOrder, maxCount: 4});

  // 사용자가 직접 지정한 대표 시작 사진(heroAssetId)이 있으면 무조건 1번으로 배치
  if (session.flow.heroAssetId) {
    const hero = rawImageAssets.find(a => a.id === session.flow.heroAssetId);
    if (hero) {
      ordered = [hero, ...ordered.filter(a => a.id !== hero.id)].slice(0, 4);
    } else {
      session.flow.heroAssetId = ordered[0]?.id || null;
    }
  } else {
    session.flow.heroAssetId = ordered[0]?.id || null;
  }

  const styleTag = (session.facts.style || 'item').replace(/[^a-zA-Z0-9가-힣]/g, '').slice(0, 10) || '상품';
  const prepared = [];
  for (let i = 0; i < ordered.length; i++) {
    const asset = ordered[i];
    const fileLabel = i === 0
      ? `1번_시작프레임_${styleTag}.jpg`
      : `${i + 1}번_보조참고_${styleTag}.jpg`;
    const out = path.join(session.flowPrepDir, fileLabel);
    await prepareFlowReferenceImage(asset.filePath, out, {isCutout: false, studioTone: session.options.studioTone});
    prepared.push(out);
  }
  session.flow.preparedImages = prepared;
  return prepared;
}

let downloadWatchTimer = null;
let downloadWatchBaseline = new Map();
let downloadWatchStartedAt = 0;
const pendingSizeMap = new Map();

async function snapshotDownloadVideos() {
  const dirs = [flowDownloadsDir, path.join(os.homedir(), 'Downloads')];
  const map = new Map();
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const entries = await readdir(dir, {withFileTypes: true});
      for (const e of entries) {
        if (!e.isFile() || !/\.(mp4|mov|webm)$/i.test(e.name)) continue;
        const full = path.join(dir, e.name);
        const st = await stat(full);
        map.set(full, {mtimeMs: st.mtimeMs, size: st.size});
      }
    } catch {}
  }
  return map;
}

function stopFlowDownloadWatcher() {
  if (downloadWatchTimer) {
    clearInterval(downloadWatchTimer);
    downloadWatchTimer = null;
  }
  pendingSizeMap.clear();
  session.flow.watchingDownloads = false;
}

async function handleDetectedFlowVideo(videoFullPath) {
  stopFlowDownloadWatcher();
  await mkdir(session.sourcesDir, {recursive: true});
  const ext = path.extname(videoFullPath) || '.mp4';
  const destName = `flow-auto-${Date.now()}${ext}`;
  const destPath = path.join(session.sourcesDir, destName);
  fs.copyFileSync(videoFullPath, destPath);

  const probe = await probeMedia(destPath).catch(() => ({duration: session.flow.durationSec || 15, width: 1080, height: 1920}));
  // 이전에 등록된 Flow 영상이 있으면 중복 재생 방지를 위해 자동 비활성화 후 새 영상을 1번에 배치
  for (const a of session.assets) {
    if (a.kind === 'flow') a.enabled = false;
  }


  session.assets.unshift({
    id: `flow-${Date.now()}`,
    kind: 'flow',
    mediaType: 'video',
    label: `Google Flow AI 영상 (${probe.duration || session.flow.durationSec}초)`,
    filename: destName,
    originalName: path.basename(videoFullPath),
    filePath: destPath,
    width: probe.width,
    height: probe.height,
    sourceDurationSec: probe.duration || session.flow.durationSec,
    enabled: true,
    durationSec: Math.min(15, probe.duration || session.flow.durationSec),
    trimStart: 0,
    trimEnd: Number(Math.min(15, probe.duration || session.flow.durationSec).toFixed(1)),
  });

  session.flow.status = 'completed';
  session.flow.message = `새 Flow 다운로드 감지 완료(${path.basename(videoFullPath)})! 자막·로고·컬러칩 최종 합성을 시작합니다…`;
  addLog(`새 Flow 영상 자동 감지 및 등록 완료: ${path.basename(videoFullPath)}`);
  saveSessionState();

  if (session.flow.autoChainRender !== false && !session.render.busy) {
    try {
      session.render = {busy: true, progress: 5, stage: 'Flow 영상 감지 → 한글 자막·로고·컬러칩 최종 합성 중…', error: '', lastOutput: session.render.lastOutput};
      saveSessionState();
      const renderWorkDir = path.join(session.dir, `render-${Date.now()}`);
      const outResult = await renderShortsVideo({
        assets: session.assets.filter(a => a.enabled !== false),
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        options: {...session.options, splitColorAssets: session.splitColorAssets || []},
        bgmPath: await resolveEffectiveBgmPath(),
        workDir: renderWorkDir,
        outputsDir,
        logoPath,
        onProgress: (stage, progress) => {
          session.render.stage = stage;
          session.render.progress = progress;
          addLog(stage);
        },
      });
      session.render = {busy: false, progress: 100, stage: '자동 제작 완료!', error: '', lastOutput: outResult};
      session.flow.message = `🎉 최종 숏츠 완성! (${outResult.filename}) 우측 미리보기에서 바로 확인하세요.`;
      addLog(`최종 숏츠 자동 완성: ${outResult.filename}`);
      saveSessionState();
      void syncCompletedOutput(outResult);
    } catch (err) {
      session.render = {busy: false, progress: 0, stage: '제작 오류', error: err.message, lastOutput: session.render.lastOutput};
      addLog(`자동 합성 오류: ${err.message}`);
      saveSessionState();
    }
  }
}

async function startFlowDownloadWatcher() {
  stopFlowDownloadWatcher();
  await mkdir(flowDownloadsDir, {recursive: true});
  downloadWatchBaseline = await snapshotDownloadVideos();
  downloadWatchStartedAt = Date.now();
  session.flow.watchingDownloads = true;
  saveSessionState();

  downloadWatchTimer = setInterval(async () => {
    try {
      // 최대 35분 후 자동 종료
      if (Date.now() - downloadWatchStartedAt > 35 * 60 * 1000) {
        stopFlowDownloadWatcher();
        session.flow.message = '다운로드 자동 감시 대기 시간이 종료되었습니다. 필요 시 [수동 다운로드 영상 불러오기]를 눌러주세요.';
        saveSessionState();
        return;
      }

      const current = await snapshotDownloadVideos();
      for (const [full, info] of current.entries()) {
        const base = downloadWatchBaseline.get(full);
        const isNew = info.mtimeMs >= (downloadWatchStartedAt - 1500) && (!base || info.mtimeMs > base.mtimeMs + 1000);
        if (!isNew) continue;
        if (info.size < 100 * 1024) continue; // 아직 다운로드 초기 단계
        if (fs.existsSync(`${full}.crdownload`) || fs.existsSync(`${full}.part`)) continue;

        const prevSize = pendingSizeMap.get(full);
        if (prevSize === undefined || prevSize !== info.size) {
          pendingSizeMap.set(full, info.size);
          continue; // 다음 틱에 파일 크기가 안정화되었는지 한 번 더 확인
        }

        await handleDetectedFlowVideo(full);
        return;
      }
    } catch {}
  }, 1800);
}

async function listOutputs() {
  try {
    const entries = await readdir(outputsDir, {withFileTypes: true});
    const list = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/\.mp4$/i.test(entry.name)) continue;
      const full = path.join(outputsDir, entry.name);
      const st = await stat(full);
      list.push({
        filename: entry.name,
        url: toMediaUrl(full),
        sizeBytes: st.size,
        updatedAt: st.mtime.toISOString(),
      });
    }
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list.slice(0, 15);
  } catch {
    return [];
  }
}

async function syncCompletedOutput(outResult, {forceDesktop = false, forceDrive = false} = {}) {
  const mp4Path = outResult?.outputPath || outResult?.filePath || '';
  if (!mp4Path || !fs.existsSync(mp4Path)) return;
  const filename = outResult?.filename || path.basename(mp4Path);
  const storage = loadStorageSettingsSync(dataDir);

  let desktopSaved = false;
  let desktopPath = '';
  const coverPath = outResult?.coverPath && fs.existsSync(outResult.coverPath) ? outResult.coverPath : '';
  if (storage.autoCopyDesktop !== false || forceDesktop) {
    try {
      const desk = await copyOutputToDesktop(mp4Path, storage);
      desktopSaved = true;
      desktopPath = desk.destPath;
      if (coverPath) {
        await copyOutputToDesktop(coverPath, storage).catch(() => {});
      }
      addLog(`컴퓨터 바탕화면 [${storage.desktopFolderName}] 저장 완료: ${filename}${coverPath ? ' (+커버.jpg)' : ''}`);
    } catch (err) {
      addLog(`바탕화면 복사 오류(outputs 원본은 보존됨): ${err.message}`);
    }
  }

  const shouldDrive = storage.autoSyncGoogleDrive !== false || forceDrive;
  if (!shouldDrive) {
    session.sync = {
      busy: false,
      status: desktopSaved ? 'completed' : 'idle',
      message: desktopSaved ? `💾 컴퓨터 [${storage.desktopFolderName}] 저장 완료` : '',
      desktopPath,
      driveFolderName: storage.driveFolderName,
      driveFolderUrl: storage.driveFolderUrl || 'https://drive.google.com/drive/my-drive',
      lastFilename: filename,
    };
    saveSessionState();
    return;
  }

  session.sync = {
    busy: true,
    status: 'running',
    message: `☁ Google 드라이브 [${storage.driveFolderName}] 자동 업로드 중…`,
    desktopPath,
    driveFolderName: storage.driveFolderName,
    driveFolderUrl: storage.driveFolderUrl || 'https://drive.google.com/drive/my-drive',
    lastFilename: filename,
  };
  saveSessionState();

  try {
    const res = await uploadOutputToGoogleDrive(mp4Path, {
      settings: storage,
      profileDir: flowProfileDir,
      onStatus: (msg) => {
        session.sync.message = `☁ ${msg}`;
        addLog(msg);
      },
    });
    if (res.ok && coverPath && res.method !== 'chrome-web') {
      // 로컬 Google Drive 동기화 폴더일 때는 커버 썸네일(.jpg)도 0.05초 함께 복사!
      await uploadOutputToGoogleDrive(coverPath, {settings: storage, profileDir: flowProfileDir, onStatus: () => {}}).catch(() => {});
    }
    if (res.ok) {
      session.sync = {
        busy: false,
        status: 'completed',
        message: desktopSaved
          ? `💾 컴퓨터 + ☁ Google 드라이브 [${res.folderName}] 동시 저장 완료!`
          : `☁ Google 드라이브 [${res.folderName}] 업로드 완료!`,
        desktopPath,
        driveFolderName: res.folderName,
        driveFolderUrl: res.folderUrl || storage.driveFolderUrl,
        lastFilename: filename,
      };
      addLog(session.sync.message);
    } else {
      session.sync = {
        busy: false,
        status: res.status || 'error',
        message: desktopSaved
          ? `💾 컴퓨터 저장 완료 · 드라이브: ${res.message}`
          : res.message,
        desktopPath,
        driveFolderName: res.folderName || storage.driveFolderName,
        driveFolderUrl: res.folderUrl || storage.driveFolderUrl,
        lastFilename: filename,
      };
      addLog(`Google 드라이브 동기화 알림: ${res.message}`);
    }
  } catch (err) {
    session.sync = {
      busy: false,
      status: 'error',
      message: desktopSaved
        ? `💾 컴퓨터 저장 완료 · 드라이브 오류: ${err.message}`
        : `드라이브 오류: ${err.message}`,
      desktopPath,
      driveFolderName: storage.driveFolderName,
      driveFolderUrl: storage.driveFolderUrl,
      lastFilename: filename,
    };
    addLog(`Google 드라이브 업로드 오류: ${err.message}`);
  }
  saveSessionState();
}

async function resolveBgmForRender({preserveBgmId = ''} = {}) {
  if (session.bgm?.filePath && fs.existsSync(session.bgm.filePath)) {
    return {bgmPath: session.bgm.filePath, builtinBgm: session.options?.builtinBgm || 'auto-random', pickedLabel: session.bgm.originalName};
  }
  let sel = String(session.options?.builtinBgm || 'auto-random').trim();
  if ((!sel || sel === 'auto-random') && preserveBgmId) {
    sel = String(preserveBgmId).trim();
  }
  if (!sel || sel === 'auto-random') {
    const customs = await listCustomBgmTracks(dataDir).catch(() => []);
    const pickedId = pickSmartRandomBgm({
      productName: session.facts?.headline || session.facts?.name || '',
      category: session.flow?.garmentCategory || '',
      lastBgmId: session.options?.lastRandomBgmId || '',
      customTrackIds: customs.map(c => c.id),
    });
    session.options.lastRandomBgmId = pickedId;
    sel = pickedId;
    const label = BUILTIN_BGM_PRESETS[pickedId]?.label || customs.find(c => c.id === pickedId)?.label || pickedId;
    addLog(`🎵 자동 랜덤 BGM 선택: ${label}`);
  }
  if (sel.startsWith('custom:')) {
    const track = await resolveCustomBgmTrack(sel, dataDir);
    if (track?.filePath && fs.existsSync(track.filePath)) {
      return {bgmPath: track.filePath, builtinBgm: sel, pickedLabel: track.label};
    }
  }
  return {bgmPath: null, builtinBgm: sel, pickedLabel: BUILTIN_BGM_PRESETS[sel]?.label || sel};
}

async function resolveEffectiveBgmPath() {
  const sel = String(session.options?.builtinBgm || '').trim();
  if (sel.startsWith('custom:')) {
    const track = await resolveCustomBgmTrack(sel, dataDir);
    if (track?.filePath && fs.existsSync(track.filePath)) return track.filePath;
  }
  if (session.bgm?.filePath && fs.existsSync(session.bgm.filePath)) {
    return session.bgm.filePath;
  }
  return null;
}

function getReusablePreviewShowhostResult({
  scriptText = '',
  voice = DEFAULT_SHOWHOST_VOICE,
  speed = DEFAULT_SHOWHOST_SPEED,
} = {}) {
  const prev = session.lastShowhostPreview;
  if (!prev?.sig || !prev?.wavPath || !fs.existsSync(prev.wavPath)) return null;
  const targetSig = computeShowhostVoiceSignature({scriptText, voice, speed});
  if (!targetSig || targetSig !== prev.sig) return null;
  return {
    wavPath: prev.wavPath,
    voice: prev.voice,
    voiceName: prev.voiceName,
    speed: prev.speed,
    durationSec: prev.durationSec,
    lines: Array.isArray(prev.lines) ? prev.lines : [],
    lineTimings: Array.isArray(prev.lineTimings) ? prev.lineTimings : [],
  };
}

function runAutoWorkspaceCleanup({pruneActiveSources = false, silent = false} = {}) {
  const isBusy = Boolean(session.render?.busy || session.flow?.busy || batchQueue.busy);
  const res = cleanupWorkspaceStorage({
    rootDir: root,
    workspacesDir,
    outputsDir,
    session,
    isBusy,
    pruneActiveSources,
  });
  if (!silent && !res.skipped && (res.removedDirs > 0 || res.removedFiles > 0)) {
    addLog(`🧹 자동 용량 정리: 임시 파일 ${res.removedDirs + res.removedFiles}건 삭제 (${res.freedMB}MB 확보)`);
  }
  return res;
}

const batchQueue = {
  busy: false,
  stopRequested: false,
  mode: 'vids-8s',
  currentIndex: -1,
  items: [],
  startedAt: 0,
  finishedAt: 0,
};

function parseBatchStyleCodes(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;|\r\n]+/);
  const out = [];
  const seen = new Set();
  for (const token of arr) {
    const m = String(token || '').match(/\d{6}/);
    if (!m) continue;
    const code = m[0];
    if (seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= 10) break;
  }
  return out;
}

async function runBatchQueueWorker(activePort) {
  const baseUrl = `http://127.0.0.1:${activePort}`;
  try {
    for (let i = 0; i < batchQueue.items.length; i++) {
      if (batchQueue.stopRequested) {
        for (let j = i; j < batchQueue.items.length; j++) {
          if (batchQueue.items[j].status === 'pending') {
            batchQueue.items[j].status = 'cancelled';
            batchQueue.items[j].message = '사용자 중지';
          }
        }
        break;
      }

      batchQueue.currentIndex = i;
      const item = batchQueue.items[i];
      item.status = 'running';
      item.message = '품번 정보·사진 수집 중…';
      addLog(`📋 연속 제작 [${i + 1}/${batchQueue.items.length}] ${item.style} 시작`);

      try {
        session.render.error = '';
        session.flow.status = 'idle';
        session.flow.message = '';
        const loadRes = await fetch(`${baseUrl}/api/load-product`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'x-batch-worker': '1'},
          body: JSON.stringify({input: item.style}),
        });
        const loadJson = await loadRes.json().catch(() => ({}));
        if (!loadRes.ok) {
          throw new Error(loadJson.error || `품번 불러오기 실패 (${loadRes.status})`);
        }
        item.name = session.product?.name || session.facts?.headline || item.style;
        item.message = batchQueue.mode === 'photos-only' ? '사진 전용 숏츠 제작 중…' : 'Google Vids 10초(교차편집) + 최종 합성 중…';

        const prevFilename = session.render?.lastOutput?.filename || '';
        const genUrl = batchQueue.mode === 'photos-only' ? `${baseUrl}/api/render` : `${baseUrl}/api/vids/generate-8s`;
        const genBody = batchQueue.mode === 'photos-only'
          ? {photosOnly: true, dynamicPhotoCinema: true}
          : {durationSec: 10, autoChainRender: true};

        const genRes = await fetch(genUrl, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'x-batch-worker': '1'},
          body: JSON.stringify(genBody),
        });
        const genJson = await genRes.json().catch(() => ({}));
        if (!genRes.ok) {
          throw new Error(genJson.error || `영상 제작 시작 실패 (${genRes.status})`);
        }

        // 현재 품번의 Vids/렌더 완료 대기 (최대 4분)
        const deadline = Date.now() + 240000;
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 1200));
          if (!session.flow.busy && !session.render.busy) break;
        }
        if (session.flow.busy || session.render.busy) {
          throw new Error('제작 시간이 초과되었습니다(4분).');
        }
        if (session.render.error) {
          throw new Error(session.render.error);
        }
        if (session.flow.status === 'error' && session.flow.message) {
          throw new Error(session.flow.message);
        }

        const out = session.render?.lastOutput;
        if (out?.filename && out.filename !== prevFilename) {
          item.status = 'done';
          item.filename = out.filename;
          item.coverFilename = out.coverFilename || '';
          item.durationSec = out.durationSec || 0;
          item.message = `완료 (${out.durationSec || 0}초 · ${((out.sizeBytes || 0) / (1024 * 1024)).toFixed(1)}MB)`;
          addLog(`✅ 연속 제작 [${i + 1}/${batchQueue.items.length}] ${item.style} 완료: ${out.filename}`);
        } else {
          throw new Error('완성 영상 파일이 확인되지 않았습니다.');
        }
      } catch (err) {
        item.status = 'error';
        item.error = String(err?.message || '오류');
        item.message = `실패: ${item.error.slice(0, 60)}`;
        addLog(`❌ 연속 제작 [${i + 1}/${batchQueue.items.length}] ${item.style} 실패: ${item.error}`);
      }
    }
  } finally {
    batchQueue.busy = false;
    batchQueue.currentIndex = -1;
    batchQueue.finishedAt = Date.now();
    const okCount = batchQueue.items.filter(x => x.status === 'done').length;
    addLog(`📋 다중 품번 연속 제작 종료: ${okCount}/${batchQueue.items.length}편 완성`);
  }
}

async function buildClientState() {
  const env = getEnvironmentStatus();
  const recentStyles = await listRegistrarStyles(12);
  const outputs = await listOutputs();
  const storage = loadStorageSettingsSync(dataDir);
  const customBgmTracks = await listCustomBgmTracks(dataDir);
  const publishSettings = loadPublishSettingsSync(dataDir);
  return {
    sessionId: session.id,
    env,
    recentStyles,
    flowModels: Object.values(FLOW_MODELS),
    flowPresets: Object.values(FLOW_PRESETS),
    builtinBgmPresets: Object.values(BUILTIN_BGM_PRESETS),
    motionStylePresets: Object.values(MOTION_STYLE_PRESETS),
    vidsMotionPresets: VIDS_MOTION_PRESETS,
    sfxPresets: Object.values(SFX_PRESETS),
    customBgmTracks,
    desktopBgmDir: getDesktopBgmDir(),
    showhostTts: getShowhostTtsStatus(),
    batchQueue: {
      busy: batchQueue.busy,
      stopRequested: batchQueue.stopRequested,
      mode: batchQueue.mode,
      currentIndex: batchQueue.currentIndex,
      items: batchQueue.items.map(x => ({...x})),
    },
    autoShowhostScript: (session.product || session.facts?.headline || session.facts?.name)
      ? buildShowhostScript(session.facts, {includeSevenDayShipping: session.options?.includeSevenDayShipping !== false}).fullText
      : '',
    product: session.product,
    facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
    trendStrategy: session.product || session.facts?.headline || session.facts?.name
      ? buildTrendStrategy({
        product: session.product,
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        garmentCategory: session.flow?.garmentCategory || 'auto',
      })
      : null,
    hookCandidates: session.product || session.facts?.headline || session.facts?.name
      ? generateHookMentions({
        product: session.product,
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        garmentCategory: session.flow?.garmentCategory || 'auto',
      })
      : [],
    assets: session.assets.map(a => ({
      ...a,
      url: toMediaUrl(a.filePath),
      cutoutUrl: toMediaUrl(a.cutoutPath),
    })),
    officialColorGroups: (session.officialColorGroups || []).map(g => ({
      colorTag: g.colorTag,
      colorName: g.colorName,
      cleanName: g.cleanName,
      hex: g.hex,
      count: g.count,
      previewUrl: g.previewUrl,
    })),
    selectedColorTag: session.selectedColorTag || '',
    hasEgoFlow: Boolean(findFlowEgoTurboPath()),
    bgm: session.bgm ? {
      filename: session.bgm.filename,
      originalName: session.bgm.originalName,
      url: toMediaUrl(session.bgm.filePath),
    } : null,
    flow: {
      ...session.flow,
      resolvedCategory: (session.flow.garmentCategory && GARMENT_CATEGORIES[session.flow.garmentCategory])
        ? session.flow.garmentCategory
        : classifyGarmentCategory({...session.product, ...session.facts}),
      estimatedCredits: estimateFlowCredits(session.flow.modelId, session.flow.durationSec),
      liveSnapUrl: (session.flow.liveSnapPath && fs.existsSync(session.flow.liveSnapPath))
        ? toMediaUrl(session.flow.liveSnapPath)
        : null,
      step: session.flow.step || 0,
      progress: session.flow.progress || 0,
      preparedImages: session.flow.preparedImages.map(p => ({
        filename: path.basename(p),
        url: toMediaUrl(p),
      })),
    },
    options: session.options,
    render: {
      ...session.render,
      lastOutput: session.render.lastOutput ? {
        ...session.render.lastOutput,
        url: toMediaUrl(session.render.lastOutput.outputPath),
      } : null,
    },
    publishSettings,
    publishKit: buildPublishKit({
      product: session.product,
      facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
      garmentCategory: session.flow?.garmentCategory || 'auto',
      publishSettings,
    }),
    storage,
    sync: session.sync,
    publishRemote: session.publishRemote,
    desktopOutputsDir: getDesktopOutputsDir(storage.desktopFolderName),
    hasDesktopDriveSync: Boolean(findGoogleDriveDesktopRoot()),
    outputs,
    logs: session.logs,
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('요청 크기가 너무 큽니다.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

async function readBinaryBody(req, maxBytes = 250 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('업로드 파일은 250MB 이하만 지원합니다.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function mimeForExt(ext) {
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
  };
  return map[ext.toLowerCase()] || 'application/octet-stream';
}

function serveMediaFile(req, res, absolutePath, forceDownload = false) {
  const resolved = path.resolve(absolutePath);
  const allowedRoots = [path.resolve(workspacesDir), path.resolve(outputsDir), path.resolve(publicDir)];
  if (!allowedRoots.some(r => resolved.startsWith(r + path.sep) || resolved === r)) {
    return sendJson(res, 403, {error: '접근이 허용되지 않은 경로입니다.'});
  }
  if (!fs.existsSync(resolved)) {
    return sendJson(res, 404, {error: '파일을 찾을 수 없습니다.'});
  }
  const st = fs.statSync(resolved);
  const ext = path.extname(resolved);
  const contentType = mimeForExt(ext);
  const range = req.headers.range;

  if (!forceDownload && range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), st.size - 1) : st.size - 1;
      if (start <= end && start < st.size) {
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(resolved, {start, end}).pipe(res);
        return;
      }
    }
  }

  const headers = {
    'Content-Length': String(st.size),
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  };
  if (forceDownload) {
    const encodedName = encodeURIComponent(path.basename(resolved));
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodedName}`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/state') {
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/load-product') {
      const isBatchWorker = req.headers['x-batch-worker'] === '1';
      if ((batchQueue.busy && !isBatchWorker) || session.render.busy || session.flow.busy) {
        return sendJson(res, 409, {error: '영상 제작 또는 연속 예약이 진행 중입니다. 완료 후 품번을 변경해 주세요.'});
      }
      const body = await readJsonBody(req);
      const rawInput = body.input ?? body.query ?? '';
      addLog(`품번/주소 조회 시작: ${rawInput}`);
      const loaded = await loadProductByInput(rawInput, session.sourcesDir);

      // 다른 품번을 새로 불러오면 이전 품번 에셋을 100% 비우고, 같은 품번 재조회 시에만 직접 업로드 파일 유지
      const prevStyle = String(session.facts?.style || '').trim();
      const nextStyle = String(loaded.product?.style || '').trim();
      const isSameStyle = Boolean(prevStyle && nextStyle && prevStyle === nextStyle);
      if (!isSameStyle) {
        session.fastTrackCache = null;
        session.lastShowhostPreview = null;
      }
      const manualAssets = isSameStyle
        ? session.assets.filter(
          a => a.kind !== 'official' && a.kind !== 'flow' && a.kind !== 'split-color'
            && !/^(?:official-|other-color-|split-color-|mannequin-auto-|style-video-|flow-)/.test(a.id)
        )
        : [];
      stopFlowDownloadWatcher();
      session.options.preserveOrder = false;
      session.flow.status = 'ready';
      session.flow.message = '';
      session.flow.actions = [];

      // 공식몰 사진 해시 수집 (사진폴더와 동일 파일 중복 방지)
      const existingHashes = new Set();
      for (const a of loaded.assets) {
        try {
          if (fs.existsSync(a.filePath)) {
            existingHashes.add(createHash('sha256').update(fs.readFileSync(a.filePath)).digest('hex'));
          }
        } catch {}
      }

      // 상품등록기사진폴더(정면 인식된 마네킨 2~3장만) + 상품영상 폴더(품번 일치 영상 1개) 자동 수집 (원본 무손상 복사)
      const localPack = await loadLocalMannequinAndVideos(loaded.product.style, session.sourcesDir, {
        existingHashes,
        maxMannequins: 3,
      });

      const activeOfficial = loaded.assets.length;
      const activeMannequin = localPack.mannequinAssets.length;
      const activeVideos = localPack.videoAssets.filter(a => a.enabled).length;

      session.product = loaded.product;
      // 딱 황금 비율(품번 영상 0~1 + 공식몰 모델 3장 + 마네킨 정면 2~3장)만 깔끔하게 배치
      session.assets = [
        ...localPack.videoAssets.filter(a => a.enabled),
        ...loaded.assets,
        ...localPack.mannequinAssets,
        ...manualAssets,
      ];
      const formattedPrice = Number.isFinite(loaded.product.consumerPrice) && loaded.product.consumerPrice > 0
        ? `${loaded.product.consumerPrice.toLocaleString('ko-KR')}원`
        : '';
      const loadedPoints = [...(loaded.product.sellingPoints || [])];
      session.facts = {
        style: loaded.product.style || '',
        gender: loaded.product.gender || '',
        name: loaded.product.name || '',
        headline: loaded.product.rawName || loaded.product.name || '',
        price: formattedPrice,
        salePrice: '',
        priceBadge: '',
        priceDisplayMode: formattedPrice ? 'consumer' : 'hide',
        material: loaded.product.material || '',
        sellingPoints: loadedPoints,
        sellingPointItems: loadedPoints.map(text => ({text, enabled: true})),
        colors: [...(loaded.product.colors || [])],
        showLogo: true,
        showColors: (loaded.product.colors || []).length > 0,
        showPrice: Boolean(formattedPrice),
      };
      session.selectedColorTag = '';
      session.splitColorAssets = [];
      session.fastTrackCache = null;
      session.render.lastOutput = null; // 새 품번 로드 시 이전 품번 영상이 미리보기에 남지 않도록 초기화 (outputs/목록은 보존)
      try {
        const colorGal = await fetchOfficialColorGroupsByStyle(loaded.product.sourceUrl || loaded.product.style);
        session.officialColorGroups = colorGal.groups || [];
      } catch {
        session.officialColorGroups = [];
      }
      addLog(
        `${loaded.product.sourceLabel} 완료 — 공식몰 모델 ${activeOfficial}장` +
        (session.officialColorGroups.length ? ` · 공식몰 컬러 멀티구도 ${session.officialColorGroups.length}색상 확보` : '') +
        (activeMannequin ? ` · 사진폴더 마네킨 정면 ${activeMannequin}장` : '') +
        (activeVideos ? ` · 품번 영상 ${activeVideos}개` : '') +
        ' 자동 선별 완료'
      );

      const detectedCategory = classifyGarmentCategory({...loaded.product, ...session.facts});
      const autoHooks = generateHookMentions({
        product: loaded.product,
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        garmentCategory: detectedCategory,
      });
      session.facts.hookText = autoHooks[0]?.text || '';
      session.facts.productUrl = getSavedProductUrl(dataDir, session.facts.style);
      session.flow.garmentCategory = 'auto';
      session.flow.presetId = recommendDefaultPreset(detectedCategory, loaded.product);

      const promptData = buildFlowPrompt({
        product: {...(session.product || {}), ...session.facts},
        assets: session.assets,
        modelId: session.flow.modelId,
        durationSec: session.flow.durationSec,
        presetId: session.flow.presetId,
        customDirection: session.flow.customDirection,
        garmentCategory: session.flow.garmentCategory,
      });
      // 모델 착장 컷만 시작 프레임으로 우선 배정 + 사람 없는 단품 누끼 컷은 자동 회피/실제 모델 멀티구도 자동 보완!
      let firstModelAsset = null;
      for (const a of session.assets) {
        if (a.enabled !== false && a.mediaType === 'image' && fs.existsSync(a.filePath)) {
          const isFlat = await isFlatlayProductOnlyImage(a.filePath);
          if (isFlat && a.kind === 'official') {
            a.enabled = false;
            a.label = `${a.label} (단품·자동제외)`;
          } else if (!isFlat && !firstModelAsset) {
            firstModelAsset = a;
          }
        }
      }
      // 만약 기본 3장이 모두 단품 누끼 컷뿐이었고 공식몰 컬러별 멀티구도가 있다면, 자동으로 1번 대표 컬러 실제 모델 구도를 불러옴!
      if (!firstModelAsset && session.officialColorGroups?.length) {
        const bestColor = [...session.officialColorGroups].sort((a, b) => (b.count || 0) - (a.count || 0))[0];
        if (bestColor) {
          try {
            const {assets: angleAssets, splitColorAssets} = await downloadOfficialColorGroupAssets(bestColor, session.officialColorGroups, session.sourcesDir);
            if (angleAssets.length) {
              const nonOfficial = session.assets.filter(a => a.kind !== 'official');
              session.assets = [...angleAssets, ...nonOfficial];
              session.selectedColorTag = bestColor.colorTag;
              session.splitColorAssets = splitColorAssets;
              for (const a of angleAssets) {
                if (!(await isFlatlayProductOnlyImage(a.filePath))) { firstModelAsset = a; break; }
              }
              addLog(`단품 누끼 컷 대신 [${bestColor.cleanName}] 본사 모델 착장 ${angleAssets.length}구도를 자동 로드했습니다.`);
            }
          } catch {}
        }
      }
      session.flow.heroAssetId = firstModelAsset ? firstModelAsset.id : null;
      session.flow.secondaryHeroAssetId = null;
      await buildPreparedFlowImages();
      session.flow.promptEn = promptData.promptEn;
      session.flow.summaryKo = promptData.summaryKo;
      const autoSh = await generateShowhostScriptWithGemini(session.facts, {
        includeSevenDayShipping: session.options?.includeSevenDayShipping !== false,
        hasMannequinPhotos: session.assets.some(a => a.enabled !== false && a.kind === 'mannequin'),
        storeName: loadPublishSettingsSync(dataDir).storeName || '동탄롯데 지오다노',
      }).catch(() => buildShowhostScript(session.facts, {includeSevenDayShipping: session.options?.includeSevenDayShipping !== false}));
      session.options.showhostScript = autoSh.fullText;
      saveSessionState();
      if (!isSameStyle) {
        try {
          runAutoWorkspaceCleanup({pruneActiveSources: true});
        } catch {}
      }

      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/official-color-gallery') {
      const body = await readJsonBody(req);
      const target = String(body.input || session.product?.sourceUrl || session.facts.style || '').trim();
      if (!target) throw new Error('먼저 품번 6자리나 공식몰 주소를 불러와 주세요.');
      const colorGal = await fetchOfficialColorGroupsByStyle(target);
      session.officialColorGroups = colorGal.groups || [];
      addLog(`공식몰 컬러별 멀티구도 ${session.officialColorGroups.length}색상 조회 완료`);
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/apply-color-angles') {
      const body = await readJsonBody(req);
      const colorTag = String(body.colorTag || '').trim();
      if (!colorTag) {
        // 전 컬러 균형 모드로 복귀 (현재 품번 재로드)
        const target = session.facts.style || session.product?.sourceUrl || '';
        if (!target) return sendJson(res, 200, await buildClientState());
        const loaded = await loadProductByInput(target, session.sourcesDir);
        const nonOfficial = session.assets.filter(a => a.kind !== 'official');
        session.assets = [...loaded.assets, ...nonOfficial];
        session.selectedColorTag = '';
        session.splitColorAssets = [];
        session.flow.heroAssetId = null;
        session.flow.secondaryHeroAssetId = null;
        await buildPreparedFlowImages();
        addLog('재료 구성을 [전 컬러 균형] 모드로 되돌렸습니다.');
        saveSessionState();
        return sendJson(res, 200, await buildClientState());
      }

      if (!session.officialColorGroups?.length && (session.facts.style || session.product?.sourceUrl)) {
        const colorGal = await fetchOfficialColorGroupsByStyle(session.product?.sourceUrl || session.facts.style);
        session.officialColorGroups = colorGal.groups || [];
      }
      const chosen = (session.officialColorGroups || []).find(g => String(g.colorTag) === colorTag);
      if (!chosen) throw new Error('선택한 컬러의 공식몰 멀티구도 정보를 찾지 못했습니다.');

      addLog(`대표 1컬러 [${chosen.cleanName}] 멀티구도 원본 불러오는 중…`);
      const {assets: angleAssets, splitColorAssets} = await downloadOfficialColorGroupAssets(
        chosen,
        session.officialColorGroups,
        session.sourcesDir
      );
      if (!angleAssets.length) throw new Error('선택한 컬러의 모델 이미지를 불러오지 못했습니다.');

      // 다른 대표 컬러로 전환하면 이전 컬러로 만든 Flow AI 영상은 혼입 방지를 위해 자동 제거!
      const keepOthers = session.assets.filter(a => a.kind !== 'official' && a.kind !== 'flow');
      session.assets = [...angleAssets, ...keepOthers];
      session.selectedColorTag = colorTag;
      session.splitColorAssets = splitColorAssets;
      session.fastTrackCache = null;
      session.render.lastOutput = null; // 대표 컬러 전환 시 이전 컬러 완성 영상 미리보기 잔존 방지 (최근 완성 목록은 유지)
      let chosenHero = angleAssets[0] || null;
      for (const a of angleAssets) {
        if (!(await isFlatlayProductOnlyImage(a.filePath))) { chosenHero = a; break; }
      }
      session.flow.heroAssetId = chosenHero?.id || null;
      session.flow.secondaryHeroAssetId = null;
      await buildPreparedFlowImages();
      addLog(`대표 1컬러 [${chosen.cleanName}] ${angleAssets.length}구도 원본 로드 완료 (이전 AI 영상 정리 · 타 컬러 ${Math.max(0, splitColorAssets.length - 1)}색상 3분할 보관)`);
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const kind = url.searchParams.get('kind') || 'mannequin';
      const rawName = decodeURIComponent(url.searchParams.get('name') || `upload-${Date.now()}`);
      const ext = path.extname(rawName).toLowerCase() || (kind === 'bgm' ? '.mp3' : '.jpg');
      const buf = await readBinaryBody(req);
      if (!buf.length) throw new Error('빈 파일은 업로드할 수 없습니다.');

      await mkdir(session.sourcesDir, {recursive: true});
      const id = `${kind}-${Date.now()}-${randomBytes(2).toString('hex')}`;
      const filename = `${id}${ext}`;
      const destPath = path.join(session.sourcesDir, filename);
      await writeFile(destPath, buf);

      if (kind === 'bgm' || ['.mp3', '.wav', '.m4a', '.aac', '.ogg'].includes(ext)) {
        session.bgm = {filePath: destPath, filename, originalName: rawName};
        addLog(`BGM 음악이 등록되었습니다: ${rawName}`);
        return sendJson(res, 200, await buildClientState());
      }

      const isVideo = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext);
      let width = 0, height = 0, sourceDurationSec = 0;
      if (isVideo) {
        const probe = await probeMedia(destPath).catch(() => ({duration: 6, width: 0, height: 0}));
        width = probe.width;
        height = probe.height;
        sourceDurationSec = probe.duration || 6;
      } else {
        const meta = await sharp(destPath).rotate().metadata().catch(() => ({}));
        width = meta.width || 0;
        height = meta.height || 0;
      }

      const normalizedKind = kind === 'flow' ? 'flow' : (isVideo ? 'video' : 'mannequin');
      const labelPrefix = normalizedKind === 'flow'
        ? 'Google Flow 영상'
        : normalizedKind === 'video'
          ? '내 동영상'
          : '매장 마네킨 샷';

      const asset = {
        id,
        kind: normalizedKind,
        mediaType: isVideo ? 'video' : 'image',
        label: `${labelPrefix} · ${path.parse(rawName).name.slice(0, 18)}`,
        filename,
        originalName: rawName,
        filePath: destPath,
        width,
        height,
        sourceDurationSec,
        cutoutPath: null,
        cutoutWarning: '',
        useCutout: false, // 매장 마네킨 샷은 절대 배경제거 없이 원본 유지!
        enabled: true,
        durationSec: isVideo ? Math.min(15, sourceDurationSec || 6) : 2.8,
        trimStart: 0,
        trimEnd: isVideo ? Number(Math.min(15, sourceDurationSec || 6).toFixed(1)) : null,
      };

      if (normalizedKind === 'flow') {
        session.assets.unshift(asset);
        addLog(`Google Flow 생성 영상이 추가되었습니다 (원본 검수 가능): ${rawName}`);
      } else {
        session.assets.push(asset);
        addLog(`${labelPrefix} 추가됨 (원본 그대로 보존): ${rawName}`);
      }

      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/cutout/')) {
      const targetId = decodeURIComponent(url.pathname.slice('/api/cutout/'.length));
      const targets = targetId === 'all'
        ? session.assets.filter(a => a.kind === 'official' && a.mediaType === 'image')
        : session.assets.filter(a => a.id === targetId && a.kind === 'official' && a.mediaType === 'image');

      if (!targets.length) {
        throw new Error('누끼 대상 공식몰 사진이 없습니다. (매장 마네킨 샷은 원본 보존 원칙에 따라 누끼를 적용하지 않습니다.)');
      }

      for (const asset of targets) {
        addLog(`공식몰 누끼 추출 중: ${asset.label}`);
        const cut = await createOfficialCutout(asset.filePath, session.cutoutsDir, asset.id);
        asset.cutoutPath = cut.cutoutPath;
        asset.cutoutEngine = cut.engineLabel;
        asset.cutoutWarning = cut.warning || '';
        asset.useCutout = !cut.warning;
      }
      addLog(`공식몰 사진 ${targets.length}장 누끼 추출 완료 (원본 보존)`);
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/assets/update') {
      const body = await readJsonBody(req);
      if (body.action === 'reorder' && Array.isArray(body.order)) {
        const map = new Map(session.assets.map(a => [a.id, a]));
        const next = body.order.map(id => map.get(id)).filter(Boolean);
        for (const a of session.assets) {
          if (!next.includes(a)) next.push(a);
        }
        session.assets = next;
        session.options.preserveOrder = true;
        addLog('장면 순서가 변경되었습니다.');
      } else if (body.action === 'delete' && body.id) {
        session.assets = session.assets.filter(a => a.id !== body.id);
        addLog('선택한 재료를 작업 목록에서 제외했습니다. (PC 원본은 유지됩니다)');
      } else if (body.action === 'set-hero' && body.id) {
        const target = session.assets.find(a => a.id === body.id && a.mediaType === 'image');
        if (target) {
          target.enabled = true;
          session.flow.heroAssetId = target.id;
          if (session.flow.secondaryHeroAssetId === target.id) session.flow.secondaryHeroAssetId = null;
          await buildPreparedFlowImages();
          addLog(`Flow 1번 구도(대표 시작)를 변경했습니다: ${target.label}`);
        }
      } else if (body.action === 'set-hero-2' && body.id) {
        if (session.flow.secondaryHeroAssetId === body.id) {
          session.flow.secondaryHeroAssetId = null;
          addLog('Flow 종료 프레임 지정을 해제했습니다 (시작 1장 단독 모드).');
        } else {
          const target = session.assets.find(a => a.id === body.id && a.mediaType === 'image');
          if (target) {
            target.enabled = true;
            const prevEnd = session.flow.secondaryHeroAssetId;
            session.flow.secondaryHeroAssetId = target.id;
            if (session.flow.heroAssetId === target.id) {
              // 기존 시작과 겹치면 이전 종료(또는 다른 첫 이미지)와 스왑해 ★ 시작이 비지 않도록 보호!
              const fallbackStart = (prevEnd && prevEnd !== target.id && session.assets.find(a => a.id === prevEnd))
                || session.assets.find(a => a.mediaType === 'image' && a.id !== target.id);
              session.flow.heroAssetId = fallbackStart ? fallbackStart.id : null;
            }
            addLog(`Flow 종료 프레임(시작→종료 2장 연결)을 지정했습니다: ${target.label}`);
          }
        }
      } else if (body.action === 'clear-hero-2') {
        session.flow.secondaryHeroAssetId = null;
        addLog('Flow 종료 프레임 지정을 해제했습니다 (시작 1장 단독 모드).');
      } else if (body.action === 'swap-heroes') {
        if (session.flow.heroAssetId && session.flow.secondaryHeroAssetId) {
          const tmp = session.flow.heroAssetId;
          session.flow.heroAssetId = session.flow.secondaryHeroAssetId;
          session.flow.secondaryHeroAssetId = tmp;
          await buildPreparedFlowImages();
          addLog('시작 프레임과 종료 프레임을 서로 맞바꿨습니다.');
        }
      } else if (body.action === 'remove-bgm') {
        session.bgm = null;
        addLog('BGM 설정을 해제했습니다.');
      } else if (body.id) {
        const target = session.assets.find(a => a.id === body.id);
        if (target) {
          if (typeof body.useCutout === 'boolean' && target.kind === 'official') target.useCutout = body.useCutout;
          if (typeof body.enabled === 'boolean') target.enabled = body.enabled;
          if (body.durationSec != null) target.durationSec = Math.max(1.2, Math.min(15, Number(body.durationSec) || 2.8));
          if (body.trimStart != null) target.trimStart = Math.max(0, Number(body.trimStart) || 0);
          if (body.trimEnd != null) target.trimEnd = body.trimEnd === '' ? null : Math.max(0.5, Number(body.trimEnd));
        }
      }
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/facts/update') {
      const body = await readJsonBody(req);
      if (body.facts) {
        let nextPointItems = session.facts.sellingPointItems || [];
        let nextPoints = session.facts.sellingPoints || [];
        if (Array.isArray(body.facts.sellingPointItems)) {
          nextPointItems = body.facts.sellingPointItems
            .map(it => ({text: String(it?.text || '').trim(), enabled: it?.enabled !== false}))
            .filter(it => it.text)
            .slice(0, 8);
          nextPoints = nextPointItems.filter(it => it.enabled).map(it => it.text).slice(0, 5);
        } else if (Array.isArray(body.facts.sellingPoints)) {
          nextPoints = body.facts.sellingPoints.map(s => String(s || '').trim()).filter(Boolean).slice(0, 5);
          nextPointItems = nextPoints.map(text => ({text, enabled: true}));
        }
        const rawMode = String(body.facts.priceDisplayMode ?? session.facts.priceDisplayMode ?? 'consumer');
        const validPriceMode = ['consumer', 'sale', 'sale-only', 'hide'].includes(rawMode) ? rawMode : 'consumer';
        session.facts = {
          ...session.facts,
          style: String(body.facts.style ?? session.facts.style).trim(),
          headline: String(body.facts.headline ?? session.facts.headline).trim(),
          hookText: body.facts.hookText !== undefined ? String(body.facts.hookText || '').trim() : String(session.facts.hookText || '').trim(),
          productUrl: body.facts.productUrl !== undefined
            ? normalizeHttpUrl(String(body.facts.productUrl || '').trim())
            : normalizeHttpUrl(String(session.facts.productUrl || '').trim()),
          name: String(body.facts.headline ?? session.facts.name).trim(),
          price: String(body.facts.price ?? session.facts.price).trim(),
          salePrice: body.facts.salePrice !== undefined ? String(body.facts.salePrice || '').trim() : String(session.facts.salePrice || '').trim(),
          priceBadge: body.facts.priceBadge !== undefined ? String(body.facts.priceBadge || '').trim() : String(session.facts.priceBadge || '').trim(),
          priceDisplayMode: validPriceMode,
          material: String(body.facts.material ?? session.facts.material).trim(),
          sellingPoints: nextPoints,
          sellingPointItems: nextPointItems,
          showLogo: body.facts.showLogo !== undefined ? Boolean(body.facts.showLogo) : session.facts.showLogo,
          showColors: body.facts.showColors !== undefined ? Boolean(body.facts.showColors) : session.facts.showColors,
          showPrice: validPriceMode === 'hide' ? false : (body.facts.showPrice !== undefined ? Boolean(body.facts.showPrice) : session.facts.showPrice),
        };
        if (body.facts.productUrl !== undefined && session.facts.style) {
          await saveProductUrlForStyle(dataDir, session.facts.style, session.facts.productUrl);
        }
      }
      if (body.options) {
        session.options = {...session.options, ...body.options};
      }
      if (body.flow) {
        if (body.flow.modelId && FLOW_MODELS[body.flow.modelId]) session.flow.modelId = body.flow.modelId;
        if (body.flow.multiAngleMode && ['dual-6s', 'single'].includes(body.flow.multiAngleMode)) {
          session.flow.multiAngleMode = body.flow.multiAngleMode;
        }
        if (body.flow.angleDurationSec != null) {
          session.flow.angleDurationSec = Math.max(4, Math.min(6, Math.round(Number(body.flow.angleDurationSec) || 6)));
        }
        if (body.flow.secondaryHeroAssetId !== undefined) {
          session.flow.secondaryHeroAssetId = body.flow.secondaryHeroAssetId || null;
        }
        if (body.flow.durationSec != null) session.flow.durationSec = Math.max(4, Math.min(15, Number(body.flow.durationSec) || 15));
        if (body.flow.garmentCategory && ['auto', 'top', 'outer', 'bottom'].includes(body.flow.garmentCategory)) {
          const prevCat = session.flow.garmentCategory;
          session.flow.garmentCategory = body.flow.garmentCategory;
          if (prevCat !== body.flow.garmentCategory && !body.flow.presetId) {
            const nextResolved = session.flow.garmentCategory === 'auto'
              ? classifyGarmentCategory({...session.product, ...session.facts})
              : session.flow.garmentCategory;
            session.flow.presetId = recommendDefaultPreset(nextResolved, {...session.product, ...session.facts});
          }
        }
        if (body.flow.presetId && FLOW_PRESETS[body.flow.presetId]) session.flow.presetId = body.flow.presetId;
        if (body.flow.customDirection !== undefined) session.flow.customDirection = String(body.flow.customDirection || '').trim();
        const promptData = buildFlowPrompt({
          product: {...(session.product || {}), ...session.facts},
          assets: session.assets,
          modelId: session.flow.modelId,
          durationSec: session.flow.durationSec,
          presetId: session.flow.presetId,
          customDirection: session.flow.customDirection,
          garmentCategory: session.flow.garmentCategory,
        });
        session.flow.promptEn = body.flow.promptEn ?? promptData.promptEn;
        session.flow.summaryKo = promptData.summaryKo;
      }
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/prepare') {
      const body = await readJsonBody(req);
      if (body.modelId && FLOW_MODELS[body.modelId]) session.flow.modelId = body.modelId;
      if (body.durationSec != null) session.flow.durationSec = Math.max(4, Math.min(15, Number(body.durationSec) || 15));
      if (body.garmentCategory && ['auto', 'top', 'outer', 'bottom'].includes(body.garmentCategory)) {
        session.flow.garmentCategory = body.garmentCategory;
      }
      if (body.presetId && FLOW_PRESETS[body.presetId]) session.flow.presetId = body.presetId;
      if (body.customDirection !== undefined) session.flow.customDirection = String(body.customDirection || '').trim();

      const prepared = await buildPreparedFlowImages();
      if (!prepared.length) {
        throw new Error('Google Flow에 넣을 참고 사진(공식몰 사진 또는 마네킨 샷)을 1장 이상 먼저 추가해 주세요.');
      }

      const promptData = buildFlowPrompt({
        product: {...(session.product || {}), ...session.facts},
        assets: session.assets,
        modelId: session.flow.modelId,
        durationSec: session.flow.durationSec,
        presetId: session.flow.presetId,
        customDirection: session.flow.customDirection,
        garmentCategory: session.flow.garmentCategory,
      });

      session.flow.promptEn = promptData.promptEn;
      session.flow.summaryKo = promptData.summaryKo;
      session.flow.status = 'prepared';
      session.flow.message = `대표 시작 사진(${path.basename(prepared[0])})과 의류 맞춤 프롬프트가 준비되었습니다.`;
      addLog(session.flow.message);
      saveSessionState();

      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/launch') {
      const body = await readJsonBody(req);
      if (body.modelId && FLOW_MODELS[body.modelId]) session.flow.modelId = body.modelId;
      if (body.durationSec != null) session.flow.durationSec = Math.max(4, Math.min(15, Number(body.durationSec) || 15));
      if (body.garmentCategory && ['auto', 'top', 'outer', 'bottom'].includes(body.garmentCategory)) {
        session.flow.garmentCategory = body.garmentCategory;
      }
      if (body.presetId && FLOW_PRESETS[body.presetId]) session.flow.presetId = body.presetId;
      if (body.customDirection !== undefined) session.flow.customDirection = String(body.customDirection || '').trim();
      if (body.autoChainRender !== undefined) session.flow.autoChainRender = Boolean(body.autoChainRender);

      const prepared = await buildPreparedFlowImages();
      if (!prepared.length) {
        throw new Error('먼저 1단계에서 품번을 불러오거나 사진을 추가해 주세요.');
      }

      const promptData = buildFlowPrompt({
        product: {...(session.product || {}), ...session.facts},
        assets: session.assets,
        modelId: session.flow.modelId,
        durationSec: session.flow.durationSec,
        presetId: session.flow.presetId,
        customDirection: session.flow.customDirection,
        garmentCategory: session.flow.garmentCategory,
      });
      const userEdited = String(body.promptText || '').trim();
      const hasCategoryRule = /주인공 · 구도 고정\]/.test(userEdited);
      const finalPrompt = (userEdited && hasCategoryRule) ? userEdited : promptData.promptEn;
      session.flow.promptEn = finalPrompt;
      session.flow.summaryKo = promptData.summaryKo;

      const result = await launchAndPrepareFlow({
        profileDir: flowProfileDir,
        preparedImagePaths: prepared,
        promptEn: finalPrompt,
        modelId: session.flow.modelId,
        downloadsDir: flowDownloadsDir,
        log: addLog,
      });

      // 대표 시작 사진 파일이 바로 파랗게 선택된 상태로 탐색기 폴더 열기
      if (process.platform === 'win32' && prepared[0] && fs.existsSync(prepared[0])) {
        try {
          const child = spawn('explorer.exe', [`/select,${prepared[0]}`], {detached: true, stdio: 'ignore'});
          child.on('error', () => {});
          child.unref();
        } catch {}
      }

      // 백그라운드 다운로드 자동 감시기 시작!
      await startFlowDownloadWatcher();

      const heroFileName = path.basename(prepared[0]);
      session.flow.status = 'watching';
      session.flow.message = `🟢 다운로드 자동 감시 켜짐! Flow 하단 [시작] 칸에 [${heroFileName}] 1장을 드래그 → Ctrl+V → 생성 후 [다운로드]만 누르시면 자막·로고 최종 숏츠까지 자동 완성됩니다!`;
      session.flow.actions = [
        `1) 열린 폴더(또는 아래 대표 사진 카드)의 [${heroFileName}]을 Flow 하단 [시작] 칸에 드래그 (최초 1회: 동영상 · 프레임 · 9:16 · 15초 · x1 확인)`,
        `2) Flow 입력창 클릭 후 Ctrl+V (성별·착장 고정 프롬프트가 이미 복사됨) → 생성 시작(→)`,
        `3) 완성된 영상 카드 우측 상단 [⋮] → [다운로드] 클릭 시 이 화면에서 최종 자막 숏츠까지 자동 제작!`,
      ];
      addLog('다운로드 실시간 자동 감시 시작 — Flow에서 다운로드만 누르면 최종 자막 숏츠까지 자동 완성됩니다.');
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/watch-toggle') {
      const body = await readJsonBody(req);
      if (body.enable === false) {
        stopFlowDownloadWatcher();
        session.flow.status = 'ready';
        session.flow.message = '다운로드 자동 감시를 중지했습니다.';
      } else {
        await startFlowDownloadWatcher();
        session.flow.status = 'watching';
        session.flow.message = '🟢 다운로드 자동 감시가 켜졌습니다! Flow에서 영상을 다운로드하면 자동으로 최종 숏츠를 완성합니다.';
      }
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/remote-open') {
      await openOrConnectRemoteChrome({
        studioRoot: root,
        profileDir: flowProfileDir,
        log: addLog,
      });
      session.flow.status = 'chrome_opened';
      session.flow.message = '전용 원격 제어 Chrome 창이 열렸습니다. 최초 1회 Google 로그인을 완료해 두시면 이후 원클릭 자동 생성이 바로 실행됩니다.';
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/remote-cancel') {
      cancelRemoteFlow();
      const killedEgo = cancelActiveEgoFlow();
      const killedVids = cancelActiveEgoVids();
      if (killedEgo || killedVids) {
        session.flow.busy = false;
        session.flow.status = 'cancelled';
        session.flow.message = '사용자가 AI 영상 생성을 중지했습니다.';
      } else {
        session.flow.message = '자동 실행 중지를 요청했습니다…';
      }
      addLog('사용자가 Flow 자동 실행 중지를 요청했습니다.');
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'GET' && url.pathname === '/api/flow/inspect') {
      const info = await inspectRemoteFlowPage({studioRoot: root, profileDir: flowProfileDir});
      return sendJson(res, 200, info);
    }

    if (req.method === 'POST' && url.pathname === '/api/vids/generate-8s') {
      const isBatchWorker = req.headers['x-batch-worker'] === '1';
      if ((batchQueue.busy && !isBatchWorker) || session.flow.busy || session.render.busy) {
        return sendJson(res, 409, {error: '이미 다른 영상 생성 또는 연속 예약 작업이 진행 중입니다.'});
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const allImageAssets = session.assets.filter(a => a.mediaType === 'image' && fs.existsSync(a.filePath));
      const enabledImageAssets = allImageAssets.filter(a => a.enabled !== false);
      if (!allImageAssets.length) {
        throw new Error('먼저 품번을 불러오거나 대표 모델 사진을 추가해 주세요.');
      }
      const heroId = body.heroAssetId || session.flow.heroAssetId;
      const hero1 = allImageAssets.find(a => a.id === heroId) || enabledImageAssets[0] || allImageAssets[0];
      if (await isFlatlayProductOnlyImage(hero1.filePath)) {
        throw new Error('선택한 [★ 시작] 사진이 모델 없는 단품 컷입니다. 실제 모델 착장 사진을 [★ 시작]으로 지정해 주세요.');
      }

      const durSec = Math.max(4, Math.min(12, Math.round(Number(body.durationSec ?? 10))));
      const autoChain = body.autoChainRender !== undefined ? Boolean(body.autoChainRender) : Boolean(session.flow.autoChainRender);
      const upscale1080p = Boolean(body.upscale1080p);
      session.flow.autoChainRender = autoChain;
      session.flow.busy = true;
      session.flow.status = 'running';
      session.flow.step = 1;
      session.flow.progress = 8;
      const vidsWorkDir = path.join(session.dir, `vids-${durSec}s-${Date.now()}`);
      const liveSnapPath = path.join(vidsWorkDir, 'live-vids.png');
      session.flow.liveSnapPath = liveSnapPath;
      session.flow.message = `Google Vids ${durSec}초 스타일 영상 (에고라이트) 시작…`;
      addLog(session.flow.message);

      const resolvedCat = (session.flow.garmentCategory && GARMENT_CATEGORIES[session.flow.garmentCategory])
        ? session.flow.garmentCategory
        : classifyGarmentCategory({...session.product, ...session.facts});
      const pickedVidsPreset = resolveVidsMotionPreset({
        garmentCategory: resolvedCat,
        requestedPreset: body.vidsMotionPreset || session.options.vidsMotionPreset || 'auto-random',
        lastRandomPreset: session.options.lastRandomVidsPreset || '',
      });
      if (pickedVidsPreset.isAuto) {
        session.options.lastRandomVidsPreset = pickedVidsPreset.id;
      }
      addLog(`🎬 Google Vids ${durSec}초 구도 선택: [${pickedVidsPreset.label}] (${resolvedCat})`);
      const promptEn = buildVids8sStylePrompt({
        product: session.product || {},
        facts: session.facts || {},
        garmentCategory: resolvedCat,
        motionPresetId: pickedVidsPreset.id,
        customDirection: session.flow.customDirection || '',
        durationSec: durSec,
      });

      // 🎨 타 컬러 자동 확보: 대표 1컬러만 선택된 상태여도 나머지 공식 컬러(최대 8종)를 자동 확보해
      //    후반 단독 컷 + 4·6·8·9분할 멀티컬러 쇼케이스에 다양한 컬러가 골고루 등장하도록 구성!
      const ensureMultiColorAssets = async (heroRef) => {
        const groups = Array.isArray(session.officialColorGroups) ? session.officialColorGroups : [];
        let splitPool = Array.isArray(session.splitColorAssets)
          ? session.splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath))
          : [];
        if (groups.length >= 2 && splitPool.length < Math.min(groups.length, 4)) {
          const curGroup = groups.find(g => g.colorTag === (heroRef?.colorTag || session.selectedColorTag)) || groups[0];
          if (curGroup) {
            try {
              const dl = await downloadOfficialColorGroupAssets(curGroup, groups, session.sourcesDir);
              if (dl?.splitColorAssets?.length) {
                session.splitColorAssets = dl.splitColorAssets;
                splitPool = dl.splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath));
                addLog(`🎨 전 컬러 다양성 확보: 공식몰 ${splitPool.length}가지 컬러 착용 컷 자동 준비 완료`);
              }
            } catch {}
          }
        }
        const heroTag = String(heroRef?.colorTag || session.selectedColorTag || '').trim();
        const otherColors = splitPool
          .filter(a => a.kind === 'split-color' && (!heroTag || String(a.colorTag || '') !== heroTag))
          .map((a, idx) => ({
            ...a,
            id: `vids-other-color-${a.colorTag || idx + 1}`,
            kind: 'official',
            mediaType: 'image',
            enabled: true,
            durationSec: 2.6,
          }));
        return {splitPool, otherColors};
      };

      const {splitPool: vidsSplitPool, otherColors: vidsOtherColors} = await ensureMultiColorAssets(hero1);

      // 후반 사진 구성: 매장 실물 최우선 + 초반 8초와 다른 컬러 착용 컷 2~3장 (초반과 같은 컬러 중복 방지!)
      const buildVidsPhotoLineup = (allSessionAssets) => {
        const mannequins = allSessionAssets.filter(a => a.enabled !== false && a.kind === 'mannequin' && a.mediaType === 'image' && a.filePath && fs.existsSync(a.filePath));
        if (vidsOtherColors.length > 0) {
          const maxOther = mannequins.length > 0 ? 2 : 3;
          return [...mannequins, ...vidsOtherColors.slice(0, maxOther)];
        }
        return allSessionAssets.filter(a => a.enabled !== false && a.mediaType === 'image' && a.id !== hero1.id && a.filePath && fs.existsSync(a.filePath));
      };

      // ⚡ 병렬 사전 제작: Google Vids가 클라우드에서 8초 영상을 만드는 35~45초 동안
      //    내 PC에서 쇼호스트 음성 + 후반 타 컬러/매장 사진 컷 전체 + 멀티 분할 + 30fps 엔딩 + BGM을 미리 100% 완료!
      const preBgmChoice = await resolveBgmForRender();
      const vidsPrebakeDir = path.join(session.dir, `vids-prebake-${Date.now()}`);
      const pubSettingsForVids = loadPublishSettingsSync(dataDir);
      const factsForVids = {
        ...session.facts,
        storeUrl: session.facts.productUrl || pubSettingsForVids.storeUrl,
        storeName: pubSettingsForVids.storeName,
      };
      const prebakePhotoLineup = buildVidsPhotoLineup(session.assets);
      const reusableVidsPreview = getReusablePreviewShowhostResult({
        scriptText: session.options.showhostScript || '',
        voice: session.options.showhostVoice || DEFAULT_SHOWHOST_VOICE,
        speed: session.options.showhostSpeed ?? DEFAULT_SHOWHOST_SPEED,
      });
      const vidsPrebakePromise = autoChain
        ? prebakeVidsHybridAssets({
          assets: prebakePhotoLineup,
          splitColorAssets: vidsSplitPool,
          facts: factsForVids,
          options: {
            ...session.options,
            targetDurationSec: 25.0,
            dynamicPhotoCinema: true,
            builtinBgm: preBgmChoice.builtinBgm,
            prebakedShowhostResult: reusableVidsPreview,
          },
          bgmPath: preBgmChoice.bgmPath,
          prebakeDir: vidsPrebakeDir,
          logoPath,
          vidsDurationSec: durSec,
          onProgress: (msg) => addLog(msg),
        }).catch(() => null)
        : Promise.resolve(null);

      runVids8sEgoFlow({
        heroImagePath: hero1.filePath,
        promptEn,
        workDir: vidsWorkDir,
        durationSec: durSec,
        garmentCategory: resolvedCat,
        upscale1080p,
        liveSnapPath,
        onProgress: (msg, pct) => {
          session.flow.message = msg;
          session.flow.progress = Math.max(8, Math.min(95, Number(pct || 50)));
          if (pct < 25) session.flow.step = 2;
          else if (pct < 45) session.flow.step = 3;
          else if (pct < 85) session.flow.step = 4;
          else session.flow.step = 5;
          addLog(msg);
        },
      }).then(async (vidsRes) => {
        const probe = await probeMedia(vidsRes.mp4Path).catch(() => ({duration: durSec, width: 720, height: 1280}));
        // 기존 Vids/Flow 영상 교체하고 초반 8초 Vids 영상을 맨 앞에 배치
        session.assets = session.assets.filter(a => a.kind !== 'vids' && a.kind !== 'flow');
        const vidsAsset = {
          id: `vids-${Date.now()}`,
          kind: 'vids',
          mediaType: 'video',
          label: `Google Vids ${Math.round(probe.duration || durSec)}초 스타일 무빙`,
          originalName: path.basename(vidsRes.mp4Path),
          filePath: vidsRes.mp4Path,
          enabled: true,
          sourceDurationSec: probe.duration || durSec,
          durationSec: probe.duration || durSec,
          preferredSpeed: 1.0,
          width: probe.width || 720,
          height: probe.height || 1280,
          createdAt: Date.now(),
        };
        session.assets.unshift(vidsAsset);
        session.flow.busy = false;
        session.flow.status = 'done';
        session.flow.step = 6;
        session.flow.progress = 100;
        session.flow.message = `Google Vids ${Math.round(probe.duration || durSec)}초 영상 완성!`;
        addLog(`Google Vids ${Number(probe.duration || durSec).toFixed(1)}초 스타일 영상 저장 완료 (${(vidsRes.sizeBytes / (1024 * 1024)).toFixed(1)}MB)`);
        saveSessionState();

        if (autoChain) {
          session.render = {busy: true, progress: 22, stage: '⚡ 병렬 사전 제작 완료분으로 25초 숏츠 초고속 합치기 중…', error: '', lastOutput: session.render.lastOutput};
          const renderWorkDir = path.join(session.dir, `render-vids25s-${Date.now()}`);
          const prebakedVids = await vidsPrebakePromise;
          const photoLineup = buildVidsPhotoLineup(session.assets);
          const activeAssets = [vidsAsset, ...photoLineup];
          renderShortsVideo({
            assets: activeAssets,
            facts: factsForVids,
            options: {
              ...session.options,
              targetDurationSec: 25.0,
              dynamicPhotoCinema: true,
              builtinBgm: preBgmChoice.builtinBgm,
              splitColorAssets: vidsSplitPool,
            },
            bgmPath: preBgmChoice.bgmPath,
            workDir: renderWorkDir,
            outputsDir,
            logoPath,
            prebaked: prebakedVids || session.fastTrackCache || null,
            cacheDir: vidsPrebakeDir,
            onProgress: (stage, progress) => {
              session.render.stage = stage;
              session.render.progress = progress;
              addLog(stage);
            },
          }).then((result) => {
            if (result.fastTrackCache) session.fastTrackCache = result.fastTrackCache;
            if (result.motionStyleId && REGULAR_MOTION_STYLE_IDS.includes(result.motionStyleId)) {
              session.options.lastRandomMotionStyle = result.motionStyleId;
            }
            if (result.bbcPaletteId && REGULAR_BBC_PALETTE_IDS.includes(result.bbcPaletteId)) {
              session.options.lastRandomBbcPalette = result.bbcPaletteId;
            }
            if (Array.isArray(result.usedSfxIds) && result.usedSfxIds.length) {
              session.options.lastUsedSfxIds = result.usedSfxIds;
            }
            session.render = {busy: false, progress: 100, stage: '제작 완료', error: '', lastOutput: result};
            addLog(`하이브리드 숏츠 완성: ${result.filename} (${result.durationSec}초 · 모션: ${result.motionStyleLabel || ''} · ${(result.sizeBytes / (1024 * 1024)).toFixed(1)}MB)`);
            saveSessionState();
            void syncCompletedOutput(result);
          }).catch((rErr) => {
            session.render = {busy: false, progress: 0, stage: '제작 오류', error: rErr.message || '최종 합성 실패', lastOutput: session.render.lastOutput};
            addLog(`최종 합성 오류: ${rErr.message}`);
          });
        }
      }).catch((err) => {
        session.flow.busy = false;
        session.flow.status = 'error';
        session.flow.message = err.message || 'Google Vids 8초 생성 실패';
        addLog(`Google Vids 오류: ${session.flow.message}`);
        saveSessionState();
      });

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/one-take-12s') {
      if (batchQueue.busy || session.flow.busy || session.render.busy) {
        return sendJson(res, 409, {error: '이미 다른 영상 생성 또는 연속 예약 작업이 진행 중입니다.'});
      }
      const body = await readJsonBody(req);
      const allImageAssets = session.assets.filter(a => a.mediaType === 'image' && fs.existsSync(a.filePath));
      const enabledImageAssets = allImageAssets.filter(a => a.enabled !== false);
      if (!allImageAssets.length) {
        throw new Error('먼저 품번을 불러오거나 시작 사진을 추가해 주세요.');
      }
      // 사용자가 2단계에서 ★ 시작으로 지정한 사진은 제외 상태여도 최우선 시작 프레임으로 사용
      const heroId = body.heroAssetId || session.flow.heroAssetId;
      const hero1 = allImageAssets.find(a => a.id === heroId) || enabledImageAssets[0] || allImageAssets[0];
      const endId = body.endAssetId !== undefined ? body.endAssetId : session.flow.secondaryHeroAssetId;
      const hero2 = (endId && endId !== hero1.id) ? (allImageAssets.find(a => a.id === endId) || null) : null;

      // 절대 철칙 가드: 사람 없는 단품(바닥/누끼) 컷이 시작·종료 프레임으로 들어가면 AI가 가짜 모델·변질된 옷을 창조하므로 즉시 차단!
      if (await isFlatlayProductOnlyImage(hero1.filePath)) {
        throw new Error('원본 변질 차단: 선택한 [★ 시작] 사진이 모델 없는 단품 제품 사진입니다! 2단계에서 원하는 대표 컬러를 누른 뒤, 실제 본사 모델 착용 사진을 [★ 시작]으로 지정해 주세요.');
      }
      if (hero2 && await isFlatlayProductOnlyImage(hero2.filePath)) {
        throw new Error('원본 변질 차단: 선택한 [◎ 종료] 사진이 모델 없는 단품 제품 사진입니다! 같은 모델의 실제 착용 컷을 [◎ 종료]로 지정하거나 해제해 주세요.');
      }
      const durSec = Math.max(8, Math.min(12, Math.round(Number(body.durationSec ?? 12))));
      const autoChain = body.autoChainRender !== undefined ? Boolean(body.autoChainRender) : Boolean(session.flow.autoChainRender);
      session.flow.autoChainRender = autoChain;
      session.flow.busy = true;
      session.flow.status = 'running';
      session.flow.step = 1;
      session.flow.progress = 6;
      session.flow.liveSnapPath = '';
      session.flow.message = hero2
        ? `시작 → 종료 2장 연결 ${durSec}초 (1080p · 패스트트랙) 생성 시작…`
        : `대표 1컬러 ${durSec}초 원테이크 (1080p · 패스트트랙) 생성 시작…`;
      addLog(session.flow.message);

      const oneWorkDir = path.join(session.dir, `flow-12s-${Date.now()}`);
      const fastTrackDir = path.join(session.dir, `fast-track-${Date.now()}`);
      const resolvedCat = (session.flow.garmentCategory && GARMENT_CATEGORIES[session.flow.garmentCategory])
        ? session.flow.garmentCategory
        : classifyGarmentCategory({...session.product, ...session.facts});

      // ⚡ 패스트트랙: Flow가 클라우드에서 12초 AI 영상을 생성하는 90~120초 동안
      //    내 PC가 놀지 않고 타 컬러 사진 컷 · 전 컬러 3분할 · 30fps 엔딩 · 스마트 랜덤 BGM을 병렬 사전 제작!
      const preBgmChoice = await resolveBgmForRender();
      const preOtherPhotos = (session.splitColorAssets || [])
        .filter(a => a && a.kind === 'split-color' && a.filePath && fs.existsSync(a.filePath))
        .slice(0, 3);
      const fallbackOtherPhotos = session.assets.filter(a => a.enabled !== false && a.mediaType === 'image' && a.id !== hero1.id).slice(0, 3);
      const prebakePhotos = preOtherPhotos.length ? preOtherPhotos : fallbackOtherPhotos;
      const factsForPrebake = {
        ...session.facts,
        storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl,
        storeName: loadPublishSettingsSync(dataDir).storeName,
      };
      const prebakePromise = prebakeFastTrackAssets({
        photoAssets: prebakePhotos,
        splitColorAssets: session.splitColorAssets || [],
        facts: factsForPrebake,
        options: {...session.options, builtinBgm: preBgmChoice.builtinBgm, videoSpeed: Math.max(1.25, Number(session.options.videoSpeed) || 1.3)},
        bgmPath: preBgmChoice.bgmPath,
        prebakeDir: fastTrackDir,
        logoPath,
        onProgress: (msg) => addLog(msg),
      }).catch(() => null);

      runSingle12sEgoFlow({
        framePath: hero1.filePath,
        endFramePath: hero2?.filePath || '',
        durationSec: durSec,
        garmentCategory: resolvedCat,
        presetId: session.flow.presetId || '',
        productName: session.facts.headline || session.facts.name || '',
        customDirection: session.flow.customDirection || '',
        workDir: oneWorkDir,
        onStatus: (msg, meta = {}) => {
          if (msg) session.flow.message = msg;
          if (meta.step) session.flow.step = meta.step;
          if (meta.progress != null) session.flow.progress = meta.progress;
          if (meta.liveSnapPath) session.flow.liveSnapPath = meta.liveSnapPath;
          if (msg) addLog(`[12초 원테이크] ${msg}`);
        },
      }).then(async ({filePath}) => {
        const destName = `flow-12s-${Date.now()}.mp4`;
        const destPath = path.join(session.sourcesDir, destName);
        await mkdir(session.sourcesDir, {recursive: true});
        fs.copyFileSync(filePath, destPath);
        const meta = await probeMedia(destPath).catch(() => ({duration: durSec, width: 1080, height: 1920, hasAudio: false}));
        const mainVideoAsset = {
          id: `flow-12s-${Date.now()}`,
          kind: 'flow',
          mediaType: 'video',
          label: `AI 메인 1컬러 (${Math.round(meta.duration || durSec)}초 · 1080p)`,
          filename: destName,
          filePath: destPath,
          width: meta.width || 1080,
          height: meta.height || 1920,
          durationSec: Number((meta.duration || durSec).toFixed(2)),
          sourceDurationSec: Number((meta.duration || durSec).toFixed(2)),
          trimStart: 0,
          trimEnd: null,
          enabled: true,
        };

        // 메인 1컬러 영상 뒤에 다른 여러 컬러 사진들(splitColorAssets 중 타 컬러)을 자동 배치해 20초 내외 황금 구성!
        const otherColorPhotos = (session.splitColorAssets || [])
          .filter(a => a && a.kind === 'split-color' && a.filePath && fs.existsSync(a.filePath))
          .slice(0, 3)
          .map((a, idx) => ({
            ...a,
            id: `other-color-cut-${Date.now()}-${idx + 1}`,
            kind: 'official',
            mediaType: 'image',
            enabled: true,
            durationSec: 1.9,
            trimStart: 0,
            trimEnd: null,
          }));

        let restAssets = session.assets.filter(a => a.kind !== 'flow');
        if (otherColorPhotos.length) {
          // 대표 1컬러 중복 정지 사진들은 비활성화하고 다른 컬러 사진들을 활성화
          restAssets = [
            ...otherColorPhotos,
            ...restAssets.map(a => (a.kind === 'official' ? {...a, enabled: false} : a)),
          ];
        } else {
          // 전 컬러 균형 상태였다면 시작 사진(hero1)만 중복 제외하고 다른 컬러 사진 2~3장 유지
          restAssets = restAssets.map(a => (a.id === hero1.id ? {...a, enabled: false} : a));
        }

        session.assets = [mainVideoAsset, ...restAssets];
        session.options.videoSpeed = Math.max(1.25, Number(session.options.videoSpeed) || 1.3);
        session.options.targetDurationSec = 18.5;
        session.flow.busy = false;
        session.flow.status = 'done';
        session.flow.message = `12초 원테이크 1080p 완성! (타 컬러 사진 ${otherColorPhotos.length || '자동'}컷 구성 · 20초 내외)`;
        addLog(session.flow.message);
        saveSessionState();

        if (autoChain && !session.render.busy) {
          session.render = {busy: true, progress: 15, stage: '⚡ 패스트트랙: 미리 만든 재료로 최종 숏츠 초고속 합성 중…', error: '', lastOutput: session.render.lastOutput};
          const renderWorkDir = path.join(session.dir, `render-${Date.now()}`);
          const activeAssets = session.assets.filter(a => a.enabled !== false);
          const prebaked = await prebakePromise;
          renderShortsVideo({
            assets: activeAssets,
            facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
            options: {...session.options, builtinBgm: preBgmChoice.builtinBgm, splitColorAssets: session.splitColorAssets || []},
            bgmPath: preBgmChoice.bgmPath,
            workDir: renderWorkDir,
            outputsDir,
            logoPath,
            prebaked,
            cacheDir: fastTrackDir,
            onProgress: (stage, progress) => {
              session.render.stage = stage;
              session.render.progress = progress;
              addLog(stage);
            },
          }).then(result => {
            if (result.fastTrackCache) session.fastTrackCache = result.fastTrackCache;
            session.render = {busy: false, progress: 100, stage: '제작 완료', error: '', lastOutput: result};
            addLog(`⚡ 패스트트랙 최종 완성: ${result.filename} (${result.durationSec}초 · 캐시 ${result.cacheHits || 0}컷 재사용)`);
            saveSessionState();
            void syncCompletedOutput(result);
          }).catch(err => {
            session.render = {busy: false, progress: 0, stage: '제작 오류', error: err.message || '합성 오류', lastOutput: session.render.lastOutput};
          });
        }
      }).catch(err => {
        const isCancelled = /CANCELLED_BY_USER/.test(err?.message || '');
        session.flow.busy = false;
        session.flow.status = isCancelled ? 'cancelled' : 'error';
        session.flow.message = isCancelled
          ? '사용자가 AI 영상 생성을 중지했습니다.'
          : (err.message || '12초 원테이크 실행 중 오류가 발생했습니다.');
        addLog(isCancelled ? '[12초 원테이크] 사용자 중지 완료' : `[12초 원테이크 오류] ${session.flow.message}`);
        saveSessionState();
      });

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/multi-angle-auto') {
      if (batchQueue.busy || session.flow.busy || session.render.busy) {
        return sendJson(res, 409, {error: '이미 다른 영상 생성 또는 연속 예약 작업이 진행 중입니다.'});
      }
      const body = await readJsonBody(req);
      const imageAssets = session.assets.filter(a => a.enabled !== false && a.mediaType === 'image' && fs.existsSync(a.filePath));
      if (!imageAssets.length) {
        throw new Error('먼저 품번을 불러오거나 대표 1컬러 멀티구도 사진을 선택해 주세요.');
      }
      const hero1 = imageAssets.find(a => a.id === (body.heroAssetId || session.flow.heroAssetId)) || imageAssets[0];
      const hero2 = imageAssets.find(a => a.id === (body.secondaryHeroAssetId || session.flow.secondaryHeroAssetId) && a.id !== hero1.id)
        || imageAssets.find(a => a.id !== hero1.id)
        || null;
      const framePaths = [hero1.filePath, ...(hero2 ? [hero2.filePath] : [])];
      const durSec = Math.max(4, Math.min(6, Math.round(Number(body.angleDurationSec ?? session.flow.angleDurationSec ?? 6))));
      const autoChain = body.autoChainRender !== undefined ? Boolean(body.autoChainRender) : Boolean(session.flow.autoChainRender);
      session.flow.autoChainRender = autoChain;
      session.flow.busy = true;
      session.flow.status = 'running';
      session.flow.message = `방식 B: 대표 1컬러 ${framePaths.length}구도 × ${durSec}초 (총 ${framePaths.length * durSec}초 · 1080p) 병렬 생성 시작…`;
      addLog(session.flow.message);

      const multiWorkDir = path.join(session.dir, `flow-multi-${Date.now()}`);
      const resolvedCat = (session.flow.garmentCategory && GARMENT_CATEGORIES[session.flow.garmentCategory])
        ? session.flow.garmentCategory
        : classifyGarmentCategory({...session.product, ...session.facts});

      runDualAngleEgoFlow({
        framePaths,
        durationSec: durSec,
        garmentCategory: resolvedCat,
        productName: session.facts.headline || session.facts.name || '',
        customDirection: session.flow.customDirection || '',
        workDir: multiWorkDir,
        onStatus: (msg) => {
          session.flow.message = msg;
          addLog(`[방식 B] ${msg}`);
        },
      }).then(async ({files}) => {
        const addedVideos = [];
        for (let i = 0; i < files.length; i++) {
          const src = files[i];
          const destName = `flow-angle-${Date.now()}-${i + 1}.mp4`;
          const destPath = path.join(session.sourcesDir, destName);
          await mkdir(session.sourcesDir, {recursive: true});
          fs.copyFileSync(src, destPath);
          const meta = await probeMedia(destPath).catch(() => ({duration: durSec, width: 1080, height: 1920, hasAudio: false}));
          addedVideos.push({
            id: `flow-angle-${Date.now()}-${i + 1}`,
            kind: 'flow',
            mediaType: 'video',
            label: `AI 멀티구도 ${i + 1} (${Math.round(meta.duration || durSec)}초 · 1080p)`,
            filename: destName,
            filePath: destPath,
            width: meta.width || 1080,
            height: meta.height || 1920,
            durationSec: Number((meta.duration || durSec).toFixed(2)),
            trimStart: 0,
            trimEnd: null,
            enabled: true,
          });
        }
        // 이전 Flow 영상 교체 후 새 1080p 멀티구도 영상을 맨 앞에 배치
        session.assets = [...addedVideos, ...session.assets.filter(a => a.kind !== 'flow')];
        session.flow.busy = false;
        session.flow.status = 'done';
        session.flow.message = `방식 B ${addedVideos.length}구도 1080p 영상 생성·반영 완료!`;
        addLog(session.flow.message);
        saveSessionState();

        if (autoChain && !session.render.busy) {
          session.render = {busy: true, progress: 8, stage: '방식 B 1080p 멀티구도 최종 숏츠 자동 합성 시작…', error: '', lastOutput: session.render.lastOutput};
          const renderWorkDir = path.join(session.dir, `render-${Date.now()}`);
          const activeAssets = session.assets.filter(a => a.enabled !== false);
          const bgmChoice = await resolveBgmForRender();
          renderShortsVideo({
            assets: activeAssets,
            facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
            options: {...session.options, builtinBgm: bgmChoice.builtinBgm, splitColorAssets: session.splitColorAssets || []},
            bgmPath: bgmChoice.bgmPath,
            workDir: renderWorkDir,
            outputsDir,
            logoPath,
            onProgress: (stage, progress) => {
              session.render.stage = stage;
              session.render.progress = progress;
              addLog(stage);
            },
          }).then(result => {
            session.render = {busy: false, progress: 100, stage: '제작 완료', error: '', lastOutput: result};
            addLog(`방식 B 최종 완성: ${result.filename} (${result.durationSec}초)`);
            saveSessionState();
            void syncCompletedOutput(result);
          }).catch(err => {
            session.render = {busy: false, progress: 0, stage: '제작 오류', error: err.message || '합성 오류', lastOutput: session.render.lastOutput};
          });
        }
      }).catch(err => {
        session.flow.busy = false;
        session.flow.status = 'error';
        session.flow.message = err.message || '방식 B Flow 실행 중 오류가 발생했습니다.';
        addLog(`[방식 B 오류] ${session.flow.message}`);
        saveSessionState();
      });

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/remote-auto') {
      if (session.flow.busy || session.render.busy) {
        return sendJson(res, 409, {error: '현재 자동 작업이 진행 중입니다. 잠시만 기다려 주세요.'});
      }
      const body = await readJsonBody(req);
      if (body.modelId && FLOW_MODELS[body.modelId]) session.flow.modelId = body.modelId;
      if (body.garmentCategory && ['auto', 'top', 'bottom'].includes(body.garmentCategory)) {
        session.flow.garmentCategory = body.garmentCategory;
      }
      if (body.durationSec != null) session.flow.durationSec = Math.max(4, Math.min(15, Number(body.durationSec) || 15));
      if (body.presetId && FLOW_PRESETS[body.presetId]) session.flow.presetId = body.presetId;
      if (body.customDirection !== undefined) session.flow.customDirection = String(body.customDirection || '').trim();
      if (body.autoChainRender !== undefined) session.flow.autoChainRender = Boolean(body.autoChainRender);

      const rawImageAssets = session.assets.filter(a => a.enabled !== false && a.mediaType === 'image');
      if (!rawImageAssets.length) {
        throw new Error('먼저 1단계에서 품번을 불러오거나 참고할 사진을 추가해 주세요.');
      }

      // 기존 수동 다운로드 감시기가 켜져 있으면 중복 합성 방지를 위해 중지
      stopFlowDownloadWatcher();

      // 1. 대표 시작 사진(사용자 ☆ 지정 우선)을 1순위로 준비하고, Flow 업로드 목록 매칭용 영문 고유 파일명 생성
      await buildPreparedFlowImages();
      let orderedImages = await selectBestFlowReferences(rawImageAssets, {preserveOrder: session.options.preserveOrder, maxCount: 4});
      if (session.flow.heroAssetId) {
        const hero = rawImageAssets.find(a => a.id === session.flow.heroAssetId);
        if (hero) {
          orderedImages = [hero, ...orderedImages.filter(a => a.id !== hero.id)].slice(0, 4);
        }
      }
      const styleTag = (session.facts.style || 'item').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'item';
      const batchTag = randomBytes(2).toString('hex');
      const prepared = [];
      for (let i = 0; i < orderedImages.length; i++) {
        const asset = orderedImages[i];
        const out = path.join(session.flowPrepDir, `f${styleTag}-${batchTag}-${i + 1}.jpg`);
        await prepareFlowReferenceImage(asset.filePath, out, {isCutout: false, studioTone: session.options.studioTone});
        prepared.push(out);
      }

      // 2. 의류 구분 + 성별·착장 고정 프롬프트 준비
      const promptData = buildFlowPrompt({
        product: {...(session.product || {}), ...session.facts},
        assets: session.assets,
        modelId: session.flow.modelId,
        durationSec: session.flow.durationSec,
        presetId: session.flow.presetId,
        customDirection: session.flow.customDirection,
        garmentCategory: session.flow.garmentCategory,
      });
      const candidatePrompt = String(body.promptText || session.flow.promptEn || '').trim();
      const hasCategoryRule = /주인공 · 구도 고정\]|100% 고정\]/.test(candidatePrompt);
      const finalPrompt = (candidatePrompt && hasCategoryRule) ? candidatePrompt : promptData.promptEn;
      session.flow.promptEn = finalPrompt;
      session.flow.summaryKo = promptData.summaryKo;
      session.flow.actions = [];
      session.flow.busy = true;
      session.flow.status = 'running';
      session.flow.message = '⚡ 전용 Chrome에서 Google Flow 끝까지 자동화를 시작합니다…';
      saveSessionState();

      // 비동기 백그라운드 원격 파이프라인 실행
      const liveSnapPath = '';
      session.flow.liveSnapPath = '';
      (async () => {
        try {
          const resFlow = await runRemoteFlowPipeline({
            studioRoot: root,
            profileDir: flowProfileDir,
            downloadsDir: flowDownloadsDir,
            preparedImagePaths: prepared,
            promptText: finalPrompt,
            modelId: session.flow.modelId,
            durationSec: session.flow.durationSec,
            waitForCompletion: true,
            liveSnapPath,
            onStatus: (msg) => {
              session.flow.message = msg;
              addLog(msg);
            },
          });

          const flowDoneWithVideo = resFlow.status === 'completed' && resFlow.videoPath && fs.existsSync(resFlow.videoPath);
          const willAutoChain = Boolean(flowDoneWithVideo && session.flow.autoChainRender && !session.render.busy);
          if (willAutoChain) {
            // Flow 완료 → 자동 합성 전환 찰나에 양쪽 busy가 모두 false가 되지 않도록 render.busy를 먼저 켠다
            session.render = {busy: true, progress: 5, stage: 'Flow 완료 → 최종 숏츠 자동 합성 준비 중…', error: '', lastOutput: session.render.lastOutput};
          }
          session.flow.busy = false;
          session.flow.status = resFlow.status;
          session.flow.message = resFlow.message;

          if (flowDoneWithVideo) {
            await mkdir(session.sourcesDir, {recursive: true});
            const ext = path.extname(resFlow.videoPath) || '.mp4';
            const destName = `flow-remote-${Date.now()}${ext}`;
            const destPath = path.join(session.sourcesDir, destName);
            fs.copyFileSync(resFlow.videoPath, destPath);
            const probe = await probeMedia(destPath).catch(() => ({duration: session.flow.durationSec, width: 1080, height: 1920}));

            // 같은 품번에서 새 Flow 영상을 만들면 이전 Flow 영상이 이어 붙지 않도록 자동 제외
            for (const a of session.assets) {
              if (a.kind === 'flow') a.enabled = false;
            }

            session.assets.unshift({
              id: `flow-${Date.now()}`,
              kind: 'flow',
              mediaType: 'video',
              label: `Google Flow AI 영상 (${probe.duration || session.flow.durationSec}초)`,
              filename: destName,
              originalName: path.basename(resFlow.videoPath),
              filePath: destPath,
              width: probe.width,
              height: probe.height,
              sourceDurationSec: probe.duration || session.flow.durationSec,
              enabled: true,
              durationSec: Math.min(15, probe.duration || session.flow.durationSec),
              trimStart: 0,
              trimEnd: Number(Math.min(15, probe.duration || session.flow.durationSec).toFixed(1)),
            });
            addLog('원격 Flow 생성 영상을 필름 스트립 맨 앞에 자동 등록했습니다!');
            saveSessionState();

            // 논스톱 최종 FFmpeg 숏츠 자동 합성 연결
            if (willAutoChain) {
              session.render = {busy: true, progress: 8, stage: 'Flow 완료 → 최종 숏츠 자동 합성 중…', error: '', lastOutput: session.render.lastOutput};
              saveSessionState();
              const renderWorkDir = path.join(session.dir, `render-${Date.now()}`);
              const bgmChoice = await resolveBgmForRender();
              const outResult = await renderShortsVideo({
                assets: session.assets.filter(a => a.enabled !== false),
                facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
                options: {...session.options, builtinBgm: bgmChoice.builtinBgm, splitColorAssets: session.splitColorAssets || []},
                bgmPath: bgmChoice.bgmPath,
                workDir: renderWorkDir,
                outputsDir,
                logoPath,
                onProgress: (stage, progress) => {
                  session.render.stage = stage;
                  session.render.progress = progress;
                  addLog(stage);
                },
              });
              session.render = {busy: false, progress: 100, stage: '원클릭 풀 자동 제작 완료!', error: '', lastOutput: outResult};
              addLog(`최종 숏츠 완성: ${outResult.filename}`);
              saveSessionState();
              void syncCompletedOutput(outResult);
            }
          } else {
            saveSessionState();
          }
        } catch (err) {
          session.flow.busy = false;
          session.flow.status = 'error';
          session.flow.message = `원격 실행 오류: ${err.message}`;
          session.render.busy = false;
          addLog(`원격 Flow 오류: ${err.message}`);
          saveSessionState();
        }
      })();

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/flow/import-latest') {
      const imported = await importLatestFlowVideo(flowDownloadsDir, session.sourcesDir);
      const probe = await probeMedia(imported.filePath).catch(() => ({duration: 8, width: 1080, height: 1920}));
      const asset = {
        id: `flow-${Date.now()}`,
        kind: 'flow',
        mediaType: 'video',
        label: `Google Flow AI 영상 (${probe.duration || 8}초)`,
        filename: imported.filename,
        originalName: imported.originalName,
        filePath: imported.filePath,
        width: probe.width,
        height: probe.height,
        sourceDurationSec: probe.duration || 8,
        cutoutPath: null,
        cutoutWarning: '',
        useCutout: false,
        enabled: true,
        durationSec: Math.min(15, probe.duration || 8),
        trimStart: 0,
        trimEnd: Number(Math.min(15, probe.duration || 8).toFixed(1)),
      };
      for (const a of session.assets) {
        if (a.kind === 'flow') a.enabled = false;
      }
      session.assets.unshift(asset);
      addLog(`최신 Google Flow 영상을 불러왔습니다: ${imported.originalName} — 미리보기에서 원본 변형이 없는지 확인 후 제작해 주세요.`);
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/render') {
      const isBatchWorker = req.headers['x-batch-worker'] === '1';
      if ((batchQueue.busy && !isBatchWorker) || session.render.busy) {
        return sendJson(res, 409, {error: '이미 영상을 제작 중이거나 연속 예약 작업이 진행 중입니다. 잠시만 기다려 주세요.'});
      }
      const body = await readJsonBody(req);
      if (body.options) session.options = {...session.options, ...body.options};
      if (body.facts) session.facts = {...session.facts, ...body.facts};

      const photosOnly = Boolean(body.photosOnly);
      const fastRecompose = Boolean(body.fastRecompose);
      let activeAssets = session.assets.filter(a => a.enabled !== false && (!photosOnly || a.mediaType === 'image'));
      if (!activeAssets.length) {
        throw new Error(photosOnly
          ? '사진만으로 제작할 이미지가 없습니다. 품번을 불러오거나 사진을 추가해 주세요.'
          : '영상에 넣을 사진 또는 동영상을 1개 이상 먼저 추가해 주세요.');
      }
      if (hasLegacyScriptDefect(session.options.showhostScript)) {
        session.options.showhostScript = '';
      }

      // 0원 재합성/사진모드에서도 대표 1컬러만 들어있고 공식몰에 타 컬러가 있으면 자동 보강해 다양한 컬러 + 멀티 분할 쇼케이스 적용!
      const officialGroups = Array.isArray(session.officialColorGroups) ? session.officialColorGroups : [];
      let renderSplitPool = Array.isArray(session.splitColorAssets)
        ? session.splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath))
        : [];
      if (officialGroups.length >= 2 && renderSplitPool.length < Math.min(officialGroups.length, 4)) {
        const curG = officialGroups.find(g => g.colorTag === session.selectedColorTag) || officialGroups[0];
        if (curG) {
          try {
            const dl = await downloadOfficialColorGroupAssets(curG, officialGroups, session.sourcesDir);
            if (dl?.splitColorAssets?.length) {
              session.splitColorAssets = dl.splitColorAssets;
              renderSplitPool = dl.splitColorAssets.filter(a => a?.filePath && fs.existsSync(a.filePath));
              addLog(`🎨 전 컬러 자동 확보: ${renderSplitPool.length}가지 컬러 멀티 분할 준비 완료`);
            }
          } catch {}
        }
      }
      const hasVidsInActive = activeAssets.some(a => a.kind === 'vids');
      if (hasVidsInActive && renderSplitPool.length >= 2 && session.selectedColorTag) {
        const vidsOnly = activeAssets.filter(a => a.mediaType === 'video');
        const userAndMannequinImgs = activeAssets.filter(
          a => a.mediaType === 'image' && (a.kind === 'mannequin' || a.kind === 'upload' || a.kind === 'manual')
        );
        // 대표 컬러의 옆모습·뒷모습 멀티 구도(1번 대표 시작컷 제외)도 버리지 않고 최대 2장 유지!
        const heroId = session.flow?.heroAssetId || '';
        const officialAnglePool = activeAssets.filter(
          a => a.mediaType === 'image' && a.kind === 'official' && a.id !== heroId && !/-1$/.test(String(a.id || ''))
        );
        const angleCuts = [];
        if (officialAnglePool.length >= 2) {
          // 보통 공식몰 구도 3(인덱스 1) = 옆모습, 구도 4(인덱스 2) = 뒷모습 우선 선택
          const sideCandidate = officialAnglePool[1] || officialAnglePool[0];
          const backCandidate = officialAnglePool[2] || officialAnglePool[1] || null;
          if (sideCandidate) {
            angleCuts.push({
              ...sideCandidate,
              isAngleCut: true,
              colorName: sideCandidate.colorName && !/옆|측면/.test(sideCandidate.colorName)
                ? `${String(sideCandidate.colorName).replace(/\([^)]*\)/g, '').trim()} · 옆면`
                : (sideCandidate.colorName || '옆면 핏'),
            });
          }
          if (backCandidate && backCandidate.id !== sideCandidate?.id) {
            angleCuts.push({
              ...backCandidate,
              isAngleCut: true,
              colorName: backCandidate.colorName && !/뒤|후면/.test(backCandidate.colorName)
                ? `${String(backCandidate.colorName).replace(/\([^)]*\)/g, '').trim()} · 뒷면`
                : (backCandidate.colorName || '뒷면 실루엣'),
            });
          }
        } else if (officialAnglePool.length === 1) {
          angleCuts.push({...officialAnglePool[0], isAngleCut: true});
        }
        const otherColorCuts = renderSplitPool
          .filter(a => a.kind === 'split-color' && String(a.colorTag || '') !== String(session.selectedColorTag))
          .slice(0, 2)
          .map((a, idx) => ({...a, id: `render-other-${a.colorTag || idx + 1}`, kind: 'official', mediaType: 'image', enabled: true, durationSec: 1.7}));
        if (otherColorCuts.length || angleCuts.length) {
          activeAssets = [...vidsOnly, ...angleCuts, ...userAndMannequinImgs, ...otherColorCuts];
        }
      }

      session.render = {busy: true, progress: 5, stage: fastRecompose ? '⚡ 대본·자막 초고속 재합성 준비 중…' : '영상 제작 준비 중…', error: '', lastOutput: session.render.lastOutput};
      addLog(fastRecompose ? '⚡ 기존 영상·사진 캐시를 유지하고 대본·자막만 초고속 재합성합니다.' : '15~20초 스마트스토어 9:16 숏츠 자동 제작을 시작합니다.');

      const renderWorkDir = path.join(session.dir, `render-${Date.now()}`);
      const baseFastTrackCache = session.fastTrackCache
        || (session.render?.lastOutput?.fastTrackCache?.dir && fs.existsSync(session.render.lastOutput.fastTrackCache.dir)
          ? session.render.lastOutput.fastTrackCache
          : null);
      const renderCacheDir = baseFastTrackCache?.dir || path.join(session.dir, `fast-track-cache`);
      const preserveBgmId = fastRecompose ? (baseFastTrackCache?.builtinBgm || '') : '';
      const bgmChoice = await resolveBgmForRender({preserveBgmId});
      // 사용자가 대본을 수정했거나 초고속 재합성 모드면 이전 성우 WAV 캐시만 무효화하고 영상·사진·4분할·엔딩 캐시는 100% 재사용!
      // 단, 방금 [▶ 듣기] 미리듣기로 생성해 둔 동일 대본·성우·속도 WAV가 있으면 15초 중복 TTS 없이 즉시 재사용!
      const effectivePrebaked = baseFastTrackCache ? {...baseFastTrackCache} : {};
      if (effectivePrebaked.showhostResult) {
        const prevScriptNorm = (effectivePrebaked.showhostResult.lines || []).join('\n').trim();
        const curScriptNorm = String(session.options.showhostScript || '').trim();
        if (fastRecompose || (curScriptNorm && curScriptNorm !== prevScriptNorm)) {
          effectivePrebaked.showhostResult = null;
        }
      }
      if (!effectivePrebaked.showhostResult && session.options.showhostEnabled !== false) {
        const reusablePreview = getReusablePreviewShowhostResult({
          scriptText: session.options.showhostScript || '',
          voice: session.options.showhostVoice || DEFAULT_SHOWHOST_VOICE,
          speed: session.options.showhostSpeed ?? DEFAULT_SHOWHOST_SPEED,
        });
        if (reusablePreview) {
          effectivePrebaked.showhostResult = reusablePreview;
          addLog(`⚡ 미리듣기에서 생성한 쇼호스트 음성(${reusablePreview.durationSec}초)을 즉시 재사용합니다.`);
        }
      }
      const prebakedPayload = Object.keys(effectivePrebaked).length ? effectivePrebaked : null;
      const effectiveMotionStyle = (fastRecompose && (!session.options.motionStyle || session.options.motionStyle === 'auto-random') && session.render?.lastOutput?.motionStyleId)
        ? session.render.lastOutput.motionStyleId
        : session.options.motionStyle;
      renderShortsVideo({
        assets: activeAssets,
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        options: {
          ...session.options,
          motionStyle: effectiveMotionStyle,
          photosOnly,
          dynamicPhotoCinema: body.dynamicPhotoCinema !== undefined ? Boolean(body.dynamicPhotoCinema) : (session.options.dynamicPhotoCinema !== false),
          builtinBgm: bgmChoice.builtinBgm,
          splitColorAssets: renderSplitPool,
        },
        bgmPath: bgmChoice.bgmPath,
        workDir: renderWorkDir,
        outputsDir,
        logoPath,
        prebaked: prebakedPayload,
        cacheDir: renderCacheDir,
        onProgress: (stage, progress) => {
          session.render.stage = stage;
          session.render.progress = progress;
          addLog(stage);
        },
      }).then((result) => {
        if (result.fastTrackCache) session.fastTrackCache = result.fastTrackCache;
        if (result.motionStyleId && REGULAR_MOTION_STYLE_IDS.includes(result.motionStyleId)) {
          session.options.lastRandomMotionStyle = result.motionStyleId;
        }
        if (result.bbcPaletteId && REGULAR_BBC_PALETTE_IDS.includes(result.bbcPaletteId)) {
          session.options.lastRandomBbcPalette = result.bbcPaletteId;
        }
        if (Array.isArray(result.usedSfxIds) && result.usedSfxIds.length) {
          session.options.lastUsedSfxIds = result.usedSfxIds;
        }
        session.render = {
          busy: false,
          progress: 100,
          stage: '제작 완료',
          error: '',
          lastOutput: result,
        };
        addLog(`완성 파일 저장됨: ${result.filename} (${result.durationSec}초 · 모션: ${result.motionStyleLabel || ''} · ${(result.sizeBytes / (1024 * 1024)).toFixed(1)}MB${result.cacheHits ? ` · ⚡ 패스트트랙 ${result.cacheHits}컷 재사용` : ''})`);
        saveSessionState();
        void syncCompletedOutput(result);
      }).catch((err) => {
        session.render = {
          busy: false,
          progress: 0,
          stage: '제작 오류',
          error: err.message || '영상 제작에 실패했습니다.',
          lastOutput: session.render.lastOutput,
        };
        addLog(`오류: ${err.message}`);
      });

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/showhost/regenerate-script') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (body.facts) session.facts = {...session.facts, ...body.facts};
      if (body.includeSevenDayShipping !== undefined) {
        session.options.includeSevenDayShipping = Boolean(body.includeSevenDayShipping);
      }
      const built = await generateShowhostScriptWithGemini(session.facts, {
        includeSevenDayShipping: session.options.includeSevenDayShipping !== false,
        hasMannequinPhotos: session.assets.some(a => a.enabled !== false && a.kind === 'mannequin'),
        storeName: loadPublishSettingsSync(dataDir).storeName || '동탄롯데 지오다노',
      });
      session.options.showhostScript = built.fullText;
      saveSessionState();
      return sendJson(res, 200, {script: built.fullText, lines: built.lines, source: built.source, state: await buildClientState()});
    }

    if (req.method === 'POST' && url.pathname === '/api/showhost/preview') {
      const body = await readJsonBody(req).catch(() => ({}));
      const voice = String(body.voice || session.options.showhostVoice || DEFAULT_SHOWHOST_VOICE);
      const speed = normalizeShowhostSpeed(body.speed ?? session.options.showhostSpeed ?? DEFAULT_SHOWHOST_SPEED);
      const scriptText = String(body.script ?? session.options.showhostScript ?? '').trim() || buildShowhostScript(session.facts).fullText;
      session.options.showhostVoice = voice;
      session.options.showhostSpeed = speed;
      session.options.showhostScript = scriptText;

      const reusable = getReusablePreviewShowhostResult({scriptText, voice, speed});
      if (reusable) {
        saveSessionState();
        addLog(`⚡ 기존 쇼호스트 미리듣기 즉시 재생 (${reusable.voiceName || voice} · ${speed}x · ${reusable.durationSec}초)`);
        return sendJson(res, 200, {
          audioUrl: toMediaUrl(reusable.wavPath),
          durationSec: reusable.durationSec,
          voice: reusable.voice,
          speed: reusable.speed,
          reused: true,
        });
      }

      const previewDir = path.join(session.dir, 'showhost-preview');
      await mkdir(previewDir, {recursive: true});
      const outWavPath = path.join(previewDir, `preview-${voice}-${Date.now()}.wav`);
      const ttsRes = await synthesizeShowhostAudio({
        scriptText,
        voice,
        speed,
        outWavPath,
        workDir: previewDir,
      });
      const sig = computeShowhostVoiceSignature({scriptText, voice: ttsRes.voice, speed: ttsRes.speed});
      session.lastShowhostPreview = {
        sig,
        ...ttsRes,
        createdAt: Date.now(),
      };
      saveSessionState();
      prunePreviewDir(previewDir, {
        keepMax: 2,
        protectedPaths: new Set([path.resolve(ttsRes.wavPath).toLowerCase()]),
      });
      addLog(`🎙 쇼호스트 미리듣기 생성 완료 (${ttsRes.voiceName || voice} · ${speed}x · ${ttsRes.durationSec}초)`);
      return sendJson(res, 200, {
        audioUrl: toMediaUrl(ttsRes.wavPath),
        durationSec: ttsRes.durationSec,
        voice: ttsRes.voice,
        speed: ttsRes.speed,
        reused: false,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/bgm/preview') {
      const id = String(url.searchParams.get('id') || 'lounge-pad').trim();
      if (!id || id === 'none') {
        return sendJson(res, 400, {error: '무음 상태에서는 미리듣기를 재생할 수 없습니다.'});
      }
      if (id.startsWith('custom:')) {
        const track = await resolveCustomBgmTrack(id, dataDir);
        if (!track || !fs.existsSync(track.filePath)) {
          return sendJson(res, 404, {error: '선택한 내 음악 파일을 찾지 못했습니다.'});
        }
        return serveMediaFile(req, res, track.filePath, false);
      }
      if (!BUILTIN_BGM_PRESETS[id]) {
        return sendJson(res, 404, {error: '알 수 없는 내장 BGM 프리셋입니다.'});
      }
      const cachePath = path.join(bgmPreviewCacheDir, `preview-${id}-v2.wav`);
      if (!fs.existsSync(cachePath)) {
        await generateBuiltinBgmWav(id, cachePath, 14);
      }
      return serveMediaFile(req, res, cachePath, false);
    }

    if (req.method === 'POST' && url.pathname === '/api/bgm/library-upload') {
      const rawName = decodeURIComponent(url.searchParams.get('name') || '내배경음악.mp3');
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 80 * 1024 * 1024) throw new Error('음악 파일은 80MB 이하만 추가할 수 있습니다.');
        chunks.push(chunk);
      }
      const buf = Buffer.concat(chunks);
      if (!buf.length) throw new Error('빈 오디오 파일입니다.');
      const savedTrack = await saveCustomBgmBuffer(buf, rawName, dataDir);
      session.options.builtinBgm = savedTrack.id;
      session.bgm = null;
      addLog(`내 음악 보관함(숏츠BGM)에 추가 및 선택됨: ${savedTrack.filename}`);
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/trend/apply') {
      const strategy = buildTrendStrategy({
        product: session.product,
        facts: {...session.facts, storeUrl: session.facts.productUrl || loadPublishSettingsSync(dataDir).storeUrl, storeName: loadPublishSettingsSync(dataDir).storeName},
        garmentCategory: session.flow?.garmentCategory || 'auto',
      });
      const rec = strategy.recommended;
      if (rec.presetId && FLOW_PRESETS[rec.presetId]) {
        session.flow.presetId = rec.presetId;
      }
      session.options = {
        ...session.options,
        captionStyle: rec.captionStyle,
        captionPosition: rec.captionPosition,
        videoSpeed: rec.videoSpeed,
        transitionStyle: rec.transitionStyle,
        builtinBgm: rec.builtinBgm,
        includeSplitShowcase: Boolean(rec.includeSplitShowcase),
      };
      session.bgm = null; // 추천 내장 BGM이 즉시 적용되도록 1회성 수동 BGM 해제

      const promptData = buildFlowPrompt({
        product: {...(session.product || {}), ...session.facts},
        assets: session.assets,
        modelId: session.flow.modelId,
        durationSec: session.flow.durationSec,
        presetId: session.flow.presetId,
        customDirection: session.flow.customDirection,
        garmentCategory: session.flow.garmentCategory,
      });
      session.flow.promptEn = promptData.promptEn;
      session.flow.summaryKo = promptData.summaryKo;

      addLog(`🎯 트렌드 저격 6종 자동 세팅 적용됨: ${strategy.badge}`);
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/publish/open-logins') {
      const body = await readJsonBody(req).catch(() => ({}));
      const platforms = Array.isArray(body?.platforms) && body.platforms.length
        ? body.platforms
        : ['clip', 'youtube', 'reels'];
      await openPlatformLoginTabs({
        platforms,
        profileDir: flowProfileDir,
        log: addLog,
      });
      addLog('전용 Chrome에 클립 · 유튜브 · 인스타(Meta) 로그인 창을 열었습니다.');
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/publish/remote-prepare') {
      if (session.publishRemote?.busy) {
        return sendJson(res, 409, {error: '이미 플랫폼 동시 업로드 준비가 진행 중입니다.'});
      }
      const body = await readJsonBody(req);
      const platforms = Array.isArray(body?.platforms) ? body.platforms : ['clip', 'youtube', 'reels'];
      const outputsList = await listOutputs();
      let videoPath = '';
      if (body?.filename) {
        const safeName = path.basename(String(body.filename).trim());
        const cand = path.resolve(outputsDir, safeName);
        if (cand.startsWith(path.resolve(outputsDir)) && fs.existsSync(cand)) videoPath = cand;
      }
      if (!videoPath && session.render.lastOutput?.outputPath && fs.existsSync(session.render.lastOutput.outputPath)) {
        videoPath = session.render.lastOutput.outputPath;
      }
      if (!videoPath && outputsList.length) {
        const latestCand = path.join(outputsDir, outputsList[0].filename);
        if (fs.existsSync(latestCand)) videoPath = latestCand;
      }
      if (!videoPath) {
        throw new Error('업로드할 완성 영상(.mp4)이 없습니다. 먼저 숏츠를 제작해 주세요.');
      }

      const publishSettings = loadPublishSettingsSync(dataDir);
      const defaultKit = buildPublishKit({
        product: session.product,
        facts: session.facts,
        garmentCategory: session.flow?.garmentCategory || 'auto',
        publishSettings,
      });

      const coverCand = videoPath.replace(/\.mp4$/i, '_커버.jpg');
      const coverPath = fs.existsSync(coverCand)
        ? coverCand
        : (session.render.lastOutput?.coverPath && fs.existsSync(session.render.lastOutput.coverPath) ? session.render.lastOutput.coverPath : '');
      const hasAiVideo = (session.assets || []).some(a => a.enabled !== false && a.mediaType === 'video' && (a.kind === 'vids' || a.kind === 'flow'));

      const clipPayload = {
        title: String(body?.clip?.title ?? defaultKit.clip.title ?? ''),
        body: String(body?.clip?.body ?? defaultKit.clip.body ?? ''),
        coverPath,
        attachCover: body?.clip?.attachCover !== false,
        hasAiVideo,
        productUrl: defaultKit.clip.productUrl || defaultKit.effectiveUrl || '',
        productId: defaultKit.clip.productId || defaultKit.productId || '',
        style: defaultKit.clip.style || session.facts?.style || '',
        storeName: defaultKit.clip.storeName || defaultKit.storeName || '',
        headline: defaultKit.clip.headline || session.facts?.headline || '',
        gender: defaultKit.clip.gender || session.facts?.gender || session.product?.gender || '',
      };
      const shortsPayload = {
        title: String(body?.shorts?.title ?? defaultKit.shorts.title ?? ''),
        description: String(body?.shorts?.description ?? defaultKit.shorts.description ?? ''),
        tags: body?.shorts?.tags ?? defaultKit.shorts.tags ?? [],
        categoryName: String(body?.shorts?.categoryName || defaultKit.shorts.categoryName || '노하우/스타일'),
        pinnedComment: String(body?.shorts?.pinnedComment ?? defaultKit.shorts.pinnedComment ?? ''),
      };
      const reelsPayload = {
        caption: String(body?.reels?.caption ?? defaultKit.reels.caption ?? ''),
      };

      session.publishRemote = {
        busy: true,
        status: 'running',
        message: '🚀 전용 Chrome에서 선택한 플랫폼 업로드 화면을 자동 준비하는 중…',
        results: [],
      };
      saveSessionState();

      (async () => {
        try {
          const out = await runMultiPlatformPrepare({
            platforms,
            videoPath,
            coverPath,
            hasAiVideo,
            clip: clipPayload,
            shorts: shortsPayload,
            reels: reelsPayload,
            profileDir: flowProfileDir,
            onStatus: (msg) => {
              session.publishRemote.message = msg;
              addLog(msg);
            },
          });
          session.publishRemote = {
            busy: false,
            status: 'completed',
            message: out.summary,
            results: out.results || [],
          };
          addLog(out.summary);
          saveSessionState();
        } catch (err) {
          session.publishRemote = {
            busy: false,
            status: 'error',
            message: `동시 업로드 준비 오류: ${err.message}`,
            results: [],
          };
          addLog(`동시 업로드 준비 오류: ${err.message}`);
          saveSessionState();
        }
      })();

      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/publish/youtube-comment') {
      const body = await readJsonBody(req);
      const publishSettings = loadPublishSettingsSync(dataDir);
      const defaultKit = buildPublishKit({
        product: session.product,
        facts: session.facts,
        garmentCategory: session.flow?.garmentCategory || 'auto',
        publishSettings,
      });
      const commentText = String(body?.commentText ?? defaultKit.shorts.pinnedComment ?? '').trim();
      const titleHint = String(body?.titleHint ?? defaultKit.shorts.title ?? '').trim();
      if (!commentText) {
        throw new Error('입력할 고정 댓글 문구가 비어 있습니다.');
      }
      const out = await prepareYoutubePinnedComment({
        profileDir: flowProfileDir,
        commentText,
        titleHint,
        onStatus: (msg) => addLog(msg),
      });
      session.publishRemote = {
        ...(session.publishRemote || {}),
        busy: false,
        status: out.ok ? 'completed' : 'error',
        message: out.message,
      };
      addLog(out.message);
      saveSessionState();
      return sendJson(res, 200, {
        ...(await buildClientState()),
        commentResult: out,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/publish/settings') {
      const body = await readJsonBody(req);
      await savePublishSettings(dataDir, body || {});
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/storage/settings') {
      const body = await readJsonBody(req);
      await saveStorageSettings(dataDir, body || {});
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/outputs/sync-drive') {
      const body = await readJsonBody(req);
      const safeName = path.basename(String(body?.filename || '').trim());
      if (!safeName || !/\.mp4$/i.test(safeName)) {
        throw new Error('전송할 완성 영상 파일명을 확인해 주세요.');
      }
      const targetPath = path.resolve(outputsDir, safeName);
      if (!targetPath.startsWith(path.resolve(outputsDir)) || !fs.existsSync(targetPath)) {
        throw new Error('해당 완성 영상 파일을 찾지 못했습니다.');
      }
      if (session.sync?.busy) {
        return sendJson(res, 409, {error: '이미 Google 드라이브 업로드가 진행 중입니다. 잠시만 기다려 주세요.'});
      }
      void syncCompletedOutput({outputPath: targetPath, filename: safeName}, {forceDesktop: true, forceDrive: true});
      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/open-folder') {
      const body = await readJsonBody(req);
      const storage = loadStorageSettingsSync(dataDir);
      const targetDir = body.target === 'flow-prep'
        ? session.flowPrepDir
        : body.target === 'cutouts'
          ? session.cutoutsDir
          : body.target === 'desktop-outputs'
            ? getDesktopOutputsDir(storage.desktopFolderName)
            : body.target === 'bgm-library'
              ? await ensureDesktopBgmDir()
              : outputsDir;
      await mkdir(targetDir, {recursive: true});
      if (process.platform === 'win32') {
        const heroFile = body.target === 'flow-prep' && session.flow.preparedImages?.[0];
        const args = (heroFile && fs.existsSync(heroFile)) ? [`/select,${heroFile}`] : [targetDir];
        const child = spawn('explorer.exe', args, {detached: true, stdio: 'ignore'});
        child.on('error', () => {});
        child.unref();
      }
      addLog(`폴더를 열었습니다: ${targetDir}`);
      return sendJson(res, 200, {ok: true, path: targetDir});
    }

    if (req.method === 'POST' && url.pathname === '/api/batch/start') {
      if (batchQueue.busy || session.flow.busy || session.render.busy) {
        return sendJson(res, 409, {error: '이미 다른 제작 또는 연속 예약 작업이 진행 중입니다.'});
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const styles = parseBatchStyleCodes(body.styles);
      if (!styles.length) {
        throw new Error('연속 제작할 6자리 품번을 1개 이상 입력해 주세요. (예: 116955, 115915)');
      }
      const mode = body.mode === 'photos-only' ? 'photos-only' : 'vids-8s';
      batchQueue.busy = true;
      batchQueue.stopRequested = false;
      batchQueue.mode = mode;
      batchQueue.currentIndex = 0;
      batchQueue.startedAt = Date.now();
      batchQueue.finishedAt = 0;
      batchQueue.items = styles.map(style => ({
        style,
        name: '',
        status: 'pending',
        message: '대기 중',
        filename: '',
        coverFilename: '',
        durationSec: 0,
        error: '',
      }));
      const addr = server.address();
      const activePort = (typeof addr === 'object' && addr && addr.port) ? addr.port : requestedPort;
      void runBatchQueueWorker(activePort);
      return sendJson(res, 202, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/batch/cancel') {
      if (batchQueue.busy) {
        batchQueue.stopRequested = true;
        addLog('⏹ 다중 품번 연속 제작 중지를 요청했습니다. 현재 품번 종료 후 멈춥니다.');
      }
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'POST' && url.pathname === '/api/cleanup') {
      const body = await readJsonBody(req).catch(() => ({}));
      const result = runAutoWorkspaceCleanup({pruneActiveSources: Boolean(body.pruneActiveSources)});
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && url.pathname === '/api/reset') {
      if (batchQueue.busy || session.render.busy || session.flow.busy) {
        throw new Error('영상 제작 또는 연속 예약 작업 중에는 초기화할 수 없습니다.');
      }
      stopFlowDownloadWatcher();
      session = createInitialSession();
      addLog('새 작업실이 열렸습니다. (이전에 완성한 영상은 outputs 폴더에 안전하게 보관됩니다.)');
      saveSessionState();
      return sendJson(res, 200, await buildClientState());
    }

    if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
      const rel = url.pathname.slice('/media/'.length).split('/').map(decodeURIComponent).join(path.sep);
      const target = path.join(root, rel);
      const forceDownload = url.searchParams.get('download') === '1';
      return serveMediaFile(req, res, target, forceDownload);
    }

    if (req.method === 'GET') {
      const reqPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(publicDir, reqPath);
      if (fullPath.startsWith(path.resolve(publicDir)) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const content = await readFile(fullPath);
        res.writeHead(200, {
          'Content-Type': mimeForExt(path.extname(fullPath)),
          'Cache-Control': 'no-store',
        });
        return res.end(content);
      }
    }

    sendJson(res, 404, {error: '요청하신 경로를 찾을 수 없습니다.'});
  } catch (err) {
    sendJson(res, 400, {error: err.message || '요청 처리 중 오류가 발생했습니다.'});
  }
});

const requestedPort = Number(process.env.PORT || 4180);
server.listen(requestedPort, '0.0.0.0', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const openUrl = `http://127.0.0.1:${actualPort}/`;
  console.log(`\n지오다노 숏츠등록기 실행됨: ${openUrl}`);
  if (process.env.NO_AUTO_OPEN !== '1' && process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', openUrl], {windowsHide: true, stdio: 'ignore'});
    child.on('error', () => {});
  }
  const startupCleanupTimer = setTimeout(() => {
    try { runAutoWorkspaceCleanup({silent: false}); } catch {}
  }, 30 * 1000);
  if (startupCleanupTimer.unref) startupCleanupTimer.unref();
  const periodicCleanupTimer = setInterval(() => {
    try { runAutoWorkspaceCleanup({silent: false}); } catch {}
  }, 2 * 60 * 60 * 1000);
  if (periodicCleanupTimer.unref) periodicCleanupTimer.unref();
});

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason?.stack || reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.stack || err);
});

process.on('SIGINT', async () => {
  await closeFlowChrome();
  process.exit(0);
});
