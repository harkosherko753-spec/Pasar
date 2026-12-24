import React, { useEffect, useState } from 'react';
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
  { id: 'plex', label: 'Plex', subtitle: 'فلیمە نوێ و جیهانییەکان' },
  { id: 'tubi', label: 'Tubi', subtitle: 'هۆڵیوود و ئەکشن و دراما' },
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
  const [activeProvider, setActiveProvider] = useState<CinemaProvider>('plex');
  const [categories, setCategories] = useState<CinemaCategory[]>([]);
  const [activeCategory, setActiveCategory] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [items, setItems] = useState<CinemaCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailableWatchUrl, setUnavailableWatchUrl] = useState<string | null>(null);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUnavailableWatchUrl(null);

    const params = new URLSearchParams();
    params.set('provider', activeProvider);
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
          setProviders(res.providers);
        }
        if (res.categories && res.categories.length > 0) {
          setCategories(res.categories);
          if (!activeCategory && !activeQuery) {
            setActiveCategory(res.categories[0].id);
          }
        }
        setItems(res.items || []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setError(
          err instanceof Error
            ? err.message
            : 'نەتوانرا فلیمەکانی ئەم وێبسایتە بار بکرێن.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeProvider, activeCategory, activeQuery]);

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
    setError(null);
    setUnavailableWatchUrl(null);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setUnavailableWatchUrl(null);
    setActiveQuery(searchInput.trim());
  };

  // Single tap on any movie immediately starts full-movie Kurdish subtitling (never trailer)
  const handleTapMovie = async (movie: CinemaCatalogItem) => {
    if (resolvingKey) return;
    const itemKey = `${movie.provider}:${movie.id}`;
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
          `فلیمی «${details.title}» لە لایەن خاوەن مافەوە قفڵ کراوە (DRM) و پەخشی ڤیدیۆی کراوە نییە. فلیمێکی تر هەڵبژێرە.`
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2.5 backdrop-blur-sm sm:p-5">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#2A3140] bg-[#13161D]">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#242A36] px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#D99A26]/15 text-[#D99A26]">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-[#F3F5F8] sm:text-base">
                ٦ وێبسایتی فلیمی خۆڕایی جیهانی
              </h2>
              <p className="text-[11px] text-[#9BA3B4]">
                پەنجە لە هەر فلیمێک بدە تا تەواوی فلیمەکە بکاتە ژێرنووسی کوردی
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#2A3140] text-[#9BA3B4] hover:border-[#D99A26] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 6 Free Website Provider Tabs */}
        <div className="border-b border-[#242A36] bg-[#0B0D11] px-4 py-2.5 sm:px-5">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {providers.map((p) => {
              const selected = p.id === activeProvider;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={Boolean(resolvingKey)}
                  onClick={() => handleSelectProvider(p.id)}
                  className={`flex shrink-0 flex-col items-start rounded-xl border px-3.5 py-2 text-right transition ${
                    selected
                      ? 'border-[#D99A26] bg-[#D99A26] text-[#0B0D11]'
                      : 'border-[#242A36] bg-[#13161D] text-[#E2E8F0] hover:border-[#D99A26]/50'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-extrabold">
                    <Globe className="h-3.5 w-3.5" />
                    <span dir="ltr">{p.label}</span>
                  </span>
                  <span
                    className={`mt-0.5 text-[10px] ${
                      selected ? 'text-[#0B0D11]/80 font-semibold' : 'text-[#9BA3B4]'
                    }`}
                  >
                    {p.subtitle}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Search & Category Filter */}
        <div className="flex flex-col gap-2.5 border-b border-[#242A36] bg-[#0F1218] px-4 py-3 sm:px-5">
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6F7889]" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={`گەڕان لە ${activeProviderMeta.label} (ناوی فلیم، ئەکتەر، یان زمان بنووسە)...`}
                className="w-full rounded-xl border border-[#2A3140] bg-[#0B0D11] py-2.5 pr-9 pl-3 text-xs text-[#F3F5F8] placeholder-[#5B6475] focus:border-[#D99A26] focus:outline-none sm:text-sm"
              />
            </div>
            <button
              type="submit"
              className="min-h-[40px] rounded-xl bg-[#D99A26] px-4 text-xs font-extrabold text-[#0B0D11] hover:bg-[#E7AA36]"
            >
              گەڕان
            </button>
            {activeQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setActiveQuery('');
                }}
                className="min-h-[40px] rounded-xl border border-[#2A3140] bg-[#13161D] px-3 text-xs font-semibold text-[#9BA3B4] hover:text-white"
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
                  onClick={() => setActiveCategory(cat.id)}
                  className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    activeCategory === cat.id
                      ? 'border-[#D99A26] bg-[#D99A26] text-[#0B0D11]'
                      : 'border-[#242A36] bg-[#13161D] text-[#CBD5E1] hover:border-[#D99A26]/50'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Movie Poster Grid */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3 text-xs text-red-200">
              <span>{error}</span>
              {unavailableWatchUrl && (
                <a
                  href={unavailableWatchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#D99A26] px-3 py-1.5 font-bold text-[#0B0D11]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  کردنەوە لە وێبسایت
                </a>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-xs text-[#9BA3B4]">
              <Loader2 className="h-6 w-6 animate-spin text-[#D99A26]" />
              <span>هێنانی فلیمەکان لە {activeProviderMeta.label}...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-sm text-[#6F7889]">
              هیچ فلیمێک نەدۆزرایەوە. ناوێکی تر بنووسە یان وێبسایت/بەشێکی تر هەڵبژێرە.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {items.map((movie) => {
                const itemKey = `${movie.provider}:${movie.id}`;
                const isResolving = resolvingKey === itemKey;
                return (
                  <button
                    key={itemKey}
                    type="button"
                    disabled={Boolean(resolvingKey)}
                    onClick={() => handleTapMovie(movie)}
                    className="group flex flex-col overflow-hidden rounded-xl border border-[#242A36] bg-[#0B0D11] text-right transition hover:border-[#D99A26]"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#181C25]">
                      {movie.poster ? (
                        <img
                          src={movie.poster}
                          alt={movie.title}
                          loading="lazy"
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Film className="h-8 w-8 text-[#5B6475]" />
                        </div>
                      )}

                      {movie.durationText && (
                        <span
                          dir="ltr"
                          className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F3F5F8] backdrop-blur-sm"
                        >
                          <Clock className="h-2.5 w-2.5 text-[#D99A26]" />
                          {movie.durationText}
                        </span>
                      )}

                      {isResolving && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-2 text-center">
                          <Loader2 className="h-6 w-6 animate-spin text-[#D99A26]" />
                          <span className="text-[11px] font-bold text-[#F5C156]">
                            ئامادەکردنی فلیم...
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-1 flex-col justify-between gap-1 p-2.5">
                      <div className="line-clamp-2 text-xs font-bold text-[#F3F5F8] group-hover:text-[#F5C156]">
                        {movie.title}
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[11px] text-[#9BA3B4]">
                        <span className="font-mono tabular-nums">
                          {movie.year || ''}
                        </span>
                        <span className="text-[10px] text-[#D99A26]">
                          ژێرنووسی کوردی
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
