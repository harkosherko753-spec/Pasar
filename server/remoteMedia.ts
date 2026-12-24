import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

const MAX_REMOTE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety cap

export interface RemoteMediaEntry {
  id: string;
  filePath: string;
  mimeType: string;
  size: number;
  title: string;
  duration: number;
  createdAt: number;
}

export const remoteMediaRegistry = new Map<string, RemoteMediaEntry>();

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === 'localhost.localdomain' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  } else if (ipType === 6) {
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validatePublicHttpUrl(raw: string): URL {
  const trimmed = raw.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new Error('لینکەکە دروست نییە.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('تەنها لینکی http یان https قبووڵ دەکرێت.');
  }

  if (!parsed.hostname || isBlockedHost(parsed.hostname)) {
    throw new Error('ئەم ناونیشانە ڕێگەپێدراو نییە.');
  }

  return parsed;
}

export function unwrapGoogleLink(rawUrl: string): URL {
  const url = validatePublicHttpUrl(rawUrl);
  const host = url.hostname.replace(/^www\./, '').toLowerCase();

  if (host === 'google.com' || host.startsWith('google.')) {
    if (url.pathname === '/url') {
      const target = url.searchParams.get('q') || url.searchParams.get('url');
      if (target) {
        return validatePublicHttpUrl(target);
      }
    }
    if (url.pathname === '/search') {
      throw new Error(
        'ئەمە لینکی گەڕانی گۆگڵە؛ تکایە لینکی خودی ڤیدیۆکە یان لینکی گۆگڵ درایڤ کۆپی بکە.'
      );
    }
  }

  return url;
}

export function extractGoogleDriveFileId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (
    host !== 'drive.google.com' &&
    host !== 'docs.google.com' &&
    host !== 'drive.usercontent.google.com'
  ) {
    return null;
  }

  const pathMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
  if (pathMatch) return pathMatch[1];

  const idParam = url.searchParams.get('id');
  if (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) return idParam;

  return null;
}

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function extractTitleFromHtml(html: string): string | undefined {
  const og =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  if (og?.[1]) return decodeHtml(og[1]);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleTag?.[1]) {
    return decodeHtml(titleTag[1]).replace(/\s*-\s*Google Drive$/i, '').trim();
  }
  return undefined;
}

function inferMimeType(contentType: string | null, fileUrl: string, fallback = 'video/mp4'): string {
  const ct = (contentType || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('video/') || ct.startsWith('audio/')) {
    return ct;
  }
  const lowerUrl = fileUrl.toLowerCase();
  if (lowerUrl.includes('.webm')) return 'video/webm';
  if (lowerUrl.includes('.mov')) return 'video/quicktime';
  if (lowerUrl.includes('.mkv')) return 'video/x-matroska';
  if (lowerUrl.includes('.mp3')) return 'audio/mpeg';
  if (lowerUrl.includes('.m4a')) return 'audio/mp4';
  if (lowerUrl.includes('.wav')) return 'audio/wav';
  if (lowerUrl.includes('.ogg')) return 'audio/ogg';
  return fallback;
}

async function streamResponseToFile(res: Response, destPath: string): Promise<number> {
  if (!res.body) {
    throw new Error('وەڵامی فایل لە سەرچاوەوە بەتاڵ بوو.');
  }

  let totalBytes = 0;
  const nodeStream = Readable.fromWeb(res.body as unknown as import('stream/web').ReadableStream);
  nodeStream.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_REMOTE_BYTES) {
      nodeStream.destroy(new Error('قەبارەی فایل زۆر گەورەیە (لە ٢ گێگابایت زیاترە).'));
    }
  });

  await pipeline(nodeStream, fs.createWriteStream(destPath));
  return totalBytes;
}

