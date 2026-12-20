import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Megaphone, Shuffle, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  ORIGIN_LANGUAGE_OPTIONS,
  STUDIO_ORIGIN_HUBS,
  dedupeMixedCatalogItems,
  fetchCategoryFeed,
  fetchCategoryNewUploads,
  fetchDiscoverHub,
  fetchExplicitAnime,
  fetchHomeAnime,
  fetchHomeTMDB,
  fetchLanguageDiscover,
  fetchMediaByRouteId,
  fetchNewAndAiring,
  fetchNextCategoryFeedPage,
  fetchNextExplicitAnimePage,
  fetchTopRatedTMDB,
  fetchUpcomingTMDB,
  fetchWeeklyAiringSchedule,
  getCachedCategoryFeed,
  getCachedCategoryNewUploads,
  getCachedExplicitAnime,
  getCategoryFeedPageState,
  getExplicitAnimePageState,
  getInstantHomeSnapshot,
  isAdultAnimeItem,
  mergeApiFeedItems,
  searchCatalog,
} from './services/catalogApi';
import type { CloudLibrarySnapshot } from './services/firebase';

type FirebaseModule = typeof import('./services/firebase');
let firebaseModPromise: Promise<FirebaseModule> | null = null;
const loadFirebaseModule = () => {
  if (!firebaseModPromise) {
    firebaseModPromise = import('./services/firebase');
  }
  return firebaseModPromise;
};
import {
  buildBackupPayload,
  clearRecentSearches,
  deduplicateContinueEntries,
  dismissAllEpisodeAlertKeys,
  dismissEpisodeAlertKey,
  episodeWatchEntryKey,
  episodeWatchIdentity,
  findMatchingContinueTitles,
  loadContinueProgress,
  loadCustomLists,
  loadDismissedEpisodeAlerts,
  loadEpisodeWatchState,
  loadList,
  loadPersonalRatings,
  loadRecentSearches,
  loadTitleCache,
  loadTvModePreference,
  parseBackupPayload,
  removeRecentSearch,
  saveContinueProgress,
  saveCustomLists,
  saveEpisodeWatchState,
  saveList,
  savePersonalRatings,
  saveRecentSearch,
  saveTitleCache,
  saveTvModePreference,
  type EpisodeWatchMap,
} from './services/storage';
import { computeListEpisodeAlerts, type EpisodeAlert } from './services/episodeAlerts';
import { detectTvBrowser } from './services/tvDetection';
import {
  ALL_PLAYER_SERVERS,
  DEFAULT_SITE_CONFIG,
  detectVisitorDeviceType,
  getDashboardMeta,
  hasDashboardAccess,
  loadCachedSiteConfig,
  saveCachedSiteConfig,
} from './services/owner';
import { isAnimeCompatibleTitle, isSourceVisibleForKind } from './services/playerProviders';
import type {
  AiringScheduleEntry,
  ContinueProgressEntry,
  CurrentPlayerTitle,
  CustomUserList,
  DetailCastMember,
  ExplicitMode,
  LibraryTab,
  MediaItem,
  MediaKind,
  OriginStudioHubId,
  PersonalRatingsMap,
  PersonalReaction,
  PlayerSourceId,
  SiteConfigSettings,
  SortMode,
} from './types/media';
import { TopBar, type SearchQuickPick } from './components/TopBar';
import { HeroShowcase } from './components/HeroShowcase';
import { ContinueCard, MediaCard } from './components/MediaCard';
import { FilterBar } from './components/FilterBar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { OfflineIndicator } from './components/PWAInstallButton';
import { useSpatialNavigation } from './hooks/useSpatialNavigation';
import type { AdvancedSearchValues } from './components/AdvancedSearchModal';
import type { LegalPageKind } from './components/LegalView';
import { setOfflineKeyScope, type OfflineVideoRecord } from './services/offlineDownloads';
import { setYoruKeyScope } from './services/yoruOffline';

const AdvancedSearchModal = lazy(() =>
  import('./components/AdvancedSearchModal').then((m) => ({ default: m.AdvancedSearchModal }))
);
const DetailView = lazy(() =>
  import('./components/DetailView').then((m) => ({ default: m.DetailView }))
);
const WatchView = lazy(() =>
  import('./components/WatchView').then((m) => ({ default: m.WatchView }))
);
const LibraryView = lazy(() =>
  import('./components/LibraryView').then((m) => ({ default: m.LibraryView }))
);
const TrailerModal = lazy(() =>
  import('./components/TrailerModal').then((m) => ({ default: m.TrailerModal }))
);
const CastModal = lazy(() =>
  import('./components/CastModal').then((m) => ({ default: m.CastModal }))
);
const TVModeOverlay = lazy(() =>
  import('./components/TVModeOverlay').then((m) => ({ default: m.TVModeOverlay }))
);
const LegalView = lazy(() =>
  import('./components/LegalView').then((m) => ({ default: m.LegalView }))
);
const NotFoundView = lazy(() =>
  import('./components/NotFoundView').then((m) => ({ default: m.NotFoundView }))
);
const AiringScheduleSection = lazy(() =>
  import('./components/AiringScheduleSection').then((m) => ({ default: m.AiringScheduleSection }))
);
const EpisodeAlertsSection = lazy(() =>
  import('./components/EpisodeAlertsSection').then((m) => ({ default: m.EpisodeAlertsSection }))
);
const OwnerView = lazy(() =>
  import('./components/OwnerView').then((m) => ({ default: m.OwnerView }))
);

const GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller',
];

function getPageSize(): number {
  if (typeof window === 'undefined') return 24;
  if (window.innerWidth >= 1440) return 36;
  if (window.innerWidth >= 768) return 24;
  if (window.innerWidth >= 640) return 18;
  return 12;
}

