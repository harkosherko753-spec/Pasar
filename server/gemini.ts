import { GoogleGenAI, MediaResolution, Modality, ThinkingLevel, Type, type LiveServerMessage } from '@google/genai';

export type Dialect = 'sorani' | 'kurmanji';

export interface ServerCue {
  id?: string;
  start: number;
  end: number;
  original?: string;
  kurdish: string;
  speaker?: string;
}

export interface YouTubeCaptionLine {
  start: number;
  end: number;
  text: string;
}

export interface YouTubeInfoResult {
  videoId: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number;
  hasCaptions: boolean;
  captionLang?: string;
}

const MODEL_PRIMARY = 'gemini-4-hydrogen';
const MODEL_FAST = 'gemini-3.5-flash-lite';
const MODEL_LIVE = 'gemini-4-live';

let aiClient: GoogleGenAI | null = null;
let liveAiClient: GoogleGenAI | null = null;
let primaryCooldownUntil = 0;
let fastCooldownUntil = 0;

export function getAI(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('کلیلی ژیریی دەستکرد (GEMINI_API_KEY) لە ڕاژەکاردا ڕێکنەخراوە.');
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

export function getLiveAI(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('کلیلی ژیریی دەستکرد (GEMINI_API_KEY) لە ڕاژەکاردا ڕێکنەخراوە.');
  }
  if (!liveAiClient) {
    liveAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return liveAiClient;
}

const transcriptCache = new Map<
  string,
  { lines: YouTubeCaptionLine[]; lang: string; duration: number; fetchedAt: number }
>();

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function getKurdishSystemGuide(dialect: Dialect): string {
  if (dialect === 'kurmanji') {
    return [
      'You are an elite Kurdish Kurmanji (kmr) cinema & documentary subtitler.',
      'Write exclusively in authentic Bedirxan Latin Kurmanji orthography (a, b, c, ç, d, e, ê, f, g, h, i, î, j, k, l, m, n, o, p, q, r, s, ş, t, u, û, v, w, x, y, z).',
      'Never use Turkish-only characters like ı, ğ, ü, ö.',
      'Translate meaning, idioms, tone, and emotion naturally into fluent Kurmanji — never stiff word-for-word literal calques.',
      'Keep each subtitle concise (1–2 natural lines) so viewers read effortlessly.',
    ].join('\n');
  }

  return [
    'تۆ وەرگێڕێکی پیشەیی و پلە یەکی ژێرنووسی سینەمایی بۆ زمانی کوردیی سۆرانی (ckb) یت.',
    'یاسا زێڕینەکانی ڕێنووس و زمانەوانی کوردی:',
    '1. تەنها پیتە ڕەسەنەکانی ئەلفوبێی کوردی بەکاربهێنە: ک (نەک ك)، ی (نەک ي یان ى)، ە (نەک ه یان ة)، ۆ، ێ، ڕ (بۆ R ی قورس وەک ڕاست، گۆڕان، فەرموو)، ڵ (بۆ L ی قورس وەک دڵ، هەڵە، منداڵ)، پ، چ، ژ، ڤ، گ.',
    '2. بە هیچ شێوەیەک وشەبەوشە و وشکی مەیکە؛ ڕستەسازی کوردی سروشتی (SOV) و دەربڕینی ڕەسەن و پەتی بەکاربهێنە کە بینەر هەست بکات بە کوردی نووسراوە.',
    '3. کورت و پوخت و کاریگەر بنووسە (زۆربەی کات ١ تا ٢ دێڕی گونجاو) تا بینەر بە ئاسانی لە کاتی سەیرکردندا بیخوێنێتەوە.',
    '4. هەستی قسەکەر، گاڵتە، پرسیار، و شێوازی ڕێزگرتن بە وردی بپارێزە و خاڵبەندی دروست بەکاربهێنە.',
  ].join('\n');
}

function isQuotaOrRateLimitError(msg: string): boolean {
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('PerDay') ||
    msg.includes('free_tier_requests')
  );
}

function isRetryableModelError(msg: string): boolean {
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('fetch failed') ||
    msg.includes('ECONNRESET')
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PerDay') || msg.includes('free_tier_requests')) {
        throw err;
      }
      const isTransient = isRetryableModelError(msg);
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr;
}

function formatFriendlyGeminiError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (isQuotaOrRateLimitError(msg)) {
    return new Error(
      'سنووری داواکاری ژیریی دەستکرد بۆ ئەم خولەکە یان ئەمڕۆ پڕ بووە. کەمێکی تر دووبارە هەوڵبدەرەوە.'
    );
  }
  if (msg.includes('API_KEY') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return new Error('کێشە لە ڕێگەپێدانی کلیلی ژیریی دەستکرد هەیە.');
  }
  if (msg.includes('timeout') || msg.includes('TimeoutError') || msg.includes('ABORT_ERR')) {
    return new Error('وەڵامدانەوەی ژیریی دەستکرد دواکەوت، تکایە دووبارە هەوڵبدەرەوە.');
  }
  if (msg.trim().startsWith('{')) {
    return new Error('هەڵەیەک لە خزمەتگوزاری ژیریی دەستکرد ڕوویدا، تکایە دووبارە هەوڵبدەرەوە.');
  }
  return err instanceof Error ? err : new Error(msg);
}

async function generateContentSmart(params: {
  contents: unknown;
  responseSchema?: unknown;
  preferFast?: boolean;
  mediaResolution?: MediaResolution;
  timeoutMs?: number;
}) {
  const ai = getAI();
  const now = Date.now();
  const fastCooling = now < fastCooldownUntil;
  const primaryCooling = now < primaryCooldownUntil;
  const useFastFirst =
    (Boolean(params.preferFast) && !fastCooling) || (primaryCooling && !fastCooling);

  const callModel = async (model: string) => {
    const attemptTimeout = params.timeoutMs ?? (model === MODEL_FAST ? 20000 : 28000);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const callPromise = ai.models.generateContent({
        model,
        contents: params.contents as never,
        config: {
          thinkingConfig: {
            thinkingLevel:
              model === MODEL_FAST ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
          },
          ...(params.mediaResolution
            ? { mediaResolution: params.mediaResolution }
            : {}),
          ...(params.responseSchema
            ? {
                responseMimeType: 'application/json',
                responseSchema: params.responseSchema as never,
              }
            : {}),
        },
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`TimeoutError: ${model} exceeded ${attemptTimeout}ms`));
        }, attemptTimeout);
      });
      return await Promise.race([callPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const markCooldown = (model: string, msg: string) => {
    const isDaily = msg.includes('PerDay') || msg.includes('free_tier_requests');
    const isSpike =
      msg.includes('503') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('429') ||
      msg.includes('RESOURCE_EXHAUSTED') ||
      msg.includes('TimeoutError');
    if (model === MODEL_PRIMARY) {
      if (isDaily) primaryCooldownUntil = Date.now() + 10 * 60 * 1000;
      else if (isSpike) primaryCooldownUntil = Date.now() + 25 * 1000;
    } else if (model === MODEL_FAST && isSpike) {
      fastCooldownUntil = Date.now() + (isDaily ? 10 * 60 * 1000 : 25 * 1000);
    }
  };

  const retryAlternating = async (startWithPrimary: boolean) => {
    const models = startWithPrimary
      ? [MODEL_PRIMARY, MODEL_FAST]
      : [MODEL_FAST, MODEL_PRIMARY];
    let lastErr: unknown;
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 400));
      }
      try {
        return await callModel(m);
      } catch (e) {
        lastErr = e;
        const emsg = e instanceof Error ? e.message : String(e);
        markCooldown(m, emsg);
        if (!isRetryableModelError(emsg) && !emsg.includes('TimeoutError')) {
          throw e;
        }
      }
    }
    throw lastErr;
  };

  if (useFastFirst) {
    try {
      return await callModel(MODEL_FAST);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      markCooldown(MODEL_FAST, msg);
      if (isRetryableModelError(msg) || msg.includes('TimeoutError')) {
        try {
          return await retryAlternating(true);
        } catch (retryErr) {
          throw formatFriendlyGeminiError(retryErr);
        }
      }
      throw formatFriendlyGeminiError(err);
    }
  }

  try {
    return await callModel(MODEL_PRIMARY);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    markCooldown(MODEL_PRIMARY, msg);
    if (isRetryableModelError(msg) || msg.includes('TimeoutError')) {
      try {
        return await retryAlternating(false);
      } catch (fallbackErr) {
        throw formatFriendlyGeminiError(fallbackErr);
      }
    }
    throw formatFriendlyGeminiError(err);
  }
}

