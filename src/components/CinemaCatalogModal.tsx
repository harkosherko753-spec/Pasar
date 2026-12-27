import React, { useEffect, useRef, useState } from 'react';
import {
  Clapperboard,
  Clock,
  ExternalLink,
  Film,
  Globe,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import type {
  CinemaCatalogItem,
  CinemaCategory,
  CinemaProvider,
  CinemaProviderMeta,
  CinemaResolvedMovie,
} from '../types';
import { apiFetchJson } from '../utils/api';

interface CinemaCatalogModalProps {
  open: boolean;
  onClose: () => void;
  onStartCinemaMovie: (details: CinemaResolvedMovie) => void;
}

const DEFAULT_PROVIDERS: CinemaProviderMeta[] = [
  { id: 'pluto', label: 'Pluto TV', subtitle: 'زیاتر لە ٢٠٠٠ فلیمی خۆڕایی' },
  { id: 'archive', label: 'Archive Cinema', subtitle: 'فلیمی خۆڕایی جیهانی و کلاسیک' },
  { id: 'animeheaven', label: 'AnimeHeaven', subtitle: 'تایبەت بە فلیم و زنجیرەی ئەنیمی' },
  { id: 'asiancrush', label: 'Korean Cinema', subtitle: 'تایبەت بە فلیمی کۆری' },
];

export function CinemaCatalogModal({
  open,
  onClose,
  onStartCinemaMovie,
}: CinemaCatalogModalProps) {
  const [providers, setProviders] = useState<CinemaProviderMeta[]>(DEFAULT_PROVIDERS);
  const [activeProvider, setActiveProvider] = useState<CinemaProvider>('pluto');
  const [categories, setCategories] = useState<CinemaCategory[]>([]);
  const [activeCategory, setActiveCategory] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [items, setItems] = useState<CinemaCatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailableWatchUrl, setUnavailableWatchUrl] = useState<string | null>(null);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);
  const loaderRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (page === 1) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setError(null);
    setUnavailableWatchUrl(null);

    const params = new URLSearchParams();
    params.set('provider', activeProvider);
    params.set('page', String(page));
    if (activeQuery) {
      params.set('q', activeQuery);
    } else if (activeCategory) {
      params.set('category', activeCategory);
    }

    apiFetchJson<{
      providers?: CinemaProviderMeta[];
      categories?: CinemaCategory[];
      items: CinemaCatalogItem[];
    }>(`/api/cinema/catalog?${params.toString()}`)
      .then((res) => {
        if (cancelled) return;
        if (res.providers && res.providers.length > 0) {
          const filtered = res.providers.filter(
            (p) => p.id !== 'plex' && p.id !== 'tubi'
          );
          if (filtered.length > 0) {
            setProviders(filtered);
          }
        }
        if (res.categories && res.categories.length > 0) {
          setCategories(res.categories);
          if (!activeCategory && !activeQuery) {
            setActiveCategory(res.categories[0].id);
          }
        }
        const incoming = res.items || [];
        if (page === 1) {
          setItems(incoming);
        } else {
          setItems((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const unique = incoming.filter((m) => !seen.has(m.id));
            if (unique.length === 0) setHasMore(false);
            return [...prev, ...unique];
          });
        }
        if (incoming.length === 0) {
          setHasMore(false);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (page === 1) setItems([]);
        setHasMore(false);
        setError(
          err instanceof Error
            ? err.message
            : 'نەتوانرا فلیمەکانی ئەم وێبسایتە بار بکرێن.'
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadingMore(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeProvider, activeCategory, activeQuery, page]);

  useEffect(() => {
    if (!open || loading || loadingMore || !hasMore) return;
    const el = loaderRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setPage((prev) => prev + 1);
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, loading, loadingMore, hasMore, items.length]);

  if (!open) return null;

  const activeProviderMeta =
    providers.find((p) => p.id === activeProvider) || DEFAULT_PROVIDERS[0];

  const handleSelectProvider = (provider: CinemaProvider) => {
    if (provider === activeProvider || resolvingKey) return;
    setActiveProvider(provider);
    setActiveCategory('');
    setActiveQuery('');
    setSearchInput('');
    setCategories([]);
    setItems([]);
    setPage(1);
    setHasMore(true);
    setError(null);
    setUnavailableWatchUrl(null);
  };

  const handleSelectCategory = (catId: string) => {
    setActiveCategory(catId);
    setPage(1);
    setHasMore(true);
    setItems([]);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setUnavailableWatchUrl(null);
    setPage(1);
    setHasMore(true);
    setItems([]);
    setActiveQuery(searchInput.trim());
  };
  const handleTapMovie = async (movie: CinemaCatalogItem) => {
    if (resolvingKey) return;
    const itemKey = movie.provider + ':' + movie.id;
    setResolvingKey(itemKey);
    setError(null);
    setUnavailableWatchUrl(null);
    try {
      const details = await apiFetchJson<CinemaResolvedMovie>('/api/cinema/resolve', {
        method: 'POST',
        body: JSON.stringify({
          provider: movie.provider,
          idOrUrl: movie.id,
          vodId: movie.vodId,
        }),
      });

      if (!details.playable) {
        setUnavailableWatchUrl(details.watchUrl);
        setError(
          'ئەم فلیمە قفڵ کراوە (DRM) و پەخشی ڤیدیۆی کراوە نییە. فلیمێکی تر هەڵبژێرە.'
        );
        return;
      }

      onClose();
      onStartCinemaMovie({
        ...details,
        poster: details.poster || movie.poster,
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'نەتوانرا فلیمەکە بۆ ژێرنووس ئامادە بکرێت.'
      );
    } finally {
      setResolvingKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2.5 backdrop-blur-md sm:p-5">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-sky-400/30 bg-[#0B0F1A]/90 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-slate-100 sm:text-base">
                وێبسایتە خۆڕاییەکانی فلیم و ئەنیمی
              </h2>
              <p className="text-[11px] text-slate-400">
                پەنجە لە هەر فلیمێک بدە تا تەواوی فلیمەکە بکاتە ژێرنووسی کوردی
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700/70 text-slate-400 hover:border-sky-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-slate-800/80 bg-[#070A12]/80 px-4 py-2.5 sm:px-5">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {providers.map((p) => {
              const selected = p.id === activeProvider;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={Boolean(resolvingKey)}
                  onClick={() => handleSelectProvider(p.id)}
                  className={
                    selected
                      ? 'flex shrink-0 flex-col items-start rounded-xl border border-sky-400 bg-gradient-to-r from-sky-500 via-indigo-500 to-purple-600 px-3.5 py-2 text-right text-white shadow-lg shadow-indigo-500/30 transition'
                      : 'flex shrink-0 flex-col items-start rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-right text-slate-200 transition hover:border-sky-400/50'
                  }
                >
                  <span className="flex items-center gap-1.5 text-xs font-extrabold">
                    <Globe className="h-3.5 w-3.5" />
                    <span dir="ltr">{p.label}</span>
                  </span>
                  <span
                    className={
                      selected
                        ? 'mt-0.5 text-[10px] font-semibold text-white/90'
                        : 'mt-0.5 text-[10px] text-slate-400'
                    }
                  >
                    {p.subtitle}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2.5 border-b border-slate-800/80 bg-[#090D16]/80 px-4 py-3 sm:px-5">
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={'گەڕان لە ' + activeProviderMeta.label + '...'}
                className="w-full rounded-xl border border-slate-700/70 bg-[#060812] py-2.5 pr-9 pl-3 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-400 focus:outline-none sm:text-sm"
              />
            </div>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-gradient-to-r from-sky-500 to-purple-600 px-4 text-xs font-extrabold text-white shadow-md shadow-indigo-500/30 hover:opacity-95"
            >
              گەڕان
            </button>
            {activeQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setActiveQuery('');
                  setPage(1);
                  setHasMore(true);
                }}
                className="min-h-[40px] rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs font-semibold text-slate-300 hover:text-white"
              >
                پاککردنەوە
              </button>
            )}
          </form>

          {!activeQuery && categories.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleSelectCategory(cat.id)}
                  className={
                    activeCategory === cat.id
                      ? 'shrink-0 rounded-lg border border-sky-400 bg-gradient-to-r from-sky-500 to-purple-600 px-3 py-1.5 text-xs font-semibold text-white transition'
                      : 'shrink-0 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-sky-400/50'
                  }
                >
                  {cat.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3 text-xs text-red-200">
              <span>{error}</span>
              {unavailableWatchUrl && (
                <a
                  href={unavailableWatchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 font-bold text-white"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  کردنەوە لە وێبسایت
                </a>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-xs text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
              <span>هێنانی فلیمەکان لە {activeProviderMeta.label}...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-500">
              هیچ فلیمێک نەدۆزرایەوە. ناوێکی تر بنووسە یان وێبسایت/بەشێکی تر هەڵبژێرە.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {items.map((movie) => {
                  const itemKey = movie.provider + ':' + movie.id;
                  const isResolving = resolvingKey === itemKey;
                  return (
                    <button
                      key={itemKey}
                      type="button"
                      disabled={Boolean(resolvingKey)}
                      onClick={() => handleTapMovie(movie)}
                      className="group flex flex-col overflow-hidden rounded-xl border border-slate-800/80 bg-[#070A12]/80 text-right transition hover:border-sky-400 hover:shadow-lg hover:shadow-sky-500/15"
                    >
                      <div className="relative aspect-[2/3] w-full overflow-hidden bg-slate-900">
                        {movie.poster ? (
                          <img
                            src={movie.poster}
                            alt={movie.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <Film className="h-8 w-8 text-slate-600" />
                          </div>
                        )}

                        {movie.durationText && (
                          <span
                            dir="ltr"
                            className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-100 backdrop-blur-sm"
                          >
                            <Clock className="h-2.5 w-2.5 text-sky-400" />
                            {movie.durationText}
                          </span>
                        )}

                          {isResolving && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-2 text-center">
                            <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
                            <span className="text-[11px] font-bold text-sky-300">
                              ئامادەکردنی فلیم...
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-1 flex-col justify-between gap-1 p-2.5">
                        <div className="line-clamp-2 text-xs font-bold text-slate-100 group-hover:text-sky-300">
                          {movie.title}
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
                          <span className="font-mono tabular-nums">
                            {movie.year || ''}
                          </span>
                          <span className="text-[10px] text-sky-400">
                            ژێرنووسی کوردی
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div ref={loaderRef} className="flex justify-center py-6">
                {loadingMore && (
                  <div className="inline-flex items-center gap-2 text-xs text-sky-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>هێنانی فلیمی زیاتر...</span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

