import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  subtitleInlineAudioBuffer,
  subtitleTimedLinesWindow,
  type Dialect,
  type ServerCue,
  type YouTubeCaptionLine,
} from './gemini.ts';

const execFileAsync = promisify(execFile);

const PLEX_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const PLEX_CLIENT_ID = 'pasar-kurdish-studio-v1';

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

export const PLEX_CATEGORIES: Array<{ id: string; label: string; path: string }> = [
  { id: 'featured', label: 'هەموو', path: 'movies-and-shows' },
  { id: 'action', label: 'ئەکشن', path: 'on-demand/category/action' },
  { id: 'drama', label: 'دراما', path: 'on-demand/category/drama' },
  { id: 'comedy', label: 'کۆمیدی', path: 'on-demand/category/comedy' },
  { id: 'thriller', label: 'هەستبزوێن', path: 'on-demand/category/thriller' },
  { id: 'horror', label: 'ترسناک', path: 'on-demand/category/horror' },
  { id: 'sci-fi', label: 'خەیاڵی زانستی', path: 'on-demand/category/sci-fi' },
  { id: 'crime', label: 'تاوان', path: 'on-demand/category/crime' },
  { id: 'documentary', label: 'دۆکیومێنتاری', path: 'on-demand/category/documentary' },
  { id: 'animation', label: 'ئەنیمەیشن', path: 'on-demand/category/animation' },
];

const catalogCache = new Map<string, { items: PlexMovieItem[]; fetchedAt: number }>();
let cachedToken: { token: string; fetchedAt: number } | null = null;

interface PlexStreamEntry {
  vodId: string;
  title: string;
  duration: number;
  drm: boolean;
  hlsPartKey?: string;
  masterUrl?: string;
  audioPlaylistUrl?: string;
  fetchedAt: number;
}

interface PlexPlaylistEntry {
  playlistUrl: string;
  segments: Array<{ uri: string; start: number; dur: number }>;
  initBuf: Buffer;
  isFmp4: boolean;
  totalDuration: number;
  fetchedAt: number;
}

const plexStreamCache = new Map<string, PlexStreamEntry>();
const plexSubCache = new Map<string, { lines: YouTubeCaptionLine[]; fetchedAt: number }>();
const plexPlaylistCache = new Map<string, PlexPlaylistEntry>();
const plexAudioPrefetchCache = new Map<
  string,
  { promise: Promise<{ mp3Buffer: Buffer; clipBaseSec: number }>; createdAt: number }
>();

function decodeEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function formatDurationText(totalSec: number): string {
  if (!totalSec || totalSec <= 0) return '';
  const mins = Math.round(totalSec / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function parseSrtToLines(srt: string): YouTubeCaptionLine[] {
  const normalized = srt.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const lines: YouTubeCaptionLine[] = [];

  const toSec = (token: string): number => {
    const clean = token.trim().replace(',', '.');
    const parts = clean.split(':').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2 && parts.every(Number.isFinite)) {
      return parts[0] * 60 + parts[1];
    }
    return 0;
  };

  for (const block of blocks) {
    const rawLines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const tIdx = rawLines.findIndex((l) => l.includes('-->'));
    if (tIdx === -1) continue;
    const [sRaw, eRaw] = rawLines[tIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const start = toSec(sRaw);
    const end = Math.max(start + 0.4, toSec(eRaw));
    const text = rawLines
      .slice(tIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) {
      lines.push({
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text,
      });
    }
  }
  return lines;
}

async function getAnonymousPlexToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedToken && Date.now() - cachedToken.fetchedAt < 15 * 60 * 1000) {
    return cachedToken.token;
  }

  const res = await fetch('https://clients.plex.tv/api/v2/users/anonymous', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'X-Plex-Client-Identifier': PLEX_CLIENT_ID,
      'X-Plex-Product': 'Plex Web',
      'X-Plex-Version': '4.138.0',
      'X-Plex-Platform': 'Chrome',
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`نەتوانرا پەیوەندی بە Plex بکرێت (کۆدی ${res.status}).`);
  }

  const data = (await res.json()) as { authToken?: string };
  if (!data.authToken) {
    throw new Error('نەتوانرا کۆدی کاتی Plex وەربگیرێت.');
  }

  cachedToken = { token: data.authToken, fetchedAt: Date.now() };
  return data.authToken;
}

