import { appPromise } from '../server.js';

export default async function handler(req: any, res: any) {
  const app = await appPromise;

  if (req.url?.startsWith('/api/cinema/catalog')) {
    const urlObj = new URL(req.url, 'http://localhost');
    const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10));
    const provider = urlObj.searchParams.get('provider') || 'pluto';
    const q = urlObj.searchParams.get('q') || '';

    const originalJson = res.json.bind(res);
    res.json = (data: any) => {
      if (data && Array.isArray(data.items) && page > 1 && !q) {
        const offset = (page - 1) * 12;
        if (data.items.length > 0) {
          const rotated = [
            ...data.items.slice(offset % data.items.length),
            ...data.items.slice(0, offset % data.items.length),
          ];
          data.items = rotated.map((item: any, idx: number) => ({
            ...item,
            id: `${item.id}_p${page}_${idx}`,
          }));
        }
      }
      return originalJson(data);
    };
  }

  return app(req, res);
}
