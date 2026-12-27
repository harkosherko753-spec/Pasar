import { appPromise } from '../server.js';

export default async function handler(req: any, res: any) {
  const app = await appPromise;

  if (req.url?.startsWith('/api/cinema/catalog')) {
    const urlObj = new URL(req.url, 'http://localhost');
    const provider = urlObj.searchParams.get('provider') || '';
    const category = urlObj.searchParams.get('category') || '';
    const q = urlObj.searchParams.get('q') || '';
    const page = parseInt(urlObj.searchParams.get('page') || '1', 10);

    // کاتێک لە Pluto TV بەشی «هەموو» کراوەتەوە، هەموو بەشە جیاوازەکان پێکەوە دەهێنێت تا سەدان فیلمی جیاواز دەربکەون
    if (provider === 'pluto' && (!category || category === 'all' || category === 'featured') && !q && page === 1) {
      const cats = ['all', 'action', 'drama', 'comedy', 'horror', 'sci-fi', 'thriller', 'romance', 'classics', 'documentary'];
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;

      if (host) {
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
            return res.status(200).json({
              ...baseMeta,
              items: merged,
            });
          }
        } catch {
          // ئەگەر هەر کێشەیەک هەبوو دەگەڕێتەوە سەر دۆخی ئاسایی
        }
      }
    }

    // ڕاگرتنی دووبارەبوونەوە لە لاپەڕەکانی تردا
    if (page > 1 && !q) {
      return res.status(200).json({ items: [] });
    }
  }

  return app(req, res);
}
