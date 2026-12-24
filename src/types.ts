export type Dialect = 'sorani' | 'kurmanji';
export type SubtitlePosition = 'bottom' | 'middle' | 'top';
export type ProjectSource = 'youtube' | 'plex' | 'cinema' | 'google' | 'file' | 'srt';

export type CinemaProvider =
  | 'plex'
  | 'tubi'
  | 'pluto'
  | 'archive'
  | 'animeheaven'
  | 'asiancrush';

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  original?: string;
  kurdish: string;
  speaker?: string;
}

export interface SavedProject {
  id: string;
  title: string;
  source: ProjectSource;
  youtubeId?: string;
  plexVodId?: string;
  plexWatchUrl?: string;
  cinemaProvider?: CinemaProvider;
  cinemaMovieId?: string;
  duration: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  cues: SubtitleCue[];
  completedUntilSec: number;
  thumbnail?: string;
  updatedAt: number;
}

export interface ChunkProgress {
  active: boolean;
  paused: boolean;
  currentChunkStart: number;
  currentChunkEnd: number;
  completedUntilSec: number;
  totalDuration: number;
  chunksDone: number;
  totalChunks: number;
  statusText: string;
  methodText?: string;
  error?: string;
}

export interface YouTubeInfoResponse {
  videoId: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number;
  hasCaptions: boolean;
  captionLang?: string;
}

export interface CinemaProviderMeta {
  id: CinemaProvider;
  label: string;
  subtitle: string;
}

export interface CinemaCategory {
  id: string;
  label: string;
}

export interface CinemaCatalogItem {
  provider: CinemaProvider;
  id: string;
  vodId?: string;
  title: string;
  year?: string;
  durationText?: string;
  poster?: string;
  watchUrl: string;
}

export interface CinemaResolvedMovie {
  provider: CinemaProvider;
  id: string;
  vodId?: string;
  youtubeId?: string;
  title: string;
  year?: string;
  duration: number;
  durationText?: string;
  genres: string[];
  description?: string;
  poster?: string;
  watchUrl: string;
  playable: boolean;
  hasSubtitles: boolean;
  streamUrl?: string;
}

export interface PlexCategory {
  id: string;
  label: string;
}

export interface PlexMovieItem {
  id: string;
  vodId?: string;
  title: string;
  year?: string;
  slug: string;
  plexUrl: string;
  watchUrl: string;
  poster?: string;
}

export interface PlexMovieDetails {
  vodId?: string;
  title: string;
  year?: string;
  duration: number;
  durationText?: string;
  genres: string[];
  description?: string;
  poster?: string;
  plexUrl: string;
  watchUrl: string;
  playable: boolean;
  hasSubtitles: boolean;
  streamUrl?: string;
}

declare global {
  interface Window {
    __JERNUS_STANDALONE__?: boolean;
    __JERNUS_API_BASE__?: string;
    __JERNUS_SAVED_PROJECTS__?: SavedProject[];
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (ev: { target: YTPlayerInstance }) => void;
            onStateChange?: (ev: { data: number; target: YTPlayerInstance }) => void;
            onError?: (ev: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  setPlaybackRate?: (rate: number) => void;
  setVolume?: (volume: number) => void;
  getVolume?: () => number;
  destroy: () => void;
}
