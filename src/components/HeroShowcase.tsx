import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Bookmark, ChevronLeft, ChevronRight, Clapperboard, Info, Play, Star } from 'lucide-react';
import type { ContinueProgressEntry, MediaItem } from '../types/media';
import {
  getCachedAnimeWidescreenBackdrop,
  resolveAnimeWidescreenBackdrop,
  trustedArtworkUrl,
} from '../services/catalogApi';

interface HeroShowcaseProps {
  items: MediaItem[];
  loading: boolean;
  savedTitles: Set<string>;
  watchingTitles: Set<string>;
  continueProgress: Record<string, ContinueProgressEntry>;
  onWatch: (item: MediaItem) => void;
  onWatchTrailer: (item: MediaItem) => void;
  onDetails: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
  pausedByNavigation: boolean;
}

export const HeroShowcase: React.FC<HeroShowcaseProps> = ({
  items,
  loading,
  savedTitles,
  watchingTitles,
  continueProgress,
  onWatch,
  onWatchTrailer,
  onDetails,
  onToggleSave,
  pausedByNavigation,
}) => {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [posterError, setPosterError] = useState(false);
  const [backdropError, setBackdropError] = useState(false);
  const [narrowBackdrop, setNarrowBackdrop] = useState(false);
  const [resolvedAnimeBackdrops, setResolvedAnimeBackdrops] = useState<Record<string, string>>({});
  const resolvedAnimeBackdropsRef = useRef<Record<string, string>>({});
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const safeIndex = items.length ? index % items.length : 0;
  const item = items[safeIndex] || null;
  const nextItem = items.length > 1 ? items[(safeIndex + 1) % items.length] : null;

  useEffect(() => {
    if (items.length === 0) setIndex(0);
  }, [items.length]);

  useEffect(() => {
    setPosterError(false);
    setBackdropError(false);
    setNarrowBackdrop(false);
  }, [item?.title]);

  const isPaused = hovered || pausedByNavigation || items.length < 2;

  useEffect(() => {
    if (isPaused) return;
    const timer = window.setTimeout(() => {
      setIndex((prev) => (prev + 1) % items.length);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [isPaused, safeIndex, items.length]);

  // Pre-resolve true 16:9 widescreen backdrops for Anime items in the upcoming window
  useEffect(() => {
    if (!items.length) return;
    const controller = new AbortController();
    let cancelled = false;

    const candidates: MediaItem[] = [];
    for (let offset = 0; offset < Math.min(2, items.length); offset++) {
      const candidate = items[(safeIndex + offset) % items.length];
      if (candidate?.kind === 'Anime') candidates.push(candidate);
    }

    for (const animeItem of candidates) {
      const key = String(animeItem.anilistId || animeItem.id || animeItem.title);
      const cached = getCachedAnimeWidescreenBackdrop(animeItem);
      if (cached) {
        if (resolvedAnimeBackdropsRef.current[key] !== cached) {
          resolvedAnimeBackdropsRef.current[key] = cached;
          setResolvedAnimeBackdrops((prev) => ({ ...prev, [key]: cached }));
        }
        const img = new Image();
        img.src = cached;
        continue;
      }
      if (resolvedAnimeBackdropsRef.current[key] !== undefined) continue;
      void resolveAnimeWidescreenBackdrop(animeItem, controller.signal).then((url) => {
        if (cancelled) return;
        resolvedAnimeBackdropsRef.current[key] = url;
        setResolvedAnimeBackdrops((prev) => ({ ...prev, [key]: url }));
        if (url) {
          const img = new Image();
          img.src = url;
        }
      });
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [safeIndex, items]);

  // Preload next TMDB backdrop
  useEffect(() => {
    if (!nextItem || nextItem.kind === 'Anime') return;
    const src = trustedArtworkUrl(nextItem.backdrop) || trustedArtworkUrl(nextItem.poster);
    if (src) {
      const img = new Image();
      img.src = src;
    }
  }, [nextItem]);

  const animeKey = item ? String(item.anilistId || item.id || item.title) : '';
  const cachedOrResolvedAnimeBackdrop =
    item?.kind === 'Anime'
      ? resolvedAnimeBackdrops[animeKey] ?? getCachedAnimeWidescreenBackdrop(item)
      : '';
  const animeStillPending =
    item?.kind === 'Anime' &&
    resolvedAnimeBackdrops[animeKey] === undefined &&
    !getCachedAnimeWidescreenBackdrop(item);

  const rawBackdrop =
    item?.kind === 'Anime'
      ? trustedArtworkUrl(cachedOrResolvedAnimeBackdrop)
      : trustedArtworkUrl(item?.backdrop);

  const poster = trustedArtworkUrl(item?.poster);
  const hasUsablePoster = Boolean(poster) && !posterError;
  const hasCleanWidescreenBackdrop = Boolean(rawBackdrop) && !backdropError && !narrowBackdrop;

  // Only show split poster card when no 16:9 widescreen still exists
  const showSplitPosterCard = hasUsablePoster && !hasCleanWidescreenBackdrop && !animeStillPending;

  const isSaved = item ? savedTitles.has(item.title) : false;
  const isWatching = item
    ? watchingTitles.has(item.title) || Number(continueProgress[item.title]?.watchedSeconds) > 0
    : false;

  const currentYear = String(new Date().getFullYear());
  const trendRank = Number(item?.trendRank);
  const kicker = item
    ? item.spotlightLabel
      ? item.spotlightLabel
      : Number.isInteger(trendRank) && trendRank > 0
        ? `Trending #${trendRank}`
        : item.year === currentYear
          ? `New in ${currentYear}`
          : 'Featured selection'
    : 'Live catalogue';

  const synopsis = item
    ? (item.overview || 'Discover this featured selection from the live catalogue.')
        .replace(/\s+/g, ' ')
        .trim()
    : 'Loading this week’s curated titles from TMDB and AniList.';

  const groupStart = Math.floor(safeIndex / 6) * 6;
  const segmentIndices = Array.from(
    { length: Math.max(0, Math.min(groupStart + 6, items.length) - groupStart) },
    (_, i) => groupStart + i
  );

  return (
    <section
      aria-label="Featured title"
      onTouchStart={(e) => {
        if (items.length < 2 || e.touches.length !== 1) return;
        touchStartRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
        };
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;
        if (!start || items.length < 2 || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          setIndex((prev) => (dx < 0 ? (prev + 1) % items.length : (prev - 1 + items.length) % items.length));
        }
      }}
      className="relative min-h-[490px] sm:min-h-[480px] md:min-h-[min(520px,calc(100svh-68px))] lg:min-h-[min(540px,calc(100svh-72px))] xl:min-h-[min(560px,calc(100svh-76px))] 2xl:min-h-[min(640px,calc(100svh-84px))] w-full overflow-hidden bg-[#070709] flex flex-col justify-end sm:justify-between pt-32 pb-4 sm:pt-8 sm:pb-6 lg:pt-9 lg:pb-6 xl:pt-10 xl:pb-7 2xl:pt-14 2xl:pb-9"
    >
      {/* Seamless Full-Bleed Atmospheric Backdrop */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {hasCleanWidescreenBackdrop ? (
          <>
            {/* Mobile (< 640px): Top-visible widescreen backdrop with bottom fade */}
            <div className="sm:hidden absolute inset-x-0 top-0 h-[72%]">
              <img
                key={`mob-${rawBackdrop}`}
                src={rawBackdrop}
                alt=""
                fetchPriority="high"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setBackdropError(true)}
                className="h-full w-full object-cover object-[56%_20%] brightness-[1.06] contrast-[1.05]"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(180deg, rgba(7,7,9,0.22) 0%, rgba(7,7,9,0.16) 28%, rgba(7,7,9,0.72) 68%, #070709 100%)',
                }}
              />
            </div>

            {/* Tablet / Desktop / TV (>= 640px): Horizontal masked cinema backdrop */}
            <div
              className="hidden sm:block absolute inset-0"
              style={{
                maskImage: 'linear-gradient(90deg, transparent 8%, rgba(0,0,0,0.4) 28%, rgba(0,0,0,0.92) 56%, black 100%)',
                WebkitMaskImage:
                  'linear-gradient(90deg, transparent 8%, rgba(0,0,0,0.4) 28%, rgba(0,0,0,0.92) 56%, black 100%)',
              }}
            >
              <img
                key={rawBackdrop}
                src={rawBackdrop}
                alt=""
                fetchPriority="high"
                decoding="async"
                referrerPolicy="no-referrer"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    const ratio = img.naturalWidth / img.naturalHeight;
                    if (ratio > 2.45 || ratio < 1.35) {
                      setNarrowBackdrop(true);
                    }
                  }
                }}
                onError={() => setBackdropError(true)}
                className="h-full w-full object-cover object-[66%_18%] brightness-[1.03] contrast-[1.04] transition-opacity duration-500"
              />
            </div>

            {/* Layered directional scrims for >=4.5:1 copy legibility on tablet/desktop/TV */}
            <div
              className="hidden sm:block absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, #070709 0%, rgba(7,7,9,0.96) 22%, rgba(7,7,9,0.74) 40%, rgba(7,7,9,0.28) 60%, rgba(7,7,9,0.12) 82%, rgba(7,7,9,0.22) 100%), linear-gradient(180deg, rgba(7,7,9,0.4) 0%, transparent 18%, transparent 56%, rgba(7,7,9,0.84) 87%, #070709 100%)',
              }}
            />
          </>
        ) : hasUsablePoster && !animeStillPending ? (
          <>
            {/* Mobile Poster Backdrop when no widescreen still is available */}
            <div className="sm:hidden absolute inset-x-0 top-0 h-[72%]">
              <img
                src={poster}
                alt=""
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-[50%_20%] brightness-[0.9] blur-[1px] scale-105"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(180deg, rgba(7,7,9,0.28) 0%, rgba(7,7,9,0.45) 40%, rgba(7,7,9,0.88) 74%, #070709 100%)',
                }}
              />
            </div>
            <div className="hidden sm:block h-full w-full bg-[radial-gradient(ellipse_at_top_right,rgba(225,29,72,0.14),transparent_55%),linear-gradient(180deg,#0b0b10_0%,#070709_100%)]" />
          </>
        ) : (
          <div className="h-full w-full bg-[radial-gradient(ellipse_at_top_right,rgba(225,29,72,0.14),transparent_55%),linear-gradient(180deg,#0b0b10_0%,#070709_100%)]" />
        )}
      </div>

      {/* Main Spotlight Content */}
      <div
        className={`relative z-10 sm:my-auto mx-auto w-full px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 flex items-center justify-between gap-6 md:gap-8 lg:gap-12 ${
          showSplitPosterCard ? 'max-w-[1440px] 2xl:max-w-[1640px]' : 'max-w-[1720px]'
        }`}
      >
        <div className="w-full max-w-[540px] lg:max-w-[560px] xl:max-w-[580px] 2xl:max-w-[660px]">
          <h1 className="sr-only">DIYNOSK — Featured movies, series and anime</h1>

          {loading && !item ? (
            <div aria-busy="true" aria-label="Loading featured titles" className="space-y-4">
              <div className="h-3.5 w-48 rounded-full skeleton-shimmer" />
              <div className="space-y-2.5 pt-1">
                <div className="h-12 sm:h-14 w-[86%] rounded-xl skeleton-shimmer" />
                <div className="h-12 sm:h-14 w-[58%] rounded-xl skeleton-shimmer" />
              </div>
              <div className="space-y-2 pt-2 max-w-[48ch]">
                <div className="h-3.5 w-full rounded skeleton-shimmer" />
                <div className="h-3.5 w-[88%] rounded skeleton-shimmer" />
              </div>
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 pt-3">
                <div className="h-11 w-full sm:w-32 rounded-xl skeleton-shimmer" />
                <div className="h-11 w-full sm:w-28 rounded-xl skeleton-shimmer" />
                <div className="h-11 w-full sm:w-24 rounded-xl skeleton-shimmer" />
              </div>
            </div>
          ) : (
            <>
              {/* Clean Unboxed Metadata Line */}
              <div className="mb-2 sm:mb-3.5 flex flex-wrap items-center gap-x-2 sm:gap-x-2.5 gap-y-1 text-xs sm:text-[13px] xl:text-sm 2xl:text-[15px] font-medium text-[#d4ced0]">
                <span className="font-semibold text-[#fb7185]">{kicker}</span>
                {item && (
                  <>
                    <span aria-hidden="true" className="text-white/30">
                      ·
                    </span>
                    <span className="text-[#f4f1f0]">{item.kind === 'Film' ? 'Movie' : item.kind}</span>
                    {item.statusCue && (
                      <>
                        <span aria-hidden="true" className="text-white/30">
                          ·
                        </span>
                        <span className="tabular-nums text-[#f4f1f0]">{item.statusCue}</span>
                      </>
                    )}
                    {item.year && (
                      <>
                        <span aria-hidden="true" className="text-white/30">
                          ·
                        </span>
                        <span className="tabular-nums">{item.year}</span>
                      </>
                    )}
                    {item.genres?.slice(0, 2).map((g, gIdx) => (
                      <span key={g} className={gIdx > 0 ? 'hidden sm:inline' : 'inline'}>
                        <span aria-hidden="true" className="text-white/30 mr-2 sm:mr-2.5">
                          ·
                        </span>
                        <span>{g}</span>
                      </span>
                    ))}
                    {item.rating && (
                      <>
                        <span aria-hidden="true" className="text-white/30">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-white tabular-nums">
                          <Star className="h-3.5 w-3.5 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                          {item.rating}
                        </span>
                      </>
                    )}
                  </>
                )}
              </div>

              {/* Display Title */}
              <h2
                className="font-display text-[28px] sm:text-[42px] md:text-[46px] lg:text-[48px] xl:text-[52px] 2xl:text-[60px] font-extrabold leading-[1.06] sm:leading-[1.04] tracking-[-0.025em] text-white [text-wrap:balance] line-clamp-2 sm:line-clamp-3 mb-2 sm:mb-3.5 drop-shadow-[0_2px_18px_rgba(0,0,0,0.65)]"
                title={item?.title}
              >
                {item ? item.title : 'Featured titles unavailable'}
              </h2>

              {/* Synopsis */}
              <p className="text-[13.5px] sm:text-[15px] xl:text-[16px] 2xl:text-[17.5px] leading-[1.5] sm:leading-[1.55] text-[#d6d0d2]/90 max-w-[50ch] line-clamp-2 sm:line-clamp-3 mb-4 sm:mb-6">
                {synopsis}
              </p>

              {/* Hierarchical Action Row: Full-width Primary + 3-col Quick Actions on Phone; Inline Row on Tablet/TV */}
              <div className="grid grid-cols-3 sm:flex sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-3 xl:gap-3.5">
                <button
                  type="button"
                  data-tv-initial="true"
                  disabled={!item}
                  onClick={() => item && onWatch(item)}
                  aria-label={item ? `${isWatching ? 'Resume' : 'Watch'} ${item.title}` : 'Watch now'}
                  className="col-span-3 sm:col-span-1 inline-flex w-full sm:w-auto min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed px-6 xl:px-7 py-2.5 text-sm xl:text-[15px] 2xl:text-base font-semibold text-white shadow-[0_10px_30px_rgba(225,29,72,0.35)] transition-all duration-150 cursor-pointer whitespace-nowrap"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{isWatching ? 'Resume' : 'Watch now'}</span>
                </button>

                <button
                  type="button"
                  disabled={!item}
                  onClick={() => item && onWatchTrailer(item)}
                  aria-label={item ? `Watch trailer for ${item.title}` : 'Trailer'}
                  className="inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl border border-white/20 bg-white/[0.1] hover:bg-white/[0.17] hover:border-white/35 disabled:opacity-45 disabled:cursor-not-allowed px-2.5 sm:px-5 xl:px-6 py-2 text-[13px] sm:text-sm xl:text-[15px] 2xl:text-base font-semibold text-white transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <Clapperboard className="h-4 w-4 text-[#fb7185] shrink-0" />
                  <span>Trailer</span>
                </button>

                <button
                  type="button"
                  disabled={!item}
                  onClick={() => item && onDetails(item)}
                  className="inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl border border-white/10 bg-[#0b0b0f]/80 hover:bg-white/[0.12] hover:border-white/25 disabled:opacity-45 disabled:cursor-not-allowed px-2.5 sm:px-4 xl:px-5 py-2 text-[13px] sm:text-sm xl:text-[15px] 2xl:text-base font-medium text-[#e4dfe0] hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <Info className="h-4 w-4 text-[#b5afb2] shrink-0" />
                  <span>Details</span>
                </button>

                <button
                  type="button"
                  disabled={!item}
                  aria-pressed={isSaved}
                  onClick={() => item && onToggleSave(item)}
                  className={`inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl border px-2.5 sm:px-4 xl:px-5 py-2 text-[13px] sm:text-sm xl:text-[15px] 2xl:text-base font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                    isSaved
                      ? 'border-[#e11d48]/60 bg-[#e11d48]/22 text-[#fecdd3]'
                      : 'border-white/10 bg-[#0b0b0f]/80 text-[#d4ced0] hover:bg-white/[0.12] hover:border-white/25 hover:text-white'
                  }`}
                >
                  <Bookmark className={`h-4 w-4 shrink-0 ${isSaved ? 'fill-current text-[#fb7185]' : ''}`} />
                  <span>{isSaved ? 'Saved' : 'Save'}</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Clean Framed Poster Fallback (shown ONLY when no 16:9 widescreen still exists) */}
        {showSplitPosterCard && (
          <div className="hidden md:flex shrink-0 items-center justify-end pr-1 lg:pr-4 xl:pr-6">
            <div className="relative h-[270px] md:h-[290px] lg:h-[340px] xl:h-[400px] 2xl:h-[440px] aspect-[2/3] overflow-hidden rounded-2xl border border-white/[0.14] bg-[#121216] shadow-[0_28px_70px_rgba(0,0,0,0.8)]">
              <img
                src={poster}
                alt={item?.title || ''}
                referrerPolicy="no-referrer"
                onError={() => setPosterError(true)}
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        )}
      </div>

      {/* Bottom Cinema Stepper & Up-Next Preview Bar */}
      {items.length > 1 && (
        <div
          className={`relative z-10 mx-auto mt-4 sm:mt-6 lg:mt-7 w-full px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4 ${
            showSplitPosterCard ? 'max-w-[1440px] 2xl:max-w-[1640px]' : 'max-w-[1720px]'
          }`}
        >
          <div
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setHovered(true)}
            onBlur={() => setHovered(false)}
            className={`flex w-full sm:w-auto sm:inline-flex items-center justify-between sm:justify-start gap-0.5 sm:gap-1.5 rounded-xl border border-white/[0.08] bg-[#0b0b10]/90 px-1 sm:px-1.5 py-0.5 sm:py-1 ${
              isPaused ? 'hero-progress-paused' : ''
            }`}
          >
            <button
              type="button"
              aria-label="Previous featured title"
              onClick={() => setIndex((prev) => (prev - 1 + items.length) % items.length)}
              className="grid h-11 w-11 sm:h-9 sm:w-9 xl:h-10 xl:w-10 shrink-0 place-items-center rounded-lg text-[#d4ced0] hover:bg-white/[0.1] hover:text-white transition-colors cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div className="flex flex-1 sm:flex-initial items-center justify-center gap-1 sm:gap-1.5 px-0.5 sm:px-1.5" role="group" aria-label="Featured titles">
              {segmentIndices.map((segIdx) => {
                const segItem = items[segIdx];
                const isActive = segIdx === safeIndex;
                const isPast = segIdx < safeIndex;
                return (
                  <button
                    key={`${segItem.kind}:${segItem.id}:${segIdx}`}
                    type="button"
                    onClick={() => setIndex(segIdx)}
                    aria-label={`Show featured title ${segIdx + 1} of ${items.length}: ${segItem.title}`}
                    aria-current={isActive ? 'true' : undefined}
                    className="group flex flex-1 max-w-[28px] sm:flex-none h-11 sm:h-9 sm:w-8 xl:h-10 xl:w-9 items-center justify-center rounded cursor-pointer"
                  >
                    <span className="block h-[3px] w-full overflow-hidden rounded-full bg-white/20 group-hover:bg-white/35 transition-colors">
                      <span
                        key={isActive ? `active-${safeIndex}` : `idle-${segIdx}`}
                        className={`block h-full w-full origin-left ${
                          isActive
                            ? 'bg-[#e11d48] hero-progress-active'
                            : isPast
                              ? 'bg-white/45 scale-x-100'
                              : 'scale-x-0'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>

            <span className="px-1.5 text-[11px] xl:text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 text-[#b5afb2]">
              {String(safeIndex + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}
            </span>

            <button
              type="button"
              aria-label="Next featured title"
              onClick={() => setIndex((prev) => (prev + 1) % items.length)}
              className="grid h-11 w-11 sm:h-9 sm:w-9 xl:h-10 xl:w-10 shrink-0 place-items-center rounded-lg text-[#d4ced0] hover:bg-white/[0.1] hover:text-white transition-colors cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {nextItem && (
            <button
              type="button"
              onClick={() => setIndex((prev) => (prev + 1) % items.length)}
              className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-between sm:justify-start gap-2.5 rounded-xl border border-white/[0.08] bg-[#0b0b10]/75 px-3.5 xl:px-4 py-2 text-left backdrop-blur-md hover:border-white/20 hover:bg-[#13131b]/85 transition-colors cursor-pointer group sm:max-w-[280px] xl:max-w-[340px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[11px] xl:text-xs font-medium text-[#9e989a] shrink-0">Up next</span>
                <span className="text-xs xl:text-sm font-semibold text-[#f4f1f0] group-hover:text-white truncate">
                  {nextItem.title}
                </span>
              </div>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#fb7185] transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          )}
        </div>
      )}
    </section>
  );
};
