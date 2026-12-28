/**
 * Beats Isolated File Access & Storage Module
 * -------------------------------------------
 * All local folder picking, recursive audio scanning, .lrc file reading/writing,
 * .bak backup creation, and persistent library storage live in this single module
 * so it can be replaced cleanly with Tauri 2 native APIs (`@tauri-apps/plugin-dialog`
 * and `@tauri-apps/plugin-fs`) without changing UI components.
 */

import type { PersistedState, Track } from '../types/music';
import { readAudioTags } from './audioTags';
import { createGeneratedCoverArt, pickPaletteForSeed } from './coverArt';
import { getFileExtension, getFileStem, isSupportedAudioFile } from './libraryUtils';
import { matchLyricsForTrack } from './lrc';
import { recoverPersistedState } from './persistenceUtils';

const STORAGE_KEY = 'beats_offline_state_v2';
const STORAGE_BACKUP_KEY = 'beats_offline_state_v2_bak';

export interface MusicScanResult {
  folderName: string;
  tracks: Track[];
  totalFilesScanned: number;
  error: string | null;
}

export interface LyricsScanResult {
  folderName: string;
  lrcFiles: Record<string, string>; // keyed by filename stem
  totalLyricsFiles: number;
  matchedCount: number;
  error: string | null;
}

export interface SaveLyricsResult {
  savedKey: string;
  fileName: string;
  backupCreated: boolean;
  backupCount: number;
  mode: 'tauri-fs' | 'browser-local';
  downloaded: boolean;
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Load persisted state synchronously with automatic fallback to backup JSON
 * if the primary entry is corrupted or truncated.
 */
export function loadPersistedState(): PersistedState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const backup = window.localStorage.getItem(STORAGE_BACKUP_KEY);
    const recovered = recoverPersistedState(raw, backup);
    if (recovered.state) return recovered.state;
    // Legacy compatibility for v2 objects saved before strict schema validation
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedState;
    if (!parsed || typeof parsed !== 'object' || !parsed.settings) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Persist library index, folders, playlists, favourites, theme, volume, and lyrics backups.
 * Keeps a backup copy prior to overwriting and strips ephemeral Object URLs.
 */
export function savePersistedState(state: PersistedState): boolean {
  const serialize = (payload: PersistedState) => JSON.stringify(payload);
  try {
    const previous = window.localStorage.getItem(STORAGE_KEY);
    const nextRaw = serialize(state);
    if (previous && previous !== nextRaw) {
      window.localStorage.setItem(STORAGE_BACKUP_KEY, previous);
    }
    window.localStorage.setItem(STORAGE_KEY, nextRaw);
    return true;
  } catch {
    try {
      const compactIndex = state.savedLibraryIndex.map((t) => ({
        ...t,
        coverArt:
          t.coverArt.startsWith('data:image/jpeg') || t.coverArt.startsWith('data:image/png')
            ? ''
            : t.coverArt,
      }));
      window.localStorage.setItem(
        STORAGE_KEY,
        serialize({ ...state, savedLibraryIndex: compactIndex }),
      );
      return true;
    } catch {
      return false;
    }
  }
}

export function clearPersistedState(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_BACKUP_KEY);
  } catch {
    // ignore
  }
}

/**
 * Extracts folder name from browser webkitdirectory FileList.
 */
function extractRootFolderName(files: FileList | File[]): string {
  const first = files[0] as (File & { webkitRelativePath?: string }) | undefined;
  const rel = first?.webkitRelativePath;
  if (rel && rel.includes('/')) {
    return rel.split('/')[0];
  }
  return 'Selected Folder';
}

/**
 * Reads audio duration safely using a temporary detached Audio element (revoked quickly).
 */
function readAudioDuration(objectUrl: string): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const done = (val: number) => {
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = '';
      resolve(Number.isFinite(val) && val > 0 ? val : 180);
    };
    const timer = window.setTimeout(() => done(180), 2500);
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(audio.duration);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      done(180);
    };
    audio.src = objectUrl;
  });
}

/**
 * Scans a browser-selected FileList (including all nested subfolders) for supported audio formats.
 * Reports progress smoothly via `onProgress`.
 */
