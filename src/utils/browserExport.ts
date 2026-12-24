import type { SubtitleCue, SubtitlePosition } from '../types';
import { findActiveSubtitleCue, getSpeakerColor } from './subtitles';

export interface BrowserExportOptions {
  mediaUrl: string;
  cues: SubtitleCue[];
  showBilingual: boolean;
  showSpeakerColors: boolean;
  subtitleScale: number;
  subtitlePosition: SubtitlePosition;
  enhance4K: boolean;
  onProgress: (pct: number) => void;
  signal?: AbortSignal;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function exportVideoWithBurnedSubtitles(
  opts: BrowserExportOptions
): Promise<{ blob: Blob; filenameExt: string }> {
  const {
    mediaUrl,
    cues,
    showBilingual,
    showSpeakerColors,
    subtitleScale,
    subtitlePosition,
    enhance4K,
    onProgress,
    signal,
  } = opts;

  const video = document.createElement('video');
  video.src = mediaUrl;
  video.crossOrigin = 'anonymous';
  video.playsInline = true;
  video.muted = false;

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('نەتوانرا ڤیدیۆکە بۆ هەناردەکردن بکرێتەوە.'));
  });

  const width = Math.min(1920, video.videoWidth || 1280);
  const height = Math.min(1080, video.videoHeight || 720);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('وێنەکێشی کانڤاس لەم وێبگەڕەدا بەردەست نییە.');

  const canvasStream = canvas.captureStream(30);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

  // Route audio track cleanly if available
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const audioCtx = new AudioCtx();
    const srcNode = audioCtx.createMediaElementSource(video);
    const dest = audioCtx.createMediaStreamDestination();
    srcNode.connect(dest);
    tracks.push(...dest.stream.getAudioTracks());
  } catch {
    // Proceed with video-only if audio capture isn't permitted
  }

  const combinedStream = new MediaStream(tracks);
  const preferredTypes = [
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const mimeType =
    preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || 'video/webm';
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: enhance4K ? 6_000_000 : 3_500_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let rafId = 0;
  let aborted = false;

  const stopAll = () => {
    cancelAnimationFrame(rafId);
    video.pause();
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
  };

  if (signal) {
    signal.addEventListener('abort', () => {
      aborted = true;
      stopAll();
    });
  }

  const donePromise = new Promise<{ blob: Blob; filenameExt: string }>((resolve, reject) => {
    recorder.onstop = () => {
      if (aborted) {
        reject(new Error('هەناردەکردن هەڵوەشایەوە.'));
        return;
      }
      resolve({
        blob: new Blob(chunks, { type: mimeType }),
        filenameExt: ext,
      });
    };
    recorder.onerror = () => reject(new Error('هەڵە لە کاتی تۆمارکردنی ڤیدیۆدا ڕوویدا.'));
  });

  const drawFrame = () => {
    if (aborted || video.ended) {
      stopAll();
      return;
    }

    ctx.save();
    if (enhance4K) {
      ctx.filter = 'contrast(1.06) saturate(1.05)';
    }
    ctx.drawImage(video, 0, 0, width, height);
    ctx.restore();

    const now = video.currentTime;
    const dur = video.duration || 1;
    onProgress(Math.min(99, Math.round((now / dur) * 100)));

    const cue = findActiveSubtitleCue(cues, now);
    if (cue) {
      const fontSize = Math.round((width / 36) * subtitleScale);
      const spkSize = Math.round(fontSize * 0.72);
      const origSize = Math.round(fontSize * 0.72);
      const spkH = showSpeakerColors && cue.speaker ? spkSize * 1.3 : 0;
      const lineH = fontSize * 1.38;
      const origH = origSize * 1.3;

      ctx.font = `700 ${fontSize}px "Vazirmatn", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.direction = 'rtl';

      const maxTextW = width * 0.84;
      const kuLines = wrapTextLines(ctx, cue.kurdish, maxTextW);
      const origLines =
        showBilingual && cue.original
          ? wrapTextLines(ctx, cue.original, maxTextW)
          : [];

      const totalH = spkH + kuLines.length * lineH + origLines.length * origH;

      let startY = height - totalH - height * 0.08;
      if (subtitlePosition === 'top') startY = height * 0.07;
      if (subtitlePosition === 'middle') startY = (height - totalH) / 2;

      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.94)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2;

      let cursorY = startY;

      if (showSpeakerColors && cue.speaker) {
        ctx.font = `700 ${spkSize}px "Vazirmatn", system-ui, sans-serif`;
        ctx.direction = 'rtl';
        ctx.lineWidth = Math.max(2.5, Math.round(spkSize * 0.16));
        ctx.fillStyle = getSpeakerColor(cue.speaker);
        const y = cursorY + spkH / 2;
        ctx.strokeText(cue.speaker, width / 2, y);
        ctx.fillText(cue.speaker, width / 2, y);
        cursorY += spkH;
      }

      ctx.font = `700 ${fontSize}px "Vazirmatn", system-ui, sans-serif`;
      ctx.direction = 'rtl';
      ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.16));
      ctx.fillStyle = '#FDE047';
      for (const line of kuLines) {
        const y = cursorY + lineH / 2;
        ctx.strokeText(line, width / 2, y);
        ctx.fillText(line, width / 2, y);
        cursorY += lineH;
      }

      if (origLines.length > 0) {
        ctx.font = `500 ${origSize}px system-ui, sans-serif`;
        ctx.direction = 'ltr';
        ctx.lineWidth = Math.max(2.5, Math.round(origSize * 0.16));
        ctx.fillStyle = '#E2E8F0';
        for (const line of origLines) {
          const y = cursorY + origH / 2;
          ctx.strokeText(line, width / 2, y);
          ctx.fillText(line, width / 2, y);
          cursorY += origH;
        }
      }

      ctx.restore();
    }

    rafId = requestAnimationFrame(drawFrame);
  };

  video.currentTime = 0;
  recorder.start(250);
  await video.play();
  rafId = requestAnimationFrame(drawFrame);

  const result = await donePromise;
  onProgress(100);
  return result;
}