export default function App() {
  const initialHomeSnapshotRef = useRef<ReturnType<typeof getInstantHomeSnapshot> | null>(null);
  if (!initialHomeSnapshotRef.current) {
    initialHomeSnapshotRef.current = getInstantHomeSnapshot();
  }
  const snap0 = initialHomeSnapshotRef.current;

  // Home feed state
  const [tmdbItems, setTmdbItems] = useState<MediaItem[]>(() => snap0.tmdb);
  const [animeItems, setAnimeItems] = useState<MediaItem[]>(() => snap0.anime);
  const [topRatedItems, setTopRatedItems] = useState<MediaItem[]>(() => snap0.topRated);
  const [newAndAiringItems, setNewAndAiringItems] = useState<MediaItem[]>(() => snap0.newAndAiring);
  const [upcomingItems, setUpcomingItems] = useState<MediaItem[]>(() => snap0.upcoming);
  const [weeklySchedule, setWeeklySchedule] = useState<AiringScheduleEntry[]>(() => snap0.weeklySchedule);
  const [curatedMood, setCuratedMood] = useState<'top-rated' | 'action-scifi' | 'mystery-thriller'>('top-rated');
  const [categoryItems, setCategoryItems] = useState<MediaItem[]>([]);
  const [homeLoading, setHomeLoading] = useState(() => snap0.tmdb.length === 0 && snap0.anime.length === 0);
  const [homeStatus, setHomeStatus] = useState(() =>
    snap0.tmdb.length || snap0.anime.length
      ? `Live catalogue · ${snap0.tmdb.length} films and series · ${snap0.anime.length} anime titles`
      : 'Loading live titles from TMDB and AniList…'
  );
  const [homeStatusError, setHomeStatusError] = useState(false);

  // Navigation & view state
  const [viewMode, setViewMode] = useState<'home' | 'library' | 'detail' | 'player' | 'legal' | 'not-found' | 'owner'>('home');
  const [legalPage, setLegalPage] = useState<LegalPageKind>('privacy');
  const [notFoundPath, setNotFoundPath] = useState('');
  const [activeLibraryTab, setActiveLibraryTab] = useState<LibraryTab>('watching');
  const [openDownloadsNonce, setOpenDownloadsNonce] = useState(0);

  // Browse / filter state
  const [browseType, setBrowseType] = useState<'All' | MediaKind>('All');
  const [homeTrendingBrowse, setHomeTrendingBrowse] = useState(false);
  const [homeGenre, setHomeGenre] = useState('All');
  const [homeOrigin, setHomeOrigin] = useState('All');
  const [homeExplicit, setHomeExplicit] = useState<ExplicitMode>('All');
  const [homeYear, setHomeYear] = useState('All');
  const [homeRating, setHomeRating] = useState('0');
  const [homeSort, setHomeSort] = useState<SortMode>('trending');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(getPageSize);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [showAllContinue, setShowAllContinue] = useState(false);
  const [categoryNewUploads, setCategoryNewUploads] = useState<MediaItem[]>([]);
  const [categoryNewUploadsLoading, setCategoryNewUploadsLoading] = useState(false);
  const [showAllCategoryNewUploads, setShowAllCategoryNewUploads] = useState(false);

  // Studio & Origin Home Hub
  const [activeStudioHub, setActiveStudioHub] = useState<OriginStudioHubId>('kdrama');
  const [studioHubItems, setStudioHubItems] = useState<MediaItem[]>([]);
  const [studioHubLoading, setStudioHubLoading] = useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchPageActive, setSearchPageActive] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [searchType, setSearchType] = useState<'All' | MediaKind>('All');
  const [searchGenre, setSearchGenre] = useState('All');
  const [searchOrigin, setSearchOrigin] = useState('All');
  const [searchYear, setSearchYear] = useState('All');
  const [searchRating, setSearchRating] = useState('0');
  const [searchSort, setSearchSort] = useState<SortMode>('relevance');
  const [searchItems, setSearchItems] = useState<MediaItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchStatusMsg, setSearchStatusMsg] = useState('');
  const [searchHasWarning, setSearchHasWarning] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const pendingSearchYearRef = useRef('');
  const lastSurpriseTitleRef = useRef('');

  // Collections & progress
  const [watchingSet, setWatchingSet] = useState<Set<string>>(() => loadList('watching'));
  const [laterSet, setLaterSet] = useState<Set<string>>(() => loadList('later'));
  const [favoritesSet, setFavoritesSet] = useState<Set<string>>(() => loadList('favorites'));
  const [historySet, setHistorySet] = useState<Set<string>>(() => loadList('history'));
  const [personalRatings, setPersonalRatings] = useState<PersonalRatingsMap>(() => loadPersonalRatings());
  const [customLists, setCustomLists] = useState<CustomUserList[]>(() => loadCustomLists());
  const [titleCache, setTitleCache] = useState<Record<string, MediaItem>>(() => loadTitleCache());
  const [continueProgress, setContinueProgress] = useState<Record<string, ContinueProgressEntry>>(() =>
    loadContinueProgress()
  );
  const [watchedMap, setWatchedMap] = useState<EpisodeWatchMap>(() => loadEpisodeWatchState());
  const [confirmClearContinue, setConfirmClearContinue] = useState(false);
  const [episodeAlerts, setEpisodeAlerts] = useState<EpisodeAlert[]>([]);
  const [dismissedEpisodeAlerts, setDismissedEpisodeAlerts] = useState<Set<string>>(() =>
    loadDismissedEpisodeAlerts()
  );

  // Active detail & player state
  const [detailStack, setDetailStack] = useState<MediaItem[]>([]);
  const [returnModeAfterDetail, setReturnModeAfterDetail] = useState<'home' | 'library'>('home');
  const [returnModeAfterPlayer, setReturnModeAfterPlayer] = useState<'home' | 'library' | 'detail'>('home');
  const [currentPlayerTitle, setCurrentPlayerTitle] = useState<CurrentPlayerTitle | null>(null);
  const [trailerItem, setTrailerItem] = useState<MediaItem | null>(null);
  const [selectedCast, setSelectedCast] = useState<DetailCastMember | null>(null);
  const [routeHydrating, setRouteHydrating] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return /^\/(?:title|watch)\//.test(window.location.pathname);
  });
  const lastProgressSaveRef = useRef(0);
  const top10ScrollRef = useRef<HTMLDivElement | null>(null);
  const continueSectionRef = useRef<HTMLElement | null>(null);
  const trendingSectionRef = useRef<HTMLElement | null>(null);
  const [focusSearchNonce, setFocusSearchNonce] = useState(0);
  const [tvOverlayOpen, setTvOverlayOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const cachedCfg = loadCachedSiteConfig();
    if (cachedCfg && !cachedCfg.enableTvMode) return false;
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    return (path === '/' || path === '/tv') && detectTvBrowser(loadTvModePreference());
  });
  const prevLargeScreenRef = useRef<boolean>(
    typeof window !== 'undefined' && detectTvBrowser(loadTvModePreference())
  );
  const tvBackHandlerRef = useRef<(() => boolean) | null>(null);
  const playerBackHandlerRef = useRef<(() => boolean) | null>(null);

  // Firebase Cloud Account Sync & Owner Studio state
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [siteConfig, setSiteConfig] = useState<SiteConfigSettings>(() => loadCachedSiteConfig() || DEFAULT_SITE_CONFIG);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);
  const isWitAnimeEnabled = !(siteConfig.disabledServers || []).includes('witanime');
  const isOwner = useMemo(() => hasDashboardAccess(user), [user]);
  const dashboardMeta = useMemo(() => getDashboardMeta(user), [user]);
  const isOwnerRef = useRef(isOwner);
  isOwnerRef.current = isOwner;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const authCheckedRef = useRef(authChecked);
  authCheckedRef.current = authChecked;
  const enableTvModeRef = useRef(siteConfig.enableTvMode);
  enableTvModeRef.current = siteConfig.enableTvMode;
  const visitLoggedRef = useRef(false);
  const cloudExistsRef = useRef(false);
  const cloudHydratedRef = useRef(false);
  const lastSyncedSigRef = useRef('');
  const popstateActiveRef = useRef(false);
  const initialRouteParsedRef = useRef(false);

  const openTvMode = useCallback(() => {
    if (!enableTvModeRef.current) return;
    saveTvModePreference('tv');
    setTvOverlayOpen(true);
  }, []);

  const closeTvMode = useCallback(() => {
    saveTvModePreference('standard');
    setTvOverlayOpen(false);
  }, []);

  const handleSiteConfigSaved = useCallback((nextConfig: SiteConfigSettings) => {
    setSiteConfig(nextConfig);
    saveCachedSiteConfig(nextConfig);
  }, []);

  useEffect(() => {
    if (!siteConfig.enableTvMode && tvOverlayOpen) {
      setTvOverlayOpen(false);
    }
  }, [siteConfig.enableTvMode, tvOverlayOpen]);

  useEffect(() => {
    if (!siteConfig.allowExplicitAnime && homeExplicit !== 'All') {
      setHomeExplicit('All');
    }
  }, [siteConfig.allowExplicitAnime, homeExplicit]);

  useEffect(() => {
    setAnnouncementDismissed(false);
  }, [siteConfig.announcementText, siteConfig.announcementEnabled, siteConfig.announcementTone]);

  // Toast
  const [toastMsg, setToastMsg] = useState('');
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2400);
  }, []);

  const rememberTitles = useCallback((items: MediaItem[]) => {
    if (!items?.length) return;
    setTitleCache((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of items) {
        if (!item?.title) continue;
        next[item.title] = item;
        changed = true;
      }
      if (changed) saveTitleCache(next);
      return changed ? next : prev;
    });
  }, []);

  // Load initial Home feeds progressively so Hero & primary rail render immediately
  const loadHome = useCallback(async () => {
    const hasWarm =
      (initialHomeSnapshotRef.current?.tmdb.length ?? 0) > 0 ||
      (initialHomeSnapshotRef.current?.anime.length ?? 0) > 0;
    if (!hasWarm) {
      setHomeLoading(true);
      setHomeStatus('Loading live films, series, and anime…');
    }
    setHomeStatusError(false);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);

    try {
      const tmdbPromise = fetchHomeTMDB(controller.signal).then((items) => {
        if (!controller.signal.aborted && items.length) {
          setTmdbItems(items);
          setHomeLoading(false);
          rememberTitles(items);
        }
        return items;
      });
      const animePromise = fetchHomeAnime(controller.signal).then((items) => {
        if (!controller.signal.aborted && items.length) {
          setAnimeItems(items);
          setHomeLoading(false);
          rememberTitles(items);
        }
        return items;
      });
      const topRatedPromise = fetchTopRatedTMDB(controller.signal).then((items) => {
        if (!controller.signal.aborted && items.length) {
          setTopRatedItems(items);
          rememberTitles(items);
        }
        return items;
      });
      const airingPromise = fetchNewAndAiring(controller.signal).then((items) => {
        if (!controller.signal.aborted && items.length) {
          setNewAndAiringItems(items);
          rememberTitles(items);
        }
        return items;
      });
      const upcomingPromise = fetchUpcomingTMDB(controller.signal).then((items) => {
        if (!controller.signal.aborted && items.length) {
          setUpcomingItems(items);
          rememberTitles(items);
        }
        return items;
      });
      const schedulePromise = fetchWeeklyAiringSchedule(controller.signal).then((entries) => {
        if (!controller.signal.aborted && entries.length) {
          setWeeklySchedule(entries);
          rememberTitles(entries.map((entry) => entry.media));
        }
        return entries;
      });

      const [tmdbRes, animeRes] = await Promise.allSettled([
        tmdbPromise,
        animePromise,
        topRatedPromise,
        airingPromise,
        upcomingPromise,
        schedulePromise,
      ]);
      const tmdb = tmdbRes.status === 'fulfilled' ? tmdbRes.value : [];
      const anime = animeRes.status === 'fulfilled' ? animeRes.value : [];

      if (tmdbRes.status === 'rejected' && animeRes.status === 'rejected' && !hasWarm) {
        setHomeStatus('Could not load live titles. Check your connection, then retry.');
        setHomeStatusError(true);
      } else if (tmdbRes.status === 'rejected' && !hasWarm) {
        setHomeStatus(`TMDB is unavailable; showing ${anime.length} live anime titles.`);
        setHomeStatusError(true);
      } else if (animeRes.status === 'rejected' && !hasWarm) {
        setHomeStatus(`Showing ${tmdb.length} live TMDB titles. AniList is temporarily unavailable.`);
        setHomeStatusError(true);
      } else if (tmdb.length || anime.length) {
        setHomeStatus(`Live catalogue · ${tmdb.length} films and series · ${anime.length} anime titles`);
      }
    } catch {
      if (!hasWarm) {
        setHomeStatus('Could not load live titles. Check your connection, then retry.');
        setHomeStatusError(true);
      }
    } finally {
      window.clearTimeout(timeout);
      setHomeLoading(false);
    }
  }, [rememberTitles]);

  useEffect(() => {
    void loadHome();
  }, [loadHome]);

  // Responsive page size
  useEffect(() => {
    const onResize = () => {
      const next = getPageSize();
      setPageSize((prev) => {
        if (prev !== next) setCurrentPage(1);
        return next;
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load Studio & Origin Hub shelf on Home
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setStudioHubLoading(true);
    void fetchDiscoverHub(activeStudioHub, controller.signal)
      .then((items) => {
        if (cancelled) return;
        rememberTitles(items);
        setStudioHubItems(items);
      })
      .catch(() => {
        if (!cancelled) setStudioHubItems([]);
      })
      .finally(() => {
        if (!cancelled) setStudioHubLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeStudioHub, rememberTitles]);

  // Fetch category feed when browseType or browse filter state changes
  const isBrowseActive =
    browseType !== 'All' ||
    homeTrendingBrowse ||
    homeGenre !== 'All' ||
    homeOrigin !== 'All' ||
    homeExplicit !== 'All' ||
    homeYear !== 'All' ||
    Number(homeRating) > 0 ||
    homeSort !== 'trending';

  useEffect(() => {
    if (!isBrowseActive) {
      setCategoryItems([]);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;

    const loadCat = async () => {
      try {
        const base = getCachedCategoryFeed(browseType) || (await fetchCategoryFeed(browseType, controller.signal));
        if (cancelled) return;
        let combined = base;
        if (browseType === 'Anime' && ['Explicit', 'Ecchi', 'Hentai', 'Adult'].includes(homeExplicit)) {
          const explicit = getCachedExplicitAnime() || (await fetchExplicitAnime(controller.signal));
          if (cancelled) return;
          combined = [...base, ...explicit];
        }
        if (homeOrigin !== 'All' && (browseType !== 'Anime' || homeOrigin === 'ar')) {
          try {
            const langItems = await fetchLanguageDiscover(homeOrigin, browseType, controller.signal);
            if (!cancelled && langItems.length) {
              combined = mergeApiFeedItems(combined, langItems);
            }
          } catch {
            // Keep base category feed if discover language fetch fails
          }
        }
        rememberTitles(combined);
        setCategoryItems(combined);
      } catch {
        // Keep base items if category fetch fails
      }
    };

    void loadCat();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isBrowseActive, browseType, homeExplicit, homeOrigin, rememberTitles]);

  useEffect(() => {
    setShowAllCategoryNewUploads(false);
    if (browseType !== 'Film' && browseType !== 'Series' && browseType !== 'Anime') {
      setCategoryNewUploads([]);
      setCategoryNewUploadsLoading(false);
      return;
    }

    const warmCached = getCachedCategoryNewUploads(browseType);
    if (warmCached?.length) {
      rememberTitles(warmCached);
      setCategoryNewUploads(warmCached);
      setCategoryNewUploadsLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setCategoryNewUploadsLoading(true);
    void fetchCategoryNewUploads(browseType, controller.signal)
      .then((uploads) => {
        if (cancelled) return;
        rememberTitles(uploads);
        setCategoryNewUploads(uploads);
      })
      .catch(() => {
        if (!cancelled) setCategoryNewUploads([]);
      })
      .finally(() => {
        if (!cancelled) setCategoryNewUploadsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [browseType, rememberTitles]);

  // Live Debounced Search
  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) {
      setSearchItems([]);
      setSearchLoading(false);
      setSearchStatusMsg('');
      setSearchHasWarning(false);
      setSearchPageActive(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    setSearchHasWarning(false);
    setSearchStatusMsg(
      searchType === 'Anime'
        ? isWitAnimeEnabled
          ? 'Searching AniList & WitAnime…'
          : 'Searching AniList…'
        : searchType === 'Film' || searchType === 'Series'
          ? 'Searching TMDB…'
          : isWitAnimeEnabled
            ? 'Searching TMDB, AniList & WitAnime…'
            : 'Searching TMDB & AniList…'
    );

    const timer = window.setTimeout(async () => {
      try {
        const { items, warnings, providerSummary } = await searchCatalog(query, searchType, controller.signal, {
          includeWitAnime: isWitAnimeEnabled,
        });
        if (controller.signal.aborted) return;
        rememberTitles(items);
        setSearchItems(items);
        setSearchHasWarning(Boolean(warnings));
        setSearchStatusMsg(warnings || `${items.length} result${items.length === 1 ? '' : 's'} · ${providerSummary}`);
        if (pendingSearchYearRef.current) {
          setSearchYear(pendingSearchYearRef.current);
          pendingSearchYearRef.current = '';
        }
      } catch {
        if (!controller.signal.aborted) {
          setSearchHasWarning(true);
          setSearchStatusMsg('Search failed. Check your connection and try again.');
        }
      } finally {
        if (!controller.signal.aborted) setSearchLoading(false);
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, searchType, rememberTitles, isWitAnimeEnabled]);

  // Featured carousel queue (mix of Trending, Top Rated, Airing Now, and Coming Soon)
  const featuredItems = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const isReleasedForHero = (i: MediaItem) => {
      const yr = Number(i.year);
      if (Number.isFinite(yr) && yr > currentYear) return false;
      if (i.overview && /provisional and subject to change/i.test(i.overview)) return false;
      return true;
    };

    const films = tmdbItems
      .filter((i) => i.kind === 'Film' && isReleasedForHero(i))
      .slice(0, 6)
      .map((i, idx) => ({ ...i, trendRank: idx + 1 }));
    const series = tmdbItems
      .filter((i) => i.kind === 'Series' && isReleasedForHero(i))
      .slice(0, 6)
      .map((i, idx) => ({ ...i, trendRank: idx + 1 }));
    const anime = animeItems
      .filter((i) => !isAdultAnimeItem(i) && isReleasedForHero(i))
      .slice(0, 6)
      .map((i, idx) => ({ ...i, trendRank: idx + 1 }));
    const topRatedPicks = topRatedItems
      .filter(isReleasedForHero)
      .slice(0, 4)
      .map((i) => ({ ...i, spotlightLabel: i.spotlightLabel || 'Top Rated' }));
    const airingPicks = newAndAiringItems
      .filter(isReleasedForHero)
      .slice(0, 4)
      .map((i) => ({ ...i, spotlightLabel: i.spotlightLabel || 'Airing Now' }));
    const upcomingPicks = upcomingItems
      .slice(0, 3)
      .map((i) => ({ ...i, spotlightLabel: i.spotlightLabel || 'Coming Soon' }));

    const groups = [films, topRatedPicks, series, airingPicks, anime, upcomingPicks];
    const maxLen = Math.max(...groups.map((g) => g.length), 0);
    const out: MediaItem[] = [];
    for (let i = 0; i < maxLen; i++) {
      for (const g of groups) {
        const item = g[i];
        if (!item || !(item.backdrop || item.poster)) continue;
        out.push(item);
      }
    }
    return dedupeMixedCatalogItems(out).slice(0, 24);
  }, [tmdbItems, animeItems, topRatedItems, newAndAiringItems, upcomingItems]);

  // Combined catalogue for browsing & filtering
  const allBrowsePool = useMemo(() => {
    return mergeApiFeedItems(
      [...tmdbItems, ...animeItems, ...topRatedItems, ...newAndAiringItems, ...upcomingItems],
      categoryItems
    );
  }, [tmdbItems, animeItems, topRatedItems, newAndAiringItems, upcomingItems, categoryItems]);

  const topTenItems = useMemo(() => {
    return mergeApiFeedItems(topRatedItems, tmdbItems.slice(0, 6)).slice(0, 10);
  }, [topRatedItems, tmdbItems]);

  const curatedMoodItems = useMemo(() => {
    const safePool = mergeApiFeedItems(
      [...tmdbItems, ...topRatedItems, ...newAndAiringItems],
      animeItems.filter((i) => !isAdultAnimeItem(i))
    );
    if (curatedMood === 'action-scifi') {
      return safePool
        .filter((i) =>
          (i.genres || []).some((g) =>
            ['action', 'sci-fi', 'science fiction', 'adventure'].includes(g.toLowerCase())
          )
        )
        .slice(0, 6);
    }
    if (curatedMood === 'mystery-thriller') {
      return safePool
        .filter((i) =>
          (i.genres || []).some((g) => ['mystery', 'thriller', 'crime'].includes(g.toLowerCase()))
        )
        .slice(0, 6);
    }
    return [...safePool]
      .filter((i) => Number(i.rating || 0) >= 7.5)
      .sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0))
      .slice(0, 6);
  }, [curatedMood, tmdbItems, topRatedItems, newAndAiringItems, animeItems]);

  const browseYears = useMemo(() => {
    return [...new Set(allBrowsePool.map((i) => String(i.year || '')).filter((y) => /^\d{4}$/.test(y)))].sort(
      (a, b) => Number(b) - Number(a)
    );
  }, [allBrowsePool]);

  const searchYears = useMemo(() => {
    return [...new Set(searchItems.map((i) => String(i.year || '')).filter((y) => /^\d{4}$/.test(y)))].sort(
      (a, b) => Number(b) - Number(a)
    );
  }, [searchItems]);

  const isFilteringHome =
    homeTrendingBrowse ||
    browseType !== 'All' ||
    homeGenre !== 'All' ||
    homeOrigin !== 'All' ||
    homeExplicit !== 'All' ||
    homeYear !== 'All' ||
    Number(homeRating) > 0 ||
    homeSort !== 'trending';

  const filteredBrowseItems = useMemo(() => {
    if (!isFilteringHome) return [];
    const animeOnly = browseType === 'Anime';

    const list = allBrowsePool.filter((item) => {
      const tags = (item.genres || []).map((g) => g.toLowerCase());
      const itemOrigin = item.originLanguage || (item.kind === 'Anime' ? 'ja' : '');
      const typeMatch = browseType === 'All' || item.kind === browseType;
      const genreMatch = homeGenre === 'All' || tags.includes(homeGenre.toLowerCase());
      const originMatch = homeOrigin === 'All' || itemOrigin === homeOrigin;
      const yearMatch = homeYear === 'All' || String(item.year) === homeYear;
      const ratingMatch = Number(homeRating) === 0 || Number(item.rating || 0) >= Number(homeRating);

      const isAdult = Boolean(item.isAdult);
      const hasEcchi = tags.includes('ecchi');
      const hasHentai = tags.includes('hentai');
      const explicitMatch =
        item.kind !== 'Anime' ||
        (animeOnly && homeExplicit !== 'All'
          ? (homeExplicit === 'Explicit' && (isAdult || hasEcchi || hasHentai)) ||
            (homeExplicit === 'Ecchi' && hasEcchi) ||
            (homeExplicit === 'Hentai' && hasHentai) ||
            (homeExplicit === 'Adult' && isAdult)
          : !isAdult && !hasHentai);

      return typeMatch && genreMatch && originMatch && yearMatch && ratingMatch && explicitMatch;
    });

    const sorted = [...list];
    if (homeSort === 'rating') {
      sorted.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
    } else if (homeSort === 'newest') {
      sorted.sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
    } else if (homeSort === 'az') {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    }
    return sorted;
  }, [isFilteringHome, allBrowsePool, browseType, homeGenre, homeOrigin, homeYear, homeRating, homeExplicit, homeSort]);

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [homeTrendingBrowse, browseType, homeGenre, homeOrigin, homeExplicit, homeYear, homeRating, homeSort]);

  const filteredSearchItems = useMemo(() => {
    const minRating = Number(searchRating) || 0;
    const list = searchItems.filter((item) => {
      const genres = (item.genres || []).map((x) => x.toLowerCase());
      const itemOrigin = item.originLanguage || (item.kind === 'Anime' ? 'ja' : '');
      return (
        !isAdultAnimeItem(item) &&
        (searchGenre === 'All' || genres.includes(searchGenre.toLowerCase())) &&
        (searchOrigin === 'All' || itemOrigin === searchOrigin) &&
        (searchYear === 'All' || String(item.year) === searchYear) &&
        (!minRating || Number(item.rating || 0) >= minRating)
      );
    });
    if (searchSort === 'rating') {
      list.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
    } else if (searchSort === 'newest') {
      list.sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
    } else if (searchSort === 'az') {
      list.sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [searchItems, searchGenre, searchOrigin, searchYear, searchRating, searchSort]);

  // Raw continue watching entries (kept so dismiss clears matching duplicates across TMDB/AniList)
  const rawContinueEntries = useMemo(() => {
    return [...watchingSet]
      .map((title) => {
        const progress = continueProgress[title];
        const base = titleCache[title];
        const kind = progress?.kind || base?.kind || 'Film';
        const id = String(progress?.id || progress?.apiId || progress?.anilistId || base?.id || base?.anilistId || '');
        return {
          title,
          kind,
          source: progress?.source || base?.source || '',
          id,
          apiId: String(progress?.apiId || base?.apiId || ''),
          anilistId: String(progress?.anilistId || base?.anilistId || ''),
          malId: String(progress?.malId || base?.malId || ''),
          witanimeSlug: String(progress?.witanimeSlug || base?.witanimeSlug || ''),
          witanimeUrl: String(progress?.witanimeUrl || base?.witanimeUrl || ''),
          format: progress?.format || base?.format || '',
          year: progress?.year || base?.year || '',
          rating: progress?.rating || base?.rating || '',
          overview: progress?.overview || base?.overview || '',
          poster: progress?.poster || base?.poster || '',
          backdrop: progress?.backdrop || base?.backdrop || '',
          episodes: Number(progress?.episodes) || Number(base?.episodes) || 0,
          genres: progress?.genres || base?.genres || [],
          originLanguage: progress?.originLanguage || base?.originLanguage || '',
          season: Number(progress?.season) || 1,
          episode: Number(progress?.episode) || 1,
          provider: (progress?.provider || '') as PlayerSourceId | '',
          watchedSeconds: Number(progress?.watchedSeconds) || 0,
          durationSeconds: Number(progress?.durationSeconds) || 0,
          updatedAt: Number(progress?.updatedAt) || 0,
        } satisfies ContinueProgressEntry;
      })
      .filter((e) => e.title)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [watchingSet, continueProgress, titleCache]);

  const continueEntries = useMemo(
    () => deduplicateContinueEntries(rawContinueEntries),
    [rawContinueEntries]
  );

  // Library Lookup Map
  const libraryLookup = useMemo(() => {
    const map = new Map<string, MediaItem>();
    for (const item of allBrowsePool) {
      if (!map.has(item.title)) map.set(item.title, item);
    }
    for (const item of searchItems) {
      if (!map.has(item.title)) map.set(item.title, item);
    }
    for (const [title, item] of Object.entries(titleCache)) {
      if (!map.has(title)) map.set(title, item);
    }
    return map;
  }, [allBrowsePool, searchItems, titleCache]);

  // Compute New Episode Out alerts for Series & Anime in user's lists
  useEffect(() => {
    const hasList =
      continueEntries.length > 0 ||
      watchingSet.size > 0 ||
      laterSet.size > 0 ||
      favoritesSet.size > 0;
    if (!hasList) {
      setEpisodeAlerts([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void computeListEpisodeAlerts({
        continueEntries,
        watchingSet,
        laterSet,
        favoritesSet,
        libraryLookup,
        watchedMap,
        continueProgress,
        weeklySchedule,
        signal: controller.signal,
      })
        .then((nextAlerts) => {
          if (!controller.signal.aborted) {
            setEpisodeAlerts(nextAlerts);
          }
        })
        .catch(() => {
          // ignore silent background refresh failures
        });
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    continueEntries,
    watchingSet,
    laterSet,
    favoritesSet,
    libraryLookup,
    watchedMap,
    continueProgress,
    weeklySchedule,
  ]);

  const visibleEpisodeAlerts = useMemo(
    () =>
      siteConfig.enableEpisodeAlerts
        ? episodeAlerts.filter((a) => !dismissedEpisodeAlerts.has(a.alertKey))
        : [],
    [siteConfig.enableEpisodeAlerts, episodeAlerts, dismissedEpisodeAlerts]
  );

  const episodeAlertsByTitle = useMemo(() => {
    const map = new Map<string, EpisodeAlert>();
    for (const alert of visibleEpisodeAlerts) {
      if (!map.has(alert.title)) map.set(alert.title, alert);
    }
    return map;
  }, [visibleEpisodeAlerts]);

  const handleDismissEpisodeAlert = useCallback((alertKey: string) => {
    setDismissedEpisodeAlerts(dismissEpisodeAlertKey(alertKey));
  }, []);

  const handleDismissAllEpisodeAlerts = useCallback((alertKeys: string[]) => {
    setDismissedEpisodeAlerts(dismissAllEpisodeAlertKeys(alertKeys));
  }, []);

  const becauseYouWatched = useMemo(() => {
    const lovedTitles: string[] = [];
    const likedTitles: string[] = [];
    const dislikedTitles = new Set<string>();
    const genreAffinity = new Map<string, number>();

    for (const [title, reaction] of Object.entries(personalRatings)) {
      if (reaction === 'love') lovedTitles.push(title);
      else if (reaction === 'like') likedTitles.push(title);
      else if (reaction === 'dislike') dislikedTitles.add(title);

      const ratedItem = libraryLookup.get(title);
      if (ratedItem?.genres?.length) {
        const delta = reaction === 'love' ? 2 : reaction === 'like' ? 1 : -2.5;
        for (const g of ratedItem.genres) {
          const key = g.toLowerCase();
          genreAffinity.set(key, (genreAffinity.get(key) || 0) + delta);
        }
      }
    }

    const candidateAnchorTitles = [
      ...lovedTitles.reverse(),
      ...likedTitles.reverse(),
      ...continueEntries.map((entry) => entry.title),
      ...[...historySet].reverse(),
      ...[...favoritesSet].reverse(),
    ];
    let anchor: MediaItem | undefined;
    for (const title of candidateAnchorTitles) {
      if (dislikedTitles.has(title)) continue;
      const candidate = libraryLookup.get(title);
      if (candidate && candidate.genres && candidate.genres.length > 0 && !isAdultAnimeItem(candidate)) {
        anchor = candidate;
        break;
      }
    }
    if (!anchor) return null;

    const anchorGenres = new Set(anchor.genres.map((g) => g.toLowerCase()));
    const watchedOrSaved = new Set([
      anchor.title,
      ...watchingSet,
      ...historySet,
      ...dislikedTitles,
    ]);
    const pool = mergeApiFeedItems(
      [...tmdbItems, ...topRatedItems, ...newAndAiringItems],
      animeItems.filter((i) => !isAdultAnimeItem(i))
    );

    const scored = pool
      .filter((item) => !isAdultAnimeItem(item) && !watchedOrSaved.has(item.title))
      .map((item) => {
        const genres = (item.genres || []).map((g) => g.toLowerCase());
        const overlap = genres.reduce((acc, g) => acc + (anchorGenres.has(g) ? 1 : 0), 0);
        const affinityBoost = genres.reduce((acc, g) => acc + (genreAffinity.get(g) || 0), 0);
        const sameKindBonus = item.kind === anchor!.kind ? 2 : 0;
        const ratingScore = Number(item.rating || 0) * 0.25;
        return {
          item,
          overlap,
          score: overlap * 3 + affinityBoost + sameKindBonus + ratingScore,
        };
      })
      .filter((entry) => entry.overlap > 0 && entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);

    if (scored.length < 3) return null;
    return {
      anchor,
      labelPrefix: personalRatings[anchor.title] === 'love' ? 'Because you loved' : 'Because you watched',
      items: scored.slice(0, 6),
    };
  }, [
    personalRatings,
    continueEntries,
    historySet,
    favoritesSet,
    libraryLookup,
    watchingSet,
    tmdbItems,
    topRatedItems,
    newAndAiringItems,
    animeItems,
  ]);

  // Collection toggles
  const toggleCollection = useCallback(
    (listName: 'favorites' | 'later', item: MediaItem) => {
      rememberTitles([item]);
      const setter = listName === 'favorites' ? setFavoritesSet : setLaterSet;
      setter((prev) => {
        const next = new Set(prev);
        const existed = next.has(item.title);
        if (existed) next.delete(item.title);
        else next.add(item.title);
        saveList(listName, next);
        showToast(
          (existed ? 'Removed from ' : 'Added to ') + (listName === 'favorites' ? 'Favorites' : 'Watch later')
        );
        return next;
      });
    },
    [rememberTitles, showToast]
  );

  // Personal Ratings & Custom Lists Handlers
  const handleRateTitle = useCallback(
    (item: MediaItem, reaction: PersonalReaction | null) => {
      rememberTitles([item]);
      setPersonalRatings((prev) => {
        const next = { ...prev };
        if (!reaction) {
          delete next[item.title];
        } else {
          next[item.title] = reaction;
        }
        savePersonalRatings(next);
        return next;
      });
      showToast(
        reaction === 'love'
          ? `Loved ${item.title} · Recommendations updated`
          : reaction === 'like'
            ? `Liked ${item.title} · Recommendations updated`
            : reaction === 'dislike'
              ? `Marked Not for me · Hidden from recommendations`
              : 'Rating removed'
      );
    },
    [rememberTitles, showToast]
  );

  const handleCreateCustomList = useCallback(
    (rawName: string, initialItem?: MediaItem) => {
      const name = rawName.trim().slice(0, 60);
      if (!name) return;
      if (initialItem) rememberTitles([initialItem]);
      setCustomLists((prev) => {
        const dup = prev.find((l) => l.name.toLowerCase() === name.toLowerCase());
        if (dup) {
          if (initialItem && !dup.items.includes(initialItem.title)) {
            const updated = prev.map((l) =>
              l.id === dup.id
                ? { ...l, items: [initialItem.title, ...l.items].slice(0, 250), updatedAt: Date.now() }
                : l
            );
            saveCustomLists(updated);
            showToast(`Added to "${dup.name}"`);
            return updated;
          }
          showToast(`List "${dup.name}" already exists`);
          return prev;
        }
        const now = Date.now();
        const newList: CustomUserList = {
          id: `list-${now}-${Math.random().toString(36).slice(2, 6)}`,
          name,
          items: initialItem ? [initialItem.title] : [],
          createdAt: now,
          updatedAt: now,
        };
        const next = [newList, ...prev].slice(0, 30);
        saveCustomLists(next);
        showToast(initialItem ? `Created "${name}" and added title` : `Created list "${name}"`);
        return next;
      });
    },
    [rememberTitles, showToast]
  );

  const handleToggleCustomList = useCallback(
    (listId: string, item: MediaItem) => {
      rememberTitles([item]);
      setCustomLists((prev) => {
        let feedback = '';
        const next = prev.map((list) => {
          if (list.id !== listId) return list;
          const exists = list.items.includes(item.title);
          const nextItems = exists
            ? list.items.filter((t) => t !== item.title)
            : [item.title, ...list.items].slice(0, 250);
          feedback = exists ? `Removed from "${list.name}"` : `Added to "${list.name}"`;
          return { ...list, items: nextItems, updatedAt: Date.now() };
        });
        saveCustomLists(next);
        if (feedback) showToast(feedback);
        return next;
      });
    },
    [rememberTitles, showToast]
  );

  const handleRenameCustomList = useCallback(
    (listId: string, nextRawName: string) => {
      const clean = nextRawName.trim().slice(0, 60);
      if (!clean) return;
      setCustomLists((prev) => {
        const next = prev.map((list) =>
          list.id === listId ? { ...list, name: clean, updatedAt: Date.now() } : list
        );
        saveCustomLists(next);
        return next;
      });
      showToast(`Renamed list to "${clean}"`);
    },
    [showToast]
  );

  const handleDeleteCustomList = useCallback(
    (listId: string) => {
      setCustomLists((prev) => {
        const target = prev.find((l) => l.id === listId);
        const next = prev.filter((l) => l.id !== listId);
        saveCustomLists(next);
        if (target) showToast(`Deleted "${target.name}"`);
        return next;
      });
    },
    [showToast]
  );

  const handleRemoveFromCustomList = useCallback(
    (listId: string, title: string) => {
      setCustomLists((prev) => {
        const next = prev.map((list) =>
          list.id === listId
            ? { ...list, items: list.items.filter((t) => t !== title), updatedAt: Date.now() }
            : list
        );
        saveCustomLists(next);
        return next;
      });
      showToast('Removed from list');
    },
    [showToast]
  );

  const removeFromLibraryTab = useCallback(
    (tab: LibraryTab, titlesToRemove: string[]) => {
      if (!titlesToRemove.length) return;
      const setter =
        tab === 'watching'
          ? setWatchingSet
          : tab === 'later'
            ? setLaterSet
            : tab === 'favorites'
              ? setFavoritesSet
              : setHistorySet;
      setter((prev) => {
        const next = new Set(prev);
        for (const t of titlesToRemove) next.delete(t);
        saveList(tab, next);
        return next;
      });
      if (tab === 'watching') {
        setContinueProgress((prev) => {
          const next = { ...prev };
          for (const t of titlesToRemove) delete next[t];
          saveContinueProgress(next);
          return next;
        });
      }
      const tabLabel =
        tab === 'watching'
          ? 'Watching now'
          : tab === 'later'
            ? 'Watch later'
            : tab === 'favorites'
              ? 'Favorites'
              : 'Recently viewed';
      showToast(
        titlesToRemove.length === 1
          ? `Removed from ${tabLabel}`
          : `Removed ${titlesToRemove.length} titles from ${tabLabel}`
      );
    },
    [showToast]
  );

  const clearLibraryTab = useCallback(
    (tab: LibraryTab) => {
      const setter =
        tab === 'watching'
          ? setWatchingSet
          : tab === 'later'
            ? setLaterSet
            : tab === 'favorites'
              ? setFavoritesSet
              : setHistorySet;
      setter(() => {
        const empty = new Set<string>();
        saveList(tab, empty);
        return empty;
      });
      if (tab === 'watching') {
        setContinueProgress(() => {
          saveContinueProgress({});
          return {};
        });
      }
      const tabLabel =
        tab === 'watching'
          ? 'Watching now'
          : tab === 'later'
            ? 'Watch later'
            : tab === 'favorites'
              ? 'Favorites'
              : 'Recently viewed';
      showToast(`${tabLabel} cleared`);
    },
    [showToast]
  );

  const toggleEpisodeWatched = useCallback(
    (item: { kind?: string; source?: string; anilistId?: string | number; apiId?: string | number; id?: string | number; title?: string }, season: number, episode: number) => {
      if (!item || !['Anime', 'Series'].includes(String(item.kind))) return;
      const identity = episodeWatchIdentity(item);
      const key = episodeWatchEntryKey(season, episode);
      setWatchedMap((prev) => {
        const next = { ...prev };
        const entry = { ...(next[identity] || {}) };
        const wasWatched = Boolean(entry[key]);
        if (wasWatched) {
          delete entry[key];
          if (Object.keys(entry).length === 0) delete next[identity];
          else next[identity] = entry;
        } else {
          entry[key] = Date.now();
          next[identity] = entry;
        }
        saveEpisodeWatchState(next);
        showToast(wasWatched ? 'Watched mark removed' : 'Episode marked watched');
        return next;
      });
    },
    [showToast]
  );

  const markEpisodeComplete = useCallback(
    (item: CurrentPlayerTitle) => {
      if (!['Anime', 'Series'].includes(item.kind) || (item.kind === 'Anime' && item.format === 'MOVIE')) return;
      const identity = episodeWatchIdentity(item);
      const key = episodeWatchEntryKey(item.season, item.episode);
      setWatchedMap((prev) => {
        if (prev[identity]?.[key]) return prev;
        const next = {
          ...prev,
          [identity]: { ...(prev[identity] || {}), [key]: Date.now() },
        };
        saveEpisodeWatchState(next);
        showToast('Episode marked watched');
        return next;
      });
    },
    [showToast]
  );

  const persistPlayerProgress = useCallback(
    (titleObj: CurrentPlayerTitle) => {
      if (!titleObj.title) return;
      const providerId = titleObj.kind === 'Anime' ? titleObj.anilistId : titleObj.apiId;
      const entry: ContinueProgressEntry = {
        title: titleObj.title,
        kind: titleObj.kind,
        source: titleObj.source,
        id: providerId || '',
        apiId: titleObj.apiId,
        anilistId: titleObj.anilistId,
        malId: titleObj.malId,
        format: titleObj.format,
        year: titleObj.year,
        rating: titleObj.rating,
        overview: titleObj.overview,
        poster: titleObj.poster,
        backdrop: titleObj.backdrop,
        episodes: titleObj.episodes,
        genres: titleObj.genres,
        originLanguage: titleObj.originLanguage || '',
        season: titleObj.season,
        episode: titleObj.episode,
        provider: titleObj.sourceProvider,
        watchedSeconds: Math.max(0, Math.floor(titleObj.watchedSeconds || 0)),
        durationSeconds: Math.max(0, Math.floor(titleObj.durationSeconds || 0)),
        updatedAt: Date.now(),
      };

      setContinueProgress((prev) => {
        const next = { ...prev, [titleObj.title]: entry };
        saveContinueProgress(next);
        return next;
      });

      setWatchingSet((prev) => {
        if (prev.has(titleObj.title)) return prev;
        const next = new Set(prev);
        next.add(titleObj.title);
        saveList('watching', next);
        return next;
      });
    },
    []
  );

  // Cloud Account Auth & Live Firestore Sync
  const latestLocalSnapshotRef = useRef<CloudLibrarySnapshot>({
    watching: [],
    later: [],
    favorites: [],
    history: [],
    continueProgress: {},
    watchedEpisodes: {},
    titleCache: {},
    ratings: {},
    customLists: [],
  });
  latestLocalSnapshotRef.current = {
    watching: [...watchingSet],
    later: [...laterSet],
    favorites: [...favoritesSet],
    history: [...historySet],
    continueProgress,
    watchedEpisodes: watchedMap,
    titleCache,
    ratings: personalRatings,
    customLists,
  };

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;

    const initAuth = () => {
      void loadFirebaseModule()
        .then((fb) => {
          if (!active) return;

          void fb
            .fetchPublicSiteConfig()
            .then((cfg) => {
              if (!active) return;
              setSiteConfig(cfg);
              saveCachedSiteConfig(cfg);
            })
            .catch(() => {
              // Keep cached/default config when offline
            });

          void fb
            .completeGoogleRedirectSignIn()
            .then((redirectUser) => {
              if (!active || !redirectUser) return;
              showToast('Signed in · Syncing library across devices');
            })
            .catch((err: any) => {
              if (!active) return;
              const code = String(err?.code || '');
              if (code === 'auth/unauthorized-domain') {
                showToast(`Sign-in unavailable on ${window.location.hostname} until domain is authorized in Firebase.`);
              }
            });

          unsub = fb.observeAuth((nextUser) => {
            setOfflineKeyScope(nextUser?.uid || 'device-local');
            setYoruKeyScope(nextUser?.uid || 'installation-local');
            setUser(nextUser);
            setAuthChecked(true);
            if (!nextUser) {
              cloudHydratedRef.current = false;
              cloudExistsRef.current = false;
              lastSyncedSigRef.current = '';
              setCloudSyncing(false);
            }
            if (!visitLoggedRef.current) {
              visitLoggedRef.current = true;
              void fb.recordSiteVisit(
                window.location.pathname,
                detectVisitorDeviceType(),
                Boolean(nextUser)
              );
            }
          });
        })
        .catch(() => {
          setAuthChecked(true);
          // Offline or blocked Firebase; local storage continues normally
        });
    };

    const timer = window.setTimeout(initAuth, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
      unsub?.();
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    let unsub: (() => void) | undefined;
    setCloudSyncing(true);

    void loadFirebaseModule()
      .then((fb) => {
        if (!active) return;
        unsub = fb.subscribeUserLibrary(
          user.uid,
          (remote) => {
            if (!cloudHydratedRef.current) {
              cloudHydratedRef.current = true;
              cloudExistsRef.current = Boolean(remote);
              const merged = fb.mergeCloudAndLocalLibrary(
                latestLocalSnapshotRef.current,
                remote || {
                  watching: [],
                  later: [],
                  favorites: [],
                  history: [],
                  continueProgress: {},
                  watchedEpisodes: {},
                  titleCache: {},
                  ratings: {},
                  customLists: [],
                }
              );
              const boundedMerged = fb.buildBoundedCloudPayload(merged);
              const mergedSig = JSON.stringify(boundedMerged);
              const remoteSig = remote ? JSON.stringify(fb.buildBoundedCloudPayload(remote)) : '';

              lastSyncedSigRef.current = mergedSig;

              const wSet = new Set(boundedMerged.watching);
              const lSet = new Set(boundedMerged.later);
              const fSet = new Set(boundedMerged.favorites);
              const hSet = new Set(boundedMerged.history);
              saveList('watching', wSet);
              saveList('later', lSet);
              saveList('favorites', fSet);
              saveList('history', hSet);
              saveContinueProgress(boundedMerged.continueProgress);
              saveEpisodeWatchState(boundedMerged.watchedEpisodes);
              saveTitleCache(boundedMerged.titleCache);
              savePersonalRatings(boundedMerged.ratings);
              saveCustomLists(boundedMerged.customLists);

              setWatchingSet(wSet);
              setLaterSet(lSet);
              setFavoritesSet(fSet);
              setHistorySet(hSet);
              setContinueProgress(boundedMerged.continueProgress);
              setWatchedMap(boundedMerged.watchedEpisodes);
              setTitleCache(boundedMerged.titleCache);
              setPersonalRatings(boundedMerged.ratings);
              setCustomLists(boundedMerged.customLists);

              if (!remote || mergedSig !== remoteSig) {
                void fb
                  .saveUserLibraryToCloud(user.uid, boundedMerged, Boolean(remote))
                  .then(() => {
                    cloudExistsRef.current = true;
                  })
                  .catch(() => {
                    showToast('Cloud sync failed. Changes saved locally.');
                  })
                  .finally(() => setCloudSyncing(false));
              } else {
                setCloudSyncing(false);
              }
              return;
            }

            if (!remote) {
              setCloudSyncing(false);
              return;
            }

            const boundedRemote = fb.buildBoundedCloudPayload(remote);
            const remoteSig = JSON.stringify(boundedRemote);
            if (remoteSig === lastSyncedSigRef.current) {
              setCloudSyncing(false);
              return;
            }

            lastSyncedSigRef.current = remoteSig;
            const wSet = new Set(boundedRemote.watching);
            const lSet = new Set(boundedRemote.later);
            const fSet = new Set(boundedRemote.favorites);
            const hSet = new Set(boundedRemote.history);
            saveList('watching', wSet);
            saveList('later', lSet);
            saveList('favorites', fSet);
            saveList('history', hSet);
            saveContinueProgress(boundedRemote.continueProgress);
            saveEpisodeWatchState(boundedRemote.watchedEpisodes);
            savePersonalRatings(boundedRemote.ratings);
            saveCustomLists(boundedRemote.customLists);
            setTitleCache((prev) => {
              const combined = { ...prev, ...boundedRemote.titleCache };
              saveTitleCache(combined);
              return combined;
            });

            setWatchingSet(wSet);
            setLaterSet(lSet);
            setFavoritesSet(fSet);
            setHistorySet(hSet);
            setContinueProgress(boundedRemote.continueProgress);
            setWatchedMap(boundedRemote.watchedEpisodes);
            setPersonalRatings(boundedRemote.ratings);
            setCustomLists(boundedRemote.customLists);
            setCloudSyncing(false);
          },
          () => {
            setCloudSyncing(false);
            showToast('Could not read cloud library. Using local storage.');
          }
        );
      })
      .catch(() => {
        setCloudSyncing(false);
      });

    return () => {
      active = false;
      unsub?.();
    };
  }, [user, showToast]);

  useEffect(() => {
    if (!user || !cloudHydratedRef.current) return;
    const snapshot: CloudLibrarySnapshot = {
      watching: [...watchingSet],
      later: [...laterSet],
      favorites: [...favoritesSet],
      history: [...historySet],
      continueProgress,
      watchedEpisodes: watchedMap,
      titleCache,
      ratings: personalRatings,
      customLists,
    };

    const timer = window.setTimeout(() => {
      void loadFirebaseModule().then((fb) => {
        const bounded = fb.buildBoundedCloudPayload(snapshot);
        const sig = JSON.stringify(bounded);
        if (sig === lastSyncedSigRef.current) return;

        setCloudSyncing(true);
        lastSyncedSigRef.current = sig;
        void fb
          .saveUserLibraryToCloud(user.uid, bounded, cloudExistsRef.current)
          .then(() => {
            cloudExistsRef.current = true;
          })
          .catch(() => {
            lastSyncedSigRef.current = '';
            showToast('Cloud sync failed. Changes saved locally.');
          })
          .finally(() => {
            setCloudSyncing(false);
          });
      });
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    user,
    watchingSet,
    laterSet,
    favoritesSet,
    historySet,
    continueProgress,
    watchedMap,
    titleCache,
    personalRatings,
    customLists,
    showToast,
  ]);

  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    try {
      const fb = await loadFirebaseModule();
      const signedInUser = await fb.signInWithGoogle();
      if (signedInUser) {
        showToast('Signed in · Syncing library across devices');
      }
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        // User dismissed popup
      } else if (code === 'auth/unauthorized-domain') {
        showToast(`Sign-in blocked on ${window.location.hostname}. Authorize this domain in Firebase Auth.`);
      } else if (code === 'auth/popup-blocked') {
        showToast('Popup blocked by browser. Allow popups or try again.');
      } else {
        showToast('Google sign-in failed. Please try again.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, [showToast]);

  const handleSignOut = useCallback(async () => {
    setAuthBusy(true);
    try {
      const fb = await loadFirebaseModule();
      await fb.signOutAccount();
      showToast('Signed out of cloud sync');
    } catch {
      showToast('Could not sign out right now.');
    } finally {
      setAuthBusy(false);
    }
  }, [showToast]);

  // Open Detail View
  const openDetails = useCallback(
    (item: MediaItem, replaceStack = false) => {
      rememberTitles([item]);
      setHistorySet((prev) => {
        const next = new Set(prev);
        next.delete(item.title);
        next.add(item.title);
        saveList('history', next);
        return next;
      });
      if (replaceStack || viewMode !== 'detail') {
        if (!replaceStack) {
          setReturnModeAfterDetail(viewMode === 'library' ? 'library' : 'home');
        }
        setDetailStack([item]);
      } else {
        setDetailStack((prev) => {
          const top = prev[prev.length - 1];
          if (top && top.kind === item.kind && String(top.id) === String(item.id)) {
            return prev;
          }
          return [...prev, item];
        });
      }
      setViewMode('detail');
      window.scrollTo(0, 0);
    },
    [rememberTitles, viewMode]
  );

  const closeDetails = useCallback(() => {
    setDetailStack((prev) => {
      if (prev.length > 1) {
        return prev.slice(0, -1);
      }
      setViewMode(returnModeAfterDetail);
      return [];
    });
    window.scrollTo(0, 0);
  }, [returnModeAfterDetail]);

  // Open Player View
  const openPlayer = useCallback(
    (
      item: MediaItem | ContinueProgressEntry,
      seasonOverride?: number,
      episodeOverride?: number,
      options?: { preferOffline?: boolean }
    ) => {
      const saved = continueProgress[item.title];
      const season = seasonOverride ?? saved?.season ?? 1;
      const episode = episodeOverride ?? saved?.episode ?? 1;
      const samePos =
        saved &&
        Number(saved.season) === Number(season) &&
        Number(saved.episode) === Number(episode);
      const watched = samePos ? Number(saved?.watchedSeconds || 0) : 0;
      const duration = samePos ? Number(saved?.durationSeconds || 0) : 0;

      const disabled = new Set(siteConfig.disabledServers || []);
      const isAnimePref = isAnimeCompatibleTitle(item);
      const preferredDefault: PlayerSourceId = isAnimePref
        ? siteConfig.defaultAnimeServer || 'witanime'
        : siteConfig.defaultFilmServer || 'vidy';
      const savedProvider = saved?.provider && !disabled.has(saved.provider as PlayerSourceId)
        ? (saved.provider as PlayerSourceId)
        : null;
      const resolvedProvider: PlayerSourceId =
        savedProvider ||
        (!disabled.has(preferredDefault)
          ? preferredDefault
          : ALL_PLAYER_SERVERS.find(
              (s) => !disabled.has(s.id) && isSourceVisibleForKind(s.id, item.kind, item)
            )?.id || preferredDefault);

      const mediaApiId = String((item as MediaItem).apiId || item.id || '');
      const mediaAnilistId = String(
        item.anilistId || (item.source === 'AniList' ? item.id : '') || ''
      );

      const playerObj: CurrentPlayerTitle = {
        title: item.title,
        altTitles: 'altTitles' in item && Array.isArray(item.altTitles) ? item.altTitles : undefined,
        kind: item.kind,
        source: item.source || '',
        sourceProvider: resolvedProvider,
        watchedSeconds: watched,
        durationSeconds: duration,
        resumePending: watched > 0,
        apiId: mediaApiId,
        anilistId: mediaAnilistId,
        malId: String(item.malId || (item.source === 'Jikan' ? item.id : '') || ''),
        witanimeSlug: String(
          item.witanimeSlug || (item.source === 'WitAnime' ? item.id : '') || ''
        ),
        witanimeUrl: String(item.witanimeUrl || ''),
        format: item.format || '',
        season: Math.max(1, Number(season) || 1),
        episode: Math.max(1, Number(episode) || 1),
        year: item.year || '',
        rating: item.rating || '',
        overview: item.overview || '',
        poster: item.poster || '',
        backdrop: item.backdrop || '',
        episodes: Number(item.episodes) || 0,
        genres: item.genres || [],
        originLanguage: item.originLanguage || '',
        preferOffline: Boolean(options?.preferOffline),
      };

      setHistorySet((prev) => {
        const next = new Set(prev);
        next.delete(item.title);
        next.add(item.title);
        saveList('history', next);
        return next;
      });

      setReturnModeAfterPlayer(viewMode === 'detail' ? 'detail' : viewMode === 'library' ? 'library' : 'home');
      setCurrentPlayerTitle(playerObj);
      persistPlayerProgress(playerObj);
      setViewMode('player');
      window.scrollTo(0, 0);
    },
    [
      continueProgress,
      persistPlayerProgress,
      siteConfig.defaultAnimeServer,
      siteConfig.defaultFilmServer,
      siteConfig.disabledServers,
      viewMode,
    ]
  );

  const handlePlayOfflineRecord = useCallback(
    (rec: OfflineVideoRecord) => {
      const existing = libraryLookup.get(rec.title);
      if (existing) {
        openPlayer(existing, rec.season, rec.episode, { preferOffline: true });
        return;
      }
      const idParts = rec.watchIdentity.split(':');
      const source =
        idParts[1] === 'AniList' || idParts[1] === 'TMDB' || idParts[1] === 'Jikan' || idParts[1] === 'WitAnime'
          ? idParts[1]
          : rec.kind === 'Anime'
            ? 'AniList'
            : 'TMDB';
      const rawId = idParts.slice(2).join(':') || rec.title;
      const fallbackItem: MediaItem = {
        id: rawId,
        apiId: source === 'TMDB' ? rawId : '',
        anilistId: source === 'AniList' ? rawId : '',
        ...(source === 'WitAnime' ? { witanimeSlug: rawId } : {}),
        title: rec.title,
        kind: rec.kind,
        source,
        format: rec.format,
        year: rec.year,
        rating: '',
        overview: '',
        poster: rec.poster,
        backdrop: '',
        genres: rec.genres || [],
      };
      openPlayer(fallbackItem, rec.season, rec.episode, { preferOffline: true });
    },
    [libraryLookup, openPlayer]
  );

  // Record initial play and any in-player server switches (deduped per title+server/session)
  useEffect(() => {
    if (viewMode !== 'player' || !currentPlayerTitle?.title || !currentPlayerTitle?.sourceProvider) {
      return;
    }
    const mediaId =
      currentPlayerTitle.kind === 'Anime'
        ? currentPlayerTitle.anilistId || currentPlayerTitle.apiId
        : currentPlayerTitle.apiId;
    void loadFirebaseModule().then((fb) => {
      void fb.recordPlayEvent(
        currentPlayerTitle.kind,
        mediaId || currentPlayerTitle.title,
        currentPlayerTitle.title,
        currentPlayerTitle.sourceProvider
      );
    });
  }, [
    viewMode,
    currentPlayerTitle?.title,
    currentPlayerTitle?.kind,
    currentPlayerTitle?.apiId,
    currentPlayerTitle?.anilistId,
    currentPlayerTitle?.sourceProvider,
  ]);

  const handlePlayerProgressTick = useCallback(
    (pos: { season?: number; episode?: number; currentTime?: number; duration?: number }, force = false) => {
      setCurrentPlayerTitle((prev) => {
        if (!prev) return prev;
        const repSeason = Number(pos.season);
        const repEp = Number(pos.episode);
        const hasRepSeason = Number.isFinite(repSeason) && repSeason > 0;
        const hasRepEp = Number.isFinite(repEp) && repEp > 0;

        if (hasRepEp) {
          const sameSeason =
            prev.kind !== 'Series' || !hasRepSeason || repSeason === prev.season;
          const matchesCurrent = sameSeason && repEp === prev.episode;
          const isSequentialAdvance =
            sameSeason && repEp === prev.episode + 1 && prev.watchedSeconds >= 20;
          if (!matchesCurrent && !isSequentialAdvance) {
            return prev;
          }
        } else if (prev.kind === 'Series' && hasRepSeason && repSeason !== prev.season) {
          return prev;
        }

        const nextSeason =
          prev.kind === 'Series' && hasRepSeason ? repSeason : prev.season;
        const nextEp = hasRepEp ? repEp : prev.episode;
        const changed = nextSeason !== prev.season || nextEp !== prev.episode;

        let nextWatched = changed ? 0 : prev.watchedSeconds;
        let nextDuration = changed ? 0 : prev.durationSeconds;
        let nextResumePending = changed ? false : prev.resumePending;

        const watched = Number(pos.currentTime);
        if (Number.isFinite(watched) && watched >= 0 && (!nextResumePending || watched >= nextWatched - 3)) {
          nextWatched = watched;
          nextResumePending = false;
        }
        const duration = Number(pos.duration);
        if (Number.isFinite(duration) && duration > 0) nextDuration = duration;

        const updated: CurrentPlayerTitle = {
          ...prev,
          season: nextSeason,
          episode: nextEp,
          watchedSeconds: nextWatched,
          durationSeconds: nextDuration,
          resumePending: nextResumePending,
        };

        if (nextDuration > 0 && nextWatched / nextDuration >= 0.9) {
          markEpisodeComplete(updated);
        }

        const now = Date.now();
        if (force || now - lastProgressSaveRef.current >= 4000) {
          lastProgressSaveRef.current = now;
          persistPlayerProgress(updated);
        }
        return updated;
      });
    },
    [markEpisodeComplete, persistPlayerProgress]
  );

  const handleUpdatePlayerTitleState = useCallback(
    (updater: (prev: CurrentPlayerTitle) => CurrentPlayerTitle) => {
      setCurrentPlayerTitle((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (next === prev) return prev;
        persistPlayerProgress(next);
        return next;
      });
    },
    [persistPlayerProgress]
  );

  const handlePlayerEpisodeEnded = useCallback(() => {
    setCurrentPlayerTitle((prev) => {
      if (prev) markEpisodeComplete(prev);
      return prev;
    });
  }, [markEpisodeComplete]);

  // Library Export & Import Backup
  const handleExportBackup = useCallback(() => {
    const payload = buildBackupPayload({
      watching: watchingSet,
      later: laterSet,
      favorites: favoritesSet,
      history: historySet,
      continueProgress,
      watchedEpisodes: watchedMap,
      titleCache,
      ratings: personalRatings,
      customLists,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `diynosk-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast('Library backup exported');
  }, [
    watchingSet,
    laterSet,
    favoritesSet,
    historySet,
    continueProgress,
    watchedMap,
    titleCache,
    personalRatings,
    customLists,
    showToast,
  ]);

  const handleImportBackup = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const payload = parseBackupPayload(text);
        if (!payload) {
          showToast('Invalid backup file. Choose a DIYNOSK JSON backup.');
          return;
        }

        const mergeSet = (current: Set<string>, incoming: string[], tab: LibraryTab) => {
          const next = new Set(current);
          for (const title of incoming) next.add(title);
          saveList(tab, next);
          return next;
        };

        setWatchingSet((prev) => mergeSet(prev, payload.lists.watching, 'watching'));
        setLaterSet((prev) => mergeSet(prev, payload.lists.later, 'later'));
        setFavoritesSet((prev) => mergeSet(prev, payload.lists.favorites, 'favorites'));
        setHistorySet((prev) => mergeSet(prev, payload.lists.history, 'history'));

        setTitleCache((prev) => {
          const next = { ...prev, ...payload.titleCache };
          saveTitleCache(next);
          return next;
        });

        setContinueProgress((prev) => {
          const next = { ...prev };
          for (const [title, entry] of Object.entries(payload.continueProgress)) {
            const existing = next[title];
            if (!existing || Number(entry.updatedAt || 0) >= Number(existing.updatedAt || 0)) {
              next[title] = entry;
            }
          }
          saveContinueProgress(next);
          return next;
        });

        setWatchedMap((prev) => {
          const next: EpisodeWatchMap = { ...prev };
          for (const [identity, eps] of Object.entries(payload.watchedEpisodes)) {
            next[identity] = { ...(next[identity] || {}), ...eps };
          }
          saveEpisodeWatchState(next);
          return next;
        });

        if (payload.ratings && Object.keys(payload.ratings).length > 0) {
          setPersonalRatings((prev) => {
            const next = { ...prev, ...payload.ratings };
            savePersonalRatings(next);
            return next;
          });
        }

        if (payload.customLists && payload.customLists.length > 0) {
          setCustomLists((prev) => {
            const map = new Map<string, CustomUserList>();
            for (const l of prev) map.set(l.id, l);
            for (const incoming of payload.customLists || []) {
              const existing = map.get(incoming.id);
              if (!existing) {
                map.set(incoming.id, incoming);
              } else {
                const mergedItems = [...new Set([...existing.items, ...incoming.items])].slice(0, 250);
                map.set(incoming.id, {
                  ...(incoming.updatedAt >= existing.updatedAt ? incoming : existing),
                  items: mergedItems,
                });
              }
            }
            const next = [...map.values()].slice(0, 30);
            saveCustomLists(next);
            return next;
          });
        }

        const restoredCount = new Set([
          ...payload.lists.watching,
          ...payload.lists.later,
          ...payload.lists.favorites,
          ...payload.lists.history,
          ...(payload.customLists || []).flatMap((l) => l.items),
        ]).size;
        showToast(
          restoredCount > 0
            ? `Backup restored (${restoredCount} title${restoredCount === 1 ? '' : 's'} merged)`
            : 'Watch progress & episode history restored'
        );
      } catch {
        showToast('Could not read that backup file.');
      }
    },
    [showToast]
  );

  // Navigation Handlers
  const handleGoHome = useCallback(() => {
    popstateActiveRef.current = false;
    routeAbortRef.current?.abort();
    setRouteHydrating(false);
    setSearchQuery('');
    setSearchPageActive(false);
    setSearchType('All');
    setSearchOrigin('All');
    setBrowseType('All');
    setHomeTrendingBrowse(false);
    setHomeGenre('All');
    setHomeOrigin('All');
    setHomeExplicit('All');
    setHomeYear('All');
    setHomeRating('0');
    setHomeSort('trending');
    setCurrentPage(1);
    setDetailStack([]);
    setCurrentPlayerTitle(null);
    setViewMode('home');
    window.scrollTo(0, 0);
  }, []);

  const handleSelectKind = useCallback((kind: MediaKind) => {
    popstateActiveRef.current = false;
    routeAbortRef.current?.abort();
    setRouteHydrating(false);
    setSearchQuery('');
    setSearchPageActive(false);
    setBrowseType(kind);
    setHomeTrendingBrowse(false);
    setHomeGenre('All');
    setHomeOrigin('All');
    setHomeExplicit('All');
    setHomeYear('All');
    setHomeRating('0');
    setHomeSort('trending');
    setCurrentPage(1);
    setDetailStack([]);
    setCurrentPlayerTitle(null);
    setViewMode('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleOpenLibrary = useCallback(() => {
    popstateActiveRef.current = false;
    routeAbortRef.current?.abort();
    setRouteHydrating(false);
    setSearchQuery('');
    setSearchPageActive(false);
    setDetailStack([]);
    setCurrentPlayerTitle(null);
    setViewMode('library');
    window.scrollTo(0, 0);
  }, []);

  const handleOpenOwner = useCallback(() => {
    if (!isOwnerRef.current) return;
    popstateActiveRef.current = false;
    routeAbortRef.current?.abort();
    setRouteHydrating(false);
    setSearchQuery('');
    setSearchPageActive(false);
    setDetailStack([]);
    setCurrentPlayerTitle(null);
    setViewMode('owner');
    window.scrollTo(0, 0);
  }, []);

  const handleAdvancedSubmit = (values: AdvancedSearchValues) => {
    setAdvancedOpen(false);
    setSearchType(values.type);
    if (values.query) {
      setRecentSearches(saveRecentSearch(values.query));
      setSearchGenre(values.genre);
      setSearchOrigin(values.type === 'Anime' ? 'All' : values.origin || 'All');
      setSearchYear('All');
      pendingSearchYearRef.current = values.year;
      setSearchRating(values.rating);
      setSearchSort(values.sort === 'trending' ? 'relevance' : values.sort);
      setSearchQuery(values.query);
      setSearchPageActive(true);
      setViewMode('home');
      return;
    }
    setSearchQuery('');
    setSearchPageActive(false);
    setBrowseType(values.type);
    setHomeTrendingBrowse(false);
    setHomeGenre(values.genre);
    setHomeOrigin(values.type === 'Anime' ? 'All' : values.origin || 'All');
    setHomeYear(values.year || 'All');
    setHomeRating(values.rating);
    setHomeSort(values.sort);
    setCurrentPage(1);
    setViewMode('home');
  };

  const pickSurpriseTitle = useCallback((): MediaItem | null => {
    const activePool = isFilteringHome && filteredBrowseItems.length > 0 ? filteredBrowseItems : allBrowsePool;
    const safePool = activePool.filter((item) => !isAdultAnimeItem(item) && (item.poster || item.backdrop));
    if (safePool.length === 0) {
      showToast('Titles are still loading. Try again in a moment.');
      return null;
    }
    const acclaimed = safePool.filter((item) => Number(item.rating || 0) >= 7.0);
    const basePool = acclaimed.length >= 4 ? acclaimed : safePool;
    const filteredRepeat =
      basePool.length > 1
        ? basePool.filter((item) => item.title !== lastSurpriseTitleRef.current)
        : basePool;
    const pick = filteredRepeat[Math.floor(Math.random() * filteredRepeat.length)] || null;
    if (pick) {
      lastSurpriseTitleRef.current = pick.title;
      showToast(`Surprise pick: ${pick.title}`);
    }
    return pick;
  }, [isFilteringHome, filteredBrowseItems, allBrowsePool, showToast]);

  const handleSurpriseMe = useCallback(() => {
    const pick = pickSurpriseTitle();
    if (pick) openDetails(pick);
  }, [pickSurpriseTitle, openDetails]);

  // Pagination logic for browse mode
  const canLoadMoreCategory = useMemo(() => {
    if (getCategoryFeedPageState(browseType).hasMore) return true;
    return (
      browseType === 'Anime' &&
      ['Explicit', 'Ecchi', 'Hentai', 'Adult'].includes(homeExplicit) &&
      getExplicitAnimePageState().hasMore
    );
  }, [browseType, homeExplicit, categoryItems.length]);

  const totalPages = Math.max(1, Math.ceil(filteredBrowseItems.length / pageSize));
  const safePage = Math.max(1, Math.min(currentPage, totalPages));
  const pagedItems = filteredBrowseItems.slice((safePage - 1) * pageSize, safePage * pageSize);

  const handlePageSelect = async (targetPage: number) => {
    if (targetPage <= totalPages && !(targetPage === totalPages && filteredBrowseItems.length < targetPage * pageSize && canLoadMoreCategory)) {
      setCurrentPage(targetPage);
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      return;
    }
    if (!canLoadMoreCategory || pageLoading) return;
    setPageLoading(true);
    setPageError(false);
    try {
      const additions = await fetchNextCategoryFeedPage(browseType);
      let explicitAdditions: MediaItem[] = [];
      if (browseType === 'Anime' && ['Explicit', 'Ecchi', 'Hentai', 'Adult'].includes(homeExplicit)) {
        explicitAdditions = await fetchNextExplicitAnimePage();
      }
      const nextAll = mergeApiFeedItems(categoryItems, [...additions, ...explicitAdditions]);
      rememberTitles(nextAll);
      setCategoryItems(nextAll);
      setCurrentPage(targetPage);
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    } catch {
      setPageError(true);
    } finally {
      setPageLoading(false);
    }
  };

  const isSearchActive = Boolean(searchQuery.trim()) && searchPageActive && viewMode === 'home';
  const topBarActiveView =
    viewMode === 'owner'
      ? 'owner'
      : viewMode === 'player'
        ? 'player'
        : viewMode === 'detail'
          ? 'detail'
          : viewMode === 'library'
            ? 'library'
            : viewMode === 'legal' || viewMode === 'not-found'
              ? 'browse'
              : isSearchActive
                ? 'search'
                : isFilteringHome
                  ? 'browse'
                  : 'home';

  const currentDetailItem = detailStack[detailStack.length - 1] || null;

  const handlePlayerBack = useCallback(() => {
    if (currentPlayerTitle) persistPlayerProgress(currentPlayerTitle);
    setViewMode(
      returnModeAfterPlayer === 'detail' && detailStack.length > 0
        ? 'detail'
        : returnModeAfterPlayer === 'library'
          ? 'library'
          : 'home'
    );
    setCurrentPlayerTitle(null);
  }, [currentPlayerTitle, persistPlayerProgress, returnModeAfterPlayer, detailStack.length]);

  const handleSpatialBack = useCallback(() => {
    if (selectedCast) {
      setSelectedCast(null);
      return true;
    }
    if (trailerItem) {
      setTrailerItem(null);
      return true;
    }
    if (advancedOpen) {
      setAdvancedOpen(false);
      return true;
    }
    if (viewMode === 'player') {
      if (playerBackHandlerRef.current?.()) {
        return true;
      }
      handlePlayerBack();
      return true;
    }
    if (viewMode === 'detail') {
      closeDetails();
      return true;
    }
    if (tvOverlayOpen) {
      if (tvBackHandlerRef.current?.()) {
        return true;
      }
      closeTvMode();
      return true;
    }
    if (viewMode === 'owner' || viewMode === 'library' || viewMode === 'legal' || viewMode === 'not-found') {
      handleGoHome();
      return true;
    }
    if (isSearchActive) {
      setSearchQuery('');
      setSearchPageActive(false);
      setSearchType('All');
      setSearchGenre('All');
      setSearchOrigin('All');
      setSearchYear('All');
      setSearchRating('0');
      setSearchSort('relevance');
      return true;
    }
    if (isFilteringHome) {
      handleGoHome();
      return true;
    }
    return false;
  }, [
    selectedCast,
    trailerItem,
    advancedOpen,
    tvOverlayOpen,
    closeTvMode,
    viewMode,
    handlePlayerBack,
    closeDetails,
    handleGoHome,
    isSearchActive,
    isFilteringHome,
  ]);

  const latestHandleSpatialBackRef = useRef(handleSpatialBack);
  latestHandleSpatialBackRef.current = handleSpatialBack;

  useEffect(() => {
    const win = window as Window & { __diynoskHandleBack?: () => boolean };
    win.__diynoskHandleBack = () => latestHandleSpatialBackRef.current();
    return () => {
      delete win.__diynoskHandleBack;
    };
  }, []);

  useSpatialNavigation(handleSpatialBack, siteConfig.enableTvMode ? openTvMode : undefined);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 640px)');
    const evaluate = () => {
      const wasTv = prevLargeScreenRef.current;
      const isTv = siteConfig.enableTvMode && mq.matches && detectTvBrowser(loadTvModePreference());
      prevLargeScreenRef.current = isTv;
      if (!wasTv && isTv && viewMode === 'home' && !isSearchActive && !isFilteringHome) {
        setTvOverlayOpen(true);
      } else if (!mq.matches || !siteConfig.enableTvMode) {
        setTvOverlayOpen(false);
      }
    };
    mq.addEventListener('change', evaluate);
    window.addEventListener('resize', evaluate);
    return () => {
      mq.removeEventListener('change', evaluate);
      window.removeEventListener('resize', evaluate);
    };
  }, [viewMode, isSearchActive, isFilteringHome, siteConfig.enableTvMode]);

  // Real History API URL Routing & Cold-Load Deep-Link Hydration
  const routeAbortRef = useRef<AbortController | null>(null);
  const libraryLookupRef = useRef(libraryLookup);
  libraryLookupRef.current = libraryLookup;
  const openDetailsRef = useRef(openDetails);
  openDetailsRef.current = openDetails;
  const openPlayerRef = useRef(openPlayer);
  openPlayerRef.current = openPlayer;

  const applyUrlLocation = useCallback(
    (pathname: string, search: string) => {
      routeAbortRef.current?.abort();
      const path = pathname.replace(/\/+$/, '') || '/';
      const params = new URLSearchParams(search);

      const rawTitleMatch = path.match(/^\/title\/(movie|tv|anime)\/([a-zA-Z0-9][a-zA-Z0-9-]*)$/);
      const rawWatchMatch = path.match(/^\/watch\/(movie|tv|anime)\/([a-zA-Z0-9][a-zA-Z0-9-]*)(?:\/(\d+)(?:\/(\d+))?)?$/);
      const titleMatch =
        rawTitleMatch && (rawTitleMatch[1] === 'anime' || /^\d+$/.test(rawTitleMatch[2]))
          ? rawTitleMatch
          : null;
      const watchMatch =
        rawWatchMatch && (rawWatchMatch[1] === 'anime' || /^\d+$/.test(rawWatchMatch[2]))
          ? rawWatchMatch
          : null;

      if (titleMatch || watchMatch) {
        const match = (watchMatch || titleMatch)!;
        const routeKind = match[1] as 'movie' | 'tv' | 'anime';
        const routeId = match[2];
        const expectedKind: MediaKind = routeKind === 'movie' ? 'Film' : routeKind === 'tv' ? 'Series' : 'Anime';
        const seasonArg = watchMatch && routeKind === 'tv' && match[3] ? Math.max(1, Number(match[3])) : 1;
        const epArg = watchMatch
          ? routeKind === 'tv'
            ? Math.max(1, Number(match[4] || 1))
            : routeKind === 'anime'
              ? Math.max(1, Number(match[3] || 1))
              : 1
          : 1;

        let localMatch: MediaItem | undefined;
        for (const item of libraryLookupRef.current.values()) {
          const itemId =
            item.kind === 'Anime'
              ? String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '')
              : String(item.apiId || item.id || '');
          const witSlug =
            item.kind === 'Anime'
              ? String(item.witanimeSlug || (item.source === 'WitAnime' ? item.id : '') || '')
              : '';
          if (item.kind === expectedKind && (itemId === routeId || (witSlug && witSlug === routeId))) {
            localMatch = item;
            break;
          }
        }

        const finishRoute = (item: MediaItem) => {
          rememberTitles([item]);
          setRouteHydrating(false);
          if (watchMatch) {
            setDetailStack([item]);
            setReturnModeAfterPlayer('detail');
            openPlayerRef.current(item, seasonArg, epArg);
          } else {
            openDetailsRef.current(item, true);
          }
        };

        if (localMatch) {
          finishRoute(localMatch);
          return;
        }

        const controller = new AbortController();
        routeAbortRef.current = controller;
        setRouteHydrating(true);
        fetchMediaByRouteId(routeKind, routeId, controller.signal)
          .then((fetched) => {
            if (controller.signal.aborted) return;
            if (!fetched) {
              setRouteHydrating(false);
              setViewMode('home');
              showToast('Could not find that shared title.');
              return;
            }
            finishRoute(fetched);
          })
          .catch(() => {
            if (!controller.signal.aborted) {
              setRouteHydrating(false);
              setViewMode('home');
              showToast('Could not load shared title.');
            }
          });
        return;
      }

      setRouteHydrating(false);
      setDetailStack([]);
      setCurrentPlayerTitle(null);

      if (path === '/privacy' || path === '/terms' || path === '/dmca') {
        setSearchPageActive(false);
        setLegalPage(path.slice(1) as LegalPageKind);
        setViewMode('legal');
        return;
      }

      if (path === '/library') {
        const tab = params.get('tab') as LibraryTab | null;
        if (tab && ['watching', 'later', 'favorites', 'history'].includes(tab)) {
          setActiveLibraryTab(tab);
        }
        setSearchPageActive(false);
        setViewMode('library');
        return;
      }

      if (path === '/search') {
        const q = params.get('q') || '';
        const t = params.get('type') as 'All' | MediaKind | null;
        if (t && ['All', 'Film', 'Series', 'Anime'].includes(t)) {
          setSearchType(t);
        } else {
          setSearchType('All');
        }
        setSearchQuery(q);
        setSearchPageActive(Boolean(q.trim()));
        setViewMode('home');
        return;
      }

      setSearchQuery('');
      setSearchPageActive(false);

      if (path === '/owner' || path === '/waifu-hub') {
        setSearchPageActive(false);
        if (isOwnerRef.current) {
          setViewMode('owner');
        } else if (authCheckedRef.current) {
          setBrowseType('All');
          setNotFoundPath(path);
          setViewMode('not-found');
        }
        return;
      }

      if (path === '/' || path === '/index.html') {
        setViewMode('home');
        setBrowseType('All');
        setHomeTrendingBrowse(false);
        setHomeGenre('All');
        setHomeOrigin('All');
        setHomeExplicit('All');
        setHomeYear('All');
        setHomeRating('0');
        setHomeSort('trending');
      } else if (path === '/tv') {
        setViewMode('home');
        setBrowseType('All');
        setHomeTrendingBrowse(false);
        setHomeGenre('All');
        setHomeOrigin('All');
        setHomeExplicit('All');
        setHomeYear('All');
        setHomeRating('0');
        setHomeSort('trending');
        setTvOverlayOpen(enableTvModeRef.current);
      } else if (path === '/movies') {
        setViewMode('home');
        setBrowseType('Film');
      } else if (path === '/series') {
        setViewMode('home');
        setBrowseType('Series');
      } else if (path === '/anime') {
        setViewMode('home');
        setBrowseType('Anime');
      } else {
        setBrowseType('All');
        setNotFoundPath(path);
        setViewMode('not-found');
      }
    },
    [rememberTitles, showToast]
  );

  useEffect(() => {
    if (!initialRouteParsedRef.current) {
      initialRouteParsedRef.current = true;
      popstateActiveRef.current = true;
      applyUrlLocation(window.location.pathname, window.location.search);
    }
    const onPopState = () => {
      popstateActiveRef.current = true;
      applyUrlLocation(window.location.pathname, window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      routeAbortRef.current?.abort();
    };
  }, [applyUrlLocation]);

  useEffect(() => {
    if (!authChecked) return;
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/owner' || path === '/waifu-hub') {
      if (isOwner) {
        if (viewModeRef.current !== 'owner') {
          setViewMode('owner');
        }
      } else if (viewModeRef.current === 'owner') {
        setViewMode('home');
      } else if (viewModeRef.current !== 'not-found') {
        setNotFoundPath(path);
        setViewMode('not-found');
      }
      return;
    }
    if (viewModeRef.current === 'owner' && !isOwner) {
      setViewMode('home');
    }
  }, [authChecked, isOwner]);

  useEffect(() => {
    if (routeHydrating) return;
    const currentNormalizedPath = window.location.pathname.replace(/\/+$/, '');
    const pendingOwnerDeepLink =
      !authChecked &&
      (currentNormalizedPath === '/owner' || currentNormalizedPath === '/waifu-hub');
    if (pendingOwnerDeepLink) return;

    const toRouteKind = (k: MediaKind) => (k === 'Film' ? 'movie' : k === 'Series' ? 'tv' : 'anime');
    let nextUrl = '/';
    let nextTitle = 'DIYNOSK — Films, Series & Anime';

    if (viewMode === 'player' && currentPlayerTitle) {
      const rk = toRouteKind(currentPlayerTitle.kind);
      const id =
        currentPlayerTitle.kind === 'Anime'
          ? String(currentPlayerTitle.anilistId || currentPlayerTitle.witanimeSlug || '')
          : String(currentPlayerTitle.apiId || '');
      const validRouteId =
        currentPlayerTitle.kind === 'Anime' ? /^[a-z0-9][a-z0-9-]*$/i.test(id) : /^\d+$/.test(id);
      if (validRouteId) {
        if (currentPlayerTitle.kind === 'Series') {
          nextUrl = `/watch/tv/${id}/${currentPlayerTitle.season}/${currentPlayerTitle.episode}`;
        } else if (currentPlayerTitle.kind === 'Anime' && currentPlayerTitle.format !== 'MOVIE') {
          nextUrl = `/watch/anime/${id}/${currentPlayerTitle.episode}`;
        } else {
          nextUrl = `/watch/${rk}/${id}`;
        }
      }
      nextTitle = `Watch ${currentPlayerTitle.title} · DIYNOSK`;
    } else if (viewMode === 'detail' && currentDetailItem) {
      const rk = toRouteKind(currentDetailItem.kind);
      const id =
        currentDetailItem.kind === 'Anime'
          ? String(
              currentDetailItem.anilistId ||
                (currentDetailItem.source === 'AniList' ? currentDetailItem.id : '') ||
                currentDetailItem.witanimeSlug ||
                (currentDetailItem.source === 'WitAnime' ? currentDetailItem.id : '') ||
                ''
            )
          : String(currentDetailItem.apiId || currentDetailItem.id || '');
      const validRouteId =
        currentDetailItem.kind === 'Anime' ? /^[a-z0-9][a-z0-9-]*$/i.test(id) : /^\d+$/.test(id);
      if (validRouteId) {
        nextUrl = `/title/${rk}/${id}`;
      }
      nextTitle = `${currentDetailItem.title} · DIYNOSK`;
    } else if (viewMode === 'legal') {
      nextUrl = `/${legalPage}`;
      nextTitle =
        legalPage === 'privacy'
          ? 'Privacy Policy · DIYNOSK'
          : legalPage === 'terms'
            ? 'Terms of Use · DIYNOSK'
            : 'DMCA & Content Notice · DIYNOSK';
    } else if (viewMode === 'not-found') {
      nextUrl = notFoundPath || window.location.pathname;
      nextTitle = 'Page Not Found · DIYNOSK';
    } else if (viewMode === 'owner') {
      nextUrl = dashboardMeta.routePath;
      nextTitle = dashboardMeta.documentTitle;
    } else if (viewMode === 'library') {
      nextUrl = activeLibraryTab !== 'watching' ? `/library?tab=${activeLibraryTab}` : '/library';
      nextTitle = 'My Library · DIYNOSK';
    } else if (isSearchActive) {
      const sp = new URLSearchParams({ q: searchQuery.trim() });
      if (searchType !== 'All') sp.set('type', searchType);
      nextUrl = `/search?${sp.toString()}`;
      nextTitle = `Search "${searchQuery.trim()}" · DIYNOSK`;
    } else if (browseType === 'Film') {
      nextUrl = '/movies';
      nextTitle = 'Movies · DIYNOSK';
    } else if (browseType === 'Series') {
      nextUrl = '/series';
      nextTitle = 'Series · DIYNOSK';
    } else if (browseType === 'Anime') {
      nextUrl = '/anime';
      nextTitle = 'Anime · DIYNOSK';
    } else if (tvOverlayOpen && siteConfig.enableTvMode && viewMode === 'home' && !isSearchActive && !isFilteringHome) {
      if (window.location.pathname === '/tv') {
        nextUrl = '/tv';
      }
      nextTitle = 'DIYNOSK TV · Films, Series & Anime';
    }

    const currentSearch = window.location.search;
    if (nextUrl === '/' && /^\?tv=(?:0|1|true|false)\b/i.test(currentSearch)) {
      nextUrl = `/${currentSearch}`;
    }

    document.title = nextTitle;
    const canonicalHref = window.location.origin + nextUrl.split('?')[0];
    let canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonicalLink) {
      canonicalLink = document.createElement('link');
      canonicalLink.rel = 'canonical';
      document.head.appendChild(canonicalLink);
    }
    canonicalLink.href = canonicalHref;

    const ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (ogUrl) {
      ogUrl.content = canonicalHref;
    } else {
      const meta = document.createElement('meta');
      meta.setAttribute('property', 'og:url');
      meta.content = canonicalHref;
      document.head.appendChild(meta);
    }
    const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]');
    if (ogTitle) ogTitle.content = nextTitle;

    if (popstateActiveRef.current) {
      popstateActiveRef.current = false;
      return;
    }

    const currentUrl = window.location.pathname + window.location.search;
    if (nextUrl !== currentUrl) {
      const sameSection =
        (nextUrl.startsWith('/watch/') && currentUrl.startsWith('/watch/')) ||
        (nextUrl.startsWith('/library') && currentUrl.startsWith('/library')) ||
        (nextUrl.startsWith('/search') && currentUrl.startsWith('/search'));
      if (sameSection) {
        window.history.replaceState({}, '', nextUrl);
      } else {
        window.history.pushState({}, '', nextUrl);
      }
    }
  }, [
    authChecked,
    routeHydrating,
    viewMode,
    legalPage,
    notFoundPath,
    currentPlayerTitle,
    currentDetailItem,
    activeLibraryTab,
    isSearchActive,
    isFilteringHome,
    searchQuery,
    searchType,
    browseType,
    tvOverlayOpen,
    siteConfig.enableTvMode,
    dashboardMeta.routePath,
    dashboardMeta.documentTitle,
  ]);

  const originHeadingLabel =
    homeOrigin !== 'All'
      ? ORIGIN_LANGUAGE_OPTIONS.find((opt) => opt.value === homeOrigin)?.label || ''
      : '';

  const browseHeadingLabel =
    browseType === 'Film'
      ? originHeadingLabel
        ? `${originHeadingLabel} Movies`
        : 'Movies'
      : browseType === 'Series'
        ? originHeadingLabel
          ? `${originHeadingLabel} Series`
          : 'Series'
        : browseType === 'Anime'
          ? 'Anime'
          : originHeadingLabel
            ? originHeadingLabel
            : homeTrendingBrowse && homeGenre === 'All'
              ? 'Trending this week'
              : homeGenre !== 'All'
                ? homeGenre
                : 'Browse titles';

  const tvMounted =
    siteConfig.enableTvMode &&
    tvOverlayOpen &&
    !routeHydrating &&
    viewMode !== 'detail' &&
    viewMode !== 'owner';

  const tvActive = tvMounted && viewMode !== 'player';

  const isTvExperience =
    siteConfig.enableTvMode &&
    (tvOverlayOpen || detectTvBrowser(loadTvModePreference()));

  return (
    <div
      className={`min-h-screen w-full max-w-full overflow-x-clip flex flex-col bg-[#070709] text-[#f4f1f0] ${
        !tvActive && viewMode !== 'player' && viewMode !== 'detail' ? 'pb-[76px] md:pb-0' : ''
      }`}
    >
      {!tvActive && viewMode !== 'player' && viewMode !== 'detail' && (
        <TopBar
          activeView={topBarActiveView}
          browseType={browseType}
          overlayHero={!isSearchActive && !isFilteringHome && viewMode === 'home'}
          searchQuery={searchQuery}
          searchType={searchType}
          searchResults={searchItems}
          searchLoading={searchLoading}
          searchPageActive={isSearchActive}
          recentSearches={recentSearches}
          user={user}
          authBusy={authBusy}
          isOwner={isOwner}
          ownerLabel={dashboardMeta.navLabel}
          onSignIn={() => void handleSignIn()}
          onShowToast={showToast}
          onGoHome={handleGoHome}
          onSelectKind={handleSelectKind}
          onOpenLibrary={handleOpenLibrary}
          onOpenOwner={handleOpenOwner}
          onSearchChange={(val) => {
            setSearchQuery(val);
            if (!val.trim()) setSearchPageActive(false);
          }}
          onSearchTypeChange={setSearchType}
          onSelectSearchResult={(item) => {
            if (searchQuery.trim()) {
              setRecentSearches(saveRecentSearch(searchQuery));
            }
            openDetails(item);
          }}
          onSubmitSearch={() => {
            if (!searchQuery.trim()) return;
            popstateActiveRef.current = false;
            setRecentSearches(saveRecentSearch(searchQuery));
            setSearchPageActive(true);
            setViewMode('home');
          }}
          onSelectRecentSearch={(q) => {
            popstateActiveRef.current = false;
            setRecentSearches(saveRecentSearch(q));
            setSearchQuery(q);
            setSearchPageActive(true);
            setViewMode('home');
          }}
          onRemoveRecentSearch={(q) => setRecentSearches(removeRecentSearch(q))}
          onClearRecentSearches={() => setRecentSearches(clearRecentSearches())}
          onSelectQuickPick={(pick: SearchQuickPick) => {
            popstateActiveRef.current = false;
            setSearchQuery('');
            setSearchPageActive(false);
            setBrowseType(pick.type);
            setHomeTrendingBrowse(Boolean(pick.trendingBrowse));
            setHomeGenre(pick.genre || 'All');
            setHomeOrigin('All');
            setHomeExplicit('All');
            setHomeYear('All');
            setHomeRating('0');
            setHomeSort(pick.sort || 'trending');
            setCurrentPage(1);
            setViewMode('home');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onOpenAdvancedSearch={() => setAdvancedOpen(true)}
          focusSearchNonce={focusSearchNonce}
          onOpenTvMode={siteConfig.enableTvMode ? openTvMode : undefined}
        />
      )}

      {routeHydrating && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#070709]">
          <div className="flex flex-col items-center gap-3">
            <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            <p className="text-xs font-medium text-[#b5afb2]">Loading title…</p>
          </div>
        </div>
      )}

      {/* Main Browse / Home / Search View */}
      {!tvActive && viewMode === 'home' && (
        <main className="flex-1">
          {!isSearchActive && !isFilteringHome && (
            <HeroShowcase
              items={featuredItems}
              loading={homeLoading}
              savedTitles={laterSet}
              watchingTitles={watchingSet}
              continueProgress={continueProgress}
              onWatch={(item) => openPlayer(item)}
              onWatchTrailer={(item) => setTrailerItem(item)}
              onDetails={openDetails}
              onToggleSave={(item) => toggleCollection('later', item)}
              pausedByNavigation={advancedOpen || Boolean(trailerItem) || tvOverlayOpen}
            />
          )}

          <div
            className={`mx-auto w-full min-w-0 max-w-[1720px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 ${
              isSearchActive || isFilteringHome ? 'pt-6 pb-16 xl:pt-8 xl:pb-20' : 'pt-4 pb-20 xl:pt-6 xl:pb-24'
            }`}
          >
            {siteConfig.announcementEnabled &&
              siteConfig.announcementText.trim() &&
              !announcementDismissed && (() => {
                const tone = siteConfig.announcementTone;
                const containerToneClass =
                  tone === 'info'
                    ? 'border-sky-400/35 bg-gradient-to-r from-sky-500/14 via-[#101621] to-[#121218] text-sky-50'
                    : tone === 'highlight'
                      ? 'border-amber-400/35 bg-gradient-to-r from-amber-500/14 via-[#19150c] to-[#121218] text-amber-50'
                      : 'border-[#e11d48]/45 bg-gradient-to-r from-[#e11d48]/18 via-[#191015] to-[#121218] text-[#fff1f2]';
                const iconToneClass =
                  tone === 'info'
                    ? 'text-sky-400'
                    : tone === 'highlight'
                      ? 'text-amber-300'
                      : 'text-[#fb7185]';
                return (
                  <div
                    role="region"
                    aria-label="Site announcement"
                    data-announcement-tone={tone}
                    className={`mb-6 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs sm:text-sm ${containerToneClass}`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Megaphone className={`h-4 w-4 shrink-0 ${iconToneClass}`} aria-hidden="true" />
                      <p className="min-w-0 leading-relaxed">{siteConfig.announcementText}</p>
                    </div>
                    <button
                      type="button"
                      aria-label="Dismiss announcement"
                      onClick={() => setAnnouncementDismissed(true)}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#b5afb2] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                );
              })()}

            {/* Search Results View */}
            {isSearchActive ? (
              <section aria-label="Search results" className="space-y-6">
                <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
                  <h1 className="font-display text-2xl xl:text-3xl font-bold text-white">Search results</h1>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchPageActive(false);
                      setSearchType('All');
                      setSearchGenre('All');
                      setSearchOrigin('All');
                      setSearchYear('All');
                      setSearchRating('0');
                      setSearchSort('relevance');
                    }}
                    className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2.5 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer"
                  >
                    Clear search ×
                  </button>
                </div>

                {/* Search Filter Toolbar */}
                <FilterBar
                  mode="search"
                  typeValue={searchType}
                  onTypeChange={(next) => {
                    setSearchType(next);
                    if (next === 'Anime') setSearchOrigin('All');
                  }}
                  genre={searchGenre}
                  genres={GENRES}
                  onGenreChange={setSearchGenre}
                  origin={searchOrigin}
                  onOriginChange={setSearchOrigin}
                  year={searchYear}
                  years={searchYears}
                  onYearChange={setSearchYear}
                  rating={searchRating}
                  onRatingChange={setSearchRating}
                  sort={searchSort}
                  onSortChange={setSearchSort}
                  hasActiveFilters={
                    searchType !== 'All' ||
                    searchGenre !== 'All' ||
                    searchOrigin !== 'All' ||
                    searchYear !== 'All' ||
                    Number(searchRating) > 0 ||
                    searchSort !== 'relevance'
                  }
                  onReset={() => {
                    setSearchType('All');
                    setSearchGenre('All');
                    setSearchOrigin('All');
                    setSearchYear('All');
                    setSearchRating('0');
                    setSearchSort('relevance');
                  }}
                />

                <p className={`text-xs xl:text-sm ${searchHasWarning ? 'text-[#fda4af]' : 'text-[#9e989a]'}`} role="status">
                  {searchLoading ? 'Searching catalogue…' : searchStatusMsg}
                </p>

                {searchLoading && filteredSearchItems.length === 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6" aria-busy="true">
                    {Array.from({ length: 12 }, (_, idx) => (
                      <div key={idx} className="aspect-[2/3] w-full rounded-lg border border-white/[0.06] skeleton-shimmer" />
                    ))}
                  </div>
                ) : filteredSearchItems.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                    {filteredSearchItems.map((item, idx) => (
                      <MediaCard
                        key={`${item.kind}:${item.id}:${idx}`}
                        item={item}
                        priority={idx < 6 ? 'high' : 'lazy'}
                        isFavorite={favoritesSet.has(item.title)}
                        isLater={laterSet.has(item.title)}
                        personalRating={personalRatings[item.title]}
                        onOpenDetails={openDetails}
                        onQuickPlay={(it) => openPlayer(it)}
                        onToggleFavorite={(t) => toggleCollection('favorites', t)}
                        onToggleLater={(t) => toggleCollection('later', t)}
                      />
                    ))}
                  </div>
                ) : (
                  !searchLoading && (
                    <p className="py-12 text-sm xl:text-base text-[#9e989a]">
                      No titles match that search. Try a different title or adjust your filters.
                    </p>
                  )
                )}
              </section>
            ) : (
              <div className="space-y-11 xl:space-y-14">
                {/* Error Status Banner (loading uses shimmer skeleton shelves below) */}
                {homeStatusError && (
                  <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e11d48]/35 bg-[#e11d48]/10 px-4 py-3 text-xs xl:text-sm text-[#fecdd3]"
                  >
                    <span>{homeStatus}</span>
                    <button
                      type="button"
                      onClick={() => void loadHome()}
                      className="min-h-[44px] md:min-h-0 rounded-md border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs xl:text-sm font-semibold text-white hover:bg-white/20 cursor-pointer"
                    >
                      Retry
                    </button>
                  </div>
                )}

                {/* Initial Dark Shimmer Skeleton Shelves */}
                {homeLoading && tmdbItems.length === 0 && animeItems.length === 0 && !isFilteringHome && (
                  <div className="space-y-11 xl:space-y-14" aria-busy="true" aria-label="Loading catalogue shelves">
                    {['Trending now', 'Top 10 right now', 'Films & series', 'Anime'].map((label) => (
                      <section key={label} aria-label={`Loading ${label}`}>
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="h-6 w-40 rounded-md skeleton-shimmer" />
                          <div className="h-4 w-20 rounded-md skeleton-shimmer" />
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {Array.from({ length: 6 }, (_, idx) => (
                            <div
                              key={idx}
                              className="aspect-[2/3] w-full rounded-lg border border-white/[0.06] skeleton-shimmer"
                            />
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                )}

                {/* Browse / Filtered Mode */}
                {isFilteringHome ? (
                  <section className="space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
                      <div className="flex items-baseline gap-3">
                        <h1 className="font-display text-2xl sm:text-3xl xl:text-4xl font-bold tracking-tight text-white">
                          {browseHeadingLabel}
                        </h1>
                        <span className="text-xs xl:text-sm text-[#9e989a] tabular-nums">
                          {filteredBrowseItems.length ? `${filteredBrowseItems.length} titles` : 'No matches'}
                          {pageLoading ? ' · Loading next page…' : ''}
                          {pageError ? ' · Could not load more; retry.' : ''}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={handleGoHome}
                        className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2.5 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer"
                      >
                        Back to home ×
                      </button>
                    </div>

                    {/* Filter Toolbar */}
                    <FilterBar
                      mode="browse"
                      typeValue={browseType}
                      onTypeChange={(next) => {
                        if (next === 'All') {
                          setBrowseType('All');
                          setHomeTrendingBrowse(true);
                        } else {
                          setBrowseType(next);
                          setHomeTrendingBrowse(false);
                        }
                        if (next === 'Anime' && homeOrigin !== 'ar') setHomeOrigin('All');
                        if (next !== 'Anime') setHomeExplicit('All');
                        setCurrentPage(1);
                      }}
                      genre={homeGenre}
                      genres={GENRES}
                      onGenreChange={setHomeGenre}
                      origin={homeOrigin}
                      onOriginChange={(val) => {
                        setHomeOrigin(val);
                        setCurrentPage(1);
                      }}
                      year={homeYear}
                      years={browseYears}
                      onYearChange={setHomeYear}
                      rating={homeRating}
                      onRatingChange={setHomeRating}
                      sort={homeSort}
                      onSortChange={setHomeSort}
                      explicit={homeExplicit}
                      onExplicitChange={setHomeExplicit}
                      allowExplicitAnime={siteConfig.allowExplicitAnime}
                      hasActiveFilters={
                        homeGenre !== 'All' ||
                        homeOrigin !== 'All' ||
                        homeExplicit !== 'All' ||
                        homeYear !== 'All' ||
                        Number(homeRating) > 0 ||
                        homeSort !== 'trending'
                      }
                      onReset={() => {
                        setHomeGenre('All');
                        setHomeOrigin('All');
                        setHomeExplicit('All');
                        setHomeYear('All');
                        setHomeRating('0');
                        setHomeSort('trending');
                        setCurrentPage(1);
                      }}
                      onSurpriseMe={handleSurpriseMe}
                    />

                    {browseType === 'Anime' && homeExplicit !== 'All' && (
                      <p className="text-xs text-[#fdba74]" role="note">
                        {homeExplicit === 'Ecchi'
                          ? 'Ecchi anime can include suggestive content. Choose General for standard results.'
                          : 'Explicit anime is active and may include Hentai/adult titles. Choose General for standard results.'}
                      </p>
                    )}

                    {/* Category New Uploads Shelf (Movies, Series, Anime) */}
                    {(() => {
                      const showNewUploadsShelf =
                        (browseType === 'Film' || browseType === 'Series' || browseType === 'Anime') &&
                        safePage === 1 &&
                        homeGenre === 'All' &&
                        homeOrigin === 'All' &&
                        homeExplicit === 'All' &&
                        homeYear === 'All' &&
                        Number(homeRating) === 0 &&
                        homeSort === 'trending';
                      if (!showNewUploadsShelf) return null;

                      const fallbackUploads = newAndAiringItems.filter((item) => item.kind === browseType);
                      const uploadPool = categoryNewUploads.length > 0 ? categoryNewUploads : fallbackUploads;
                      if (!categoryNewUploadsLoading && uploadPool.length === 0) return null;

                      const maxCapped = Math.min(uploadPool.length, 18);
                      const visibleUploads = showAllCategoryNewUploads
                        ? uploadPool.slice(0, maxCapped)
                        : uploadPool.slice(0, 6);
                      const hasMoreUploads = maxCapped > 6;
                      const subtitleText =
                        browseType === 'Film'
                          ? 'Freshly released movies'
                          : browseType === 'Series'
                            ? 'New episodes aired today & this week'
                            : 'Latest aired anime episodes';

                      return (
                        <div className="space-y-4 border-b border-white/[0.08] pb-7">
                          <div className="flex items-center justify-between gap-4">
                            <div className="flex items-baseline gap-3">
                              <h2 className="font-display text-lg xl:text-2xl font-bold text-white">
                                New uploads
                              </h2>
                              <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
                                {subtitleText}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setHomeSort('newest');
                                setCurrentPage(1);
                              }}
                              className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Newest first →
                            </button>
                          </div>

                          {categoryNewUploadsLoading && uploadPool.length === 0 ? (
                            <div
                              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6"
                              aria-busy="true"
                            >
                              {Array.from({ length: 6 }, (_, idx) => (
                                <div
                                  key={idx}
                                  className="aspect-[2/3] w-full rounded-lg border border-white/[0.06] skeleton-shimmer"
                                />
                              ))}
                            </div>
                          ) : (
                            <>
                              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                                {visibleUploads.map((item, idx) => (
                                  <MediaCard
                                    key={`new-upload-${browseType}-${item.id}-${idx}`}
                                    item={item}
                                    priority={idx < 6 ? 'high' : 'lazy'}
                                    subtitleOverride={
                                      item.statusCue
                                        ? `${item.statusCue} · ${item.year || (item.kind === 'Film' ? 'Movie' : item.kind)}`
                                        : undefined
                                    }
                                    highlightSubtitle={Boolean(item.statusCue)}
                                    isFavorite={favoritesSet.has(item.title)}
                                    isLater={laterSet.has(item.title)}
                                    personalRating={personalRatings[item.title]}
                                    onOpenDetails={openDetails}
                                    onQuickPlay={(it) => openPlayer(it)}
                                    onToggleFavorite={(t) => toggleCollection('favorites', t)}
                                    onToggleLater={(t) => toggleCollection('later', t)}
                                  />
                                ))}
                              </div>

                              {hasMoreUploads && (
                                <div className="flex justify-center pt-1">
                                  <button
                                    type="button"
                                    aria-expanded={showAllCategoryNewUploads}
                                    onClick={() => setShowAllCategoryNewUploads((prev) => !prev)}
                                    className="inline-flex min-h-[44px] lg:min-h-[38px] items-center gap-2 rounded-lg border border-white/15 bg-[#121216] px-5 py-2 text-xs xl:text-sm font-semibold text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                                  >
                                    <span>
                                      {showAllCategoryNewUploads
                                        ? 'Show less'
                                        : `Show more (${maxCapped - 6})`}
                                    </span>
                                    <ChevronDown
                                      className={`h-4 w-4 text-[#fb7185] transition-transform duration-200 ${
                                        showAllCategoryNewUploads ? 'rotate-180' : ''
                                      }`}
                                      aria-hidden="true"
                                    />
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })()}

                    {(browseType === 'Film' || browseType === 'Series' || browseType === 'Anime') &&
                      safePage === 1 &&
                      homeGenre === 'All' &&
                      homeOrigin === 'All' &&
                      homeExplicit === 'All' &&
                      homeYear === 'All' &&
                      Number(homeRating) === 0 &&
                      homeSort === 'trending' && (
                        <div className="flex items-baseline gap-3">
                          <h2 className="font-display text-lg xl:text-2xl font-bold text-white">
                            Trending {browseType === 'Film' ? 'movies' : browseType === 'Series' ? 'series' : 'anime'}
                          </h2>
                          <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
                            Popular this week
                          </span>
                        </div>
                      )}

                    {pagedItems.length > 0 ? (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                        {pagedItems.map((item, idx) => (
                          <MediaCard
                            key={`${item.kind}:${item.id}:${idx}`}
                            item={item}
                            priority={idx < 6 ? 'high' : 'lazy'}
                            isFavorite={favoritesSet.has(item.title)}
                            isLater={laterSet.has(item.title)}
                            personalRating={personalRatings[item.title]}
                            onOpenDetails={openDetails}
                            onQuickPlay={(it) => openPlayer(it)}
                            onToggleFavorite={(t) => toggleCollection('favorites', t)}
                            onToggleLater={(t) => toggleCollection('later', t)}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="py-12 text-sm xl:text-base text-[#9e989a]">
                        No titles match these filters. Try another option or reset the filters.
                      </p>
                    )}

                    {/* Pagination */}
                    {(totalPages > 1 || canLoadMoreCategory) && (
                      <nav aria-label="Catalog pages" className="flex flex-wrap items-center justify-center gap-2 pt-4">
                        <button
                          type="button"
                          aria-label="Previous page"
                          disabled={pageLoading || safePage === 1}
                          onClick={() => void handlePageSelect(Math.max(1, safePage - 1))}
                          className="grid h-11 min-w-[44px] xl:h-12 xl:min-w-[48px] place-items-center rounded-lg bg-[#15151a] px-3 text-xs xl:text-sm font-bold text-white hover:bg-[#23232c] disabled:opacity-40 cursor-pointer"
                        >
                          ‹
                        </button>
                        {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                          <button
                            key={p}
                            type="button"
                            disabled={pageLoading}
                            onClick={() => void handlePageSelect(p)}
                            aria-current={p === safePage ? 'page' : undefined}
                            className={`grid h-11 min-w-[44px] xl:h-12 xl:min-w-[48px] place-items-center rounded-lg px-3 text-xs xl:text-sm font-bold tabular-nums transition-colors cursor-pointer ${
                              p === safePage
                                ? 'bg-[#e11d48] text-white'
                                : 'bg-[#15151a] text-[#d4ced0] hover:bg-[#23232c]'
                            }`}
                          >
                            {p}
                          </button>
                        ))}
                        <button
                          type="button"
                          aria-label="Next page"
                          disabled={pageLoading || (safePage >= totalPages && !canLoadMoreCategory)}
                          onClick={() => void handlePageSelect(safePage < totalPages ? safePage + 1 : totalPages + 1)}
                          className="grid h-11 min-w-[44px] xl:h-12 xl:min-w-[48px] place-items-center rounded-lg bg-[#15151a] px-3 text-xs xl:text-sm font-bold text-white hover:bg-[#23232c] disabled:opacity-40 cursor-pointer"
                        >
                          {pageLoading ? '…' : pageError ? 'Retry' : '›'}
                        </button>
                      </nav>
                    )}
                  </section>
                ) : (
                  <>
                    {/* New Episode Out Alerts for Watchlist */}
                    {visibleEpisodeAlerts.length > 0 && (
                      <Suspense fallback={null}>
                        <EpisodeAlertsSection
                          alerts={visibleEpisodeAlerts}
                          onWatchEpisode={(item, season, episode) => openPlayer(item, season, episode)}
                          onOpenDetails={openDetails}
                          onDismissAlert={handleDismissEpisodeAlert}
                          onDismissAll={handleDismissAllEpisodeAlerts}
                        />
                      </Suspense>
                    )}

                    {/* Continue Watching Shelf */}
                    {continueEntries.length > 0 && (
                      <section ref={continueSectionRef} aria-label="Continue watching" className="scroll-mt-24">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Continue watching
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
                              Pick up where you left off
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (!confirmClearContinue) {
                                setConfirmClearContinue(true);
                                window.setTimeout(() => setConfirmClearContinue(false), 3500);
                                return;
                              }
                              setConfirmClearContinue(false);
                              setWatchingSet(() => {
                                const empty = new Set<string>();
                                saveList('watching', empty);
                                return empty;
                              });
                              setContinueProgress(() => {
                                saveContinueProgress({});
                                return {};
                              });
                              showToast('Continue Watching cleared');
                            }}
                            className="inline-flex min-h-[44px] lg:min-h-[36px] items-center rounded-lg border border-white/15 bg-[#121216] px-3.5 py-1.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {confirmClearContinue ? 'Confirm clear?' : 'Clear all'}
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {(showAllContinue ? continueEntries : continueEntries.slice(0, 6)).map((entry) => {
                            const epAlert = episodeAlertsByTitle.get(entry.title);
                            return (
                              <ContinueCard
                                key={entry.title}
                                entry={entry}
                                newEpisodeCue={
                                  epAlert ? `New · ${epAlert.episodeLabel} · ${epAlert.recencyLabel}` : undefined
                                }
                                onOpenDetails={(e) =>
                                  openDetails({
                                    ...e,
                                    backdrop: e.backdrop || '',
                                    genres: e.genres || [],
                                  })
                                }
                                onResume={(e) => openPlayer(e)}
                                onRemove={(title) => {
                                  const titlesToRemove = findMatchingContinueTitles(rawContinueEntries, title);
                                  setWatchingSet((prev) => {
                                    const next = new Set(prev);
                                    for (const t of titlesToRemove) next.delete(t);
                                    saveList('watching', next);
                                    return next;
                                  });
                                  setContinueProgress((prev) => {
                                    const next = { ...prev };
                                    for (const t of titlesToRemove) delete next[t];
                                    saveContinueProgress(next);
                                    return next;
                                  });
                                  showToast('Removed from Continue Watching');
                                }}
                              />
                            );
                          })}
                        </div>

                        {continueEntries.length > 6 && (
                          <div className="mt-4 flex justify-center">
                            <button
                              type="button"
                              aria-expanded={showAllContinue}
                              onClick={() => setShowAllContinue((prev) => !prev)}
                              className="inline-flex min-h-[44px] lg:min-h-[38px] items-center gap-2 rounded-lg border border-white/15 bg-[#121216] px-5 py-2 text-xs xl:text-sm font-semibold text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                            >
                              <span>
                                {showAllContinue
                                  ? 'Show less'
                                  : `Show more (${continueEntries.length - 6})`}
                              </span>
                              <ChevronDown
                                className={`h-4 w-4 text-[#fb7185] transition-transform duration-200 ${
                                  showAllContinue ? 'rotate-180' : ''
                                }`}
                                aria-hidden="true"
                              />
                            </button>
                          </div>
                        )}
                      </section>
                    )}

                    {/* Trending Now Shelf */}
                    {tmdbItems.length > 0 && (
                      <section ref={trendingSectionRef} aria-label="Trending now" className="scroll-mt-24">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Trending now
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">This week on TMDB</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setHomeTrendingBrowse(true);
                              setBrowseType('All');
                              setHomeGenre('All');
                              setHomeExplicit('All');
                              setHomeYear('All');
                              setHomeRating('0');
                              setHomeSort('trending');
                              setCurrentPage(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            View all →
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {tmdbItems.slice(0, 6).map((item) => (
                            <MediaCard
                              key={`trend-${item.id}`}
                              item={item}
                              priority="high"
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Personalized "Because You Watched / Loved …" Shelf */}
                    {becauseYouWatched && (
                      <section
                        aria-label={`${becauseYouWatched.labelPrefix} ${becauseYouWatched.anchor.title}`}
                        className="home-section"
                      >
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex min-w-0 items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white truncate">
                              {becauseYouWatched.labelPrefix} {becauseYouWatched.anchor.title}
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a] shrink-0">
                              Matched to your ratings &amp; watch history
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={handleSurpriseMe}
                            className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#121218] px-3 py-1.5 text-xs xl:text-sm font-semibold text-[#f4f1f0] hover:border-[#e11d48]/65 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Shuffle className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                            <span>Surprise me</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {becauseYouWatched.items.map((item) => (
                            <MediaCard
                              key={`rec-${item.kind}-${item.id}`}
                              item={item}
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Top 10 Ranked Showcase */}
                    {topTenItems.length > 0 && (
                      <section aria-label="Top 10 right now" className="home-section">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Top 10 right now
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
                              Highest-rated films &amp; series
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              aria-label="Scroll Top 10 left"
                              onClick={() =>
                                top10ScrollRef.current?.scrollBy({ left: -440, behavior: 'smooth' })
                              }
                              className="grid h-11 w-11 md:h-9 md:w-9 xl:h-10 xl:w-10 place-items-center rounded-lg border border-white/12 bg-[#121216] text-[#d4ced0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
                            >
                              <ChevronLeft className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="Scroll Top 10 right"
                              onClick={() =>
                                top10ScrollRef.current?.scrollBy({ left: 440, behavior: 'smooth' })
                              }
                              className="grid h-11 w-11 md:h-9 md:w-9 xl:h-10 xl:w-10 place-items-center rounded-lg border border-white/12 bg-[#121216] text-[#d4ced0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
                            >
                              <ChevronRight className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        <div
                          ref={top10ScrollRef}
                          className="flex gap-4 sm:gap-5 xl:gap-6 overflow-x-auto -mx-4 px-4 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-1.5 pb-3 pt-1.5 scroll-smooth snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                        >
                          {topTenItems.map((item, idx) => (
                            <div
                              key={`top10-${item.kind}-${item.id}`}
                              className={`shrink-0 snap-start ${
                                idx + 1 >= 10
                                  ? 'w-[244px] sm:w-[286px] xl:w-[320px] 2xl:w-[350px]'
                                  : 'w-[216px] sm:w-[250px] xl:w-[280px] 2xl:w-[306px]'
                              }`}
                            >
                              <MediaCard
                                item={item}
                                rank={idx + 1}
                                isFavorite={favoritesSet.has(item.title)}
                                isLater={laterSet.has(item.title)}
                                personalRating={personalRatings[item.title]}
                                onOpenDetails={openDetails}
                                onQuickPlay={(it) => openPlayer(it)}
                                onToggleFavorite={(t) => toggleCollection('favorites', t)}
                                onToggleLater={(t) => toggleCollection('later', t)}
                              />
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* New & Airing Now Shelf */}
                    {newAndAiringItems.length > 0 && (
                      <section aria-label="New and airing now" className="home-section">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              New &amp; airing now
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
                              In theaters, on air &amp; fresh anime episodes
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setHomeTrendingBrowse(true);
                              setBrowseType('All');
                              setHomeGenre('All');
                              setHomeOrigin('All');
                              setHomeExplicit('All');
                              setHomeYear('All');
                              setHomeRating('0');
                              setHomeSort('newest');
                              setCurrentPage(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Newest first →
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {newAndAiringItems.slice(0, 6).map((item) => (
                            <MediaCard
                              key={`airing-${item.kind}-${item.id}`}
                              item={item}
                              subtitleOverride={
                                item.statusCue
                                  ? `${item.statusCue} · ${item.kind === 'Film' ? 'Movie' : item.kind}`
                                  : undefined
                              }
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Weekly Airing Schedule Shelf */}
                    {weeklySchedule.length > 0 && (
                      <Suspense fallback={null}>
                        <AiringScheduleSection entries={weeklySchedule} onOpenDetails={openDetails} />
                      </Suspense>
                    )}

                    {/* Films & Series Shelf */}
                    {tmdbItems.length > 6 && (
                      <section className="home-section">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Films &amp; series
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">Live titles from TMDB</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectKind('Film')}
                            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Explore films →
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {tmdbItems.slice(6).map((item) => (
                            <MediaCard
                              key={`cat-${item.id}`}
                              item={item}
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Explore by Studio & Origin Hubs */}
                    <section aria-label="Explore by studio and region" className="home-section">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4">
                          <div className="flex items-baseline gap-3 shrink-0">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Explore by studio &amp; region
                            </h2>
                            <span className="hidden 2xl:inline text-xs xl:text-sm text-[#8e888a]">
                              {STUDIO_ORIGIN_HUBS.find((h) => h.id === activeStudioHub)?.subtitle}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (activeStudioHub === 'kdrama') {
                              setSearchQuery('');
                              setSearchPageActive(false);
                              setBrowseType('All');
                              setHomeTrendingBrowse(true);
                              setHomeGenre('All');
                              setHomeOrigin('ko');
                              setHomeExplicit('All');
                              setHomeYear('All');
                              setHomeRating('0');
                              setHomeSort('trending');
                              setCurrentPage(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            } else if (activeStudioHub === 'turkish') {
                              setSearchQuery('');
                              setSearchPageActive(false);
                              setBrowseType('All');
                              setHomeTrendingBrowse(true);
                              setHomeGenre('All');
                              setHomeOrigin('tr');
                              setHomeExplicit('All');
                              setHomeYear('All');
                              setHomeRating('0');
                              setHomeSort('trending');
                              setCurrentPage(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            } else if (activeStudioHub === 'arabic') {
                              setSearchQuery('');
                              setSearchPageActive(false);
                              setBrowseType('All');
                              setHomeTrendingBrowse(true);
                              setHomeGenre('All');
                              setHomeOrigin('ar');
                              setHomeExplicit('All');
                              setHomeYear('All');
                              setHomeRating('0');
                              setHomeSort('trending');
                              setCurrentPage(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            } else if (activeStudioHub === 'ghibli' || activeStudioHub === 'mappa') {
                              handleSelectKind('Anime');
                            } else if (activeStudioHub === 'a24') {
                              handleSelectKind('Film');
                            } else {
                              handleSelectKind('Series');
                            }
                          }}
                          className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Explore in catalogue →
                        </button>
                      </div>

                      <div
                        role="tablist"
                        aria-label="Studio and regional hubs"
                        className="mb-4 flex max-w-full overflow-x-auto no-scrollbar items-center rounded-lg border border-white/[0.08] bg-[#101014] p-1 gap-1"
                      >
                        {STUDIO_ORIGIN_HUBS.map((hub) => {
                          const active = activeStudioHub === hub.id;
                          return (
                            <button
                              key={hub.id}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => setActiveStudioHub(hub.id)}
                              className={`min-h-[44px] md:min-h-[34px] rounded-md px-3.5 py-1.5 text-xs xl:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                                active ? 'bg-[#e11d48] text-white' : 'text-[#b5afb2] hover:text-white'
                              }`}
                            >
                              {hub.label}
                            </button>
                          );
                        })}
                      </div>

                      {studioHubLoading && studioHubItems.length === 0 ? (
                        <div
                          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6"
                          aria-busy="true"
                        >
                          {Array.from({ length: 6 }, (_, idx) => (
                            <div
                              key={idx}
                              className="aspect-[2/3] w-full rounded-lg border border-white/[0.06] skeleton-shimmer"
                            />
                          ))}
                        </div>
                      ) : studioHubItems.length > 0 ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {studioHubItems.slice(0, 12).map((item) => (
                            <MediaCard
                              key={`hub-${activeStudioHub}-${item.kind}-${item.id}`}
                              item={item}
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      ) : (
                        <p className="py-6 text-xs xl:text-sm text-[#9e989a]">
                          No titles available in this hub right now. Try another studio or region.
                        </p>
                      )}
                    </section>

                    {/* Curated by Mood / Genre Shelf */}
                    {curatedMoodItems.length > 0 && (
                      <section aria-label="Curated by mood" className="home-section">
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex min-w-0 flex-wrap items-center gap-3 sm:gap-4">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Curated by mood
                            </h2>
                            <div
                              role="tablist"
                              aria-label="Mood collections"
                              className="inline-flex max-w-full overflow-x-auto no-scrollbar items-center rounded-lg border border-white/[0.08] bg-[#101014] p-1 gap-1"
                            >
                              {(
                                [
                                  ['top-rated', 'Critically acclaimed'],
                                  ['action-scifi', 'Action & Sci-Fi'],
                                  ['mystery-thriller', 'Mystery & Thriller'],
                                ] as const
                              ).map(([id, label]) => {
                                const active = curatedMood === id;
                                return (
                                  <button
                                    key={id}
                                    type="button"
                                    role="tab"
                                    aria-selected={active}
                                    onClick={() => setCuratedMood(id)}
                                    className={`min-h-[44px] md:min-h-[34px] rounded-md px-3.5 py-1.5 text-xs xl:text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-[#e11d48] text-white'
                                        : 'text-[#b5afb2] hover:text-white'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={handleSurpriseMe}
                              className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#121218] px-3 py-1.5 text-xs xl:text-sm font-semibold text-[#f4f1f0] hover:border-[#e11d48]/65 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <Shuffle className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                              <span>Surprise me</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setHomeTrendingBrowse(true);
                                setBrowseType('All');
                                setHomeOrigin('All');
                                setHomeExplicit('All');
                                setHomeYear('All');
                                if (curatedMood === 'action-scifi') {
                                  setHomeGenre('Action');
                                  setHomeRating('0');
                                  setHomeSort('trending');
                                } else if (curatedMood === 'mystery-thriller') {
                                  setHomeGenre('Thriller');
                                  setHomeRating('0');
                                  setHomeSort('trending');
                                } else {
                                  setHomeGenre('All');
                                  setHomeRating('7.5');
                                  setHomeSort('rating');
                                }
                                setCurrentPage(1);
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap"
                            >
                              Browse collection →
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {curatedMoodItems.map((item) => (
                            <MediaCard
                              key={`mood-${curatedMood}-${item.kind}-${item.id}`}
                              item={item}
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Anime Shelf */}
                    {animeItems.length > 0 && (
                      <section className="home-section">
                        <div className="mb-4 flex items-center justify-between gap-4">
                          <div className="flex items-baseline gap-3">
                            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white">
                              Anime
                            </h2>
                            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">Trending on AniList</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectKind('Anime')}
                            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Browse anime →
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
                          {animeItems.map((item) => (
                            <MediaCard
                              key={`anime-${item.id}`}
                              item={item}
                              subtitleOverride={
                                item.statusCue ? `${item.statusCue} · ${item.genres?.[0] || 'Anime'}` : undefined
                              }
                              isFavorite={favoritesSet.has(item.title)}
                              isLater={laterSet.has(item.title)}
                              personalRating={personalRatings[item.title]}
                              onOpenDetails={openDetails}
                              onQuickPlay={(it) => openPlayer(it)}
                              onToggleFavorite={(t) => toggleCollection('favorites', t)}
                              onToggleLater={(t) => toggleCollection('later', t)}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </main>
      )}

      {/* Library View */}
      {viewMode === 'library' && (
        <Suspense
          fallback={
            <div className="min-h-[65vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <LibraryView
            activeTab={activeLibraryTab}
            collections={{
              watching: watchingSet,
              later: laterSet,
              favorites: favoritesSet,
              history: historySet,
            }}
            titleLookup={libraryLookup}
            continueProgress={continueProgress}
            watchedMap={watchedMap}
            personalRatings={personalRatings}
            customLists={customLists}
            episodeAlerts={visibleEpisodeAlerts}
            user={user}
            cloudSyncing={cloudSyncing}
            authBusy={authBusy}
            onSignIn={() => void handleSignIn()}
            onSignOut={() => void handleSignOut()}
            onShowToast={showToast}
            onSelectTab={setActiveLibraryTab}
            onBrowseTitles={handleGoHome}
            onOpenDetails={openDetails}
            onQuickPlay={(it) => openPlayer(it)}
            onWatchEpisode={(item, season, episode) => openPlayer(item, season, episode)}
            onDismissEpisodeAlert={handleDismissEpisodeAlert}
            onDismissAllEpisodeAlerts={handleDismissAllEpisodeAlerts}
            onToggleFavorite={(t) => toggleCollection('favorites', t)}
            onToggleLater={(t) => toggleCollection('later', t)}
            onRemoveItems={removeFromLibraryTab}
            onClearTab={clearLibraryTab}
            onPlayOffline={handlePlayOfflineRecord}
            onCreateCustomList={(name) => handleCreateCustomList(name)}
            onRenameCustomList={handleRenameCustomList}
            onDeleteCustomList={handleDeleteCustomList}
            onRemoveFromCustomList={handleRemoveFromCustomList}
            onExportBackup={handleExportBackup}
            onImportBackup={(file) => void handleImportBackup(file)}
            openDownloadsNonce={openDownloadsNonce}
          />
        </Suspense>
      )}

      {/* Detail View */}
      {viewMode === 'detail' && currentDetailItem && (
        <Suspense
          fallback={
            <div className="min-h-[65vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <DetailView
            item={currentDetailItem}
            progress={continueProgress[currentDetailItem.title]}
            isFavorite={favoritesSet.has(currentDetailItem.title)}
            isLater={laterSet.has(currentDetailItem.title)}
            personalRating={personalRatings[currentDetailItem.title]}
            personalRatingsMap={personalRatings}
            customLists={customLists}
            favoritesSet={favoritesSet}
            laterSet={laterSet}
            watchedMap={watchedMap}
            onBack={closeDetails}
            onPlay={(item, season, episode) => openPlayer(item, season, episode)}
            onQuickPlay={(it) => openPlayer(it)}
            onToggleFavorite={(t) => toggleCollection('favorites', t)}
            onToggleLater={(t) => toggleCollection('later', t)}
            onRateTitle={handleRateTitle}
            onToggleCustomList={handleToggleCustomList}
            onCreateCustomList={handleCreateCustomList}
            onToggleEpisodeWatched={toggleEpisodeWatched}
            onOpenOtherDetails={openDetails}
            onSelectCast={setSelectedCast}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Player View */}
      {viewMode === 'player' && currentPlayerTitle && (
        <Suspense
          fallback={
            <div className="min-h-[80vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <WatchView
            currentTitle={currentPlayerTitle}
            watchedMap={watchedMap}
            disabledServers={siteConfig.disabledServers}
            maintenanceNotice={siteConfig.maintenanceNotice}
            isTvMode={isTvExperience}
            onRegisterBackHandler={(fn) => {
              playerBackHandlerRef.current = fn;
            }}
            onBack={handlePlayerBack}
            onUpdateTitleState={handleUpdatePlayerTitleState}
            onProgressTick={handlePlayerProgressTick}
            onEpisodeEnded={handlePlayerEpisodeEnded}
            onToggleEpisodeWatched={toggleEpisodeWatched}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Owner Studio View (strictly visible to verified owner accounts) */}
      {viewMode === 'owner' && isOwner && (
        <Suspense
          fallback={
            <div className="min-h-[70vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <OwnerView
            user={user}
            siteConfig={siteConfig}
            onSiteConfigSaved={handleSiteConfigSaved}
            onBackHome={handleGoHome}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Legal & Info Views */}
      {viewMode === 'legal' && (
        <Suspense
          fallback={
            <div className="min-h-[65vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <LegalView
            page={legalPage}
            onSelectPage={(nextPage) => {
              setLegalPage(nextPage);
              window.scrollTo(0, 0);
            }}
            onBack={handleGoHome}
          />
        </Suspense>
      )}

      {/* 404 Not Found View */}
      {viewMode === 'not-found' && (
        <Suspense
          fallback={
            <div className="min-h-[65vh] grid place-items-center">
              <div className="h-9 w-9 rounded-full border-2 border-[#e11d48]/30 border-t-[#e11d48] animate-spin" />
            </div>
          }
        >
          <NotFoundView
            requestedPath={notFoundPath || '/'}
            onGoHome={handleGoHome}
            onFocusSearch={() => {
              handleGoHome();
              setFocusSearchNonce((n) => n + 1);
            }}
          />
        </Suspense>
      )}

      {/* Editorial Footer */}
      {!tvActive && viewMode !== 'player' && viewMode !== 'detail' && (
        <footer className="border-t border-white/[0.08] py-7 xl:py-9">
          <div className="mx-auto flex max-w-[1720px] flex-col gap-4 px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 text-[11px] xl:text-xs text-[#8e888a]">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <span>DIYNOSK — Browse movies, series and anime.</span>
              <nav aria-label="Legal and policy links" className="flex flex-wrap items-center gap-x-5 gap-y-1">
                {(['privacy', 'terms', 'dmca'] as LegalPageKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchPageActive(false);
                      setBrowseType('All');
                      setLegalPage(kind);
                      setViewMode('legal');
                      window.scrollTo(0, 0);
                    }}
                    className="inline-flex min-h-[44px] md:min-h-0 items-center font-medium text-[#b4aeb0] hover:text-white transition-colors cursor-pointer"
                  >
                    {kind === 'privacy' ? 'Privacy Policy' : kind === 'terms' ? 'Terms of Use' : 'DMCA Notice'}
                  </button>
                ))}
                <a
                  href="https://discord.gg/m98pzrTPG"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] md:min-h-0 items-center gap-1.5 font-medium text-[#b4aeb0] hover:text-[#a5b4fc] transition-colors"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3.5 w-3.5 fill-current shrink-0"
                    aria-hidden="true"
                  >
                    <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
                  </svg>
                  <span>Discord</span>
                </a>
              </nav>
              <a
                href="https://www.themoviedb.org/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[44px] md:min-h-0 items-center gap-2.5 text-[#a8a2a5] hover:text-white transition-colors"
              >
                <img
                  src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_square_2-d537fb228cf3ded904ef09b136fe3fec72548ebc1fea3fbbd1ad9e36364db38b.svg"
                  alt="TMDB"
                  width="22"
                  height="16"
                  className="h-4 w-auto"
                />
                <span>Uses the TMDB API (not endorsed by TMDB).</span>
              </a>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 border-t border-white/[0.05]">
              <p className="text-[11px] text-[#6d686a]">
                Live catalogue powered by {isWitAnimeEnabled ? 'TMDB, AniList & WitAnime' : 'TMDB & AniList'} · Players:{' '}
                {ALL_PLAYER_SERVERS.filter(
                  (srv) =>
                    !(siteConfig.disabledServers || []).includes(srv.id) &&
                    srv.id !== 'direct' &&
                    srv.id !== 'animeembed' &&
                    srv.id !== 'megavid'
                )
                  .map((srv) => srv.label)
                  .join(', ')}
              </p>

              <div className="group/sig inline-flex items-center gap-2.5 self-start sm:self-auto shrink-0 select-none">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 transition-transform duration-200 group-hover/sig:scale-110"
                >
                  <path
                    d="M12 2.5L15.2 9.2L21.5 12L15.2 14.8L12 21.5L8.8 14.8L2.5 12L8.8 9.2L12 2.5Z"
                    stroke="#fb7185"
                    strokeWidth="1.5"
                    fill="rgba(225, 29, 72, 0.16)"
                  />
                  <path
                    d="M12 6.8L13.5 10.5L17.2 12L13.5 13.5L12 17.2L10.5 13.5L6.8 12L10.5 10.5L12 6.8Z"
                    fill="#f4f1f0"
                  />
                </svg>

                <div className="relative inline-flex items-baseline gap-1.5 pb-0.5 text-xs xl:text-[13px] tracking-[0.02em]">
                  <span className="font-normal text-[#8e888a]">by</span>
                  <span className="font-display font-bold tracking-[0.03em] creator-signature-text">
                    DS_yukas
                  </span>
                  <span className="text-[#fb7185]/80 font-normal">and</span>
                  <span className="font-display font-bold tracking-[0.03em] creator-signature-text">
                    kagami
                  </span>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] origin-left scale-x-50 bg-gradient-to-r from-[#e11d48]/85 via-[#fda4af]/70 to-transparent transition-transform duration-200 group-hover/sig:scale-x-100"
                  />
                </div>
              </div>
            </div>
          </div>
        </footer>
      )}

      {/* Lazy-Loaded Modals & Overlays */}
      <Suspense fallback={null}>
        {advancedOpen && (
          <AdvancedSearchModal
            open={advancedOpen}
            initialValues={{
              query: searchQuery,
              type: searchType,
              genre: searchGenre !== 'All' ? searchGenre : homeGenre,
              origin: searchOrigin !== 'All' ? searchOrigin : homeOrigin,
              year: searchYear !== 'All' ? searchYear : homeYear === 'All' ? '' : homeYear,
              rating: searchRating !== '0' ? searchRating : homeRating,
              sort: searchSort !== 'relevance' ? searchSort : homeSort,
            }}
            onClose={() => setAdvancedOpen(false)}
            onSubmit={handleAdvancedSubmit}
            onShowToast={showToast}
          />
        )}

        {trailerItem && (
          <TrailerModal
            item={trailerItem}
            onClose={() => setTrailerItem(null)}
            onOpenDetails={openDetails}
          />
        )}

        {selectedCast && (
          <CastModal
            person={selectedCast}
            favoritesSet={favoritesSet}
            laterSet={laterSet}
            onClose={() => setSelectedCast(null)}
            onSelectMedia={openDetails}
            onToggleFavorite={(t) => toggleCollection('favorites', t)}
            onToggleLater={(t) => toggleCollection('later', t)}
          />
        )}

        {tvMounted && (
          <TVModeOverlay
            open={tvOverlayOpen}
            suspended={viewMode !== 'home'}
            includeWitAnime={isWitAnimeEnabled}
            user={user}
            authBusy={authBusy}
            continueEntries={continueEntries}
            episodeAlerts={visibleEpisodeAlerts}
            trendingItems={tmdbItems}
            newAndAiringItems={newAndAiringItems}
            animeItems={animeItems}
            topRatedItems={topRatedItems}
            favoritesSet={favoritesSet}
            laterSet={laterSet}
            watchingSet={watchingSet}
            libraryLookup={libraryLookup}
            watchedMap={watchedMap}
            continueProgress={continueProgress}
            personalRatings={personalRatings}
            onToggleFavorite={(t) => toggleCollection('favorites', t)}
            onToggleLater={(t) => toggleCollection('later', t)}
            onRateTitle={handleRateTitle}
            onWatchEpisode={(item, season, episode) => openPlayer(item, season, episode)}
            onResumeEntry={(entry) => openPlayer(entry)}
            onPlayItem={(item) => openPlayer(item)}
            onOpenTrailer={(item) => setTrailerItem(item)}
            onSurpriseMe={pickSurpriseTitle}
            onSignIn={() => void handleSignIn()}
            onSignOut={() => void handleSignOut()}
            onShowToast={showToast}
            onRegisterBackHandler={(fn) => {
              tvBackHandlerRef.current = fn;
            }}
            onClose={closeTvMode}
          />
        )}
      </Suspense>

      {/* Sticky Mobile Bottom Navigation Bar */}
      {viewMode !== 'player' &&
        viewMode !== 'detail' &&
        !tvOverlayOpen &&
        !advancedOpen &&
        !trailerItem &&
        !selectedCast && (
          <MobileBottomNav
            activeView={topBarActiveView}
            browseType={browseType}
            isOwner={isOwner}
            ownerLabel={dashboardMeta.navLabel}
            onGoHome={handleGoHome}
            onSelectKind={handleSelectKind}
            onOpenLibrary={handleOpenLibrary}
            onOpenOwner={handleOpenOwner}
          />
        )}

      {/* Offline Status Notice */}
      <OfflineIndicator
        onOpenDownloads={() => {
          setViewMode('library');
          setOpenDownloadsNonce((n) => n + 1);
        }}
      />

      {/* Toast Notification */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-[#f4f1f0] px-4 py-2.5 text-xs font-semibold text-[#070709] shadow-2xl"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
