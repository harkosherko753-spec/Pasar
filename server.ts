import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  fetchYouTubeInfo,
  getAI,
  proofreadCueBatch,
  subtitleUploadedChunk,
  subtitleYouTubeWindow,
  synthesizeDubBatch,
  translateCueBatch,
  type Dialect,
} from './server/gemini.ts';
import {
  ingestRemoteMediaLink,
  remoteMediaRegistry,
} from './server/remoteMedia.ts';
import {
  PLEX_CATEGORIES,
  fetchPlexCatalog,
  getPlexMasterManifest,
  resolvePlexMovie,
  subtitlePlexChunk,
} from './server/plex.ts';
import {
  CINEMA_PROVIDERS,
  fetchCinemaCatalog,
  getPlutoMasterManifest,
  handleHlsProxyRequest,
  resolveCinemaMovie,
  streamAnimeImageProxy,
  streamAnimeVideoProxy,
  streamArchiveVideoProxy,
  subtitleCinemaChunk,
  type CinemaProvider,
} from './server/cinema.ts';
import { buildCleanProjectZipBuffer } from './server/projectZip.ts';

const PORT = Number(process.env.PORT || 3000);
const UPLOAD_ROOT = path.join(os.tmpdir(), 'jernus-uploads');

interface UploadSession {
  id: string;
  filePath: string;
  mimeType: string;
  filename: string;
  receivedBytes: number;
  createdAt: number;
}

const uploadSessions = new Map<string, UploadSession>();

async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true });
}

function safeBaseUrl(req: express.Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'https';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

async function getNewestMtime(dir: string): Promise<number> {
  let newest = 0;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = await getNewestMtime(full);
        if (sub > newest) newest = sub;
      } else {
        const st = await fs.stat(full);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      }
    }
  } catch {
    // ignore
  }
  return newest;
}

