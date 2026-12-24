import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import type express from 'express';
import {
  subtitleInlineAudioBuffer,
  subtitleTimedLinesWindow,
  type Dialect,
  type ServerCue,
  type YouTubeCaptionLine,
} from './gemini.ts';
import {
  PLEX_CATEGORIES,
  fetchPlexCatalog,
  resolvePlexMovie,
  subtitlePlexChunk,
} from './plex.ts';

const execFileAsync = promisify(execFile);

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

export type CinemaProvider =
  | 'plex'
  | 'tubi'
  | 'pluto'
  | 'archive'
  | 'animeheaven'
  | 'asiancrush';

export interface CinemaProviderMeta {
  id: CinemaProvider;
  label: string;
  subtitle: string;
}

export const CINEMA_PROVIDERS: CinemaProviderMeta[] = [
  { id: 'plex', label: 'Plex', subtitle: 'فلیمە نوێ و جیهانییەکان' },
  { id: 'tubi', label: 'Tubi', subtitle: 'هۆڵیوود و ئەکشن و دراما' },
  { id: 'pluto', label: 'Pluto TV', subtitle: 'زیاتر لە ٢٠٠٠ فلیمی خۆڕایی' },
  { id: 'archive', label: 'Archive Cinema', subtitle: 'فلیمی خۆڕایی جیهانی و کلاسیک' },
  { id: 'animeheaven', label: 'AnimeHeaven', subtitle: 'تایبەت بە فلیم و زنجیرەی ئەنیمی' },
  { id: 'asiancrush', label: 'Korean Cinema', subtitle: 'تایبەت بە فلیمی کۆری' },
];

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

export const PROVIDER_CATEGORIES: Record<
  CinemaProvider,
  Array<{ id: string; label: string }>
> = {
  plex: PLEX_CATEGORIES.map(({ id, label }) => ({ id, label })),
  tubi: [
    { id: 'movies', label: 'هەموو' },
    { id: 'action', label: 'ئەکشن' },
    { id: 'drama', label: 'دراما' },
    { id: 'comedy', label: 'کۆمیدی' },
    { id: 'horror', label: 'ترسناک' },
    { id: 'thrillers', label: 'هەستبزوێن' },
    { id: 'sci_fi_and_fantasy', label: 'خەیاڵی زانستی' },
    { id: 'romance', label: 'ڕۆمانسی' },
    { id: 'documentaries', label: 'دۆکیومێنتاری' },
    { id: 'classics', label: 'کلاسیک' },
    { id: 'westerns', label: 'ڕۆژئاوایی' },
  ],
  pluto: [
    { id: 'all', label: 'هەموو' },
    { id: 'action', label: 'ئەکشن' },
    { id: 'drama', label: 'دراما' },
    { id: 'comedy', label: 'کۆمیدی' },
    { id: 'horror', label: 'ترسناک' },
    { id: 'thriller', label: 'هەستبزوێن' },
    { id: 'sci-fi', label: 'خەیاڵی زانستی' },
    { id: 'crime', label: 'تاوان' },
    { id: 'romance', label: 'ڕۆمانسی' },
    { id: 'documentary', label: 'دۆکیومێنتاری' },
    { id: 'classics', label: 'کلاسیک' },
    { id: 'family', label: 'خێزانی' },
  ],
  archive: [
    { id: 'feature_films', label: 'هەموو فلیمەکان' },
    { id: 'SciFi_Horror', label: 'ترسناک و خەیاڵی زانستی' },
    { id: 'comedy_films', label: 'کۆمیدی' },
    { id: 'film_noir', label: 'تاوان و نوار' },
    { id: 'classic_cinema', label: 'سینەمای کلاسیک' },
    { id: 'animationandcartoons', label: 'ئەنیمەیشن' },
    { id: 'documentary_films', label: 'دۆکیومێنتاری' },
  ],
  animeheaven: [
    { id: 'popular', label: 'بەناوبانگترینەکان' },
    { id: 'Movie', label: 'فلیمەکانی ئەنیمی' },
    { id: 'Action', label: 'ئەکشن' },
    { id: 'Fantasy', label: 'فانتازیا' },
    { id: 'Adventure', label: 'سەرکێشی' },
    { id: 'Comedy', label: 'کۆمیدی' },
    { id: 'Drama', label: 'دراما' },
    { id: 'Romance', label: 'ڕۆمانسی' },
    { id: 'Horror', label: 'ترسناک' },
    { id: 'Shounen', label: 'شۆنێن' },
  ],
  asiancrush: [
    { id: 'all', label: 'هەموو فلیمە کۆرییەکان' },
    { id: 'action', label: 'ئەکشن' },
    { id: 'romance', label: 'ڕۆمانسی' },
    { id: 'drama', label: 'دراما' },
    { id: 'thriller', label: 'هەستبزوێن و تاوان' },
    { id: 'comedy', label: 'کۆمیدی' },
    { id: 'horror', label: 'ترسناک' },
  ],
};

// ------------------ Shared Utilities ------------------

function formatDur(totalSec?: number): string {
  if (!totalSec || totalSec <= 0) return '';
  const mins = Math.round(totalSec / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function parseClockToSec(token: string): number {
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

function parseSubtitleTextToLines(raw: string): YouTubeCaptionLine[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const lines: YouTubeCaptionLine[] = [];

  for (const block of blocks) {
    const rawLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const tIdx = rawLines.findIndex((l) => l.includes('-->'));
    if (tIdx === -1) continue;
    const [sRaw, eRaw] = rawLines[tIdx]
      .split('-->')
      .map((s) => s.trim().split(' ')[0]);
    const start = parseClockToSec(sRaw);
    const end = Math.max(start + 0.4, parseClockToSec(eRaw));
    const text = rawLines
      .slice(tIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text && !text.startsWith('WEBVTT') && !text.startsWith('X-TIMESTAMP-MAP')) {
      lines.push({
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text,
      });
    }
  }
  return lines;
}

function parseDurationLabelToSec(label?: string): number {
  if (!label) return 5400;
  const parts = label.split(':').map(Number);
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return parts[0] * 60 + parts[1];
  }
  return 5400;
}

function extractBalancedJson(source: string, marker: string): string | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

export function isAllowedCinemaProxyHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    const allowedSuffixes = [
      'pluto.tv',
      'plutotv.net',
      'tubi.video',
      'tubitv.com',
      'adrise.tv',
      'matchpoint.tv',
      'animeheaven.me',
      'archive.org',
      'plex.tv',
      'plexvideos.com',
      'cloudfront.net',
      'akamaized.net',
      'fastly.net',
      'llnwd.net',
      'llnw.net',
      'edgecastcdn.net',
      'bitgravity.com',
      'hwcdn.net',
    ];
    return allowedSuffixes.some((s) => h === s || h.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

function buildHlsProxyUrl(targetUrl: string): string {
  return `/api/cinema/hls-proxy?url=${encodeURIComponent(targetUrl)}`;
}

// ------------------ Caches for Streams, Subtitles & Audio ------------------

const catalogCache = new Map<string, { items: CinemaCatalogItem[]; fetchedAt: number }>();
const subtitleLinesCache = new Map<string, { lines: YouTubeCaptionLine[]; fetchedAt: number }>();

interface HlsMovieStreamEntry {
  provider: CinemaProvider;
  id: string;
  duration: number;
  masterUrl: string;
  audioPlaylistUrl?: string;
  subtitlePlaylistUrl?: string;
  jwt?: string;
  aesDecryption?: boolean;
  fetchedAt: number;
}

const hlsStreamCache = new Map<string, HlsMovieStreamEntry>();

interface ParsedHlsSegment {
  uri: string;
  start: number;
  dur: number;
  keyUri?: string;
  iv?: Buffer;
  seq: number;
}

interface ParsedHlsEntry {
  playlistUrl: string;
  segments: ParsedHlsSegment[];
  initBuf: Buffer;
  isFmp4: boolean;
  fetchedAt: number;
}

const hlsPlaylistCache = new Map<string, ParsedHlsEntry>();
const plutoVttLoadingMap = new Map<string, Promise<YouTubeCaptionLine[]>>();
const directAudioWindowCache = new Map<
  string,
  { promise: Promise<Buffer>; createdAt: number }
>();
const audioWindowCache = new Map<
  string,
  { promise: Promise<{ mp3Buffer: Buffer; clipBaseSec: number }>; createdAt: number }
>();

function pickLowestAudioOrMuxedFromMaster(
  masterText: string,
  baseUrl: string,
  extraQuery?: Record<string, string>
): { audioUrl?: string; subtitleUrl?: string } {
  const addParams = (uStr: string) => {
    const u = new URL(uStr, baseUrl);
    if (extraQuery) {
      for (const [k, v] of Object.entries(extraQuery)) {
        if (v && !u.searchParams.has(k)) u.searchParams.set(k, v);
      }
    }
    return u.toString();
  };

  let subtitleUrl: string | undefined;
  const subMatches = [
    ...masterText.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=SUBTITLES[^\n]*URI="([^"]+)"/gi),
  ];
  const engSub =
    subMatches.find((m) => /LANGUAGE="en|NAME="English/i.test(m[0])) || subMatches[0];
  if (engSub?.[1]) {
    subtitleUrl = addParams(engSub[1]);
  }

  const audioMatch = masterText.match(
    /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"/i
  );
  if (audioMatch?.[1]) {
    return { audioUrl: addParams(audioMatch[1]), subtitleUrl };
  }

  const lines = masterText.split(/\r?\n/);
  let lowestBw = Infinity;
  let chosenUri: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/)?.[1] || Infinity);
      const next = lines[i + 1]?.trim();
      if (next && !next.startsWith('#') && bw < lowestBw) {
        lowestBw = bw;
        chosenUri = addParams(next);
      }
    }
  }
  return { audioUrl: chosenUri, subtitleUrl };
}

