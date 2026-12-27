import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Download,
  FileText,
  Film,
  FolderOpen,
} from 'lucide-react';
import { CueEditor } from './components/CueEditor';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { CinemaCatalogModal } from './components/CinemaCatalogModal';
import { MustafaChatModal } from './components/MustafaChatModal';

import { SavedVideosLibrary } from './components/SavedVideosLibrary';
import { UploadStage } from './components/UploadStage';
import { VideoStage } from './components/VideoStage';
import type {
  ChunkProgress,
  CinemaProvider,
  CinemaResolvedMovie,
  Dialect,
  ProjectSource,
  SavedProject,
  SubtitleCue,
  SubtitlePosition,
  YouTubeInfoResponse,
} from './types';
import { apiFetchJson, apiUrl } from './utils/api';
import { exportVideoWithBurnedSubtitles } from './utils/browserExport';
import {
  loadProjectMedia,
  loadSavedProjects,
  removeSavedProject,
  saveProjectMedia,
  upsertSavedProject,
} from './utils/storage';
import {
  extractYouTubeId,
  formatClock,
  normalizeCues,
  parseSubtitleFile,
  toSrt,
  toTxt,
  toVtt,
} from './utils/subtitles';

const CHUNK_SECONDS = 60; // Fast 1-minute streaming chunks for rapid first subtitles

const INITIAL_PROGRESS: ChunkProgress = {
  active: false,
  paused: false,
  currentChunkStart: 0,
  currentChunkEnd: 0,
  completedUntilSec: 0,
  totalDuration: 0,
  chunksDone: 0,
  totalChunks: 0,
  statusText: '',
};

function triggerDownload(filename: string, content: BlobPart, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function getMediaDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const isAudio = file.type.startsWith('audio/');
    const el = document.createElement(isAudio ? 'audio' : 'video');
    const url = URL.createObjectURL(file);
    el.preload = 'metadata';
    el.src = url;
    el.onloadedmetadata = () => {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 120;
      URL.revokeObjectURL(url);
      resolve(Math.ceil(dur));
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(120);
    };
  });
}