async function downloadFromGoogleDrive(
  fileId: string,
  destPath: string
): Promise<{ title: string; mimeType: string; size: number }> {
  let title = `Google Drive (${fileId.slice(0, 8)})`;

  // Fetch view page briefly in parallel/first to grab the real filename
  try {
    const viewRes = await fetch(`https://drive.google.com/file/d/${fileId}/view`, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8000),
    });
    if (viewRes.ok) {
      const viewHtml = await viewRes.text();
      if (
        viewHtml.includes('ServiceLogin') ||
        viewHtml.includes('accounts.google.com/v3/signin') ||
        viewHtml.includes('You need access')
      ) {
        throw new Error(
          'ئەم فایلەی گۆگڵ درایڤ تایبەتە (Private). تکایە لە گۆگڵ درایڤدا بیگۆڕە بۆ «Anyone with the link».'
        );
      }
      const extracted = extractTitleFromHtml(viewHtml);
      if (extracted) title = extracted.replace(/\.[^.]+$/, '');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Private')) throw err;
  }

  const initialUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
  let res = await fetch(initialUrl, {
    headers: { 'User-Agent': BROWSER_UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(90_000),
  });

  const ct = (res.headers.get('content-type') || '').toLowerCase();

  // Handle Google Drive virus scan confirmation interstitial for larger videos
  if (ct.includes('text/html')) {
    const cookies = res.headers.get('set-cookie') || '';
    const html = await res.text();

    if (
      html.includes('ServiceLogin') ||
      html.includes('You need access') ||
      html.includes('accounts.google.com')
    ) {
      throw new Error(
        'ئەم فایلەی گۆگڵ درایڤ تایبەتە (Private). تکایە لە گۆگڵ درایڤدا Share بکە بۆ «Anyone with the link».'
      );
    }

    const formMatch = html.match(/<form[^>]+id=["']download-form["'][^>]+action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i);
    let confirmUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
      fileId
    )}&export=download&confirm=t`;

    if (formMatch) {
      const action = decodeHtml(formMatch[1]);
      const formBody = formMatch[2];
      const nextUrl = new URL(action);
      const inputs = formBody.matchAll(/<input[^>]+name=["']([^"']+)["'][^>]+value=["']([^"']*)["']/gi);
      for (const inp of inputs) {
        nextUrl.searchParams.set(inp[1], decodeHtml(inp[2]));
      }
      confirmUrl = nextUrl.toString();
    } else {
      const confirmMatch = html.match(/confirm=([0-9A-Za-z_-]+)/);
      const uuidMatch = html.match(/uuid=([0-9A-Za-z_-]+)/);
      if (confirmMatch) {
        confirmUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
          fileId
        )}&export=download&confirm=${encodeURIComponent(confirmMatch[1])}${
          uuidMatch ? `&uuid=${encodeURIComponent(uuidMatch[1])}` : ''
        }`;
      }
    }

    res = await fetch(confirmUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        ...(cookies ? { Cookie: cookies } : {}),
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(120_000),
    });
  }

  if (!res.ok) {
    throw new Error(`نەتوانرا فایلەکە لە گۆگڵ درایڤ دابەزێنرێت (کۆدی ${res.status}).`);
  }

  const finalCt = (res.headers.get('content-type') || '').toLowerCase();
  if (finalCt.includes('text/html')) {
    throw new Error(
      'گۆگڵ درایڤ فایلەکەی نەدا بەدەستەوە؛ دڵنیابە لینکەکە گشتی (Public) یە و فایلی ڤیدیۆ یان دەنگە.'
    );
  }

  const size = await streamResponseToFile(res, destPath);
  const mimeType = inferMimeType(finalCt, title);
  return { title, mimeType, size };
}

