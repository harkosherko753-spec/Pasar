import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dialect, SubtitleCue, YTPlayerInstance } from '../types';
import { apiFetchJson } from '../utils/api';

interface DubCacheEntry {
  url: string;
  duration: number;
  signature: string;
}

interface QueuedDubItem {
  key: string;
  cue: SubtitleCue;
  sig: string;
  entry: DubCacheEntry;
  nextCueStart: number | null;
}

interface RetryState {
  attempts: number;
  nextAt: number;
}

interface VocalCancelerGraph {
  ctx: AudioContext;
  dryGain: GainNode;
  sideGain: GainNode;
  bassGain: GainNode;
}

// A DOM <video> can only be wrapped by createMediaElementSource once per element lifetime
const mediaGraphMap = new WeakMap<HTMLMediaElement, VocalCancelerGraph>();

const MAX_CLIENT_CACHE = 260;
const LOOKAHEAD_CUES = 24;
const MICRO_BATCH_SIZE = 2; // 2 cues per call prevents head-of-line blocking behind a slow line
const MAX_CONCURRENT_BATCHES = 3; // Up to 6 cues synthesizing in parallel (~2s turnaround)
const MAX_RETRY_ATTEMPTS = 3;
const MAX_QUEUED_ITEMS = 4;

// Tiny silent 44-byte WAV used once inside a user gesture to unlock mobile HTMLAudioElement
const SILENT_UNLOCK_WAV =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function isSameOriginPlayable(el: HTMLMediaElement): boolean {
  const src = el.currentSrc || el.getAttribute('src') || '';
  if (!src) return false;
  if (src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('/')) {
    return true;
  }
  try {
    return new URL(src, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function getOrCreateVocalGraph(
  videoEl: HTMLMediaElement | null,
  allowCreate: boolean
): VocalCancelerGraph | null {
  if (!videoEl) return null;
  const existing = mediaGraphMap.get(videoEl);
  if (existing) {
    if (existing.ctx.state === 'suspended') {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  if (!allowCreate || typeof AudioContext === 'undefined' || !isSameOriginPlayable(videoEl)) {
    return null;
  }
  try {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(videoEl);

    // Dry path: 100% original audio when dubbing is OFF; 0% center dialogue when dubbing is ON
    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;
    src.connect(dryGain);
    dryGain.connect(ctx.destination);

    // Side (L - R) path: cancels center-panned original actors while keeping stereo music & SFX
    const splitter = ctx.createChannelSplitter(2);
    src.connect(splitter);
    const gainL = ctx.createGain();
    gainL.gain.value = 0.5;
    const gainR = ctx.createGain();
    gainR.gain.value = -0.5;
    splitter.connect(gainL, 0);
    splitter.connect(gainR, 1);

    const sideHighpass = ctx.createBiquadFilter();
    sideHighpass.type = 'highpass';
    sideHighpass.frequency.value = 140;
    sideHighpass.Q.value = 0.7;

    const sideGain = ctx.createGain();
    sideGain.gain.value = 0;

    gainL.connect(sideHighpass);
    gainR.connect(sideHighpass);
    sideHighpass.connect(sideGain);
    sideGain.connect(ctx.destination);

    // Sub-bass (< 150 Hz) path: keeps movie bass/explosions while filtering out human speech formants
    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.value = 150;
    bassFilter.Q.value = 0.7;

    const bassGain = ctx.createGain();
    bassGain.gain.value = 0;

    src.connect(bassFilter);
    bassFilter.connect(bassGain);
    bassGain.connect(ctx.destination);

    void ctx.resume().catch(() => {});
    const graph: VocalCancelerGraph = { ctx, dryGain, sideGain, bassGain };
    mediaGraphMap.set(videoEl, graph);
    return graph;
  } catch {
    return null;
  }
}

function makeCueSignature(cue: SubtitleCue, dialect: Dialect): string {
  return `${dialect}::${(cue.speaker || '').trim()}::${cue.kurdish.trim()}`;
}

function isSpeakableCue(cue: SubtitleCue): boolean {
  const cleaned = cue.kurdish
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[♪♫★☆]+/g, ' ')
    .trim();
  return Boolean(cleaned && !/^[-–—.,!?؟،\s]+$/.test(cleaned));
}

function decodeBase64ToWavEntry(base64: string, signature: string): DubCacheEntry | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    let byteRate = 48000;
    if (bytes.length > 44 && bytes[0] === 0x52 && bytes[1] === 0x49) {
      const view = new DataView(bytes.buffer);
      const headerRate = view.getUint32(28, true);
      if (headerRate >= 8000 && headerRate <= 384000) {
        byteRate = headerRate;
      }
    }
    const payloadBytes = Math.max(0, bytes.length - 44);
    if (payloadBytes < 400) return null;
    const duration = Math.max(0.35, payloadBytes / byteRate);
    const blob = new Blob([bytes], { type: 'audio/wav' });
    return {
      url: URL.createObjectURL(blob),
      duration,
      signature,
    };
  } catch {
    return null;
  }
}

function enablePitchPreservation(a: HTMLAudioElement) {
  const extended = a as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  extended.preservesPitch = true;
  extended.mozPreservesPitch = true;
  extended.webkitPreservesPitch = true;
}

export function useDubbing(params: {
  enabled: boolean;
  isPlaying: boolean;
  currentTime: number;
  playbackRate: number;
  cues: SubtitleCue[];
  dialect: Dialect;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  ytPlayerRef: React.RefObject<YTPlayerInstance | null>;
}) {
  const {
    enabled,
    isPlaying,
    currentTime,
    playbackRate,
    cues,
    dialect,
    videoRef,
    ytPlayerRef,
  } = params;

  const [preparing, setPreparing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [dubError, setDubError] = useState<string | null>(null);

  // Live mirrors so timers & audio event handlers never read stale React closures
  const enabledRef = useRef(enabled);
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTime);
  const playbackRateRef = useRef(playbackRate);
  const cuesRef = useRef(cues);
  const dialectRef = useRef(dialect);

  enabledRef.current = enabled;
  isPlayingRef.current = isPlaying;
  currentTimeRef.current = currentTime;
  playbackRateRef.current = playbackRate;
  cuesRef.current = cues;
  dialectRef.current = dialect;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unlockedRef = useRef(false);
  const cacheRef = useRef<Map<string, DubCacheEntry>>(new Map());
  const inflightRef = useRef<Set<string>>(new Set());
  const retryMapRef = useRef<Map<string, RetryState>>(new Map());
  const activeWorkersRef = useRef(0);

  // Seamless FIFO playback queue — guarantees an active sentence is NEVER cut off mid-word
  const queueRef = useRef<QueuedDubItem[]>([]);
  const handledKeysRef = useRef<Set<string>>(new Set());
  const isAudioBusyRef = useRef(false);
  const playingKeyRef = useRef<string | null>(null);
  const pausedMidCueRef = useRef(false);

  const lastTimeRef = useRef<number>(currentTime);
  const restoreTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const epochRef = useRef(0);
  const desiredMixRef = useRef<{ dubActive: boolean; actorSpeaking: boolean }>({
    dubActive: false,
    actorSpeaking: false,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const getAudioEl = useCallback(() => {
    if (!audioRef.current && typeof Audio !== 'undefined') {
      const a = new Audio();
      a.preload = 'auto';
      enablePitchPreservation(a);
      audioRef.current = a;
    }
    return audioRef.current;
  }, []);

  const getLiveVideoTime = useCallback((): number => {
    const vid = videoRef.current;
    if (vid && Number.isFinite(vid.currentTime) && (vid.readyState > 0 || vid.currentTime > 0)) {
      return vid.currentTime;
    }
    try {
      const t = ytPlayerRef.current?.getCurrentTime?.();
      if (typeof t === 'number' && Number.isFinite(t)) {
        return t;
      }
    } catch {
      // ignore
    }
    return currentTimeRef.current;
  }, [videoRef, ytPlayerRef]);

  // Removes original center-channel movie speakers while keeping subtle music/SFX when dubbing is active
  const applyOriginalAudioMix = useCallback(
    (dubActive: boolean, actorSpeaking: boolean) => {
      desiredMixRef.current = { dubActive, actorSpeaking };
      if (restoreTimerRef.current) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }

      const vid = videoRef.current;
      const graph = getOrCreateVocalGraph(vid, false);

      if (graph) {
        const now = graph.ctx.currentTime;
        if (!dubActive) {
          graph.dryGain.gain.setTargetAtTime(1, now, 0.06);
          graph.sideGain.gain.setTargetAtTime(0, now, 0.06);
          graph.bassGain.gain.setTargetAtTime(0, now, 0.06);
          if (vid) vid.volume = 1;
        } else {
          // Kill 100% of center dialogue (dryGain = 0) and leave only soft stereo music/sub-bass bed
          graph.dryGain.gain.setTargetAtTime(0, now, 0.04);
          graph.sideGain.gain.setTargetAtTime(actorSpeaking ? 0.14 : 0.34, now, 0.1);
          graph.bassGain.gain.setTargetAtTime(actorSpeaking ? 0.12 : 0.24, now, 0.1);
          if (vid) {
            vid.volume = graph.ctx.state === 'running' ? 1 : actorSpeaking ? 0 : 0.05;
          }
        }
      } else if (vid) {
        vid.volume = !dubActive ? 1 : actorSpeaking ? 0 : 0.05;
      }

      try {
        ytPlayerRef.current?.setVolume?.(!dubActive ? 100 : actorSpeaking ? 0 : 5);
      } catch {
        // ignore
      }
    },
    [videoRef, ytPlayerRef]
  );

  const stopPlaybackAndClearQueue = useCallback(
    (keepHandled: boolean) => {
      if (restoreTimerRef.current) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      queueRef.current = [];
      if (!keepHandled) {
        handledKeysRef.current.clear();
      }
      isAudioBusyRef.current = false;
      playingKeyRef.current = null;
      pausedMidCueRef.current = false;

      const a = audioRef.current;
      if (a) {
        a.onended = null;
        a.onerror = null;
        if (!a.paused) {
          a.pause();
        }
      }
      if (isMountedRef.current) {
        setSpeaking(false);
      }
    },
    []
  );

  const putCacheEntry = useCallback((sig: string, entry: DubCacheEntry) => {
    const map = cacheRef.current;
    const old = map.get(sig);
    if (old && old.url !== entry.url) {
      URL.revokeObjectURL(old.url);
    }
    map.delete(sig);
    while (map.size >= MAX_CLIENT_CACHE) {
      const oldestKey = map.keys().next().value;
      if (!oldestKey) break;
      const ev = map.get(oldestKey);
      // Never revoke the URL currently playing
      if (ev && audioRef.current?.src === ev.url) {
        map.delete(oldestKey);
        map.set(oldestKey, ev);
        break;
      }
      if (ev) URL.revokeObjectURL(ev.url);
      map.delete(oldestKey);
    }
    map.set(sig, entry);
  }, []);

  const drainRef = useRef<() => void>(() => {});
  const prefetchRef = useRef<() => void>(() => {});

  const playNextFromQueue = useCallback(() => {
    if (!enabledRef.current || !isPlayingRef.current || isAudioBusyRef.current) return;

    const a = getAudioEl();
    if (!a) return;

    const nowTime = getLiveVideoTime();

    while (queueRef.current.length > 0) {
      const item = queueRef.current[0];

      // Drop an unstarted line only if it is very old AND a fresher line is already waiting behind it
      if (nowTime - item.cue.end > 3.6 && queueRef.current.length > 1) {
        queueRef.current.shift();
        continue;
      }

      queueRef.current.shift();

      const freshEntry = cacheRef.current.get(item.sig) ?? item.entry;
      if (!freshEntry?.url) continue;

      // Touch LRU position
      cacheRef.current.delete(item.sig);
      cacheRef.current.set(item.sig, freshEntry);

      // Compute natural catch-up rate with pitch preservation so voices finish cleanly & stay in sync
      const cueRemaining = Math.max(0.7, item.cue.end - nowTime);
      const slotUntilNext =
        item.nextCueStart !== null
          ? Math.max(0.65, item.nextCueStart - nowTime - 0.04)
          : cueRemaining + 1.0;

      const targetWindow =
        queueRef.current.length > 0
          ? Math.min(cueRemaining, slotUntilNext)
          : Math.min(Math.max(cueRemaining + 0.55, 1.1), slotUntilNext + 0.45);

      const desiredRate = (freshEntry.duration / Math.max(0.75, targetWindow)) * playbackRateRef.current;
      const backlogBoost = queueRef.current.length >= 2 ? 1.08 : 1.0;
      const fittedRate = Math.min(1.42, Math.max(0.98, desiredRate * backlogBoost));

      if (restoreTimerRef.current) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }

      isAudioBusyRef.current = true;
      playingKeyRef.current = item.key;
      pausedMidCueRef.current = false;

      a.onended = () => {
        if (playingKeyRef.current !== item.key) return;
        isAudioBusyRef.current = false;
        playingKeyRef.current = null;
        pausedMidCueRef.current = false;

        // Immediately chain the next ready line with zero gap
        drainRef.current();

        if (!isAudioBusyRef.current && queueRef.current.length === 0) {
          if (isMountedRef.current) setSpeaking(false);
          if (enabledRef.current) {
            restoreTimerRef.current = window.setTimeout(() => {
              if (!isAudioBusyRef.current && queueRef.current.length === 0) {
                applyOriginalAudioMix(enabledRef.current, false);
              }
            }, 550);
          }
        }
      };

      a.onerror = () => {
        if (playingKeyRef.current !== item.key) return;
        isAudioBusyRef.current = false;
        playingKeyRef.current = null;
        pausedMidCueRef.current = false;
        drainRef.current();
        if (!isAudioBusyRef.current && queueRef.current.length === 0) {
          if (isMountedRef.current) setSpeaking(false);
          applyOriginalAudioMix(enabledRef.current, false);
        }
      };

      a.src = freshEntry.url;
      a.volume = 1;
      a.playbackRate = fittedRate;
      enablePitchPreservation(a);
      applyOriginalAudioMix(true, true);
      if (isMountedRef.current) setSpeaking(true);

      void a
        .play()
        .then(() => {
          unlockedRef.current = true;
        })
        .catch(() => {
          if (playingKeyRef.current === item.key) {
            isAudioBusyRef.current = false;
            playingKeyRef.current = null;
            pausedMidCueRef.current = false;
            if (isMountedRef.current) setSpeaking(false);
            applyOriginalAudioMix(enabledRef.current, false);
          }
        });

      return;
    }
  }, [getAudioEl, getLiveVideoTime, applyOriginalAudioMix]);

  const drainAndSchedule = useCallback(() => {
    if (!enabledRef.current || !isPlayingRef.current) return;

    const nowTime = getLiveVideoTime();
    const prevTime = lastTimeRef.current;
    lastTimeRef.current = nowTime;

    // Only treat real jumps as user seeks (ignore minor 1–2s mobile frame hiccups)
    const delta = nowTime - prevTime;
    if (delta < -0.55 || delta > 2.8) {
      stopPlaybackAndClearQueue(false);
      applyOriginalAudioMix(true, false);
      prefetchRef.current();
    }

    const list = cuesRef.current;
    const activeDialect = dialectRef.current;

    for (let i = 0; i < list.length; i++) {
      const cue = list[i];
      // Since cues are sorted chronologically, stop scanning once well past nowTime
      if (cue.start > nowTime + 0.16) break;
      if (!isSpeakableCue(cue)) continue;

      const sig = makeCueSignature(cue, activeDialect);
      const key = `${cue.id}::${sig}`;
      if (handledKeysRef.current.has(key)) continue;

      // Drop cues that are already far in the past (e.g. before dubbing was toggled on)
      if (nowTime > cue.end + 1.8) {
        handledKeysRef.current.add(key);
        continue;
      }

      const entry = cacheRef.current.get(sig);
      if (!entry) {
        // Not synthesized yet — leave unmarked so it plays as soon as the 2-cue batch lands
        continue;
      }

      handledKeysRef.current.add(key);

      let nextCueStart: number | null = null;
      for (let j = i + 1; j < list.length; j++) {
        if (isSpeakableCue(list[j])) {
          nextCueStart = list[j].start;
          break;
        }
      }

      queueRef.current.push({ key, cue, sig, entry, nextCueStart });
      if (queueRef.current.length > 1) {
        queueRef.current.sort((x, y) => x.cue.start - y.cue.start);
      }
      while (queueRef.current.length > MAX_QUEUED_ITEMS) {
        queueRef.current.shift();
      }
    }

    if (!isAudioBusyRef.current && queueRef.current.length > 0) {
      playNextFromQueue();
    }
  }, [getLiveVideoTime, stopPlaybackAndClearQueue, applyOriginalAudioMix, playNextFromQueue]);

  drainRef.current = drainAndSchedule;

  const kickPrefetch = useCallback(() => {
    if (!enabledRef.current || !isMountedRef.current) return;
    const list = cuesRef.current;
    if (list.length === 0) return;

    const activeDialect = dialectRef.current;
    const nowTime = getLiveVideoTime();
    const nowMs = Date.now();

    const upcoming = list
      .filter((c) => c.end >= Math.max(0, nowTime - 1.0) && isSpeakableCue(c))
      .slice(0, LOOKAHEAD_CUES);

    const needed: SubtitleCue[] = [];
    const pickedSigs = new Set<string>();

    for (const c of upcoming) {
      const sig = makeCueSignature(c, activeDialect);
      if (pickedSigs.has(sig)) continue;
      if (cacheRef.current.has(sig)) continue;
      if (inflightRef.current.has(sig)) continue;
      const retry = retryMapRef.current.get(sig);
      if (retry && (retry.attempts >= MAX_RETRY_ATTEMPTS || nowMs < retry.nextAt)) {
        continue;
      }
      pickedSigs.add(sig);
      needed.push(c);
    }

    while (activeWorkersRef.current < MAX_CONCURRENT_BATCHES && needed.length > 0) {
      const batch = needed.splice(0, MICRO_BATCH_SIZE);
      const batchEpoch = epochRef.current;

      for (const c of batch) {
        inflightRef.current.add(makeCueSignature(c, activeDialect));
      }

      activeWorkersRef.current += 1;
      setPreparing(true);

      apiFetchJson<{
        items: Array<{ id: string; audioBase64?: string; mimeType?: string }>;
      }>('/api/dub-batch', {
        method: 'POST',
        body: JSON.stringify({
          dialect: activeDialect,
          items: batch.map((c) => ({
            id: c.id,
            text: c.kurdish,
            speaker: c.speaker,
          })),
        }),
      })
        .then((res) => {
          if (!isMountedRef.current || epochRef.current !== batchEpoch) return;
          const mapById = new Map(batch.map((c) => [c.id, c]));
          let okCount = 0;

          for (const item of res.items || []) {
            const origCue = mapById.get(item.id);
            if (!origCue) continue;
            const sig = makeCueSignature(origCue, activeDialect);
            if (!item.audioBase64) {
              const prev = retryMapRef.current.get(sig);
              const attempts = (prev?.attempts || 0) + 1;
              retryMapRef.current.set(sig, {
                attempts,
                nextAt: Date.now() + 1500 * Math.pow(2, attempts - 1),
              });
              continue;
            }
            const entry = decodeBase64ToWavEntry(item.audioBase64, sig);
            if (entry) {
              retryMapRef.current.delete(sig);
              putCacheEntry(sig, entry);
              okCount += 1;
            }
          }

          if (okCount > 0) {
            setDubError(null);
            // Immediately trigger playback/queuing as soon as a 2-cue batch lands
            drainRef.current();
          }
        })
        .catch((err: unknown) => {
          if (!isMountedRef.current || epochRef.current !== batchEpoch) return;
          for (const c of batch) {
            const sig = makeCueSignature(c, activeDialect);
            const prev = retryMapRef.current.get(sig);
            const attempts = (prev?.attempts || 0) + 1;
            retryMapRef.current.set(sig, {
              attempts,
              nextAt: Date.now() + 2200 * attempts,
            });
          }
          // Only surface an error banner if nothing is ready right around the playhead
          const hasNearReady = upcoming
            .slice(0, 4)
            .some((c) => cacheRef.current.has(makeCueSignature(c, activeDialect)));
          if (!hasNearReady && !isAudioBusyRef.current) {
            setDubError(
              err instanceof Error ? err.message : 'هەڵە لە ئامادەکردنی دەنگی دۆبلاژ.'
            );
          }
        })
        .finally(() => {
          for (const c of batch) {
            inflightRef.current.delete(makeCueSignature(c, activeDialect));
          }
          if (epochRef.current === batchEpoch) {
            activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
            if (isMountedRef.current && activeWorkersRef.current === 0) {
              setPreparing(false);
            }
            if (isMountedRef.current && enabledRef.current) {
              prefetchRef.current();
            }
          }
        });
    }
  }, [getLiveVideoTime, putCacheEntry]);

  prefetchRef.current = kickPrefetch;

  // Call synchronously inside user click handlers (Toggle Dubbing / Play / Seek) to unlock audio & vocal canceler
  const unlockDubAudio = useCallback(() => {
    const graph = getOrCreateVocalGraph(videoRef.current, true);
    if (graph && graph.ctx.state === 'suspended') {
      void graph.ctx
        .resume()
        .then(() => {
          const { dubActive, actorSpeaking } = desiredMixRef.current;
          applyOriginalAudioMix(dubActive, actorSpeaking);
        })
        .catch(() => {});
    }

    const a = getAudioEl();
    if (!a) return;
    // Never replace or pause an already unlocked or actively speaking dub element
    if (unlockedRef.current || isAudioBusyRef.current || !a.paused) return;

    try {
      a.src = SILENT_UNLOCK_WAV;
      a.volume = 0.01;
      void a
        .play()
        .then(() => {
          unlockedRef.current = true;
          if (a.src === SILENT_UNLOCK_WAV && !isAudioBusyRef.current) {
            a.pause();
            a.volume = 1;
          }
        })
        .catch(() => {});
    } catch {
      // ignore
    }
  }, [getAudioEl, videoRef, applyOriginalAudioMix]);

  // Reset playback state when toggling dubbing or switching dialect
  useEffect(() => {
    epochRef.current += 1;
    activeWorkersRef.current = 0;
    inflightRef.current.clear();
    retryMapRef.current.clear();
    stopPlaybackAndClearQueue(false);
    lastTimeRef.current = getLiveVideoTime();

    if (enabled) {
      // Pre-mark cues clearly behind the current playhead so enabling dubbing starts from right now
      const nowTime = lastTimeRef.current;
      for (const c of cuesRef.current) {
        if (c.end < nowTime - 0.6) {
          handledKeysRef.current.add(`${c.id}::${makeCueSignature(c, dialect)}`);
        }
      }
      setDubError(null);
      applyOriginalAudioMix(true, false);
      kickPrefetch();
      drainAndSchedule();
    } else {
      setPreparing(false);
      setDubError(null);
      applyOriginalAudioMix(false, false);
    }
  }, [
    enabled,
    dialect,
    stopPlaybackAndClearQueue,
    getLiveVideoTime,
    applyOriginalAudioMix,
    kickPrefetch,
    drainAndSchedule,
  ]);

  // Handle video pause / resume smoothly without abandoning a half-spoken sentence
  useEffect(() => {
    if (!enabled) return;

    const a = audioRef.current;
    if (!isPlaying) {
      if (isAudioBusyRef.current && a && !a.paused) {
        a.pause();
        pausedMidCueRef.current = true;
      }
      setSpeaking(false);
      applyOriginalAudioMix(true, false);
      return;
    }

    // Resume mid-sentence if we paused during active speech
    if (
      pausedMidCueRef.current &&
      isAudioBusyRef.current &&
      a &&
      a.paused &&
      a.src &&
      a.src !== SILENT_UNLOCK_WAV &&
      Number.isFinite(a.duration) &&
      a.currentTime < a.duration - 0.08
    ) {
      pausedMidCueRef.current = false;
      applyOriginalAudioMix(true, true);
      setSpeaking(true);
      void a.play().catch(() => {
        isAudioBusyRef.current = false;
        playingKeyRef.current = null;
        setSpeaking(false);
        applyOriginalAudioMix(true, false);
      });
    } else {
      applyOriginalAudioMix(true, isAudioBusyRef.current);
      drainAndSchedule();
    }
    kickPrefetch();
  }, [enabled, isPlaying, applyOriginalAudioMix, drainAndSchedule, kickPrefetch]);

  // Listen directly to HTMLVideoElement seeking for instant clean reset
  useEffect(() => {
    const vid = videoRef.current;
    if (!enabled || !vid) return;

    const onSeeking = () => {
      stopPlaybackAndClearQueue(false);
      lastTimeRef.current = vid.currentTime || 0;
      applyOriginalAudioMix(true, false);
      kickPrefetch();
    };
    const onPlaying = () => {
      const graph = getOrCreateVocalGraph(vid, false);
      if (graph && graph.ctx.state === 'suspended') {
        void graph.ctx.resume().catch(() => {});
      }
    };

    vid.addEventListener('seeking', onSeeking);
    vid.addEventListener('playing', onPlaying);
    return () => {
      vid.removeEventListener('seeking', onSeeking);
      vid.removeEventListener('playing', onPlaying);
    };
  }, [enabled, videoRef, stopPlaybackAndClearQueue, applyOriginalAudioMix, kickPrefetch]);

  // Re-kick prefetch whenever new translated subtitle cues stream in
  useEffect(() => {
    if (!enabled) return;
    if (cues.length === 0) {
      stopPlaybackAndClearQueue(false);
      return;
    }
    kickPrefetch();
    drainAndSchedule();
  }, [enabled, cues, kickPrefetch, drainAndSchedule, stopPlaybackAndClearQueue]);

  // High-frequency 100ms scheduler + 600ms prefetch replenishment loop (bypasses slow React timeupdate)
  useEffect(() => {
    if (!enabled) return;
    let tickCount = 0;
    const id = window.setInterval(() => {
      tickCount += 1;
      if (isPlayingRef.current) {
        drainRef.current();
      }
      if (tickCount % 6 === 0) {
        prefetchRef.current();
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [enabled]);

  // Evict LRU and revoke Blob URLs on unmount
  useEffect(() => {
    return () => {
      if (restoreTimerRef.current) window.clearTimeout(restoreTimerRef.current);
      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      for (const entry of cacheRef.current.values()) {
        URL.revokeObjectURL(entry.url);
      }
      cacheRef.current.clear();
    };
  }, []);

  return {
    preparing,
    speaking,
    dubError,
    unlockDubAudio,
  };
}
