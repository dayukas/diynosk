import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckSquare,
  Cloud,
  Heart,
  LogIn,
  LogOut,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ContinueProgressEntry,
  CustomUserList,
  LibraryTab,
  MediaItem,
  PersonalRatingsMap,
} from '../types/media';
import type { EpisodeAlert } from '../services/episodeAlerts';
import {
  getOfflineStorageEstimate,
  useOfflineDownloads,
  type OfflineStorageEstimate,
  type OfflineVideoRecord,
} from '../services/offlineDownloads';
import type { EpisodeWatchMap } from '../services/storage';
import { useI18n } from '../services/i18n';
import { DownloadManagerView } from './DownloadManagerView';
import { MediaCard } from './MediaCard';

interface LibraryViewProps {
  activeTab: LibraryTab;
  collections: Record<LibraryTab, Set<string>>;
  titleLookup: Map<string, MediaItem>;
  continueProgress?: Record<string, ContinueProgressEntry>;
  watchedMap?: EpisodeWatchMap;
  personalRatings?: PersonalRatingsMap;
  customLists?: CustomUserList[];
  episodeAlerts?: EpisodeAlert[];
  user?: User | null;
  cloudSyncing?: boolean;
  authBusy?: boolean;
  onSignIn?: () => void;
  onSignOut?: () => void;
  onShowToast?: (msg: string) => void;
  onSelectTab: (tab: LibraryTab) => void;
  onBrowseTitles: () => void;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
  onWatchEpisode?: (item: MediaItem, season: number, episode: number) => void;
  onDismissEpisodeAlert?: (alertKey: string) => void;
  onDismissAllEpisodeAlerts?: (alertKeys: string[]) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
  onRemoveItems: (tab: LibraryTab, titles: string[]) => void;
  onClearTab: (tab: LibraryTab) => void;
  onPlayOffline?: (record: OfflineVideoRecord) => void;
  onCreateCustomList?: (name: string) => void;
  onRenameCustomList?: (listId: string, nextName: string) => void;
  onDeleteCustomList?: (listId: string) => void;
  onRemoveFromCustomList?: (listId: string, title: string) => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  openDownloadsNonce?: number;
}

type FavKindFilter = 'all' | 'Film' | 'Series';
type FavSortMode = 'recent' | 'title' | 'rating';