async function buildSingleFileStudioHtml(baseUrl: string, savedProjects: unknown[]): Promise<string> {
  const distDir = path.resolve(process.cwd(), 'dist');
  const distHtmlPath = path.join(distDir, 'index.html');
  const srcDir = path.resolve(process.cwd(), 'src');

  let needsBuild = !fsSync.existsSync(distHtmlPath);
  if (!needsBuild && process.env.NODE_ENV !== 'production') {
    const distStat = await fs.stat(distHtmlPath);
    const newestSrc = await getNewestMtime(srcDir);
    if (newestSrc > distStat.mtimeMs) {
      needsBuild = true;
    }
  }

  if (needsBuild) {
    const { build } = await import('vite');
    await build({ root: process.cwd(), logLevel: 'silent' });
  }

  let html = await fs.readFile(distHtmlPath, 'utf8');

  // Strip any platform iframe helper script & external PWA manifest/registerSW tags for standalone file://
  html = html.replace(/<script[^>]*src=["'][^"']*_aistudio-iframe\.js[^"']*["'][^>]*>\s*<\/script>/gi, '');
  html = html.replace(/<link[^>]*rel=["']manifest["'][^>]*>/gi, '');
  html = html.replace(/<script[^>]*src=["'][^"']*registerSW\.js[^"']*["'][^>]*>\s*<\/script>/gi, '');

  // Inline built stylesheets (<link rel="stylesheet" href="/assets/...">)
  const cssLinkRegex = /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["'](\/assets\/[^"']+)["'][^>]*>/gi;
  const cssMatches = [...html.matchAll(cssLinkRegex)];
  for (const m of cssMatches) {
    const relPath = m[1].replace(/^\//, '');
    const assetPath = path.join(distDir, relPath);
    if (fsSync.existsSync(assetPath)) {
      const css = await fs.readFile(assetPath, 'utf8');
      html = html.replace(m[0], `<style>${css}</style>`);
    }
  }

  // Inline built module scripts (<script type="module" ... src="/assets/..."></script>)
  const scriptRegex = /<script\s+[^>]*src=["'](\/assets\/[^"']+)["'][^>]*>\s*<\/script>/gi;
  const scriptMatches = [...html.matchAll(scriptRegex)];
  for (const m of scriptMatches) {
    const relPath = m[1].replace(/^\//, '');
    const assetPath = path.join(distDir, relPath);
    if (fsSync.existsSync(assetPath)) {
      const js = await fs.readFile(assetPath, 'utf8');
      html = html.replace(m[0], `<script type="module">${escapeInlineScript(js)}</script>`);
    }
  }

  const bootstrapScript = `<script>
window.__JERNUS_STANDALONE__ = true;
window.__JERNUS_API_BASE__ = ${JSON.stringify(baseUrl)};
window.__JERNUS_SAVED_PROJECTS__ = ${escapeInlineScript(JSON.stringify(Array.isArray(savedProjects) ? savedProjects : []))};
</script>`;

  if (html.includes('</head>')) {
    html = html.replace('</head>', `${bootstrapScript}\n</head>`);
  } else {
    html = `${bootstrapScript}\n${html}`;
  }

  return html;
}

async function startServer() {
  await ensureDir(UPLOAD_ROOT);
  const app = express();
  app.set('trust proxy', true);

  // Full CORS on /api/* so downloaded standalone HTML files opened from file:// or localhost can talk to API
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Upload-Id, X-Chunk-Index, X-Filename');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/api/upload-chunk', express.raw({ type: 'application/octet-stream', limit: '32mb' }));
  app.use('/api', express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    });
  });

  // 1. YouTube metadata + caption pre-check
  app.post('/api/youtube-info', async (req, res) => {
    try {
      const videoId = String(req.body?.videoId || '').trim();
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        res.status(400).json({ error: 'ناسنامەی ڤیدیۆی یوتیوب دروست نییە.' });
        return;
      }
      const info = await fetchYouTubeInfo(videoId);
      res.json(info);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە ڕوویدا لە خوێندنەوەی زانیاری یوتیوب.';
      res.status(500).json({ error: message });
    }
  });

  // 2. YouTube 2-minute chunk translation/subtitling
  app.post('/api/youtube-subtitles', async (req, res) => {
    try {
      const videoId = String(req.body?.videoId || '').trim();
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        res.status(400).json({ error: 'ناسنامەی ڤیدیۆی یوتیوب دروست نییە.' });
        return;
      }
      const startSec = Math.max(0, Number(req.body?.startSec ?? 0));
      const endSec = Math.max(startSec + 5, Number(req.body?.endSec ?? startSec + 120));
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const bilingual = Boolean(req.body?.bilingual);
      const diarize = Boolean(req.body?.diarize);
      const priorContext = Array.isArray(req.body?.priorContext) ? req.body.priorContext.slice(-4) : undefined;

      const result = await subtitleYouTubeWindow({
        videoId,
        startSec,
        endSec,
        dialect,
        bilingual,
        diarize,
        priorContext,
      });

      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دروستکردنی ژێرنووسی ئەم بەشەی یوتیوب.';
      res.status(500).json({ error: message });
    }
  });

  // 2b. Google Drive / Google Photos / Direct Video Link -> Gemini Files API + Range proxy
  app.post('/api/remote-link-init', async (req, res) => {
    try {
      const url = String(req.body?.url || '').trim();
      if (!url) {
        res.status(400).json({ error: 'تکایە لینکی ڤیدیۆکە دابنێ.' });
        return;
      }

      const entry = await ingestRemoteMediaLink({
        rawUrl: url,
        uploadRoot: UPLOAD_ROOT,
      });

      const ai = getAI();
      let uploaded = await ai.files.upload({
        file: entry.filePath,
        config: {
          mimeType: entry.mimeType,
          displayName: entry.title.slice(0, 80),
        },
      });

      let waitLoops = 0;
      while (uploaded.state === 'PROCESSING' && waitLoops < 90) {
        await new Promise((r) => setTimeout(r, 1500));
        if (uploaded.name) {
          uploaded = await ai.files.get({ name: uploaded.name });
        }
        waitLoops++;
      }

      if (uploaded.state === 'FAILED') {
        throw new Error('پرۆسێسکردنی ڤیدیۆکە لە ژیریی دەستکرددا سەرکەوتوو نەبوو.');
      }

      // Clean up any stale remote files older than 3 hours
      const cutoff = Date.now() - 3 * 60 * 60 * 1000;
      for (const [k, v] of remoteMediaRegistry.entries()) {
        if (v.createdAt < cutoff) {
          remoteMediaRegistry.delete(k);
          fs.unlink(v.filePath).catch(() => {});
        }
      }

      res.json({
        mediaId: entry.id,
        title: entry.title,
        duration: entry.duration,
        mimeType: uploaded.mimeType || entry.mimeType,
        size: entry.size,
        fileUri: uploaded.uri,
        fileName: uploaded.name,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە خوێندنەوەی لینکی گۆگڵ.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/remote-media/:id', async (req, res) => {
    const entry = remoteMediaRegistry.get(String(req.params.id || ''));
    if (!entry || !fsSync.existsSync(entry.filePath)) {
      res.status(404).end();
      return;
    }

    const total = entry.size;
    const rangeHeader = req.headers.range;
    res.setHeader('Content-Type', entry.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (rangeHeader) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const start = Math.min(total - 1, Number(m[1]));
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fsSync.createReadStream(entry.filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(total));
    fsSync.createReadStream(entry.filePath).pipe(res);
  });

  // 2c. Plex Free Movies Catalog & Movie Link Resolver
  app.get('/api/plex/catalog', async (req, res) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : 'featured';
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const items = await fetchPlexCatalog({ category, query });
      res.json({
        categories: PLEX_CATEGORIES.map(({ id, label }) => ({ id, label })),
        items,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە هێنانی فلیمەکانی Plex.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/plex/resolve', async (req, res) => {
    try {
      const slugOrUrl = String(req.body?.slugOrUrl || '').trim();
      const vodId = typeof req.body?.vodId === 'string' ? req.body.vodId.trim() : undefined;
      if (!slugOrUrl) {
        res.status(400).json({ error: 'لینک یان ناونیشانی فلیمی Plex دیار نییە.' });
        return;
      }
      const details = await resolvePlexMovie({ slugOrUrl, vodId });
      res.json(details);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە خوێندنەوەی فلیمەکەی Plex.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/plex/master/:vodIdFile', async (req, res) => {
    try {
      const vodId = String(req.params.vodIdFile || '').replace(/\.m3u8$/i, '').trim();
      if (!/^[a-f0-9]+$/i.test(vodId)) {
        res.status(400).end();
        return;
      }
      const manifest = await getPlexMasterManifest(vodId);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(manifest);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'نەتوانرا پەخشی فلیمەکە بکرێتەوە.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/plex/subtitles', async (req, res) => {
    try {
      const vodId = String(req.body?.vodId || '').trim();
      if (!/^[a-f0-9]+$/i.test(vodId)) {
        res.status(400).json({ error: 'ناسنامەی فلیمەکەی Plex دروست نییە.' });
        return;
      }
      const startSec = Math.max(0, Number(req.body?.startSec ?? 0));
      const endSec = Math.max(startSec + 5, Number(req.body?.endSec ?? startSec + 120));
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const bilingual = Boolean(req.body?.bilingual);
      const diarize = Boolean(req.body?.diarize);
      const priorContext = Array.isArray(req.body?.priorContext) ? req.body.priorContext.slice(-4) : undefined;

      const result = await subtitlePlexChunk({
        vodId,
        startSec,
        endSec,
        dialect,
        bilingual,
        diarize,
        priorContext,
      });

      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دروستکردنی ژێرنووسی ئەم بەشەی فلیمەکە.';
      res.status(500).json({ error: message });
    }
  });

  // 2d. Unified 6-Website Global Free Cinema (Plex, Tubi, Pluto TV, Archive Cinema, AnimeHeaven, Korean Cinema)
  const VALID_PROVIDERS = new Set<CinemaProvider>([
    'plex',
    'tubi',
    'pluto',
    'archive',
    'animeheaven',
    'asiancrush',
  ]);

  app.get('/api/cinema/catalog', async (req, res) => {
    try {
      const provider = String(req.query.provider || 'plex').trim() as CinemaProvider;
      if (!VALID_PROVIDERS.has(provider)) {
        res.status(400).json({ error: 'وێبسایتەکە پشتگیریکراو نییە.' });
        return;
      }
      const category = typeof req.query.category === 'string' ? req.query.category : '';
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const data = await fetchCinemaCatalog({ provider, category, query });
      res.json({
        providers: CINEMA_PROVIDERS,
        categories: data.categories,
        items: data.items,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە هێنانی فلیمەکان.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/cinema/resolve', async (req, res) => {
    try {
      const provider = String(req.body?.provider || 'plex').trim() as CinemaProvider;
      const idOrUrl = String(req.body?.idOrUrl || '').trim();
      const vodId = typeof req.body?.vodId === 'string' ? req.body.vodId.trim() : undefined;
      if (!VALID_PROVIDERS.has(provider) || !idOrUrl) {
        res.status(400).json({ error: 'زانیاری فلیمەکە دروست نییە.' });
        return;
      }
      const details = await resolveCinemaMovie({ provider, idOrUrl, vodId });
      res.json(details);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'نەتوانرا فلیمەکە بکرێتەوە.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/cinema/subtitles', async (req, res) => {
    try {
      const provider = String(req.body?.provider || 'plex').trim() as CinemaProvider;
      const movieId = String(req.body?.movieId || '').trim();
      if (!VALID_PROVIDERS.has(provider) || !movieId) {
        res.status(400).json({ error: 'زانیاری فلیمەکە دیار نییە.' });
        return;
      }
      const startSec = Math.max(0, Number(req.body?.startSec ?? 0));
      const endSec = Math.max(startSec + 5, Number(req.body?.endSec ?? startSec + 120));
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const bilingual = Boolean(req.body?.bilingual);
      const diarize = Boolean(req.body?.diarize);
      const priorContext = Array.isArray(req.body?.priorContext)
        ? req.body.priorContext.slice(-4)
        : undefined;

      const result = await subtitleCinemaChunk({
        provider,
        movieId,
        startSec,
        endSec,
        dialect,
        bilingual,
        diarize,
        priorContext,
      });
      res.json(result);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'هەڵە لە دروستکردنی ژێرنووسی ئەم بەشەی فلیمەکە.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cinema/pluto/master/:idFile', async (req, res) => {
    try {
      const id = String(req.params.idFile || '').replace(/\.m3u8$/i, '').trim();
      const manifest = await getPlutoMasterManifest(id);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(manifest);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'نەتوانرا پەخشی Pluto TV بکرێتەوە.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/cinema/archive/video/:id', async (req, res) => {
    try {
      const id = decodeURIComponent(String(req.params.id || '')).trim();
      await streamArchiveVideoProxy(id, req, res);
    } catch {
      res.status(500).end();
    }
  });

  app.get('/api/cinema/anime/video/:id', async (req, res) => {
    try {
      const id = decodeURIComponent(String(req.params.id || '')).trim();
      await streamAnimeVideoProxy(id, req, res);
    } catch {
      res.status(500).end();
    }
  });

  app.get('/api/cinema/anime/image/:id', async (req, res) => {
    try {
      const id = decodeURIComponent(String(req.params.id || '')).trim();
      await streamAnimeImageProxy(id, res);
    } catch {
      res.status(500).end();
    }
  });

  app.get('/api/cinema/hls-proxy', async (req, res) => {
    try {
      const target = String(req.query.url || '').trim();
      if (!target) {
        res.status(400).end();
        return;
      }
      await handleHlsProxyRequest(target, res);
    } catch {
      res.status(502).end();
    }
  });

  // 3. Chunked local file upload -> Gemini Files API
  app.post('/api/upload-init', async (req, res) => {
    try {
      const filename = String(req.body?.filename || 'media.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
      const mimeType = String(req.body?.mimeType || 'video/mp4');
      const id = crypto.randomUUID();
      const filePath = path.join(UPLOAD_ROOT, `${id}-${filename}`);
      await fs.writeFile(filePath, Buffer.alloc(0));
      uploadSessions.set(id, {
        id,
        filePath,
        mimeType,
        filename,
        receivedBytes: 0,
        createdAt: Date.now(),
      });
      res.json({ uploadId: id });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'نەتوانرا بارکردن دەستپێبکرێت.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/upload-chunk', async (req, res) => {
    try {
      const uploadId = String(req.headers['x-upload-id'] || '');
      const session = uploadSessions.get(uploadId);
      if (!session) {
        res.status(404).json({ error: 'دانیشتنی بارکردن نەدۆزرایەوە.' });
        return;
      }
      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        res.status(400).json({ error: 'پارچە فایل بەتاڵە.' });
        return;
      }
      await fs.appendFile(session.filePath, buf);
      session.receivedBytes += buf.length;
      res.json({ receivedBytes: session.receivedBytes });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە کاتی ناردنی پارچە فایل.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/upload-complete', async (req, res) => {
    const uploadId = String(req.body?.uploadId || '');
    const session = uploadSessions.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'فایلی بارکراو نەدۆزرایەوە.' });
      return;
    }

    try {
      const ai = getAI();
      let uploaded = await ai.files.upload({
        file: session.filePath,
        config: {
          mimeType: session.mimeType,
          displayName: session.filename,
        },
      });

      // Poll until Gemini finishes indexing media file
      let waitLoops = 0;
      while (uploaded.state === 'PROCESSING' && waitLoops < 90) {
        await new Promise((r) => setTimeout(r, 1500));
        if (uploaded.name) {
          uploaded = await ai.files.get({ name: uploaded.name });
        }
        waitLoops++;
      }

      if (uploaded.state === 'FAILED') {
        throw new Error('پرۆسێسکردنی فایل لەلایەن ژیریی دەستکردەوە سەرکەوتوو نەبوو.');
      }

      res.json({
        fileUri: uploaded.uri,
        fileName: uploaded.name,
        mimeType: uploaded.mimeType || session.mimeType,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە ئامادەکردنی فایل بۆ ژێرنووس.';
      res.status(500).json({ error: message });
    } finally {
      uploadSessions.delete(uploadId);
      await fs.unlink(session.filePath).catch(() => {});
    }
  });

  app.post('/api/delete-media', async (req, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      if (fileName) {
        const ai = getAI();
        await ai.files.delete({ name: fileName }).catch(() => {});
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // 4. Uploaded video/audio 2-minute chunk subtitling
  app.post('/api/subtitle-chunk', async (req, res) => {
    try {
      const fileUri = String(req.body?.fileUri || '').trim();
      const mimeType = String(req.body?.mimeType || 'video/mp4');
      if (!fileUri) {
        res.status(400).json({ error: 'ناونیشانی فایلی میدیا نەهاتووە.' });
        return;
      }
      const startSec = Math.max(0, Number(req.body?.startSec ?? 0));
      const endSec = Math.max(startSec + 5, Number(req.body?.endSec ?? startSec + 120));
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const bilingual = Boolean(req.body?.bilingual);
      const diarize = Boolean(req.body?.diarize);
      const priorContext = Array.isArray(req.body?.priorContext) ? req.body.priorContext.slice(-4) : undefined;

      const cues = await subtitleUploadedChunk({
        fileUri,
        mimeType,
        startSec,
        endSec,
        dialect,
        bilingual,
        diarize,
        priorContext,
      });

      res.json({ cues });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دروستکردنی ژێرنووسی ئەم پارچە ڤیدیۆیە.';
      res.status(500).json({ error: message });
    }
  });

  // 5. Batch translate SRT/VTT/cues
  app.post('/api/translate-cues', async (req, res) => {
    try {
      const cues = Array.isArray(req.body?.cues) ? req.body.cues : [];
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const items = await translateCueBatch({ cues, dialect });
      res.json({ items });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە وەرگێڕانی دێڕەکان.';
      res.status(500).json({ error: message });
    }
  });

  // 5b. AI Kurdish Dubbing Batch Synthesis
  app.post('/api/dub-batch', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items = rawItems
        .slice(0, 8)
        .map((it: { id?: unknown; text?: unknown; speaker?: unknown }) => ({
          id: String(it?.id || ''),
          text: String(it?.text || ''),
          speaker: typeof it?.speaker === 'string' ? it.speaker : undefined,
        }))
        .filter((it: { id: string; text: string }) => it.id && it.text.trim());
      if (items.length === 0) {
        res.json({ items: [] });
        return;
      }
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const dubbed = await synthesizeDubBatch({ items, dialect });
      res.json({ items: dubbed });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دروستکردنی دەنگی دۆبلاژ.';
      res.status(500).json({ error: message });
    }
  });

  // 6. AI Kurdish Proofreading & Polishing
  app.post('/api/proofread-cues', async (req, res) => {
    try {
      const cues = Array.isArray(req.body?.cues) ? req.body.cues : [];
      const dialect: Dialect = req.body?.dialect === 'kurmanji' ? 'kurmanji' : 'sorani';
      const items = await proofreadCueBatch({ cues, dialect });
      res.json({ items });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە پێداچوونەوەی ڕێنووسی کوردی.';
      res.status(500).json({ error: message });
    }
  });

  // 7. Standalone self-contained studio HTML export (fixes all YouTube & reload & iframe bugs)
  app.post('/api/download-app-html', async (req, res) => {
    try {
      const savedProjects = Array.isArray(req.body?.savedProjects) ? req.body.savedProjects : [];
      const html = await buildSingleFileStudioHtml(safeBaseUrl(req), savedProjects);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="jernus-studio.html"');
      res.send(html);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دروستکردنی فایلی HTML ی سەربەخۆ.';
      res.status(500).json({ error: message });
    }
  });

  // Also support direct GET /api/download-app-html for link downloads
  app.get('/api/download-app-html', async (req, res) => {
    try {
      const html = await buildSingleFileStudioHtml(safeBaseUrl(req), []);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="jernus-studio.html"');
      res.send(html);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە دابەزاندنی HTML.';
      res.status(500).json({ error: message });
    }
  });

  // 7b. Clean secret-free project ZIP export for easy GitHub / Render deployment
  app.get('/api/download-project-zip', async (_req, res) => {
    try {
      const { buffer } = await buildCleanProjectZipBuffer(process.cwd());
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="pasar-app.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'هەڵە لە ئامادەکردنی فایلی ZIP.';
      res.status(500).json({ error: message });
    }
  });

  // Serve clean PWA manifest in dev mode so standalone Chrome install always works without dev-SW conflicts
  app.get('/manifest.webmanifest', (_req, res, next) => {
    const distManifest = path.resolve(process.cwd(), 'dist', 'manifest.webmanifest');
    if (process.env.NODE_ENV === 'production' && fsSync.existsSync(distManifest)) {
      next();
      return;
    }
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.json({
      id: '/',
      name: 'پەسار',
      short_name: 'پەسار',
      description: 'ئەپی پەسار بۆ ژێرنووسی کوردی و باشترکردنی 4K بە زیرەکی دەستکرد',
      theme_color: '#0B0D11',
      background_color: '#0B0D11',
      display: 'standalone',
      start_url: '/',
      scope: '/',
      dir: 'rtl',
      lang: 'ckb',
      icons: [
        { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '365d',
        immutable: true,
        setHeaders(res, filePath) {
          if (filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.endsWith('index.html') || filePath.endsWith('.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/api/') ||
        /\.(?:js|mjs|css|map|png|jpg|jpeg|svg|webp|ico|woff2?)$/i.test(req.path)
      ) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  if (!process.env.VERCEL) {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Jernus Studio server listening on http://0.0.0:${PORT}`);
    });
  }
  return app;
}

export const appPromise = startServer();

if (!process.env.VERCEL) {
  appPromise.catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
  
  
