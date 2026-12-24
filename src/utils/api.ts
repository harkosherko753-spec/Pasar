const CUSTOM_API_KEY = 'jernus_custom_api_base';

export function isLocalFileContext(): boolean {
  const proto = window.location.protocol;
  return proto === 'file:' || proto === 'content:' || proto === 'about:';
}

export function getApiBase(): string {
  try {
    const custom = localStorage.getItem(CUSTOM_API_KEY)?.trim();
    if (custom) return custom.replace(/\/+$/, '');
  } catch {
    // ignore storage restriction
  }

  if (isLocalFileContext() || window.__JERNUS_STANDALONE__) {
    const injected = window.__JERNUS_API_BASE__?.trim();
    if (injected && /^https?:\/\//i.test(injected)) {
      return injected.replace(/\/+$/, '');
    }
  }

  return '';
}

export function setCustomApiBase(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (!clean) {
      localStorage.removeItem(CUSTOM_API_KEY);
    } else {
      localStorage.setItem(CUSTOM_API_KEY, clean);
    }
  } catch {
    // ignore
  }
}

export function apiUrl(path: string): string {
  const base = getApiBase();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 502 || status === 503 || status === 504;
}

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  maxRetries?: number;
}

export async function apiFetchJson<T>(
  path: string,
  options?: ApiFetchOptions
): Promise<T> {
  const url = apiUrl(path);
  const { timeoutMs = 45000, maxRetries = 2, signal: outerSignal, ...fetchOpts } = options || {};
  let lastRes: Response | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res: Response;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    outerSignal?.addEventListener('abort', onOuterAbort);

    try {
      res = await fetch(url, {
        ...fetchOpts,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(fetchOpts.headers || {}),
        },
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError' && !outerSignal?.aborted;
      if (attempt < maxRetries && navigator.onLine && !outerSignal?.aborted) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      throw new Error(
        isTimeout
          ? 'وەڵامدانەوەی ڕاژەکار دواکەوت، تکایە دووبارە هەوڵبدەرەوە.'
          : !navigator.onLine
            ? 'ئینتەرنێت پچڕاوە. پڕۆژە پاشەکەوتکراوەکانت دەتوانیت بەردەوام ببینیت.'
            : isLocalFileContext()
              ? 'پەیوەندی بە ڕاژەکاری ژیریی دەستکردەوە نەکرا. دڵنیابە لە هێڵی ئینتەرنێت یان ناونیشانی ڕاژەکار.'
              : 'پەیوەندی بە ڕاژەکارەوە پچڕا، تکایە دووبارە هەوڵبدەرەوە.'
      );
    } finally {
      window.clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    }

    lastRes = res;
    if (isRetryableStatus(res.status) && attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      continue;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.redirected && contentType.includes('text/html')) {
      throw new Error(
        'ئەم لینکە کاتییە یان داوای چوونەژوورەوە دەکات — پەڕەکە نوێ بکەرەوە یان ئەپەکە لەسەر لینکی هەمیشەیی دابمەزرێنە.'
      );
    }

    if (contentType.includes('text/html')) {
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      throw new Error(
        'ڕاژەکارەکە هێشتا لە کارپێکردندایە یان لینکەکە کاتییە، کەمێکی تر دووبارە هەوڵبدەرەوە.'
      );
    }

    const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
    if (!res.ok) {
      throw new Error(data.error || `هەڵەی ڕاژەکار (${res.status})`);
    }
    return data;
  }

  throw new Error(`هەڵەی ڕاژەکار (${lastRes?.status || 503})`);
}
