import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Film,
  Flame,
  History,
  Home,
  Info,
  Mic,
  Play,
  Search,
  Shuffle,
  Sparkles,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type { ContinueProgressEntry, MediaItem, MediaKind } from '../types/media';
import { isAdultAnimeItem, searchCatalog, trustedArtworkUrl } from '../services/catalogApi';
import { formatPlaybackTime } from '../services/storage';
import { useVoiceSearch } from '../hooks/useVoiceSearch';

type TVTab = 'home' | 'movies' | 'series' | 'anime' | 'library' | 'search';

interface TVModeOverlayProps {
  open: boolean;
  continueEntries: ContinueProgressEntry[];
  trendingItems: MediaItem[];
  animeItems: MediaItem[];
  topRatedItems: MediaItem[];
  favoritesSet: Set<string>;
  laterSet: Set<string>;
  libraryLookup: Map<string, MediaItem>;
  onContinueWatching: () => void;
  onTrending: () => void;
  onSearch: () => void;
  onResumeEntry: (entry: ContinueProgressEntry) => void;
  onPlayItem: (item: MediaItem) => void;
  onOpenTitle: (item: MediaItem) => void;
  onSurpriseMe: () => void;
  onShowToast?: (msg: string) => void;
  onClose: () => void;
}

type SpotlightTarget =
  | { kind: 'continue'; entry: ContinueProgressEntry }
  | { kind: 'media'; item: MediaItem };

const TV_SEARCH_QUICK_TERMS = [
  'Interstellar',
  'Breaking Bad',
  'Attack on Titan',
  'Dune',
  'Inception',
  'One Piece',
];