async function getParsedHlsPlaylist(
  cacheKey: string,
  playlistUrl: string
): Promise<ParsedHlsEntry> {
  const existing = hlsPlaylistCache.get(cacheKey);
  if (
    existing &&
    existing.playlistUrl === playlistUrl &&
    Date.now() - existing.fetchedAt < 10 * 60 * 1000
  ) {
    return existing;
  }

  const res = await fetch(playlistUrl, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error('نەتوانرا لیستی دەنگی فلیمەکە بخوێنرێتەوە.');
  }
  const text = await res.text();
  const baseUrl = res.url || playlistUrl;
  const lines = text.split(/\r?\n/);

  let mediaSeq = 0;
  let mapUri: string | undefined;
  let currentKeyUri: string | undefined;
  let currentIv: Buffer | undefined;
  const segments: ParsedHlsSegment[] = [];
  let acc = 0;
  let seqOffset = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSeq = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/);
      if (m?.[1] && !mapUri) mapUri = new URL(m[1], baseUrl).toString();
    } else if (line.startsWith('#EXT-X-KEY:')) {
      if (/METHOD=NONE/i.test(line)) {
        currentKeyUri = undefined;
        currentIv = undefined;
      } else {
        const km = line.match(/URI="([^"]+)"/);
        const im = line.match(/IV=0x([0-9a-fA-F]+)/);
        currentKeyUri = km?.[1] ? new URL(km[1], baseUrl).toString() : undefined;
        currentIv = im?.[1] ? Buffer.from(im[1].padStart(32, '0'), 'hex') : undefined;
      }
    } else if (line.startsWith('#EXTINF:')) {
      const dur = parseFloat(line.slice(8).split(',')[0]);
      let j = i + 1;
      while (j < lines.length && lines[j].trim().startsWith('#')) j++;
      const uriLine = lines[j]?.trim();
      if (Number.isFinite(dur) && uriLine && !uriLine.startsWith('#')) {
        segments.push({
          uri: new URL(uriLine, baseUrl).toString(),
          start: acc,
          dur,
          keyUri: currentKeyUri,
          iv: currentIv,
          seq: mediaSeq + seqOffset,
        });
        acc += dur;
        seqOffset++;
        i = j;
      }
    }
  }

  let initBuf = Buffer.alloc(0);
  if (mapUri) {
    const r = await fetch(mapUri, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) {
      initBuf = Buffer.from(await r.arrayBuffer());
    }
  }

  const entry: ParsedHlsEntry = {
    playlistUrl,
    segments,
    initBuf,
    isFmp4: Boolean(mapUri),
    fetchedAt: Date.now(),
  };
  hlsPlaylistCache.set(cacheKey, entry);
  return entry;
}

const keyCache = new Map<string, Buffer>();

async function fetchHlsAudioWindowMp3(
  cacheKey: string,
  playlistUrl: string,
  startSec: number,
  endSec: number
): Promise<{ mp3Buffer: Buffer; clipBaseSec: number }> {
  const pl = await getParsedHlsPlaylist(cacheKey, playlistUrl);
  const chosen = pl.segments.filter(
    (s) => s.start + s.dur > startSec && s.start < endSec
  );
  if (chosen.length === 0) {
    return { mp3Buffer: Buffer.alloc(0), clipBaseSec: startSec };
  }

  const segStartSec = chosen[0].start;
  const clipOffsetSec = Math.max(0, startSec - segStartSec);
  const clipBaseSec = Math.max(segStartSec, startSec);
  const targetDur = Math.max(5, endSec - clipBaseSec + 1);

  // Pre-fetch any unique AES-128 keys needed for this window
  const uniqueKeys = [...new Set(chosen.map((s) => s.keyUri).filter(Boolean) as string[])];
  await Promise.all(
    uniqueKeys.map(async (kUri) => {
      if (!keyCache.has(kUri)) {
        const kr = await fetch(kUri, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
        if (kr.ok) {
          keyCache.set(kUri, Buffer.from(await kr.arrayBuffer()));
        }
      }
    })
  );

  const segBufs = await Promise.all(
    chosen.map(async (seg) => {
      const r = await fetch(seg.uri, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw new Error('هەڵە لە هێنانی پارچەی دەنگی فلیمەکە.');
      const raw = Buffer.from(await r.arrayBuffer());
      if (seg.keyUri) {
        const key = keyCache.get(seg.keyUri);
        if (key && key.length === 16) {
          const iv =
            seg.iv || Buffer.from(seg.seq.toString(16).padStart(32, '0'), 'hex');
          const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
          return Buffer.concat([decipher.update(raw), decipher.final()]);
        }
      }
      return raw;
    })
  );

  const rawCombined =
    pl.initBuf.length > 0 ? Buffer.concat([pl.initBuf, ...segBufs]) : Buffer.concat(segBufs);

  const id = crypto.randomUUID();
  const tmpIn = path.join(os.tmpdir(), `cinema-in-${id}.${pl.isFmp4 ? 'mp4' : 'ts'}`);
  const tmpOut = path.join(os.tmpdir(), `cinema-out-${id}.mp3`);

  try {
    await fsp.writeFile(tmpIn, rawCombined);
    const ffArgs = ['-y', '-i', tmpIn];
    if (clipOffsetSec > 0.05) {
      ffArgs.push('-ss', clipOffsetSec.toFixed(2));
    }
    ffArgs.push(
      '-t',
      targetDur.toFixed(2),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '32k',
      tmpOut
    );
    await execFileAsync('ffmpeg', ffArgs, { timeout: 25_000 });
    const mp3Buffer = await fsp.readFile(tmpOut);
    return { mp3Buffer, clipBaseSec };
  } finally {
    await fsp.unlink(tmpIn).catch(() => {});
    await fsp.unlink(tmpOut).catch(() => {});
  }
}

function getOrFetchHlsAudioWindow(
  cacheKey: string,
  playlistUrl: string,
  startSec: number,
  endSec: number
): Promise<{ mp3Buffer: Buffer; clipBaseSec: number }> {
  const key = `${cacheKey}:${Math.floor(startSec)}:${Math.ceil(endSec)}`;
  const now = Date.now();
  for (const [k, v] of audioWindowCache.entries()) {
    if (now - v.createdAt > 5 * 60 * 1000) audioWindowCache.delete(k);
  }
  while (audioWindowCache.size >= 10) {
    const oldest = audioWindowCache.keys().next().value;
    if (!oldest) break;
    audioWindowCache.delete(oldest);
  }
  const existing = audioWindowCache.get(key);
  if (existing) return existing.promise;
  const promise = fetchHlsAudioWindowMp3(cacheKey, playlistUrl, startSec, endSec).catch(
    (err) => {
      audioWindowCache.delete(key);
      throw err;
    }
  );
  audioWindowCache.set(key, { promise, createdAt: now });
  return promise;
}

// ------------------ 1. TUBI (tubitv.com) ------------------

function parseTubiWindowData(html: string): Record<string, any> | null {
  const m = html.match(/window\.__data\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!m?.[1]) return null;
  const ctx: { data?: Record<string, any> } = {};
  vm.runInNewContext(`data = ${m[1]}`, ctx, { timeout: 1500 });
  return ctx.data || null;
}

function mapTubiVideoToItem(v: any): CinemaCatalogItem | null {
  if (!v?.id || !v?.title) return null;
  const slug = String(v.title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  const poster =
    v.posterarts?.[0] ||
    v.landscape_images?.[0] ||
    v.thumbnails?.[0] ||
    undefined;
  return {
    provider: 'tubi',
    id: String(v.id),
    title: String(v.title),
    year: v.year ? String(v.year) : undefined,
    durationText: formatDur(v.duration),
    poster: typeof poster === 'string' && poster.startsWith('//') ? `https:${poster}` : poster,
    watchUrl: `https://tubitv.com/movies/${v.id}/${slug}`,
  };
}

async function fetchTubiCategory(category: string): Promise<CinemaCatalogItem[]> {
  const slug = category || 'movies';
  const cacheKey = `tubi:cat:${slug}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 15 * 60 * 1000) {
    return cached.items;
  }

  const targetUrl =
    slug === 'movies'
      ? 'https://tubitv.com/movies'
      : `https://tubitv.com/category/${encodeURIComponent(slug)}`;

  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`نەتوانرا لیستی Tubi بهێنرێت (کۆدی ${res.status}).`);
  }

  const html = await res.text();
  const data = parseTubiWindowData(html);
  const byId = data?.video?.byId || {};
  const items: CinemaCatalogItem[] = [];
  const seen = new Set<string>();

  for (const val of Object.values(byId)) {
    const item = mapTubiVideoToItem(val);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      items.push(item);
    }
  }

  catalogCache.set(cacheKey, { items, fetchedAt: Date.now() });
  return items;
}