function parseJsonOrNull<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const cleaned = raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      return null;
    }
  }
}

function parseJsonSafely<T>(raw: string | undefined, fallback: T): T {
  const parsed = parseJsonOrNull<T>(raw);
  return parsed === null ? fallback : parsed;
}

function parseCueTimestamp(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (s.includes(':')) {
    const parts = s.replace(',', '.').split(':').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2 && parts.every(Number.isFinite)) {
      return parts[0] * 60 + parts[1];
    }
  }
  return Number(s);
}

function clampAndCleanCues(
  cues: ServerCue[],
  minSec: number,
  maxSec: number,
  options?: { allowRelativeOffset?: boolean }
): ServerCue[] {
  const allowRelativeOffset = options?.allowRelativeOffset ?? true;
  const safeMax = maxSec > minSec ? maxSec : minSec + 120;
  const windowLen = safeMax - minSec;

  const parsedItems = cues
    .map((item) => ({
      item,
      kurdish: String(item.kurdish ?? '').trim(),
      start: parseCueTimestamp(item.start),
      end: parseCueTimestamp(item.end),
    }))
    .filter((x) => x.kurdish && Number.isFinite(x.start));

  // Detect if the WHOLE batch uses relative 0..windowLen timestamps so the second half is never silently dropped
  let batchIsRelative = false;
  if (allowRelativeOffset && minSec >= 10 && parsedItems.length > 0) {
    let minStart = Infinity;
    let maxStart = -Infinity;
    let maxEnd = -Infinity;
    let hasAbsoluteInside = false;
    for (const x of parsedItems) {
      const e = Number.isFinite(x.end) ? x.end : x.start + 2.5;
      if (x.start < minStart) minStart = x.start;
      if (x.start > maxStart) maxStart = x.start;
      if (e > maxEnd) maxEnd = e;
      if (x.start >= minSec - 0.5 && x.start <= safeMax + 0.5) {
        hasAbsoluteInside = true;
      }
    }
    batchIsRelative =
      minStart >= -0.5 &&
      maxStart < windowLen + 5 &&
      maxEnd <= windowLen + 10 &&
      (!hasAbsoluteInside || minStart < minSec * 0.5);
  }

  const cleaned: ServerCue[] = [];
  for (const x of parsedItems) {
    let start = x.start;
    let end = Number.isFinite(x.end) ? x.end : start + 2.5;
    if (batchIsRelative) {
      start += minSec;
      end += minSec;
    }
    // Discard cues outside the actual chunk window instead of clamping/stacking them at the end
    if (start >= safeMax - 0.1 || end <= minSec + 0.1) continue;
    start = Math.max(minSec, Math.min(safeMax - 0.5, start));
    end = Math.max(start + 1.6, Math.min(safeMax, end));
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.kurdish === x.kurdish && Math.abs(prev.start - start) < 0.8) {
      continue;
    }
    cleaned.push({
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      original: x.item.original ? String(x.item.original).trim() : undefined,
      kurdish: x.kurdish,
      speaker: x.item.speaker ? String(x.item.speaker).trim() : undefined,
    });
  }
  cleaned.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cleaned.length - 1; i++) {
    if (cleaned[i].end > cleaned[i + 1].start - 0.04) {
      cleaned[i].end = Number(
        Math.max(cleaned[i].start + 0.6, cleaned[i + 1].start - 0.04).toFixed(2)
      );
    }
  }
  return cleaned;
}

function findTimeGaps(
  cues: ServerCue[],
  startSec: number,
  endSec: number,
  minGapSec = 16
): Array<{ start: number; end: number }> {
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = startSec;
  for (const c of cues) {
    if (c.start - cursor >= minGapSec) {
      gaps.push({
        start: Math.max(startSec, Math.floor(cursor)),
        end: Math.min(endSec, Math.ceil(c.start)),
      });
    }
    cursor = Math.max(cursor, c.end);
  }
  if (endSec - cursor >= minGapSec) {
    gaps.push({
      start: Math.max(startSec, Math.floor(cursor)),
      end: Math.ceil(endSec),
    });
  }
  return gaps
    .filter((g) => g.end - g.start >= minGapSec)
    .sort((a, b) => b.end - b.start - (a.end - a.start));
}

const CUE_LIST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    cues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          start: { type: Type.NUMBER, description: 'Start time in seconds (absolute video timeline)' },
          end: { type: Type.NUMBER, description: 'End time in seconds (absolute video timeline)' },
          original: { type: Type.STRING, description: 'Original spoken/caption text if bilingual requested' },
          kurdish: { type: Type.STRING, description: 'Natural, idiomatic Kurdish translation' },
          speaker: {
            type: Type.STRING,
            description:
              'Speaking character name in Kurdish (e.g. ئارام، سارا، بێژەر), or concise Kurdish character role if unnamed (e.g. پزیشک، پیاوەکە، کچەکە). Never use ق or ق.١ or Speaker 1.',
          },
        },
        required: ['start', 'end', 'kurdish'],
      },
    },
  },
  required: ['cues'],
};