export default function App() {
  const [view, setView] = useState<'upload' | 'studio'>('upload');
  const [dialect, setDialect] = useState<Dialect>('sorani');
  const [bilingual, setBilingual] = useState(true);
  const [diarize, setDiarize] = useState(true);

  const [projectId, setProjectId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [source, setSource] = useState<ProjectSource>('youtube');
  const [youtubeId, setYoutubeId] = useState<string | undefined>(undefined);
  const [plexVodId, setPlexVodId] = useState<string | undefined>(undefined);
  const [plexWatchUrl, setPlexWatchUrl] = useState<string | undefined>(undefined);
  const [cinemaProvider, setCinemaProvider] = useState<CinemaProvider | undefined>(undefined);
  const [cinemaMovieId, setCinemaMovieId] = useState<string | undefined>(undefined);
  const [thumbnail, setThumbnail] = useState<string | undefined>(undefined);
  const [mediaUrl, setMediaUrl] = useState<string | undefined>(undefined);
  const [isAudioOnly, setIsAudioOnly] = useState(false);
  const [duration, setDuration] = useState<number>(120);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [currentTime, setCurrentTime] = useState<number>(0);

  // Uploaded file Gemini reference for resuming remaining 2-minute chunks
  const [geminiFile, setGeminiFile] = useState<{
    fileUri: string;
    fileName?: string;
    mimeType: string;
  } | null>(null);

  // Stage appearance settings
  const [showSpeakerColors, setShowSpeakerColors] = useState(true);
  const [subtitleScale, setSubtitleScale] = useState(1);
  const [subtitlePosition, setSubtitlePosition] = useState<SubtitlePosition>('bottom');
  const [blurMask, setBlurMask] = useState(false);
  const [enhance4K, setEnhance4K] = useState(false);
  const [dubbingEnabled, setDubbingEnabled] = useState(false);

  // Processing states
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [chunkProgress, setChunkProgress] = useState<ChunkProgress>(INITIAL_PROGRESS);
  const [isAiBusy, setIsAiBusy] = useState(false);
  const [isFillingGaps, setIsFillingGaps] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [videoExportPct, setVideoExportPct] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Library, Plex Catalog & Gallery export
  const [savedProjects, setSavedProjects] = useState<SavedProject[]>([]);
    const [mustafaOpen, setMustafaOpen] = useState(false);

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [plexOpen, setPlexOpen] = useState(false);
  const [galleryExportId, setGalleryExportId] = useState<string | null>(null);
  const [galleryExportPct, setGalleryExportPct] = useState<number | null>(null);

  const seekRequestRef = useRef<((sec: number) => void) | null>(null);
  const stopChunkingRef = useRef<boolean>(false);
  const translationRunIdRef = useRef<number>(0);
  const exportAbortRef = useRef<AbortController | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  // Load saved projects from IndexedDB/localStorage on mount
  useEffect(() => {
    loadSavedProjects().then(setSavedProjects);
  }, []);

  // Cleanup local object URL when replaced
  useEffect(() => {
    return () => {
      if (mediaUrl && mediaUrl.startsWith('blob:')) {
        URL.revokeObjectURL(mediaUrl);
      }
    };
  }, [mediaUrl]);

  const persistProject = useCallback(
    async (override?: Partial<SavedProject>) => {
      const id = override?.id ?? projectId;
      if (!id) return;
      const proj: SavedProject = {
        id,
        title: override?.title ?? title,
        source: override?.source ?? source,
        youtubeId: override?.youtubeId ?? youtubeId,
        plexVodId: override?.plexVodId ?? plexVodId,
        plexWatchUrl: override?.plexWatchUrl ?? plexWatchUrl,
        cinemaProvider: override?.cinemaProvider ?? cinemaProvider,
        cinemaMovieId: override?.cinemaMovieId ?? cinemaMovieId,
        duration: override?.duration ?? duration,
        dialect: override?.dialect ?? dialect,
        bilingual: override?.bilingual ?? bilingual,
        diarize: override?.diarize ?? diarize,
        cues: override?.cues ?? cues,
        completedUntilSec:
          override?.completedUntilSec ?? chunkProgress.completedUntilSec,
        thumbnail: override?.thumbnail ?? thumbnail,
        updatedAt: Date.now(),
      };
      await upsertSavedProject(proj);
      const all = await loadSavedProjects();
      setSavedProjects(all);
    },
    [
      projectId,
      title,
      source,
      youtubeId,
      plexVodId,
      plexWatchUrl,
      cinemaProvider,
      cinemaMovieId,
      duration,
      dialect,
      bilingual,
      diarize,
      cues,
      chunkProgress.completedUntilSec,
      thumbnail,
    ]
  );

  // Auto-save whenever cues change inside studio
  useEffect(() => {
    if (view === 'studio' && projectId && cues.length > 0) {
      const t = window.setTimeout(() => {
        persistProject();
      }, 600);
      return () => window.clearTimeout(t);
    }
  }, [view, projectId, cues, persistProject]);

  // Fast Adaptive Chunk Runner: Instant 60s Chunk 1, then Parallel Turbo Workers
  const runChunkedTranslation = useCallback(
    async (opts: {
      id: string;
      projTitle: string;
      projSource: ProjectSource;
      ytId?: string;
      ytHasCaptions?: boolean;
      plexId?: string;
      plexWatch?: string;
      cinemaProvider?: CinemaProvider;
      cinemaMovieId?: string;
      fileRef?: { fileUri: string; mimeType: string };
      totalDuration: number;
      startFromSec: number;
      existingCues: SubtitleCue[];
      projDialect: Dialect;
      projBilingual: boolean;
      projDiarize: boolean;
      projThumb?: string;
    }) => {
      stopChunkingRef.current = false;
      const runId = ++translationRunIdRef.current;
      const safeTotal = Math.max(CHUNK_SECONDS, opts.totalDuration);
      let runningCues = [...opts.existingCues];
      const startBase = Math.max(0, Math.floor(opts.startFromSec));

      const fetchSingleChunk = async (
        s: number,
        e: number,
        contextCues: Array<{ original?: string; kurdish: string; speaker?: string }>
      ): Promise<{
        incoming: Array<Partial<SubtitleCue>>;
        methodText: string;
        methodType: 'captions' | 'multimodal';
      }> => {
        if (opts.ytId) {
          const resp = await apiFetchJson<{
            cues: Array<Partial<SubtitleCue>>;
            method: 'captions' | 'multimodal';
          }>('/api/youtube-subtitles', {
            method: 'POST',
            timeoutMs: 65000,
            maxRetries: 0,
            body: JSON.stringify({
              videoId: opts.ytId,
              startSec: s,
              endSec: e,
              dialect: opts.projDialect,
              bilingual: opts.projBilingual,
              diarize: opts.projDiarize,
              priorContext: contextCues,
            }),
          });
          return {
            incoming: resp.cues || [],
            methodType: resp.method || 'multimodal',
            methodText: resp.method === 'captions' ? 'وەرگێڕانی خێرا' : 'شیکردنەوەی دەنگی',
          };
        }
        if (opts.cinemaProvider && opts.cinemaMovieId) {
          const resp = await apiFetchJson<{
            cues: Array<Partial<SubtitleCue>>;
            method: 'captions' | 'multimodal';
          }>('/api/cinema/subtitles', {
            method: 'POST',
            timeoutMs: 65000,
            maxRetries: 0,
            body: JSON.stringify({
              provider: opts.cinemaProvider,
              movieId: opts.cinemaMovieId,
              startSec: s,
              endSec: e,
              dialect: opts.projDialect,
              bilingual: opts.projBilingual,
              diarize: opts.projDiarize,
              priorContext: contextCues,
            }),
          });
          return {
            incoming: resp.cues || [],
            methodType: resp.method || 'multimodal',
            methodText:
              resp.method === 'captions'
                ? 'ژێرنووسی فلیم'
                : `دەنگی فلیم (${opts.cinemaProvider})`,
          };
        }
        if (opts.plexId) {
          const resp = await apiFetchJson<{
            cues: Array<Partial<SubtitleCue>>;
            method: 'captions' | 'multimodal';
          }>('/api/plex/subtitles', {
            method: 'POST',
            body: JSON.stringify({
              vodId: opts.plexId,
              startSec: s,
              endSec: e,
              dialect: opts.projDialect,
              bilingual: opts.projBilingual,
              diarize: opts.projDiarize,
              priorContext: contextCues,
            }),
          });
          return {
            incoming: resp.cues || [],
            methodType: resp.method || 'multimodal',
            methodText: resp.method === 'captions' ? 'ژێرنووسی فلیم' : 'دەنگی فلیم (Plex)',
          };
        }
        if (opts.fileRef) {
          const resp = await apiFetchJson<{
            cues: Array<Partial<SubtitleCue>>;
          }>('/api/subtitle-chunk', {
            method: 'POST',
            body: JSON.stringify({
              fileUri: opts.fileRef.fileUri,
              mimeType: opts.fileRef.mimeType,
              startSec: s,
              endSec: e,
              dialect: opts.projDialect,
              bilingual: opts.projBilingual,
              diarize: opts.projDiarize,
              priorContext: contextCues,
            }),
          });
          return {
            incoming: resp.cues || [],
            methodType: 'multimodal',
            methodText: 'ژیریی دەستکرد',
          };
        }
        return { incoming: [], methodType: 'multimodal', methodText: '' };
      };

      const isAborted = () =>
        stopChunkingRef.current || translationRunIdRef.current !== runId;

      const saveSnapshot = (completedSec: number) => {
        void persistProject({
          id: opts.id,
          title: opts.projTitle,
          source: opts.projSource,
          youtubeId: opts.ytId,
          plexVodId: opts.plexId,
          plexWatchUrl: opts.plexWatch,
          cinemaProvider: opts.cinemaProvider,
          cinemaMovieId: opts.cinemaMovieId,
          duration: safeTotal,
          dialect: opts.projDialect,
          bilingual: opts.projBilingual,
          diarize: opts.projDiarize,
          cues: runningCues,
          completedUntilSec: completedSec,
          thumbnail: opts.projThumb,
        });
      };

      // Phase 1: Use crisp 30s first chunk for un-captioned YouTube so first subtitles show in ~3s
      const initialWindowSec = opts.ytId && !opts.ytHasCaptions ? 30 : CHUNK_SECONDS;
      const firstEnd = Math.min(safeTotal, startBase + initialWindowSec);
      let firstMethod: 'captions' | 'multimodal' = 'multimodal';
      let lastMethodText = '';
      let contiguousSec = startBase;

      if (startBase < safeTotal) {
        const initTotalChunks = Math.max(1, Math.ceil(safeTotal / initialWindowSec));
        setChunkProgress({
          active: true,
          paused: false,
          currentChunkStart: startBase,
          currentChunkEnd: firstEnd,
          completedUntilSec: startBase,
          totalDuration: safeTotal,
          chunksDone: Math.floor(startBase / initialWindowSec),
          totalChunks: initTotalChunks,
          statusText: `وەرگێڕانی بەشی یەکەم (${formatClock(startBase)} – ${formatClock(
            firstEnd
          )})`,
        });

        let firstErr: unknown = null;
        let firstDone = false;
        for (let attempt = 0; attempt < 3 && !firstDone && !isAborted(); attempt++) {
          try {
            if (attempt > 0) {
              setChunkProgress((prev) => ({
                ...prev,
                statusText: `تاقیکردنەوەی دووبارەی بەشی یەکەم (${attempt + 1}/3)...`,
              }));
            }
            const prior = runningCues.slice(-3).map((c) => ({
              original: c.original,
              kurdish: c.kurdish,
              speaker: c.speaker,
            }));
            const res = await fetchSingleChunk(startBase, firstEnd, prior);
            if (isAborted()) return;
            firstMethod = res.methodType;
            lastMethodText = res.methodText;
            runningCues = normalizeCues([
              ...runningCues,
              ...res.incoming.map((c, idx) => ({
                ...c,
                id: c.id || `c-${startBase}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
              })),
            ]);
            setCues(runningCues);
            contiguousSec = firstEnd;
            firstDone = true;
          } catch (err) {
            firstErr = err;
            if (attempt < 2 && !isAborted()) {
              await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            }
          }
        }

        if (!firstDone) {
          if (isAborted()) return;
          const msg =
            firstErr instanceof Error
              ? firstErr.message
              : 'هەڵە ڕوویدا لە وەرگێڕانی ئەم بەشە.';
          setChunkProgress((prev) => ({
            ...prev,
            active: false,
            paused: true,
            error: msg,
          }));
          return;
        }
      }

      if (contiguousSec >= safeTotal || isAborted()) {
        setChunkProgress({
          active: false,
          paused: isAborted() && contiguousSec < safeTotal,
          currentChunkStart: contiguousSec,
          currentChunkEnd: safeTotal,
          completedUntilSec: contiguousSec,
          totalDuration: safeTotal,
          chunksDone: 1,
          totalChunks: 1,
          methodText: lastMethodText,
          statusText:
            contiguousSec >= safeTotal
              ? 'هەموو بەشەکانی ژێرنووس تەواو بوون'
              : `لە ${formatClock(contiguousSec)} وەستێنرا — دەتوانیت دواتر تەواوی بکەیت`,
        });
        saveSnapshot(contiguousSec);
        return;
      }

      // Phase 2: Adaptive parallel turbo workers (3x 120s for captions; 2x 60s for un-captioned YouTube/files)
      const stepSec =
        firstMethod === 'captions' ? 120 : opts.ytId ? 60 : opts.fileRef ? 60 : 90;
      const concurrency = firstMethod === 'captions' ? 3 : 2;

      const jobs: Array<{ start: number; end: number }> = [];
      for (let pos = contiguousSec; pos < safeTotal; pos += stepSec) {
        jobs.push({ start: pos, end: Math.min(safeTotal, pos + stepSec) });
      }

      const doneFlags = new Array<boolean>(jobs.length).fill(false);
      let nextJobIdx = 0;
      let firstPhase2Error: string | null = null;
      const seedContext = runningCues.slice(-3).map((c) => ({
        original: c.original,
        kurdish: c.kurdish,
        speaker: c.speaker,
      }));
      const totalStageChunks = jobs.length + 1;

      setChunkProgress({
        active: true,
        paused: false,
        currentChunkStart: contiguousSec,
        currentChunkEnd: Math.min(safeTotal, contiguousSec + stepSec),
        completedUntilSec: contiguousSec,
        totalDuration: safeTotal,
        chunksDone: 1,
        totalChunks: totalStageChunks,
        methodText: lastMethodText,
        statusText: `وەرگێڕانی خێرای بەشەکان (1 لە ${totalStageChunks})`,
      });
      saveSnapshot(contiguousSec);

      const recomputeProgress = () => {
        let newContig = contiguousSec;
        for (let i = 0; i < jobs.length; i++) {
          if (doneFlags[i]) newContig = jobs[i].end;
          else break;
        }
        contiguousSec = newContig;

        let doneSec = firstEnd;
        let doneCount = 1;
        for (let i = 0; i < jobs.length; i++) {
          if (doneFlags[i]) {
            doneSec += jobs[i].end - jobs[i].start;
            doneCount++;
          }
        }
        const remaining = doneCount < totalStageChunks;
        setChunkProgress({
          active: remaining && !isAborted() && !firstPhase2Error,
          paused: false,
          currentChunkStart: contiguousSec,
          currentChunkEnd: Math.min(safeTotal, contiguousSec + stepSec),
          completedUntilSec: Math.min(safeTotal, doneSec),
          totalDuration: safeTotal,
          chunksDone: doneCount,
          totalChunks: totalStageChunks,
          methodText: lastMethodText,
          statusText: !remaining
            ? 'هەموو بەشەکانی ژێرنووس تەواو بوون'
            : `وەرگێڕانی خێرا: بەشی ${doneCount} لە ${totalStageChunks} (${formatClock(
                Math.min(safeTotal, doneSec)
              )})`,
        });
      };

      const worker = async () => {
        while (nextJobIdx < jobs.length && !isAborted() && !firstPhase2Error) {
          const jIdx = nextJobIdx++;
          const job = jobs[jIdx];

          let ok = false;
          let errObj: unknown = null;
          for (let attempt = 0; attempt < 3 && !ok && !isAborted(); attempt++) {
            try {
              const res = await fetchSingleChunk(job.start, job.end, seedContext);
              if (isAborted()) return;
              lastMethodText = res.methodText || lastMethodText;
              runningCues = normalizeCues([
                ...runningCues,
                ...res.incoming.map((c, idx) => ({
                  ...c,
                  id:
                    c.id ||
                    `c-${job.start}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
                })),
              ]);
              setCues(runningCues);
              doneFlags[jIdx] = true;
              ok = true;
              recomputeProgress();
              const completedCount = doneFlags.filter(Boolean).length;
              if (completedCount % 3 === 0) {
                saveSnapshot(contiguousSec);
              }
            } catch (err) {
              errObj = err;
              if (attempt < 2 && !isAborted()) {
                await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
              }
            }
          }

          if (!ok && !isAborted()) {
            firstPhase2Error =
              errObj instanceof Error
                ? errObj.message
                : 'هەڵە ڕوویدا لە وەرگێڕانی ئەم بەشە.';
            break;
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker())
      );

      if (translationRunIdRef.current !== runId) return;

      if (stopChunkingRef.current) {
        setChunkProgress((prev) => ({
          ...prev,
          active: false,
          paused: true,
          completedUntilSec: contiguousSec,
          statusText: `لە ${formatClock(contiguousSec)} وەستێنرا — دەتوانیت دواتر تەواوی بکەیت`,
        }));
      } else if (firstPhase2Error) {
        setChunkProgress((prev) => ({
          ...prev,
          active: false,
          paused: true,
          completedUntilSec: contiguousSec,
          error: firstPhase2Error || undefined,
        }));
      } else {
        setChunkProgress({
          active: false,
          paused: false,
          currentChunkStart: safeTotal,
          currentChunkEnd: safeTotal,
          completedUntilSec: safeTotal,
          totalDuration: safeTotal,
          chunksDone: totalStageChunks,
          totalChunks: totalStageChunks,
          methodText: lastMethodText,
          statusText: 'هەموو بەشەکانی ژێرنووس تەواو بوون',
        });
      }

      saveSnapshot(contiguousSec);
    },
    [persistProject]
  );

  const handleStartCinemaMovie = async (details: CinemaResolvedMovie) => {
    const resolvedMovieId =
      details.provider === 'plex' ? details.vodId || details.id : details.id;
    if (!resolvedMovieId) {
      setErrorMessage('ناسنامەی ئەم فلیمە بەردەست نییە.');
      return;
    }

    const newId = `${details.provider}-${resolvedMovieId}-${Date.now()}`;
    const fullTitle = details.year
      ? `${details.title} (${details.year})`
      : details.title;
    const playUrl =
      details.playable && details.streamUrl ? apiUrl(details.streamUrl) : undefined;
    const projSource: ProjectSource = details.provider === 'plex' ? 'plex' : 'cinema';

    setProjectId(newId);
    setTitle(fullTitle);
    setSource(projSource);
    setYoutubeId(undefined);
    setPlexVodId(details.provider === 'plex' ? resolvedMovieId : undefined);
    setPlexWatchUrl(details.watchUrl);
    setCinemaProvider(details.provider);
    setCinemaMovieId(resolvedMovieId);
    setThumbnail(details.poster);
    setMediaUrl(playUrl);
    setIsAudioOnly(false);
    setGeminiFile(null);
    setDuration(details.duration);
    setCues([]);
    setCurrentTime(0);
    setBusyMessage(null);
    setErrorMessage(null);
    setView('studio');

    await runChunkedTranslation({
      id: newId,
      projTitle: fullTitle,
      projSource,
      plexId: details.provider === 'plex' ? resolvedMovieId : undefined,
      plexWatch: details.watchUrl,
      cinemaProvider: details.provider,
      cinemaMovieId: resolvedMovieId,
      totalDuration: details.duration,
      startFromSec: 0,
      existingCues: [],
      projDialect: dialect,
      projBilingual: bilingual,
      projDiarize: diarize,
      projThumb: details.poster,
    });
  };

  // Start Link flow: YouTube OR 6 Free Cinema Websites OR Google Drive / Google Photos / Direct Video URL
  const handleStartLink = async (rawUrl: string) => {
    setErrorMessage(null);
    const ytId = extractYouTubeId(rawUrl);

    if (ytId) {
      setBusyMessage('خوێندنەوەی زانیاری ڤیدیۆی یوتیوب...');
      try {
        const info = await apiFetchJson<YouTubeInfoResponse>('/api/youtube-info', {
          method: 'POST',
          body: JSON.stringify({ videoId: ytId }),
        });

        const newId = `yt-${ytId}-${Date.now()}`;
        setProjectId(newId);
        setTitle(info.title);
        setSource('youtube');
        setYoutubeId(ytId);
        setPlexVodId(undefined);
        setPlexWatchUrl(undefined);
        setCinemaProvider(undefined);
        setCinemaMovieId(undefined);
        setThumbnail(info.thumbnail);
        setMediaUrl(undefined);
        setIsAudioOnly(false);
        setGeminiFile(null);
        setDuration(info.duration);
        setCues([]);
        setCurrentTime(0);
        setBusyMessage(null);
        setView('studio');

        await runChunkedTranslation({
          id: newId,
          projTitle: info.title,
          projSource: 'youtube',
          ytId,
          ytHasCaptions: info.hasCaptions,
          totalDuration: info.duration,
          startFromSec: 0,
          existingCues: [],
          projDialect: dialect,
          projBilingual: bilingual,
          projDiarize: diarize,
          projThumb: info.thumbnail,
        });
      } catch (err: unknown) {
        setBusyMessage(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'نەتوانرا زانیاری یوتیوب بهێنرێت.'
        );
      }
      return;
    }

    // Free Cinema Website Links (Plex, Tubi, Pluto TV, Archive Cinema, AnimeHeaven, Korean Cinema)
    let matchedProvider: CinemaProvider | null = null;
    if (/watch\.plex\.tv|plex\.tv\/.*movie\//i.test(rawUrl)) matchedProvider = 'plex';
    else if (/tubitv\.com\/movies\//i.test(rawUrl)) matchedProvider = 'tubi';
    else if (/pluto\.tv\/.*movies\//i.test(rawUrl)) matchedProvider = 'pluto';
    else if (/archive\.org\/details\//i.test(rawUrl)) matchedProvider = 'archive';
    else if (/animeheaven\.me\/anime\.php\?/i.test(rawUrl)) matchedProvider = 'animeheaven';
    else if (/asiancrush\.com\/(?:video|series)\//i.test(rawUrl)) matchedProvider = 'asiancrush';

    if (matchedProvider) {
      setBusyMessage('ئامادەکردنی تەواوی فلیمەکە بۆ ژێرنووس...');
      try {
        const details = await apiFetchJson<CinemaResolvedMovie>('/api/cinema/resolve', {
          method: 'POST',
          body: JSON.stringify({ provider: matchedProvider, idOrUrl: rawUrl.trim() }),
        });
        if (!details.playable) {
          setBusyMessage(null);
          setErrorMessage(
            `فلیمی «${details.title}» بە سیستەمی DRM قفڵ کراوە و پەخشی ڤیدیۆی کراوە نییە.`
          );
          return;
        }
        await handleStartCinemaMovie(details);
      } catch (err: unknown) {
        setBusyMessage(null);
        setErrorMessage(
          err instanceof Error ? err.message : 'نەتوانرا فلیمەکە لەم وێبسایتەوە بخوێنرێتەوە.'
        );
      }
      return;
    }

    // Google Drive / Google Photos / Web Video link
    if (!/^https?:\/\/|^drive\.google\.com|^photos\.|^www\./i.test(rawUrl.trim())) {
      setErrorMessage('تکایە لینکی دروستی یوتیوب، فلیم، یان گۆگڵ دابنێ.');
      return;
    }

    setBusyMessage('هێنانی ڤیدیۆ لە گۆگڵ و ئامادەکردن...');
    try {
      const remote = await apiFetchJson<{
        mediaId: string;
        title: string;
        duration: number;
        mimeType: string;
        size: number;
        fileUri: string;
        fileName: string;
      }>('/api/remote-link-init', {
        method: 'POST',
        body: JSON.stringify({ url: rawUrl.trim() }),
      });

      const streamUrl = apiUrl(`/api/remote-media/${remote.mediaId}`);
      const newId = `google-${Date.now()}`;
      const audioOnly = remote.mimeType.startsWith('audio/');

      // Cache remote video locally in IndexedDB (when <= 250 MB) for offline gallery & burn-in export
      if (remote.size <= 250 * 1024 * 1024) {
        fetch(streamUrl)
          .then((r) => (r.ok ? r.blob() : null))
          .then((b) => {
            if (b) saveProjectMedia(newId, b).catch(() => {});
          })
          .catch(() => {});
      }

      setProjectId(newId);
      setTitle(remote.title);
      setSource('google');
      setYoutubeId(undefined);
      setPlexVodId(undefined);
      setPlexWatchUrl(undefined);
      setCinemaProvider(undefined);
      setCinemaMovieId(undefined);
      setThumbnail(undefined);
      setMediaUrl(streamUrl);
      setIsAudioOnly(audioOnly);
      setGeminiFile({
        fileUri: remote.fileUri,
        fileName: remote.fileName,
        mimeType: remote.mimeType,
      });
      setDuration(remote.duration);
      setCues([]);
      setCurrentTime(0);
      setBusyMessage(null);
      setView('studio');

      await runChunkedTranslation({
        id: newId,
        projTitle: remote.title,
        projSource: 'google',
        fileRef: { fileUri: remote.fileUri, mimeType: remote.mimeType },
        totalDuration: remote.duration,
        startFromSec: 0,
        existingCues: [],
        projDialect: dialect,
        projBilingual: bilingual,
        projDiarize: diarize,
      });
    } catch (err: unknown) {
      setBusyMessage(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'نەتوانرا ڤیدیۆکە لەم لینکەی گۆگڵەوە بهێنرێت.'
      );
    }
  };

  // Start Local Video / Audio flow (chunked upload -> 2-minute chunks)
  const handleStartMediaFile = async (file: File) => {
    setErrorMessage(null);
    setUploadPercent(0);
    setBusyMessage('ئامادەکردن و بارکردنی فایل...');

    try {
      const dur = await getMediaDuration(file);
      const mimeType =
        file.type || (file.name.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4');
      const { uploadId } = await apiFetchJson<{ uploadId: string }>(
        '/api/upload-init',
        {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, mimeType }),
        }
      );

      const sliceSize = 4 * 1024 * 1024; // 4MB chunks
      const totalBytes = Math.max(1, file.size);
      let offset = 0;
      let chunkIdx = 0;

      while (offset < file.size) {
        const chunk = file.slice(offset, offset + sliceSize);
        const res = await fetch(apiUrl('/api/upload-chunk'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-Chunk-Index': String(chunkIdx),
          },
          body: chunk,
        });
        if (!res.ok) {
          throw new Error('هەڵە لە کاتی ناردنی فایل بۆ ڕاژەکار.');
        }
        offset += chunk.size;
        chunkIdx++;
        setUploadPercent(Math.min(99, Math.round((offset / totalBytes) * 100)));
      }

      setUploadPercent(100);
      setBusyMessage('ئامادەکردنی فایل لە ژیریی دەستکرددا...');

      const uploaded = await apiFetchJson<{
        fileUri: string;
        fileName: string;
        mimeType: string;
      }>('/api/upload-complete', {
        method: 'POST',
        body: JSON.stringify({ uploadId }),
      });

      const localUrl = URL.createObjectURL(file);
      const newId = `file-${Date.now()}`;
      const audioOnly = mimeType.startsWith('audio/');

      // Cache local file in IndexedDB so Gallery can play & export subtitled video later
      saveProjectMedia(newId, file).catch(() => {});

      setProjectId(newId);
      setTitle(file.name.replace(/\.[^.]+$/, ''));
      setSource('file');
      setYoutubeId(undefined);
      setPlexVodId(undefined);
      setPlexWatchUrl(undefined);
      setCinemaProvider(undefined);
      setCinemaMovieId(undefined);
      setThumbnail(undefined);
      setMediaUrl(localUrl);
      setIsAudioOnly(audioOnly);
      setGeminiFile(uploaded);
      setDuration(dur);
      setCues([]);
      setCurrentTime(0);
      setUploadPercent(null);
      setBusyMessage(null);
      setView('studio');

      await runChunkedTranslation({
        id: newId,
        projTitle: file.name.replace(/\.[^.]+$/, ''),
        projSource: 'file',
        fileRef: { fileUri: uploaded.fileUri, mimeType: uploaded.mimeType },
        totalDuration: dur,
        startFromSec: 0,
        existingCues: [],
        projDialect: dialect,
        projBilingual: bilingual,
        projDiarize: diarize,
      });
    } catch (err: unknown) {
      setUploadPercent(null);
      setBusyMessage(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'هەڵە لە بارکردنی فایلی ڤیدیۆ.'
      );
    }
  };

  // Start Subtitle File (.srt / .vtt / .txt) flow
  const handleStartSubtitleFile = async (file: File) => {
    setErrorMessage(null);
    setBusyMessage('خوێندنەوە و وەرگێڕانی فایلی ژێرنووس...');
    try {
      const text = await file.text();
      const parsed = parseSubtitleFile(text);
      if (parsed.length === 0) {
        throw new Error('هیچ دێڕێکی ژێرنووس لەم فایلەدا نەدۆزرایەوە.');
      }

      const newId = `srt-${Date.now()}`;
      const dur = parsed[parsed.length - 1]?.end || 120;
      const projTitle = file.name.replace(/\.[^.]+$/, '');

      setProjectId(newId);
      setTitle(projTitle);
      setSource('srt');
      setYoutubeId(undefined);
      setPlexVodId(undefined);
      setPlexWatchUrl(undefined);
      setCinemaProvider(undefined);
      setCinemaMovieId(undefined);
      setThumbnail(undefined);
      setMediaUrl(undefined);
      setIsAudioOnly(false);
      setGeminiFile(null);
      setDuration(dur);
      setCues(parsed);
      setCurrentTime(0);
      setChunkProgress({
        ...INITIAL_PROGRESS,
        totalDuration: dur,
        completedUntilSec: dur,
      });
      setBusyMessage(null);
      setView('studio');

      // Translate in fast batches of 40 lines and automatically retry any skipped IDs
      setIsAiBusy(true);
      const batchSize = 40;
      let updated = [...parsed];
      for (let i = 0; i < parsed.length; i += batchSize) {
        const slice = parsed.slice(i, i + batchSize);
        const resp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
          '/api/translate-cues',
          {
            method: 'POST',
            body: JSON.stringify({
              cues: slice.map((c) => ({ id: c.id, text: c.original || c.kurdish })),
              dialect,
            }),
          }
        );
        const map = new Map(
          (resp.items || [])
            .filter((x) => x.id && x.kurdish?.trim())
            .map((x) => [x.id, x.kurdish])
        );
        const missing = slice.filter((c) => !map.has(c.id));
        if (missing.length > 0) {
          try {
            const retryResp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
              '/api/translate-cues',
              {
                method: 'POST',
                body: JSON.stringify({
                  cues: missing.map((c) => ({ id: c.id, text: c.original || c.kurdish })),
                  dialect,
                }),
              }
            );
            for (const x of retryResp.items || []) {
              if (x.id && x.kurdish?.trim()) map.set(x.id, x.kurdish);
            }
          } catch {
            // Keep translated items from primary batch
          }
        }
        updated = updated.map((c) =>
          map.has(c.id) ? { ...c, kurdish: map.get(c.id)! } : c
        );
        setCues(updated);
      }
      setIsAiBusy(false);
      await persistProject({
        id: newId,
        title: projTitle,
        source: 'srt',
        duration: dur,
        dialect,
        bilingual,
        diarize,
        cues: updated,
        completedUntilSec: dur,
      });
      showToast('فایلی ژێرنووس بە تەواوی وەرگێڕدرا.');
    } catch (err: unknown) {
      setIsAiBusy(false);
      setBusyMessage(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'هەڵە لە خوێندنەوەی فایلی ژێرنووس.'
      );
    }
  };

  const handleOpenSavedProject = async (proj: SavedProject) => {
    stopChunkingRef.current = true;
    setProjectId(proj.id);
    setTitle(proj.title);
    setSource(proj.source);
    setYoutubeId(proj.youtubeId);
    setPlexVodId(proj.plexVodId);
    setPlexWatchUrl(proj.plexWatchUrl);
    setCinemaProvider(
      proj.cinemaProvider || (proj.source === 'plex' ? 'plex' : undefined)
    );
    setCinemaMovieId(proj.cinemaMovieId || proj.plexVodId);
    setThumbnail(proj.thumbnail);
    setGeminiFile(null);
    setDuration(proj.duration);
    setDialect(proj.dialect);
    setBilingual(proj.bilingual);
    setDiarize(proj.diarize);
    setCues(proj.cues);
    setCurrentTime(0);
    setChunkProgress({
      ...INITIAL_PROGRESS,
      totalDuration: proj.duration,
      completedUntilSec: proj.completedUntilSec || 0,
    });

    const cachedBlob = await loadProjectMedia(proj.id);
    const savedProvider =
      proj.cinemaProvider || (proj.source === 'plex' ? 'plex' : undefined);
    const savedMovieId = proj.cinemaMovieId || proj.plexVodId;
    if (cachedBlob) {
      setMediaUrl(URL.createObjectURL(cachedBlob));
      setIsAudioOnly(cachedBlob.type.startsWith('audio/'));
    } else if (savedProvider && savedMovieId) {
      try {
        const d = await apiFetchJson<CinemaResolvedMovie>('/api/cinema/resolve', {
          method: 'POST',
          body: JSON.stringify({
            provider: savedProvider,
            idOrUrl: proj.plexWatchUrl || savedMovieId,
            vodId: proj.plexVodId,
          }),
        });
        setMediaUrl(d.playable && d.streamUrl ? apiUrl(d.streamUrl) : undefined);
      } catch {
        setMediaUrl(undefined);
      }
      setIsAudioOnly(false);
    } else {
      setMediaUrl(undefined);
      setIsAudioOnly(false);
    }

    setView('studio');
  };

  const handleProofreadAll = async () => {
    if (cues.length === 0 || isAiBusy) return;
    setIsAiBusy(true);
    try {
      const batchSize = 40;
      let next = [...cues];
      for (let i = 0; i < cues.length; i += batchSize) {
        const slice = cues.slice(i, i + batchSize);
        const resp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
          '/api/proofread-cues',
          {
            method: 'POST',
            body: JSON.stringify({
              cues: slice.map((c) => ({
                id: c.id,
                original: c.original,
                kurdish: c.kurdish,
              })),
              dialect,
            }),
          }
        );
        const map = new Map(
          (resp.items || [])
            .filter((x) => x.id && x.kurdish?.trim())
            .map((x) => [x.id, x.kurdish])
        );
        const missing = slice.filter((c) => !map.has(c.id));
        if (missing.length > 0) {
          try {
            const retryResp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
              '/api/proofread-cues',
              {
                method: 'POST',
                body: JSON.stringify({
                  cues: missing.map((c) => ({
                    id: c.id,
                    original: c.original,
                    kurdish: c.kurdish,
                  })),
                  dialect,
                }),
              }
            );
            for (const x of retryResp.items || []) {
              if (x.id && x.kurdish?.trim()) map.set(x.id, x.kurdish);
            }
          } catch {
            // Non-fatal
          }
        }
        next = next.map((c) => (map.has(c.id) ? { ...c, kurdish: map.get(c.id)! } : c));
        setCues(next);
      }
      showToast('ڕێنووس و زمانی کوردی باشتر کرا.');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'هەڵە لە پێداچوونەوەدا.');
    } finally {
      setIsAiBusy(false);
    }
  };

  const handleTranslateAll = async () => {
    if (cues.length === 0 || isAiBusy) return;
    setIsAiBusy(true);
    try {
      const batchSize = 40;
      let next = [...cues];
      for (let i = 0; i < cues.length; i += batchSize) {
        const slice = cues.slice(i, i + batchSize);
        const resp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
          '/api/translate-cues',
          {
            method: 'POST',
            body: JSON.stringify({
              cues: slice.map((c) => ({
                id: c.id,
                text: c.original || c.kurdish,
              })),
              dialect,
            }),
          }
        );
        const map = new Map(
          (resp.items || [])
            .filter((x) => x.id && x.kurdish?.trim())
            .map((x) => [x.id, x.kurdish])
        );
        const missing = slice.filter((c) => !map.has(c.id));
        if (missing.length > 0) {
          try {
            const retryResp = await apiFetchJson<{ items: Array<{ id: string; kurdish: string }> }>(
              '/api/translate-cues',
              {
                method: 'POST',
                body: JSON.stringify({
                  cues: missing.map((c) => ({
                    id: c.id,
                    text: c.original || c.kurdish,
                  })),
                  dialect,
                }),
              }
            );
            for (const x of retryResp.items || []) {
              if (x.id && x.kurdish?.trim()) map.set(x.id, x.kurdish);
            }
          } catch {
            // Non-fatal
          }
        }
        next = next.map((c) => (map.has(c.id) ? { ...c, kurdish: map.get(c.id)! } : c));
        setCues(next);
      }
      showToast('وەرگێڕانی هەموو دێڕەکان نوێکرایەوە.');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'هەڵە لە وەرگێڕانەوەدا.');
    } finally {
      setIsAiBusy(false);
    }
  };

  const handleExportBurnedVideo = async () => {
    if (!mediaUrl || isAudioOnly) {
      showToast('بۆ هەناردەکردنی فایلی ڤیدیۆ، پێویستە فایلی ڤیدیۆ لە ئامێرەکەت هەڵبژێردرابێت.');
      return;
    }
    setExportMenuOpen(false);
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setVideoExportPct(0);
    try {
      const { blob, filenameExt } = await exportVideoWithBurnedSubtitles({
        mediaUrl,
        cues,
        showBilingual: bilingual,
        showSpeakerColors,
        subtitleScale,
        subtitlePosition,
        enhance4K,
        onProgress: (pct) => setVideoExportPct(pct),
        signal: controller.signal,
      });
      const safeName = (title || 'jernus-video')
        .replace(/[^\w\u0600-\u06FF-]+/g, '-')
        .slice(0, 48);
      triggerDownload(`${safeName}-kurdish.${filenameExt}`, blob, blob.type);
      showToast('ڤیدیۆکە بە ژێرنووسی کوردییەوە هەناردەکرا.');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'هەناردەکردنی ڤیدیۆ وەستێنرا.');
    } finally {
      setVideoExportPct(null);
      exportAbortRef.current = null;
    }
  };

  const handleExportProjectVideoFromGallery = async (
    proj: SavedProject,
    customFile?: File
  ) => {
    if (galleryExportId) return;
    let blob: Blob | null = customFile ?? (await loadProjectMedia(proj.id));
    if (!blob) {
      showToast('فایلی ڤیدیۆکە بۆ ئەم پڕۆژەیە هەڵبژێرە.');
      return;
    }
    if (customFile) {
      saveProjectMedia(proj.id, customFile).catch(() => {});
    }

    const tempUrl = URL.createObjectURL(blob);
    setGalleryExportId(proj.id);
    setGalleryExportPct(0);
    try {
      const { blob: outBlob, filenameExt } = await exportVideoWithBurnedSubtitles({
        mediaUrl: tempUrl,
        cues: proj.cues,
        showBilingual: proj.bilingual,
        showSpeakerColors,
        subtitleScale,
        subtitlePosition,
        enhance4K,
        onProgress: (pct) => setGalleryExportPct(pct),
      });
      const safeName = (proj.title || 'jernus-video')
        .replace(/[^\w\u0600-\u06FF-]+/g, '-')
        .slice(0, 48);
      triggerDownload(`${safeName}-kurdish.${filenameExt}`, outBlob, outBlob.type);
      showToast('ڤیدیۆی ژێرنووسکراو لە گەلەرییەوە دابەزێنرا.');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'هەڵە لە دابەزاندنی ڤیدیۆی ژێرنووسکراو.');
    } finally {
      URL.revokeObjectURL(tempUrl);
      setGalleryExportId(null);
      setGalleryExportPct(null);
    }
  };

  const handleFillGaps = async (gaps: Array<{ start: number; end: number }>) => {
    if (isFillingGaps || isAiBusy || gaps.length === 0) return;
    const canScan =
      Boolean(youtubeId) ||
      Boolean(cinemaProvider && cinemaMovieId) ||
      Boolean(plexVodId) ||
      Boolean(geminiFile);
    if (!canScan) {
      showToast('بۆ پڕکردنەوەی بۆشایی، دەبێت سەرچاوەی ڤیدیۆکە بەردەست بێت.');
      return;
    }

    setIsFillingGaps(true);
    let addedCount = 0;
    let merged = [...cues];
    try {
      for (const gap of gaps.slice(0, 6)) {
        const prior = merged
          .filter((c) => c.end <= gap.start + 1)
          .slice(-3)
          .map((c) => ({ original: c.original, kurdish: c.kurdish, speaker: c.speaker }));

        let incoming: Array<Partial<SubtitleCue>> = [];
        if (youtubeId) {
          const resp = await apiFetchJson<{ cues: Array<Partial<SubtitleCue>> }>(
            '/api/youtube-subtitles',
            {
              method: 'POST',
              timeoutMs: 65000,
              maxRetries: 0,
              body: JSON.stringify({
                videoId: youtubeId,
                startSec: gap.start,
                endSec: gap.end,
                dialect,
                bilingual,
                diarize,
                priorContext: prior,
              }),
            }
          );
          incoming = resp.cues || [];
        } else if (cinemaProvider && cinemaMovieId) {
          const resp = await apiFetchJson<{ cues: Array<Partial<SubtitleCue>> }>(
            '/api/cinema/subtitles',
            {
              method: 'POST',
              timeoutMs: 65000,
              maxRetries: 0,
              body: JSON.stringify({
                provider: cinemaProvider,
                movieId: cinemaMovieId,
                startSec: gap.start,
                endSec: gap.end,
                dialect,
                bilingual,
                diarize,
                priorContext: prior,
              }),
            }
          );
          incoming = resp.cues || [];
        } else if (plexVodId) {
          const resp = await apiFetchJson<{ cues: Array<Partial<SubtitleCue>> }>(
            '/api/plex/subtitles',
            {
              method: 'POST',
              timeoutMs: 65000,
              maxRetries: 0,
              body: JSON.stringify({
                vodId: plexVodId,
                startSec: gap.start,
                endSec: gap.end,
                dialect,
                bilingual,
                diarize,
                priorContext: prior,
              }),
            }
          );
          incoming = resp.cues || [];
        } else if (geminiFile) {
          const resp = await apiFetchJson<{ cues: Array<Partial<SubtitleCue>> }>(
            '/api/subtitle-chunk',
            {
              method: 'POST',
              timeoutMs: 65000,
              maxRetries: 0,
              body: JSON.stringify({
                fileUri: geminiFile.fileUri,
                mimeType: geminiFile.mimeType,
                startSec: gap.start,
                endSec: gap.end,
                dialect,
                bilingual,
                diarize,
                priorContext: prior,
              }),
            }
          );
          incoming = resp.cues || [];
        }

        if (incoming.length > 0) {
          const beforeLen = merged.length;
          merged = normalizeCues([
            ...merged,
            ...incoming.map((c, idx) => ({
              ...c,
              id:
                c.id ||
                `gap-${gap.start}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            })),
          ]);
          addedCount += Math.max(0, merged.length - beforeLen);
          setCues(merged);
        }
      }

      if (addedCount > 0) {
        await persistProject({ cues: merged });
        showToast(`${addedCount} دێڕی ونبوو دۆزرایەوە و پڕکرایەوە.`);
      } else {
        showToast('ئەو بەشانە تەنها مۆسیقا یان بێدەنگی بوون.');
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'هەڵە لە پڕکردنەوەی بۆشاییەکان.');
    } finally {
      setIsFillingGaps(false);
    }
  };

  return (
    <ErrorBoundary
      onReset={() => {
        stopChunkingRef.current = true;
        setView('upload');
        setErrorMessage(null);
      }}
    >
      <div dir="rtl" className="relative min-h-screen bg-[#0B0D11] text-[#F3F5F8] flex flex-col">
        {/* Subtle Inner "پەسار" Branded Background */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
        >
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse 75% 45% at 50% 0%, rgba(217, 154, 38, 0.07), transparent 70%)',
            }}
          />
          <div className="grid h-full w-full -rotate-12 scale-125 grid-cols-3 place-items-center gap-10 opacity-[0.045] sm:grid-cols-4">
            {Array.from({ length: 16 }).map((_, idx) => (
              <span
                key={idx}
                className="text-3xl font-black tracking-tight text-[#D99A26] sm:text-5xl"
              >
                پەسار
              </span>
            ))}
          </div>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-[78px] font-black tracking-tight text-white/[0.03] sm:text-[130px]">
              پەسار
            </span>
          </div>
        </div>

        {/* Clean 3-Zone Header */}
        <header className="sticky top-0 z-40 border-b border-[#202632] bg-[#0B0D11]/90 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-[1480px] items-center justify-between gap-2 px-2.5 sm:gap-3 sm:px-4">
            {/* Brand & Back */}
            <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-3">
              {view === 'studio' && (
                <button
                  type="button"
                  onClick={() => {
                    stopChunkingRef.current = true;
                    setView('upload');
                  }}
                  className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-[#28303F] bg-[#13161D] px-2.5 text-[11px] font-semibold text-[#E2E8F0] hover:border-[#D99A26] sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-xs"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span className="sm:hidden">سەرەتا</span>
                  <span className="hidden sm:inline">ڤیدیۆی نوێ</span>
                </button>
              )}

              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
                <img
                  src="/pwa-192x192.png"
                  alt="پەسار"
                  className="h-7 w-7 shrink-0 rounded-lg border border-[#D99A26]/40 object-cover sm:h-8 sm:w-8"
                />
                <span className="text-sm font-extrabold tracking-tight text-[#F3F5F8] sm:text-base">
                  پەسار
                </span>
              </div>

              {view === 'studio' && title && (
                <span className="hidden truncate text-xs font-medium text-[#9BA3B4] md:inline-block md:max-w-[260px] lg:max-w-[420px]">
                  / {title}
                </span>
              )}
            </div>

            {/* Right Actions */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {view === 'upload' && <PWAInstallButton />}

              <button
                type="button"
                onClick={() => setPlexOpen(true)}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-[#28303F] bg-[#13161D] px-2.5 text-[11px] font-semibold text-[#E2E8F0] hover:border-[#D99A26] sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-xs"
              >
                <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[#D99A26]" />
                <span className="hidden sm:inline">فلیمە خۆڕاییەکان</span>
                <span className="sm:hidden">فلیمەکان</span>
              </button>

              <button
                type="button"
                onClick={() => setLibraryOpen(true)}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-[#28303F] bg-[#13161D] px-2.5 text-[11px] font-semibold text-[#E2E8F0] hover:border-[#D99A26] sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-xs"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#D99A26]" />
                <span>گەلەری</span>
                {savedProjects.length > 0 && (
                  <span className="font-mono text-[10px] tabular-nums text-[#9BA3B4] sm:text-[11px]">
                    ({savedProjects.length})
                  </span>
                )}
              </button>

              {view === 'studio' && (
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setExportMenuOpen((v) => !v)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#D99A26] px-2.5 text-[11px] font-extrabold text-[#0B0D11] hover:bg-[#E7AA36] sm:min-h-[38px] sm:gap-1.5 sm:px-3.5 sm:text-xs"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" />
                    <span>هەناردە</span>
                    <span className="hidden sm:inline">کردن</span>
                  </button>

                  {exportMenuOpen && (
                    <div
                      onMouseLeave={() => setExportMenuOpen(false)}
                      className="absolute left-0 top-11 z-50 w-56 rounded-xl border border-[#2A3140] bg-[#13161D] p-1.5 shadow-2xl"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          triggerDownload(
                            `${(title || 'subtitles').slice(0, 40)}.srt`,
                            toSrt(cues, bilingual),
                            'text/plain;charset=utf-8'
                          );
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-right text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2430]"
                      >
                        <FileText className="h-4 w-4 text-[#9BA3B4]" />
                        دابەزاندنی SRT
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          triggerDownload(
                            `${(title || 'subtitles').slice(0, 40)}.vtt`,
                            toVtt(cues, bilingual),
                            'text/vtt;charset=utf-8'
                          );
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-right text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2430]"
                      >
                        <FileText className="h-4 w-4 text-[#9BA3B4]" />
                        دابەزاندنی VTT
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          triggerDownload(
                            `${(title || 'subtitles').slice(0, 40)}.txt`,
                            toTxt(cues, bilingual),
                            'text/plain;charset=utf-8'
                          );
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-right text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2430]"
                      >
                        <FileText className="h-4 w-4 text-[#9BA3B4]" />
                        دابەزاندنی دەقی TXT
                      </button>

                      {mediaUrl && !isAudioOnly && (
                        <button
                          type="button"
                          onClick={handleExportBurnedVideo}
                          className="mt-1 flex w-full items-center gap-2 rounded-lg border-t border-[#242A36] px-3 py-2 text-right text-xs font-bold text-[#F5C156] hover:bg-[#1E2430]"
                        >
                          <Film className="h-4 w-4" />
                          هەناردەکردنی ڤیدیۆ بە ژێرنووسەوە
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main View */}
        <main className="relative z-10 flex-1">
          {view === 'upload' ? (
            <UploadStage
              dialect={dialect}
              onChangeDialect={setDialect}
              bilingual={bilingual}
              onToggleBilingual={() => setBilingual((v) => !v)}
              diarize={diarize}
              onToggleDiarize={() => setDiarize((v) => !v)}
              onStartLink={handleStartLink}
              onStartMediaFile={handleStartMediaFile}
              onStartSubtitleFile={handleStartSubtitleFile}
              uploadPercent={uploadPercent}
              busyMessage={busyMessage}
              errorMessage={errorMessage}
              recentProjects={savedProjects}
              onOpenGallery={() => setLibraryOpen(true)}
              onOpenPlex={() => setPlexOpen(true)}
            />
          ) : (
            <div className="mx-auto grid max-w-[1480px] gap-4 p-4 lg:grid-cols-[1fr_390px]">
              <VideoStage
                title={title}
                youtubeId={youtubeId}
                mediaUrl={mediaUrl}
                poster={thumbnail}
                plexWatchUrl={plexWatchUrl}
                isAudioOnly={isAudioOnly}
                duration={duration}
                dialect={dialect}
                cues={cues}
                currentTime={currentTime}
                onTimeUpdate={setCurrentTime}
                onSeekRequestRef={seekRequestRef}
                showBilingual={bilingual}
                onToggleBilingual={() => setBilingual((v) => !v)}
                showSpeakerColors={showSpeakerColors}
                onToggleSpeakerColors={() => setShowSpeakerColors((v) => !v)}
                dubbingEnabled={dubbingEnabled}
                onToggleDubbing={() => setDubbingEnabled((v) => !v)}
                subtitleScale={subtitleScale}
                onChangeScale={setSubtitleScale}
                subtitlePosition={subtitlePosition}
                onChangePosition={setSubtitlePosition}
                blurMask={blurMask}
                onToggleBlurMask={() => setBlurMask((v) => !v)}
                enhance4K={enhance4K}
                onToggleEnhance4K={() => setEnhance4K((v) => !v)}
                chunkProgress={chunkProgress}
                onStopChunking={() => {
                  stopChunkingRef.current = true;
                }}
                onResumeChunking={() => {
                  if (youtubeId) {
                    runChunkedTranslation({
                      id: projectId,
                      projTitle: title,
                      projSource: 'youtube',
                      ytId: youtubeId,
                      totalDuration: duration,
                      startFromSec: chunkProgress.completedUntilSec,
                      existingCues: cues,
                      projDialect: dialect,
                      projBilingual: bilingual,
                      projDiarize: diarize,
                      projThumb: thumbnail,
                    });
                  } else if (cinemaProvider && cinemaMovieId) {
                    runChunkedTranslation({
                      id: projectId,
                      projTitle: title,
                      projSource: cinemaProvider === 'plex' ? 'plex' : 'cinema',
                      plexId: cinemaProvider === 'plex' ? cinemaMovieId : undefined,
                      plexWatch: plexWatchUrl,
                      cinemaProvider,
                      cinemaMovieId,
                      totalDuration: duration,
                      startFromSec: chunkProgress.completedUntilSec,
                      existingCues: cues,
                      projDialect: dialect,
                      projBilingual: bilingual,
                      projDiarize: diarize,
                      projThumb: thumbnail,
                    });
                  } else if (plexVodId) {
                    runChunkedTranslation({
                      id: projectId,
                      projTitle: title,
                      projSource: 'plex',
                      plexId: plexVodId,
                      plexWatch: plexWatchUrl,
                      cinemaProvider: 'plex',
                      cinemaMovieId: plexVodId,
                      totalDuration: duration,
                      startFromSec: chunkProgress.completedUntilSec,
                      existingCues: cues,
                      projDialect: dialect,
                      projBilingual: bilingual,
                      projDiarize: diarize,
                      projThumb: thumbnail,
                    });
                  } else if (geminiFile) {
                    runChunkedTranslation({
                      id: projectId,
                      projTitle: title,
                      projSource: 'file',
                      fileRef: {
                        fileUri: geminiFile.fileUri,
                        mimeType: geminiFile.mimeType,
                      },
                      totalDuration: duration,
                      startFromSec: chunkProgress.completedUntilSec,
                      existingCues: cues,
                      projDialect: dialect,
                      projBilingual: bilingual,
                      projDiarize: diarize,
                    });
                  } else {
                    showToast('تکایە سەرەتا فایلی ڤیدیۆکە هەڵبژێرەرەوە بۆ تەواوکردنی بەشە ماوەکان.');
                  }
                }}
                onAttachLocalVideo={(file) => {
                  const localUrl = URL.createObjectURL(file);
                  setMediaUrl(localUrl);
                  setIsAudioOnly(file.type.startsWith('audio/'));
                  if (projectId) {
                    saveProjectMedia(projectId, file).catch(() => {});
                  }
                }}
              />

              <CueEditor
                cues={cues}
                currentTime={currentTime}
                totalDuration={duration}
                canFillGaps={
                  !chunkProgress.active &&
                  (Boolean(youtubeId) ||
                    Boolean(cinemaProvider && cinemaMovieId) ||
                    Boolean(plexVodId) ||
                    Boolean(geminiFile))
                }
                onFillGaps={handleFillGaps}
                isFillingGaps={isFillingGaps}
                onSeek={(sec) => seekRequestRef.current?.(sec)}
                onUpdateCue={(id, patch) =>
                  setCues((prev) =>
                    normalizeCues(prev.map((c) => (c.id === id ? { ...c, ...patch } : c)))
                  )
                }
                onDeleteCue={(id) =>
                  setCues((prev) => prev.filter((c) => c.id !== id))
                }
                onAddCueAtCurrent={() => {
                  const start = Number(currentTime.toFixed(2));
                  const newCue: SubtitleCue = {
                    id: `manual-${Date.now()}`,
                    start,
                    end: Number((start + 3).toFixed(2)),
                    kurdish: 'ژێرنووسی نوێ',
                  };
                  setCues((prev) => normalizeCues([...prev, newCue]));
                }}
                onShiftAll={(delta) => {
                  setCues((prev) =>
                    normalizeCues(
                      prev.map((c) => ({
                        ...c,
                        start: Math.max(0, c.start + delta),
                        end: Math.max(0.4, c.end + delta),
                      }))
                    )
                  );
                }}
                onProofreadAll={handleProofreadAll}
                onTranslateAll={handleTranslateAll}
                isAiBusy={isAiBusy}
              />
            </div>
          )}
        </main>

        {/* Browser Burn-in Export Progress */}
        {videoExportPct !== null && (
          <div className="fixed bottom-4 left-4 z-50 w-72 rounded-xl border border-[#D99A26]/50 bg-[#13161D] p-3 shadow-2xl">
            <div className="flex items-center justify-between text-xs font-bold text-[#F3F5F8]">
              <span>تۆمارکردنی ڤیدیۆ بە ژێرنووسەوە...</span>
              <span className="font-mono tabular-nums text-[#D99A26]">
                {videoExportPct}%
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#242A36]">
              <div
                className="h-full bg-[#D99A26]"
                style={{ width: `${videoExportPct}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => exportAbortRef.current?.abort()}
              className="mt-2 text-[11px] font-semibold text-red-400 hover:underline"
            >
              هەڵوەشاندنەوە
            </button>
          </div>
        )}

        <OfflineIndicator />

        {/* Toast Notification */}
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border border-[#D99A26]/50 bg-[#13161D] px-4 py-2.5 text-xs font-semibold text-[#F3F5F8] shadow-xl">
            <CheckCircle2 className="h-4 w-4 text-[#D99A26]" />
            <span>{toast}</span>
          </div>
        )}

        <SavedVideosLibrary
          open={libraryOpen}
          onClose={() => setLibraryOpen(false)}
          projects={savedProjects}
          onOpenProject={handleOpenSavedProject}
          onDeleteProject={async (id) => {
            await removeSavedProject(id);
            setSavedProjects(await loadSavedProjects());
          }}
          onDownloadSrt={(p) =>
            triggerDownload(
              `${p.title.slice(0, 40)}.srt`,
              toSrt(p.cues, p.bilingual),
              'text/plain;charset=utf-8'
            )
          }
          onExportSubtitledVideo={handleExportProjectVideoFromGallery}
          exportingProjectId={galleryExportId}
          exportProgressPct={galleryExportPct}
        />

        <CinemaCatalogModal
          open={plexOpen}
          onClose={() => {
            setPlexOpen(false);
          }}
          onStartCinemaMovie={handleStartCinemaMovie}
        />
                    <button
        type="button"
        onClick={() => setMustafaOpen(true)}
        className="fixed bottom-5 left-5 z-40 flex items-center gap-2 rounded-full border border-sky-300/60 bg-gradient-to-r from-sky-500 via-indigo-500 to-purple-600 px-3.5 py-2.5 text-xs font-extrabold text-white shadow-xl shadow-indigo-500/40 transition hover:scale-105"
      >
        <svg viewBox="0 0 64 64" className="h-7 w-7 rounded-full border border-white/70 bg-sky-200 p-0.5 shadow-sm">
          <circle cx="32" cy="32" r="30" fill="#bae6fd" />
          <path d="M14 58c2-11 10-16 18-16s16 5 18 16" fill="#2563eb" />
          <circle cx="32" cy="27" r="13" fill="#fed7aa" />
          <path d="M19 24c0-9 6-14 13-14s13 5 13 14c-3-4-8-5-13-5s-10 1-13 5z" fill="#1e293b" />
          <circle cx="27" cy="26" r="1.8" fill="#0f172a" />
          <circle cx="37" cy="26" r="1.8" fill="#0f172a" />
          <path d="M27 32c2 3 8 3 10 0" stroke="#0f172a" strokeWidth="2.2" strokeLinecap="round" fill="none" />
        </svg>
        <span>مستەفا AI</span>
      </button>

      <MustafaChatModal
        open={mustafaOpen}
        onClose={() => setMustafaOpen(false)}
      />
    </div>
  </ErrorBoundary>
  );
}
