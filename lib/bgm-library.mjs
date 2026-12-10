import fs from 'node:fs';
import {copyFile, mkdir, readdir, stat, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {findDesktopBaseDir, getGoogleDriveStudioDir} from './storage-sync.mjs';

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg']);

export function getDriveBgmDir(folderName = '지오다노_숏츠') {
  const studioDir = getGoogleDriveStudioDir(folderName);
  return studioDir ? path.join(studioDir, '_BGM') : null;
}

export function getDesktopBgmDir() {
  return path.join(findDesktopBaseDir(), '숏츠BGM');
}

export function getPrimaryBgmDir(folderName = '지오다노_숏츠') {
  return getDriveBgmDir(folderName) || getDesktopBgmDir();
}

export function getInternalBgmDir(dataDir) {
  return path.join(dataDir, 'bgm-library');
}

export async function ensureDesktopBgmDir() {
  const driveDir = getDriveBgmDir();
  const desktopDir = getDesktopBgmDir();
  await mkdir(desktopDir, {recursive: true}).catch(() => {});
  if (driveDir) {
    await mkdir(driveDir, {recursive: true}).catch(() => {});
    // 바탕화면 숏츠BGM에 이미 넣어둔 곡이 있으면 구글드라이브 _BGM으로 최초 1회 복사 동기화
    try {
      const entries = await readdir(desktopDir, {withFileTypes: true});
      for (const e of entries) {
        if (!e.isFile()) continue;
        if (!AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) continue;
        const dst = path.join(driveDir, e.name);
        if (!fs.existsSync(dst)) {
          await copyFile(path.join(desktopDir, e.name), dst).catch(() => {});
        }
      }
    } catch {}
    return driveDir;
  }
  return desktopDir;
}

function makeCustomTrackId(filePath) {
  const h = createHash('sha1').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 12);
  return `custom:${h}`;
}

function formatTrackLabel(filename, source) {
  const base = path.basename(filename, path.extname(filename)).replace(/[_]+/g, ' ').trim();
  const badge = source === 'drive' ? '☁ 드라이브' : (source === 'desktop' ? '내 음악' : '보관함');
  return `💿 [${badge}] ${base}`;
}

/**
 * Google 드라이브 [지오다노_숏츠/_BGM] · 바탕화면 [숏츠BGM] · 내부 [data/bgm-library]의 사용자 음악을 통합 반환한다.
 */
export async function listCustomBgmTracks(dataDir) {
  const driveDir = getDriveBgmDir();
  const dirs = [
    ...(driveDir ? [{dir: driveDir, source: 'drive'}] : []),
    {dir: getDesktopBgmDir(), source: 'desktop'},
    {dir: getInternalBgmDir(dataDir), source: 'internal'},
  ];
  const tracks = [];
  const seenNames = new Set();

  for (const {dir, source} of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const entries = await readdir(dir, {withFileTypes: true});
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        const keyLower = entry.name.toLowerCase();
        if (seenNames.has(keyLower)) continue;
        seenNames.add(keyLower);

        const fullPath = path.join(dir, entry.name);
        const st = await stat(fullPath).catch(() => null);
        if (!st || st.size < 1024) continue;
        tracks.push({
          id: makeCustomTrackId(fullPath),
          filename: entry.name,
          label: formatTrackLabel(entry.name, source),
          filePath: fullPath,
          sizeBytes: st.size,
          source,
          updatedAt: st.mtime.toISOString(),
        });
      }
    } catch {}
  }

  tracks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return tracks;
}

export async function resolveCustomBgmTrack(trackId, dataDir) {
  if (!trackId || !String(trackId).startsWith('custom:')) return null;
  const list = await listCustomBgmTracks(dataDir);
  return list.find(t => t.id === trackId) || null;
}

/**
 * 사용자가 화면에서 추가한 MP3/WAV 파일을 바탕화면 [숏츠BGM] 폴더에 안전하게 복사 보관한다.
 */
export async function saveCustomBgmBuffer(buf, originalName, dataDir) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  if (!AUDIO_EXTS.has(ext)) {
    throw new Error('MP3, WAV, M4A, AAC, OGG 오디오 파일만 추가할 수 있습니다.');
  }
  const safeBase = path.basename(String(originalName || 'bgm'), ext)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || `내배경음악_${Date.now()}`;

  const driveDir = getDriveBgmDir();
  let targetDir = driveDir || getDesktopBgmDir();
  let source = driveDir ? 'drive' : 'desktop';
  try {
    await mkdir(targetDir, {recursive: true});
  } catch {
    targetDir = getDesktopBgmDir();
    source = 'desktop';
    try {
      await mkdir(targetDir, {recursive: true});
    } catch {
      targetDir = getInternalBgmDir(dataDir);
      source = 'internal';
      await mkdir(targetDir, {recursive: true});
    }
  }

  let destPath = path.join(targetDir, `${safeBase}${ext}`);
  if (fs.existsSync(destPath)) {
    destPath = path.join(targetDir, `${safeBase}_${Date.now().toString().slice(-4)}${ext}`);
  }
  await writeFile(destPath, buf);
  const st = await stat(destPath);
  const filename = path.basename(destPath);
  return {
    id: makeCustomTrackId(destPath),
    filename,
    label: formatTrackLabel(filename, source),
    filePath: destPath,
    sizeBytes: st.size,
    source,
    updatedAt: st.mtime.toISOString(),
  };
}