export async function subtitleTimedLinesWindow(params: {
  lines: YouTubeCaptionLine[];
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<ServerCue[]> {
  const { lines, startSec, endSec, dialect, bilingual, diarize, priorContext } = params;
  const windowLines = lines.filter((line) => line.end > startSec && line.start < endSec);
  if (windowLines.length === 0) return [];

  const guide = getKurdishSystemGuide(dialect);

  const contextText =
    priorContext && priorContext.length > 0
      ? `Prior context (do NOT re-output these; keep character names & terminology consistent):\n${priorContext
          .map(
            (c) =>
              `- ${c.speaker ? `[${c.speaker}] ` : ''}${
                c.original ? c.original + ' => ' : ''
              }${c.kurdish}`
          )
          .join('\n')}\n\n`
      : '';

  const isSpokenLine = (text: string) => {
    const stripped = text.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫★☆\s.,!?؟،-]+/g, '').trim();
    return stripped.length >= 2;
  };

  const buildPrompt = (subset: YouTubeCaptionLine[], strictComplete = false) => {
    const linesPayload = subset
      .map((l) => `[${l.start.toFixed(2)} -> ${l.end.toFixed(2)}] ${l.text}`)
      .join('\n');
    return [
      guide,
      '',
      `Translate ALL timed subtitle lines from ${startSec}s to ${endSec}s into ${
        dialect === 'kurmanji' ? 'Kurdish Kurmanji (Latin)' : 'Kurdish Sorani (ckb)'
      }.`,
      'Rules:',
      '- DO NOT skip, summarize, or drop any spoken line from start to finish of the transcript.',
      strictComplete
        ? '- CRITICAL: Translate EVERY SINGLE line below into natural Kurdish with matching absolute start/end timestamps.'
        : '- Preserve accurate absolute start and end seconds within this time window; combine tiny fragmented lines into smooth natural 2.2s–6s subtitle cues so Kurdish viewers have plenty of time to read comfortably.',
      bilingual
        ? '- Fill "original" with the cleaned source speech text for each cue.'
        : '- Omit or leave "original" empty.',
      diarize
        ? '- Identify each speaking character by their real name in Kurdish (e.g., سارا، ئەحمەد، بێژەر) whenever discernible from the dialogue or context; if unnamed, use a concise Kurdish role (e.g., پزیشک، پیاوەکە، کچەکە). NEVER use "ق"، "ق.١"، "ق.٢"، or "Speaker 1".'
        : '- Do not add speaker labels.',
      contextText + 'Transcript lines:\n' + linesPayload,
    ].join('\n');
  };

  const resp = await generateContentSmart({
    contents: buildPrompt(windowLines),
    responseSchema: CUE_LIST_SCHEMA,
    preferFast: true,
  });

  const parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(resp.text);
  let cues = clampAndCleanCues(parsed?.cues ?? [], startSec, endSec, {
    allowRelativeOffset: false,
  });

  // Retry once on primary model if JSON failed or returned empty despite real spoken captions
  const spokenLines = windowLines.filter((l) => isSpokenLine(l.text));
  if ((parsed === null || cues.length === 0) && spokenLines.length > 0) {
    const retryResp = await generateContentSmart({
      contents: buildPrompt(spokenLines, true),
      responseSchema: CUE_LIST_SCHEMA,
      preferFast: false,
    });
    const retryParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(retryResp.text);
    cues = clampAndCleanCues(retryParsed?.cues ?? [], startSec, endSec, {
      allowRelativeOffset: false,
    });
  }

  // Coverage check: auto-translate any caption lines that the model skipped
  if (spokenLines.length > 0 && cues.length > 0) {
    const uncovered = spokenLines.filter(
      (line) => !cues.some((c) => c.end >= line.start - 1.5 && c.start <= line.end + 1.5)
    );
    const significantUncovered = uncovered.filter(
      (l) => l.text.replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim().length >= 8
    );
    if (significantUncovered.length >= 2 || (uncovered.length >= 3 && uncovered.length / spokenLines.length > 0.15)) {
      try {
        const fillResp = await generateContentSmart({
          contents: buildPrompt(uncovered, true),
          responseSchema: CUE_LIST_SCHEMA,
          preferFast: false,
        });
        const fillParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(fillResp.text);
        const fillCues = clampAndCleanCues(fillParsed?.cues ?? [], startSec, endSec, {
          allowRelativeOffset: false,
        });
        if (fillCues.length > 0) {
          cues = clampAndCleanCues([...cues, ...fillCues], startSec, endSec, {
            allowRelativeOffset: false,
          });
        }
      } catch {
        // Keep primary cues if fill attempt hits a transient error
      }
    }
  }

  // Sorani script guard: if any cue slipped through untranslated in English/Latin, translate it now
  if (dialect === 'sorani' && cues.length > 0) {
    const untranslated = cues
      .map((c, idx) => ({ c, idx }))
      .filter(({ c }) => !/[\u0600-\u06FF]/.test(c.kurdish) && /[A-Za-z]{4,}/.test(c.kurdish));
    if (untranslated.length > 0) {
      try {
        const fixed = await translateCueBatch({
          cues: untranslated.map(({ c, idx }) => ({ id: String(idx), text: c.kurdish })),
          dialect,
        });
        const fixedMap = new Map(fixed.map((x) => [x.id, x.kurdish]));
        cues = cues.map((c, idx) => {
          const translated = fixedMap.get(String(idx));
          return translated && /[\u0600-\u06FF]/.test(translated)
            ? { ...c, original: c.original || c.kurdish, kurdish: translated }
            : c;
        });
      } catch {
        // Non-fatal
      }
    }
  }

  return cues;
}

export async function subtitleInlineAudioBuffer(params: {
  audioBuffer: Buffer;
  mimeType: string;
  clipBaseSec: number;
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<ServerCue[]> {
  const {
    audioBuffer,
    mimeType,
    clipBaseSec,
    startSec,
    endSec,
    dialect,
    bilingual,
    diarize,
    priorContext,
  } = params;
  const guide = getKurdishSystemGuide(dialect);

  const contextText =
    priorContext && priorContext.length > 0
      ? `Previous lines for character name & tone consistency:\n${priorContext
          .map((c) => `- ${c.speaker ? `[${c.speaker}] ` : ''}${c.kurdish}`)
          .join('\n')}\n\n`
      : '';

  const clipDur = Math.max(5, Math.ceil(endSec - clipBaseSec + 1));
  const prompt = [
    guide,
    '',
    `Transcribe and translate ALL spoken dialogue, narration, rap, AND sung lyrics/vocals heard in this ${clipDur}-second audio clip (even when music is playing behind the voice).`,
    `CRITICAL TIMING RULE: This audio file is strictly ${clipDur} seconds long (from 0 to ${clipDur}). Output exact "start" and "end" seconds strictly between 0 and ${clipDur}. NEVER invent or guess words beyond ${clipDur}s.`,
    bilingual
      ? 'Set "original" to the exact spoken or sung words in the original language.'
      : 'Leave "original" empty.',
    diarize
      ? 'Identify each speaking character or singer consistently by their real name in Kurdish (e.g., ئارام، نازەنین، بێژەر، گۆرانیبێژ) from the audio, or by a concise Kurdish role if unnamed (e.g., کچەکە، کوڕەکە، پیاوەکە). NEVER use "ق"، "ق.١"، "ق.٢"، or "Speaker 1".'
      : 'Leave "speaker" empty.',
        'STRICT SILENCE & ANTI-HALLUCINATION RULE: If a segment contains ONLY silence, background music, sound effects, or a studio intro logo with NO clear human speech, return an empty array {"cues": []} or skip those seconds completely. NEVER invent, guess, or hallucinate dialogue when no one is speaking.',
    'Align every start and end timestamp strictly to the exact second the human voice begins and ends.',

    contextText,
  ].join('\n');

  const resp = await generateContentSmart({
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBuffer.toString('base64'),
            },
          },
          { text: prompt },
        ],
      },
    ],
    responseSchema: CUE_LIST_SCHEMA,
    preferFast: true,
  });

  const parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(resp.text);
  let rawList = parsed?.cues ?? [];

  if (parsed === null) {
    const retryResp = await generateContentSmart({
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBuffer.toString('base64'),
              },
            },
            { text: prompt },
          ],
        },
      ],
      responseSchema: CUE_LIST_SCHEMA,
      preferFast: false,
    });
    rawList = parseJsonSafely<{ cues?: ServerCue[] }>(retryResp.text, { cues: [] }).cues ?? [];
  }

  const rawCues = rawList
    .map((c) => {
      const s = parseCueTimestamp(c.start);
      const e = parseCueTimestamp(c.end);
      if (!Number.isFinite(s)) return null;
      const safeEnd = Number.isFinite(e) ? e : s + 2.5;
      return {
        ...c,
        start: s + clipBaseSec,
        end: safeEnd + clipBaseSec,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  return clampAndCleanCues(rawCues, startSec, endSec, { allowRelativeOffset: false });
}

interface CaptionTrackInfo {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string };
}

function extractBalancedJsonObject(source: string, marker: string): string | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const braceStart = source.indexOf('{', idx);
  if (braceStart === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(braceStart, i + 1);
      }
    }
  }
  return null;
}

async function fetchTrackLines(baseUrl: string): Promise<YouTubeCaptionLine[]> {
  try {
    const jsonUrl = baseUrl.includes('fmt=') ? baseUrl : `${baseUrl}&fmt=json3`;
    const res = await fetch(jsonUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        events?: Array<{
          tStartMs?: number;
          dDurationMs?: number;
          segs?: Array<{ utf8?: string }>;
        }>;
      };
      if (Array.isArray(data.events)) {
        const lines: YouTubeCaptionLine[] = [];
        for (const ev of data.events) {
          if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
          const text = ev.segs
            .map((s) => s.utf8 ?? '')
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
          if (!text) continue;
          const start = ev.tStartMs / 1000;
          const dur = Math.max(0.8, (ev.dDurationMs ?? 2500) / 1000);
          lines.push({
            start: Number(start.toFixed(2)),
            end: Number((start + dur).toFixed(2)),
            text,
          });
        }
        if (lines.length > 0) return lines;
      }
    }
  } catch {
    // Fallback to XML timedtext below
  }

  try {
    const res = await fetch(baseUrl, { signal: AbortSignal.timeout(7000) });
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = xml.matchAll(/<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g);
    const lines: YouTubeCaptionLine[] = [];
    for (const m of matches) {
      const start = parseFloat(m[1]);
      const dur = parseFloat(m[2] ?? '2.5') || 2.5;
      const text = decodeHtmlEntities(m[3].replace(/<[^>]+>/g, ' '));
      if (text && Number.isFinite(start)) {
        lines.push({
          start: Number(start.toFixed(2)),
          end: Number((start + dur).toFixed(2)),
          text,
        });
      }
    }
    return lines;
  } catch {
    return [];
  }
}