async function fetchTubiCatalog(category: string, query: string): Promise<CinemaCatalogItem[]> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return await fetchTubiCategory(category);
  }

  // Search across major Tubi categories in parallel so search matches wide library
  const seedSlugs = ['movies', 'action', 'drama', 'comedy', 'horror', 'sci_fi_and_fantasy', 'thrillers', 'documentaries'];
  const batches = await Promise.allSettled(seedSlugs.map((s) => fetchTubiCategory(s)));
  const combined: CinemaCatalogItem[] = [];
  const seen = new Set<string>();
  for (const b of batches) {
    if (b.status === 'fulfilled') {
      for (const item of b.value) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          combined.push(item);
        }
      }
    }
  }
  return combined.filter(
    (m) =>
      m.title.toLowerCase().includes(q) ||
      (m.year && m.year.includes(q))
  );
}

async function resolveTubiMovie(idOrUrl: string): Promise<CinemaResolvedMovie> {
  const idMatch = idOrUrl.match(/tubitv\.com\/movies\/(\d+)/i) || idOrUrl.match(/^(\d+)$/);
  const id = idMatch?.[1];
  if (!id) {
    throw new Error('ناسنامەی فلیمی Tubi دروست نییە.');
  }

  const res = await fetch(`https://tubitv.com/movies/${id}`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`نەتوانرا فلیمەکە لە Tubi بکرێتەوە (کۆدی ${res.status}).`);
  }

  const data = parseTubiWindowData(await res.text());
  const v = data?.video?.byId?.[id];
  if (!v) {
    throw new Error('زانیاری فلیمەکە لە Tubi نەدۆزرایەوە.');
  }

  const resources: any[] = Array.isArray(v.video_resources) ? v.video_resources : [];
  const openStream =
    resources.find((r) => !r.license_server && r.type === 'hlsv3' && r.manifest?.url) ||
    resources.find((r) => !r.license_server && r.manifest?.url);

  const masterUrl: string | undefined = openStream?.manifest?.url;
  const duration = Math.max(60, Math.round(v.duration || openStream?.manifest?.duration || 5400));

  let hasSubtitles = false;
  const subs: any[] = Array.isArray(v.subtitles) ? v.subtitles : [];
  const bestSub =
    subs.find((s) => /eng|english/i.test(String(s.lang || s.lang_alpha3 || ''))) || subs[0];

  const [subFetch, masterFetch] = await Promise.allSettled([
    bestSub?.url
      ? fetch(String(bestSub.url).replace(/^http:\/\//i, 'https://'), {
          signal: AbortSignal.timeout(5000),
        }).then((r) => (r.ok ? r.text() : ''))
      : Promise.resolve(''),
    masterUrl
      ? fetch(masterUrl, { signal: AbortSignal.timeout(5000) }).then(async (r) =>
          r.ok ? { url: r.url || masterUrl, text: await r.text() } : null
        )
      : Promise.resolve(null),
  ]);

  if (subFetch.status === 'fulfilled' && subFetch.value) {
    const lines = parseSubtitleTextToLines(subFetch.value);
    if (lines.length > 0) {
      hasSubtitles = true;
      subtitleLinesCache.set(`tubi:${id}`, { lines, fetchedAt: Date.now() });
    }
  }

  if (masterUrl) {
    let audioPlaylistUrl: string | undefined;
    if (masterFetch.status === 'fulfilled' && masterFetch.value?.text) {
      audioPlaylistUrl = pickLowestAudioOrMuxedFromMaster(
        masterFetch.value.text,
        masterFetch.value.url
      ).audioUrl;
    }
    hlsStreamCache.set(`tubi:${id}`, {
      provider: 'tubi',
      id,
      duration,
      masterUrl,
      audioPlaylistUrl: audioPlaylistUrl || masterUrl,
      fetchedAt: Date.now(),
    });
  }

  const poster = v.posterarts?.[0] || v.landscape_images?.[0] || v.thumbnails?.[0];
  return {
    provider: 'tubi',
    id,
    title: String(v.title || 'Tubi Movie'),
    year: v.year ? String(v.year) : undefined,
    duration,
    durationText: formatDur(duration),
    genres: Array.isArray(v.tags) ? v.tags.slice(0, 4) : [],
    description: v.description,
    poster: typeof poster === 'string' && poster.startsWith('//') ? `https:${poster}` : poster,
    watchUrl: `https://tubitv.com/movies/${id}`,
    playable: Boolean(masterUrl),
    hasSubtitles,
    streamUrl: masterUrl ? buildHlsProxyUrl(masterUrl) : undefined,
  };
}

// ------------------ 2. PLUTO TV (pluto.tv) ------------------

interface PlutoBootSession {
  token: string;
  vodServer: string;
  stitcherServer: string;
  stitcherParams: string;
  fetchedAt: number;
}

let plutoBoot: PlutoBootSession | null = null;

interface PlutoVodStore {
  categories: Array<{ name: string; items: any[] }>;
  allMovies: CinemaCatalogItem[];
  rawById: Map<string, any>;
  fetchedAt: number;
}

let plutoStore: PlutoVodStore | null = null;

async function getPlutoSession(force = false): Promise<PlutoBootSession> {
  if (!force && plutoBoot && Date.now() - plutoBoot.fetchedAt < 15 * 60 * 1000) {
    return plutoBoot;
  }
  const boot = (await fetch(
    'https://boot.pluto.tv/v4/start?appName=web&appVersion=8.0.0&deviceVersion=120.0.0&deviceModel=web&deviceMake=Chrome&deviceType=web&clientID=pasarstudio123456&clientModelNumber=1.0',
    { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) }
  ).then((r) => r.json())) as any;

  if (!boot?.sessionToken || !boot?.servers?.vod || !boot?.servers?.stitcher) {
    throw new Error('نەتوانرا پەیوەندی بە Pluto TV بکرێت.');
  }

  plutoBoot = {
    token: boot.sessionToken,
    vodServer: boot.servers.vod,
    stitcherServer: boot.servers.stitcher,
    stitcherParams: boot.stitcherParams || '',
    fetchedAt: Date.now(),
  };
  return plutoBoot;
}

async function getPlutoVodStore(): Promise<PlutoVodStore> {
  if (plutoStore && Date.now() - plutoStore.fetchedAt < 12 * 60 * 1000) {
    return plutoStore;
  }
  const sess = await getPlutoSession();
  const data = (await fetch(
    `${sess.vodServer}/v4/vod/categories?includeItems=true&offset=100&page=1`,
    {
      headers: { Authorization: `Bearer ${sess.token}`, 'User-Agent': UA },
      signal: AbortSignal.timeout(12_000),
    }
  ).then((r) => r.json())) as { categories?: Array<{ name?: string; items?: any[] }> };

  const rawById = new Map<string, any>();
  const seen = new Set<string>();
  const allMovies: CinemaCatalogItem[] = [];
  const categories: Array<{ name: string; items: any[] }> = [];

  for (const cat of data.categories || []) {
    const catMovies = (cat.items || []).filter((i) => i?.type === 'movie' && i?._id && i?.stitched?.path);
    categories.push({ name: cat.name || '', items: catMovies });
    for (const m of catMovies) {
      rawById.set(m._id, m);
      if (!seen.has(m._id)) {
        seen.add(m._id);
        const posterObj =
          (m.covers || []).find((c: any) => c.aspectRatio === '347:500') ||
          m.covers?.[0] ||
          m.featuredImage;
        allMovies.push({
          provider: 'pluto',
          id: m._id,
          title: String(m.name || 'Pluto Movie'),
          durationText: formatDur(Math.round((m.duration || 0) / 1000)),
          poster: posterObj?.url,
          watchUrl: `https://pluto.tv/on-demand/movies/${m.slug || m._id}`,
        });
      }
    }
  }

  plutoStore = { categories, allMovies, rawById, fetchedAt: Date.now() };
  return plutoStore;
}