function dedupeMedia(items: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    const key = `${item.kind}:${item.apiId || item.anilistId || item.id || item.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function formatClockTime(date: Date): string {
  try {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export const TVModeOverlay: React.FC<TVModeOverlayProps> = ({
  open,
  continueEntries,
  trendingItems,
  animeItems,
  topRatedItems,
  favoritesSet,
  laterSet,
  libraryLookup,
  onResumeEntry,
  onPlayItem,
  onOpenTitle,
  onSurpriseMe,
  onShowToast,
  onClose,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<TVTab>('home');
  const [spotlight, setSpotlight] = useState<SpotlightTarget | null>(null);
  const [clockLabel, setClockLabel] = useState(() => formatClockTime(new Date()));
  const [tvQuery, setTvQuery] = useState('');
  const [tvSearchType, setTvSearchType] = useState<'All' | MediaKind>('All');
  const [tvSearchResults, setTvSearchResults] = useState<MediaItem[]>([]);
  const [tvSearchLoading, setTvSearchLoading] = useState(false);

  const {
    isListening: tvVoiceListening,
    toggleListening: toggleTvVoice,
    stopListening: stopTvVoice,
  } = useVoiceSearch({
    onTranscript: (text, isFinal) => {
      setTvQuery(text);
      if (isFinal) onShowToast?.(`Heard “${text}”`);
    },
    onError: (msg) => {
      onShowToast?.(msg);
    },
  });

  const hasContinue = continueEntries.length > 0;
  const topContinue = continueEntries[0] || null;
  const topTrending = trendingItems[0] || topRatedItems[0] || animeItems[0] || null;

  const moviePool = useMemo(
    () =>
      dedupeMedia([
        ...trendingItems.filter((i) => i.kind === 'Film'),
        ...topRatedItems.filter((i) => i.kind === 'Film'),
      ]).slice(0, 20),
    [trendingItems, topRatedItems]
  );

  const seriesPool = useMemo(
    () =>
      dedupeMedia([
        ...trendingItems.filter((i) => i.kind === 'Series'),
        ...topRatedItems.filter((i) => i.kind === 'Series'),
      ]).slice(0, 20),
    [trendingItems, topRatedItems]
  );

  const animePool = useMemo(
    () => dedupeMedia(animeItems.filter((i) => !isAdultAnimeItem(i))).slice(0, 20),
    [animeItems]
  );

  const libraryPool = useMemo(() => {
    const out: MediaItem[] = [];
    for (const title of [...favoritesSet, ...laterSet]) {
      const found = libraryLookup.get(title);
      if (found) out.push(found);
    }
    return dedupeMedia(out).slice(0, 20);
  }, [favoritesSet, laterSet, libraryLookup]);

  const effectiveSpotlight: SpotlightTarget | null = useMemo(() => {
    if (spotlight) return spotlight;
    if (topContinue) return { kind: 'continue', entry: topContinue };
    if (topTrending) return { kind: 'media', item: topTrending };
    return null;
  }, [spotlight, topContinue, topTrending]);

  // Live clock tick
  useEffect(() => {
    if (!open) return;
    setClockLabel(formatClockTime(new Date()));
    const id = window.setInterval(() => setClockLabel(formatClockTime(new Date())), 30000);
    return () => window.clearInterval(id);
  }, [open]);

  // Lock body scroll & auto-focus primary CTA when TV mode opens
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const raf = window.requestAnimationFrame(() => {
      const root = overlayRef.current;
      if (!root) return;
      const initial =
        root.querySelector<HTMLElement>('[data-tv-initial="true"]') ||
        root.querySelector<HTMLElement>('button:not(:disabled)');
      initial?.focus();
    });

    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Live debounced search inside TV Mode
  useEffect(() => {
    if (!open || activeTab !== 'search') return;
    const q = tvQuery.trim();
    if (!q) {
      setTvSearchResults([]);
      setTvSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setTvSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const { items } = await searchCatalog(q, tvSearchType, controller.signal);
        if (!controller.signal.aborted) {
          setTvSearchResults(items.slice(0, 20));
        }
      } catch {
        if (!controller.signal.aborted) {
          setTvSearchResults([]);
        }
      } finally {
        if (!controller.signal.aborted) setTvSearchLoading(false);
      }
    }, 320);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, activeTab, tvQuery, tvSearchType]);

  if (!open) return null;

  const spotlightBackdrop = trustedArtworkUrl(
    effectiveSpotlight?.kind === 'continue'
      ? effectiveSpotlight.entry.backdrop || effectiveSpotlight.entry.poster
      : effectiveSpotlight?.item.backdrop || effectiveSpotlight?.item.poster || ''
  );

  const spotlightTitle =
    effectiveSpotlight?.kind === 'continue'
      ? effectiveSpotlight.entry.title
      : effectiveSpotlight?.item.title || 'Welcome to DIYNOSK TV';

  const spotlightMetaParts =
    effectiveSpotlight?.kind === 'continue'
      ? [
          'Resume Watching',
          effectiveSpotlight.entry.kind === 'Film' ? 'Movie' : effectiveSpotlight.entry.kind,
          effectiveSpotlight.entry.kind !== 'Film'
            ? `S${effectiveSpotlight.entry.season || 1} E${effectiveSpotlight.entry.episode || 1}`
            : '',
          effectiveSpotlight.entry.durationSeconds > 0
            ? `${formatPlaybackTime(effectiveSpotlight.entry.watchedSeconds)} / ${formatPlaybackTime(
                effectiveSpotlight.entry.durationSeconds
              )}`
            : '',
        ].filter(Boolean)
      : effectiveSpotlight?.kind === 'media'
        ? [
            effectiveSpotlight.item.kind === 'Film' ? 'Movie' : effectiveSpotlight.item.kind,
            effectiveSpotlight.item.year,
            effectiveSpotlight.item.genres?.slice(0, 2).join(' · '),
          ].filter(Boolean)
        : ['10-Foot Cinema Experience'];

  const rawDesc =
    effectiveSpotlight?.kind === 'media'
      ? effectiveSpotlight.item.overview
      : effectiveSpotlight?.kind === 'continue'
        ? effectiveSpotlight.entry.overview ||
          'Pick up right where you left off with automatic subtitle and progress sync.'
        : 'Browse movies, series, anime, and your saved watchlist from across the room.';

  const spotlightDesc =
    (rawDesc || 'Press Play Now to start streaming or open episode details.')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const spotlightProgressPct =
    effectiveSpotlight?.kind === 'continue' && effectiveSpotlight.entry.durationSeconds > 0
      ? Math.min(
          99,
          Math.max(
            4,
            Math.round((effectiveSpotlight.entry.watchedSeconds / effectiveSpotlight.entry.durationSeconds) * 100)
          )
        )
      : 0;

  const navTabs: Array<{ id: TVTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'home', label: 'For You', icon: Home },
    { id: 'movies', label: 'Movies', icon: Film },
    { id: 'series', label: 'Series', icon: Tv },
    { id: 'anime', label: 'Anime', icon: Sparkles },
    { id: 'library', label: 'My Library', icon: Bookmark },
    { id: 'search', label: 'Search', icon: Search },
  ];

  const renderPosterGrid = (items: MediaItem[], emptyMessage: string) => {
    if (!items.length) {
      return (
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] px-6 py-10 text-center">
          <p className="text-base text-[#b5afb2]">{emptyMessage}</p>
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 xl:gap-5">
        {items.map((item) => {
          const poster = trustedArtworkUrl(item.poster) || trustedArtworkUrl(item.backdrop);
          const kindLabel = item.kind === 'Film' ? 'Movie' : item.kind;
          return (
            <button
              key={`${item.kind}:${item.apiId || item.anilistId || item.id || item.title}`}
              type="button"
              data-spatial-card="true"
              onFocus={() => setSpotlight({ kind: 'media', item })}
              onMouseEnter={() => setSpotlight({ kind: 'media', item })}
              onClick={() => onOpenTitle(item)}
              className="group relative flex flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#121218] text-left transition-all duration-200 hover:-translate-y-1 hover:border-white/40 focus:scale-[1.03] focus:border-white focus:shadow-[0_0_0_3px_rgba(225,29,72,0.85),0_18px_40px_rgba(0,0,0,0.85)] cursor-pointer"
            >
              <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#17171f]">
                {poster ? (
                  <img
                    src={poster}
                    alt={item.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 group-focus:scale-105"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-xl font-bold text-[#fb7185]">
                    {item.title.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-[#09090d] via-transparent to-transparent opacity-80" />
                {item.rating && (
                  <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-xs font-semibold text-white backdrop-blur-sm tabular-nums">
                    <Star className="h-3 w-3 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                    {item.rating}
                  </span>
                )}
              </div>

              <div className="p-3 space-y-0.5">
                <p className="truncate text-sm xl:text-base font-bold text-white group-hover:text-[#fb7185] group-focus:text-[#fb7185]">
                  {item.title}
                </p>
                <p className="truncate text-xs text-[#9e989a] tabular-nums">
                  {[kindLabel, item.year].filter(Boolean).join(' · ')}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label="TV Mode 10-foot cinema interface"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#070709] text-white"
    >
      {/* Dynamic Full-Bleed Ambient Backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {spotlightBackdrop && (
          <img
            key={spotlightBackdrop}
            src={spotlightBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full scale-105 object-cover opacity-30 blur-xl transition-opacity duration-500"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 65% 20%, rgba(225,29,72,0.16), transparent 55%), linear-gradient(90deg, rgba(7,7,9,0.96) 0%, rgba(7,7,9,0.78) 48%, rgba(7,7,9,0.55) 100%), linear-gradient(180deg, rgba(7,7,9,0.78) 0%, rgba(7,7,9,0.45) 35%, rgba(7,7,9,0.95) 75%, #070709 100%)',
          }}
        />
      </div>

      <div className="relative z-10 mx-auto flex min-h-full max-w-[1680px] flex-col justify-between px-6 py-6 sm:px-10 sm:py-7 xl:px-14 xl:py-9">
        {/* Top 10-Foot Header & Category Rail */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl border border-[#e11d48]/45 bg-[#e11d48]/18 text-[#fb7185] shadow-[0_8px_24px_rgba(225,29,72,0.28)]">
              <Tv className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-display text-xl xl:text-2xl font-extrabold tracking-[0.14em] text-white">
                DIYNOSK
              </span>
              <span className="text-xs font-bold uppercase tracking-[0.16em] text-[#fb7185]">TV</span>
            </div>
          </div>

          <nav aria-label="TV sections" className="flex flex-wrap items-center gap-1.5 rounded-full border border-white/[0.1] bg-black/45 p-1 backdrop-blur-xl">
            {navTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    if (tab.id === 'search') {
                      window.setTimeout(() => searchInputRef.current?.focus(), 60);
                    }
                  }}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex min-h-[40px] xl:min-h-[44px] items-center gap-2 rounded-full px-4 text-sm xl:text-base font-semibold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#e11d48] text-white shadow-[0_6px_20px_rgba(225,29,72,0.45)]'
                      : 'text-[#b5afb2] hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2.5">
            {clockLabel && (
              <span className="hidden sm:inline-block px-2 text-base xl:text-lg font-semibold text-[#d4ced0] tabular-nums">
                {clockLabel}
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                onClose();
                onSurpriseMe();
              }}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/[0.14] bg-[#14141c]/90 px-4 text-sm font-semibold text-[#e4dfe0] hover:border-[#fb7185]/70 hover:text-white transition-colors cursor-pointer"
            >
              <Shuffle className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
              <span className="hidden md:inline">Surprise Me</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/[0.14] bg-[#14141c]/90 px-4 text-sm font-medium text-[#e4dfe0] hover:border-white/40 hover:bg-[#1f1f2a] hover:text-white transition-colors cursor-pointer"
            >
              <span>Standard View</span>
              <X className="h-4 w-4 text-[#a8a2a6]" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Main 10-Foot Body */}
        <main className="my-auto py-6 xl:py-8 space-y-8">
          {/* Dynamic Live Spotlight Preview Stage (Visible on For You tab) */}
          {activeTab === 'home' && (
            <>
              <section
                aria-label="Focused title preview"
                className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 rounded-3xl border border-white/[0.1] bg-[#0d0d13]/70 p-6 sm:p-8 xl:p-10 backdrop-blur-xl shadow-[0_24px_64px_rgba(0,0,0,0.65)]"
              >
                <div className="max-w-[740px] space-y-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm xl:text-base font-semibold text-[#fb7185] tabular-nums">
                    {spotlightMetaParts.map((part, i) => (
                      <React.Fragment key={`${part}-${i}`}>
                        {i > 0 && <span aria-hidden="true" className="text-white/30">·</span>}
                        <span className={i === 0 ? 'text-[#fb7185]' : 'text-[#d4ced0]'}>{part}</span>
                      </React.Fragment>
                    ))}
                    {effectiveSpotlight?.kind === 'media' && effectiveSpotlight.item.rating && (
                      <>
                        <span aria-hidden="true" className="text-white/30">·</span>
                        <span className="inline-flex items-center gap-1 text-white">
                          <Star className="h-4 w-4 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                          {effectiveSpotlight.item.rating}
                        </span>
                      </>
                    )}
                  </div>

                  <h1 className="font-display text-3xl sm:text-4xl xl:text-5xl font-extrabold tracking-tight text-white [text-wrap:balance] line-clamp-2">
                    {spotlightTitle}
                  </h1>

                  <p className="text-sm sm:text-base xl:text-lg text-[#b5afb2] line-clamp-2 max-w-[60ch]">
                    {spotlightDesc}
                  </p>

                  {spotlightProgressPct > 0 && (
                    <div className="pt-1 max-w-md">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                        <div className="h-full rounded-full bg-[#e11d48]" style={{ width: `${spotlightProgressPct}%` }} />
                      </div>
                    </div>
                  )}
                </div>

                {effectiveSpotlight && (
                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <button
                      type="button"
                      data-tv-initial="true"
                      onClick={() => {
                        if (effectiveSpotlight.kind === 'continue') {
                          onResumeEntry(effectiveSpotlight.entry);
                        } else {
                          onPlayItem(effectiveSpotlight.item);
                        }
                      }}
                      className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2.5 rounded-2xl bg-[#e11d48] px-7 text-base xl:text-lg font-bold text-white shadow-[0_14px_34px_rgba(225,29,72,0.45)] hover:bg-[#be123c] transition-colors cursor-pointer"
                    >
                      <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                      <span>{effectiveSpotlight.kind === 'continue' ? 'Resume Now' : 'Play Now'}</span>
                    </button>

                    {effectiveSpotlight.kind === 'media' && (
                      <button
                        type="button"
                        onClick={() => onOpenTitle(effectiveSpotlight.item)}
                        className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-2xl border border-white/15 bg-white/[0.06] px-6 text-base xl:text-lg font-semibold text-white hover:bg-white/[0.12] transition-colors cursor-pointer"
                      >
                        <Info className="h-5 w-5 text-[#d4ced0]" aria-hidden="true" />
                        <span>Details</span>
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Continue Watching Widescreen Row */}
              {hasContinue && (
                <section aria-label="Continue watching" className="space-y-3.5">
                  <div className="flex items-center gap-2.5">
                    <History className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
                    <h2 className="font-display text-xl xl:text-2xl font-bold text-white">Continue Watching</h2>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 xl:gap-5">
                    {continueEntries.slice(0, 4).map((entry) => {
                      const artwork = trustedArtworkUrl(entry.backdrop || entry.poster);
                      const pct = entry.durationSeconds
                        ? Math.min(99, Math.max(4, Math.round((entry.watchedSeconds / entry.durationSeconds) * 100)))
                        : 0;
                      return (
                        <button
                          key={`tv-cont-${entry.title}`}
                          type="button"
                          onFocus={() => setSpotlight({ kind: 'continue', entry })}
                          onMouseEnter={() => setSpotlight({ kind: 'continue', entry })}
                          onClick={() => onResumeEntry(entry)}
                          className="group relative aspect-[16/9] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#121218] text-left transition-all duration-200 hover:-translate-y-1 hover:border-white/40 focus:scale-[1.03] focus:border-white focus:shadow-[0_0_0_3px_rgba(225,29,72,0.85)] cursor-pointer"
                        >
                          {artwork ? (
                            <img
                              src={artwork}
                              alt={entry.title}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover opacity-85 transition-transform duration-300 group-hover:scale-105 group-focus:scale-105"
                            />
                          ) : (
                            <div className="h-full w-full bg-[#171720]" />
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/45 to-transparent" />
                          <div className="absolute inset-x-0 bottom-0 p-4 space-y-1.5">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#fb7185]">
                              <Play className="h-3.5 w-3.5 fill-current shrink-0" aria-hidden="true" />
                              <span className="truncate">
                                {entry.kind === 'Film'
                                  ? 'Resume movie'
                                  : `S${entry.season || 1} · E${entry.episode || 1}`}
                              </span>
                            </div>
                            <p className="truncate text-base xl:text-lg font-bold text-white">{entry.title}</p>
                            {pct > 0 && (
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                                <div className="h-full rounded-full bg-[#e11d48]" style={{ width: `${pct}%` }} />
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Trending Shelf */}
              <section aria-label="Trending now" className="space-y-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <Flame className="h-5 w-5 text-[#fbbf24]" aria-hidden="true" />
                    <h2 className="font-display text-xl xl:text-2xl font-bold text-white">Trending Now</h2>
                  </div>
                  <span className="text-xs sm:text-sm text-[#8e888a]">
                    Focus any card to preview · Enter for details
                  </span>
                </div>
                {renderPosterGrid(trendingItems.slice(0, 6), 'Trending catalog is loading…')}
              </section>

              {/* Popular Anime Shelf */}
              {animePool.length > 0 && (
                <section aria-label="Popular anime" className="space-y-3.5">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
                    <h2 className="font-display text-xl xl:text-2xl font-bold text-white">Popular Anime</h2>
                  </div>
                  {renderPosterGrid(animePool.slice(0, 6), 'Anime catalog is loading…')}
                </section>
              )}
            </>
          )}

          {activeTab === 'movies' && (
            <section aria-label="Movies catalog" className="space-y-4">
              <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Trending &amp; Top Movies</h1>
              {renderPosterGrid(moviePool, 'Movies are still loading…')}
            </section>
          )}

          {activeTab === 'series' && (
            <section aria-label="Series catalog" className="space-y-4">
              <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Trending &amp; Top Series</h1>
              {renderPosterGrid(seriesPool, 'Series are still loading…')}
            </section>
          )}

          {activeTab === 'anime' && (
            <section aria-label="Anime catalog" className="space-y-4">
              <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Popular &amp; Airing Anime</h1>
              {renderPosterGrid(animePool, 'Anime titles are still loading…')}
            </section>
          )}

          {activeTab === 'library' && (
            <section aria-label="Your library" className="space-y-6">
              <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">My TV Library</h1>
              {renderPosterGrid(
                libraryPool,
                'No saved Favorites or Watch Later titles yet. Open any title to add it to your library.'
              )}
            </section>
          )}

          {activeTab === 'search' && (
            <section aria-label="TV Search" className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-center gap-3">
                <div
                  className={`search-shell flex h-14 flex-1 items-center gap-3 rounded-2xl border px-4 transition-colors ${
                    tvVoiceListening
                      ? 'border-[#e11d48] bg-[#16121b] shadow-[0_0_24px_rgba(225,29,72,0.28)]'
                      : 'border-white/[0.15] bg-[#12121a]'
                  }`}
                >
                  <Search className="h-5 w-5 shrink-0 text-[#fb7185]" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    data-search-input="true"
                    type="search"
                    value={tvQuery}
                    onChange={(e) => setTvQuery(e.target.value)}
                    placeholder={tvVoiceListening ? 'Listening… speak now' : 'Search movies, series, or anime…'}
                    aria-label="Search titles in TV Mode"
                    className="flex-1 min-w-0 bg-transparent text-lg xl:text-xl text-white placeholder:text-[#7e787c]"
                  />
                  <button
                    type="button"
                    onClick={toggleTvVoice}
                    aria-pressed={tvVoiceListening}
                    aria-label={tvVoiceListening ? 'Stop voice search' : 'Search by voice'}
                    title={tvVoiceListening ? 'Stop listening' : 'Voice search'}
                    className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors cursor-pointer ${
                      tvVoiceListening
                        ? 'bg-[#e11d48] text-white animate-pulse shadow-[0_0_14px_rgba(225,29,72,0.75)]'
                        : 'text-[#a8a2a5] hover:bg-white/[0.08] hover:text-[#fb7185]'
                    }`}
                  >
                    <Mic className="h-5 w-5" />
                  </button>
                  {tvQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        stopTvVoice();
                        setTvQuery('');
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear TV search"
                      className="grid h-10 w-10 place-items-center rounded-full text-[#a8a2a5] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 rounded-2xl border border-white/[0.1] bg-[#101016] p-1">
                  {(['All', 'Film', 'Series', 'Anime'] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setTvSearchType(kind)}
                      className={`min-h-[44px] rounded-xl px-4 text-sm font-semibold transition-colors cursor-pointer ${
                        tvSearchType === kind
                          ? 'bg-[#e11d48] text-white'
                          : 'text-[#a8a2a6] hover:text-white'
                      }`}
                    >
                      {kind === 'Film' ? 'Movies' : kind}
                    </button>
                  ))}
                </div>
              </div>

              {!tvQuery.trim() ? (
                <div className="space-y-3">
                  <p className="text-sm font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                    Quick searches
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    {TV_SEARCH_QUICK_TERMS.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => setTvQuery(term)}
                        className="min-h-[46px] rounded-xl border border-white/[0.12] bg-[#13131b] px-5 text-base font-medium text-[#ece7e8] hover:border-[#fb7185] hover:bg-[#e11d48]/15 hover:text-white transition-colors cursor-pointer"
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                </div>
              ) : tvSearchLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-4">
                  {Array.from({ length: 6 }, (_, i) => (
                    <div key={i} className="aspect-[2/3] rounded-xl skeleton-shimmer" />
                  ))}
                </div>
              ) : (
                renderPosterGrid(tvSearchResults, `No matches found for “${tvQuery.trim()}”.`)
              )}
            </section>
          )}
        </main>

        {/* Bottom Remote / Keyboard Legend */}
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-4 text-xs xl:text-sm text-[#9e989a]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span>
              <strong className="font-semibold text-white">Arrow keys / D-Pad</strong> Navigate
            </span>
            <span>
              <strong className="font-semibold text-white">Enter</strong> Select / Play
            </span>
            <span>
              <strong className="font-semibold text-white">Back / Esc</strong> Exit TV Mode
            </span>
          </div>
          <span className="text-[#8e888a]">10-foot cinema launcher</span>
        </footer>
      </div>
    </div>
  );
};
