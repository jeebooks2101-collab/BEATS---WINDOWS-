import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { Maximize2, Play, Trash2, X } from 'lucide-react';
import type {
  AppSettings,
  AppView,
  FolderStatus,
  Playlist,
  Track,
} from './types/music';
import { OfflineAudioEngine } from './lib/audioEngine';
import { liquidGlassRenderer } from './lib/liquidGlassRenderer';
import {
  clearPersistedState,
  importSingleLyricsFile,
  loadPersistedState,
  revokeTrackUrls,
  saveLyricsFile,
  savePersistedState,
  scanLyricsFileList,
  scanMusicFileList,
} from './lib/fileAccess';
import {
  buildShuffleQueue,
  cycleRepeatMode,
  groupAlbums,
  groupArtists,
  hexToRgbString,
  LYRICS_FONTS,
  resolveNextOnTrackEnd,
  resolveNextSkip,
  resolvePreviousAction,
  searchLibrary,
} from './lib/libraryUtils';
import { findDuplicateStems, matchLyricsForTrack } from './lib/lrc';
import { detectImageMimeType, PERSISTED_STATE_VERSION } from './lib/persistenceUtils';
import { Sidebar } from './components/Sidebar';
import { BottomPlayerBar } from './components/BottomPlayerBar';
import { VirtualizedSongList } from './components/VirtualizedSongList';
import {
  AlbumsView,
  ArtistsView,
  HomeView,
  PlaylistsView,
  SearchView,
} from './components/LibraryViews';
import { SettingsView } from './components/SettingsView';
import { NowPlayingScreen } from './components/NowPlayingScreen';
import { SyncedLyricsView } from './components/SyncedLyricsView';
import { LyricsEditorModal } from './components/LyricsEditorModal';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  nowPlayingStyle: 'classic',
  accentMode: 'custom',
  customAccent: '#ef5a44',
  volume: 0.72,
  muted: false,
  shuffle: false,
  repeat: 'off',
  lastTrackId: null,
  rightLyricsOpen: false,
  dismissedSetupBanner: false,
  lyricsFont: 'default',
  lyricsScale: 1.0,
  themeStyle: 'current',
};

function mergeCustomLyrics(
  tracks: Track[],
  customLyrics: Record<string, string>,
  folderLyrics: Record<string, string>,
): Track[] {
  const combined = { ...folderLyrics, ...customLyrics };
  if (Object.keys(combined).length === 0) return tracks;

  return tracks.map((track) => {
    if (customLyrics[track.id]) {
      return { ...track, rawLrc: customLyrics[track.id] };
    }
    const matched = matchLyricsForTrack(track, combined);
    if (matched) {
      return { ...track, rawLrc: matched.content, lrcFileName: `${matched.key}.lrc` };
    }
    return track;
  });
}

