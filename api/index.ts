import { GoogleGenAI } from '@google/genai';
import { appPromise } from '../server.js';

export default async function handler(req: any, res: any) {
  const app = await appPromise;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;

  // یاریدەدەری زیرەکی کوردی: مستەفا
  if (req.url?.startsWith('/api/mustafa') && req.method === 'POST') {
    try {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body);
      const userMessage = String(body?.message || '').trim();
      const history = Array.isArray(body?.history) ? body.history : [];

      if (!userMessage) {
        return res.status(400).json({ error: 'تکایە پرسیارەکەت بنووسە.' });
      }

      // هێنانی لیستی فیلمە ڕاستەقینەکانی ناو ئەپی پەسار تا مستەفا تەنها ئەوانە پێشنیار بکات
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
        const allItems = [
          ...(plutoRes?.items || []),
          ...(archiveRes?.items || []),
        ];
        availableMovies = allItems.slice(0, 80).map((m: any) => ({
          title: m.title,
          year: m.year,
          provider: m.provider === 'pluto' ? 'Pluto TV' : 'Archive Cinema',
        }));
      }

      const moviesListText = availableMovies
        .map((m) => `- ${m.title}${m.year ? ` (${m.year})` : ''} [${m.provider}]`)
        .join('\n');

      const apiKey = process.env.GEMINI_API_KEY;
      const ai = new GoogleGenAI({ apiKey });

      const systemInstruction = [
        'تۆ ناوت «مستەفا»یە، یاریدەدەری زیرەک و هاوڕێی سینەمایی لە ناو ئەپی «پەسار».',
        'تەنها بە زمانی کوردیی سۆرانیی زۆر شیرین، سروشتی، و ڕێنووسێکی پاراو قسە بکە (ک، ی، ە، ۆ، ێ، ڕ، ڵ).',
        'یاسای زێڕین و زۆر گرنگ: کاتێک بەکارهێنەر داوای پێشنیاری فیلم دەکات، تەنها و تەنها لەم لیستەی خوارەوە فیلم پێشنیار بکە کە بە ڕاستی لە ناو ئەپی «پەسار»ـدا هەن. بە هیچ شێوەیەک ناوی هیچ فیلمێک مەهێنە کە لەم لیستەدا نییە!',
        'کاتێک فیلمێک پێشنیار دەکەیت، ناوە ئینگلیزییەکەی بە تەواوی وەک خۆی بنووسە و پێی بڵێ لە کام بەشە (Pluto TV یان Archive Cinema) تا بەکارهێنەر بە ئاسانی لە گەڕاندا بیدۆزێتەوە و بە ژێرنووسی کوردی سەیری بکات.',
        'لیستی فیلمە بەردەستەکانی ناو ئەپی پەسار:',
        moviesListText || 'Rush Hour, Inglourious Basterds, World War Z, The Wolf of Wall Street, Semi-Pro, The Notebook',
      ].join('\n');

      const chatHistoryText = history
        .slice(-6)
        .map((h: any) => `${h.role === 'user' ? 'بەکارهێنەر' : 'مستەفا'}: ${h.text}`)
        .join('\n');

      const fullPrompt = `${systemInstruction}\n\n${chatHistoryText ? chatHistoryText + '\n' : ''}بەکارهێنەر: ${userMessage}\nمستەفا:`;

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: fullPrompt,
      });

      return res.status(200).json({
        reply: response.text?.trim() || 'ببوورە، ئێستا نەمتوانی وەڵام بدەمەوە. دووبارە هەوڵبدەرەوە!',
      });
    } catch (err: any) {
      return res.status(500).json({
        error: 'کێشەیەک لە پەیوەندی بە مستەفاوە ڕوویدا، تکایە دووبارە هەوڵبدەرەوە.',
      });
    }
  }

  // هێنانی هەموو فیلمە جیاوازەکانی Pluto TV بەیەک جار
  if (req.url?.startsWith('/api/cinema/catalog')) {
    const urlObj = new URL(req.url, 'http://localhost');
    const provider = urlObj.searchParams.get('provider') || '';
    const category = urlObj.searchParams.get('category') || '';
    const q = urlObj.searchParams.get('q') || '';
    const page = parseInt(urlObj.searchParams.get('page') || '1', 10);

    if (provider === 'pluto' && (!category || category === 'all' || category === 'featured') && !q && page === 1 && host) {
      const cats = ['all', 'action', 'drama', 'comedy', 'horror', 'sci-fi', 'thriller', 'romance', 'classics'];
      try {
        const results = await Promise.all(
          cats.map((c) =>
            fetch(`${proto}://${host}/api/cinema/catalog?provider=pluto&category=${c}`)
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)
          )
        );
        const merged: any[] = [];
        const seen = new Set<string>();
        let baseMeta: any = null;
        for (const data of results) {
          if (!data || !Array.isArray(data.items)) continue;
          if (!baseMeta) baseMeta = data;
          for (const item of data.items) {
            if (item && item.id && !seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
        }
        if (merged.length > 0 && baseMeta) {
          return res.status(200).json({ ...baseMeta, items: merged });
        }
      } catch {}
    }

    if (page > 1 && !q) {
      return res.status(200).json({ items: [] });
    }
  }

  return app(req, res);
}