export async function fetchYouTubeInfo(videoId: string): Promise<YouTubeInfoResult> {
  let title = `YouTube Video (${videoId})`;
  let author = 'YouTube';
  let thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let duration = 0;
  let hasCaptions = false;
  let captionLang: string | undefined;

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  // Run oEmbed and watch page fetch in parallel for speed
  const [oembedResult, watchResult] = await Promise.allSettled([
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
      signal: AbortSignal.timeout(5000),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(watchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8000),
    }).then((r) => (r.ok ? r.text() : '')),
  ]);

  if (oembedResult.status === 'fulfilled' && oembedResult.value) {
    const oe = oembedResult.value as { title?: string; author_name?: string; thumbnail_url?: string };
    if (oe.title) title = oe.title;
    if (oe.author_name) author = oe.author_name;
    if (oe.thumbnail_url) thumbnail = oe.thumbnail_url;
  }

  if (watchResult.status === 'fulfilled' && watchResult.value) {
    const html = watchResult.value;
    const playerJsonStr = extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =');
    if (playerJsonStr) {
      try {
        const player = JSON.parse(playerJsonStr) as {
          videoDetails?: { title?: string; author?: string; lengthSeconds?: string };
          captions?: {
            playerCaptionsTracklistRenderer?: {
              captionTracks?: CaptionTrackInfo[];
            };
          };
        };
        if (player.videoDetails?.title) title = player.videoDetails.title;
        if (player.videoDetails?.author) author = player.videoDetails.author;
        if (player.videoDetails?.lengthSeconds) {
          const parsedDur = parseInt(player.videoDetails.lengthSeconds, 10);
          if (Number.isFinite(parsedDur) && parsedDur > 0) duration = parsedDur;
        }
        const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        if (Array.isArray(tracks) && tracks.length > 0) {
          // Prefer manual track or English/Arabic/Turkish/Original track
          const sorted = [...tracks].sort((a, b) => {
            const aManual = a.kind === 'asr' ? 1 : 0;
            const bManual = b.kind === 'asr' ? 1 : 0;
            if (aManual !== bManual) return aManual - bManual;
            const aEn = a.languageCode?.startsWith('en') ? 0 : 1;
            const bEn = b.languageCode?.startsWith('en') ? 0 : 1;
            return aEn - bEn;
          });
          const best = sorted[0];
          if (best?.baseUrl) {
            const lines = await fetchTrackLines(best.baseUrl);
            if (lines.length > 0) {
              hasCaptions = true;
              captionLang = best.languageCode ?? 'auto';
              const lastEnd = lines[lines.length - 1]?.end ?? 0;
              if (duration <= 0 && lastEnd > 0) duration = Math.ceil(lastEnd);
              transcriptCache.set(videoId, {
                lines,
                lang: captionLang,
                duration,
                fetchedAt: Date.now(),
              });
            }
          }
        }
      } catch {
        // Fallback regex parse below
      }
    }

    if (duration <= 0) {
      const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
      if (lenMatch) {
        duration = parseInt(lenMatch[1], 10) || 0;
      }
    }
  }

  // If duration still 0, query Gemini quickly to detect duration so 2-minute chunks are planned accurately
  if (duration <= 0) {
    try {
      const resp = await generateContentSmart({
        contents: [
          {
            role: 'user',
            parts: [
              { fileData: { fileUri: watchUrl, mimeType: 'video/mp4' } },
              {
                text: 'Return JSON with exact durationSeconds (integer) and title of this YouTube video.',
              },
            ],
          },
        ],
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            durationSeconds: { type: Type.INTEGER },
            title: { type: Type.STRING },
          },
          required: ['durationSeconds'],
        },
        preferFast: true,
      });
      const parsed = parseJsonSafely<{ durationSeconds?: number; title?: string }>(resp.text, {});
      if (parsed.durationSeconds && parsed.durationSeconds > 0) {
        duration = parsed.durationSeconds;
      }
      if (parsed.title && title.startsWith('YouTube Video')) {
        title = parsed.title;
      }
    } catch {
      duration = 120; // Safe 2-minute default if unknown
    }
  }

  return {
    videoId,
    title,
    author,
    thumbnail,
    duration: Math.max(1, duration),
    hasCaptions,
    captionLang,
  };
}