export default function App() {
  // Synchronous hydration for instant startup (zero preinstalled sample songs or lyrics)
  const initialPersisted = useMemo(() => loadPersistedState(), []);

  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...(initialPersisted?.settings ?? {}),
  }));

  const [customLyrics, setCustomLyrics] = useState<Record<string, string>>(
    () => initialPersisted?.customLyrics ?? {},
  );
  const [lyricsBackups, setLyricsBackups] = useState<
    Record<string, Array<{ timestamp: number; content: string }>>
  >(() => initialPersisted?.lyricsBackups ?? {});
  const [folderLyricsMap, setFolderLyricsMap] = useState<Record<string, string>>({});

  const [hasRealMusicFolder, setHasRealMusicFolder] = useState<boolean>(
    () => initialPersisted?.hasRealMusicFolder ?? false,
  );

  // Hydrate saved user library index when present; otherwise start strictly empty
  const [tracks, setTracks] = useState<Track[]>(() => {
    const saved = initialPersisted?.savedLibraryIndex;
    if (!initialPersisted?.hasRealMusicFolder || !Array.isArray(saved) || saved.length === 0) {
      return [];
    }
    const hydrated: Track[] = saved.map((entry) => ({
      ...entry,
      needsReattach: true,
    }));
    return mergeCustomLyrics(hydrated, initialPersisted.customLyrics ?? {}, {});
  });

  const [playlists, setPlaylists] = useState<Playlist[]>(
    () => initialPersisted?.playlists ?? [],
  );
  const [favouriteIds, setFavouriteIds] = useState<string[]>(
    () => initialPersisted?.favouriteIds ?? [],
  );
  const [recentIds, setRecentIds] = useState<string[]>(
    () => initialPersisted?.recentIds ?? [],
  );

  // Navigation & detail state (always opens on Home)
  const [activeView, setActiveView] = useState<AppView>('home');
  const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [selectedArtistId, setSelectedArtistId] = useState<string | null>(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [isLyricsEditorOpen, setIsLyricsEditorOpen] = useState(false);

  // Folder statuses
  const [musicFolder, setMusicFolder] = useState<FolderStatus>({
    name: initialPersisted?.musicFolderName ?? null,
    path: initialPersisted?.musicFolderPath ?? null,
    lastScannedAt: initialPersisted?.musicFolderLastScanned ?? null,
    count: initialPersisted?.hasRealMusicFolder ? (initialPersisted?.savedLibraryIndex?.length ?? 0) : 0,
    isScanning: false,
    scanProgress: null,
    error: null,
    isEmpty: !(initialPersisted?.hasRealMusicFolder && (initialPersisted?.savedLibraryIndex?.length ?? 0) > 0),
    availability: initialPersisted?.hasRealMusicFolder ? 'ready' : 'none',
  });

  const [lyricsFolder, setLyricsFolder] = useState<FolderStatus>({
    name: initialPersisted?.lyricsFolderName ?? null,
    lastScannedAt: initialPersisted?.lyricsFolderLastScanned ?? null,
    count: 0,
    matchedCount: 0,
    isScanning: false,
    scanProgress: null,
    error: null,
    isEmpty: true,
  });

  // Hidden folder & single-lyrics input refs
  const musicInputRef = useRef<HTMLInputElement>(null);
  const lyricsInputRef = useRef<HTMLInputElement>(null);
  const singleLrcInputRef = useRef<HTMLInputElement>(null);
  const lastMusicFilesRef = useRef<File[] | null>(null);
  const lastLyricsFilesRef = useRef<File[] | null>(null);

  // Playback state
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [queueSourceIds, setQueueSourceIds] = useState<string[]>([]);
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [playHistory, setPlayHistory] = useState<string[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2800);
  }, []);

  // Derived data
  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) ?? tracks[0] ?? null,
    [tracks, currentTrackId],
  );
  const queueTracks = useMemo(
    () =>
      queueIds.length > 0
        ? queueIds
            .map((id) => tracks.find((t) => t.id === id))
            .filter((t): t is Track => Boolean(t))
        : tracks,
    [queueIds, tracks],
  );
  const albums = useMemo(() => groupAlbums(tracks), [tracks]);
  const artists = useMemo(() => groupArtists(tracks), [tracks]);
  const favouriteSet = useMemo(() => new Set(favouriteIds), [favouriteIds]);
  const favouriteTracks = useMemo(
    () => tracks.filter((t) => favouriteSet.has(t.id)),
    [tracks, favouriteSet],
  );
  const recentTracks = useMemo(
    () =>
      recentIds
        .map((id) => tracks.find((t) => t.id === id))
        .filter((t): t is Track => Boolean(t)),
    [recentIds, tracks],
  );
  const searchResults = useMemo(
    () => searchLibrary(searchQuery, tracks, albums, artists, playlists),
    [searchQuery, tracks, albums, artists, playlists],
  );
  const duplicateMap = useMemo(() => findDuplicateStems(tracks), [tracks]);
  const duplicateTracksForCurrent = useMemo(() => {
    if (!currentTrack) return [];
    const ids = duplicateMap.get(currentTrack.stem.toLowerCase()) ?? [];
    return tracks.filter((t) => ids.includes(t.id));
  }, [currentTrack, duplicateMap, tracks]);

  // Apply theme & accent CSS variables
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.dataset.themeStyle = settings.themeStyle;
    const accentHex =
      settings.accentMode === 'album' && currentTrack?.accentColor
        ? currentTrack.accentColor
        : settings.customAccent;
    root.style.setProperty('--accent', accentHex);
    root.style.setProperty('--accent-rgb', hexToRgbString(accentHex));

    const fontObj = LYRICS_FONTS.find((f) => f.id === settings.lyricsFont) ?? LYRICS_FONTS[0];
    root.style.setProperty('--lyrics-font-family', fontObj.family);
    root.style.setProperty('--lyrics-font-tracking', fontObj.tracking);
    root.style.setProperty('--lyrics-font-weight', String(fontObj.weight));
    const clampedScale = Math.min(1.6, Math.max(0.75, settings.lyricsScale || 1));
    root.style.setProperty('--lyrics-scale', String(clampedScale));
  }, [
    settings.theme,
    settings.themeStyle,
    settings.accentMode,
    settings.customAccent,
    settings.lyricsFont,
    settings.lyricsScale,
    currentTrack?.accentColor,
  ]);

  // Configure single shared offline WebGL Liquid Glass renderer
  useEffect(() => {
    liquidGlassRenderer.configure({
      enabled: settings.themeStyle === 'liquid-glass',
      isPlaying,
      isDark: settings.theme === 'dark',
      imageSrc: currentTrack?.coverArt ?? null,
    });
  }, [settings.themeStyle, settings.theme, isPlaying, currentTrack?.coverArt]);

  // Persist state on changes (including nowPlayingStyle!)
  useEffect(() => {
    const savedIndex = tracks.map(({ audioUrl: _a, rawLrc: _r, ...rest }) => rest);
    savePersistedState({
      version: PERSISTED_STATE_VERSION,
      settings: {
        ...settings,
        lastTrackId: currentTrackId,
      },
      playlists,
      favouriteIds,
      recentIds,
      musicFolderName: musicFolder.name,
      musicFolderPath: musicFolder.path ?? null,
      musicFolderLastScanned: musicFolder.lastScannedAt,
      lyricsFolderName: lyricsFolder.name,
      lyricsFolderPath: lyricsFolder.path ?? null,
      lyricsFolderLastScanned: lyricsFolder.lastScannedAt,
      lyricsFileCount: lyricsFolder.count,
      lyricsMatchedCount: lyricsFolder.matchedCount ?? 0,
      savedLibraryIndex: savedIndex,
      customLyrics,
      lyricsBackups,
      hasRealMusicFolder,
    });
  }, [
    settings,
    currentTrackId,
    playlists,
    favouriteIds,
    recentIds,
    musicFolder.name,
    musicFolder.lastScannedAt,
    lyricsFolder.name,
    lyricsFolder.lastScannedAt,
    lyricsFolder.count,
    lyricsFolder.matchedCount,
    tracks,
    customLyrics,
    lyricsBackups,
    hasRealMusicFolder,
  ]);

  // Audio Engine setup
  const engineRef = useRef<OfflineAudioEngine | null>(null);
  const handleEndedRef = useRef<() => void>(() => {});

  useEffect(() => {
    const engine = new OfflineAudioEngine({
      onTimeUpdate: (t) => setCurrentTime(t),
      onEnded: () => handleEndedRef.current(),
    });
    engineRef.current = engine;
    engine.setVolume(settings.volume, settings.muted);

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.setVolume(settings.volume, settings.muted);
  }, [settings.volume, settings.muted]);

  const tracksRef = useRef<Track[]>(tracks);
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    return () => {
      revokeTrackUrls(tracksRef.current);
    };
  }, []);

  const recordRecent = useCallback((trackId: string) => {
    setRecentIds((prev) => [trackId, ...prev.filter((id) => id !== trackId)].slice(0, 40));
  }, []);

  const playTrack = useCallback(
    (track: Track, newQueue?: Track[]) => {
      if (track.id === currentTrackId && isPlaying) {
        engineRef.current?.pause();
        setIsPlaying(false);
        return;
      }

      if (currentTrackId && currentTrackId !== track.id) {
        setPlayHistory((prev) => [...prev.slice(-49), currentTrackId]);
      }

      if (newQueue && newQueue.length > 0) {
        const sourceIds = newQueue.map((t) => t.id);
        setQueueSourceIds(sourceIds);
        setQueueIds(
          settings.shuffle
            ? buildShuffleQueue(newQueue, track.id)
            : sourceIds,
        );
      } else if (queueSourceIds.length === 0 && tracks.length > 0) {
        const sourceIds = tracks.map((t) => t.id);
        setQueueSourceIds(sourceIds);
        setQueueIds(
          settings.shuffle
            ? buildShuffleQueue(tracks, track.id)
            : sourceIds,
        );
      }

      setCurrentTrackId(track.id);
      setCurrentTime(0);
      setIsPlaying(true);
      recordRecent(track.id);
      engineRef.current?.load(track, true);
    },
    [currentTrackId, isPlaying, settings.shuffle, queueSourceIds.length, tracks, recordRecent],
  );

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    if (isPlaying) {
      engineRef.current?.pause();
      setIsPlaying(false);
    } else {
      setIsPlaying(true);
      recordRecent(currentTrack.id);
      engineRef.current?.play();
    }
  }, [currentTrack, isPlaying, recordRecent]);

  const seekTo = useCallback((time: number) => {
    setCurrentTime(time);
    engineRef.current?.seek(time);
  }, []);

  const handleNext = useCallback(() => {
    if (tracks.length === 0) return;
    const activeQueue = queueIds.length > 0 ? queueIds : tracks.map((t) => t.id);
    const resolution = resolveNextSkip({
      queueIds: activeQueue,
      currentTrackId,
      repeat: settings.repeat,
      shuffle: settings.shuffle,
    });
    if (resolution.nextQueueIds !== queueIds) {
      setQueueIds(resolution.nextQueueIds);
    }
    const nextTrack = tracks.find((t) => t.id === resolution.trackId) ?? tracks[0];
    if (nextTrack) {
      if (currentTrackId && currentTrackId !== nextTrack.id) {
        setPlayHistory((prev) => [...prev.slice(-49), currentTrackId]);
      }
      setCurrentTrackId(nextTrack.id);
      setCurrentTime(0);
      setIsPlaying(true);
      recordRecent(nextTrack.id);
      engineRef.current?.load(nextTrack, true);
    }
  }, [tracks, queueIds, currentTrackId, settings.repeat, settings.shuffle, recordRecent]);

  const handlePrevious = useCallback(() => {
    if (tracks.length === 0) return;
    const activeQueue = queueIds.length > 0 ? queueIds : tracks.map((t) => t.id);
    const validIds = new Set(tracks.map((t) => t.id));
    const res = resolvePreviousAction({
      currentTime,
      currentTrackId,
      playHistory,
      queueIds: activeQueue,
      validTrackIds: validIds,
    });
    if (res.action === 'restart') {
      seekTo(0);
      return;
    }
    setPlayHistory(res.nextHistory);
    const prevTrack = tracks.find((t) => t.id === res.trackId) ?? tracks[0];
    if (prevTrack) {
      setCurrentTrackId(prevTrack.id);
      setCurrentTime(0);
      setIsPlaying(true);
      recordRecent(prevTrack.id);
      engineRef.current?.load(prevTrack, true);
    }
  }, [tracks, queueIds, currentTrackId, currentTime, playHistory, seekTo, recordRecent]);

  useEffect(() => {
    handleEndedRef.current = () => {
      const activeQueue = queueIds.length > 0 ? queueIds : tracks.map((t) => t.id);
      const res = resolveNextOnTrackEnd({
        queueIds: activeQueue,
        currentTrackId,
        repeat: settings.repeat,
        shuffle: settings.shuffle,
      });
      if (res.action === 'repeat-one') {
        seekTo(0);
        engineRef.current?.play();
        return;
      }
      if (res.action === 'stop') {
        setIsPlaying(false);
        return;
      }
      if (res.nextQueueIds !== queueIds) {
        setQueueIds(res.nextQueueIds);
      }
      const nextTrack = tracks.find((t) => t.id === res.trackId);
      if (nextTrack) {
        if (currentTrackId && currentTrackId !== nextTrack.id) {
          setPlayHistory((prev) => [...prev.slice(-49), currentTrackId]);
        }
        setCurrentTrackId(nextTrack.id);
        setCurrentTime(0);
        setIsPlaying(true);
        recordRecent(nextTrack.id);
        engineRef.current?.load(nextTrack, true);
      } else {
        setIsPlaying(false);
      }
    };
  }, [settings.repeat, settings.shuffle, queueIds, tracks, currentTrackId, seekTo, recordRecent]);

  const toggleShuffle = useCallback(() => {
    setSettings((prev) => {
      const nextShuffle = !prev.shuffle;
      const sourceIds =
        queueSourceIds.length > 0
          ? queueSourceIds.filter((id) => tracks.some((t) => t.id === id))
          : tracks.map((t) => t.id);
      if (nextShuffle) {
        const sourceTracks = sourceIds
          .map((id) => tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t));
        setQueueIds(buildShuffleQueue(sourceTracks, currentTrackId));
      } else {
        // Restore normal order from the current song without restarting playback
        setQueueIds(sourceIds);
      }
      return { ...prev, shuffle: nextShuffle };
    });
  }, [tracks, queueSourceIds, currentTrackId]);

  const cycleRepeat = useCallback(() => {
    setSettings((prev) => ({ ...prev, repeat: cycleRepeatMode(prev.repeat) }));
  }, []);

  const toggleFavourite = useCallback((trackId: string) => {
    setFavouriteIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [trackId, ...prev],
    );
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // Playlist CRUD
  const createPlaylist = useCallback(
    (name: string, description?: string) => {
      const id = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const now = Date.now();
      setPlaylists((prev) => [{ id, name, description, trackIds: [], createdAt: now, updatedAt: now }, ...prev]);
      showToast(`Created playlist "${name}"`);
    },
    [showToast],
  );

  const renamePlaylist = useCallback((id: string, name: string) => {
    setPlaylists((prev) =>
      prev.map((p) => (p.id === id ? { ...p, name, updatedAt: Date.now() } : p)),
    );
  }, []);

  const deletePlaylist = useCallback(
    (id: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== id));
      showToast('Playlist deleted');
    },
    [showToast],
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (p.trackIds.includes(trackId)) return p;
          return { ...p, trackIds: [...p.trackIds, trackId], updatedAt: Date.now() };
        }),
      );
      const pl = playlists.find((p) => p.id === playlistId);
      if (pl) showToast(`Added to "${pl.name}"`);
    },
    [playlists, showToast],
  );

  const removeTrackFromPlaylist = useCallback((playlistId: string, trackId: string) => {
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === playlistId
          ? { ...p, trackIds: p.trackIds.filter((id) => id !== trackId), updatedAt: Date.now() }
          : p,
      ),
    );
  }, []);

  // Folder scanning handlers (isolated through fileAccess module)
  const runMusicScan = useCallback(
    async (files: FileList | File[]) => {
      setMusicFolder((prev) => ({
        ...prev,
        isScanning: true,
        scanProgress: 'Reading folder contents...',
        error: null,
      }));

      const result = await scanMusicFileList(
        files,
        { ...folderLyricsMap, ...customLyrics },
        (found, total) => {
          setMusicFolder((prev) => ({
            ...prev,
            scanProgress: `Scanning ${found} / ${total} files...`,
          }));
        },
      );

      if (result.error) {
        setMusicFolder((prev) => ({
          ...prev,
          name: result.folderName,
          isScanning: false,
          scanProgress: null,
          error: result.error,
          isEmpty: result.tracks.length === 0,
        }));
        return;
      }

      revokeTrackUrls(tracks);
      const merged = mergeCustomLyrics(result.tracks, customLyrics, folderLyricsMap);
      setTracks(merged);
      setHasRealMusicFolder(true);
      const mergedIds = merged.map((t) => t.id);
      setQueueSourceIds(mergedIds);
      setQueueIds(settings.shuffle && merged[0] ? buildShuffleQueue(merged, merged[0].id) : mergedIds);
      setPlayHistory([]);
      setCurrentTrackId(merged[0]?.id ?? null);
      setCurrentTime(0);
      setIsPlaying(false);
      if (merged[0]) engineRef.current?.load(merged[0], false);

      const matched = merged.filter((t) => Boolean(t.rawLrc)).length;
      setMusicFolder({
        name: result.folderName,
        lastScannedAt: Date.now(),
        count: merged.length,
        isScanning: false,
        scanProgress: null,
        error: null,
        isEmpty: false,
      });
      setLyricsFolder((prev) => ({ ...prev, matchedCount: matched }));
      showToast(`Loaded ${merged.length} songs from "${result.folderName}"`);
    },
    [folderLyricsMap, customLyrics, tracks, settings.shuffle, showToast],
  );

  const runLyricsScan = useCallback(
    async (files: FileList | File[]) => {
      setLyricsFolder((prev) => ({
        ...prev,
        isScanning: true,
        error: null,
      }));

      const result = await scanLyricsFileList(files, tracks);
      if (result.error) {
        setLyricsFolder((prev) => ({
          ...prev,
          name: result.folderName,
          isScanning: false,
          error: result.error,
          isEmpty: true,
        }));
        return;
      }

      setFolderLyricsMap(result.lrcFiles);
      const merged = mergeCustomLyrics(tracks, customLyrics, result.lrcFiles);
      setTracks(merged);

      setLyricsFolder({
        name: result.folderName,
        lastScannedAt: Date.now(),
        count: result.totalLyricsFiles,
        matchedCount: result.matchedCount,
        isScanning: false,
        scanProgress: null,
        error: null,
        isEmpty: false,
      });
      showToast(`${result.totalLyricsFiles} lyrics files found, ${result.matchedCount} songs matched`);
    },
    [tracks, customLyrics, showToast],
  );

  const handleSaveLyrics = useCallback(
    (params: {
      track: Track;
      content: string;
      targetKey: string;
      fileStem: string;
      triggerDownload: boolean;
    }) => {
      const { track, content, targetKey, fileStem, triggerDownload } = params;
      const { result, nextBackups } = saveLyricsFile({
        key: targetKey,
        fileStem,
        content,
        previousContent: track.rawLrc,
        existingBackups: lyricsBackups,
        triggerDownload,
      });

      setLyricsBackups(nextBackups);
      setCustomLyrics((prev) => ({ ...prev, [targetKey]: content }));

      setTracks((prev) =>
        prev.map((t) => {
          if (targetKey === track.id) {
            return t.id === track.id ? { ...t, rawLrc: content, lrcFileName: result.fileName } : t;
          }
          if (t.stem.toLowerCase() === track.stem.toLowerCase()) {
            return { ...t, rawLrc: content, lrcFileName: result.fileName };
          }
          return t;
        }),
      );

      showToast(
        result.backupCreated
          ? `Saved ${result.fileName} (.bak backup created)`
          : `Saved ${result.fileName}`,
      );
    },
    [lyricsBackups, showToast],
  );

  const handleImportSingleLyricsFile = useCallback(
    async (file: File) => {
      if (!currentTrack) return;
      try {
        const imported = await importSingleLyricsFile(file);
        const dupIds = duplicateMap.get(currentTrack.stem.toLowerCase()) ?? [];
        const hasCollision = dupIds.length > 1;
        const targetKey = hasCollision ? currentTrack.id : currentTrack.stem;
        const fileStem = hasCollision ? `${currentTrack.stem} (${currentTrack.artist})` : currentTrack.stem;
        handleSaveLyrics({
          track: currentTrack,
          content: imported.content,
          targetKey,
          fileStem,
          triggerDownload: false,
        });
        setIsLyricsEditorOpen(false);
        showToast(`Imported "${file.name}" for ${currentTrack.title}`);
      } catch {
        showToast('Could not read the selected lyrics file.');
      }
    },
    [currentTrack, duplicateMap, handleSaveLyrics, showToast],
  );

  const handleClearLibrary = useCallback(() => {
    revokeTrackUrls(tracks);
    clearPersistedState();
    setCustomLyrics({});
    setLyricsBackups({});
    setFolderLyricsMap({});
    setHasRealMusicFolder(false);
    setTracks([]);
    setPlaylists([]);
    setFavouriteIds([]);
    setRecentIds([]);
    setSettings((prev) => ({
      ...DEFAULT_SETTINGS,
      theme: prev.theme,
      themeStyle: prev.themeStyle,
      nowPlayingStyle: prev.nowPlayingStyle,
      lyricsFont: prev.lyricsFont,
      lyricsScale: prev.lyricsScale,
    }));
    setCurrentTrackId(null);
    setQueueSourceIds([]);
    setQueueIds([]);
    setPlayHistory([]);
    setCurrentTime(0);
    setIsPlaying(false);
    setIsNowPlayingOpen(false);
    engineRef.current?.pause();
    setMusicFolder({
      name: null,
      lastScannedAt: null,
      count: 0,
      isScanning: false,
      scanProgress: null,
      error: null,
      isEmpty: true,
    });
    setLyricsFolder({
      name: null,
      lastScannedAt: null,
      count: 0,
      matchedCount: 0,
      isScanning: false,
      scanProgress: null,
      error: null,
      isEmpty: true,
    });
    showToast('Cleared saved library');
  }, [tracks, showToast]);

  const handleRemoveDuplicateTracks = useCallback(
    (removeIds: string[], fallbackKeepId?: string) => {
      if (removeIds.length === 0) return;
      const removeSet = new Set(removeIds);
      const removedTracks = tracks.filter((t) => removeSet.has(t.id));
      revokeTrackUrls(removedTracks);

      const remaining = tracks.filter((t) => !removeSet.has(t.id));
      setTracks(remaining);
      setPlaylists((prev) =>
        prev.map((p) => ({
          ...p,
          trackIds: p.trackIds.filter((id) => !removeSet.has(id)),
        })),
      );
      setFavouriteIds((prev) => prev.filter((id) => !removeSet.has(id)));
      setRecentIds((prev) => prev.filter((id) => !removeSet.has(id)));
      setQueueSourceIds((prev) => prev.filter((id) => !removeSet.has(id)));
      setQueueIds((prev) => prev.filter((id) => !removeSet.has(id)));
      setPlayHistory((prev) => prev.filter((id) => !removeSet.has(id)));
      setMusicFolder((prev) => ({ ...prev, count: remaining.length }));

      if (currentTrackId && removeSet.has(currentTrackId)) {
        const nextTrack =
          (fallbackKeepId && remaining.find((t) => t.id === fallbackKeepId)) ||
          remaining[0] ||
          null;
        setCurrentTrackId(nextTrack?.id ?? null);
        setCurrentTime(0);
        setIsPlaying(false);
        if (nextTrack) {
          engineRef.current?.load(nextTrack, false);
        } else {
          engineRef.current?.pause();
        }
      }

      showToast(
        `Removed ${removedTracks.length} duplicate ${removedTracks.length === 1 ? 'song' : 'songs'} and kept the largest copy`,
      );
    },
    [tracks, currentTrackId, showToast],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seekTo(currentTime + 5);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekTo(Math.max(0, currentTime - 5));
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        updateSettings({ volume: Math.min(1, settings.volume + 0.05), muted: false });
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        updateSettings({ volume: Math.max(0, settings.volume - 0.05) });
      } else if (e.key === 'm' || e.key === 'M') {
        updateSettings({ muted: !settings.muted });
      } else if (e.key === 'n' || e.key === 'N') {
        handleNext();
      } else if (e.key === 'p' || e.key === 'P') {
        handlePrevious();
      } else if (e.key === 's' || e.key === 'S') {
        toggleShuffle();
      } else if (e.key === 'r' || e.key === 'R') {
        cycleRepeat();
      } else if ((e.key === 'l' || e.key === 'L') && currentTrack) {
        setIsNowPlayingOpen((v) => !v);
      } else if (e.key === 'Escape' && isNowPlayingOpen && !isLyricsEditorOpen) {
        setIsNowPlayingOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    togglePlay,
    seekTo,
    currentTime,
    settings.volume,
    settings.muted,
    updateSettings,
    handleNext,
    handlePrevious,
    toggleShuffle,
    cycleRepeat,
    currentTrack,
    isNowPlayingOpen,
    isLyricsEditorOpen,
  ]);

  // OS Media Keys (`navigator.mediaSession`)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !currentTrack) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        artwork: currentTrack.coverArt
          ? [{ src: currentTrack.coverArt, sizes: '512x512', type: detectImageMimeType(currentTrack.coverArt) }]
          : [],
      });
      navigator.mediaSession.setActionHandler('play', () => togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => togglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => handlePrevious());
      navigator.mediaSession.setActionHandler('nexttrack', () => handleNext());
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') seekTo(details.seekTime);
      });
    } catch {
      // ignore unsupported shapes
    }
  }, [currentTrack, togglePlay, handlePrevious, handleNext, seekTo]);

  const handleSelectView = (view: AppView) => {
    setActiveView(view);
    setIsNowPlayingOpen(false);
    if (view !== 'albums') setSelectedAlbumId(null);
    if (view !== 'artists') setSelectedArtistId(null);
    if (view !== 'playlists') setSelectedPlaylistId(null);
  };

  const hideBottomBar = isNowPlayingOpen && settings.nowPlayingStyle === 'wavy-card';
  const isLiquidGlass = settings.themeStyle === 'liquid-glass';

  return (
    <MotionConfig reducedMotion="user">
    <div
      className="grid h-screen w-screen overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]"
      style={{ gridTemplateRows: hideBottomBar ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) auto' }}
    >
      {/* Hidden webkitdirectory folder inputs + single .lrc importer */}
      <input
        ref={musicInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        aria-hidden="true"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            lastMusicFilesRef.current = Array.from(e.target.files);
            void runMusicScan(e.target.files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={lyricsInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        aria-hidden="true"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            lastLyricsFilesRef.current = Array.from(e.target.files);
            void runLyricsScan(e.target.files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={singleLrcInputRef}
        type="file"
        accept=".lrc,.txt"
        className="hidden"
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportSingleLyricsFile(f);
          e.target.value = '';
        }}
      />

      {/* Row 1: Now Playing OR Library Shell */}
      <div className="relative min-h-0 min-w-0 overflow-hidden">
        {isNowPlayingOpen && currentTrack ? (
          <NowPlayingScreen
            track={currentTrack}
            queueTracks={queueTracks}
            currentTime={currentTime}
            isPlaying={isPlaying}
            shuffle={settings.shuffle}
            repeat={settings.repeat}
            isFavourite={favouriteSet.has(currentTrack.id)}
            theme={settings.theme}
            liquidGlass={isLiquidGlass}
            styleMode={settings.nowPlayingStyle}
            onChangeStyle={(nextStyle) => updateSettings({ nowPlayingStyle: nextStyle })}
            onBack={() => setIsNowPlayingOpen(false)}
            onSeek={seekTo}
            onTogglePlay={togglePlay}
            onPrevious={handlePrevious}
            onNext={handleNext}
            onToggleShuffle={toggleShuffle}
            onCycleRepeat={cycleRepeat}
            onToggleFavourite={() => toggleFavourite(currentTrack.id)}
            onOpenEditor={() => setIsLyricsEditorOpen(true)}
            onImportLyrics={() => singleLrcInputRef.current?.click()}
            onSelectTrack={(t) => playTrack(t, queueTracks)}
            onToggleTheme={() =>
              updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
            }
          />
        ) : (
          <div className="flex h-full min-h-0 w-full overflow-hidden">
            <Sidebar
              activeView={activeView}
              searchQuery={searchQuery}
              theme={settings.theme}
              liquidGlass={isLiquidGlass}
              onSelectView={handleSelectView}
              onSearchChange={setSearchQuery}
              onToggleTheme={() =>
                updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
              }
              totalSongs={tracks.length}
            />

            {/* Main content area */}
            <main className="beats-scroll flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-6 py-6 lg:px-8">
              {activeView === 'home' && (
                <HomeView
                  theme={settings.theme}
                  recentTracks={recentTracks}
                  favouriteTracks={favouriteTracks}
                  playlists={playlists}
                  albums={albums}
                  artists={artists}
                  allTracks={tracks}
                  showSetupBanner={!hasRealMusicFolder && !settings.dismissedSetupBanner}
                  onDismissSetupBanner={() => updateSettings({ dismissedSetupBanner: true })}
                  onPickMusicFolder={() => musicInputRef.current?.click()}
                  onPickLyricsFolder={() => lyricsInputRef.current?.click()}
                  onPlayTrack={playTrack}
                  onOpenAlbum={(id) => {
                    setSelectedAlbumId(id);
                    setActiveView('albums');
                  }}
                  onOpenArtist={(id) => {
                    setSelectedArtistId(id);
                    setActiveView('artists');
                  }}
                  onOpenPlaylist={(id) => {
                    setSelectedPlaylistId(id);
                    setActiveView('playlists');
                  }}
                  onNavigateView={(v) => handleSelectView(v)}
                />
              )}

              {activeView === 'songs' && (
                <div className="animate-view-enter flex h-full min-h-0 flex-col gap-5">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="text-[clamp(1.65rem,2.6vw,2.15rem)] font-bold tracking-[-0.03em]">
                        Songs
                      </h1>
                      <p className="mt-1 text-sm text-[var(--text-muted)] tabular-nums">
                        {tracks.length} offline {tracks.length === 1 ? 'track' : 'tracks'}
                      </p>
                    </div>

                    {tracks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => playTrack(tracks[0], tracks)}
                        className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        Play All
                      </button>
                    )}
                  </div>

                  <div className="min-h-0 flex-1">
                    <VirtualizedSongList
                      tracks={tracks}
                      currentTrackId={currentTrackId}
                      isPlaying={isPlaying}
                      favouriteIds={favouriteSet}
                      playlists={playlists}
                      onPlayTrack={playTrack}
                      onToggleFavourite={toggleFavourite}
                      onAddToPlaylist={addTrackToPlaylist}
                      emptyTitle="No songs added yet"
                      emptySubtitle="Choose a music folder to scan mp3, flac, m4a, wav, ogg, and opus files."
                      emptyAction={
                        <button
                          type="button"
                          onClick={() => musicInputRef.current?.click()}
                          className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                        >
                          Choose Music Folder
                        </button>
                      }
                    />
                  </div>
                </div>
              )}

              {activeView === 'albums' && (
                <AlbumsView
                  albums={albums}
                  selectedAlbumId={selectedAlbumId}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favouriteIds={favouriteSet}
                  playlists={playlists}
                  onSelectAlbum={setSelectedAlbumId}
                  onPlayTrack={playTrack}
                  onToggleFavourite={toggleFavourite}
                  onAddToPlaylist={addTrackToPlaylist}
                />
              )}

              {activeView === 'artists' && (
                <ArtistsView
                  artists={artists}
                  selectedArtistId={selectedArtistId}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favouriteIds={favouriteSet}
                  playlists={playlists}
                  onSelectArtist={setSelectedArtistId}
                  onPlayTrack={playTrack}
                  onToggleFavourite={toggleFavourite}
                  onAddToPlaylist={addTrackToPlaylist}
                />
              )}

              {activeView === 'recent' && (
                <div className="animate-view-enter flex h-full min-h-0 flex-col gap-5">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="text-[clamp(1.65rem,2.6vw,2.15rem)] font-bold tracking-[-0.03em]">
                        Recently Played
                      </h1>
                      <p className="mt-1 text-sm text-[var(--text-muted)] tabular-nums">
                        {recentTracks.length} {recentTracks.length === 1 ? 'track' : 'tracks'}
                      </p>
                    </div>
                    {recentTracks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setRecentIds([])}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Clear History
                      </button>
                    )}
                  </div>

                  <div className="min-h-0 flex-1">
                    <VirtualizedSongList
                      tracks={recentTracks}
                      currentTrackId={currentTrackId}
                      isPlaying={isPlaying}
                      favouriteIds={favouriteSet}
                      playlists={playlists}
                      onPlayTrack={playTrack}
                      onToggleFavourite={toggleFavourite}
                      onAddToPlaylist={addTrackToPlaylist}
                      emptyTitle="No listening history yet"
                      emptySubtitle="Songs you play will appear here automatically."
                    />
                  </div>
                </div>
              )}

              {activeView === 'favourites' && (
                <div className="animate-view-enter flex h-full min-h-0 flex-col gap-5">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="text-[clamp(1.65rem,2.6vw,2.15rem)] font-bold tracking-[-0.03em]">
                        Favourites
                      </h1>
                      <p className="mt-1 text-sm text-[var(--text-muted)] tabular-nums">
                        {favouriteTracks.length} hearted {favouriteTracks.length === 1 ? 'song' : 'songs'}
                      </p>
                    </div>
                    {favouriteTracks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => playTrack(favouriteTracks[0], favouriteTracks)}
                        className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        Play Favourites
                      </button>
                    )}
                  </div>

                  <div className="min-h-0 flex-1">
                    <VirtualizedSongList
                      tracks={favouriteTracks}
                      currentTrackId={currentTrackId}
                      isPlaying={isPlaying}
                      favouriteIds={favouriteSet}
                      playlists={playlists}
                      onPlayTrack={playTrack}
                      onToggleFavourite={toggleFavourite}
                      onAddToPlaylist={addTrackToPlaylist}
                      emptyTitle="No favourite songs yet"
                      emptySubtitle="Click the heart icon on any track to save it here."
                    />
                  </div>
                </div>
              )}

              {activeView === 'playlists' && (
                <PlaylistsView
                  playlists={playlists}
                  allTracks={tracks}
                  selectedPlaylistId={selectedPlaylistId}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favouriteIds={favouriteSet}
                  onSelectPlaylist={setSelectedPlaylistId}
                  onCreatePlaylist={createPlaylist}
                  onRenamePlaylist={renamePlaylist}
                  onDeletePlaylist={deletePlaylist}
                  onAddTrackToPlaylist={addTrackToPlaylist}
                  onRemoveTrackFromPlaylist={removeTrackFromPlaylist}
                  onPlayTrack={playTrack}
                  onToggleFavourite={toggleFavourite}
                />
              )}

              {activeView === 'search' && (
                <SearchView
                  query={searchQuery}
                  onQueryChange={setSearchQuery}
                  results={searchResults}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favouriteIds={favouriteSet}
                  playlists={playlists}
                  onPlayTrack={playTrack}
                  onToggleFavourite={toggleFavourite}
                  onAddToPlaylist={addTrackToPlaylist}
                  onOpenAlbum={(id) => {
                    setSelectedAlbumId(id);
                    setActiveView('albums');
                  }}
                  onOpenArtist={(id) => {
                    setSelectedArtistId(id);
                    setActiveView('artists');
                  }}
                  onOpenPlaylist={(id) => {
                    setSelectedPlaylistId(id);
                    setActiveView('playlists');
                  }}
                />
              )}

              {activeView === 'settings' && (
                <SettingsView
                  settings={settings}
                  tracks={tracks}
                  musicFolder={musicFolder}
                  lyricsFolder={lyricsFolder}
                  hasRealMusicFolder={hasRealMusicFolder}
                  onPickMusicFolder={() => musicInputRef.current?.click()}
                  onRescanMusicFolder={() => {
                    if (lastMusicFilesRef.current) {
                      void runMusicScan(lastMusicFilesRef.current);
                    } else {
                      musicInputRef.current?.click();
                    }
                  }}
                  onPickLyricsFolder={() => lyricsInputRef.current?.click()}
                  onRescanLyricsFolder={() => {
                    if (lastLyricsFilesRef.current) {
                      void runLyricsScan(lastLyricsFilesRef.current);
                    } else {
                      lyricsInputRef.current?.click();
                    }
                  }}
                  onUpdateSettings={updateSettings}
                  onRemoveDuplicateTracks={handleRemoveDuplicateTracks}
                  onRestoreSampleData={handleClearLibrary}
                />
              )}
            </main>

            {/* Collapsible Right Synced Lyrics Panel */}
            {settings.rightLyricsOpen && currentTrack && (
              <aside
                className="flex h-full w-[320px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] max-lg:hidden"
                aria-label="Synced lyrics panel"
              >
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[var(--text-primary)]">Lyrics</p>
                    <p className="truncate text-[11px] text-[var(--text-muted)]">
                      {currentTrack.title}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setIsNowPlayingOpen(true)}
                      aria-label="Expand to full-screen Now Playing"
                      title="Expand Now Playing"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSettings({ rightLyricsOpen: false })}
                      aria-label="Close lyrics panel"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="min-h-0 flex-1">
                  <SyncedLyricsView
                    rawLrc={currentTrack.rawLrc}
                    currentTime={currentTime}
                    variant="panel"
                    onSeek={seekTo}
                    onOpenEditor={() => setIsLyricsEditorOpen(true)}
                    onImportLyrics={() => singleLrcInputRef.current?.click()}
                    trackTitle={currentTrack.title}
                  />
                </div>
              </aside>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Persistent Bottom Player Bar (hidden ONLY in Wavy Card mode to avoid duplicate controls) */}
      {!hideBottomBar && (
        <BottomPlayerBar
          track={currentTrack}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={currentTrack?.duration ?? 0}
          volume={settings.volume}
          muted={settings.muted}
          shuffle={settings.shuffle}
          repeat={settings.repeat}
          isFavourite={currentTrack ? favouriteSet.has(currentTrack.id) : false}
          isNowPlayingOpen={isNowPlayingOpen}
          isRightLyricsOpen={settings.rightLyricsOpen}
          liquidGlass={isLiquidGlass}
          onTogglePlay={togglePlay}
          onPrevious={handlePrevious}
          onNext={handleNext}
          onSeek={seekTo}
          onToggleShuffle={toggleShuffle}
          onCycleRepeat={cycleRepeat}
          onVolumeChange={(val) => updateSettings({ volume: val, muted: val === 0 })}
          onToggleMute={() => updateSettings({ muted: !settings.muted })}
          onToggleFavourite={() => currentTrack && toggleFavourite(currentTrack.id)}
          onOpenNowPlaying={() => {
            if (currentTrack) setIsNowPlayingOpen((v) => !v);
          }}
          onToggleRightLyrics={() =>
            updateSettings({ rightLyricsOpen: !settings.rightLyricsOpen })
          }
          onOpenLyricsEditor={() => setIsLyricsEditorOpen(true)}
        />
      )}

      {/* Offline Manual Lyrics Editor Modal */}
      <LyricsEditorModal
        isOpen={isLyricsEditorOpen}
        track={currentTrack}
        currentTime={currentTime}
        lyricsFolderName={lyricsFolder.name}
        duplicateTracks={duplicateTracksForCurrent}
        backups={
          currentTrack
            ? lyricsBackups[currentTrack.id] ?? lyricsBackups[currentTrack.stem] ?? []
            : []
        }
        onClose={() => setIsLyricsEditorOpen(false)}
        onImportLyrics={() => singleLrcInputRef.current?.click()}
        onSave={handleSaveLyrics}
      />

      {/* Lightweight toast notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
    </MotionConfig>
  );
}
