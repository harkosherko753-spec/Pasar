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