async function fetchPlutoCatalog(category: string, query: string): Promise<CinemaCatalogItem[]> {
  const store = await getPlutoVodStore();
  const q = query.trim().toLowerCase();

  if (q) {
    return store.allMovies
      .filter((m) => {
        const raw = store.rawById.get(m.id);
        return (
          m.title.toLowerCase().includes(q) ||
          String(raw?.genre || '').toLowerCase().includes(q) ||
          String(raw?.summary || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }

  if (!category || category === 'all') {
    return store.allMovies.slice(0, 60);
  }

  const key = category.toLowerCase();
  const matched: CinemaCatalogItem[] = [];
  const seen = new Set<string>();
  for (const cat of store.categories) {
    const catHit = cat.name.toLowerCase().includes(key);
    for (const raw of cat.items) {
      const genreHit = String(raw.genre || '').toLowerCase().includes(key);
      if ((catHit || genreHit) && !seen.has(raw._id)) {
        seen.add(raw._id);
        const found = store.allMovies.find((x) => x.id === raw._id);
        if (found) matched.push(found);
      }
    }
  }
  return (matched.length > 0 ? matched : store.allMovies).slice(0, 60);
}

async function loadPlutoWebVttLines(subPlaylistUrl: string): Promise<YouTubeCaptionLine[]> {
  const plRes = await fetch(subPlaylistUrl, { signal: AbortSignal.timeout(8000) });
  if (!plRes.ok) return [];
  const plTxt = await plRes.text();
  const vttUrls = plTxt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((u) => new URL(u, plRes.url || subPlaylistUrl).toString());

  if (vttUrls.length === 0) return [];
  // Fetch VTT segments in bounded parallel batches
  const allLines: YouTubeCaptionLine[] = [];
  const batchSize = 25;
  for (let i = 0; i < vttUrls.length; i += batchSize) {
    const batch = vttUrls.slice(i, i + batchSize);
    const texts = await Promise.all(
      batch.map(async (u) => {
        try {
          const r = await fetch(u, { signal: AbortSignal.timeout(7000) });
          return r.ok ? await r.text() : '';
        } catch {
          return '';
        }
      })
    );
    for (const t of texts) {
      if (t) allLines.push(...parseSubtitleTextToLines(t));
    }
  }
  // Deduplicate adjacent identical cues
  const deduped: YouTubeCaptionLine[] = [];
  for (const line of allLines) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.text === line.text && Math.abs(prev.start - line.start) < 2) {
      prev.end = Math.max(prev.end, line.end);
      continue;
    }
    deduped.push(line);
  }
  return deduped;
}

async function resolvePlutoMovie(idOrUrl: string): Promise<CinemaResolvedMovie> {
  const store = await getPlutoVodStore();
  let raw = store.rawById.get(idOrUrl);
  if (!raw) {
    const slugMatch = idOrUrl.match(/movies\/([^/?#]+)/i);
    const slug = slugMatch?.[1] || idOrUrl;
    for (const item of store.rawById.values()) {
      if (item._id === slug || item.slug === slug) {
        raw = item;
        break;
      }
    }
  }
  if (!raw?.stitched?.path) {
    throw new Error('ئەم فلیمە لە Pluto TV نەدۆزرایەوە.');
  }

  const sess = await getPlutoSession();
  const masterUrl = `${sess.stitcherServer}/v2${raw.stitched.path}?${sess.stitcherParams}&jwt=${sess.token}`;
  const mRes = await fetch(masterUrl, { signal: AbortSignal.timeout(10_000) });
  if (!mRes.ok) {
    throw new Error('نەتوانرا پەخشی Pluto TV بکرێتەوە.');
  }
  const masterTxt = await mRes.text();
  const { audioUrl, subtitleUrl } = pickLowestAudioOrMuxedFromMaster(
    masterTxt,
    mRes.url || masterUrl,
    { jwt: sess.token }
  );

  const duration = Math.max(
    60,
    Math.round((raw.duration || raw.originalContentDuration || 5400_000) / 1000)
  );

  const hasSubtitles = Boolean(subtitleUrl);
  if (subtitleUrl) {
    const cacheKey = `pluto:${raw._id}`;
    if (!subtitleLinesCache.has(cacheKey) && !plutoVttLoadingMap.has(cacheKey)) {
      const loadPromise = loadPlutoWebVttLines(subtitleUrl)
        .then((lines) => {
          if (lines.length > 0) {
            subtitleLinesCache.set(cacheKey, { lines, fetchedAt: Date.now() });
          }
          plutoVttLoadingMap.delete(cacheKey);
          return lines;
        })
        .catch(() => {
          plutoVttLoadingMap.delete(cacheKey);
          return [];
        });
      plutoVttLoadingMap.set(cacheKey, loadPromise);
    }
  }

  hlsStreamCache.set(`pluto:${raw._id}`, {
    provider: 'pluto',
    id: raw._id,
    duration,
    masterUrl,
    audioPlaylistUrl: audioUrl,
    subtitlePlaylistUrl: subtitleUrl,
    jwt: sess.token,
    aesDecryption: true,
    fetchedAt: Date.now(),
  });

  const posterObj =
    (raw.covers || []).find((c: any) => c.aspectRatio === '347:500') ||
    raw.covers?.[0] ||
    raw.featuredImage;

  return {
    provider: 'pluto',
    id: raw._id,
    title: String(raw.name || 'Pluto Movie'),
    genres: raw.genre ? [String(raw.genre)] : [],
    duration,
    durationText: formatDur(duration),
    description: raw.summary || raw.description,
    poster: posterObj?.url,
    watchUrl: `https://pluto.tv/on-demand/movies/${raw.slug || raw._id}`,
    playable: true,
    hasSubtitles,
    streamUrl: `/api/cinema/pluto/master/${encodeURIComponent(raw._id)}.m3u8`,
  };
}

export async function getPlutoMasterManifest(id: string): Promise<string> {
  let entry = hlsStreamCache.get(`pluto:${id}`);
  if (!entry || Date.now() - entry.fetchedAt > 10 * 60 * 1000) {
    await resolvePlutoMovie(id);
    entry = hlsStreamCache.get(`pluto:${id}`);
  }
  if (!entry) throw new Error('پەخشی فلیمەکە بەردەست نییە.');

  const sess = await getPlutoSession();
  const res = await fetch(entry.masterUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('نەتوانرا لیستی پەخشی Pluto TV بخوێنرێتەوە.');
  const raw = await res.text();
  const baseUrl = res.url || entry.masterUrl;

  const rewriteUri = (rawUri: string) => {
    const abs = new URL(rawUri, baseUrl);
    if (!abs.searchParams.has('jwt')) abs.searchParams.set('jwt', entry!.jwt || sess.token);
    return buildHlsProxyUrl(abs.toString());
  };

  return raw
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewriteUri(uri)}"`);
      }
      return rewriteUri(t);
    })
    .join('\n');
}

// ------------------ 3. INTERNET ARCHIVE (archive.org) ------------------

const archiveMetaCache = new Map<
  string,
  { mp4Url: string; duration: number; title: string; year?: string; description?: string; poster: string; fetchedAt: number }
>();

async function fetchArchiveCatalog(category: string, query: string): Promise<CinemaCatalogItem[]> {
  const q = query.trim();
  const cat = category || 'feature_films';
  const cacheKey = `archive:${cat}:${q.toLowerCase()}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 15 * 60 * 1000) {
    return cached.items;
  }

  let lucene = 'mediatype:(movies) AND format:(MPEG4)';
  if (!q) {
    lucene += ` AND collection:(${cat})`;
  } else {
    const safeQ = q.replace(/[()":]/g, ' ').trim();
    lucene = `mediatype:(movies) AND format:(MPEG4) AND (${safeQ})`;
  }

  const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
    lucene
  )}&fl[]=identifier,title,year,downloads&sort[]=downloads+desc&rows=36&output=json`;

  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error('نەتوانرا لیستی Archive.org بهێنرێت.');
  }

  const data = (await res.json()) as {
    response?: { docs?: Array<{ identifier: string; title?: string; year?: number }> };
  };

  const items: CinemaCatalogItem[] = (data.response?.docs || [])
    .filter((d) => d.identifier)
    .map((d) => ({
      provider: 'archive' as const,
      id: d.identifier,
      title: String(d.title || d.identifier),
      year: d.year ? String(d.year) : undefined,
      poster: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
      watchUrl: `https://archive.org/details/${encodeURIComponent(d.identifier)}`,
    }));

  catalogCache.set(cacheKey, { items, fetchedAt: Date.now() });
  return items;
}

async function resolveArchiveMovie(idOrUrl: string): Promise<CinemaResolvedMovie> {
  const m = idOrUrl.match(/archive\.org\/(?:details|embed|download)\/([^/?#]+)/i);
  const id = decodeURIComponent((m?.[1] || idOrUrl).trim());
  if (!id) throw new Error('ناسنامەی فلیمی Archive.org دیار نییە.');

  const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(id)}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error('نەتوانرا زانیاری فلیمەکە لە Archive.org بهێنرێت.');
  const meta = (await res.json()) as {
    metadata?: { title?: string; year?: string; description?: string; subject?: string | string[] };
    files?: Array<{ name?: string; format?: string; length?: string; size?: string }>;
  };

  const files = meta.files || [];
  const mp4Candidates = files
    .filter((f) => f.name && /\.mp4$/i.test(f.name) && !/\.ia\.mp4$/i.test(f.name))
    .concat(files.filter((f) => f.name && /\.mp4$/i.test(f.name)));
  const bestMp4 =
    mp4Candidates.find((f) => /h\.264|mpeg4/i.test(String(f.format || ''))) || mp4Candidates[0];
  if (!bestMp4?.name) {
    throw new Error('فایلی MP4 ی ئەم فلیمە لە Archive.org بەردەست نییە.');
  }

  const mp4Url = `https://archive.org/download/${encodeURIComponent(id)}/${bestMp4.name
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const durRaw = parseFloat(bestMp4.length || '0');
  const duration = Number.isFinite(durRaw) && durRaw > 30 ? Math.ceil(durRaw) : 5400;

  // Check for existing SRT/VTT subtitle track
  let hasSubtitles = false;
  const subFile =
    files.find((f) => f.name && /\.(srt|vtt)$/i.test(f.name) && !/\.asr\./i.test(f.name)) ||
    files.find((f) => f.name && /\.(srt|vtt)$/i.test(f.name));
  if (subFile?.name) {
    try {
      const subUrl = `https://archive.org/download/${encodeURIComponent(id)}/${subFile.name
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;
      const sr = await fetch(subUrl, { signal: AbortSignal.timeout(8000) });
      if (sr.ok) {
        const lines = parseSubtitleTextToLines(await sr.text());
        if (lines.length > 0) {
          hasSubtitles = true;
          subtitleLinesCache.set(`archive:${id}`, { lines, fetchedAt: Date.now() });
        }
      }
    } catch {
      // Fallback to audio extraction
    }
  }

  const title = String(meta.metadata?.title || id);
  const year = meta.metadata?.year ? String(meta.metadata.year) : undefined;
  const poster = `https://archive.org/services/img/${encodeURIComponent(id)}`;
  const rawSubj = meta.metadata?.subject;
  const genres = Array.isArray(rawSubj)
    ? rawSubj.slice(0, 4)
    : typeof rawSubj === 'string'
      ? rawSubj.split(/[,;]/).map((s) => s.trim()).filter(Boolean).slice(0, 4)
      : [];

  archiveMetaCache.set(id, {
    mp4Url,
    duration,
    title,
    year,
    description:
      typeof meta.metadata?.description === 'string'
        ? meta.metadata.description.replace(/<[^>]+>/g, ' ').slice(0, 260)
        : undefined,
    poster,
    fetchedAt: Date.now(),
  });

  return {
    provider: 'archive',
    id,
    title,
    year,
    duration,
    durationText: formatDur(duration),
    genres,
    poster,
    watchUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
    playable: true,
    hasSubtitles,
    streamUrl: `/api/cinema/archive/video/${encodeURIComponent(id)}`,
  };
}

export async function streamArchiveVideoProxy(
  id: string,
  req: express.Request,
  res: express.Response
) {
  let meta = archiveMetaCache.get(id);
  if (!meta) {
    await resolveArchiveMovie(id);
    meta = archiveMetaCache.get(id);
  }
  if (!meta) {
    res.status(404).end();
    return;
  }

  const headers: Record<string, string> = { 'User-Agent': UA };
  if (req.headers.range) headers.Range = String(req.headers.range);

  const upstream = await fetch(meta.mp4Url, { headers });
  if (!upstream.ok && upstream.status !== 206) {
    res.status(upstream.status).end();
    return;
  }

  res.status(upstream.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upstream.headers.get(h);
    if (val) res.setHeader(h, val);
  }
  if (!upstream.headers.get('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');

  if (!upstream.body) {
    res.end();
    return;
  }
  const { Readable } = await import('node:stream');
  Readable.fromWeb(upstream.body as never).pipe(res);
}

// ------------------ 4. ANIMEHEAVEN (animeheaven.me — Dedicated Free Anime) ------------------

const animeMetaCache = new Map<
  string,
  {
    showId: string;
    epKey: string;
    mp4Url: string;
    duration: number;
    title: string;
    year?: string;
    description?: string;
    poster?: string;
    genres: string[];
    fetchedAt: number;
  }
>();

function normalizeAhPosterUrl(rawSrc: string): string | undefined {
  const m = rawSrc.match(/image\.php\?([A-Za-z0-9_-]+)/i);
  if (m?.[1]) return `/api/cinema/anime/image/${encodeURIComponent(m[1])}`;
  return undefined;
}

async function fetchAnimeHeavenCatalog(
  category: string,
  query: string
): Promise<CinemaCatalogItem[]> {
  const q = query.trim();
  const cat = category || 'popular';
  const cacheKey = `ah:${cat}:${q.toLowerCase()}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
    return cached.items;
  }

  const targetUrl = q
    ? `https://animeheaven.me/search.php?s=${encodeURIComponent(q)}`
    : cat === 'popular'
      ? 'https://animeheaven.me/popular.php'
      : `https://animeheaven.me/tags.php?tag=${encodeURIComponent(cat)}`;

  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error('نەتوانرا لیستی ئەنیمییەکان لە AnimeHeaven بهێنرێت.');
  const html = await res.text();

  const items: CinemaCatalogItem[] = [];
  const seen = new Set<string>();

  if (cat === 'popular' && !q) {
    // Popular page uses <div class='chart bc1'> cards
    const cardRe =
      /<div class=['"]chartimg['"][\s\S]*?<a href=['"]anime\.php\?([A-Za-z0-9]+)['"][^>]*><img[^>]+src=['"]([^'"]+)['"][^>]*alt=['"]([^'"]*)['"]/gi;
    for (const m of html.matchAll(cardRe)) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        provider: 'animeheaven',
        id,
        title: m[3]?.trim() || 'Anime',
        poster: normalizeAhPosterUrl(m[2]),
        watchUrl: `https://animeheaven.me/anime.php?${id}`,
      });
      if (items.length >= 48) break;
    }
  } else {
    // Tag & search pages use <div class='similarimg'> cards
    const cardRe =
      /<a href=['"]anime\.php\?([A-Za-z0-9]+)['"][^>]*><img[^>]+src=['"]([^'"]+)['"][^>]*alt=['"]([^'"]*)['"]/gi;
    for (const m of html.matchAll(cardRe)) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        provider: 'animeheaven',
        id,
        title: m[3]?.trim() || 'Anime',
        poster: normalizeAhPosterUrl(m[2]),
        watchUrl: `https://animeheaven.me/anime.php?${id}`,
      });
      if (items.length >= 48) break;
    }
  }

  catalogCache.set(cacheKey, { items, fetchedAt: Date.now() });
  return items;
}