export async function subtitleYouTubeWindow(params: {
  videoId: string;
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<{ cues: ServerCue[]; method: 'captions' | 'multimodal' }> {
  const { videoId, startSec, endSec, dialect, bilingual, diarize, priorContext } = params;
  const guide = getKurdishSystemGuide(dialect);

  // Check cached captions first (ultra-fast ~2s per 2-minute chunk!)
  const cached = transcriptCache.get(videoId);
  if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000 && cached.lines.length > 0) {
    const windowLines = cached.lines.filter(
      (line) => line.end > startSec && line.start < endSec
    );

    if (windowLines.length > 0) {
      const cues = await subtitleTimedLinesWindow({
        lines: cached.lines,
        startSec,
        endSec,
        dialect,
        bilingual,
        diarize,
        priorContext,
      });
      if (cues.length > 0) {
        return { cues, method: 'captions' };
      }
    } else if (startSec < (cached.duration || endSec)) {
      // Captions exist for the video, and this specific 2-minute window simply has music/silence
      // Double check quickly if captions appear nearby; if captions span beyond endSec, this is likely silent/instrumental
      const hasAnyLater = cached.lines.some((l) => l.start >= endSec);
      const hasAnyEarlier = cached.lines.some((l) => l.end <= startSec);
      if (hasAnyLater && hasAnyEarlier) {
        return { cues: [], method: 'captions' };
      }
    }
  }

  // Multimodal fallback (no captions on this video -> Gemini watches/listens directly to the 2-minute segment)
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const contextText =
    priorContext && priorContext.length > 0
      ? `Previous lines for tone & character name consistency:\n${priorContext
          .map((c) => `- ${c.speaker ? `[${c.speaker}] ` : ''}${c.kurdish}`)
          .join('\n')}\n\n`
      : '';

  const windowLenSec = Math.max(10, Math.round(endSec - startSec));
  const buildMultimodalPrompt = (s: number, e: number, gapFocus = false) => {
    const segLen = Math.max(5, Math.round(e - s));
    return [
      guide,
      '',
      gapFocus
        ? `FOCUS PASS: Carefully listen to EVERY SECOND from ${s}s to ${e}s (${segLen} seconds) and transcribe & translate ALL spoken words, rap, background vocals, or sung lyrics heard here (even over loud music). DO NOT stop early or leave this part blank unless it is 100% pure instrumental with zero voice.`
        : `Transcribe and translate ALL spoken dialogue, narration, rap, AND sung lyrics/vocals in this video from ${s} seconds to ${e} seconds (${segLen}-second segment). DO NOT skip sung verses, choruses, or any voice playing over music.`,
      `All cue timestamps ("start" and "end") MUST be numeric absolute video seconds between ${s} and ${e}.`,
      bilingual
        ? 'Include accurate "original" spoken/sung text alongside "kurdish".'
        : 'Leave "original" empty.',
      diarize
        ? 'Identify each speaking character or singer consistently by their real name in Kurdish (e.g., هەردی، لەیلا، گۆرانیبێژ) from the video/audio/on-screen text, or by a concise Kurdish role if unnamed (e.g., کوڕەکە، کچەکە، پێشکەشکار). NEVER use "ق"، "ق.١"، "ق.٢"، or "Speaker 1".'
        : 'Leave "speaker" empty.',
      'Only skip purely instrumental/silent sections that have zero vocals or speech.',
      contextText,
    ].join('\n');
  };

  const callMultimodalRange = async (
    s: number,
    e: number,
    useFps: boolean,
    preferFast = true,
    fpsValue = 0.25,
    gapFocus = false
  ) => {
    const filePart: Record<string, unknown> = {
      fileData: { fileUri: watchUrl, mimeType: 'video/mp4' },
      videoMetadata: {
        startOffset: `${Math.floor(s)}s`,
        endOffset: `${Math.ceil(e)}s`,
        ...(useFps ? { fps: fpsValue } : {}),
      },
    };

    return await generateContentSmart({
      contents: [
        {
          role: 'user',
          parts: [filePart as never, { text: buildMultimodalPrompt(s, e, gapFocus) }],
        },
      ],
      responseSchema: CUE_LIST_SCHEMA,
      mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
      preferFast,
    });
  };

  let resp;
  let usedFps = true;
  try {
    resp = await callMultimodalRange(startSec, endSec, true, true, 0.25, false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Only retry without fps if API explicitly rejected the fps field (never send full un-sliced long video!)
    if (msg.includes('fps') || msg.includes('INVALID_ARGUMENT') || msg.includes('400')) {
      usedFps = false;
      resp = await callMultimodalRange(startSec, endSec, false, true, 0.25, false);
    } else {
      throw err;
    }
  }

  let parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(resp.text);
  if (parsed === null) {
    // Malformed or truncated JSON — retry once on primary model so this segment is never left blank
    const retryResp = await callMultimodalRange(startSec, endSec, usedFps, false, 0.5, false);
    parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(retryResp.text);
  }

  let cues = clampAndCleanCues(parsed?.cues ?? [], startSec, endSec);

  // If fast model returned 0 cues on a >=20s segment, double-check once with primary model (catches singing/quiet dialogue)
  if (cues.length === 0 && windowLenSec >= 20) {
    try {
      const verifyResp = await callMultimodalRange(startSec, endSec, usedFps, false, 0.5, true);
      const verifyParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(verifyResp.text);
      cues = clampAndCleanCues(verifyParsed?.cues ?? [], startSec, endSec);
    } catch {
      // Keep empty if secondary check hits transient error
    }
  }

  // Targeted automatic gap backfill: if any >=16s hole remains inside this segment (e.g., 00:55 -> 01:30),
  // re-scan just the missing sub-range with the stronger model so verses/dialogue are never dropped.
  if (cues.length > 0 && windowLenSec >= 25) {
    const gaps = findTimeGaps(cues, startSec, endSec, 16).slice(0, 2);
    for (const gap of gaps) {
      try {
        const gapResp = await callMultimodalRange(gap.start, gap.end, usedFps, false, 0.5, true);
        const gapParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(gapResp.text);
        const gapCues = clampAndCleanCues(gapParsed?.cues ?? [], gap.start, gap.end);
        if (gapCues.length > 0) {
          cues = clampAndCleanCues([...cues, ...gapCues], startSec, endSec, {
            allowRelativeOffset: false,
          });
        }
      } catch {
        // Non-fatal: keep existing cues if gap check fails transiently
      }
    }
  }

  // Sorani script guard: if any cue slipped through untranslated in English/Latin, translate it now
  if (dialect === 'sorani' && cues.length > 0) {
    const untranslated = cues
      .map((c, idx) => ({ c, idx }))
      .filter(({ c }) => !/[\u0600-\u06FF]/.test(c.kurdish) && /[A-Za-z]{4,}/.test(c.kurdish));
    if (untranslated.length > 0) {
      try {
        const fixed = await translateCueBatch({
          cues: untranslated.map(({ c, idx }) => ({ id: String(idx), text: c.kurdish })),
          dialect,
        });
        const fixedMap = new Map(fixed.map((x) => [x.id, x.kurdish]));
        cues = cues.map((c, idx) => {
          const translated = fixedMap.get(String(idx));
          return translated && /[\u0600-\u06FF]/.test(translated)
            ? { ...c, original: c.original || c.kurdish, kurdish: translated }
            : c;
        });
      } catch {
        // Non-fatal
      }
    }
  }

  return {
    cues,
    method: 'multimodal',
  };
}

export async function subtitleUploadedChunk(params: {
  fileUri: string;
  mimeType: string;
  startSec: number;
  endSec: number;
  dialect: Dialect;
  bilingual: boolean;
  diarize: boolean;
  priorContext?: Array<{ original?: string; kurdish: string; speaker?: string }>;
}): Promise<ServerCue[]> {
  const { fileUri, mimeType, startSec, endSec, dialect, bilingual, diarize, priorContext } = params;
  const guide = getKurdishSystemGuide(dialect);
  const isAudioOnly = mimeType.startsWith('audio/');

  const contextText =
    priorContext && priorContext.length > 0
      ? `Previous lines for character name & tone consistency:\n${priorContext
          .map((c) => `- ${c.speaker ? `[${c.speaker}] ` : ''}${c.kurdish}`)
          .join('\n')}\n\n`
      : '';

  const chunkLenSec = Math.max(5, Math.round(endSec - startSec));
  const buildChunkPrompt = (s: number, e: number, gapFocus = false) => {
    const segLen = Math.max(5, Math.round(e - s));
    return [
      guide,
      '',
      gapFocus
        ? `FOCUS PASS: Carefully listen to EVERY SECOND from ${s}s to ${e}s (${segLen} seconds) and transcribe & translate ALL spoken words, rap, background vocals, or sung lyrics heard here (even over loud music).`
        : `Transcribe and translate ALL spoken audio, narration, rap, AND sung lyrics/vocals in this media segment from ${s}s to ${e}s (${segLen}-second segment). DO NOT skip sung verses or quiet lines.`,
      `Output absolute video/audio timestamps ("start" and "end" in seconds) strictly within [${s}, ${e}].`,
      bilingual
        ? 'Set "original" to the exact spoken or sung text in the original language.'
        : 'Leave "original" empty.',
      diarize
        ? 'Identify each speaking character or singer consistently by their real name in Kurdish (e.g., ئارام، نازەنین، گۆرانیبێژ) from the video/audio/dialogue, or by a concise Kurdish role if unnamed (e.g., کچەکە، شۆفێر، کوڕەکە). NEVER use "ق"، "ق.١"، "ق.٢"، or "Speaker 1".'
        : 'Leave "speaker" empty.',
      contextText,
    ].join('\n');
  };

  const callChunkRange = async (
    s: number,
    e: number,
    useFps: boolean,
    preferFast = true,
    fpsValue = 0.25,
    gapFocus = false
  ) => {
    const filePart: Record<string, unknown> = {
      fileData: { fileUri, mimeType },
    };
    if (!isAudioOnly) {
      filePart.videoMetadata = {
        startOffset: `${Math.floor(s)}s`,
        endOffset: `${Math.ceil(e)}s`,
        ...(useFps ? { fps: fpsValue } : {}),
      };
    }
    return await generateContentSmart({
      contents: [
        {
          role: 'user',
          parts: [filePart as never, { text: buildChunkPrompt(s, e, gapFocus) }],
        },
      ],
      responseSchema: CUE_LIST_SCHEMA,
      mediaResolution: isAudioOnly ? undefined : MediaResolution.MEDIA_RESOLUTION_LOW,
      preferFast,
    });
  };

  let resp;
  let usedFps = true;
  try {
    resp = await callChunkRange(startSec, endSec, true, true, 0.25, false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isAudioOnly && (msg.includes('fps') || msg.includes('INVALID_ARGUMENT') || msg.includes('400'))) {
      usedFps = false;
      resp = await callChunkRange(startSec, endSec, false, true, 0.25, false);
    } else {
      throw err;
    }
  }

  let parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(resp.text);
  if (parsed === null) {
    const retryResp = await callChunkRange(startSec, endSec, usedFps, false, 0.5, false);
    parsed = parseJsonOrNull<{ cues?: ServerCue[] }>(retryResp.text);
  }
  let cues = clampAndCleanCues(parsed?.cues ?? [], startSec, endSec);

  if (cues.length === 0 && chunkLenSec >= 20) {
    try {
      const verifyResp = await callChunkRange(startSec, endSec, usedFps, false, 0.5, true);
      const verifyParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(verifyResp.text);
      cues = clampAndCleanCues(verifyParsed?.cues ?? [], startSec, endSec);
    } catch {
      // ignore transient error
    }
  }

  if (cues.length > 0 && chunkLenSec >= 25) {
    const gaps = findTimeGaps(cues, startSec, endSec, 16).slice(0, 2);
    for (const gap of gaps) {
      try {
        const gapResp = await callChunkRange(gap.start, gap.end, usedFps, false, 0.5, true);
        const gapParsed = parseJsonOrNull<{ cues?: ServerCue[] }>(gapResp.text);
        const gapCues = clampAndCleanCues(gapParsed?.cues ?? [], gap.start, gap.end);
        if (gapCues.length > 0) {
          cues = clampAndCleanCues([...cues, ...gapCues], startSec, endSec, {
            allowRelativeOffset: false,
          });
        }
      } catch {
        // non-fatal
      }
    }
  }

  return cues;
}

export async function translateCueBatch(params: {
  cues: Array<{ id: string; text: string }>;
  dialect: Dialect;
}): Promise<Array<{ id: string; kurdish: string }>> {
  const { cues, dialect } = params;
  if (cues.length === 0) return [];
  const guide = getKurdishSystemGuide(dialect);

  const resp = await generateContentSmart({
    contents: [
      guide,
      '',
      `Translate every subtitle item below by id into natural, accurate ${
        dialect === 'kurmanji' ? 'Kurmanji Kurdish (Latin)' : 'Sorani Kurdish (ckb)'
      }. Keep the exact same "id" values.`,
      JSON.stringify(cues),
    ].join('\n'),
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              kurdish: { type: Type.STRING },
            },
            required: ['id', 'kurdish'],
          },
        },
      },
      required: ['items'],
    },
    preferFast: true,
  });

  const parsed = parseJsonSafely<{ items?: Array<{ id: string; kurdish: string }> }>(resp.text, {
    items: [],
  });
  return parsed.items ?? [];
}

