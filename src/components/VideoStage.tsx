import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  ExternalLink,
  EyeOff,
  FileVideo,
  Languages,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Smartphone,
  Users,
  Volume2,
} from 'lucide-react';
import type {
  ChunkProgress,
  Dialect,
  SubtitleCue,
  SubtitlePosition,
  YTPlayerInstance,
} from '../types';
import { useDubbing } from '../hooks/useDubbing';
import { findActiveSubtitleCue, formatClock, getSpeakerColor } from '../utils/subtitles';
import { isLocalFileContext } from '../utils/api';
import { Enhance4KCanvas } from './Enhance4KCanvas';

interface VideoStageProps {
  title: string;
  youtubeId?: string;
  mediaUrl?: string;
  poster?: string;
  plexWatchUrl?: string;
  isAudioOnly?: boolean;
  duration: number;
  dialect: Dialect;
  cues: SubtitleCue[];
  currentTime: number;
  onTimeUpdate: (sec: number) => void;
  onSeekRequestRef: React.MutableRefObject<((sec: number) => void) | null>;
  showBilingual: boolean;
  onToggleBilingual: () => void;
  showSpeakerColors: boolean;
  onToggleSpeakerColors: () => void;
  dubbingEnabled: boolean;
  onToggleDubbing: () => void;
  subtitleScale: number;
  onChangeScale: (scale: number) => void;
  subtitlePosition: SubtitlePosition;
  onChangePosition: (pos: SubtitlePosition) => void;
  blurMask: boolean;
  onToggleBlurMask: () => void;
  enhance4K: boolean;
  onToggleEnhance4K: () => void;
  chunkProgress: ChunkProgress;
  onStopChunking: () => void;
  onResumeChunking: () => void;
  onAttachLocalVideo: (file: File) => void;
}