async function resolveAnimeHeavenMovie(idOrUrl: string): Promise<CinemaResolvedMovie> {
  const m = idOrUrl.match(/anime\.php\?([A-Za-z0-9]+)/i);
  const showId = (m?.[1] || idOrUrl).trim();
  if (!showId) throw new Error('ناسنامەی ئەنیمییەکە دیار نییە.');

  const cached = animeMetaCache.get(showId);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
    return {
      provider: 'animeheaven',
      id: cached.showId,
      title: cached.title,
      year: cached.year,
      duration: cached.duration,
      durationText: formatDur(cached.duration),
      genres: cached.genres,
      description: cached.description,
      poster: cached.poster,
      watchUrl: `https://animeheaven.me/anime.php?${cached.showId}`,
      playable: true,
      hasSubtitles: false,
      streamUrl: `/api/cinema/anime/video/${encodeURIComponent(cached.showId)}`,
    };
  }

  const showRes = await fetch(`https://animeheaven.me/anime.php?${encodeURIComponent(showId)}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(10_000),
  });
  if (!showRes.ok) throw new Error('نەتوانرا زانیاری ئەنیمییەکە بهێنرێت.');
  const showHtml = await showRes.text();

  const title =
    showHtml.match(/<div class=['"]infotitle[^'"]*['"]>([^<]+)<\/div>/i)?.[1]?.trim() ||
    showHtml.match(/<title>([^|<]+)/i)?.[1]?.trim() ||
    'Anime';
  const year = showHtml.match(/Year:\s*<div[^>]*>(\d{4})<\/div>/i)?.[1];
  const description = showHtml
    .match(/<div class=['"]infodes[^'"]*['"]>([\s\S]*?)<\/div>/i)?.[1]
    ?.replace(/<[^>]+>/g, ' ')
    .trim();
  const posterMatch = showHtml.match(/src=['"](image\.php\?[A-Za-z0-9_-]+)['"]/i)?.[1];
  const poster = posterMatch ? normalizeAhPosterUrl(posterMatch) : undefined;
  const genres = [...showHtml.matchAll(/tags\.php\?tag=[^'"]+[^>]*><div[^>]*>([^<]+)<\/div>/gi)]
    .map((g) => g[1].trim())
    .slice(0, 4);

  // Pick the first / movie episode key (usually Episode 1 or the full movie)
  const epKeys = [...showHtml.matchAll(/id\s*=\s*["']([a-f0-9]{20,})["']/gi)].map((x) => x[1]);
  const epKey = epKeys[epKeys.length - 1] || epKeys[0];
  if (!epKey) {
    throw new Error('لینکی ڤیدیۆی ئەم ئەنیمییە بەردەست نییە.');
  }

  const gateRes = await fetch('https://animeheaven.me/gate.php', {
    headers: {
      'User-Agent': UA,
      Cookie: `key=${epKey}`,
      Referer: `https://animeheaven.me/anime.php?${showId}`,
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!gateRes.ok) throw new Error('نەتوانرا پەخشی ئەم ئەنیمییە بکرێتەوە.');
  const gateHtml = (await gateRes.text()).replace(/<!--[\s\S]*?-->/g, '');
  const videoBlock = gateHtml.match(/<video[\s\S]*?<\/video>/i)?.[0] || gateHtml;
  const mp4Candidates = [...videoBlock.matchAll(/<source[^>]+src=['"]([^'"]+)['"]/gi)]
    .map((x) => x[1])
    .filter((u) => /\.mp4/i.test(u) && !u.includes('&bot') && !u.includes('&error'));

  const mp4Url = mp4Candidates[0];
  if (!mp4Url) {
    throw new Error('فایلی ڤیدیۆی ئەم ئەنیمییە نەدۆزرایەوە.');
  }

  // Probe actual video duration via ffprobe quickly (defaults cleanly if slow)
  let duration = 1440;
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-headers',
        `Referer: https://animeheaven.me/\r\nUser-Agent: ${UA}\r\n`,
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        mp4Url,
      ],
      { timeout: 6000 }
    );
    const parsedDur = parseFloat(stdout.trim());
    if (Number.isFinite(parsedDur) && parsedDur > 30) {
      duration = Math.ceil(parsedDur);
    }
  } catch {
    // Keep sensible default
  }

  animeMetaCache.set(showId, {
    showId,
    epKey,
    mp4Url,
    duration,
    title,
    year,
    description,
    poster,
    genres,
    fetchedAt: Date.now(),
  });

  return {
    provider: 'animeheaven',
    id: showId,
    title,
    year,
    duration,
    durationText: formatDur(duration),
    genres,
    description,
    poster,
    watchUrl: `https://animeheaven.me/anime.php?${showId}`,
    playable: true,
    hasSubtitles: false,
    streamUrl: `/api/cinema/anime/video/${encodeURIComponent(showId)}`,
  };
}