export async function proofreadCueBatch(params: {
  cues: Array<{ id: string; original?: string; kurdish: string }>;
  dialect: Dialect;
}): Promise<Array<{ id: string; kurdish: string }>> {
  const { cues, dialect } = params;
  if (cues.length === 0) return [];
  const guide = getKurdishSystemGuide(dialect);

  const resp = await generateContentSmart({
    contents: [
      guide,
      '',
      'Proofread and elevate these Kurdish subtitle lines: fix any spelling mistakes (ک/ك, ی/ي, ڕ/ر, ڵ/ل, ۆ, ێ), unnatural phrasing, or punctuation errors while keeping them concise and accurate to the original text when provided. Return exact matching IDs.',
      JSON.stringify(cues),
    ].join('\n'),
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              kurdish: { type: Type.STRING },
            },
            required: ['id', 'kurdish'],
          },
        },
      },
      required: ['items'],
    },
  });

  const parsed = parseJsonSafely<{ items?: Array<{ id: string; kurdish: string }> }>(resp.text, {
    items: [],
  });
  return parsed.items ?? [];
}

// ------------------ AI Kurdish Dubbing (Live Audio) Engine ------------------

const dubAudioCache = new Map<string, string>();
const dubInflight = new Map<string, Promise<string>>();

const FEMALE_SPEAKER_HINTS =
  /کچ|ژن|دایک|خوشک|خانم|ئافرەت|پوور|نەنک|سارا|لەیلا|ناز|شیرین|مەریەم|ئەڤا|ئێما|ئانا|سۆفیا|جولیا|ئێلی|کلێر|ڕەیچڵ|کەیت|ماری|لاورا|نۆرا|sarah|anna|maria|lisa|emily|emma|ava|kate|rachel|claire|mary|laura|mother|mom|girl|woman|wife|sister|queen|princess/i;

const YOUTH_SPEAKER_HINTS =
  /منداڵ|کوڕە بچووک|کچە بچووک|بچکۆل|child|kid|boy/i;

type DubVoiceName =
  | 'Charon'
  | 'Fenrir'
  | 'Puck'
  | 'Kore'
  | 'Zephyr';

function pickDubVoice(speaker?: string): DubVoiceName {
  const clean = (speaker || '').trim();
  if (!clean) return 'Charon';
  if (YOUTH_SPEAKER_HINTS.test(clean)) return 'Puck';
  if (FEMALE_SPEAKER_HINTS.test(clean)) {
    const femalePool: DubVoiceName[] = ['Kore', 'Zephyr'];
    let hash = 0;
    for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) | 0;
    return femalePool[Math.abs(hash) % femalePool.length];
  }
  const malePool: DubVoiceName[] = ['Charon', 'Fenrir', 'Puck'];
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) | 0;
  return malePool[Math.abs(hash) % malePool.length];
}

export function cleanTextForKurdishDubbing(raw: string): string {
  const withoutTags = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[♪♫★☆]+/g, ' ')
    .replace(/^\s*[-–—]\s*/g, '')
    .replace(/ك/g, 'ک')
    .replace(/ي/g, 'ی')
    .replace(/ى/g, 'ی')
    .replace(/ة/g, 'ە')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutTags || /^[-–—.,!?؟،\s]+$/.test(withoutTags)) {
    return '';
  }
  return withoutTags;
}

// Trim leading/trailing digital silence from 24kHz mono 16-bit LE PCM without clipping soft Kurdish endings
function trimPcmSilence(pcm: Buffer): Buffer {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount < 480) return pcm;

  const threshold = 95;
  let firstActive = -1;
  let lastActive = -1;

  for (let i = 0; i < sampleCount; i++) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > threshold) {
      firstActive = i;
      break;
    }
  }
  if (firstActive === -1) return pcm;

  for (let i = sampleCount - 1; i >= firstActive; i--) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > threshold) {
      lastActive = i;
      break;
    }
  }

  // Keep 55ms leading pad (1320 samples) & 115ms trailing pad (2760 samples) at 24kHz
  const startIdx = Math.max(0, firstActive - 1320);
  const endIdx = Math.min(sampleCount - 1, Math.max(firstActive, lastActive) + 2760);
  const sliced = Buffer.from(pcm.subarray(startIdx * 2, (endIdx + 1) * 2));

  // Apply gentle 14ms fade-in/out (336 samples) to eliminate clicks without cutting syllables
  const outSamples = Math.floor(sliced.length / 2);
  const fadeLen = Math.min(336, Math.floor(outSamples / 4));
  for (let i = 0; i < fadeLen; i++) {
    const gainIn = i / fadeLen;
    const sIn = Math.round(sliced.readInt16LE(i * 2) * gainIn);
    sliced.writeInt16LE(sIn, i * 2);

    const tailIdx = outSamples - 1 - i;
    const sOut = Math.round(sliced.readInt16LE(tailIdx * 2) * gainIn);
    sliced.writeInt16LE(sOut, tailIdx * 2);
  }
  return sliced;
}

function pcmToWavBase64(pcm: Buffer): string {
  const trimmed = trimPcmSilence(pcm);
  const wavHdr = Buffer.alloc(44);
  wavHdr.write('RIFF', 0);
  wavHdr.writeUInt32LE(36 + trimmed.length, 4);
  wavHdr.write('WAVE', 8);
  wavHdr.write('fmt ', 12);
  wavHdr.writeUInt32LE(16, 16);
  wavHdr.writeUInt16LE(1, 20);
  wavHdr.writeUInt16LE(1, 22);
  wavHdr.writeUInt32LE(24000, 24);
  wavHdr.writeUInt32LE(48000, 28);
  wavHdr.writeUInt16LE(2, 32);
  wavHdr.writeUInt16LE(16, 34);
  wavHdr.write('data', 36);
  wavHdr.writeUInt32LE(trimmed.length, 40);
  return Buffer.concat([wavHdr, trimmed]).toString('base64');
}

function cacheDubAudio(key: string, base64Wav: string) {
  while (dubAudioCache.size >= 500) {
    const oldest = dubAudioCache.keys().next().value;
    if (!oldest) break;
    dubAudioCache.delete(oldest);
  }
  dubAudioCache.set(key, base64Wav);
}

function soraniNumberToWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 9999 || !Number.isInteger(n)) return String(n);
  if (n === 0) return 'سفر';
  const ones = ['', 'یەک', 'دوو', 'سێ', 'چوار', 'پێنج', 'شەش', 'حەوت', 'هەشت', 'نۆ'];
  const teens = [
    'دە', 'یازدە', 'دوازدە', 'سێزدە', 'چواردە', 'پازدە', 'شازدە', 'حەڤدە', 'هەژدە', 'نۆزدە',
  ];
  const tens = ['', '', 'بیست', 'سی', 'چل', 'پەنجا', 'شەست', 'حەفتا', 'هەشتا', 'نەوەد'];
  const hundreds = [
    '', 'سەد', 'دوو سەد', 'سێ سەد', 'چوار سەد', 'پێنج سەد', 'شەش سەد', 'حەوت سەد', 'هەشت سەد', 'نۆ سەد',
  ];

  const parts: string[] = [];
  const th = Math.floor(n / 1000);
  const remTh = n % 1000;
  if (th > 0) parts.push(th === 1 ? 'هەزار' : `${ones[th]} هەزار`);
  const hu = Math.floor(remTh / 100);
  const remHu = remTh % 100;
  if (hu > 0) parts.push(hundreds[hu]);
  if (remHu >= 10 && remHu <= 19) {
    parts.push(teens[remHu - 10]);
  } else {
    const te = Math.floor(remHu / 10);
    const on = remHu % 10;
    if (te >= 2) parts.push(tens[te]);
    if (on > 0) parts.push(ones[on]);
  }
  return parts.join(' و ');
}

function deterministicSpokenNormalize(text: string, dialect: Dialect): string {
  if (dialect === 'kurmanji') return text;
  // Convert Arabic-Indic / Persian digits to ASCII digits first
  let out = text
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));

  // Common spoken phrases & abbreviations in film subtitles
  out = out
    .replace(/\bOK\b|\bOkay\b/gi, 'باشە')
    .replace(/\bDr\.?\s*/gi, 'دکتۆر ')
    .replace(/\bMr\.?\s*/gi, 'بەڕێز ')
    .replace(/\bMrs\.?\s*/gi, 'خاتوو ')
    .replace(/\bMs\.?\s*/gi, 'خاتوو ')
    .replace(/\bFBI\b/gi, 'ئێف بی ئای')
    .replace(/\bCIA\b/gi, 'سی ئای ئەی')
    .replace(/\bUSA\b/gi, 'ئەمریکا')
    .replace(/\bTV\b/gi, 'تی ڤی')
    .replace(/\bGPS\b/gi, 'جی پی ئێس')
    .replace(/\bVIP\b/gi, 'ڤی ئای پی')
    .replace(/\bDNA\b/gi, 'دی ئێن ئەی')
    .replace(/\bSOS\b/gi, 'ئێس ئۆ ئێس')
    .replace(/\bAI\b/gi, 'ژیریی دەستکرد')
    .replace(/(\d+)\s*%/g, (_, num) => `${soraniNumberToWords(Number(num))} لە سەد`)
    .replace(/\$\s*(\d+)/g, (_, num) => `${soraniNumberToWords(Number(num))} دۆلار`)
    .replace(/(\d{1,2}):00\b/g, (_, h) => soraniNumberToWords(Number(h)))
    .replace(/(\d{1,2}):(\d{2})\b/g, (_, h, m) =>
      m === '30'
        ? `${soraniNumberToWords(Number(h))} و نیو`
        : `${soraniNumberToWords(Number(h))} و ${soraniNumberToWords(Number(m))} خولەک`
    )
    .replace(/\b\d{1,4}\b/g, (num) => soraniNumberToWords(Number(num)))
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

// Convert remaining foreign loanwords/complex numbers into pure natural spoken Kurdish when present
async function prepareDubbingScript(
  items: Array<{ id: string; text: string }>,
  dialect: Dialect
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const needsAiPolish: Array<{ id: string; text: string }> = [];

  for (const it of items) {
    const det = deterministicSpokenNormalize(it.text, dialect);
    result.set(it.id, det);
    const hasNumbersOrSymbols = /\d|[%$€£]/.test(det);
    const hasLatinInSorani = dialect === 'sorani' && /[A-Za-z]{2,}/.test(det);
    if (hasNumbersOrSymbols || hasLatinInSorani) {
      needsAiPolish.push({ id: it.id, text: det });
    }
  }

  if (needsAiPolish.length === 0) return result;

  const instruction =
    dialect === 'kurmanji'
      ? 'Rewrite any digits, times, currencies, or symbols in these Kurmanji Kurdish lines into natural spoken Kurmanji words. Return only JSON.'
      : [
          'تەنها وشە ئینگلیزی و ژمارە و کورتکراوە ماوەکانی ناو ئەم دێڕە کوردییانە بگۆڕە بۆ شێوەی خوێندنەوەی کوردی سۆرانی (بۆ نموونە ناوە بیانییەکان وەک Jack -> جاک)، بەبێ گۆڕینی وشە کوردییەکان:',
        ].join('\n');

  try {
    const ai = getAI();
    const resp = await Promise.race([
      ai.models.generateContent({
        model: MODEL_FAST,
        contents: [instruction, JSON.stringify(needsAiPolish)].join('\n'),
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    spoken: { type: Type.STRING },
                  },
                  required: ['id', 'spoken'],
                },
              },
            },
            required: ['items'],
          },
        },
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1100)),
    ]);

    if (resp && 'text' in resp) {
      const parsed = parseJsonSafely<{ items?: Array<{ id: string; spoken: string }> }>(
        resp.text,
        { items: [] }
      );
      for (const row of parsed.items ?? []) {
        const cleaned = cleanTextForKurdishDubbing(row.spoken || '');
        if (cleaned) {
          result.set(row.id, cleaned);
        }
      }
    }
  } catch {
    // Non-fatal: deterministic normalization already handled most cases
  }

  return result;
}

function normalizeKurdishForCompare(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ك]/g, 'ک')
    .replace(/[يى]/g, 'ی')
    .replace(/[ةه]/g, 'ە')
    .replace(/ڕ/g, 'ر')
    .replace(/ڵ/g, 'ل')
    .replace(/ۆ/g, 'و')
    .replace(/ێ/g, 'ی')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function evaluateDubTranscript(
  expected: string,
  transcript: string
): { doubled: boolean; deviated: boolean; overlap: number } {
  const cleanExpected = normalizeKurdishForCompare(expected);
  const cleanHeard = normalizeKurdishForCompare(transcript);
  if (!cleanHeard || cleanExpected.length < 8) {
    return { doubled: false, deviated: false, overlap: 1 };
  }
  const expectedWords = cleanExpected.split(' ').filter((w) => w.length >= 2);
  const heardWords = cleanHeard.split(' ').filter((w) => w.length >= 2);
  if (expectedWords.length < 3 || heardWords.length < 2) {
    return { doubled: false, deviated: false, overlap: 1 };
  }
  if (heardWords.length > expectedWords.length * 1.65) {
    return { doubled: true, deviated: true, overlap: 0 };
  }
  const heardCompact = cleanHeard.replace(/\s+/g, '');
  let matches = 0;
  for (const w of expectedWords) {
    if (cleanHeard.includes(w) || (w.length >= 3 && heardCompact.includes(w))) {
      matches++;
    }
  }
  const overlap = matches / expectedWords.length;
  return { doubled: false, deviated: overlap < 0.28, overlap };
}

