import type { SubtitleCue } from '../types';

export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProto);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }

    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      const v = url.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;

      const parts = url.pathname.split('/').filter(Boolean);
      const markerIdx = parts.findIndex((p) =>
        ['shorts', 'embed', 'live', 'v'].includes(p)
      );
      if (markerIdx !== -1 && parts[markerIdx + 1]) {
        const candidate = parts[markerIdx + 1];
        if (/^[A-Za-z0-9_-]{11}$/.test(candidate)) return candidate;
      }
    }
  } catch {
    // Fallback regex
  }

  const m = trimmed.match(/(?:v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSrtTime(seconds: number): string {
  const msTotal = Math.max(0, Math.round(seconds * 1000));
  const hrs = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )},${String(ms).padStart(3, '0')}`;
}

export function formatVttTime(seconds: number): string {
  return formatSrtTime(seconds).replace(',', '.');
}

export function getComfortableCueDuration(text: string): number {
  const len = text.trim().length;
  // Comfortable RTL cinema reading pace (~12 chars/sec) with 2.4s floor and 6.5s ceiling
  return Math.min(6.5, Math.max(2.4, 0.75 + len / 12));
}

export function findActiveSubtitleCue(
  cues: SubtitleCue[],
  currentTime: number
): SubtitleCue | null {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (currentTime < cue.start) break;
    const next = cues[i + 1];
    const comfortableEnd = cue.start + getComfortableCueDuration(cue.kurdish);
    const lingerEnd = cue.end + 1.25;
    let displayEnd = Math.min(cue.end + 2.8, Math.max(comfortableEnd, lingerEnd));
    if (next) {
      displayEnd = Math.min(displayEnd, Math.max(cue.end, next.start - 0.04));
    }
    if (currentTime >= cue.start && currentTime <= displayEnd) {
      return cue;
    }
  }
  return null;
}

export function normalizeCues(rawCues: Array<Partial<SubtitleCue>>): SubtitleCue[] {
  const sorted = rawCues
    .filter((c) => Boolean(c.kurdish?.trim() || c.original?.trim()))
    .map((c, idx) => {
      const start = Math.max(0, Number(c.start) || 0);
      const kurdish = (c.kurdish || c.original || '').trim();
      const rawEnd = Number(c.end) || start + 2.6;
      const end = Math.max(start + 1.1, rawEnd);
      return {
        id: c.id || `cue-${Math.round(start * 100)}-${idx}`,
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        original: c.original?.trim() || undefined,
        kurdish,
        speaker: c.speaker?.trim() || undefined,
      } satisfies SubtitleCue;
    })
    .sort((a, b) => a.start - b.start);

  const deduped: SubtitleCue[] = [];
  for (const cue of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      const sameText =
        prev.kurdish.replace(/\s+/g, '') === cue.kurdish.replace(/\s+/g, '');
      if (sameText && Math.abs(cue.start - prev.start) < 2.2) {
        prev.end = Math.max(prev.end, cue.end);
        continue;
      }
      if (cue.start < prev.end) {
        if (cue.start - prev.start >= 0.45) {
          prev.end = Number((cue.start - 0.04).toFixed(2));
        } else {
          cue.start = Number((prev.end + 0.04).toFixed(2));
          if (cue.end <= cue.start + 0.6) {
            cue.end = Number((cue.start + 1.2).toFixed(2));
          }
        }
      }
    }
    deduped.push(cue);
  }

  // Idempotently extend very short cues into available silence so SRT/VTT & player stay readable
  for (let i = 0; i < deduped.length; i++) {
    const cue = deduped[i];
    const next = deduped[i + 1];
    const comfortableEnd =
      cue.start + Math.min(4.8, Math.max(2.2, 0.65 + cue.kurdish.length / 12));
    const targetEnd = Math.max(cue.end, comfortableEnd);
    const maxAllowed = next ? Math.max(cue.end, next.start - 0.06) : targetEnd;
    cue.end = Number(Math.min(targetEnd, maxAllowed).toFixed(2));
  }

  return deduped;
}

function parseTimeToken(token: string): number {
  const clean = token.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

export function parseSubtitleFile(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const parsed: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE')) continue;

    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx === -1) continue;

    const [startRaw, endRaw] = lines[timingIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const start = parseTimeToken(startRaw);
    const end = parseTimeToken(endRaw);
    const body = lines
      .slice(timingIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();

    if (!body) continue;
    parsed.push({
      id: `imp-${parsed.length + 1}`,
      start,
      end: Math.max(start + 0.4, end),
      original: body,
      kurdish: body,
    });
  }

  return normalizeCues(parsed);
}

export function toSrt(cues: SubtitleCue[], includeOriginal = false): string {
  return cues
    .map((cue, idx) => {
      const prefix = cue.speaker ? `${cue.speaker}: ` : '';
      const text =
        includeOriginal && cue.original
          ? `${prefix}${cue.kurdish}\n${cue.original}`
          : `${prefix}${cue.kurdish}`;
      return `${idx + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${text}`;
    })
    .join('\n\n');
}

export function toVtt(cues: SubtitleCue[], includeOriginal = false): string {
  const body = cues
    .map((cue) => {
      const prefix = cue.speaker ? `${cue.speaker}: ` : '';
      const text =
        includeOriginal && cue.original
          ? `${prefix}${cue.kurdish}\n${cue.original}`
          : `${prefix}${cue.kurdish}`;
      return `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${text}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}`;
}

export function toTxt(cues: SubtitleCue[], includeOriginal = false): string {
  return cues
    .map((cue) => {
      const time = `[${formatClock(cue.start)} - ${formatClock(cue.end)}]`;
      const spk = cue.speaker ? ` (${cue.speaker})` : '';
      return includeOriginal && cue.original
        ? `${time}${spk}\n${cue.kurdish}\n${cue.original}`
        : `${time}${spk} ${cue.kurdish}`;
    })
    .join('\n\n');
}

const SPEAKER_COLORS = [
  '#F59E0B',
  '#38BDF8',
  '#34D399',
  '#FB7185',
  '#A78BFA',
  '#FBBF24',
];

export function getSpeakerColor(speaker?: string): string {
  if (!speaker) return '#D99A26';
  let hash = 0;
  for (let i = 0; i < speaker.length; i++) {
    hash = (hash * 31 + speaker.charCodeAt(i)) >>> 0;
  }
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length];
}

export function findSubtitleGaps(
  cues: SubtitleCue[],
  totalDuration: number,
  minGapSec = 15
): Array<{ start: number; end: number }> {
  if (cues.length === 0) return [];
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const cue of cues) {
    if (cue.start - cursor >= minGapSec) {
      gaps.push({
        start: Math.floor(cursor),
        end: Math.ceil(cue.start),
      });
    }
    cursor = Math.max(cursor, cue.end);
  }
  if (totalDuration > cursor && totalDuration - cursor >= minGapSec) {
    gaps.push({
      start: Math.floor(cursor),
      end: Math.ceil(totalDuration),
    });
  }
  return gaps.filter((g) => g.end - g.start >= minGapSec);
}