function parsePlexMoviesHtml(html: string): PlexMovieItem[] {
  const matches = [
    ...html.matchAll(/<a[^>]+aria-label="([^"]+)"[^>]+href="(\/movie\/[^"]+)"[^>]*>/g),
  ];
  const results: PlexMovieItem[] = [];
  const seen = new Set<string>();

  for (const m of matches) {
    const tag = m[0];
    const label = decodeEntities(m[1]);
    const slug = m[2].split('?')[0];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const vodId = tag.match(/data-id="tv\.plex\.provider\.vod-([a-f0-9]+)"/i)?.[1];
    const startIdx = m.index ?? 0;
    const slice = html.slice(startIdx, startIdx + 2600);
    const imgMatch = slice.match(/https:\/\/images\.plex\.tv\/photo\?[^"\s,]+/);
    const poster = imgMatch
      ? decodeEntities(imgMatch[0]).replace(/size=small-\d+/g, 'size=medium-360')
      : undefined;

    let year = label.match(/\((\d{4})\)\s*$/)?.[1];
    const title = year ? label.replace(/\s*\(\d{4}\)\s*$/, '').trim() : label;
    if (!year) {
      year = slug.match(/-(19\d{2}|20\d{2})(?:-\d+)?$/)?.[1];
    }

    const plexUrl = `https://watch.plex.tv${slug}`;
    results.push({
      id: slug.replace(/^\/movie\//, ''),
      vodId,
      title,
      year,
      slug,
      plexUrl,
      watchUrl: plexUrl,
      poster,
    });
  }

  return results;
}

export async function fetchPlexCatalog(params: {
  category?: string;
  query?: string;
}): Promise<PlexMovieItem[]> {
  const query = (params.query || '').trim();
  const categoryId = (params.category || 'featured').trim();
  const cacheKey = query ? `search:${query.toLowerCase()}` : `cat:${categoryId}`;

  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
    return cached.items;
  }

  let targetUrl: string;
  if (query) {
    targetUrl = `https://watch.plex.tv/search?query=${encodeURIComponent(query)}`;
  } else {
    const cat = PLEX_CATEGORIES.find((c) => c.id === categoryId) || PLEX_CATEGORIES[0];
    targetUrl = `https://watch.plex.tv/${cat.path}`;
  }

  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': PLEX_UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`نەتوانرا لیستی فلیمەکانی Plex بهێنرێت (کۆدی ${res.status}).`);
  }

  const html = await res.text();
  const items = parsePlexMoviesHtml(html);
  catalogCache.set(cacheKey, { items, fetchedAt: Date.now() });
  return items;
}

export function normalizePlexMovieUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith('/movie/') || trimmed.startsWith('/watch/movie/')) {
    const clean = trimmed.replace(/^\/watch/, '').split('?')[0];
    return `https://watch.plex.tv${clean}`;
  }
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.includes('/') && /^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return `https://watch.plex.tv/movie/${trimmed}`;
  }

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withProto);
  const host = url.hostname.toLowerCase();
  if (!host.endsWith('plex.tv')) {
    throw new Error('ئەمە لینکی فلیمێکی Plex نییە.');
  }

  const slugMatch = url.pathname.match(
    /(?:\/[a-z]{2}(?:-[A-Z]{2})?)?(?:\/watch)?(\/movie\/[A-Za-z0-9_-]+)/
  );
  if (slugMatch?.[1]) {
    return `https://watch.plex.tv${slugMatch[1]}`;
  }

  throw new Error('تکایە لینکی فلیمێکی دیاریکراوی Plex دابنێ (وەک watch.plex.tv/movie/...).');
}

function pickBestAudioOrVideoPlaylist(masterManifest: string, baseUrl: string): string | undefined {
  // Prefer dedicated AUDIO rendition when present (super lightweight & clean!)
  const audioMatch = masterManifest.match(
    /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"/i
  );
  if (audioMatch?.[1]) {
    return new URL(audioMatch[1], baseUrl).toString();
  }

  // Otherwise pick the lowest-bandwidth muxed stream for fast audio extraction
  const lines = masterManifest.split(/\r?\n/);
  let lowestBw = Infinity;
  let chosenUri: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/)?.[1] || Infinity);
      const next = lines[i + 1]?.trim();
      if (next && !next.startsWith('#') && bw < lowestBw) {
        lowestBw = bw;
        chosenUri = new URL(next, baseUrl).toString();
      }
    }
  }
  return chosenUri;
}