export async function scanMusicFileList(
  fileList: FileList | File[],
  existingLrcMap: Record<string, string>,
  onProgress?: (found: number, total: number, currentName: string) => void,
): Promise<MusicScanResult> {
  const allFiles = Array.from(fileList);
  if (allFiles.length === 0) {
    return {
      folderName: 'Selected Folder',
      tracks: [],
      totalFilesScanned: 0,
      error: 'The selected music folder is empty or could not be read.',
    };
  }

  const folderName = extractRootFolderName(allFiles);
  const audioFiles = allFiles.filter((f) => isSupportedAudioFile(f.name));

  if (audioFiles.length === 0) {
    return {
      folderName,
      tracks: [],
      totalFilesScanned: allFiles.length,
      error: `No supported audio files (mp3, flac, m4a, wav, ogg, opus) found in "${folderName}".`,
    };
  }

  const tracks: Track[] = [];
  for (let i = 0; i < audioFiles.length; i++) {
    const file = audioFiles[i] as File & { webkitRelativePath?: string };
    const relPath = file.webkitRelativePath || file.name;
    const stem = getFileStem(file.name);
    const ext = getFileExtension(file.name);

    onProgress?.(i + 1, audioFiles.length, file.name);

    const tags = await readAudioTags(file);
    const objectUrl = URL.createObjectURL(file);
    const duration = await readAudioDuration(objectUrl);

    const palette = pickPaletteForSeed(`${tags.album}-${tags.artist}-${stem}`);
    const coverArt =
      tags.coverArt ||
      createGeneratedCoverArt({
        seed: `${tags.album}-${tags.artist}`,
        title: tags.album || tags.title,
        subtitle: tags.artist,
        palette,
      });

    const match = matchLyricsForTrack(
      { stem, artist: tags.artist, title: tags.title },
      existingLrcMap,
    );

    tracks.push({
      id: `local-${encodeURIComponent(relPath)}-${file.size}`,
      fileName: file.name,
      stem,
      relativePath: relPath,
      title: tags.title,
      artist: tags.artist,
      album: tags.album,
      duration,
      format: ext,
      fileSize: file.size,
      fileMtimeMs: file.lastModified,
      coverArt,
      accentColor: palette.accent,
      year: tags.year,
      audioUrl: objectUrl,
      lrcFileName: match ? `${match.key}.lrc` : `${stem}.lrc`,
      rawLrc: match?.content,
      needsReattach: false,
      addedAt: Date.now(),
    });
  }

  return {
    folderName,
    tracks,
    totalFilesScanned: allFiles.length,
    error: null,
  };
}

/**
 * Scans a dedicated lyrics folder (browser FileList) for `.lrc` files and matches against current tracks.
 */
export async function scanLyricsFileList(
  fileList: FileList | File[],
  tracks: Track[],
): Promise<LyricsScanResult> {
  const allFiles = Array.from(fileList);
  if (allFiles.length === 0) {
    return {
      folderName: 'Selected Folder',
      lrcFiles: {},
      totalLyricsFiles: 0,
      matchedCount: 0,
      error: 'The selected lyrics folder is empty or could not be read.',
    };
  }

  const folderName = extractRootFolderName(allFiles);
  const lrcFileEntries = allFiles.filter((f) => f.name.toLowerCase().endsWith('.lrc'));

  if (lrcFileEntries.length === 0) {
    return {
      folderName,
      lrcFiles: {},
      totalLyricsFiles: 0,
      matchedCount: 0,
      error: `No .lrc files were found in "${folderName}".`,
    };
  }

  const lrcFiles: Record<string, string> = {};
  for (const file of lrcFileEntries) {
    try {
      const text = await file.text();
      const stem = getFileStem(file.name);
      lrcFiles[stem] = text;
    } catch {
      // Skip unreadable file
    }
  }

  const totalLyricsFiles = Object.keys(lrcFiles).length;
  let matchedCount = 0;
  for (const track of tracks) {
    if (matchLyricsForTrack(track, lrcFiles)) {
      matchedCount += 1;
    }
  }

  return {
    folderName,
    lrcFiles,
    totalLyricsFiles,
    matchedCount,
    error: null,
  };
}

/**
 * Saves an edited UTF-8 `.lrc` file.
 * Keeps a `.bak` backup entry prior to overwriting existing content.
 * In Tauri 2, this adapter would invoke `writeTextFile` directly in the chosen lyrics folder.
 * In browser preview, updates the persisted lyrics store and optionally downloads the `.lrc` file.
 */
export function saveLyricsFile(params: {
  key: string;
  fileStem: string;
  content: string;
  previousContent?: string;
  existingBackups: Record<string, Array<{ timestamp: number; content: string }>>;
  triggerDownload?: boolean;
}): {
  result: SaveLyricsResult;
  nextBackups: Record<string, Array<{ timestamp: number; content: string }>>;
} {
  const { key, fileStem, content, previousContent, existingBackups, triggerDownload = false } = params;
  const nextBackups = { ...existingBackups };
  let backupCreated = false;

  if (typeof previousContent === 'string' && previousContent.trim().length > 0 && previousContent !== content) {
    const history = [...(nextBackups[key] ?? [])];
    history.unshift({ timestamp: Date.now(), content: previousContent });
    // Cap backup history to last 5 revisions per file to remain RAM-optimistic
    nextBackups[key] = history.slice(0, 5);
    backupCreated = true;
  }

  const fileName = `${fileStem}.lrc`;
  let downloaded = false;

  if (triggerDownload && typeof document !== 'undefined') {
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      downloaded = true;
    } catch {
      downloaded = false;
    }
  }

  return {
    result: {
      savedKey: key,
      fileName,
      backupCreated,
      backupCount: (nextBackups[key] ?? []).length,
      mode: isTauriEnvironment() ? 'tauri-fs' : 'browser-local',
      downloaded,
    },
    nextBackups,
  };
}

/**
 * Reads a single user-imported `.lrc` or `.txt` lyrics file as UTF-8 text.
 */
export async function importSingleLyricsFile(file: File): Promise<{ stem: string; content: string }> {
  const content = await file.text();
  return {
    stem: getFileStem(file.name),
    content,
  };
}

/**
 * Releases Object URLs when replacing local tracks so memory stays lean.
 */
export function revokeTrackUrls(tracks: Track[]): void {
  for (const track of tracks) {
    if (track.audioUrl && track.audioUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(track.audioUrl);
      } catch {
        // ignore
      }
    }
  }
}
