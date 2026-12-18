import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Bell,
  Bookmark,
  Check,
  Cloud,
  Delete,
  Film,
  Flame,
  Heart,
  History,
  Home,
  Info,
  Keyboard,
  Layers,
  LogIn,
  LogOut,
  Mic,
  Play,
  PlayCircle,
  Search,
  Shuffle,
  Sparkles,
  Star,
  ThumbsDown,
  ThumbsUp,
  Tv,
  User as UserIcon,
  X,
} from 'lucide-react';
import type {
  ContinueProgressEntry,
  FranchisePart,
  MediaItem,
  MediaKind,
  PersonalRatingsMap,
  PersonalReaction,
  TMDBEpisode,
  TMDBSeason,
} from '../types/media';
import type { EpisodeAlert } from '../services/episodeAlerts';
import {
  fetchAnimeReleasedCount,
  fetchCategoryNewUploads,
  fetchDetailExtras,
  fetchTMDBSeasonEpisodes,
  fetchTMDBSeasons,
  getCachedCategoryNewUploads,
  isAdultAnimeItem,
  searchCatalog,
  trustedArtworkUrl,
} from '../services/catalogApi';
import {
  episodeWatchEntryKey,
  episodeWatchIdentity,
  formatPlaybackTime,
  type EpisodeWatchMap,
} from '../services/storage';
import { useVoiceSearch } from '../hooks/useVoiceSearch';

type TVTab = 'home' | 'movies' | 'series' | 'anime' | 'library' | 'search';

interface TVModeOverlayProps {
  open: boolean;
  suspended?: boolean;
  includeWitAnime?: boolean;
  user?: User | null;
  authBusy?: boolean;
  continueEntries: ContinueProgressEntry[];
  episodeAlerts: EpisodeAlert[];
  trendingItems: MediaItem[];
  newAndAiringItems: MediaItem[];
  animeItems: MediaItem[];
  topRatedItems: MediaItem[];
  favoritesSet: Set<string>;
  laterSet: Set<string>;
  watchingSet: Set<string>;
  libraryLookup: Map<string, MediaItem>;
  watchedMap: EpisodeWatchMap;
  continueProgress: Record<string, ContinueProgressEntry>;
  personalRatings?: PersonalRatingsMap;
  onRateTitle?: (item: MediaItem, reaction: PersonalReaction | null) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
  onWatchEpisode: (item: MediaItem, season: number, episode: number) => void;
  onResumeEntry: (entry: ContinueProgressEntry) => void;
  onPlayItem: (item: MediaItem) => void;
  onOpenTrailer: (item: MediaItem) => void;
  onSurpriseMe: () => MediaItem | null;
  onSignIn?: () => void;
  onSignOut?: () => void;
  onShowToast?: (msg: string) => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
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

const TV_KEYBOARD_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', '-'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
];

const ANIME_EP_CHUNK = 48;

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

// Isolated clock component so 30s ticks never re-render rails or cards
const TvClock: React.FC<{ active: boolean }> = React.memo(({ active }) => {
  const [label, setLabel] = useState(() => formatClockTime(new Date()));

  useEffect(() => {
    if (!active) return;
    setLabel(formatClockTime(new Date()));
    const id = window.setInterval(() => setLabel(formatClockTime(new Date())), 30000);
    return () => window.clearInterval(id);
  }, [active]);

  if (!label) return null;
  return (
    <span className="hidden sm:inline-block px-2 text-base xl:text-lg font-semibold text-[#d4ced0] tabular-nums">
      {label}
    </span>
  );
});

interface TvPosterCardProps {
  item: MediaItem;
  railCard: boolean;
  onFocusItem: (item: MediaItem) => void;
  onSelectItem: (item: MediaItem) => void;
}