export function VideoStage({
  title,
  youtubeId,
  mediaUrl,
  poster,
  plexWatchUrl,
  isAudioOnly,
  duration,
  dialect,
  cues,
  currentTime,
  onTimeUpdate,
  onSeekRequestRef,
  showBilingual,
  onToggleBilingual,
  showSpeakerColors,
  onToggleSpeakerColors,
  dubbingEnabled,
  onToggleDubbing,
  subtitleScale,
  onChangeScale,
  subtitlePosition,
  onChangePosition,
  blurMask,
  onToggleBlurMask,
  enhance4K,
  onToggleEnhance4K,
  chunkProgress,
  onStopChunking,
  onResumeChunking,
  onAttachLocalVideo,
}: VideoStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytHostRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const localPickerRef = useRef<HTMLInputElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [ytReady, setYtReady] = useState(false);
  const [ytErrorCode, setYtErrorCode] = useState<number | null>(null);
  const [useNoCookieIframe, setUseNoCookieIframe] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [splitCompare, setSplitCompare] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mobileLandscape, setMobileLandscape] = useState(false);
  const [effectiveDuration, setEffectiveDuration] = useState(duration);

  const {
    preparing: dubPreparing,
    speaking: dubSpeaking,
    dubError,
    unlockDubAudio,
  } = useDubbing({
    enabled: dubbingEnabled,
    isPlaying,
    currentTime,
    playbackRate,
    cues,
    dialect,
    videoRef,
    ytPlayerRef,
  });

  useEffect(() => {
    setEffectiveDuration(duration);
  }, [duration]);

  // Listen to fullscreen transitions
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Attach hls.js when playing full-movie .m3u8 streams (including proxied Tubi/Pluto/AsianCrush streams)
  const isHlsUrl = Boolean(
    mediaUrl &&
      (/\.m3u8/i.test(mediaUrl) ||
        mediaUrl.includes('/api/cinema/hls-proxy') ||
        mediaUrl.includes('/api/cinema/pluto/master/'))
  );
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!mediaUrl || isAudioOnly) {
      setIsBuffering(false);
      setPlaybackError(null);
      return;
    }
    setPlaybackError(null);
    setIsBuffering(true);

    if (!isHlsUrl || !videoEl) {
      if (videoEl) {
        videoEl.load();
        videoEl.play().catch(() => {});
      }
      return;
    }

    // Prefer hls.js on Chrome Desktop & Android (much more reliable than native HLS for proxied streams)
    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startFragPrefetch: true,
        maxBufferLength: 15,
        maxMaxBufferLength: 35,
        backBufferLength: 60,
        fragLoadingTimeOut: 15000,
        manifestLoadingTimeOut: 12000,
      });
      let mediaRecoveryCount = 0;
      let netRecoveryCount = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        videoEl.play().catch(() => {});
      });
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        setIsBuffering(false);
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRecoveryCount < 2) {
          netRecoveryCount++;
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryCount < 2) {
          mediaRecoveryCount++;
          hls.recoverMediaError();
        } else {
          setIsBuffering(false);
          setPlaybackError('نەتوانرا پەخشی ڤیدیۆکە بار بکرێت، دووبارە هەوڵبدەرەوە.');
        }
      });
      hls.loadSource(mediaUrl);
      hls.attachMedia(videoEl);
      return () => {
        hls.destroy();
      };
    }

    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = mediaUrl;
      videoEl.play().catch(() => {});
      return;
    }

    videoEl.src = mediaUrl;
    videoEl.play().catch(() => {});
  }, [mediaUrl, isHlsUrl, isAudioOnly, reloadTick]);

  // Initialize YouTube Player cleanly when youtubeId is active & no local media overrides it
  useEffect(() => {
    if (!youtubeId || mediaUrl) {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }
      setYtReady(false);
      setYtErrorCode(null);
      return;
    }

    const isHttp =
      window.location.protocol === 'http:' || window.location.protocol === 'https:';

    let cancelled = false;
    setYtErrorCode(null);
    setUseNoCookieIframe(false);

    const mountPlayer = () => {
      if (cancelled || !ytHostRef.current || !window.YT?.Player) return;
      try {
        if (ytPlayerRef.current) {
          ytPlayerRef.current.destroy();
          ytPlayerRef.current = null;
        }
        const playerVars: Record<string, string | number> = {
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          enablejsapi: 1,
        };
        if (isHttp) {
          playerVars.origin = window.location.origin;
        }
        ytPlayerRef.current = new window.YT.Player(ytHostRef.current, {
          videoId: youtubeId,
          playerVars,
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              setYtReady(true);
              const d = ev.target.getDuration?.();
              if (d && d > 0) setEffectiveDuration(d);
            },
            onStateChange: (ev) => {
              if (cancelled) return;
              setIsPlaying(ev.data === 1);
            },
            onError: (ev) => {
              if (cancelled) return;
              setYtErrorCode(ev.data);
            },
          },
        });
      } catch {
        setUseNoCookieIframe(true);
      }
    };

    if (window.YT?.Player) {
      mountPlayer();
    } else {
      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevReady?.();
        mountPlayer();
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.async = true;
        s.onerror = () => {
          if (!cancelled) setUseNoCookieIframe(true);
        };
        document.head.appendChild(s);
      }
    }

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }
    };
  }, [youtubeId, mediaUrl]);

  // High-frequency time sync for YouTube player
  useEffect(() => {
    if (!youtubeId || mediaUrl || !ytReady) return;
    const id = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p) return;
      try {
        const t = p.getCurrentTime();
        if (Number.isFinite(t)) onTimeUpdate(t);
        const d = p.getDuration();
        if (d && d > 0) setEffectiveDuration(d);
      } catch {
        // ignore
      }
    }, 140);
    return () => window.clearInterval(id);
  }, [youtubeId, mediaUrl, ytReady, onTimeUpdate]);

  // Expose seek handler to CueEditor
  useEffect(() => {
    onSeekRequestRef.current = (sec: number) => {
      if (dubbingEnabled) unlockDubAudio();
      const target = Math.max(0, sec);
      if (mediaUrl && videoRef.current) {
        videoRef.current.currentTime = target;
        videoRef.current.play().catch(() => {});
      } else if (ytPlayerRef.current && ytReady) {
        ytPlayerRef.current.seekTo(target, true);
        ytPlayerRef.current.playVideo();
        setIsPlaying(true);
      }
      onTimeUpdate(target);
    };
  }, [mediaUrl, ytReady, onSeekRequestRef, onTimeUpdate, dubbingEnabled, unlockDubAudio]);

  const activeCue = useMemo(
    () => findActiveSubtitleCue(cues, currentTime),
    [cues, currentTime]
  );

  const togglePlay = () => {
    if (dubbingEnabled) unlockDubAudio();
    if (mediaUrl && videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
      return;
    }
    if (ytPlayerRef.current && ytReady) {
      const st = ytPlayerRef.current.getPlayerState();
      if (st === 1) {
        ytPlayerRef.current.pauseVideo();
        setIsPlaying(false);
      } else {
        ytPlayerRef.current.playVideo();
        setIsPlaying(true);
      }
    }
  };

  const seekBy = (delta: number) => {
    onSeekRequestRef.current?.(currentTime + delta);
  };

  const cycleRate = () => {
    const rates = [0.75, 1, 1.25, 1.5];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
    ytPlayerRef.current?.setPlaybackRate?.(next);
  };

  const toggleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {
        setMobileLandscape((v) => !v);
      });
    } else {
      setMobileLandscape((v) => !v);
    }
  };

  const posClass =
    subtitlePosition === 'top'
      ? 'top-[7%]'
      : subtitlePosition === 'middle'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-[9%]';

  const progressPct =
    chunkProgress.totalDuration > 0
      ? Math.min(
          100,
          Math.round((chunkProgress.completedUntilSec / chunkProgress.totalDuration) * 100)
        )
      : 0;

  return (
    <div className="flex flex-col gap-3">
      {/* 2-Minute Chunk Progress Bar */}
      {(chunkProgress.active ||
        (chunkProgress.completedUntilSec > 0 &&
          chunkProgress.completedUntilSec < chunkProgress.totalDuration - 2) ||
        chunkProgress.error) && (
        <div className="rounded-xl border border-[#242A36] bg-[#13161D] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#F3F5F8]">
              <span>
                {chunkProgress.active
                  ? chunkProgress.statusText
                  : chunkProgress.error
                    ? chunkProgress.error
                    : `ژێرنووس هەتا ${formatClock(
                        chunkProgress.completedUntilSec
                      )} لە کۆی ${formatClock(chunkProgress.totalDuration)} ئامادەیە`}
              </span>
              {chunkProgress.methodText && (
                <span className="font-mono text-[11px] text-[#9BA3B4]">
                  ({chunkProgress.methodText})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono tabular-nums text-[#D99A26]">
                {progressPct}%
              </span>
              {chunkProgress.active ? (
                <button
                  type="button"
                  onClick={onStopChunking}
                  className="rounded-lg border border-[#323A4A] bg-[#1C212C] px-2.5 py-1 text-xs font-medium text-[#F3F5F8] hover:border-[#D99A26]"
                >
                  وەستاندن
                </button>
              ) : (
                chunkProgress.completedUntilSec < chunkProgress.totalDuration - 2 && (
                  <button
                    type="button"
                    onClick={onResumeChunking}
                    className="rounded-lg bg-[#D99A26] px-3 py-1 text-xs font-bold text-[#0B0D11] hover:bg-[#E7AA36]"
                  >
                    تەواوکردنی بەشی دواتر
                  </button>
                )
              )}
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1E2430]">
            {chunkProgress.active && progressPct === 0 ? (
              <div className="h-full w-1/3 animate-pulse rounded-full bg-[#D99A26]" />
            ) : (
              <div
                className="h-full rounded-full bg-[#D99A26] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            )}
          </div>
        </div>
      )}

      {/* Video Stage */}
      <div
        ref={stageRef}
        className={`video-cq relative w-full overflow-hidden rounded-2xl border border-[#242A36] bg-black ${
          mobileLandscape ? 'mobile-landscape-stage' : 'aspect-video'
        }`}
      >
        {/* Local Media */}
        {mediaUrl ? (
          isAudioOnly ? (
            <div className="flex h-full w-full flex-col items-center justify-center bg-[#0F1218] p-6">
              <p className="mb-4 text-sm font-semibold text-[#D99A26]">{title}</p>
              <audio
                ref={videoRef as React.RefObject<HTMLAudioElement>}
                src={mediaUrl}
                controls
                onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) =>
                  setEffectiveDuration(e.currentTarget.duration || duration)
                }
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                className="w-full max-w-md"
              />
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                src={isHlsUrl ? undefined : mediaUrl}
                poster={poster}
                autoPlay
                preload="auto"
                playsInline
                onClick={togglePlay}
                onLoadStart={() => setIsBuffering(true)}
                onWaiting={() => setIsBuffering(true)}
                onCanPlay={() => {
                  setIsBuffering(false);
                  setPlaybackError(null);
                }}
                onPlaying={() => {
                  setIsBuffering(false);
                  setPlaybackError(null);
                  setIsPlaying(true);
                }}
                onTimeUpdate={(e) => {
                  setIsBuffering(false);
                  onTimeUpdate(e.currentTarget.currentTime);
                }}
                onLoadedMetadata={(e) =>
                  setEffectiveDuration(e.currentTarget.duration || duration)
                }
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onError={() => {
                  if (!isHlsUrl) {
                    setIsBuffering(false);
                    setPlaybackError('نەتوانرا فلیمەکە لێ بدرێت، دووبارە هەوڵبدەرەوە.');
                  }
                }}
                className="h-full w-full cursor-pointer object-contain"
              />
              {isBuffering && !playbackError && (
                <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/45 backdrop-blur-[2px]">
                  <Loader2 className="h-8 w-8 animate-spin text-[#D99A26]" />
                  <span className="text-xs font-bold text-[#F5C156]">
                    کردنەوەی فلیمەکە...
                  </span>
                </div>
              )}
              {playbackError && (
                <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/80 p-4 text-center">
                  <AlertCircle className="h-8 w-8 text-[#D99A26]" />
                  <p className="text-xs font-semibold text-[#F3F5F8]">{playbackError}</p>
                  <button
                    type="button"
                    onClick={() => setReloadTick((n) => n + 1)}
                    className="rounded-xl bg-[#D99A26] px-4 py-2 text-xs font-extrabold text-[#0B0D11]"
                  >
                    دووبارە هەوڵدانەوە
                  </button>
                </div>
              )}
              <Enhance4KCanvas
                videoRef={videoRef}
                active={enhance4K}
                splitCompare={splitCompare}
              />
            </>
          )
        ) : youtubeId ? (
          <div className="relative h-full w-full">
            {!useNoCookieIframe ? (
              <div ref={ytHostRef} className="h-full w-full" />
            ) : (
              <iframe
                title={title}
                src={`https://www.youtube-nocookie.com/embed/${youtubeId}?rel=0&playsinline=1`}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
                className="h-full w-full border-0"
              />
            )}

            {/* Helpful fallback banner if YouTube embed hits Error 100/101/150/153 or local file:// origin restriction */}
            {(ytErrorCode !== null || isLocalFileContext()) && (
              <div className="absolute inset-x-3 top-3 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D99A26]/40 bg-[#0B0D11]/92 px-3 py-2 text-xs backdrop-blur-md">
                <div className="flex items-center gap-2 text-[#F3F5F8]">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[#D99A26]" />
                  <span>
                    {ytErrorCode
                      ? `یوتیوب پەخشکردنی ناوخۆیی قەدەغە کرد (کۆدی ${ytErrorCode}).`
                      : 'لە فایلی HTML ی ناوخۆییدا هەندێک ڤیدیۆی یوتیوب پێویستیان بە کردنەوەی ڕاستەوخۆ هەیە.'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setYtErrorCode(null);
                      setUseNoCookieIframe((v) => !v);
                    }}
                    className="rounded-lg border border-[#323A4A] bg-[#1C212C] px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#D99A26]"
                  >
                    شێوازی جێگرەوەی Embed
                  </button>
                  <a
                    href={`https://www.youtube.com/watch?v=${youtubeId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-[#D99A26] px-2.5 py-1 text-[11px] font-bold text-[#0B0D11]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    کردنەوە لە یوتیوب
                  </a>
                  <button
                    type="button"
                    onClick={() => localPickerRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#323A4A] bg-[#1C212C] px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#D99A26]"
                  >
                    <FileVideo className="h-3 w-3" />
                    فایلی ناوخۆیی
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="relative flex h-full w-full flex-col items-center justify-center gap-3 bg-[#0F1218] p-6 text-center">
            {poster && (
              <img
                src={poster}
                alt={title}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 blur-sm"
              />
            )}
            <div className="relative z-10 flex flex-col items-center gap-3">
              <FileVideo className="h-10 w-10 text-[#D99A26]" />
              <p className="max-w-md text-sm text-[#E2E8F0]">
                {plexWatchUrl
                  ? 'ژێرنووسی کوردی فلیمەکە لێرە دروست دەکرێت و دەتوانیت بە SRT دایبەزێنیت، یان فایلی فلیمەکە هەڵبژێریت.'
                  : 'بۆ بینینی ڤیدیۆ لەگەڵ ئەم ژێرنووسانەدا فایلی ڤیدیۆکە هەڵبژێرە'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => localPickerRef.current?.click()}
                  className="min-h-[44px] rounded-xl bg-[#D99A26] px-4 py-2 text-sm font-bold text-[#0B0D11]"
                >
                  هەڵبژاردنی ڤیدیۆ لە ئامێرەکەت
                </button>
                {plexWatchUrl && (
                  <a
                    href={plexWatchUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#323A4A] bg-[#13161D]/90 px-4 py-2 text-sm font-bold text-[#F3F5F8] hover:border-[#D99A26]"
                  >
                    <ExternalLink className="h-4 w-4 text-[#D99A26]" />
                    کردنەوە لە وێبسایت
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        <input
          ref={localPickerRef}
          type="file"
          accept="video/*,audio/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAttachLocalVideo(f);
          }}
        />

        {/* Optional blur mask to cover burned-in English/foreign subtitles */}
        {blurMask && (
          <div className="pointer-events-none absolute inset-x-[10%] bottom-[4%] z-10 h-[14%] rounded-xl bg-black/45 backdrop-blur-md" />
        )}

        {/* Live Kurdish Subtitle Overlay */}
        {activeCue && (
          <div
            className={`pointer-events-none absolute inset-x-[4%] z-20 flex flex-col items-center text-center ${posClass}`}
          >
            <div
              className="max-w-[92%] px-3 py-1"
              style={{
                fontSize: `clamp(13px, ${(2.4 * subtitleScale).toFixed(2)}cqw, ${Math.round(
                  34 * subtitleScale
                )}px)`,
                textShadow:
                  '0 2px 4px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85), -1px -1px 0 rgba(0,0,0,0.92), 1px -1px 0 rgba(0,0,0,0.92), -1px 1px 0 rgba(0,0,0,0.92), 1px 1px 0 rgba(0,0,0,0.92)',
              }}
            >
              {showSpeakerColors && activeCue.speaker && (
                <div
                  className="mb-0.5 text-[0.72em] font-bold"
                  style={{ color: getSpeakerColor(activeCue.speaker) }}
                >
                  {activeCue.speaker}
                </div>
              )}
              <div className="font-bold leading-[1.48] text-[#FDE047]">
                {activeCue.kurdish}
              </div>
              {showBilingual && activeCue.original && (
                <div
                  dir="ltr"
                  className="mt-1 text-[0.75em] font-medium leading-snug text-[#E2E8F0]"
                >
                  {activeCue.original}
                </div>
              )}
            </div>
          </div>
        )}

        {mobileLandscape && (
          <button
            type="button"
            onClick={() => setMobileLandscape(false)}
            className="absolute left-3 top-3 z-40 rounded-lg bg-black/75 px-3 py-1.5 text-xs font-bold text-white"
          >
            داخستن
          </button>
        )}
      </div>

      {/* Stage Controls Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#242A36] bg-[#13161D] p-2.5">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'وەستان' : 'لێدان'}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-[#D99A26] px-3 text-sm font-bold text-[#0B0D11] transition hover:bg-[#E7AA36]"
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={() => seekBy(-5)}
          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#2A3140] bg-[#181C25] px-2.5 text-xs font-medium text-[#E2E8F0] hover:border-[#D99A26]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          5s
        </button>
        <button
          type="button"
          onClick={() => seekBy(5)}
          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#2A3140] bg-[#181C25] px-2.5 text-xs font-medium text-[#E2E8F0] hover:border-[#D99A26]"
        >
          <RotateCw className="h-3.5 w-3.5" />
          5s
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(1, effectiveDuration)}
          step={0.2}
          value={Math.min(effectiveDuration || 1, currentTime)}
          onChange={(e) => onSeekRequestRef.current?.(Number(e.target.value))}
          className="min-w-[120px] flex-1 accent-[#D99A26] cursor-pointer"
        />

        <span
          dir="ltr"
          className="font-mono text-xs tabular-nums text-[#9BA3B4] px-1"
        >
          {formatClock(currentTime)} / {formatClock(effectiveDuration)}
        </span>

        <button
          type="button"
          onClick={cycleRate}
          className="min-h-[44px] rounded-lg border border-[#2A3140] bg-[#181C25] px-2.5 font-mono text-xs tabular-nums text-[#E2E8F0] hover:border-[#D99A26]"
        >
          {playbackRate}x
        </button>

        <button
          type="button"
          onClick={onToggleBilingual}
          title="پیشاندانی دوو زمانە"
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
            showBilingual
              ? 'border-[#D99A26] bg-[#D99A26]/15 text-[#F5C156]'
              : 'border-[#2A3140] bg-[#181C25] text-[#9BA3B4]'
          }`}
        >
          <Languages className="h-3.5 w-3.5" />
          دوو زمانە
        </button>

        <button
          type="button"
          onClick={onToggleSpeakerColors}
          title="ڕەنگ و ناوی کارەکتەرەکان"
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
            showSpeakerColors
              ? 'border-[#D99A26] bg-[#D99A26]/15 text-[#F5C156]'
              : 'border-[#2A3140] bg-[#181C25] text-[#9BA3B4]'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          کارەکتەر
        </button>

        <button
          type="button"
          onClick={() => {
            if (!dubbingEnabled) unlockDubAudio();
            onToggleDubbing();
          }}
          title="دۆبلاژی دەنگی کوردی بە ژیری دەستکرد"
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition ${
            dubbingEnabled
              ? 'border-[#D99A26] bg-[#D99A26] text-[#0B0D11]'
              : 'border-[#2A3140] bg-[#181C25] text-[#E2E8F0] hover:border-[#D99A26]'
          }`}
        >
          {dubbingEnabled && dubPreparing && !dubSpeaking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Volume2 className={`h-3.5 w-3.5 ${dubSpeaking ? 'animate-pulse' : ''}`} />
          )}
          دۆبلاژ AI
        </button>

        <button
          type="button"
          onClick={onToggleBlurMask}
          title="داپۆشینی ژێرنووسی پێشووی سەر ڤیدیۆ"
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
            blurMask
              ? 'border-[#D99A26] bg-[#D99A26]/15 text-[#F5C156]'
              : 'border-[#2A3140] bg-[#181C25] text-[#9BA3B4]'
          }`}
        >
          <EyeOff className="h-3.5 w-3.5" />
          داپۆشین
        </button>

        {mediaUrl && !isAudioOnly && (
          <>
            <button
              type="button"
              onClick={onToggleEnhance4K}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
                enhance4K
                  ? 'border-[#D99A26] bg-[#D99A26]/15 text-[#F5C156]'
                  : 'border-[#2A3140] bg-[#181C25] text-[#9BA3B4]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              4K AI
            </button>
            {enhance4K && (
              <button
                type="button"
                onClick={() => setSplitCompare((v) => !v)}
                className={`inline-flex min-h-[44px] items-center gap-1 rounded-lg border px-2.5 text-xs ${
                  splitCompare
                    ? 'border-[#D99A26] text-[#F5C156]'
                    : 'border-[#2A3140] text-[#9BA3B4]'
                }`}
              >
                بەراورد
              </button>
            )}
          </>
        )}

        <div className="flex items-center gap-1 rounded-lg border border-[#2A3140] bg-[#181C25] px-1.5">
          <button
            type="button"
            onClick={() => onChangeScale(Math.max(0.7, Number((subtitleScale - 0.1).toFixed(1))))}
            className="min-h-[40px] px-2 text-xs font-bold text-[#E2E8F0] hover:text-[#D99A26]"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => onChangeScale(Math.min(1.8, Number((subtitleScale + 0.1).toFixed(1))))}
            className="min-h-[40px] px-2 text-xs font-bold text-[#E2E8F0] hover:text-[#D99A26]"
          >
            A+
          </button>
          <button
            type="button"
            onClick={() => {
              const order: SubtitlePosition[] = ['bottom', 'middle', 'top'];
              onChangePosition(order[(order.indexOf(subtitlePosition) + 1) % order.length]);
            }}
            title="شوێنی ژێرنووس"
            className="min-h-[40px] px-2 text-xs text-[#9BA3B4] hover:text-white"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setMobileLandscape((v) => !v)}
          title="سوڕاندنی مۆبایل"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#2A3140] bg-[#181C25] text-[#E2E8F0] hover:border-[#D99A26] md:hidden"
        >
          <Smartphone className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={toggleFullscreen}
          title="شاشەی تەواو"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#2A3140] bg-[#181C25] text-[#E2E8F0] hover:border-[#D99A26]"
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" />
          ) : (
            <Maximize2 className="h-4 w-4" />
          )}
        </button>
      </div>

      {dubbingEnabled && dubError && (
        <div className="flex items-center gap-2 rounded-xl border border-[#D99A26]/40 bg-[#13161D] px-3 py-2 text-xs text-[#F5C156]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{dubError}</span>
        </div>
      )}
    </div>
  );
}