async function fetchVodMetadata(vodId: string): Promise<{
  title?: string;
  year?: string;
  duration: number;
  description?: string;
  genres: string[];
  poster?: string;
  drm: boolean;
  hlsPartKey?: string;
  subtitleStreamKey?: string;
}> {
  const token = await getAnonymousPlexToken();
  let res = await fetch(
    `https://vod.provider.plex.tv/library/metadata/${encodeURIComponent(
      vodId
    )}?X-Plex-Token=${encodeURIComponent(token)}`,
    {
      headers: { Accept: 'application/json', 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
      signal: AbortSignal.timeout(8000),
    }
  );
  if (res.status === 401) {
    const fresh = await getAnonymousPlexToken(true);
    res = await fetch(
      `https://vod.provider.plex.tv/library/metadata/${encodeURIComponent(
        vodId
      )}?X-Plex-Token=${encodeURIComponent(fresh)}`,
      {
        headers: { Accept: 'application/json', 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
        signal: AbortSignal.timeout(8000),
      }
    );
  }
  if (!res.ok) {
    throw new Error(`نەتوانرا زانیاری فلیمەکە لە Plex بهێنرێت (کۆدی ${res.status}).`);
  }

  const data = (await res.json()) as {
    MediaContainer?: {
      Metadata?: Array<{
        title?: string;
        year?: number;
        duration?: number;
        summary?: string;
        thumb?: string;
        Genre?: Array<{ tag?: string }>;
        Media?: Array<{
          protocol?: string;
          drm?: boolean;
          Part?: Array<{
            key?: string;
            Stream?: Array<{
              streamType?: number;
              languageCode?: string;
              key?: string;
            }>;
          }>;
        }>;
      }>;
    };
  };

  const m0 = data.MediaContainer?.Metadata?.[0];
  if (!m0) {
    throw new Error('زانیاری فلیمەکە لە Plex نەدۆزرایەوە.');
  }

  const duration = Math.max(60, Math.ceil((m0.duration || 0) / 1000));
  const hls = m0.Media?.find((m) => m.protocol === 'hls') || m0.Media?.[0];
  const drm = Boolean(hls?.drm);
  const hlsPartKey = hls?.Part?.[0]?.key;

  const subStreams: Array<{ languageCode?: string; key?: string }> = [];
  for (const med of m0.Media || []) {
    for (const s of med.Part?.[0]?.Stream || []) {
      if (s.streamType === 3 && s.key) {
        subStreams.push(s);
      }
    }
  }
  const bestSub =
    subStreams.find((s) => s.languageCode === 'eng') || subStreams[0];

  return {
    title: m0.title,
    year: m0.year ? String(m0.year) : undefined,
    duration,
    description: m0.summary,
    genres: (m0.Genre || []).map((g) => g.tag || '').filter(Boolean).slice(0, 4),
    poster: m0.thumb,
    drm,
    hlsPartKey,
    subtitleStreamKey: bestSub?.key,
  };
}

export async function resolvePlexMovie(params: {
  slugOrUrl: string;
  vodId?: string;
}): Promise<PlexMovieDetails> {
  const plexUrl = normalizePlexMovieUrl(params.slugOrUrl);
  const slug = new URL(plexUrl).pathname;

  let vodId = params.vodId;
  let title = slug.replace(/^\/movie\//, '').replace(/-\d{4}(?:-\d+)?$/, '').replace(/-/g, ' ');
  let year = slug.match(/-(19\d{2}|20\d{2})(?:-\d+)?$/)?.[1];
  let genres: string[] = [];
  let description: string | undefined;
  let poster: string | undefined;
  let watchUrl = plexUrl;

  // Only scrape watch.plex.tv page if vodId isn't already known (avoids 7s timeout on catalog clicks)
  if (!vodId) {
    const [mdRes, htmlRes] = await Promise.allSettled([
      fetch(`https://watch.plex.tv/agents/page.md?url=${encodeURIComponent(plexUrl)}`, {
        headers: { 'User-Agent': PLEX_UA },
        signal: AbortSignal.timeout(4000),
      }).then((r) => (r.ok ? r.text() : '')),
      fetch(plexUrl, {
        headers: { 'User-Agent': PLEX_UA },
        signal: AbortSignal.timeout(4500),
      }).then((r) => (r.ok ? r.text() : '')),
    ]);

    const md = mdRes.status === 'fulfilled' ? mdRes.value : '';
    const html = htmlRes.status === 'fulfilled' ? htmlRes.value : '';

    if (md) {
      const watchMatch = md.match(/\[Watch Free\]\((https:\/\/watch\.plex\.tv\/watch\/[^)]+)\)/i);
      if (watchMatch?.[1]) {
        watchUrl = watchMatch[1];
        const decodedUri = decodeURIComponent(watchMatch[1]);
        const idFromWatch = decodedUri.match(/metadata\/([a-f0-9]+)/i)?.[1];
        if (!vodId && idFromWatch) vodId = idFromWatch;
      }
      const posterMatches = [...md.matchAll(/!\[\]\((https:\/\/images\.plex\.tv\/photo[^)]+)\)/g)];
      if (posterMatches.length > 0) {
        poster = posterMatches[posterMatches.length - 1][1];
      }
    }

    if (html) {
      if (!vodId) {
        vodId =
          html.match(/tv\.plex\.provider\.vod(?:%2F|\/)library(?:%2F|\/)metadata(?:%2F|\/)([a-f0-9]+)/i)?.[1] ||
          html.match(/tv\.plex\.provider\.vod-([a-f0-9]+)/i)?.[1];
      }
      const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
      if (ogImg && !poster) poster = decodeEntities(ogImg);
      const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
      if (ogTitle) {
        title = decodeEntities(ogTitle)
          .replace(/^Watch\s+/i, '')
          .replace(/\s+Full Movie.*$/i, '')
          .replace(/\s*\(\d{4}\)\s*$/, '')
          .trim();
      }
      const ogDesc = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1];
      if (ogDesc) description = decodeEntities(ogDesc);
    }
  }

  let duration = 5400;
  let playable = false;
  let hasSubtitles = false;
  let streamUrl: string | undefined;

  if (vodId) {
    const meta = await fetchVodMetadata(vodId);
    if (meta.title) title = meta.title;
    if (meta.year) year = meta.year;
    if (meta.duration) duration = meta.duration;
    if (meta.description) description = meta.description;
    if (meta.genres.length > 0) genres = meta.genres;
    if (meta.poster && !poster) poster = meta.poster;

    const token = await getAnonymousPlexToken();

    // Fetch SRT subtitles & master HLS manifest in parallel for fast movie startup
    const [srtRes, masterRes] = await Promise.allSettled([
      meta.subtitleStreamKey
        ? fetch(
            `https://vod.provider.plex.tv${meta.subtitleStreamKey}?format=srt&X-Plex-Token=${encodeURIComponent(
              token
            )}`,
            {
              headers: { 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
              signal: AbortSignal.timeout(4500),
            }
          ).then((r) => (r.ok ? r.text() : ''))
        : Promise.resolve(''),
      !meta.drm && meta.hlsPartKey
        ? fetch(
            `https://vod.provider.plex.tv${meta.hlsPartKey}?X-Plex-Token=${encodeURIComponent(
              token
            )}`,
            {
              headers: { 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
              signal: AbortSignal.timeout(5000),
            }
          ).then(async (r) => (r.ok ? { url: r.url, text: await r.text() } : null))
        : Promise.resolve(null),
    ]);

    if (srtRes.status === 'fulfilled' && srtRes.value) {
      const lines = parseSrtToLines(srtRes.value);
      if (lines.length > 0) {
        hasSubtitles = true;
        plexSubCache.set(vodId, { lines, fetchedAt: Date.now() });
      }
    }

    if (masterRes.status === 'fulfilled' && masterRes.value?.text.includes('#EXTM3U')) {
      const masterManifest = masterRes.value.text;
      const resolvedMasterUrl = masterRes.value.url;
      const audioPlaylistUrl = pickBestAudioOrVideoPlaylist(masterManifest, resolvedMasterUrl);
      playable = true;
      streamUrl = `/api/plex/master/${encodeURIComponent(vodId)}.m3u8`;
      plexStreamCache.set(vodId, {
        vodId,
        title,
        duration,
        drm: false,
        hlsPartKey: meta.hlsPartKey!,
        masterUrl: resolvedMasterUrl,
        audioPlaylistUrl,
        fetchedAt: Date.now(),
      });
    }
  }

  return {
    vodId,
    title,
    year,
    duration,
    durationText: formatDurationText(duration),
    genres,
    description,
    poster,
    plexUrl,
    watchUrl,
    playable,
    hasSubtitles,
    streamUrl,
  };
}

export async function getPlexMasterManifest(vodId: string): Promise<string> {
  let entry = plexStreamCache.get(vodId);
  if (!entry || Date.now() - entry.fetchedAt > 10 * 60 * 1000) {
    const meta = await fetchVodMetadata(vodId);
    if (meta.drm || !meta.hlsPartKey) {
      throw new Error('ئەم فلیمە پارێزراوە (DRM) و پەخشی ڕاستەوخۆی کراوە نییە.');
    }
    const token = await getAnonymousPlexToken();
    entry = {
      vodId,
      title: meta.title || 'Plex Movie',
      duration: meta.duration,
      drm: false,
      hlsPartKey: meta.hlsPartKey,
      fetchedAt: Date.now(),
    };
  }

  const token = await getAnonymousPlexToken();
  const masterUrl = `https://vod.provider.plex.tv${entry.hlsPartKey}?X-Plex-Token=${encodeURIComponent(
    token
  )}`;
  const res = await fetch(masterUrl, {
    headers: { 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error('نەتوانرا پەخشی فلیمەکە لە Plex بهێنرێت.');
  }

  const text = await res.text();
  entry.masterUrl = res.url;
  entry.audioPlaylistUrl = pickBestAudioOrVideoPlaylist(text, res.url);
  entry.fetchedAt = Date.now();
  plexStreamCache.set(vodId, entry);
  return text;
}

async function getParsedPlexAudioPlaylist(
  vodId: string,
  playlistUrl: string
): Promise<PlexPlaylistEntry> {
  const existing = plexPlaylistCache.get(vodId);
  if (
    existing &&
    existing.playlistUrl === playlistUrl &&
    Date.now() - existing.fetchedAt < 12 * 60 * 1000
  ) {
    return existing;
  }

  const m3u8Res = await fetch(playlistUrl, { signal: AbortSignal.timeout(10_000) });
  if (!m3u8Res.ok) {
    throw new Error('نەتوانرا لیستی دەنگی فلیمەکە بخوێنرێتەوە.');
  }
  const m3u8 = await m3u8Res.text();
  const baseUrl = m3u8Res.url || playlistUrl;

  const mapUri = m3u8.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1];
  const segLines = [...m3u8.matchAll(/#EXTINF:([\d.]+),[^\n]*\r?\n([^\r\n#]+)/g)];

  const segments: Array<{ uri: string; start: number; dur: number }> = [];
  let acc = 0;
  for (const s of segLines) {
    const dur = parseFloat(s[1]);
    const rawUri = s[2].trim();
    if (!Number.isFinite(dur) || !rawUri) continue;
    segments.push({
      uri: new URL(rawUri, baseUrl).toString(),
      start: acc,
      dur,
    });
    acc += dur;
  }

  let initBuf = Buffer.alloc(0);
  if (mapUri) {
    const r = await fetch(new URL(mapUri, baseUrl).toString(), {
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      throw new Error('نەتوانرا سەرەتای دەنگی فلیمەکە بهێنرێت.');
    }
    initBuf = Buffer.from(await r.arrayBuffer());
  }

  const entry: PlexPlaylistEntry = {
    playlistUrl,
    segments,
    initBuf,
    isFmp4: Boolean(mapUri),
    totalDuration: acc,
    fetchedAt: Date.now(),
  };
  plexPlaylistCache.set(vodId, entry);
  return entry;
}

async function fetchHlsAudioWindowMp3(
  vodId: string,
  playlistUrl: string,
  startSec: number,
  endSec: number
): Promise<{ mp3Buffer: Buffer; clipBaseSec: number }> {
  const pl = await getParsedPlexAudioPlaylist(vodId, playlistUrl);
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

  const segBufs = await Promise.all(
    chosen.map(async (seg) => {
      const r = await fetch(seg.uri, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error('هەڵە لە هێنانی پارچەی دەنگی فلیمەکە.');
      return Buffer.from(await r.arrayBuffer());
    })
  );

  const rawCombined = pl.initBuf.length > 0
    ? Buffer.concat([pl.initBuf, ...segBufs])
    : Buffer.concat(segBufs);

  const id = crypto.randomUUID();
  const tmpIn = path.join(os.tmpdir(), `plex-in-${id}.${pl.isFmp4 ? 'mp4' : 'ts'}`);
  const tmpOut = path.join(os.tmpdir(), `plex-out-${id}.mp3`);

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

function getOrFetchPlexAudioWindow(
  vodId: string,
  playlistUrl: string,
  startSec: number,
  endSec: number
): Promise<{ mp3Buffer: Buffer; clipBaseSec: number }> {
  const key = `${vodId}:${Math.floor(startSec)}:${Math.ceil(endSec)}`;
  const now = Date.now();

  for (const [k, v] of plexAudioPrefetchCache.entries()) {
    if (now - v.createdAt > 5 * 60 * 1000) {
      plexAudioPrefetchCache.delete(k);
    }
  }
  while (plexAudioPrefetchCache.size >= 8) {
    const oldestKey = plexAudioPrefetchCache.keys().next().value;
    if (!oldestKey) break;
    plexAudioPrefetchCache.delete(oldestKey);
  }

  const cached = plexAudioPrefetchCache.get(key);
  if (cached) {
    return cached.promise;
  }

  const promise = fetchHlsAudioWindowMp3(vodId, playlistUrl, startSec, endSec).catch(
    (err) => {
      plexAudioPrefetchCache.delete(key);
      throw err;
    }
  );
  plexAudioPrefetchCache.set(key, { promise, createdAt: now });
  return promise;
}

export async function subtitlePlexChunk(params: {
  vodId: string;
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<{ cues: ServerCue[]; method: 'captions' | 'multimodal' }> {
  const { vodId, startSec, endSec, dialect, bilingual, diarize, priorContext } = params;

  // 1. Fast path: translate Plex's official SRT window when available
  let subEntry = plexSubCache.get(vodId);
  if (!subEntry) {
    const meta = await fetchVodMetadata(vodId);
    if (meta.subtitleStreamKey) {
      const token = await getAnonymousPlexToken();
      const srtRes = await fetch(
        `https://vod.provider.plex.tv${meta.subtitleStreamKey}?format=srt&X-Plex-Token=${encodeURIComponent(
          token
        )}`,
        {
          headers: { 'X-Plex-Client-Identifier': PLEX_CLIENT_ID },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (srtRes.ok) {
        const lines = parseSrtToLines(await srtRes.text());
        if (lines.length > 0) {
          subEntry = { lines, fetchedAt: Date.now() };
          plexSubCache.set(vodId, subEntry);
        }
      }
    }
  }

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

  // 2. Full-movie HLS audio chunk transcription & translation via Gemini
  let streamEntry = plexStreamCache.get(vodId);
  if (!streamEntry?.audioPlaylistUrl) {
    await getPlexMasterManifest(vodId);
    streamEntry = plexStreamCache.get(vodId);
  }
  if (!streamEntry?.audioPlaylistUrl) {
    throw new Error('دەنگی فلیمەکە بەردەست نییە بۆ وەرگێڕانی خۆکار.');
  }

  let audioClip: { mp3Buffer: Buffer; clipBaseSec: number };
  try {
    audioClip = await getOrFetchPlexAudioWindow(
      vodId,
      streamEntry.audioPlaylistUrl,
      startSec,
      endSec
    );
  } catch {
    // Refresh CDN playlist URL once if expired
    plexPlaylistCache.delete(vodId);
    await getPlexMasterManifest(vodId);
    streamEntry = plexStreamCache.get(vodId);
    if (!streamEntry?.audioPlaylistUrl) {
      throw new Error('نەتوانرا دەنگی فلیمەکە بهێنرێت.');
    }
    audioClip = await getOrFetchPlexAudioWindow(
      vodId,
      streamEntry.audioPlaylistUrl,
      startSec,
      endSec
    );
  }

  // Prefetch the next chunk's audio in background while Gemini subtitles this chunk
  const step = Math.max(30, Math.round(endSec - startSec));
  const totalDur = streamEntry.duration || 0;
  if (totalDur <= 0 || endSec < totalDur) {
    const nextStart = endSec;
    const nextEnd = totalDur > 0 ? Math.min(totalDur, endSec + step) : endSec + step;
    if (nextEnd > nextStart + 1 && streamEntry.audioPlaylistUrl) {
      void getOrFetchPlexAudioWindow(
        vodId,
        streamEntry.audioPlaylistUrl,
        nextStart,
        nextEnd
      ).catch(() => {});
    }
  }

  if (audioClip.mp3Buffer.length < 1000) {
    return { cues: [], method: 'multimodal' };
  }

  const cues = await subtitleInlineAudioBuffer({
    audioBuffer: audioClip.mp3Buffer,
    mimeType: 'audio/mp3',
    clipBaseSec: audioClip.clipBaseSec,
    startSec,
    endSec,
    dialect,
    bilingual,
    diarize,
    priorContext,
  });

  return { cues, method: 'multimodal' };
}