async function downloadFromGenericOrGooglePhotos(
  url: URL,
  destPath: string
): Promise<{ title: string; mimeType: string; size: number }> {
  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: '*/*',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(90_000),
  });

  if (!res.ok) {
    throw new Error(`نەتوانرا لینکەکە بکرێتەوە (کۆدی ${res.status}).`);
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('video/') || ct.startsWith('audio/') || ct.includes('octet-stream')) {
    const size = await streamResponseToFile(res, destPath);
    const urlPathName = decodeURIComponent(url.pathname.split('/').pop() || 'google-video');
    return {
      title: urlPathName.replace(/\.[^.]+$/, '') || 'ڤیدیۆی لینک',
      mimeType: inferMimeType(ct, url.toString()),
      size,
    };
  }

  if (!ct.includes('text/html')) {
    throw new Error('ئەم لینکە فایلی ڤیدیۆ یان دەنگ نییە.');
  }

  const html = await res.text();
  const title = extractTitleFromHtml(html) || 'ڤیدیۆی گۆگڵ';

  // Extract video URL from Google Photos / Google Storage / standard og:video / HTML5 <video>
  const candidates: string[] = [];

  const metaMatches = [
    ...html.matchAll(/<meta[^>]+property=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/gi),
    ...html.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::secure_url|:url)?["']/gi),
    ...html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+)["']/gi),
    ...html.matchAll(/"contentUrl"\s*:\s*"([^"]+)"/gi),
  ];
  for (const m of metaMatches) {
    if (m[1]) candidates.push(decodeHtml(m[1]));
  }

  // Google Photos specific stream URLs embedded in AF_initDataCallback
  const gpMatches = html.matchAll(
    /https:\/\/(?:video-downloads|lh\d+)\.googleusercontent\.com\/[A-Za-z0-9_=-]+/g
  );
  for (const m of gpMatches) {
    const raw = m[0];
    if (raw.includes('video-downloads')) {
      candidates.unshift(raw);
    } else if (!raw.includes('=w') && !raw.includes('=s')) {
      candidates.push(`${raw}=m22`);
      candidates.push(`${raw}=m18`);
    }
  }

  for (const rawCandidate of candidates) {
    try {
      const resolvedUrl = new URL(rawCandidate, res.url || url.toString());
      if (isBlockedHost(resolvedUrl.hostname)) continue;
      if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') continue;

      const mediaRes = await fetch(resolvedUrl.toString(), {
        headers: { 'User-Agent': BROWSER_UA },
        redirect: 'follow',
        signal: AbortSignal.timeout(90_000),
      });
      if (!mediaRes.ok) continue;

      const mediaCt = (mediaRes.headers.get('content-type') || '').toLowerCase();
      if (
        mediaCt.startsWith('video/') ||
        mediaCt.startsWith('audio/') ||
        mediaCt.includes('octet-stream')
      ) {
        const size = await streamResponseToFile(mediaRes, destPath);
        if (size > 4096) {
          return {
            title,
            mimeType: inferMimeType(mediaCt, resolvedUrl.toString()),
            size,
          };
        }
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    'هیچ ڤیدیۆیەکی کراوە لەم لینکەدا نەدۆزرایەوە. ئەگەر گۆگڵ درایڤ یان فۆتۆزە دڵنیابە لینکەکە Public بێت.'
  );
}

async function probeMediaDuration(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_type',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 15_000 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string }>;
    };
    const hasAv = parsed.streams?.some(
      (s) => s.codec_type === 'video' || s.codec_type === 'audio'
    );
    if (!hasAv) {
      throw new Error('فایلەکە ڤیدیۆ یان دەنگی دروستی تێدا نییە.');
    }
    const dur = parseFloat(parsed.format?.duration || '0');
    return Number.isFinite(dur) && dur > 0 ? Math.ceil(dur) : 120;
  } catch (err) {
    if (err instanceof Error && err.message.includes('تێدا نییە')) {
      throw err;
    }
    return 120;
  }
}

export async function ingestRemoteMediaLink(params: {
  rawUrl: string;
  uploadRoot: string;
}): Promise<RemoteMediaEntry> {
  const { rawUrl, uploadRoot } = params;
  const targetUrl = unwrapGoogleLink(rawUrl);
  const id = crypto.randomUUID();
  const destPath = path.join(uploadRoot, `remote-${id}.media`);

  try {
    const driveId = extractGoogleDriveFileId(targetUrl);
    const downloadResult = driveId
      ? await downloadFromGoogleDrive(driveId, destPath)
      : await downloadFromGenericOrGooglePhotos(targetUrl, destPath);

    if (downloadResult.size < 1024) {
      throw new Error('فایلەکە بەتاڵە یان ناتەواوە.');
    }

    const duration = await probeMediaDuration(destPath);
    const entry: RemoteMediaEntry = {
      id,
      filePath: destPath,
      mimeType: downloadResult.mimeType,
      size: downloadResult.size,
      title: downloadResult.title || 'ڤیدیۆی لینک',
      duration,
      createdAt: Date.now(),
    };
    remoteMediaRegistry.set(id, entry);
    return entry;
  } catch (err) {
    await fsp.unlink(destPath).catch(() => {});
    throw err;
  }
}