export async function streamAnimeVideoProxy(
  showId: string,
  req: express.Request,
  res: express.Response
) {
  let meta = animeMetaCache.get(showId);
  if (!meta || Date.now() - meta.fetchedAt > 10 * 60 * 1000) {
    await resolveAnimeHeavenMovie(showId);
    meta = animeMetaCache.get(showId);
  }
  if (!meta) {
    res.status(404).end();
    return;
  }

  const headers: Record<string, string> = {
    'User-Agent': UA,
    Referer: 'https://animeheaven.me/',
  };
  if (req.headers.range) headers.Range = String(req.headers.range);

  const upstream = await fetch(meta.mp4Url, { headers });
  if (!upstream.ok && upstream.status !== 206) {
    res.status(upstream.status).end();
    return;
  }

  res.status(upstream.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upstream.headers.get(h);
    if (val) res.setHeader(h, val);
  }
  if (!upstream.headers.get('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');

  if (!upstream.body) {
    res.end();
    return;
  }
  const { Readable } = await import('node:stream');
  Readable.fromWeb(upstream.body as never).pipe(res);
}

export async function streamAnimeImageProxy(imgId: string, res: express.Response) {
  const safeId = imgId.replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId) {
    res.status(404).end();
    return;
  }
  const upstream = await fetch(`https://animeheaven.me/image.php?${safeId}`, {
    headers: { 'User-Agent': UA, Referer: 'https://animeheaven.me/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!upstream.ok) {
    res.status(upstream.status).end();
    return;
  }
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(Buffer.from(await upstream.arrayBuffer()));
}

// ------------------ 5. ASIANCRUSH KOREAN CINEMA (asiancrush.com — Korean Movies Only) ------------------

const MP_KEY_TAG = 'd0e5a4cf1b791825734aadfe874b3ccf';
const MP_KEY_RESP = 'e85c33e2d7333ad30dce716633d3b775';
const AC_APP_TAG = 'Cinedigm-India-Asiancrush';

function mpCryptoJsEncrypt(plain: string, pass: string): string {
  const salt = crypto.randomBytes(8);
  const passBuf = Buffer.from(pass, 'utf8');
  let derived = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  while (derived.length < 48) {
    const h = crypto.createHash('md5');
    h.update(prev);
    h.update(passBuf);
    h.update(salt);
    prev = h.digest();
    derived = Buffer.concat([derived, prev]);
  }
  const enc = crypto.createCipheriv(
    'aes-256-cbc',
    derived.subarray(0, 32),
    derived.subarray(32, 48)
  );
  return Buffer.concat([
    Buffer.from('Salted__'),
    salt,
    enc.update(Buffer.from(plain, 'utf8')),
    enc.final(),
  ]).toString('base64');
}

function mpDecryptResp(buf: Buffer): string {
  const key = crypto
    .createHash('sha256')
    .update(MP_KEY_RESP)
    .digest('base64')
    .substring(0, 32);
  const dec = crypto.createDecipheriv('aes-256-ctr', Buffer.from(key, 'utf8'), buf.subarray(0, 16));
  return Buffer.concat([dec.update(buf.subarray(16)), dec.final()]).toString('utf8');
}

async function mpApiGet(targetUrl: string): Promise<any> {
  const r = await fetch('https://www.asiancrush.com/api/get', {
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json',
      cauth: crypto.createHash('md5').update(AC_APP_TAG).digest('hex'),
      'mp-tag': mpCryptoJsEncrypt(targetUrl, MP_KEY_TAG),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error('نەتوانرا زانیاری فلیمە کۆرییەکان بهێنرێت.');
  const j = (await r.json()) as any;
  if (j?.data?.data && Array.isArray(j.data.data)) {
    return JSON.parse(mpDecryptResp(Buffer.from(j.data.data)));
  }
  return j;
}

function cleanMpShelfUrl(u: string): string {
  return u
    .replace(/__JTV__ITEM__TYPE__/g, 'vod')
    .replace(/__JTV__UI__DESIGN__TYPE__/g, 'landscape')
    .replace(/__JTV__PROFILE__ID__/g, '')
    .replace(/__JTV__PROFILE__RATING__/g, '');
}

function isKoreanFreeMovie(item: any): boolean {
  if (!item?.id) return false;
  if (item.type === 'episodic' || item.type === 'episode') return false;
  if (item.subscriber_type && item.subscriber_type !== 'free') return false;
  const lang = String(item.language || '').toLowerCase();
  const country = String(item.country_of_origin || item.country || '').toLowerCase();
  return lang === 'ko' || country.includes('korea');
}

function mapAsianCrushItem(it: any): CinemaCatalogItem {
  const durMs = Number(it.duration || 0);
  const durSec = durMs > 10000 ? Math.round(durMs / 1000) : Math.round(durMs);
  const poster =
    it.thumb_port_hd ||
    it.stnd_port_back ||
    it.poster ||
    it.thumbnail ||
    it.thumb_land ||
    it.title_image?.url;
  const slug = String(it.title || 'movie')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return {
    provider: 'asiancrush',
    id: String(it.id),
    title: String(it.title || 'Korean Movie'),
    year: it.pub_year ? String(it.pub_year) : undefined,
    durationText: durSec > 60 ? formatDur(durSec) : undefined,
    poster,
    watchUrl: `https://www.asiancrush.com/video/${slug}/${it.id}`,
  };
}

let koreanStore: { rawMovies: any[]; fetchedAt: number } | null = null;

async function getKoreanMoviesStore(): Promise<any[]> {
  if (koreanStore && Date.now() - koreanStore.fetchedAt < 20 * 60 * 1000) {
    return koreanStore.rawMovies;
  }

  const seen = new Map<string, any>();

  // Load across movies, home, and genres shelves + seed searches
  await Promise.all(
    ['movies', 'home', 'genres'].map(async (navPath) => {
      try {
        const nav = await mpApiGet(
          `https://metax.api.matchpoint.tv/metax/6.0/c_asiancrush/shelf/nav/${navPath}/0?device=web&jloc=us`
        );
        await Promise.all(
          (nav?.subCategories || []).map(async (sc: any) => {
            if (!sc?.url) return;
            try {
              const sd = await mpApiGet(cleanMpShelfUrl(sc.url));
              const arr = Array.isArray(sd) ? sd : sd?.result || sd?.data || [];
              for (const it of arr) {
                if (isKoreanFreeMovie(it)) seen.set(it.id, it);
              }
            } catch {
              // skip individual shelf timeout
            }
          })
        );
      } catch {
        // skip
      }
    })
  );

  // Enrich with Korean keyword searches in parallel
  await Promise.all(
    ['korea', 'seoul', 'love', 'wedding', 'secret', 'night', 'murder', 'king'].map(async (q) => {
      try {
        const sr = await mpApiGet(
          `https://metax.api.matchpoint.tv/metax/6.0/c_asiancrush/feed/filter/v2/sfuzzy?device=web&live=true&search=${encodeURIComponent(
            q
          )}&skip=0&limit=50&size=max&jloc=us`
        );
        for (const it of sr?.result || []) {
          if (isKoreanFreeMovie(it)) seen.set(it.id, it);
        }
      } catch {
        // skip
      }
    })
  );

  const rawMovies = [...seen.values()];
  koreanStore = { rawMovies, fetchedAt: Date.now() };
  return rawMovies;
}

async function fetchAsianCrushKoreanCatalog(
  category: string,
  query: string
): Promise<CinemaCatalogItem[]> {
  const q = query.trim().toLowerCase();
  const cat = (category || 'all').toLowerCase();
  const rawMovies = await getKoreanMoviesStore();

  let list = rawMovies;
  if (q) {
    // Also do live fuzzy search restricted to Korean free movies
    let liveHits: any[] = [];
    try {
      const sr = await mpApiGet(
        `https://metax.api.matchpoint.tv/metax/6.0/c_asiancrush/feed/filter/v2/sfuzzy?device=web&live=true&search=${encodeURIComponent(
          q
        )}&skip=0&limit=40&size=max&jloc=us`
      );
      liveHits = (sr?.result || []).filter(isKoreanFreeMovie);
    } catch {
      // ignore
    }
    const localHits = rawMovies.filter((m) =>
      `${m.title || ''} ${m.small_description || ''} ${(m.genres || []).join(' ')}`
        .toLowerCase()
        .includes(q)
    );
    const merged = new Map<string, any>();
    for (const m of [...liveHits, ...localHits]) merged.set(m.id, m);
    list = [...merged.values()];
  } else if (cat !== 'all') {
    list = rawMovies.filter((m) => {
      const g = (m.genres || []).join(' ').toLowerCase();
      if (cat === 'thriller') return g.includes('thriller') || g.includes('crime') || g.includes('mystery');
      return g.includes(cat);
    });
  }

  return list.slice(0, 60).map(mapAsianCrushItem);
}

async function resolveAsianCrushMovie(idOrUrl: string): Promise<CinemaResolvedMovie> {
  const urlMatch = idOrUrl.match(/asiancrush\.com\/(?:video|series)\/(?:[^/]+\/)?([a-f0-9]{20,})/i);
  const id = (urlMatch?.[1] || idOrUrl).trim();
  if (!id) throw new Error('ناسنامەی فلیمە کۆرییەکە دیار نییە.');

  const media = await mpApiGet(
    `https://metax.api.matchpoint.tv/metax/6.0/c_asiancrush/media/${encodeURIComponent(id)}?jloc=us`
  );
  if (media?.err_code && media.err_code !== 0) {
    throw new Error('ئەم فلیمە لە AsianCrush پێویستی بە ئەندامێتی هەیە، فلیمێکی تر هەڵبژێرە.');
  }

  const masterUrl: string | undefined = media?.url;
  const det = media?.details || {};
  const durMs = Number(media?.duration || det.duration || 5400_000);
  const duration = Math.max(
    60,
    durMs > 10000 ? Math.round(durMs / 1000) : Math.round(durMs)
  );

  // Check subtitle tracks (.vtt / .srt)
  let hasSubtitles = false;
  const fullStr = JSON.stringify(media);
  const subUrls = [
    media?.subtitle_url,
    media?.cc_url_vtt,
    ...(fullStr.match(/https?:\/\/[^"]+\.(?:srt|vtt)(?:\?[^"]*)?/gi) || []),
  ].filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));

  // Prefer SRT over VTT if available
  const orderedSubs = [
    ...subUrls.filter((u) => /\.srt/i.test(u)),
    ...subUrls.filter((u) => /\.vtt/i.test(u)),
  ];

  const [subResult, masterFetch] = await Promise.allSettled([
    (async () => {
      for (const sUrl of orderedSubs) {
        try {
          const sr = await fetch(sUrl, { signal: AbortSignal.timeout(5000) });
          if (sr.ok) {
            const lines = parseSubtitleTextToLines(await sr.text());
            if (lines.length > 0) return lines;
          }
        } catch {
          // try next
        }
      }
      return [] as YouTubeCaptionLine[];
    })(),
    masterUrl
      ? fetch(masterUrl, { signal: AbortSignal.timeout(5000) }).then(async (r) =>
          r.ok ? { url: r.url || masterUrl, text: await r.text() } : null
        )
      : Promise.resolve(null),
  ]);

  if (subResult.status === 'fulfilled' && subResult.value.length > 0) {
    hasSubtitles = true;
    subtitleLinesCache.set(`asiancrush:${id}`, { lines: subResult.value, fetchedAt: Date.now() });
  }

  if (masterUrl) {
    let audioPlaylistUrl: string | undefined;
    if (masterFetch.status === 'fulfilled' && masterFetch.value?.text) {
      audioPlaylistUrl = pickLowestAudioOrMuxedFromMaster(
        masterFetch.value.text,
        masterFetch.value.url
      ).audioUrl;
    }
    hlsStreamCache.set(`asiancrush:${id}`, {
      provider: 'asiancrush',
      id,
      duration,
      masterUrl,
      audioPlaylistUrl: audioPlaylistUrl || masterUrl,
      fetchedAt: Date.now(),
    });
  }

  const poster =
    det.thumb_port_hd ||
    det.stnd_port_back ||
    det.poster ||
    det.thumbnail ||
    media?.movie_thumb;
  const title = String(media?.title || det.title || 'Korean Movie');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  return {
    provider: 'asiancrush',
    id,
    title,
    year: det.pub_year ? String(det.pub_year) : undefined,
    duration,
    durationText: formatDur(duration),
    genres: Array.isArray(det.genres) ? det.genres.slice(0, 4) : ['Korean'],
    description: det.small_description || det.description,
    poster,
    watchUrl: `https://www.asiancrush.com/video/${slug}/${id}`,
    playable: Boolean(masterUrl),
    hasSubtitles,
    streamUrl: masterUrl ? buildHlsProxyUrl(masterUrl) : undefined,
  };
}

// ------------------ Unified Public API ------------------

export async function fetchCinemaCatalog(params: {
  provider: CinemaProvider;
  category?: string;
  query?: string;
}): Promise<{
  categories: Array<{ id: string; label: string }>;
  items: CinemaCatalogItem[];
}> {
  const { provider, category = '', query = '' } = params;
  const categories = PROVIDER_CATEGORIES[provider] || [];

  if (provider === 'plex') {
    const items = await fetchPlexCatalog({ category, query });
    return {
      categories,
      items: items.map((m) => ({
        provider: 'plex',
        id: m.id,
        vodId: m.vodId,
        title: m.title,
        year: m.year,
        poster: m.poster,
        watchUrl: m.plexUrl,
      })),
    };
  }
  if (provider === 'tubi') {
    return { categories, items: await fetchTubiCatalog(category, query) };
  }
  if (provider === 'pluto') {
    return { categories, items: await fetchPlutoCatalog(category, query) };
  }
  if (provider === 'archive') {
    return { categories, items: await fetchArchiveCatalog(category, query) };
  }
  if (provider === 'animeheaven') {
    return { categories, items: await fetchAnimeHeavenCatalog(category, query) };
  }
  return { categories, items: await fetchAsianCrushKoreanCatalog(category, query) };
}

export async function resolveCinemaMovie(params: {
  provider: CinemaProvider;
  idOrUrl: string;
  vodId?: string;
}): Promise<CinemaResolvedMovie> {
  const { provider, idOrUrl, vodId } = params;

  if (provider === 'plex') {
    const d = await resolvePlexMovie({ slugOrUrl: idOrUrl, vodId });
    return {
      provider: 'plex',
      id: d.vodId || idOrUrl,
      vodId: d.vodId,
      title: d.title,
      year: d.year,
      duration: d.duration,
      durationText: d.durationText,
      genres: d.genres,
      description: d.description,
      poster: d.poster,
      watchUrl: d.watchUrl,
      playable: d.playable,
      hasSubtitles: d.hasSubtitles,
      streamUrl: d.streamUrl,
    };
  }
  if (provider === 'tubi') return await resolveTubiMovie(idOrUrl);
  if (provider === 'pluto') return await resolvePlutoMovie(idOrUrl);
  if (provider === 'archive') return await resolveArchiveMovie(idOrUrl);
  if (provider === 'animeheaven') return await resolveAnimeHeavenMovie(idOrUrl);
  return await resolveAsianCrushMovie(idOrUrl);
}

export async function subtitleCinemaChunk(params: {
  provider: CinemaProvider;
  movieId: string;
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<{ cues: ServerCue[]; method: 'captions' | 'multimodal' }> {
  const { provider, movieId, startSec, endSec, dialect, bilingual, diarize, priorContext } = params;

  if (provider === 'plex') {
    return await subtitlePlexChunk({
      vodId: movieId,
      startSec,
      endSec,
      dialect,
      bilingual,
      diarize,
      priorContext,
    });
  }

  // 1. Check cached SRT / WebVTT subtitle lines for Tubi, Pluto, Archive, AsianCrush
  const subKey = `${provider}:${movieId}`;
  if (!subtitleLinesCache.has(subKey) && plutoVttLoadingMap.has(subKey)) {
    await plutoVttLoadingMap.get(subKey);
  }
  const subEntry = subtitleLinesCache.get(subKey);
  if (subEntry && subEntry.lines.length > 0) {
    const windowLines = subEntry.lines.filter(
      (l) => l.end > startSec && l.start < endSec
    );
    if (windowLines.length === 0) {
      return { cues: [], method: 'captions' };
    }
    const cues = await subtitleTimedLinesWindow({
      lines: subEntry.lines,
      startSec,
      endSec,
      dialect,
      bilingual,
      diarize,
      priorContext,
    });
    return { cues, method: 'captions' };
  }

  // 2. Archive.org & AnimeHeaven direct MP4 audio extraction window with prefetching
  if (provider === 'archive' || provider === 'animeheaven') {
    let mp4Url: string | undefined;
    let totalDur = 0;
    let extraHeaders: string | undefined;

    if (provider === 'archive') {
      let meta = archiveMetaCache.get(movieId);
      if (!meta) {
        await resolveArchiveMovie(movieId);
        meta = archiveMetaCache.get(movieId);
      }
      mp4Url = meta?.mp4Url;
      totalDur = meta?.duration || 0;
    } else {
      let meta = animeMetaCache.get(movieId);
      if (!meta) {
        await resolveAnimeHeavenMovie(movieId);
        meta = animeMetaCache.get(movieId);
      }
      mp4Url = meta?.mp4Url;
      totalDur = meta?.duration || 0;
      extraHeaders = `Referer: https://animeheaven.me/\r\nUser-Agent: ${UA}\r\n`;
    }

    if (!mp4Url) throw new Error('فایلی ڤیدیۆکە بەردەست نییە.');

    const fetchDirectClip = (s: number, e: number): Promise<Buffer> => {
      const cacheKey = `${provider}:${movieId}:${Math.floor(s)}:${Math.ceil(e)}`;
      const now = Date.now();
      for (const [k, v] of directAudioWindowCache.entries()) {
        if (now - v.createdAt > 5 * 60 * 1000) directAudioWindowCache.delete(k);
      }
      while (directAudioWindowCache.size >= 8) {
        const oldest = directAudioWindowCache.keys().next().value;
        if (!oldest) break;
        directAudioWindowCache.delete(oldest);
      }
      const existing = directAudioWindowCache.get(cacheKey);
      if (existing) return existing.promise;

      const promise = (async () => {
        const dur = Math.max(5, Math.ceil(e - s + 1));
        const tmpOut = path.join(os.tmpdir(), `mp4-${crypto.randomUUID()}.mp3`);
        try {
          const ffArgs = ['-y', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '2'];
          if (extraHeaders) {
            ffArgs.push('-headers', extraHeaders);
          }
          ffArgs.push(
            '-ss',
            String(Math.max(0, s)),
            '-t',
            String(dur),
            '-i',
            mp4Url!,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '32k',
            tmpOut
          );
          await execFileAsync('ffmpeg', ffArgs, { timeout: 30_000 });
          return await fsp.readFile(tmpOut);
        } finally {
          await fsp.unlink(tmpOut).catch(() => {});
        }
      })().catch((err) => {
        directAudioWindowCache.delete(cacheKey);
        throw err;
      });
      directAudioWindowCache.set(cacheKey, { promise, createdAt: now });
      return promise;
    };

    const mp3Buffer = await fetchDirectClip(startSec, endSec);

    // Prefetch next chunk in parallel while Gemini processes this chunk
    const step = Math.max(30, Math.round(endSec - startSec));
    if (totalDur <= 0 || endSec < totalDur) {
      const nextStart = endSec;
      const nextEnd = totalDur > 0 ? Math.min(totalDur, endSec + step) : endSec + step;
      if (nextEnd > nextStart + 1) {
        void fetchDirectClip(nextStart, nextEnd).catch(() => {});
      }
    }

    if (mp3Buffer.length < 1000) return { cues: [], method: 'multimodal' };
    const cues = await subtitleInlineAudioBuffer({
      audioBuffer: mp3Buffer,
      mimeType: 'audio/mp3',
      clipBaseSec: startSec,
      startSec,
      endSec,
      dialect,
      bilingual,
      diarize,
      priorContext,
    });
    return { cues, method: 'multimodal' };
  }

  // 3. HLS audio extraction for Tubi, Pluto, AsianCrush
  const streamKey = `${provider}:${movieId}`;
  let entry = hlsStreamCache.get(streamKey);
  if (!entry || !entry.audioPlaylistUrl || Date.now() - entry.fetchedAt > 10 * 60 * 1000) {
    await resolveCinemaMovie({ provider, idOrUrl: movieId });
    entry = hlsStreamCache.get(streamKey);
  }
  if (!entry?.audioPlaylistUrl) {
    throw new Error('دەنگی فلیمەکە بەردەست نییە بۆ وەرگێڕان.');
  }

  let clip: { mp3Buffer: Buffer; clipBaseSec: number };
  try {
    clip = await getOrFetchHlsAudioWindow(streamKey, entry.audioPlaylistUrl, startSec, endSec);
  } catch {
    hlsPlaylistCache.delete(streamKey);
    await resolveCinemaMovie({ provider, idOrUrl: movieId });
    entry = hlsStreamCache.get(streamKey);
    if (!entry?.audioPlaylistUrl) throw new Error('نەتوانرا دەنگی فلیمەکە بهێنرێت.');
    clip = await getOrFetchHlsAudioWindow(streamKey, entry.audioPlaylistUrl, startSec, endSec);
  }

  // Background prefetch next chunk's audio
  const step = Math.max(30, Math.round(endSec - startSec));
  if (entry.duration <= 0 || endSec < entry.duration) {
    const nextStart = endSec;
    const nextEnd = entry.duration > 0 ? Math.min(entry.duration, endSec + step) : endSec + step;
    if (nextEnd > nextStart + 1 && entry.audioPlaylistUrl) {
      void getOrFetchHlsAudioWindow(streamKey, entry.audioPlaylistUrl, nextStart, nextEnd).catch(
        () => {}
      );
    }
  }

  if (clip.mp3Buffer.length < 1000) {
    return { cues: [], method: 'multimodal' };
  }

  const cues = await subtitleInlineAudioBuffer({
    audioBuffer: clip.mp3Buffer,
    mimeType: 'audio/mp3',
    clipBaseSec: clip.clipBaseSec,
    startSec,
    endSec,
    dialect,
    bilingual,
    diarize,
    priorContext,
  });
  return { cues, method: 'multimodal' };
}

export async function handleHlsProxyRequest(
  rawUrl: string,
  res: express.Response
): Promise<void> {
  if (!isAllowedCinemaProxyHost(rawUrl)) {
    res.status(403).send('Forbidden host');
    return;
  }

  const upstream = await fetch(rawUrl, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!upstream.ok) {
    res.status(upstream.status).end();
    return;
  }

  const contentType = upstream.headers.get('content-type') || '';
  const isPlaylist =
    rawUrl.includes('.m3u8') ||
    /mpegurl/i.test(contentType);

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (isPlaylist) {
    const text = await upstream.text();
    const baseUrl = upstream.url || rawUrl;
    const origUrlObj = new URL(rawUrl);
    const jwtParam = origUrlObj.searchParams.get('jwt');

    const rewriteUri = (u: string) => {
      const abs = new URL(u, baseUrl);
      if (
        jwtParam &&
        !abs.searchParams.has('jwt') &&
        (abs.hostname.includes('pluto.tv') || abs.hostname.includes('plutotv.net'))
      ) {
        abs.searchParams.set('jwt', jwtParam);
      }
      return buildHlsProxyUrl(abs.toString());
    };

    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewriteUri(uri)}"`);
        }
        return rewriteUri(t);
      })
      .join('\n');

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.send(rewritten);
    return;
  }

  if (contentType) res.setHeader('Content-Type', contentType);
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.setHeader('Content-Length', String(buf.length));
  res.send(buf);
}
