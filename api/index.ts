import { GoogleGenAI } from '@google/genai';
import { appPromise } from '../server.js';

const PLUTO_CATEGORIES = [
  'all', 'action', 'drama', 'comedy', 'horror', 'sci-fi',
  'thriller', 'romance', 'classics', 'documentary', 'animation', 'crime', 'family',
];

export default async function handler(req: any, res: any) {
  const app = await appPromise;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;

  // ١. یاریدەدەری زیرەکی کوردی: مستەفا (بە زانیاریی ناو پەسار + زانیاریی دەرەوە و یوتیوب و گووگڵ)
  if (req.url?.startsWith('/api/mustafa') && req.method === 'POST') {
    try {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body);
      const userMessage = String(body?.message || '').trim();
      const history = Array.isArray(body?.history) ? body.history : [];

      if (!userMessage) {
        return res.status(400).json({ error: 'تکایە پرسیارەکەت بنووسە.' });
      }

      let availableMovies: Array<{ title: string; year?: string; provider: string }> = [];
      if (host) {
        const [plutoRes, archiveRes] = await Promise.all([
          fetch(`${proto}://${host}/api/cinema/catalog?provider=pluto&category=all`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          fetch(`${proto}://${host}/api/cinema/catalog?provider=archive`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);
        const allItems = [...(plutoRes?.items || []), ...(archiveRes?.items || [])];
        availableMovies = allItems.slice(0, 100).map((m: any) => ({
          title: m.title,
          year: m.year,
          provider: m.provider === 'pluto' ? 'Pluto TV' : 'Archive Cinema',
        }));
      }

      const moviesListText = availableMovies
        .map((m) => `- ${m.title}${m.year ? ` (${m.year})` : ''} [${m.provider}]`)
        .join('\n');

      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const systemInstruction = [
        'تۆ ناوت «مستەفا»یە، گەنجێکی کوردی ڕووخۆش، زیرەک، و قسەخۆشیت لە ناو ئەپی «پەسار».',
        'تەنها بە زمانی کوردیی سۆرانیی زۆر شیرین و سروشتی قسە بکە (ک، ی، ە، ۆ، ێ، ڕ، ڵ).',
        'تۆ هەم شارەزای هەموو فیلمەکانی ناو ئەپی «پەسار»ـیت و هەم دەستت بە هەموو زانیارییەکانی دەرەوە و یوتیوب و گووگڵ دەگات:',
        '١. کاتێک بەکارهێنەر داوای پێشنیاری فیلم دەکات بۆ ناو ئەپی پەسار، تەنها لەم لیستە بەردەستەی خوارەوە فیلم هەڵبژێرە کە بە ڕاستی لە ناو ئەپی «پەسار»ـدا هەن (ناوە ئینگلیزییەکەی بنووسە و پێی بڵێ لە Pluto TV یان Archive Cinemaـیە).',
        '٢. کاتێک بەکارهێنەر داوای پێشنیاری ڤیدیۆی یوتیوب، هەواڵ، وەرزش، تەکنەلۆژیا، یان هەر زانیارییەکی دەرەوە دەکات، بە دڵخۆشییەوە وەڵامی بدەرەوە و ناونیشانی ڤیدیۆی خۆش و بەسوودی یوتیوبی بۆ بنووسە تا لە بەشی یوتیوبی ئەپی پەسار سەیری بکات!',
        'لیستی فیلمە بەردەستەکانی ناو ئەپی پەسار:',
        moviesListText || 'Rush Hour, Inglourious Basterds, World War Z, Semi-Pro, The Notebook',
      ].join('\n');

      const chatHistoryText = history
        .slice(-6)
        .map((h: any) => `${h.role === 'user' ? 'بەکارهێنەر' : 'مستەفا'}: ${h.text}`)
        .join('\n');

      const fullPrompt = `${systemInstruction}\n\n${chatHistoryText ? chatHistoryText + '\n' : ''}بەکارهێنەر: ${userMessage}\nمستەفا:`;

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: fullPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      return res.status(200).json({
        reply: response.text?.trim() || 'ببوورە، ئێستا نەمتوانی وەڵام بدەمەوە. دووبارە هەوڵبدەرەوە!',
      });
    } catch {
      return res.status(500).json({
        error: 'کێشەیەک لە پەیوەندی بە مستەفاوە ڕوویدا، تکایە دووبارە هەوڵبدەرەوە.',
      });
    }
  }

  // ٢. سکرۆڵی بێکۆتاییی Pluto TV + چاککردنی بەشی ئەنیمێ
  if (req.url?.startsWith('/api/cinema/catalog') && host) {
    const urlObj = new URL(req.url, 'http://localhost');
    const provider = urlObj.searchParams.get('provider') || '';
    const category = urlObj.searchParams.get('category') || '';
    const q = urlObj.searchParams.get('q') || '';
    const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10));

    if (provider === 'animeheaven') {
      try {
        const searchQ = q || 'anime';
        const [plutoAnime, archiveAnime] = await Promise.all([
          fetch(`${proto}://${host}/api/cinema/catalog?provider=pluto&q=${encodeURIComponent(searchQ)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          fetch(`${proto}://${host}/api/cinema/catalog?provider=archive&q=${encodeURIComponent(searchQ)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);
        const merged = [...(plutoAnime?.items || []), ...(archiveAnime?.items || [])];
        return res.status(200).json(page === 1 ? { categories: [], items: merged } : { items: [] });
      } catch {}
    }

    if (provider === 'pluto' && !q) {
      const catIndex = page - 1;
      if (catIndex < PLUTO_CATEGORIES.length) {
        const targetCat =
          page === 1 && category && category !== 'all' && category !== 'featured'
            ? category
            : PLUTO_CATEGORIES[catIndex];

        if (page > 1) {
          try {
            const nextRes = await fetch(
              `${proto}://${host}/api/cinema/catalog?provider=pluto&category=${encodeURIComponent(targetCat)}&page=1`
            ).then((r) => (r.ok ? r.json() : null));
            if (nextRes && Array.isArray(nextRes.items)) {
              return res.status(200).json({ items: nextRes.items });
            }
          } catch {}
        }
      } else {
        return res.status(200).json({ items: [] });
      }
    }
  }

  return app(req, res);
}
