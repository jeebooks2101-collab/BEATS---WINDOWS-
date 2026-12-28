export type AppView =
  | 'home'
  | 'songs'
  | 'albums'
  | 'artists'
  | 'recent'
  | 'favourites'
  | 'playlists'
  | 'search'
  | 'settings';

export type RepeatMode = 'off' | 'all' | 'one';

export type ThemeMode = 'dark' | 'light';

export type ThemeStyle = 'current' | 'liquid-glass';

export type NowPlayingStyle = 'classic' | 'lyrics-only' | 'wavy-card';

export type LyricsFontId = 'default' | 'helvetica' | 'grotesk' | 'rounded' | 'serif' | 'mono';

export interface LyricWord {
  time: number; // seconds
  text: string;
  endTime: number; // seconds
}

export interface LyricLine {
  time: number; // seconds
  text: string;
  words?: LyricWord[];
}

export interface ParsedLyrics {
  lines: LyricLine[];
  metadata: {
    title?: string;
    artist?: string;
    album?: string;
    offsetMs: number;
  };
  hasWordTimestamps: boolean;
  warnings: LyricValidationWarning[];
}

export interface LyricValidationWarning {
  lineNumber: number;
  raw: string;
  message: string;
}

export interface Track {
  id: string;
  fileName: string; // e.g., "01 - Neon Horizon.mp3"
  stem: string; // e.g., "01 - Neon Horizon"
  relativePath?: string;
  title: string;
  artist: string;
  album: string;
  duration: number; // seconds
  format: string; // mp3, flac, m4a, wav, ogg, opus
  fileSize?: number; // bytes, used for duplicate detection ("keep largest")
  coverArt: string; // data URI or object URL
  accentColor: string; // hex derived from album art or curated palette
  year?: number;
  genre?: string;
  isSample?: boolean;
  /** Optional chord frequencies for offline Web Audio synthesis of sample tracks */
  synthProfile?: {
    bpm: number;
    rootHz: number;
    chords: number[][];
    mood: 'warm' | 'dream' | 'night' | 'bright' | 'folk';
  };
  /** Object URL for local files during the current browser session */
  audioUrl?: string;
  /** Key used to match lyrics file */
  lrcFileName?: string;
  /** Raw LRC text loaded from sample data or lyrics folder */
  rawLrc?: string;
  /** Indicates whether the track has an active audio source available */
  needsReattach?: boolean;
  /** Added timestamp */
  addedAt: number;
}

export interface AlbumSummary {
  id: string;
  title: string;
  artist: string;
  coverArt: string;
  accentColor: string;
  year?: number;
  tracks: Track[];
  totalDuration: number;
}

export interface ArtistSummary {
  id: string;
  name: string;
  coverArt: string;
  accentColor: string;
  tracks: Track[];
  albums: AlbumSummary[];
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface FolderStatus {
  name: string | null;
  lastScannedAt: number | null;
  count: number;
  matchedCount?: number;
  isScanning: boolean;
  scanProgress: string | null;
  error: string | null;
  isEmpty: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  nowPlayingStyle: NowPlayingStyle;
  accentMode: 'custom' | 'album';
  customAccent: string;
  volume: number; // 0..1
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  lastTrackId: string | null;
  rightLyricsOpen: boolean;
  dismissedSetupBanner: boolean;
  lyricsFont: LyricsFontId;
  lyricsScale: number; // 0.75..1.6 (Small=0.85, Medium=1, Large=1.2, Extra Large=1.4)
  themeStyle: ThemeStyle;
}

export interface PersistedState {
  version: number;
  settings: AppSettings;
  playlists: Playlist[];
  favouriteIds: string[];
  recentIds: string[];
  musicFolderName: string | null;
  musicFolderLastScanned: number | null;
  lyricsFolderName: string | null;
  lyricsFolderLastScanned: number | null;
  lyricsFileCount: number;
  lyricsMatchedCount: number;
  /** Indexed library metadata (excluding large binary blobs) for instant <1s startup */
  savedLibraryIndex: Array<Omit<Track, 'audioUrl' | 'rawLrc'>>;
  /** User-edited LRC overrides & backups keyed by filename stem (or trackId if disambiguated) */
  customLyrics: Record<string, string>;
  lyricsBackups: Record<string, Array<{ timestamp: number; content: string }>>;
  hasRealMusicFolder: boolean;
}