export const LibraryView: React.FC<LibraryViewProps> = ({
  activeTab: _activeTab,
  collections,
  titleLookup,
  personalRatings,
  user = null,
  cloudSyncing = false,
  authBusy = false,
  onSignIn,
  onSignOut,
  onShowToast,
  onBrowseTitles,
  onOpenDetails,
  onQuickPlay,
  onToggleFavorite,
  onToggleLater,
  onRemoveItems,
  onClearTab,
  onPlayOffline,
  openDownloadsNonce = 0,
}) => {
  const { t } = useI18n();
  const [kindFilter, setKindFilter] = useState<FavKindFilter>('all');
  const [sortMode, setSortMode] = useState<FavSortMode>('recent');
  const [query, setQuery] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedTitles, setSelectedTitles] = useState<Set<string>>(new Set());
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<OfflineStorageEstimate>({
    usageBytes: 0,
    quotaBytes: 0,
    downloadsBytes: 0,
    partialDownloadsBytes: 0,
    otherAppBytes: 0,
  });
  const offlineDownloads = useOfflineDownloads();

  useEffect(() => {
    if (openDownloadsNonce > 0) {
      setShowDownloads(true);
    }
  }, [openDownloadsNonce]);

  useEffect(() => {
    if (!showDownloads) return;
    void getOfflineStorageEstimate().then(setStorageEstimate);
  }, [showDownloads, offlineDownloads.length]);

  // All favorite items (most recently added first)
  const allFavorites = useMemo(() => {
    const titles = [...collections.favorites].reverse();
    return titles
      .map((title) => titleLookup.get(title))
      .filter((item): item is MediaItem => Boolean(item));
  }, [collections.favorites, titleLookup]);

  const movieCount = useMemo(
    () => allFavorites.filter((i) => i.kind === 'Film').length,
    [allFavorites]
  );
  const seriesCount = useMemo(
    () => allFavorites.filter((i) => i.kind !== 'Film').length,
    [allFavorites]
  );

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = allFavorites.filter((item) => {
      if (kindFilter === 'Film' && item.kind !== 'Film') return false;
      if (kindFilter === 'Series' && item.kind === 'Film') return false;
      if (!q) return true;
      const hay = `${item.title} ${(item.genres || []).join(' ')} ${item.year || ''}`.toLowerCase();
      return hay.includes(q);
    });

    if (sortMode === 'title') {
      return [...filtered].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortMode === 'rating') {
      return [...filtered].sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0));
    }
    return filtered;
  }, [allFavorites, kindFilter, query, sortMode]);

  useEffect(() => {
    if (allFavorites.length === 0) {
      setSelectMode(false);
      setSelectedTitles(new Set());
      setConfirmDeleteAll(false);
    }
  }, [allFavorites.length]);

  useEffect(() => {
    if (!confirmDeleteAll) return;
    const timer = window.setTimeout(() => setConfirmDeleteAll(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteAll]);

  const toggleSelectItem = (item: MediaItem) => {
    setSelectedTitles((prev) => {
      const next = new Set(prev);
      if (next.has(item.title)) next.delete(item.title);
      else next.add(item.title);
      return next;
    });
  };

  const allSelected =
    visibleItems.length > 0 && visibleItems.every((i) => selectedTitles.has(i.title));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedTitles(new Set());
    } else {
      setSelectedTitles(new Set(visibleItems.map((i) => i.title)));
    }
  };

  const handleDeleteSelected = () => {
    if (selectedTitles.size === 0) return;
    onRemoveItems('favorites', [...selectedTitles]);
    setSelectedTitles(new Set());
    setSelectMode(false);
  };

  if (showDownloads) {
    return (
      <section
        className="mx-auto w-full min-w-0 max-w-[1680px] px-4 sm:px-6 lg:px-10 xl:px-14 py-8 sm:py-10 pb-24 min-h-[calc(100vh-140px)]"
        aria-label="Download Manager"
      >
        <button
          type="button"
          onClick={() => setShowDownloads(false)}
          className="mb-5 inline-flex min-h-[40px] items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-4 text-xs font-semibold text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('fav.title')}</span>
        </button>
        <DownloadManagerView
          downloads={offlineDownloads}
          storageEstimate={storageEstimate}
          onPlayOffline={onPlayOffline}
          onBrowseTitles={onBrowseTitles}
          onShowToast={onShowToast}
        />
      </section>
    );
  }

  return (
    <section
      className="mx-auto w-full min-w-0 max-w-[1680px] overflow-x-clip px-4 sm:px-6 lg:px-10 xl:px-14 pt-8 sm:pt-10 pb-24 min-h-[calc(100vh-140px)]"
      aria-label={t('fav.title')}
    >
      {/* Clean Minimal Favorites Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/[0.08] pb-6">
        <div className="flex items-start gap-3.5">
          <div className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl border border-[#e11d48]/30 bg-gradient-to-br from-[#e11d48]/22 to-[#e11d48]/5 shadow-[0_8px_28px_rgba(225,29,72,0.18)]">
            <Heart className="h-6 w-6 sm:h-7 sm:w-7 fill-[#e11d48] text-[#e11d48]" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-display text-3xl sm:text-4xl xl:text-[46px] font-extrabold tracking-tight text-white leading-tight">
              {t('fav.title')}
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-[#9e989a] tabular-nums">
              {allFavorites.length === 0
                ? t('fav.subtitleEmpty')
                : allFavorites.length === 1
                  ? t('fav.countOne')
                  : t('fav.countMany', { count: allFavorites.length })}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {user ? (
            <div className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-white/12 bg-white/[0.04] px-3 text-xs text-[#e4dfe0]">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-5 w-5 rounded-full object-cover"
                />
              ) : (
                <Cloud className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
              )}
              <span className="max-w-[140px] truncate font-medium text-white">
                {cloudSyncing ? t('common.syncing') : user.displayName || user.email || t('common.synced')}
              </span>
              {onSignOut && (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={onSignOut}
                  aria-label={t('common.signOut')}
                  title={t('common.signOut')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#9e989a] hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          ) : onSignIn ? (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignIn}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[#e11d48]/45 bg-[#e11d48]/14 px-4 text-xs font-semibold text-white hover:bg-[#e11d48] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{authBusy ? t('nav.signingIn') : t('fav.syncBtn')}</span>
            </button>
          ) : null}

          {allFavorites.length > 0 && (
            <>
              {selectMode ? (
                <>
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="inline-flex min-h-[40px] items-center rounded-full border border-white/15 bg-white/[0.04] px-3.5 text-xs font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    {allSelected ? t('common.deselectAll') : t('common.selectAll')}
                  </button>
                  <button
                    type="button"
                    disabled={selectedTitles.size === 0}
                    onClick={handleDeleteSelected}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#e11d48] hover:bg-[#be123c] disabled:opacity-40 px-4 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="tabular-nums">
                      {t('fav.removeSelected', { count: selectedTitles.size })}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectMode(false);
                      setSelectedTitles(new Set());
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-full px-3 text-xs font-medium text-[#9e989a] hover:bg-white/[0.06] hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('common.cancel')}</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteAll(false);
                      setSelectMode(true);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 text-xs font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('fav.select')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!confirmDeleteAll) {
                        setConfirmDeleteAll(true);
                        return;
                      }
                      setConfirmDeleteAll(false);
                      onClearTab('favorites');
                    }}
                    className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      confirmDeleteAll
                        ? 'border-[#e11d48] bg-[#e11d48] font-semibold text-white'
                        : 'border-white/12 bg-white/[0.04] text-[#d4ced0] hover:border-[#e11d48] hover:text-white'
                    }`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{confirmDeleteAll ? t('fav.confirmClear') : t('fav.clearAll')}</span>
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Filter & Search Bar */}
      {allFavorites.length > 0 && (
        <div className="mt-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex w-fit items-center gap-1 rounded-full border border-white/[0.09] bg-[#0f0f15] p-1">
            {(
              [
                { id: 'all', label: t('fav.filterAll'), count: allFavorites.length },
                { id: 'Film', label: t('nav.movies'), count: movieCount },
                { id: 'Series', label: t('nav.shows'), count: seriesCount },
              ] as const
            ).map((opt) => {
              const active = kindFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setKindFilter(opt.id)}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.3)]'
                      : 'text-[#a6a0a2] hover:text-white'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span className={`tabular-nums text-[11px] ${active ? 'text-white/90' : 'text-[#736d70]'}`}>
                    {opt.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <div className="relative flex-1 sm:flex-none sm:w-60">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8f898b]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('fav.searchPlaceholder')}
                aria-label={t('fav.searchPlaceholder')}
                className="h-10 w-full rounded-full border border-white/[0.11] bg-[#111118] ps-9 pe-8 text-xs text-white placeholder:text-[#847e81] outline-none focus:border-[#e11d48]/70"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={t('search.clear')}
                  className="absolute end-3 top-1/2 -translate-y-1/2 text-[#9e989a] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as FavSortMode)}
              aria-label="Sort favorites"
              className="h-10 rounded-full border border-white/[0.11] bg-[#111118] px-3.5 text-xs font-medium text-[#e4dfe0] outline-none focus:border-[#e11d48]/70 cursor-pointer"
            >
              <option value="recent">{t('fav.sortRecent')}</option>
              <option value="title">{t('fav.sortTitle')}</option>
              <option value="rating">{t('fav.sortRating')}</option>
            </select>
          </div>
        </div>
      )}

      {/* Favorites Grid / Empty States */}
      {allFavorites.length === 0 ? (
        <div className="mx-auto flex max-w-md flex-col items-center justify-center py-24 text-center">
          <div className="mb-5 grid h-20 w-20 place-items-center rounded-3xl border border-[#e11d48]/25 bg-gradient-to-br from-[#e11d48]/18 to-white/[0.02] shadow-[0_16px_44px_rgba(225,29,72,0.14)]">
            <Heart className="h-9 w-9 text-[#fb7185]" aria-hidden="true" />
          </div>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
            {t('fav.emptyTitle')}
          </h2>
          <p className="mt-2.5 text-sm leading-relaxed text-[#9e989a]">
            {t('fav.emptyCopy')}
          </p>
          <button
            type="button"
            onClick={onBrowseTitles}
            className="mt-7 inline-flex min-h-[46px] items-center justify-center rounded-full bg-[#e11d48] hover:bg-[#be123c] px-7 text-sm font-semibold text-white shadow-[0_10px_28px_rgba(225,29,72,0.32)] transition-colors cursor-pointer"
          >
            {t('fav.explore')}
          </button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-sm sm:text-base text-[#b5afb2]">{t('fav.noMatch')}</p>
          <button
            type="button"
            onClick={() => {
              setKindFilter('all');
              setQuery('');
            }}
            className="mt-4 inline-flex min-h-[40px] items-center rounded-full border border-white/15 bg-white/[0.05] px-5 text-xs font-semibold text-white hover:border-[#e11d48] cursor-pointer"
          >
            {t('search.clear')}
          </button>
        </div>
      ) : (
        <div className="mt-6 grid w-full min-w-0 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5">
          {visibleItems.map((item) => (
            <MediaCard
              key={`${item.kind}:${item.title}`}
              item={item}
              isFavorite={collections.favorites.has(item.title)}
              isLater={collections.later.has(item.title)}
              personalRating={personalRatings?.[item.title]}
              selectable={selectMode}
              selected={selectedTitles.has(item.title)}
              onToggleSelect={toggleSelectItem}
              onRemove={(target) => onRemoveItems('favorites', [target.title])}
              onOpenDetails={onOpenDetails}
              onQuickPlay={onQuickPlay}
              onToggleFavorite={onToggleFavorite}
              onToggleLater={onToggleLater}
            />
          ))}
        </div>
      )}
    </section>
  );
};
