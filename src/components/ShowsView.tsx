import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
  Shuffle,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaItem } from '../types/media';
import {
  SHOW_GENRE_OPTIONS,
  fetchTVShowsDiscover,
  isAnimeLikeItem,
  trustedArtworkUrl,
} from '../services/catalogApi';
import { HeroBackdropPreview } from './HeroBackdropPreview';
import { MediaCard } from './MediaCard';
import { useI18n } from '../services/i18n';

interface ShowsViewProps {
  seedShows: MediaItem[];
  selectedGenreId: string;
  onSelectGenre: (genreId: string) => void;
  onOpenDetails: (item: MediaItem) => void;
  onPlay: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
  isInLater: (title: string) => boolean;
  onToggleFavorite?: (item: MediaItem) => void;
  isFavorite?: (title: string) => boolean;
  watchedProgressMap?: Record<string, { label: string; pct: number }>;
  onOpenTvMode?: () => void;
  paused?: boolean;
}

export const ShowsView: React.FC<ShowsViewProps> = ({
  seedShows,
  selectedGenreId,
  onSelectGenre,
  onOpenDetails,
  onPlay,
  onToggleLater,
  isInLater,
  onToggleFavorite,
  isFavorite,
  paused = false,
}) => {
  const { t, translateGenre } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [shows, setShows] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  // Random hero pick & Netflix-style preview shot state
  const [heroPickKey, setHeroPickKey] = useState<string>('');
  const [previewMuted, setPreviewMuted] = useState(true);
  const [hasPreviewShot, setHasPreviewShot] = useState(false);

  // Curated shelf slices for "All Genres" landing view
  const [crimeShelf, setCrimeShelf] = useState<MediaItem[]>([]);
  const [dramaShelf, setDramaShelf] = useState<MediaItem[]>([]);
  const [scifiShelf, setScifiShelf] = useState<MediaItem[]>([]);

  const menuRef = useRef<HTMLDivElement>(null);

  const activeGenre = useMemo(
    () => SHOW_GENRE_OPTIONS.find((g) => g.id === selectedGenreId) || SHOW_GENRE_OPTIONS[0],
    [selectedGenreId]
  );

  // Close Genres dropdown on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Fetch main TV Shows grid whenever genre changes
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setPage(1);

    void fetchTVShowsDiscover(activeGenre.id, 1, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const clean = res.items.filter((item) => !isAnimeLikeItem(item));
        setShows(clean);
        setHasMore(res.hasMore);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        const fallback =
          activeGenre.id === 'all'
            ? seedShows.filter((item) => item.kind === 'Series' && !isAnimeLikeItem(item))
            : [];
        setShows(fallback);
        setHasMore(false);
        if (!fallback.length) {
          setError('Could not load TV shows right now. Please try again.');
        }
        setLoading(false);
      });

    return () => controller.abort();
  }, [activeGenre.id, seedShows]);

  // Load curated shelves for the main "All Genres" Netflix Shows landing experience
  useEffect(() => {
    if (activeGenre.id !== 'all') return;
    const controller = new AbortController();

    void Promise.allSettled([
      fetchTVShowsDiscover('crime', 1, controller.signal),
      fetchTVShowsDiscover('dramas', 1, controller.signal),
      fetchTVShowsDiscover('sci-fi', 1, controller.signal),
    ]).then(([crimeRes, dramaRes, scifiRes]) => {
      if (controller.signal.aborted) return;
      if (crimeRes.status === 'fulfilled') {
        setCrimeShelf(crimeRes.value.items.filter((i) => !isAnimeLikeItem(i)).slice(0, 14));
      }
      if (dramaRes.status === 'fulfilled') {
        setDramaShelf(dramaRes.value.items.filter((i) => !isAnimeLikeItem(i)).slice(0, 14));
      }
      if (scifiRes.status === 'fulfilled') {
        setScifiShelf(scifiRes.value.items.filter((i) => !isAnimeLikeItem(i)).slice(0, 14));
      }
    });

    return () => controller.abort();
  }, [activeGenre.id]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const res = await fetchTVShowsDiscover(activeGenre.id, nextPage);
      const clean = res.items.filter((item) => !isAnimeLikeItem(item));
      setShows((prev) => {
        const seen = new Set(prev.map((i) => `${i.source}:${i.id}:${i.title}`));
        const merged = [...prev];
        for (const item of clean) {
          const key = `${item.source}:${item.id}:${item.title}`;
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(item);
          }
        }
        return merged;
      });
      setPage(nextPage);
      setHasMore(res.hasMore);
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  };

  // Build candidate pool of widescreen TV shows for random hero selection
  const heroPool = useMemo(() => {
    const base = shows.length
      ? shows
      : seedShows.filter((i) => i.kind === 'Series' && !isAnimeLikeItem(i));
    const withBackdrop = base.filter((i) => Boolean(i.backdrop));
    return withBackdrop.length ? withBackdrop : base;
  }, [shows, seedShows]);

  const getShowKey = useCallback(
    (item: MediaItem) => `${item.source}:${item.id}:${item.title}`,
    []
  );

  // Pick a fresh random show whenever the genre changes or the pool first arrives
  useEffect(() => {
    if (!heroPool.length) {
      setHeroPickKey('');
      return;
    }
    const stillInPool = heroPool.some((item) => getShowKey(item) === heroPickKey);
    if (!stillInPool) {
      const randIdx = Math.floor(Math.random() * heroPool.length);
      setHeroPickKey(getShowKey(heroPool[randIdx]));
    }
  }, [heroPool, heroPickKey, getShowKey]);

  // Reset hero pick on genre change so each genre lands on a fresh random pick
  useEffect(() => {
    setHeroPickKey('');
    setHasPreviewShot(false);
  }, [activeGenre.id]);

  const pickAnotherRandomShow = useCallback(() => {
    if (heroPool.length < 2) return;
    const candidates = heroPool.filter((i) => getShowKey(i) !== heroPickKey);
    const next = candidates[Math.floor(Math.random() * candidates.length)] || heroPool[0];
    if (next) {
      setHasPreviewShot(false);
      setHeroPickKey(getShowKey(next));
    }
  }, [heroPool, heroPickKey, getShowKey]);

  const heroShow = useMemo(() => {
    if (!heroPool.length) return null;
    if (heroPickKey) {
      const match = heroPool.find((i) => getShowKey(i) === heroPickKey);
      if (match) return match;
    }
    return heroPool[0] || null;
  }, [heroPool, heroPickKey, getShowKey]);

  const heroBackdropUrl = heroShow
    ? trustedArtworkUrl(heroShow.backdrop || heroShow.poster)
    : '';
  const heroSaved = heroShow ? isInLater(heroShow.title) : false;

  const isFiltered = activeGenre.id !== 'all';

  return (
    <div className="min-h-screen bg-[#070709] text-white">
      {/* Featured Hero with Netflix-style "TV Shows | Genres ▾" Header Overlay & Live Preview Shot */}
      <section className="relative w-full min-h-[460px] sm:min-h-[540px] xl:min-h-[640px] overflow-hidden flex flex-col justify-between bg-[#0b0b10]">
        {/* Backdrop Artwork + Netflix-style chromeless trailer preview shot */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <HeroBackdropPreview
            item={heroShow}
            backdropUrl={heroBackdropUrl}
            muted={previewMuted}
            paused={paused}
            objectClassName="object-cover object-center sm:object-[center_22%]"
            onHasPreviewChange={setHasPreviewShot}
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-r from-[#070709]/95 via-[#070709]/60 to-[#070709]/15"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/25 to-[#070709]/70"
          />
        </div>

        {/* Netflix-style Top-Left Header Bar: TV Shows | Genres ▾ */}
        <div className="relative z-30 mx-auto w-full max-w-[1680px] px-4 sm:px-6 lg:px-10 xl:px-14 pt-24 sm:pt-28 pb-4">
          <div className="flex flex-wrap items-center gap-3 sm:gap-5">
            {isFiltered ? (
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelectGenre('all');
                  }}
                  className="font-display text-lg sm:text-xl xl:text-2xl font-medium text-[#b8b2b5] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  {t('shows.title')}
                </button>
                <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5 text-[#7d777a] shrink-0" aria-hidden="true" />
                <h1 className="font-display text-2xl sm:text-3xl xl:text-[40px] font-extrabold tracking-tight text-white truncate">
                  {translateGenre(activeGenre.id, activeGenre.label)}
                </h1>
              </div>
            ) : (
              <h1 className="font-display text-3xl sm:text-4xl xl:text-[44px] font-extrabold tracking-tight text-white">
                {t('shows.title')}
              </h1>
            )}

            {/* Genres Dropdown Button & Floating Menu (Netflix-style) */}
            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((prev) => !prev)}
                className={`inline-flex h-9 sm:h-10 items-center gap-2.5 rounded-full border px-4 text-sm font-semibold text-white backdrop-blur-md transition-colors cursor-pointer whitespace-nowrap ${
                  menuOpen
                    ? 'border-white/60 bg-[#18181f]/95'
                    : 'border-white/30 bg-black/55 hover:border-white/55 hover:bg-white/10'
                }`}
              >
                <span>{isFiltered ? translateGenre(activeGenre.id, activeGenre.label) : t('shows.genres')}</span>
                <ChevronDown
                  className={`h-4 w-4 text-white/90 transition-transform duration-150 ${
                    menuOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {menuOpen && (
                <div
                  role="listbox"
                  aria-label={t('shows.genres')}
                  className="absolute start-0 top-[calc(100%+10px)] z-50 w-56 sm:w-64 max-h-[65vh] overflow-y-auto rounded-xl border border-white/[0.12] bg-[#0e0e14]/97 py-2 shadow-[0_24px_64px_rgba(0,0,0,0.88)] backdrop-blur-xl"
                >
                  {SHOW_GENRE_OPTIONS.map((genre) => {
                    const active = genre.id === activeGenre.id;
                    return (
                      <button
                        key={genre.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          onSelectGenre(genre.id);
                          setMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between px-4 py-2.5 text-start text-[15px] transition-colors cursor-pointer ${
                          active
                            ? 'bg-white/[0.08] font-bold text-white'
                            : 'font-medium text-[#e4dfe0] hover:bg-white/[0.08] hover:text-white'
                        }`}
                      >
                        <span>{translateGenre(genre.id, genre.label)}</span>
                        {active && <Check className="h-4 w-4 text-[#fb7185] shrink-0" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Hero Copy & CTAs */}
        <div className="relative z-20 mx-auto w-full max-w-[1680px] px-4 sm:px-6 lg:px-10 xl:px-14 pb-10 sm:pb-14 pt-8 sm:pt-12">
          {heroShow ? (
            <div className="max-w-2xl space-y-3.5 sm:space-y-4">
              <h2 className="font-display text-3xl sm:text-5xl xl:text-6xl font-extrabold tracking-tight text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.85)]">
                {heroShow.title}
              </h2>

              <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm font-medium text-[#e4dfe0]">
                {heroShow.genres?.[0] && <span>{heroShow.genres[0]}</span>}
                {heroShow.year && (
                  <>
                    <span className="text-white/35">•</span>
                    <span className="tabular-nums">{heroShow.year}</span>
                  </>
                )}
                {heroShow.rating && Number(heroShow.rating) > 0 && (
                  <>
                    <span className="text-white/35">•</span>
                    <span className="inline-flex items-center gap-1 text-[#fbbf24] font-semibold tabular-nums">
                      <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      {Number(heroShow.rating).toFixed(1)}
                    </span>
                  </>
                )}
                <span className="text-white/35">•</span>
                <span className="text-[#fb7185] font-semibold">{t('shows.tvShow')}</span>
              </div>

              {heroShow.overview && (
                <p className="line-clamp-3 text-sm sm:text-base leading-relaxed text-[#d4cfd1] max-w-xl drop-shadow-[0_2px_10px_rgba(0,0,0,0.8)]">
                  {heroShow.overview}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onPlay(heroShow)}
                    className="inline-flex min-h-[44px] sm:min-h-[48px] items-center gap-2 rounded-lg bg-white px-6 sm:px-7 text-sm sm:text-base font-bold text-[#070709] hover:bg-white/90 transition-colors cursor-pointer"
                  >
                    <Play className="h-4 w-4 sm:h-5 sm:w-5 fill-current" aria-hidden="true" />
                    <span>{t('shows.play')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenDetails(heroShow)}
                    className="inline-flex min-h-[44px] sm:min-h-[48px] items-center gap-2 rounded-lg border border-white/20 bg-white/15 px-5 sm:px-6 text-sm sm:text-base font-semibold text-white backdrop-blur-md hover:bg-white/25 transition-colors cursor-pointer"
                  >
                    <Info className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                    <span>{t('shows.moreInfo')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleLater(heroShow)}
                    aria-label={heroSaved ? t('shows.removeList') : t('shows.addList')}
                    className={`inline-flex h-[44px] w-[44px] sm:h-[48px] sm:w-[48px] items-center justify-center rounded-lg border backdrop-blur-md transition-colors cursor-pointer ${
                      heroSaved
                        ? 'border-[#e11d48]/70 bg-[#e11d48]/25 text-white'
                        : 'border-white/20 bg-black/40 text-white hover:bg-white/15'
                    }`}
                  >
                    {heroSaved ? <Check className="h-5 w-5 text-[#fb7185]" /> : <Bookmark className="h-5 w-5" />}
                  </button>
                </div>
              </div>
            </div>
          ) : loading ? (
            <div className="max-w-xl space-y-3">
              <div className="h-12 w-72 rounded-lg bg-white/[0.08] animate-pulse" />
              <div className="h-4 w-48 rounded bg-white/[0.06] animate-pulse" />
              <div className="h-14 w-full rounded bg-white/[0.06] animate-pulse" />
            </div>
          ) : null}

          {/* Bottom-right Netflix-style Preview Controls: Mute/Unmute & Random Pick */}
          {heroShow && (
            <div className="mt-4 flex items-center justify-end gap-2.5 sm:mt-0 sm:absolute sm:end-6 lg:end-10 xl:end-14 sm:bottom-14 z-30">
              {hasPreviewShot && (
                <button
                  type="button"
                  onClick={() => setPreviewMuted((prev) => !prev)}
                  aria-label={previewMuted ? t('hero.unmutePreview') : t('hero.mutePreview')}
                  title={previewMuted ? t('hero.unmutePreview') : t('hero.mutePreview')}
                  className="inline-flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-white/30 bg-black/55 text-white backdrop-blur-md hover:border-white/60 hover:bg-white/15 transition-colors cursor-pointer"
                >
                  {previewMuted ? (
                    <VolumeX className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  )}
                </button>
              )}
              {heroPool.length > 1 && (
                <button
                  type="button"
                  onClick={pickAnotherRandomShow}
                  aria-label={t('hero.shuffleShow')}
                  title={t('hero.shuffleShow')}
                  className="inline-flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-white/30 bg-black/55 text-white backdrop-blur-md hover:border-white/60 hover:bg-white/15 transition-colors cursor-pointer"
                >
                  <Shuffle className="h-4 w-4 sm:h-[18px] sm:w-[18px]" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Main Content Shelves & Grid */}
      <div className="mx-auto max-w-[1680px] px-4 sm:px-6 lg:px-10 xl:px-14 pb-24 pt-6 sm:pt-8 space-y-10 sm:space-y-12">
        {/* Curated shelves on the All Genres Netflix-style Shows landing view */}
        {!isFiltered && crimeShelf.length > 0 && (
          <section aria-label="Crime TV Shows" className="space-y-3.5">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-lg sm:text-xl xl:text-2xl font-bold text-white">
                {t('shows.crimeShelf')}
              </h2>
              <button
                type="button"
                onClick={() => onSelectGenre('crime')}
                className="text-xs sm:text-sm font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                {t('shows.exploreCrime')}
              </button>
            </div>
            <div className="flex gap-3.5 sm:gap-4 overflow-x-auto pb-2 scrollbar-none snap-x snap-mandatory">
              {crimeShelf.map((item) => (
                <div
                  key={`shows-crime-${item.source}-${item.id}`}
                  className="w-[148px] sm:w-[172px] lg:w-[186px] xl:w-[200px] shrink-0 snap-start"
                >
                  <MediaCard
                    item={item}
                    isFavorite={Boolean(isFavorite?.(item.title))}
                    isLater={isInLater(item.title)}
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onPlay}
                    onToggleFavorite={(t) => onToggleFavorite?.(t)}
                    onToggleLater={(t) => onToggleLater(t)}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {!isFiltered && dramaShelf.length > 0 && (
          <section aria-label="Drama TV Shows" className="space-y-3.5">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-lg sm:text-xl xl:text-2xl font-bold text-white">
                {t('shows.dramaShelf')}
              </h2>
              <button
                type="button"
                onClick={() => onSelectGenre('dramas')}
                className="text-xs sm:text-sm font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                {t('shows.exploreDrama')}
              </button>
            </div>
            <div className="flex gap-3.5 sm:gap-4 overflow-x-auto pb-2 scrollbar-none snap-x snap-mandatory">
              {dramaShelf.map((item) => (
                <div
                  key={`shows-drama-${item.source}-${item.id}`}
                  className="w-[148px] sm:w-[172px] lg:w-[186px] xl:w-[200px] shrink-0 snap-start"
                >
                  <MediaCard
                    item={item}
                    isFavorite={Boolean(isFavorite?.(item.title))}
                    isLater={isInLater(item.title)}
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onPlay}
                    onToggleFavorite={(t) => onToggleFavorite?.(t)}
                    onToggleLater={(t) => onToggleLater(t)}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {!isFiltered && scifiShelf.length > 0 && (
          <section aria-label="Sci-Fi and Fantasy TV Shows" className="space-y-3.5">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-lg sm:text-xl xl:text-2xl font-bold text-white">
                {t('shows.scifiShelf')}
              </h2>
              <button
                type="button"
                onClick={() => onSelectGenre('sci-fi')}
                className="text-xs sm:text-sm font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                {t('shows.exploreScifi')}
              </button>
            </div>
            <div className="flex gap-3.5 sm:gap-4 overflow-x-auto pb-2 scrollbar-none snap-x snap-mandatory">
              {scifiShelf.map((item) => (
                <div
                  key={`shows-scifi-${item.source}-${item.id}`}
                  className="w-[148px] sm:w-[172px] lg:w-[186px] xl:w-[200px] shrink-0 snap-start"
                >
                  <MediaCard
                    item={item}
                    isFavorite={Boolean(isFavorite?.(item.title))}
                    isLater={isInLater(item.title)}
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onPlay}
                    onToggleFavorite={(t) => onToggleFavorite?.(t)}
                    onToggleLater={(t) => onToggleLater(t)}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Primary Grid Section */}
        <section aria-label={`${translateGenre(activeGenre.id, activeGenre.label)} ${t('shows.title')}`} className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-3.5">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                {isFiltered
                  ? `${translateGenre(activeGenre.id, activeGenre.label)} ${t('shows.title')}`
                  : t('shows.popular')}
              </h2>
              {!loading && shows.length > 0 && (
                <p className="text-xs sm:text-sm text-[#9e989a] mt-0.5 tabular-nums">
                  {shows.length === 1
                    ? t('shows.countOne', { count: shows.length })
                    : t('shows.countMany', { count: shows.length })}
                </p>
              )}
            </div>
            {isFiltered && (
              <button
                type="button"
                onClick={() => onSelectGenre('all')}
                className="text-xs sm:text-sm font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer"
              >
                {t('shows.viewAll')}
              </button>
            )}
          </div>

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
              {Array.from({ length: 12 }).map((_, idx) => (
                <div key={idx} className="space-y-2">
                  <div className="aspect-[2/3] rounded-xl bg-white/[0.06] animate-pulse" />
                  <div className="h-3.5 w-3/4 rounded bg-white/[0.06] animate-pulse" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#101016] px-6 py-12 text-center space-y-3">
              <p className="text-sm sm:text-base text-[#cfc9cc]">{t('shows.loadError')}</p>
              <button
                type="button"
                onClick={() => onSelectGenre('all')}
                className="inline-flex min-h-[42px] items-center rounded-full border border-white/15 bg-white/10 px-5 text-sm font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                {t('shows.backAll')}
              </button>
            </div>
          ) : shows.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#101016] px-6 py-12 text-center space-y-3">
              <p className="text-sm sm:text-base text-[#cfc9cc]">
                {t('shows.emptyGenre', { genre: translateGenre(activeGenre.id, activeGenre.label) })}
              </p>
              <button
                type="button"
                onClick={() => onSelectGenre('all')}
                className="inline-flex min-h-[42px] items-center rounded-full bg-[#e11d48] px-5 text-sm font-semibold text-white hover:bg-[#be123c] cursor-pointer"
              >
                {t('shows.showAllGenres')}
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
                {shows.map((item) => (
                  <MediaCard
                    key={`show-grid-${activeGenre.id}-${item.source}-${item.id}`}
                    item={item}
                    isFavorite={Boolean(isFavorite?.(item.title))}
                    isLater={isInLater(item.title)}
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onPlay}
                    onToggleFavorite={(t) => onToggleFavorite?.(t)}
                    onToggleLater={(t) => onToggleLater(t)}
                  />
                ))}
              </div>

              {hasMore && (
                <div className="flex justify-center pt-6">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                    className="inline-flex min-h-[46px] items-center justify-center rounded-full border border-white/15 bg-[#14141c] px-8 text-sm font-semibold text-white hover:border-[#e11d48]/70 hover:bg-[#1c141d] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {loadingMore ? t('shows.loadingMore') : t('shows.loadMore')}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
};