async function synthesizeSingleTurnViaLive(params: {
  voiceName: DubVoiceName;
  dialect: Dialect;
  spokenText: string;
}): Promise<{ wavBase64: string; complete: boolean; doubled: boolean; deviated: boolean; overlap: number }> {
  const liveAi = getLiveAI();
  let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
  let currentResolve:
    | ((res: { pcm: Buffer; transcript: string; complete: boolean }) => void)
    | null = null;
  let currentTimer: ReturnType<typeof setTimeout> | null = null;
  let chunks: Buffer[] = [];
  let transcript = '';
  let turnCompleted = false;

  const finishTurn = (complete: boolean) => {
    if (currentTimer) {
      clearTimeout(currentTimer);
      currentTimer = null;
    }
    if (currentResolve) {
      const r = currentResolve;
      currentResolve = null;
      r({ pcm: Buffer.concat(chunks), transcript: transcript.trim(), complete });
    }
  };

  try {
    session = await liveAi.live.connect({
      model: MODEL_LIVE,
      config: {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: params.voiceName } },
        },
        systemInstruction:
          params.dialect === 'kurmanji'
            ? [
                'You are a deterministic Text-to-Speech (TTS) audio synthesizer for Kurmanji Kurdish (kmr).',
                'You are NOT a chatbot. When the user gives text inside >>> and <<<, pronounce ONLY those exact Kurmanji words ONCE verbatim at a crisp, natural film-dubbing pace with authentic native pronunciation (ê, î, û, ç, ş, q, x).',
                'Always finish the very last syllable completely. NEVER repeat twice, reply, answer questions, paraphrase, add, or skip words.',
              ].join('\n')
            : [
                'You are a deterministic Text-to-Speech (TTS) audio synthesizer for Central Kurdish (Sorani / کوردیی سۆرانی).',
                'You are NOT a chatbot. When the user gives text inside >>> and <<<, pronounce ONLY those exact Kurdish words ONCE verbatim at a crisp, natural film-dubbing pace in a clear Kurdish cinema voice (proper ڕ, ڵ, ۆ, ێ, ە, پ, چ, ژ, ڤ, گ).',
                'Always finish the very last syllable completely. NEVER repeat twice, reply, answer questions, paraphrase, add, or skip words.',
              ].join('\n'),
      },
      callbacks: {
        onmessage: (msg: LiveServerMessage) => {
          if (msg.serverContent?.outputTranscription?.text) {
            transcript += msg.serverContent.outputTranscription.text;
          }
          for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              chunks.push(Buffer.from(part.inlineData.data, 'base64'));
            }
          }
          if (msg.serverContent?.turnComplete) {
            turnCompleted = true;
            finishTurn(true);
          }
        },
        onerror: () => finishTurn(false),
        onclose: () => finishTurn(turnCompleted),
      },
    });

    const turnResult = await new Promise<{ pcm: Buffer; transcript: string; complete: boolean }>(
      (resolve) => {
        currentResolve = resolve;
        currentTimer = setTimeout(() => finishTurn(false), 7500);
        try {
          session!.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: `READ ALOUD ONCE VERBATIM AT NATURAL DUBBING PACE (DO NOT REPEAT OR ANSWER):\n>>> ${params.spokenText} <<<`,
                  },
                ],
              },
            ],
            turnComplete: true,
          });
        } catch {
          finishTurn(false);
        }
      }
    );

    if (!turnResult.complete || turnResult.pcm.length <= 800) {
      return { wavBase64: '', complete: false, doubled: false, deviated: false, overlap: 0 };
    }

    const check = evaluateDubTranscript(params.spokenText, turnResult.transcript);
    const wavBase64 = check.doubled ? '' : pcmToWavBase64(turnResult.pcm);
    return {
      wavBase64,
      complete: true,
      doubled: check.doubled,
      deviated: check.deviated,
      overlap: check.overlap,
    };
  } finally {
    try {
      session?.close();
    } catch {
      // ignore
    }
  }
}

async function synthesizeCueAndCacheViaLive(params: {
  voiceName: DubVoiceName;
  dialect: Dialect;
  cacheKey: string;
  spokenText: string;
}): Promise<string> {
  const attempt1 = await synthesizeSingleTurnViaLive({
    voiceName: params.voiceName,
    dialect: params.dialect,
    spokenText: params.spokenText,
  });
  if (attempt1.wavBase64 && attempt1.complete && !attempt1.deviated) {
    cacheDubAudio(params.cacheKey, attempt1.wavBase64);
    return attempt1.wavBase64;
  }

  // Clean one-time retry on fresh session if turn deviated, doubled, or was incomplete
  const attempt2 = await synthesizeSingleTurnViaLive({
    voiceName: params.voiceName,
    dialect: params.dialect,
    spokenText: params.spokenText,
  });
  if (attempt2.wavBase64 && attempt2.complete && !attempt2.deviated) {
    cacheDubAudio(params.cacheKey, attempt2.wavBase64);
    return attempt2.wavBase64;
  }

  // If both attempts produced complete non-doubled audio, keep the closer match instead of leaving a silent hole
  const candidates = [attempt1, attempt2].filter((a) => a.complete && a.wavBase64 && !a.doubled);
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.overlap - a.overlap);
    cacheDubAudio(params.cacheKey, candidates[0].wavBase64);
    return candidates[0].wavBase64;
  }

  throw new Error('دەنگی دۆبلاژ دروست نەکرا.');
}

export async function synthesizeDubCue(params: {
  text: string;
  speaker?: string;
  dialect: Dialect;
}): Promise<string> {
  const cleanText = cleanTextForKurdishDubbing(params.text);
  if (!cleanText) return '';

  const voiceName = pickDubVoice(params.speaker);
  const cacheKey = `${params.dialect}:${voiceName}:${cleanText}`;
  const cached = dubAudioCache.get(cacheKey);
  if (cached) {
    dubAudioCache.delete(cacheKey);
    dubAudioCache.set(cacheKey, cached);
    return cached;
  }

  const inflight = dubInflight.get(cacheKey);
  if (inflight) return await inflight;

  const job = (async () => {
    const preparedMap = await prepareDubbingScript(
      [{ id: 'single', text: cleanText }],
      params.dialect
    );
    const spokenText = preparedMap.get('single') || cleanText;
    return await synthesizeCueAndCacheViaLive({
      voiceName,
      dialect: params.dialect,
      cacheKey,
      spokenText,
    });
  })();

  dubInflight.set(cacheKey, job);
  try {
    return await job;
  } catch (err) {
    throw formatFriendlyGeminiError(err);
  } finally {
    dubInflight.delete(cacheKey);
  }
}

export async function synthesizeDubBatch(params: {
  items: Array<{ id: string; text: string; speaker?: string }>;
  dialect: Dialect;
}): Promise<Array<{ id: string; audioBase64?: string; mimeType?: string }>> {
  const list = params.items.slice(0, 8);
  const results: Array<{ id: string; audioBase64?: string; mimeType?: string }> = list.map(
    (item) => ({ id: item.id })
  );

  const pending: Array<{
    idx: number;
    id: string;
    cleanText: string;
    voiceName: DubVoiceName;
    cacheKey: string;
  }> = [];

  for (let idx = 0; idx < list.length; idx++) {
    const item = list[idx];
    const cleanText = cleanTextForKurdishDubbing(item.text);
    if (!cleanText) continue;

    const voiceName = pickDubVoice(item.speaker);
    const cacheKey = `${params.dialect}:${voiceName}:${cleanText}`;
    const cached = dubAudioCache.get(cacheKey);
    if (cached) {
      dubAudioCache.delete(cacheKey);
      dubAudioCache.set(cacheKey, cached);
      results[idx] = { id: item.id, audioBase64: cached, mimeType: 'audio/wav' };
      continue;
    }
    pending.push({ idx, id: item.id, cleanText, voiceName, cacheKey });
  }

  if (pending.length === 0) return results;

  // Step 1: Normalize numbers/loanwords & polish spoken Kurdish in one fast parallel call
  const preparedMap = await prepareDubbingScript(
    pending.map((p) => ({ id: p.id, text: p.cleanText })),
    params.dialect
  );

  // Step 2: Run clean single-turn Live sessions in parallel with in-flight deduplication
  let cursor = 0;
  let firstErr: unknown = null;
  let producedCount = 0;

  const worker = async () => {
    while (cursor < pending.length) {
      const p = pending[cursor++];
      const spokenText = preparedMap.get(p.id) || p.cleanText;
      try {
        const existing = dubInflight.get(p.cacheKey);
        const b64 = existing
          ? await existing
          : await (() => {
              const job = synthesizeCueAndCacheViaLive({
                voiceName: p.voiceName,
                dialect: params.dialect,
                cacheKey: p.cacheKey,
                spokenText,
              });
              dubInflight.set(p.cacheKey, job);
              return job.finally(() => {
                if (dubInflight.get(p.cacheKey) === job) {
                  dubInflight.delete(p.cacheKey);
                }
              });
            })();
        if (b64) {
          results[p.idx] = { id: p.id, audioBase64: b64, mimeType: 'audio/wav' };
          producedCount++;
        }
      } catch (err) {
        if (!firstErr) firstErr = err;
      }
    }
  };

  const workers = Array.from({ length: Math.min(6, pending.length) }, () => worker());
  await Promise.all(workers);

  if (producedCount === 0 && pending.length > 0 && firstErr) {
    throw formatFriendlyGeminiError(firstErr);
  }

  return results;
}