const TvPosterCard: React.FC<TvPosterCardProps> = React.memo(
  ({ item, railCard, onFocusItem, onSelectItem }) => {
    const primaryArt = trustedArtworkUrl(item.poster);
    const secondaryArt = trustedArtworkUrl(item.backdrop);
    const artCandidates = [primaryArt, secondaryArt].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx
    );
    const [artIdx, setArtIdx] = useState(0);
    useEffect(() => {
      setArtIdx(0);
    }, [primaryArt, secondaryArt]);
    const poster = artCandidates[artIdx] || '';
    const kindLabel = item.kind === 'Film' ? 'Movie' : item.kind;

    return (
      <button
        type="button"
        data-spatial-card="true"
        onFocus={() => onFocusItem(item)}
        onMouseEnter={() => onFocusItem(item)}
        onClick={() => onSelectItem(item)}
        className={`group relative flex flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#111117] text-left transition-transform duration-150 hover:-translate-y-0.5 hover:border-white/40 cursor-pointer ${
          railCard ? 'w-[172px] sm:w-[190px] xl:w-[216px] shrink-0' : ''
        }`}
      >
        <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#17171f]">
          {poster ? (
            <img
              src={poster}
              alt={item.title}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setArtIdx((prev) => prev + 1)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(225,29,72,0.28),transparent_58%),linear-gradient(135deg,#1d171c_0%,#0f1016_60%,#0a0a0f_100%)] text-2xl font-extrabold tracking-wider text-white/45">
              {item.title.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#08080c] via-transparent to-transparent opacity-85" />
          {item.rating && (
            <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 text-xs font-bold text-white tabular-nums">
              <Star className="h-3.5 w-3.5 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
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
  }
);

interface TvHorizontalRailProps {
  title: string;
  icon: React.ReactNode;
  items: MediaItem[];
  keyPrefix: string;
  onFocusItem: (item: MediaItem) => void;
  onSelectItem: (item: MediaItem) => void;
}

const TvHorizontalRail: React.FC<TvHorizontalRailProps> = React.memo(
  ({ title, icon, items, keyPrefix, onFocusItem, onSelectItem }) => {
    if (!items.length) return null;
    return (
      <section aria-label={title} className="space-y-3 home-section">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            {icon}
            <h2 className="font-display text-xl xl:text-2xl font-bold text-white">{title}</h2>
          </div>
          <span className="text-xs sm:text-sm text-[#8e888a] tabular-nums">
            {items.length} titles
          </span>
        </div>
        <div
          data-tv-rail="true"
          className="flex gap-4 xl:gap-5 overflow-x-auto no-scrollbar py-4 px-4 -mx-4"
        >
          {items.map((item) => (
            <TvPosterCard
              key={`${keyPrefix}:${item.kind}:${item.apiId || item.anilistId || item.id || item.title}`}
              item={item}
              railCard
              onFocusItem={onFocusItem}
              onSelectItem={onSelectItem}
            />
          ))}
        </div>
      </section>
    );
  }
);

interface TvAlertCardProps {
  alert: EpisodeAlert;
  onFocusItem: (item: MediaItem) => void;
  onWatchEpisode: (item: MediaItem, season: number, episode: number) => void;
}

const TvAlertCard: React.FC<TvAlertCardProps> = React.memo(
  ({ alert, onFocusItem, onWatchEpisode }) => {
    const artwork = trustedArtworkUrl(alert.item.backdrop || alert.item.poster);
    return (
      <button
        type="button"
        data-spatial-card="true"
        onFocus={() => onFocusItem(alert.item)}
        onMouseEnter={() => onFocusItem(alert.item)}
        onClick={() => onWatchEpisode(alert.item, alert.season, alert.episode)}
        className="group relative aspect-[16/9] w-[290px] sm:w-[330px] xl:w-[360px] shrink-0 overflow-hidden rounded-xl border border-[#e11d48]/45 bg-[#141019] text-left transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
      >
        {artwork && (
          <img
            src={artwork}
            alt={alert.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover opacity-80"
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/45 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-4 space-y-1">
          <p className="flex items-center gap-1.5 text-xs font-bold text-[#fb7185] tabular-nums">
            <Play className="h-3.5 w-3.5 fill-current shrink-0" aria-hidden="true" />
            <span>{alert.episodeLabel} · {alert.recencyLabel}</span>
          </p>
          <p className="truncate text-base xl:text-lg font-bold text-white">{alert.title}</p>
        </div>
      </button>
    );
  }
);

interface TvContinueCardProps {
  entry: ContinueProgressEntry;
  onFocusContinue: (entry: ContinueProgressEntry) => void;
  onResumeEntry: (entry: ContinueProgressEntry) => void;
}

const TvContinueCard: React.FC<TvContinueCardProps> = React.memo(
  ({ entry, onFocusContinue, onResumeEntry }) => {
    const backdropArt = trustedArtworkUrl(entry.backdrop);
    const posterArt = trustedArtworkUrl(entry.poster);
    const artCandidates = [backdropArt, posterArt].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx
    );
    const [artIdx, setArtIdx] = useState(0);
    useEffect(() => {
      setArtIdx(0);
    }, [backdropArt, posterArt]);
    const artwork = artCandidates[artIdx] || '';
    const initials =
      entry.title
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0])
        .join('')
        .toUpperCase() || 'D';
    const pct = entry.durationSeconds
      ? Math.min(99, Math.max(4, Math.round((entry.watchedSeconds / entry.durationSeconds) * 100)))
      : 0;

    return (
      <button
        type="button"
        data-spatial-card="true"
        onFocus={() => onFocusContinue(entry)}
        onMouseEnter={() => onFocusContinue(entry)}
        onClick={() => onResumeEntry(entry)}
        className="group relative aspect-[16/9] w-[290px] sm:w-[330px] xl:w-[360px] shrink-0 overflow-hidden rounded-xl border border-white/[0.12] bg-[#121218] text-left transition-transform duration-150 hover:-translate-y-0.5 hover:border-white/40 cursor-pointer"
      >
        {artwork ? (
          <img
            src={artwork}
            alt={entry.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setArtIdx((prev) => prev + 1)}
            className="h-full w-full object-cover opacity-85"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(225,29,72,0.28),transparent_58%),linear-gradient(135deg,#1d171c_0%,#0f1016_60%,#0a0a0f_100%)] pb-8">
            <span className="font-display text-2xl font-extrabold tracking-wider text-white/40">
              {initials}
            </span>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/45 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-4 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#fb7185] tabular-nums">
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
  }
);

interface TvHomeRailsProps {
  episodeAlerts: EpisodeAlert[];
  continueEntries: ContinueProgressEntry[];
  trendingItems: MediaItem[];
  newAndAiringItems: MediaItem[];
  topRatedItems: MediaItem[];
  animePool: MediaItem[];
  onFocusItem: (item: MediaItem) => void;
  onFocusContinue: (entry: ContinueProgressEntry) => void;
  onSelectItem: (item: MediaItem) => void;
  onWatchEpisode: (item: MediaItem, season: number, episode: number) => void;
  onResumeEntry: (entry: ContinueProgressEntry) => void;
}

// Memoized home rails block so changing the spotlight hero NEVER re-renders 80+ poster cards
const TvHomeRails: React.FC<TvHomeRailsProps> = React.memo(
  ({
    episodeAlerts,
    continueEntries,
    trendingItems,
    newAndAiringItems,
    topRatedItems,
    animePool,
    onFocusItem,
    onFocusContinue,
    onSelectItem,
    onWatchEpisode,
    onResumeEntry,
  }) => {
    const visibleAlerts = useMemo(() => episodeAlerts.slice(0, 8), [episodeAlerts]);
    const visibleContinue = useMemo(() => continueEntries.slice(0, 10), [continueEntries]);
    const visibleTrending = useMemo(() => trendingItems.slice(0, 14), [trendingItems]);
    const visibleAiring = useMemo(() => newAndAiringItems.slice(0, 14), [newAndAiringItems]);
    const visibleTop = useMemo(() => topRatedItems.slice(0, 14), [topRatedItems]);
    const visibleAnime = useMemo(() => animePool.slice(0, 14), [animePool]);

    const trendIcon = useMemo(() => <Flame className="h-5 w-5 text-[#fbbf24]" aria-hidden="true" />, []);
    const airingIcon = useMemo(() => <Tv className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />, []);
    const topIcon = useMemo(() => <Star className="h-5 w-5 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />, []);
    const animeIcon = useMemo(() => <Sparkles className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />, []);

    return (
      <>
        {visibleAlerts.length > 0 && (
          <section aria-label="New episodes for your list" className="space-y-3 home-section">
            <div className="flex items-center gap-2.5">
              <Bell className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
              <h2 className="font-display text-xl xl:text-2xl font-bold text-white">
                New Episodes For Your List
              </h2>
            </div>
            <div
              data-tv-rail="true"
              className="flex gap-4 xl:gap-5 overflow-x-auto no-scrollbar py-4 px-4 -mx-4"
            >
              {visibleAlerts.map((alert) => (
                <TvAlertCard
                  key={`tv-alert-${alert.alertKey}`}
                  alert={alert}
                  onFocusItem={onFocusItem}
                  onWatchEpisode={onWatchEpisode}
                />
              ))}
            </div>
          </section>
        )}

        {visibleContinue.length > 0 && (
          <section aria-label="Continue watching" className="space-y-3 home-section">
            <div className="flex items-center gap-2.5">
              <History className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
              <h2 className="font-display text-xl xl:text-2xl font-bold text-white">Continue Watching</h2>
            </div>
            <div
              data-tv-rail="true"
              className="flex gap-4 xl:gap-5 overflow-x-auto no-scrollbar py-4 px-4 -mx-4"
            >
              {visibleContinue.map((entry) => (
                <TvContinueCard
                  key={`tv-cont-${entry.title}`}
                  entry={entry}
                  onFocusContinue={onFocusContinue}
                  onResumeEntry={onResumeEntry}
                />
              ))}
            </div>
          </section>
        )}

        <TvHorizontalRail
          title="Trending Now"
          icon={trendIcon}
          items={visibleTrending}
          keyPrefix="tv-trend"
          onFocusItem={onFocusItem}
          onSelectItem={onSelectItem}
        />

        <TvHorizontalRail
          title="New & Airing Now"
          icon={airingIcon}
          items={visibleAiring}
          keyPrefix="tv-airing"
          onFocusItem={onFocusItem}
          onSelectItem={onSelectItem}
        />

        <TvHorizontalRail
          title="Critically Acclaimed"
          icon={topIcon}
          items={visibleTop}
          keyPrefix="tv-top"
          onFocusItem={onFocusItem}
          onSelectItem={onSelectItem}
        />

        <TvHorizontalRail
          title="Popular Anime"
          icon={animeIcon}
          items={visibleAnime}
          keyPrefix="tv-anime"
          onFocusItem={onFocusItem}
          onSelectItem={onSelectItem}
        />
      </>
    );
  }
);

export const TVModeOverlay: React.FC<TVModeOverlayProps> = ({
  open,
  suspended = false,
  includeWitAnime = true,
  user = null,
  authBusy = false,
  continueEntries,
  episodeAlerts,
  trendingItems,
  newAndAiringItems,
  animeItems,
  topRatedItems,
  favoritesSet,
  laterSet,
  watchingSet,
  libraryLookup,
  watchedMap,
  continueProgress,
  personalRatings,
  onRateTitle,
  onToggleFavorite,
  onToggleLater,
  onWatchEpisode,
  onResumeEntry,
  onPlayItem,
  onOpenTrailer,
  onSurpriseMe,
  onSignIn,
  onSignOut,
  onShowToast,
  onRegisterBackHandler,
  onClose,
}) => {
  const isVisible = open && !suspended;
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const accountBtnRef = useRef<HTMLButtonElement | null>(null);
  const accountModalCloseRef = useRef<HTMLButtonElement | null>(null);
  const accountModalActionRef = useRef<HTMLButtonElement | null>(null);
  const spotlightTimerRef = useRef<number | null>(null);
  const wasSuspendedRef = useRef(false);
  const wasAccountOpenRef = useRef(false);

  const [activeTab, setActiveTab] = useState<TVTab>('home');
  const [spotlight, setSpotlight] = useState<SpotlightTarget | null>(null);
  const [detailHistory, setDetailHistory] = useState<MediaItem[]>([]);
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  // Search state
  const [tvQuery, setTvQuery] = useState('');
  const [tvSearchType, setTvSearchType] = useState<'All' | MediaKind>('All');
  const [tvSearchResults, setTvSearchResults] = useState<MediaItem[]>([]);
  const [tvSearchLoading, setTvSearchLoading] = useState(false);
  const [showTvKeyboard, setShowTvKeyboard] = useState(true);

  // In-TV Title Detail / Episode Picker state
  const [seriesSeasons, setSeriesSeasons] = useState<TMDBSeason[]>([]);
  const [activeSeason, setActiveSeason] = useState<number>(1);
  const [seasonEpisodes, setSeasonEpisodes] = useState<TMDBEpisode[]>([]);
  const [animeEpisodeTotal, setAnimeEpisodeTotal] = useState<number>(0);
  const [animeRangeStart, setAnimeRangeStart] = useState<number>(1);
  const [detailRecs, setDetailRecs] = useState<MediaItem[]>([]);
  const [detailFranchiseTitle, setDetailFranchiseTitle] = useState<string>('');
  const [detailFranchiseParts, setDetailFranchiseParts] = useState<FranchisePart[]>([]);
  const [episodesLoading, setEpisodesLoading] = useState<boolean>(false);

  const currentDetail = detailHistory[detailHistory.length - 1] || null;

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

  // Debounce spotlight updates briefly so holding/tapping D-pad across cards runs at 60fps with zero hero thrash
  const scheduleSpotlight = useCallback((next: SpotlightTarget) => {
    if (spotlightTimerRef.current) {
      window.clearTimeout(spotlightTimerRef.current);
    }
    spotlightTimerRef.current = window.setTimeout(() => {
      spotlightTimerRef.current = null;
      setSpotlight(next);
    }, 75);
  }, []);

  useEffect(() => {
    return () => {
      if (spotlightTimerRef.current) window.clearTimeout(spotlightTimerRef.current);
    };
  }, []);

  const handleFocusMedia = useCallback(
    (item: MediaItem) => scheduleSpotlight({ kind: 'media', item }),
    [scheduleSpotlight]
  );

  const handleFocusContinue = useCallback(
    (entry: ContinueProgressEntry) => scheduleSpotlight({ kind: 'continue', entry }),
    [scheduleSpotlight]
  );

  const openTvDetail = useCallback((item: MediaItem) => {
    setDetailHistory((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.title === item.title && top.kind === item.kind) return prev;
      return [...prev, item];
    });
  }, []);

  const topContinue = continueEntries[0] || null;
  const topTrending = trendingItems[0] || topRatedItems[0] || animeItems[0] || null;

  const moviePool = useMemo(
    () =>
      dedupeMedia([
        ...trendingItems.filter((i) => i.kind === 'Film'),
        ...newAndAiringItems.filter((i) => i.kind === 'Film'),
        ...topRatedItems.filter((i) => i.kind === 'Film'),
      ]).slice(0, 24),
    [trendingItems, newAndAiringItems, topRatedItems]
  );

  const seriesPool = useMemo(
    () =>
      dedupeMedia([
        ...trendingItems.filter((i) => i.kind === 'Series'),
        ...newAndAiringItems.filter((i) => i.kind === 'Series'),
        ...topRatedItems.filter((i) => i.kind === 'Series'),
      ]).slice(0, 24),
    [trendingItems, newAndAiringItems, topRatedItems]
  );

  const animePool = useMemo(
    () => dedupeMedia(animeItems.filter((i) => !isAdultAnimeItem(i))).slice(0, 24),
    [animeItems]
  );

  const [tvTabNewUploads, setTvTabNewUploads] = useState<MediaItem[]>([]);

  useEffect(() => {
    if (!isVisible || (activeTab !== 'movies' && activeTab !== 'series' && activeTab !== 'anime')) {
      return;
    }
    const targetKind: MediaKind =
      activeTab === 'movies' ? 'Film' : activeTab === 'series' ? 'Series' : 'Anime';
    const warm = getCachedCategoryNewUploads(targetKind);
    if (warm?.length) {
      setTvTabNewUploads(warm.slice(0, 14));
      return;
    }
    const fallback = newAndAiringItems.filter((i) => i.kind === targetKind).slice(0, 14);
    setTvTabNewUploads(fallback);
    const controller = new AbortController();
    void fetchCategoryNewUploads(targetKind, controller.signal)
      .then((uploads) => {
        if (!controller.signal.aborted && uploads.length) {
          setTvTabNewUploads(uploads.slice(0, 14));
        }
      })
      .catch(() => {
        // keep warm airing fallback on error
      });
    return () => controller.abort();
  }, [isVisible, activeTab, newAndAiringItems]);

  const watchingLibraryItems = useMemo(() => {
    const out: MediaItem[] = [];
    for (const title of watchingSet) {
      const found = libraryLookup.get(title);
      if (found) out.push(found);
    }
    return dedupeMedia(out);
  }, [watchingSet, libraryLookup]);

  const laterLibraryItems = useMemo(() => {
    const out: MediaItem[] = [];
    for (const title of laterSet) {
      const found = libraryLookup.get(title);
      if (found) out.push(found);
    }
    return dedupeMedia(out);
  }, [laterSet, libraryLookup]);

  const favoriteLibraryItems = useMemo(() => {
    const out: MediaItem[] = [];
    for (const title of favoritesSet) {
      const found = libraryLookup.get(title);
      if (found) out.push(found);
    }
    return dedupeMedia(out);
  }, [favoritesSet, libraryLookup]);

  const effectiveSpotlight: SpotlightTarget | null = useMemo(() => {
    if (spotlight) return spotlight;
    if (topContinue) return { kind: 'continue', entry: topContinue };
    if (topTrending) return { kind: 'media', item: topTrending };
    return null;
  }, [spotlight, topContinue, topTrending]);

  // Register TV-internal Back navigation so D-pad Back steps cleanly inside TV Mode first
  useEffect(() => {
    if (!isVisible || !onRegisterBackHandler) return;
    onRegisterBackHandler(() => {
      if (accountModalOpen) {
        setAccountModalOpen(false);
        return true;
      }
      if (detailHistory.length > 0) {
        setDetailHistory((prev) => prev.slice(0, -1));
        return true;
      }
      if (activeTab !== 'home') {
        setActiveTab('home');
        return true;
      }
      return false;
    });
    return () => onRegisterBackHandler(null);
  }, [isVisible, onRegisterBackHandler, accountModalOpen, detailHistory.length, activeTab]);

  // Manage focus when opening/closing TV Account modal
  useEffect(() => {
    if (!isVisible) return;
    if (accountModalOpen) {
      wasAccountOpenRef.current = true;
      const raf = window.requestAnimationFrame(() => {
        const target = accountModalActionRef.current || accountModalCloseRef.current;
        target?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (wasAccountOpenRef.current) {
      wasAccountOpenRef.current = false;
      const raf = window.requestAnimationFrame(() => {
        accountBtnRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [isVisible, accountModalOpen]);

  // Lock body scroll & focus primary TV anchor cleanly when opening, returning from player, switching tabs, or opening/closing detail
  useEffect(() => {
    if (!isVisible) {
      if (open && suspended) wasSuspendedRef.current = true;
      return;
    }
    const returningFromPlayer = wasSuspendedRef.current;
    wasSuspendedRef.current = false;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.setAttribute('data-input-mode', 'keyboard');

    const raf = window.requestAnimationFrame(() => {
      const root = overlayRef.current;
      if (!root) return;
      if (!returningFromPlayer) {
        root.scrollTo({ top: 0, behavior: 'auto' });
      }
      const initial =
        root.querySelector<HTMLElement>('[data-tv-initial="true"]') ||
        root.querySelector<HTMLElement>('[aria-current="page"]') ||
        root.querySelector<HTMLElement>('button:not(:disabled)');
      initial?.focus({ preventScroll: true });
    });

    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
    };
  }, [isVisible, open, suspended, currentDetail?.title, activeTab]);

  // Hydrate TV Title Detail episodes & recommendations
  useEffect(() => {
    if (!open || !currentDetail) return;
    const controller = new AbortController();

    setSeriesSeasons([]);
    setSeasonEpisodes([]);
    setAnimeEpisodeTotal(0);
    setAnimeRangeStart(1);
    setDetailRecs([]);
    setDetailFranchiseTitle('');
    setDetailFranchiseParts([]);
    setEpisodesLoading(currentDetail.kind !== 'Film' && !(currentDetail.kind === 'Anime' && currentDetail.format === 'MOVIE'));

    const savedProgress = continueProgress[currentDetail.title];
    const initialSeason = Math.max(1, Number(savedProgress?.season) || 1);
    setActiveSeason(initialSeason);

    void fetchDetailExtras(currentDetail, controller.signal)
      .then((extras) => {
        if (!controller.signal.aborted) {
          setDetailRecs(extras.recommendations.slice(0, 12));
          setDetailFranchiseTitle(extras.franchiseTitle || '');
          setDetailFranchiseParts(extras.franchiseParts || []);
        }
      })
      .catch(() => {
        // ignore secondary recommendation errors
      });

    if (currentDetail.kind === 'Series' && /^\d+$/.test(String(currentDetail.apiId || currentDetail.id || ''))) {
      const seriesId = String(currentDetail.apiId || currentDetail.id);
      void fetchTMDBSeasons(seriesId, controller.signal)
        .then(async (seasons) => {
          if (controller.signal.aborted) return;
          setSeriesSeasons(seasons);
          const resolvedSeason =
            seasons.find((s) => s.season_number === initialSeason)?.season_number ||
            seasons[0]?.season_number ||
            1;
          setActiveSeason(resolvedSeason);
          const eps = await fetchTMDBSeasonEpisodes(seriesId, resolvedSeason, controller.signal);
          if (!controller.signal.aborted) {
            setSeasonEpisodes(eps);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSeriesSeasons([]);
            setSeasonEpisodes([]);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setEpisodesLoading(false);
        });
    } else if (
      currentDetail.kind === 'Anime' &&
      currentDetail.format !== 'MOVIE' &&
      (/^\d+$/.test(String(currentDetail.anilistId || currentDetail.id || '')) ||
        Boolean(currentDetail.witanimeSlug || currentDetail.source === 'WitAnime'))
    ) {
      const aniId = String(currentDetail.anilistId || (currentDetail.source === 'AniList' ? currentDetail.id : '') || '');
      const slug = String(currentDetail.witanimeSlug || (currentDetail.source === 'WitAnime' ? currentDetail.id : '') || '');
      const fallbackCount = Math.max(0, Number(currentDetail.episodes) || 0);
      void fetchAnimeReleasedCount(aniId, controller.signal, slug)
        .then((released) => {
          if (controller.signal.aborted) return;
          const count = Math.max(released, fallbackCount > 0 && released === 0 ? fallbackCount : 0);
          setAnimeEpisodeTotal(count);
          const curEp = Math.max(1, Number(savedProgress?.episode) || 1);
          const chunkStart = Math.floor((curEp - 1) / ANIME_EP_CHUNK) * ANIME_EP_CHUNK + 1;
          setAnimeRangeStart(Math.min(Math.max(1, count), chunkStart));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setAnimeEpisodeTotal(fallbackCount);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setEpisodesLoading(false);
        });
    } else {
      setEpisodesLoading(false);
    }

    return () => controller.abort();
  }, [open, currentDetail, continueProgress]);

  // Switch series season inside TV detail view
  const handleSelectSeriesSeason = (seasonNumber: number) => {
    if (!currentDetail || currentDetail.kind !== 'Series') return;
    const seriesId = String(currentDetail.apiId || currentDetail.id || '');
    if (!/^\d+$/.test(seriesId)) return;
    setActiveSeason(seasonNumber);
    setEpisodesLoading(true);
    void fetchTMDBSeasonEpisodes(seriesId, seasonNumber)
      .then((eps) => setSeasonEpisodes(eps))
      .catch(() => setSeasonEpisodes([]))
      .finally(() => setEpisodesLoading(false));
  };

  // Live debounced search inside TV Mode
  useEffect(() => {
    if (!isVisible || activeTab !== 'search') return;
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
        const { items } = await searchCatalog(q, tvSearchType, controller.signal, {
          includeWitAnime,
        });
        if (!controller.signal.aborted) {
          setTvSearchResults(items.slice(0, 24));
        }
      } catch {
        if (!controller.signal.aborted) {
          setTvSearchResults([]);
        }
      } finally {
        if (!controller.signal.aborted) setTvSearchLoading(false);
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isVisible, activeTab, tvQuery, tvSearchType, includeWitAnime]);

  if (!open) return null;

  const handleOpenSpotlightDetail = () => {
    if (!effectiveSpotlight) return;
    if (effectiveSpotlight.kind === 'media') {
      openTvDetail(effectiveSpotlight.item);
      return;
    }
    const e = effectiveSpotlight.entry;
    const matched = libraryLookup.get(e.title);
    if (matched) {
      openTvDetail(matched);
      return;
    }
    openTvDetail({
      id: e.id || e.apiId || e.anilistId || e.witanimeSlug || e.title,
      apiId: e.apiId,
      anilistId: e.anilistId,
      malId: e.malId,
      witanimeSlug: e.witanimeSlug,
      witanimeUrl: e.witanimeUrl,
      format: e.format,
      title: e.title,
      kind: e.kind,
      rating: e.rating || '',
      poster: e.poster || '',
      backdrop: e.backdrop || e.poster || '',
      overview: e.overview || '',
      year: e.year || '',
      genres: e.genres || [],
      originLanguage: e.originLanguage || '',
      episodes: e.episodes || undefined,
      source: e.source || 'TMDB',
    });
  };

  const activeBackdropSource = currentDetail
    ? currentDetail.backdrop || currentDetail.poster || ''
    : effectiveSpotlight?.kind === 'continue'
      ? effectiveSpotlight.entry.backdrop || effectiveSpotlight.entry.poster
      : effectiveSpotlight?.item.backdrop || effectiveSpotlight?.item.poster || '';

  const spotlightBackdrop = trustedArtworkUrl(activeBackdropSource);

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

  const renderPosterGrid = (items: MediaItem[], emptyMessage: string, keyPrefix = 'grid') => {
    if (!items.length) {
      return (
        <div className="rounded-xl border border-white/[0.08] bg-[#101016] px-6 py-10 text-center">
          <p className="text-base text-[#b5afb2]">{emptyMessage}</p>
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 xl:gap-5 p-3 -m-3">
        {items.map((item) => (
          <TvPosterCard
            key={`${keyPrefix}:${item.kind}:${item.apiId || item.anilistId || item.id || item.title}`}
            item={item}
            railCard={false}
            onFocusItem={handleFocusMedia}
            onSelectItem={openTvDetail}
          />
        ))}
      </div>
    );
  };

  const renderDetailView = (item: MediaItem) => {
    const isMovie = item.kind === 'Film' || (item.kind === 'Anime' && item.format === 'MOVIE');
    const isFav = favoritesSet.has(item.title);
    const isLater = laterSet.has(item.title);
    const savedProgress = continueProgress[item.title];
    const resumeSeason = Math.max(1, Number(savedProgress?.season) || 1);
    const resumeEpisode = Math.max(1, Number(savedProgress?.episode) || 1);
    const watchIdentity = episodeWatchIdentity(item);
    const watchedForShow = watchedMap[watchIdentity] || {};
    const detailPoster = trustedArtworkUrl(item.poster) || trustedArtworkUrl(item.backdrop);

    const primaryPlayLabel = isMovie
      ? savedProgress && savedProgress.watchedSeconds > 10
        ? `Resume (${formatPlaybackTime(savedProgress.watchedSeconds)})`
        : 'Play Movie'
      : savedProgress
        ? item.kind === 'Series'
          ? `Resume S${resumeSeason} · E${resumeEpisode}`
          : `Resume Ep ${resumeEpisode}`
        : item.kind === 'Series'
          ? 'Play S1 · E1'
          : 'Play Ep 1';

    const detailMeta = [
      item.kind === 'Film' ? 'Movie' : item.kind,
      item.year,
      item.format && item.kind === 'Anime' ? item.format : '',
      item.episodes ? `${item.episodes} eps` : '',
      item.genres?.slice(0, 3).join(' · '),
    ].filter(Boolean);

    const cleanOverview = (item.overview || 'No synopsis available for this title.')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const animeChunks: Array<{ start: number; end: number }> = [];
    if (item.kind === 'Anime' && !isMovie && animeEpisodeTotal > 0) {
      for (let start = 1; start <= animeEpisodeTotal; start += ANIME_EP_CHUNK) {
        animeChunks.push({
          start,
          end: Math.min(animeEpisodeTotal, start + ANIME_EP_CHUNK - 1),
        });
      }
    }
    const visibleAnimeEpCount =
      animeEpisodeTotal > 0
        ? Math.max(0, Math.min(animeEpisodeTotal, animeRangeStart + ANIME_EP_CHUNK - 1) - animeRangeStart + 1)
        : 0;

    return (
      <div className="space-y-8">
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setDetailHistory((prev) => prev.slice(0, -1))}
            className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-white/[0.14] bg-[#121219] px-4 text-sm xl:text-base font-semibold text-white hover:border-[#fb7185] transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
            <span>Back</span>
          </button>

          <span className="text-xs sm:text-sm text-[#9e989a]">
            Press Back / Esc on your remote to return
          </span>
        </div>

        {/* 10-foot Hero Detail Header (solid layered vignette without GPU blur stall) */}
        <section className="relative overflow-hidden flex flex-col lg:flex-row gap-7 rounded-2xl border border-white/[0.12] bg-[#0b0b11] p-6 sm:p-8 xl:p-10 shadow-[0_24px_60px_rgba(0,0,0,0.65)]">
          {spotlightBackdrop && (
            <div className="pointer-events-none absolute inset-y-0 right-0 w-full lg:w-[68%] overflow-hidden">
              <img
                src={spotlightBackdrop}
                alt=""
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-center opacity-50"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(90deg, #0b0b11 0%, rgba(11,11,17,0.92) 34%, rgba(11,11,17,0.52) 72%, rgba(11,11,17,0.82) 100%), linear-gradient(180deg, rgba(11,11,17,0.25) 0%, rgba(11,11,17,0.9) 100%)',
                }}
              />
            </div>
          )}

          {detailPoster && (
            <div className="relative z-10 w-[150px] sm:w-[180px] xl:w-[210px] shrink-0 overflow-hidden rounded-xl border border-white/[0.14] bg-[#171720] self-start shadow-2xl">
              <img
                src={detailPoster}
                alt={item.title}
                decoding="async"
                referrerPolicy="no-referrer"
                className="aspect-[2/3] w-full object-cover"
              />
            </div>
          )}

          <div className="relative z-10 min-w-0 flex-1 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm xl:text-base font-medium text-[#d4ced0] tabular-nums">
                {detailMeta.map((part, idx) => (
                  <React.Fragment key={`${part}-${idx}`}>
                    {idx > 0 && <span aria-hidden="true" className="text-white/30">·</span>}
                    <span className={idx === 0 ? 'font-semibold text-[#fb7185]' : undefined}>{part}</span>
                  </React.Fragment>
                ))}
                {item.rating && (
                  <>
                    <span aria-hidden="true" className="text-white/30">·</span>
                    <span className="inline-flex items-center gap-1 font-bold text-white">
                      <Star className="h-4 w-4 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                      {item.rating}
                    </span>
                  </>
                )}
              </div>

              <h1 className="font-display text-3xl sm:text-4xl xl:text-5xl font-extrabold tracking-tight text-white [text-wrap:balance]">
                {item.title}
              </h1>

              <p className="text-sm sm:text-base xl:text-lg leading-relaxed text-[#c5bfc2] max-w-[70ch] line-clamp-4">
                {cleanOverview}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                data-tv-initial="true"
                onClick={() => {
                  if (savedProgress) {
                    onResumeEntry(savedProgress);
                  } else {
                    onPlayItem(item);
                  }
                }}
                className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2.5 rounded-xl bg-[#e11d48] hover:bg-[#be123c] px-7 text-base xl:text-lg font-bold text-white shadow-[0_10px_24px_rgba(225,29,72,0.4)] transition-colors cursor-pointer"
              >
                <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                <span>{primaryPlayLabel}</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite(item)}
                aria-pressed={isFav}
                className={`inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-xl border px-5 text-base font-semibold transition-colors cursor-pointer ${
                  isFav
                    ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                    : 'border-white/15 bg-white/[0.06] text-[#e4dfe0] hover:bg-white/[0.12] hover:text-white'
                }`}
              >
                <Heart className={`h-5 w-5 ${isFav ? 'fill-[#fb7185] text-[#fb7185]' : ''}`} aria-hidden="true" />
                <span>{isFav ? 'Favorited' : 'Favorite'}</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleLater(item)}
                aria-pressed={isLater}
                className={`inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-xl border px-5 text-base font-semibold transition-colors cursor-pointer ${
                  isLater
                    ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                    : 'border-white/15 bg-white/[0.06] text-[#e4dfe0] hover:bg-white/[0.12] hover:text-white'
                }`}
              >
                <Bookmark className={`h-5 w-5 ${isLater ? 'fill-[#fb7185] text-[#fb7185]' : ''}`} aria-hidden="true" />
                <span>{isLater ? 'In Watch Later' : 'Watch Later'}</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenTrailer(item)}
                className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-5 text-base font-semibold text-[#e4dfe0] hover:bg-white/[0.12] hover:text-white transition-colors cursor-pointer"
              >
                <PlayCircle className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
                <span>Trailer</span>
              </button>

              {onRateTitle && (
                <div className="flex items-center gap-2">
                  {(
                    [
                      { id: 'love', label: 'Love', Icon: Heart },
                      { id: 'like', label: 'Like', Icon: ThumbsUp },
                      { id: 'dislike', label: 'Pass', Icon: ThumbsDown },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = personalRatings?.[item.title] === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onRateTitle(item, active ? null : id)}
                        className={`inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'border-[#e11d48] bg-[#e11d48]/25 text-white'
                            : 'border-white/15 bg-white/[0.06] text-[#d4ced0] hover:bg-white/[0.12] hover:text-white'
                        }`}
                      >
                        <Icon className={`h-4 w-4 ${active && id === 'love' ? 'fill-current text-[#fb7185]' : ''}`} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Series Season & Episode Selector */}
        {item.kind === 'Series' && (
          <section aria-label="Seasons and episodes" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl xl:text-2xl font-bold text-white">Episodes</h2>
              {seriesSeasons.length > 0 && (
                <div data-tv-rail="true" className="flex max-w-full items-center gap-2 overflow-x-auto no-scrollbar py-2.5 px-2 -mx-2">
                  {seriesSeasons.map((s) => {
                    const active = activeSeason === s.season_number;
                    return (
                      <button
                        key={s.season_number}
                        type="button"
                        onClick={() => handleSelectSeriesSeason(s.season_number)}
                        className={`min-h-[44px] rounded-xl px-4 text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#e11d48] text-white'
                            : 'border border-white/15 bg-[#121219] text-[#c5bfc2] hover:text-white'
                        }`}
                      >
                        Season {s.season_number}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {episodesLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {Array.from({ length: 4 }, (_, i) => (
                  <div key={i} className="aspect-[16/10] rounded-xl skeleton-shimmer" />
                ))}
              </div>
            ) : seasonEpisodes.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-2 -m-2">
                {seasonEpisodes.map((ep) => {
                  const still = ep.still_path ? `https://image.tmdb.org/t/p/w500${ep.still_path}` : detailPoster;
                  const watched = Boolean(watchedForShow[episodeWatchEntryKey(activeSeason, ep.episode_number)]);
                  const isResumeEp =
                    savedProgress &&
                    Number(savedProgress.season) === activeSeason &&
                    Number(savedProgress.episode) === ep.episode_number;
                  return (
                    <button
                      key={ep.episode_number}
                      type="button"
                      data-spatial-card="true"
                      onClick={() => onWatchEpisode(item, activeSeason, ep.episode_number)}
                      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer ${
                        isResumeEp
                          ? 'border-[#e11d48] bg-[#191119]'
                          : 'border-white/[0.1] bg-[#111118] hover:border-white/35'
                      }`}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-[#181822]">
                        {still && (
                          <img
                            src={still}
                            alt={ep.name || `Episode ${ep.episode_number}`}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        )}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#08080c] via-transparent to-transparent opacity-80" />
                        <div className="absolute bottom-2 left-3 right-3 flex items-center justify-between gap-2 text-xs font-bold text-white tabular-nums">
                          <span className="text-[#fb7185]">Episode {ep.episode_number}</span>
                          {watched && (
                            <span className="inline-flex items-center gap-1 text-[#86efac]">
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Watched
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="p-3 space-y-1">
                        <p className="line-clamp-1 text-sm font-bold text-white group-hover:text-[#fb7185] group-focus:text-[#fb7185]">
                          {ep.name || `Episode ${ep.episode_number}`}
                        </p>
                        {ep.air_date && (
                          <p className="text-xs text-[#8e888a] tabular-nums">{ep.air_date}</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[#9e989a]">Press Play above to launch Episode 1.</p>
            )}
          </section>
        )}

        {/* Anime Episode Selector */}
        {item.kind === 'Anime' && !isMovie && (
          <section aria-label="Anime episodes" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl xl:text-2xl font-bold text-white">
                Episodes {animeEpisodeTotal > 0 ? `(${animeEpisodeTotal})` : ''}
              </h2>

              {animeChunks.length > 1 && (
                <div data-tv-rail="true" className="flex max-w-full items-center gap-2 overflow-x-auto no-scrollbar py-2.5 px-2 -mx-2">
                  {animeChunks.map((chunk) => {
                    const active = animeRangeStart === chunk.start;
                    return (
                      <button
                        key={chunk.start}
                        type="button"
                        onClick={() => setAnimeRangeStart(chunk.start)}
                        className={`min-h-[42px] rounded-xl px-3.5 text-xs sm:text-sm font-semibold whitespace-nowrap tabular-nums transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#e11d48] text-white'
                            : 'border border-white/15 bg-[#121219] text-[#c5bfc2] hover:text-white'
                        }`}
                      >
                        {chunk.start}–{chunk.end}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {episodesLoading ? (
              <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-3">
                {Array.from({ length: 12 }, (_, i) => (
                  <div key={i} className="h-14 rounded-xl skeleton-shimmer" />
                ))}
              </div>
            ) : visibleAnimeEpCount > 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-8 xl:grid-cols-10 gap-3 p-2 -m-2">
                {Array.from({ length: visibleAnimeEpCount }, (_, idx) => {
                  const epNum = animeRangeStart + idx;
                  const watched = Boolean(watchedForShow[episodeWatchEntryKey(1, epNum)]);
                  const isCurrent = savedProgress && Number(savedProgress.episode) === epNum;
                  return (
                    <button
                      key={epNum}
                      type="button"
                      onClick={() => onWatchEpisode(item, 1, epNum)}
                      className={`flex min-h-[54px] flex-col items-center justify-center rounded-xl border px-2 py-2 text-sm font-bold tabular-nums transition-transform hover:-translate-y-0.5 cursor-pointer ${
                        isCurrent
                          ? 'border-[#e11d48] bg-[#e11d48] text-white'
                          : watched
                            ? 'border-[#86efac]/35 bg-[#111c16] text-[#bbf7d0]'
                            : 'border-white/[0.12] bg-[#12121a] text-white hover:border-white/40'
                      }`}
                    >
                      <span>Ep {epNum}</span>
                      {watched && !isCurrent && (
                        <span className="text-[10px] font-medium text-[#86efac]">Watched</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[#9e989a]">Press Play Ep 1 above to start watching.</p>
            )}
          </section>
        )}

        {detailFranchiseParts.length > 0 && (
          <TvHorizontalRail
            title={detailFranchiseTitle || 'Part of the Saga'}
            icon={<Layers className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
            items={detailFranchiseParts.map((part) => part.item)}
            keyPrefix="tv-saga"
            onFocusItem={handleFocusMedia}
            onSelectItem={openTvDetail}
          />
        )}

        {detailRecs.length > 0 && (
          <TvHorizontalRail
            title="More Like This"
            icon={<Sparkles className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
            items={detailRecs}
            keyPrefix="tv-rec"
            onFocusItem={handleFocusMedia}
            onSelectItem={openTvDetail}
          />
        )}
      </div>
    );
  };

  const firstName = user?.displayName?.trim().split(/\s+/)[0] || 'Account';

  return (
    <div
      ref={overlayRef}
      data-tv-root="true"
      hidden={!isVisible}
      role={isVisible ? 'dialog' : undefined}
      aria-modal={isVisible ? 'true' : undefined}
      aria-hidden={!isVisible || undefined}
      aria-label="TV Mode 10-foot cinema interface"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#070709] text-white"
    >
      {/* Lightweight Ambient Cinema Backdrop (NO GPU blur-xl filter, NO element remount) */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {spotlightBackdrop && (
          <img
            src={spotlightBackdrop}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover opacity-22"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 65% 20%, rgba(225,29,72,0.14), transparent 58%), linear-gradient(90deg, rgba(7,7,9,0.97) 0%, rgba(7,7,9,0.86) 46%, rgba(7,7,9,0.68) 100%), linear-gradient(180deg, rgba(7,7,9,0.85) 0%, rgba(7,7,9,0.6) 35%, rgba(7,7,9,0.96) 76%, #070709 100%)',
          }}
        />
      </div>

      <div className="relative z-10 mx-auto flex min-h-full max-w-[1680px] flex-col justify-between px-6 py-5 sm:px-10 sm:py-7 xl:px-14 xl:py-8">
        {/* Top 10-Foot Header & Category Rail */}
        <header className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2.5 lg:gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="grid h-9 w-9 xl:h-10 xl:w-10 place-items-center rounded-xl border border-[#e11d48]/45 bg-[#e11d48]/18 text-[#fb7185]">
              <Tv className="h-4 w-4 xl:h-5 xl:w-5" aria-hidden="true" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display text-lg lg:text-xl xl:text-2xl font-extrabold tracking-[0.14em] text-white whitespace-nowrap">
                DIYNOSK
              </span>
              <span className="text-[11px] xl:text-xs font-bold uppercase tracking-[0.16em] text-[#fb7185] whitespace-nowrap">
                TV
              </span>
            </div>
          </div>

          <nav
            aria-label="TV sections"
            data-tv-rail="true"
            className="flex max-w-full items-center gap-1.5 overflow-x-auto no-scrollbar rounded-xl border border-white/[0.1] bg-[#0e0e14]/95 px-2.5 py-2"
          >
            {navTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id && !currentDetail;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setDetailHistory([]);
                    setActiveTab(tab.id);
                    if (tab.id === 'search') {
                      window.setTimeout(() => searchInputRef.current?.focus(), 60);
                    }
                  }}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex min-h-[42px] xl:min-h-[44px] items-center gap-1.5 xl:gap-2 rounded-lg px-2.5 lg:px-3 xl:px-4 text-xs lg:text-sm xl:text-base font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.35)]'
                      : 'text-[#b5afb2] hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <TvClock active={isVisible} />

            {onSignIn && (
              <button
                ref={accountBtnRef}
                type="button"
                onClick={() => setAccountModalOpen(true)}
                aria-label={user ? `Cloud account ${firstName}` : 'Sign in for cloud sync'}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border px-3 xl:px-3.5 text-xs lg:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  user
                    ? 'border-[#e11d48]/45 bg-[#171117] text-white hover:border-[#fb7185]'
                    : 'border-white/[0.14] bg-[#14141c] text-[#e4dfe0] hover:border-[#fb7185]/70 hover:text-white'
                }`}
              >
                {user?.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-5 w-5 rounded-full object-cover"
                  />
                ) : user ? (
                  <UserIcon className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                ) : (
                  <LogIn className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                )}
                <span className="hidden md:inline">{user ? firstName : 'Sign In'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const picked = onSurpriseMe();
                if (picked) {
                  setActiveTab('home');
                  setDetailHistory([picked]);
                }
              }}
              aria-label="Surprise Me with a random title"
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/[0.14] bg-[#14141c] px-3 xl:px-3.5 text-xs lg:text-sm font-semibold text-[#e4dfe0] hover:border-[#fb7185]/70 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Shuffle className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
              <span className="hidden xl:inline">Surprise Me</span>
              <span className="hidden md:inline xl:hidden">Surprise</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Exit TV Mode to standard view"
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/[0.14] bg-[#14141c] px-3 xl:px-3.5 text-xs lg:text-sm font-medium text-[#e4dfe0] hover:border-white/40 hover:bg-[#1f1f2a] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className="hidden sm:inline">Exit TV</span>
              <X className="h-4 w-4 text-[#a8a2a6]" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Main 10-Foot Body */}
        <main className="flex-1 py-6 xl:py-8 space-y-9">
          {currentDetail ? (
            renderDetailView(currentDetail)
          ) : (
            <>
              {activeTab === 'home' && (
                <>
                  {/* Cinema Split-Bleed Spotlight Stage (smooth linear vignette, zero backdrop-blur stall) */}
                  <section
                    aria-label="Focused title preview"
                    className="relative overflow-hidden flex min-h-[260px] xl:min-h-[300px] flex-col lg:flex-row lg:items-end justify-between gap-6 rounded-2xl border border-white/[0.12] bg-[#0b0b11] p-6 sm:p-8 xl:p-10 shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
                  >
                    {spotlightBackdrop && (
                      <div className="pointer-events-none absolute inset-y-0 right-0 w-full lg:w-[66%] overflow-hidden">
                        <img
                          src={spotlightBackdrop}
                          alt=""
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover object-center opacity-75"
                        />
                        <div
                          className="absolute inset-0"
                          style={{
                            background:
                              'radial-gradient(ellipse at 72% 30%, rgba(225,29,72,0.14), transparent 55%), linear-gradient(90deg, #0b0b11 0%, rgba(11,11,17,0.94) 28%, rgba(11,11,17,0.42) 72%, rgba(11,11,17,0.72) 100%), linear-gradient(180deg, rgba(11,11,17,0.12) 0%, rgba(11,11,17,0.88) 100%)',
                          }}
                        />
                      </div>
                    )}

                    <div className="relative z-10 max-w-[700px] space-y-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm xl:text-base font-semibold text-[#fb7185] tabular-nums">
                        {spotlightMetaParts.map((part, i) => (
                          <React.Fragment key={`${part}-${i}`}>
                            {i > 0 && <span aria-hidden="true" className="text-white/30">·</span>}
                            <span className={i === 0 ? 'text-[#fb7185]' : 'text-[#e4dfe0]'}>{part}</span>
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

                      <h1 className="font-display text-3xl sm:text-4xl xl:text-5xl font-extrabold tracking-tight text-white [text-wrap:balance] line-clamp-2 drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)]">
                        {spotlightTitle}
                      </h1>

                      <p className="text-sm sm:text-base xl:text-lg text-[#d4ced0] line-clamp-2 max-w-[58ch] drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">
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
                      <div className="relative z-10 flex flex-wrap items-center gap-3 shrink-0">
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
                          className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2.5 rounded-xl bg-[#e11d48] px-7 text-base xl:text-lg font-bold text-white shadow-[0_10px_28px_rgba(225,29,72,0.42)] hover:bg-[#be123c] transition-colors cursor-pointer"
                        >
                          <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                          <span>{effectiveSpotlight.kind === 'continue' ? 'Resume Now' : 'Play Now'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleOpenSpotlightDetail}
                          className="inline-flex min-h-[52px] xl:min-h-[56px] items-center gap-2 rounded-xl border border-white/20 bg-[#14141d]/95 px-6 text-base xl:text-lg font-semibold text-white hover:border-white/45 hover:bg-[#1e1e2b] transition-colors cursor-pointer"
                        >
                          <Info className="h-5 w-5 text-[#d4ced0]" aria-hidden="true" />
                          <span>Episodes &amp; Details</span>
                        </button>
                      </div>
                    )}
                  </section>

                  <TvHomeRails
                    episodeAlerts={episodeAlerts}
                    continueEntries={continueEntries}
                    trendingItems={trendingItems}
                    newAndAiringItems={newAndAiringItems}
                    topRatedItems={topRatedItems}
                    animePool={animePool}
                    onFocusItem={handleFocusMedia}
                    onFocusContinue={handleFocusContinue}
                    onSelectItem={openTvDetail}
                    onWatchEpisode={onWatchEpisode}
                    onResumeEntry={onResumeEntry}
                  />
                </>
              )}

              {activeTab === 'movies' && (
                <section aria-label="Movies catalog" className="space-y-8">
                  {tvTabNewUploads.length > 0 && (
                    <TvHorizontalRail
                      title="New Uploads"
                      icon={<Film className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                      items={tvTabNewUploads}
                      keyPrefix="tv-new-movies"
                      onFocusItem={handleFocusMedia}
                      onSelectItem={openTvDetail}
                    />
                  )}
                  <div className="space-y-5">
                    <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Trending &amp; Top Movies</h1>
                    {renderPosterGrid(moviePool, 'Movies are still loading…', 'tv-movies')}
                  </div>
                </section>
              )}

              {activeTab === 'series' && (
                <section aria-label="Series catalog" className="space-y-8">
                  {tvTabNewUploads.length > 0 && (
                    <TvHorizontalRail
                      title="New Uploads"
                      icon={<Tv className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                      items={tvTabNewUploads}
                      keyPrefix="tv-new-series"
                      onFocusItem={handleFocusMedia}
                      onSelectItem={openTvDetail}
                    />
                  )}
                  <div className="space-y-5">
                    <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Trending &amp; Top Series</h1>
                    {renderPosterGrid(seriesPool, 'Series are still loading…', 'tv-series')}
                  </div>
                </section>
              )}

              {activeTab === 'anime' && (
                <section aria-label="Anime catalog" className="space-y-8">
                  {tvTabNewUploads.length > 0 && (
                    <TvHorizontalRail
                      title="New Uploads"
                      icon={<Sparkles className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                      items={tvTabNewUploads}
                      keyPrefix="tv-new-anime"
                      onFocusItem={handleFocusMedia}
                      onSelectItem={openTvDetail}
                    />
                  )}
                  <div className="space-y-5">
                    <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Popular &amp; Airing Anime</h1>
                    {renderPosterGrid(animePool, 'Anime titles are still loading…', 'tv-anime-grid')}
                  </div>
                </section>
              )}

              {activeTab === 'library' && (
                <section aria-label="Your library" className="space-y-8">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">My TV Library</h1>
                    {user && onSignIn && (
                      <button
                        type="button"
                        onClick={() => setAccountModalOpen(true)}
                        className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#e11d48]/40 bg-[#171117] px-4 text-sm font-semibold text-white hover:border-[#fb7185] transition-colors cursor-pointer"
                      >
                        <Cloud className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                        <span>Synced as {firstName}</span>
                      </button>
                    )}
                  </div>

                  {!user && onSignIn && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[#e11d48]/35 bg-[#120e15] px-6 py-5">
                      <div className="space-y-1">
                        <h2 className="font-display text-lg font-bold text-white">Sign in to sync across devices</h2>
                        <p className="text-sm text-[#b5afb2]">
                          Save your Watch Later, Favorites, and Continue Watching progress across your TV, phone, and computer.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={() => onSignIn()}
                        className="inline-flex min-h-[48px] shrink-0 items-center gap-2.5 rounded-xl bg-[#e11d48] px-6 text-sm font-bold text-white hover:bg-[#be123c] disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        <LogIn className="h-4 w-4" aria-hidden="true" />
                        <span>{authBusy ? 'Signing in…' : 'Sign in with Google'}</span>
                      </button>
                    </div>
                  )}

                  {watchingLibraryItems.length === 0 &&
                  laterLibraryItems.length === 0 &&
                  favoriteLibraryItems.length === 0 ? (
                    <div className="rounded-xl border border-white/[0.08] bg-[#101016] px-6 py-12 text-center">
                      <p className="text-base text-[#b5afb2]">
                        No saved titles yet. Open any movie, series, or anime to add it to your library.
                      </p>
                    </div>
                  ) : (
                    <>
                      <TvHorizontalRail
                        title="Watching Now"
                        icon={<History className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                        items={watchingLibraryItems}
                        keyPrefix="tv-lib-watch"
                        onFocusItem={handleFocusMedia}
                        onSelectItem={openTvDetail}
                      />
                      <TvHorizontalRail
                        title="Watch Later"
                        icon={<Bookmark className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                        items={laterLibraryItems}
                        keyPrefix="tv-lib-later"
                        onFocusItem={handleFocusMedia}
                        onSelectItem={openTvDetail}
                      />
                      <TvHorizontalRail
                        title="Favorites"
                        icon={<Heart className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />}
                        items={favoriteLibraryItems}
                        keyPrefix="tv-lib-fav"
                        onFocusItem={handleFocusMedia}
                        onSelectItem={openTvDetail}
                      />
                    </>
                  )}
                </section>
              )}

              {activeTab === 'search' && (
                <section aria-label="TV Search" className="space-y-6">
                  <div className="flex flex-col md:flex-row md:items-center gap-3">
                    <div
                      className={`search-shell flex h-14 flex-1 items-center gap-3 rounded-xl border px-4 transition-colors ${
                        tvVoiceListening
                          ? 'border-[#e11d48] bg-[#16121b]'
                          : 'border-white/[0.15] bg-[#12121a]'
                      }`}
                    >
                      <Search className="h-5 w-5 shrink-0 text-[#fb7185]" aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        data-tv-initial="true"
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
                        onClick={() => setShowTvKeyboard((v) => !v)}
                        aria-pressed={showTvKeyboard}
                        aria-label={showTvKeyboard ? 'Hide on-screen keyboard' : 'Show on-screen keyboard'}
                        title={showTvKeyboard ? 'Hide on-screen keyboard' : 'Show on-screen keyboard'}
                        className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg transition-colors cursor-pointer ${
                          showTvKeyboard
                            ? 'bg-white/14 text-white'
                            : 'text-[#a8a2a5] hover:bg-white/[0.08] hover:text-white'
                        }`}
                      >
                        <Keyboard className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={toggleTvVoice}
                        aria-pressed={tvVoiceListening}
                        aria-label={tvVoiceListening ? 'Stop voice search' : 'Search by voice'}
                        title={tvVoiceListening ? 'Stop listening' : 'Voice search'}
                        className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg transition-colors cursor-pointer ${
                          tvVoiceListening
                            ? 'bg-[#e11d48] text-white'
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
                          className="grid h-10 w-10 place-items-center rounded-lg text-[#a8a2a5] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                        >
                          <X className="h-5 w-5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1 rounded-xl border border-white/[0.1] bg-[#101016] p-1">
                      {(['All', 'Film', 'Series', 'Anime'] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => setTvSearchType(kind)}
                          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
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

                  {showTvKeyboard && (
                    <div
                      role="group"
                      aria-label="On-screen TV keyboard"
                      className="mx-auto w-full max-w-[920px] rounded-2xl border border-white/[0.1] bg-[#0f0f15] p-4 space-y-2.5"
                    >
                      {TV_KEYBOARD_ROWS.map((row, rowIdx) => (
                        <div key={rowIdx} className="flex flex-wrap items-center justify-center gap-2">
                          {row.map((ch) => (
                            <button
                              key={ch}
                              type="button"
                              onClick={() => setTvQuery((prev) => `${prev}${ch.toLowerCase()}`)}
                              className="min-h-[46px] min-w-[44px] flex-1 max-w-[68px] rounded-xl border border-white/[0.1] bg-[#16161f] text-sm sm:text-base font-bold text-white hover:border-[#fb7185] hover:bg-[#211922] transition-colors cursor-pointer"
                            >
                              {ch}
                            </button>
                          ))}
                          {rowIdx === TV_KEYBOARD_ROWS.length - 1 && (
                            <>
                              <button
                                type="button"
                                onClick={() => setTvQuery((prev) => `${prev} `)}
                                className="min-h-[46px] px-5 rounded-xl border border-white/[0.1] bg-[#16161f] text-sm font-semibold text-[#e4dfe0] hover:border-[#fb7185] hover:text-white transition-colors cursor-pointer"
                              >
                                Space
                              </button>
                              <button
                                type="button"
                                aria-label="Backspace"
                                onClick={() => setTvQuery((prev) => prev.slice(0, -1))}
                                className="inline-flex min-h-[46px] items-center gap-1.5 px-4 rounded-xl border border-white/[0.1] bg-[#16161f] text-sm font-semibold text-[#e4dfe0] hover:border-[#fb7185] hover:text-white transition-colors cursor-pointer"
                              >
                                <Delete className="h-4 w-4" aria-hidden="true" />
                                <span>Del</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  stopTvVoice();
                                  setTvQuery('');
                                }}
                                className="min-h-[46px] px-4 rounded-xl border border-white/[0.1] bg-[#16161f] text-sm font-semibold text-[#fda4af] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                              >
                                Clear
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {!tvQuery.trim() ? (
                    <div className="space-y-3">
                      <p className="text-sm font-semibold text-[#9e989a]">Quick searches</p>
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
                    renderPosterGrid(tvSearchResults, `No matches found for “${tvQuery.trim()}”.`, 'tv-search')
                  )}
                </section>
              )}
            </>
          )}
        </main>

        {/* Bottom Remote / Keyboard Legend */}
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-4 text-xs xl:text-sm text-[#9e989a]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span>
              <strong className="font-semibold text-white">Arrow keys / D-Pad</strong> Navigate
            </span>
            <span>
              <strong className="font-semibold text-white">Enter / OK</strong> Open / Play
            </span>
            <span>
              <strong className="font-semibold text-white">Back / Esc</strong> Step back
            </span>
          </div>
          <span className="text-[#8e888a]">10-foot cinema launcher</span>
        </footer>
      </div>

      {/* TV Account & Cloud Sync Modal (solid opaque surface — zero GPU blur glitches) */}
      {accountModalOpen && isVisible && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="TV Account and Cloud Sync"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/84 p-6"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAccountModalOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-white/[0.14] bg-[#0e0e15] p-6 sm:p-8 shadow-2xl space-y-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="grid h-11 w-11 place-items-center rounded-xl border border-[#e11d48]/45 bg-[#e11d48]/18 text-[#fb7185]">
                  <Cloud className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-display text-xl font-bold text-white">
                    {user ? 'Cloud Account' : 'Sign In to DIYNOSK TV'}
                  </h2>
                  <p className="text-xs sm:text-sm text-[#9e989a]">
                    {user ? 'Syncing library across TV & web' : 'Keep your watchlist and progress in sync'}
                  </p>
                </div>
              </div>

              <button
                ref={accountModalCloseRef}
                type="button"
                onClick={() => setAccountModalOpen(false)}
                aria-label="Close account dialog"
                className="grid h-11 w-11 place-items-center rounded-xl border border-white/[0.12] bg-[#16161f] text-[#d4ced0] hover:border-white/40 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {user ? (
              <div className="space-y-5">
                <div className="flex items-center gap-4 rounded-xl border border-white/[0.08] bg-[#14141d] p-4">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Account avatar'}
                      referrerPolicy="no-referrer"
                      className="h-14 w-14 rounded-full object-cover border border-white/15"
                    />
                  ) : (
                    <div className="grid h-14 w-14 place-items-center rounded-full bg-[#e11d48]/20 text-xl font-bold text-[#fb7185]">
                      {firstName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-bold text-white">{user.displayName || 'DIYNOSK Viewer'}</p>
                    {user.email && <p className="truncate text-sm text-[#9e989a]">{user.email}</p>}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-xl border border-white/[0.08] bg-[#14141d] p-3">
                    <p className="text-lg font-bold text-white tabular-nums">{continueEntries.length}</p>
                    <p className="text-xs text-[#9e989a]">In Progress</p>
                  </div>
                  <div className="rounded-xl border border-white/[0.08] bg-[#14141d] p-3">
                    <p className="text-lg font-bold text-white tabular-nums">{favoritesSet.size}</p>
                    <p className="text-xs text-[#9e989a]">Favorites</p>
                  </div>
                  <div className="rounded-xl border border-white/[0.08] bg-[#14141d] p-3">
                    <p className="text-lg font-bold text-white tabular-nums">{laterSet.size}</p>
                    <p className="text-xs text-[#9e989a]">Watch Later</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setAccountModalOpen(false)}
                    className="min-h-[48px] rounded-xl border border-white/15 bg-white/[0.06] px-5 text-sm font-semibold text-white hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    Done
                  </button>
                  {onSignOut && (
                    <button
                      ref={accountModalActionRef}
                      type="button"
                      disabled={authBusy}
                      data-tv-initial="true"
                      onClick={() => {
                        setAccountModalOpen(false);
                        onSignOut();
                      }}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#e11d48]/45 bg-[#e11d48]/18 px-5 text-sm font-bold text-white hover:bg-[#e11d48] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>{authBusy ? 'Signing out…' : 'Sign Out'}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                <p className="text-sm sm:text-base leading-relaxed text-[#c5bfc2]">
                  Sign in with your Google account to sync Continue Watching, Watch Later, Favorites, and watched episodes across your TV, phone, and computer.
                </p>

                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setAccountModalOpen(false)}
                    className="min-h-[48px] rounded-xl border border-white/15 bg-white/[0.06] px-5 text-sm font-semibold text-[#d4ced0] hover:bg-white/[0.12] hover:text-white transition-colors cursor-pointer"
                  >
                    Not Now
                  </button>
                  {onSignIn && (
                    <button
                      ref={accountModalActionRef}
                      type="button"
                      disabled={authBusy}
                      data-tv-initial="true"
                      onClick={() => {
                        setAccountModalOpen(false);
                        onSignIn();
                      }}
                      className="inline-flex min-h-[48px] items-center gap-2.5 rounded-xl bg-[#e11d48] px-6 text-sm font-bold text-white hover:bg-[#be123c] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      <LogIn className="h-4 w-4" aria-hidden="true" />
                      <span>{authBusy ? 'Connecting…' : 'Sign in with Google'}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
