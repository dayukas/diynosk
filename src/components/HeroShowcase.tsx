import React, { useEffect, useRef, useState } from 'react';
import {
  Info,
  Play,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ContinueProgressEntry, MediaItem } from '../types/media';
import {
  getCachedAnimeWidescreenBackdrop,
  resolveAnimeWidescreenBackdrop,
  trustedArtworkUrl,
} from '../services/catalogApi';
import { HeroBackdropPreview } from './HeroBackdropPreview';
import { useI18n } from '../services/i18n';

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
  savedTitles: _savedTitles,
  watchingTitles,
  continueProgress,
  onWatch,
  onWatchTrailer: _onWatchTrailer,
  onDetails,
  onToggleSave: _onToggleSave,
  pausedByNavigation,
}) => {
  const { t, translateGenreName } = useI18n();
  const [index, setIndex] = useState(0);
  const [didRandomize, setDidRandomize] = useState(false);
  const [posterError, setPosterError] = useState(false);
  const [backdropError, setBackdropError] = useState(false);
  const [narrowBackdrop, setNarrowBackdrop] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(true);
  const [hasPreviewShot, setHasPreviewShot] = useState(false);
  const [resolvedAnimeBackdrops, setResolvedAnimeBackdrops] = useState<Record<string, string>>({});
  const resolvedAnimeBackdropsRef = useRef<Record<string, string>>({});
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [slideDir, setSlideDir] = useState<-1 | 0 | 1>(0);
  const pointerStartRef = useRef<{
    id: number;
    x: number;
    y: number;
    time: number;
    locked: boolean;
  } | null>(null);
  const wheelCooldownRef = useRef(0);

  const safeIndex = items.length ? index % items.length : 0;
  const item = items[safeIndex] || null;
  const nextItem = items.length > 1 ? items[(safeIndex + 1) % items.length] : null;

  useEffect(() => {
    if (items.length === 0) {
      setIndex(0);
      setDidRandomize(false);
      return;
    }
    if (!didRandomize) {
      setIndex(Math.floor(Math.random() * items.length));
      setDidRandomize(true);
    }
  }, [items.length, didRandomize]);

  useEffect(() => {
    setPosterError(false);
    setBackdropError(false);
    setNarrowBackdrop(false);
    setHasPreviewShot(false);
  }, [item?.title]);

  const isPaused = pausedByNavigation || items.length < 2;
  const advanceDelayMs = 30000;

  useEffect(() => {
    if (isPaused) return;
    const timer = window.setTimeout(() => {
      setIndex((prev) => (prev + 1) % items.length);
    }, advanceDelayMs);
    return () => window.clearTimeout(timer);
  }, [isPaused, safeIndex, items.length, advanceDelayMs]);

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

  const isWatching = item
    ? watchingTitles.has(item.title) || Number(continueProgress[item.title]?.watchedSeconds) > 0
    : false;

  const currentYear = String(new Date().getFullYear());
  const trendRank = Number(item?.trendRank);
  const kicker = item
    ? item.spotlightLabel
      ? item.spotlightLabel
      : Number.isInteger(trendRank) && trendRank > 0
        ? t('hero.trendingRank', { rank: trendRank })
        : item.year === currentYear
          ? t('hero.newIn', { year: currentYear })
          : t('hero.featured')
    : t('hero.featured');

  const synopsis = item
    ? (item.overview || t('hero.fallbackOverview'))
        .replace(/\s+/g, ' ')
        .trim()
    : t('hero.loadingOverview');

  const stepSlide = (delta: 1 | -1) => {
    if (items.length < 2) return;
    setSlideDir(delta);
    setIndex((prev) => (prev + delta + items.length) % items.length);
  };

  const finishPointerDrag = (clientX: number) => {
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start) return;
    const dx = clientX - start.x;
    const elapsed = Math.max(1, performance.now() - start.time);
    setIsDragging(false);
    setDragOffset(0);
    if (start.locked && (Math.abs(dx) > 56 || (Math.abs(dx) > 28 && elapsed < 260))) {
      stepSlide(dx < 0 ? 1 : -1);
    }
  };

  return (
    <section
      aria-label="Featured title"
      onPointerDown={(e) => {
        if (items.length < 2) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, select, textarea, [role="button"]')) return;
        pointerStartRef.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          time: performance.now(),
          locked: false,
        };
      }}
      onPointerMove={(e) => {
        const start = pointerStartRef.current;
        if (!start || start.id !== e.pointerId) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (!start.locked) {
          if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            start.locked = true;
            setIsDragging(true);
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore if capture unavailable
            }
          } else if (Math.abs(dy) > 12) {
            pointerStartRef.current = null;
            return;
          } else {
            return;
          }
        }
        const damped = Math.max(-220, Math.min(220, dx * 0.85));
        setDragOffset(damped);
      }}
      onPointerUp={(e) => {
        if (pointerStartRef.current?.id !== e.pointerId) return;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
        finishPointerDrag(e.clientX);
      }}
      onPointerCancel={(e) => {
        if (pointerStartRef.current?.id !== e.pointerId) return;
        pointerStartRef.current = null;
        setIsDragging(false);
        setDragOffset(0);
      }}
      onWheel={(e) => {
        if (items.length < 2) return;
        if (Math.abs(e.deltaX) > 36 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.6) {
          const now = Date.now();
          if (now - wheelCooldownRef.current < 450) return;
          wheelCooldownRef.current = now;
          stepSlide(e.deltaX > 0 ? 1 : -1);
        }
      }}
      className={`relative min-h-[490px] sm:min-h-[480px] md:min-h-[min(520px,calc(100svh-68px))] lg:min-h-[min(540px,calc(100svh-72px))] xl:min-h-[min(560px,calc(100svh-76px))] 2xl:min-h-[min(640px,calc(100svh-84px))] w-full overflow-hidden bg-[#070709] flex flex-col justify-end sm:justify-between pt-32 pb-4 sm:pt-8 sm:pb-6 lg:pt-9 lg:pb-6 xl:pt-10 xl:pb-7 2xl:pt-14 2xl:pb-9 select-none touch-pan-y ${
        items.length > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : ''
      }`}
    >
      {/* Seamless Full-Bleed Atmospheric Backdrop */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {hasCleanWidescreenBackdrop ? (
          <>
            {/* Single responsive Netflix-style backdrop + live preview shot (prevents double audio) */}
            <div className="absolute inset-x-0 top-0 h-[72%] sm:inset-0 sm:h-full">
              <HeroBackdropPreview
                item={item}
                backdropUrl={rawBackdrop}
                muted={previewMuted}
                paused={pausedByNavigation}
                objectClassName="object-cover object-[56%_20%] sm:object-[66%_18%] brightness-[1.04] contrast-[1.04]"
                onHasPreviewChange={setHasPreviewShot}
                onBackdropLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    const ratio = img.naturalWidth / img.naturalHeight;
                    if (ratio > 2.45 || ratio < 1.35) {
                      setNarrowBackdrop(true);
                    }
                  }
                }}
                onBackdropError={() => setBackdropError(true)}
              />
            </div>

            {/* Mobile bottom fade */}
            <div
              className="sm:hidden absolute inset-x-0 top-0 h-[72%]"
              style={{
                background:
                  'linear-gradient(180deg, rgba(7,7,9,0.22) 0%, rgba(7,7,9,0.16) 28%, rgba(7,7,9,0.72) 68%, #070709 100%)',
              }}
            />

            {/* Layered directional scrims for >=4.5:1 copy legibility on tablet/desktop/TV */}
            <div
              className="hidden sm:block absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, #070709 0%, rgba(7,7,9,0.97) 26%, rgba(7,7,9,0.82) 44%, rgba(7,7,9,0.34) 62%, rgba(7,7,9,0.10) 84%, rgba(7,7,9,0.22) 100%), linear-gradient(180deg, rgba(7,7,9,0.4) 0%, transparent 18%, transparent 56%, rgba(7,7,9,0.86) 87%, #070709 100%)',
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

      {/* Main Spotlight Content (follows swipe drag & glides on slide change) */}
      <div
        key={`hero-slide-${safeIndex}`}
        style={
          dragOffset !== 0
            ? {
                transform: `translate3d(${dragOffset}px, 0, 0)`,
                opacity: Math.max(0.45, 1 - Math.abs(dragOffset) / 360),
                transition: isDragging ? 'none' : 'transform 260ms cubic-bezier(0.22,1,0.36,1), opacity 260ms ease',
              }
            : undefined
        }
        className={`relative z-10 sm:my-auto mx-auto w-full px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 flex items-center justify-between gap-6 md:gap-8 lg:gap-12 ${
          showSplitPosterCard ? 'max-w-[1440px] 2xl:max-w-[1640px]' : 'max-w-[1720px]'
        } ${
          dragOffset === 0 && slideDir === 1
            ? 'hero-slide-next'
            : dragOffset === 0 && slideDir === -1
              ? 'hero-slide-prev'
              : ''
        }`}
      >
        <div className="w-full max-w-[540px] lg:max-w-[560px] xl:max-w-[580px] 2xl:max-w-[660px]">
          <h1 className="sr-only">DIYNOSK — Featured movies and TV shows</h1>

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
                    <span className="text-[#f4f1f0]">{item.kind === 'Film' ? t('hero.movie') : t('hero.series')}</span>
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
                        <span aria-hidden="true" className="text-white/30 me-2 sm:me-2.5">
                          ·
                        </span>
                        <span>{translateGenreName(g)}</span>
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
                {item ? item.title : t('hero.unavailable')}
              </h2>

              {/* Synopsis */}
              <p className="text-[13.5px] sm:text-[15px] xl:text-[16px] 2xl:text-[17.5px] leading-[1.5] sm:leading-[1.55] text-[#d6d0d2]/90 max-w-[50ch] line-clamp-2 sm:line-clamp-3 mb-3.5 sm:mb-4">
                {synopsis}
              </p>

              {/* Netflix-style Spotlight & Ranking Badges */}
              {item && (
                <div className="mb-4 sm:mb-5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onWatch(item)}
                    className="inline-flex min-h-[34px] items-center gap-2 rounded-lg border border-white/[0.12] bg-[#101016]/75 px-3 py-1.5 text-xs sm:text-[13px] font-bold text-white backdrop-blur-md hover:border-white/25 hover:bg-[#181822]/85 transition-colors cursor-pointer"
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                      className="h-[18px] w-[18px] shrink-0"
                    >
                      <defs>
                        <linearGradient id="diynoskMegaphone" x1="2" y1="6" x2="21" y2="17" gradientUnits="userSpaceOnUse">
                          <stop offset="0%" stopColor="#9333ea" />
                          <stop offset="48%" stopColor="#f43f5e" />
                          <stop offset="100%" stopColor="#ff1e42" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M3 10.5v3a1.5 1.5 0 0 0 1.5 1.5H6l1.3 4.2a1 1 0 0 0 .95.7h1.6a1 1 0 0 0 .95-1.32L9.6 15h.9l8.2 3.3A1 1 0 0 0 20 17.37V6.63a1 1 0 0 0-1.3-.93L10.5 9H4.5A1.5 1.5 0 0 0 3 10.5Z"
                        fill="url(#diynoskMegaphone)"
                      />
                    </svg>
                    <span>
                      {isWatching
                        ? t('hero.resumeWatch')
                        : item.spotlightLabel
                          ? t('hero.spotlightWatch', { label: item.spotlightLabel })
                          : Number(item.rating) >= 8.5
                            ? t('hero.topRatedWatch')
                            : item.year === currentYear
                              ? t('hero.newReleaseWatch')
                              : t('hero.featuredWatch')}
                    </span>
                  </button>

                  <div className="inline-flex min-h-[34px] items-center gap-2 rounded-lg border border-white/[0.12] bg-[#101016]/75 px-2.5 py-1 text-xs sm:text-[13px] font-bold text-white backdrop-blur-md">
                    {Number.isInteger(trendRank) && trendRank >= 1 && trendRank <= 10 ? (
                      <>
                        <span className="flex h-6 w-6 shrink-0 flex-col items-center justify-center rounded-[5px] bg-gradient-to-b from-[#ff2442] to-[#be123c] leading-[0.82] shadow-sm">
                          <span className="text-[6px] font-black tracking-[0.04em] text-white">{t('hero.topLabel')}</span>
                          <span className="text-[10px] font-black tabular-nums text-white">10</span>
                        </span>
                        <span>
                          {t('hero.rankInCategory', {
                            rank: trendRank,
                            category: `${item.genres?.[0] ? `${translateGenreName(item.genres[0])} ` : ''}${
                              item.kind === 'Film' ? t('hero.moviesPlural') : t('hero.seriesPlural')
                            }`,
                          })}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="flex h-6 w-6 shrink-0 flex-col items-center justify-center rounded-[5px] bg-gradient-to-b from-[#ff2442] to-[#be123c] leading-[0.82] shadow-sm">
                          <span className="text-[6px] font-black tracking-[0.04em] text-white">{t('hero.topLabel')}</span>
                          <span className="text-[10px] font-black tabular-nums text-white">
                            {item.rating ? Number(item.rating).toFixed(1) : 'HD'}
                          </span>
                        </span>
                        <span>
                          {item.genres?.[0] ? `${translateGenreName(item.genres[0])} ` : ''}
                          {item.kind === 'Film' ? t('hero.moviesPlural') : t('hero.seriesPlural')}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Clean Action Row: Watch now + Details */}
              <div className="grid grid-cols-2 sm:flex sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 xl:gap-3.5">
                <button
                  type="button"
                  data-tv-initial="true"
                  disabled={!item}
                  onClick={() => item && onWatch(item)}
                  aria-label={item ? `${isWatching ? 'Resume' : 'Watch'} ${item.title}` : 'Watch now'}
                  className="inline-flex w-full sm:w-auto min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed px-5 sm:px-6 xl:px-7 py-2.5 text-sm xl:text-[15px] 2xl:text-base font-semibold text-white shadow-[0_10px_30px_rgba(225,29,72,0.35)] transition-all duration-150 cursor-pointer whitespace-nowrap"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{isWatching ? t('hero.resume') : t('hero.watchNow')}</span>
                </button>

                <button
                  type="button"
                  disabled={!item}
                  onClick={() => item && onDetails(item)}
                  className="inline-flex w-full sm:w-auto min-h-[46px] xl:min-h-[48px] 2xl:min-h-[54px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#0b0b0f]/80 hover:bg-white/[0.12] hover:border-white/30 disabled:opacity-45 disabled:cursor-not-allowed px-4 sm:px-5 xl:px-6 py-2 text-sm xl:text-[15px] 2xl:text-base font-medium text-[#e4dfe0] hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <Info className="h-4 w-4 text-[#b5afb2] shrink-0" />
                  <span>{t('hero.details')}</span>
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

      {/* Minimal Mute/Unmute preview toggle */}
      {hasPreviewShot && (
        <div
          className={`relative z-10 mx-auto mt-4 sm:mt-6 w-full px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 flex items-center justify-end ${
            showSplitPosterCard ? 'max-w-[1440px] 2xl:max-w-[1640px]' : 'max-w-[1720px]'
          }`}
        >
          <button
            type="button"
            onClick={() => setPreviewMuted((prev) => !prev)}
            aria-label={previewMuted ? t('hero.unmutePreview') : t('hero.mutePreview')}
            title={previewMuted ? t('hero.unmutePreview') : t('hero.mutePreview')}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/20 bg-[#0b0b10]/80 text-white backdrop-blur-md hover:border-white/50 hover:bg-white/15 transition-colors cursor-pointer"
          >
            {previewMuted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
      )}
    </section>
  );
};
