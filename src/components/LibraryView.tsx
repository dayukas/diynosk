import React, { useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  Cloud,
  Download,
  FileDown,
  FolderPlus,
  HardDrive,
  LogIn,
  LogOut,
  Pencil,
  Play,
  Plus,
  Trash2,
  Upload,
  WifiOff,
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
  cancelOfflineDownload,
  clearAllOfflineDownloads,
  deleteOfflineDownload,
  formatBytesCompact,
  getOfflineStorageEstimate,
  offlineCacheBasePath,
  useOfflineDownloads,
  type OfflineStorageEstimate,
  type OfflineVideoRecord,
} from '../services/offlineDownloads';
import { buildEpisodeDownloadFilename, exportStreamAsMp4 } from '../services/mp4Downloader';
import type { EpisodeWatchMap } from '../services/storage';
import { EpisodeAlertsSection } from './EpisodeAlertsSection';
import { MediaCard } from './MediaCard';
import { PWAInstallButton } from './PWAInstallButton';
import { WatchStatsCard } from './WatchStatsCard';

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
}

const TAB_META: Record<
  LibraryTab,
  { label: string; subhead: string; emptyTitle: string; emptyCopy: string }
> = {
  watching: {
    label: 'Watching now',
    subhead: 'Your in-progress titles',
    emptyTitle: 'Nothing in progress',
    emptyCopy: 'Open a title and start watching to build your in-progress list.',
  },
  later: {
    label: 'Watch later',
    subhead: 'Saved for your next movie night',
    emptyTitle: 'Your watch-later list is empty',
    emptyCopy: 'Use the bookmark icon on any title to save it here.',
  },
  favorites: {
    label: 'Favorites',
    subhead: 'Titles you’ve hearted',
    emptyTitle: 'No favorites yet',
    emptyCopy: 'Tap the heart on any title to keep it in your favorites.',
  },
  history: {
    label: 'Recently viewed',
    subhead: 'Your latest visits',
    emptyTitle: 'Nothing viewed yet',
    emptyCopy: 'Open a title and it will show up here.',
  },
};

export const LibraryView: React.FC<LibraryViewProps> = ({
  activeTab,
  collections,
  titleLookup,
  continueProgress = {},
  watchedMap = {},
  personalRatings,
  customLists = [],
  episodeAlerts = [],
  user = null,
  cloudSyncing = false,
  authBusy = false,
  onSignIn,
  onSignOut,
  onShowToast,
  onSelectTab,
  onBrowseTitles,
  onOpenDetails,
  onQuickPlay,
  onWatchEpisode,
  onDismissEpisodeAlert,
  onDismissAllEpisodeAlerts,
  onToggleFavorite,
  onToggleLater,
  onRemoveItems,
  onClearTab,
  onPlayOffline,
  onCreateCustomList,
  onRenameCustomList,
  onDeleteCustomList,
  onRemoveFromCustomList,
  onExportBackup,
  onImportBackup,
}) => {
  const [selectMode, setSelectMode] = useState(false);
  const [selectedTitles, setSelectedTitles] = useState<Set<string>>(new Set());
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [activeCustomListId, setActiveCustomListId] = useState<string | null>(null);
  const [showDownloadsTab, setShowDownloadsTab] = useState(false);
  const [confirmClearDownloads, setConfirmClearDownloads] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<OfflineStorageEstimate>({
    usageBytes: 0,
    quotaBytes: 0,
    downloadsBytes: 0,
  });
  const offlineDownloads = useOfflineDownloads();
  const [exportingMp4Id, setExportingMp4Id] = useState<{ id: string; percent: number } | null>(null);
  const mp4ExportAbortRef = useRef<AbortController | null>(null);
  const [newListName, setNewListName] = useState('');
  const [renamingListId, setRenamingListId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void getOfflineStorageEstimate().then(setStorageEstimate);
  }, [offlineDownloads]);

  useEffect(() => {
    if (!confirmClearDownloads) return;
    const timer = window.setTimeout(() => setConfirmClearDownloads(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmClearDownloads]);

  const alertByTitle = new Map<string, EpisodeAlert>();
  for (const alert of episodeAlerts) {
    if (!alertByTitle.has(alert.title)) alertByTitle.set(alert.title, alert);
  }

  const activeCustomList = activeCustomListId
    ? customLists.find((list) => list.id === activeCustomListId) || null
    : null;

  const meta = activeCustomList
    ? {
        label: activeCustomList.name,
        subhead: `${activeCustomList.items.length} saved title${activeCustomList.items.length === 1 ? '' : 's'} in your custom folder`,
        emptyTitle: `“${activeCustomList.name}” has no titles yet`,
        emptyCopy: 'Open any movie, series, or anime and click “Add to List” to drop titles here.',
      }
    : TAB_META[activeTab];

  let titles = activeCustomList ? [...activeCustomList.items] : [...collections[activeTab]];
  if (!activeCustomList && activeTab === 'history') titles.reverse();
  const items = titles.map((t) => titleLookup.get(t)).filter((x): x is MediaItem => Boolean(x));

  // Reset selection & confirm state when switching tabs or when list empties
  useEffect(() => {
    setSelectMode(false);
    setSelectedTitles(new Set());
    setConfirmDeleteAll(false);
  }, [activeTab, activeCustomListId]);

  useEffect(() => {
    if (activeCustomListId && !customLists.some((l) => l.id === activeCustomListId)) {
      setActiveCustomListId(null);
    }
  }, [activeCustomListId, customLists]);

  useEffect(() => {
    if (items.length === 0) {
      setSelectMode(false);
      setSelectedTitles(new Set());
      setConfirmDeleteAll(false);
    }
  }, [items.length]);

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

  const allSelected = items.length > 0 && items.every((i) => selectedTitles.has(i.title));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedTitles(new Set());
    } else {
      setSelectedTitles(new Set(items.map((i) => i.title)));
    }
  };

  const handleDeleteSelected = () => {
    if (selectedTitles.size === 0) return;
    onRemoveItems(activeTab, [...selectedTitles]);
    setSelectedTitles(new Set());
    setSelectMode(false);
  };

  return (
    <section
      className="mx-auto w-full min-w-0 max-w-[1720px] overflow-x-clip px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-8 sm:py-10 xl:py-12 pb-20 xl:pb-24 min-h-[calc(100vh-140px)]"
      aria-label="My library"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/[0.08] pb-7">
        <div>
          <h1 className="font-display text-3xl sm:text-5xl xl:text-[54px] font-extrabold tracking-tight text-white">
            My library
          </h1>
          <p className="mt-2 text-sm xl:text-base text-[#9e989a]">
            Keep your favorites close and pick up where you left off.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {user ? (
            <div className="inline-flex min-h-[44px] items-center gap-2.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs xl:text-sm text-[#e4dfe0]">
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
              <span className="max-w-[160px] truncate font-medium text-white">
                {cloudSyncing ? 'Syncing…' : user.displayName || user.email || 'Cloud synced'}
              </span>
              {onSignOut && (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={onSignOut}
                  title="Sign out of cloud sync"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-white/10 px-2.5 py-1 text-xs font-medium text-[#b5afb2] hover:border-white/25 hover:text-white cursor-pointer whitespace-nowrap"
                >
                  <LogOut className="h-3 w-3" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              )}
            </div>
          ) : onSignIn ? (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignIn}
              title="Sign in with Google to sync your library and watch progress across devices"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#e11d48]/45 bg-[#e11d48]/14 px-4 text-xs xl:text-sm font-semibold text-white hover:bg-[#e11d48] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{authBusy ? 'Connecting…' : 'Sync with Google'}</span>
            </button>
          ) : null}

          <PWAInstallButton variant="button" onInstalledToast={onShowToast} />

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label="Import library backup file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportBackup(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={onExportBackup}
            title="Download your watch lists and history as a JSON backup"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/15 bg-white/[0.04] px-4 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-white/35 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
            <span>Export backup</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Restore watch lists and history from a JSON backup"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/15 bg-white/[0.04] px-4 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-white/35 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import backup</span>
          </button>
          <button
            type="button"
            onClick={onBrowseTitles}
            className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.04] px-5 text-xs xl:text-sm font-semibold text-white hover:border-[#e11d48] transition-colors cursor-pointer whitespace-nowrap"
          >
            Browse titles
          </button>
        </div>
      </div>

      {episodeAlerts.length > 0 && onWatchEpisode && onDismissEpisodeAlert && onDismissAllEpisodeAlerts && (
        <div className="mt-6">
          <EpisodeAlertsSection
            compactHeading
            alerts={episodeAlerts}
            onWatchEpisode={onWatchEpisode}
            onOpenDetails={onOpenDetails}
            onDismissAlert={onDismissEpisodeAlert}
            onDismissAll={onDismissAllEpisodeAlerts}
          />
        </div>
      )}

      <WatchStatsCard
        collections={collections}
        titleLookup={titleLookup}
        continueProgress={continueProgress}
        watchedMap={watchedMap}
        onBrowseTitles={onBrowseTitles}
      />

      {/* Underline Tabs */}
      <div className="mt-4 flex w-full max-w-full min-w-0 items-center gap-5 sm:gap-6 overflow-x-auto no-scrollbar border-b border-white/[0.08]" role="tablist">
        {(['watching', 'later', 'favorites', 'history'] as LibraryTab[]).map((tab) => {
          const selected = !activeCustomList && !showDownloadsTab && activeTab === tab;
          const count = collections[tab].size;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => {
                setShowDownloadsTab(false);
                setActiveCustomListId(null);
                onSelectTab(tab);
              }}
              className={`relative flex min-h-[44px] items-center gap-2 whitespace-nowrap py-3.5 text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
                selected ? 'text-white' : 'text-[#9e989a] hover:text-white'
              }`}
            >
              <span>{TAB_META[tab].label}</span>
              <span
                className={`tabular-nums text-[11px] xl:text-xs ${
                  selected ? 'text-[#fb7185]' : 'text-[#7f797c]'
                }`}
              >
                {count}
              </span>
              {selected && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#e11d48]" />
              )}
            </button>
          );
        })}

        <button
          type="button"
          role="tab"
          aria-selected={showDownloadsTab}
          onClick={() => {
            setActiveCustomListId(null);
            setShowDownloadsTab(true);
          }}
          className={`relative flex min-h-[44px] items-center gap-2 whitespace-nowrap py-3.5 text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
            showDownloadsTab ? 'text-white' : 'text-[#9e989a] hover:text-white'
          }`}
        >
          <Download className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
          <span>Offline downloads</span>
          <span
            className={`tabular-nums text-[11px] xl:text-xs ${
              showDownloadsTab ? 'text-[#fb7185]' : 'text-[#7f797c]'
            }`}
          >
            {offlineDownloads.length}
          </span>
          {showDownloadsTab && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#e11d48]" />
          )}
        </button>
      </div>

      {/* Custom Lists Bar */}
      {!showDownloadsTab && (onCreateCustomList || customLists.length > 0) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9e989a] mr-1">
            <FolderPlus className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
            <span>Custom lists:</span>
          </span>
          {customLists.map((list) => {
            const active = activeCustomListId === list.id;
            return (
              <button
                key={list.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setShowDownloadsTab(false);
                  setActiveCustomListId(active ? null : list.id);
                }}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-[#e11d48] bg-[#e11d48] text-white'
                    : 'border-white/12 bg-[#121218] text-[#e4dfe0] hover:border-white/30 hover:text-white'
                }`}
              >
                <span>{list.name}</span>
                <span className={`tabular-nums text-[11px] ${active ? 'text-white/90' : 'text-[#8e888a]'}`}>
                  {list.items.length}
                </span>
              </button>
            );
          })}
          {onCreateCustomList && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = newListName.trim();
                if (!clean) return;
                onCreateCustomList(clean);
                setNewListName('');
              }}
              className="flex w-full sm:w-auto max-w-full items-center gap-1.5"
            >
              <input
                type="text"
                maxLength={60}
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="New folder (e.g. Movie Night)"
                aria-label="New custom list folder"
                className="h-[38px] min-w-0 flex-1 sm:flex-none sm:w-56 rounded-lg border border-white/12 bg-[#14141c] px-3 text-xs text-white placeholder:text-[#7f797c] focus:border-[#e11d48]"
              />
              <button
                type="submit"
                className="inline-flex h-[38px] items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-3 text-xs font-semibold text-white hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create</span>
              </button>
            </form>
          )}
        </div>
      )}

      {showDownloadsTab ? (
        <div className="mt-7">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl xl:text-2xl font-bold text-white">
                Offline downloads
              </h2>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-xs xl:text-sm text-[#9e989a] tabular-nums">
                <HardDrive className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                <span>
                  {formatBytesCompact(storageEstimate.downloadsBytes)} saved locally
                  {storageEstimate.quotaBytes > 0
                    ? ` · ${formatBytesCompact(storageEstimate.quotaBytes)} browser storage capacity`
                    : ''}
                </span>
              </p>
            </div>

            {offlineDownloads.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!confirmClearDownloads) {
                    setConfirmClearDownloads(true);
                    return;
                  }
                  setConfirmClearDownloads(false);
                  void clearAllOfflineDownloads().then(() => {
                    onShowToast?.('Cleared all offline downloads');
                  });
                }}
                className={`inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border px-3.5 text-xs xl:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  confirmClearDownloads
                    ? 'border-[#e11d48] bg-[#e11d48] font-semibold text-white'
                    : 'border-white/15 bg-white/[0.04] text-[#d4ced0] hover:border-[#e11d48] hover:text-white'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{confirmClearDownloads ? 'Confirm remove all?' : 'Remove all downloads'}</span>
              </button>
            )}
          </div>

          {offlineDownloads.length > 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#101016] divide-y divide-white/[0.07]">
              {offlineDownloads.map((rec) => {
                const isDone = rec.status === 'completed';
                const isActive = rec.status === 'downloading';
                return (
                  <div
                    key={rec.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {rec.poster ? (
                        <img
                          src={rec.poster}
                          onError={(e) => {
                            const fallbackPoster = `${offlineCacheBasePath(rec.id)}/poster`;
                            if (!e.currentTarget.src.endsWith('/poster')) {
                              e.currentTarget.src = fallbackPoster;
                            } else {
                              e.currentTarget.style.display = 'none';
                            }
                          }}
                          alt=""
                          className="h-20 w-14 shrink-0 rounded-md object-cover bg-[#181820]"
                        />
                      ) : (
                        <div className="grid h-20 w-14 shrink-0 place-items-center rounded-md bg-[#181820] text-[#7f797c]">
                          <WifiOff className="h-5 w-5" aria-hidden="true" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm sm:text-base font-bold text-white">
                          {rec.title}
                        </h3>
                        <p className="mt-0.5 text-xs text-[#b5afb2] tabular-nums">
                          {rec.episodeLabel} · {rec.quality} · {rec.streamFormat.toUpperCase()}
                          {rec.bytesDownloaded > 0 ? ` · ${formatBytesCompact(rec.bytesDownloaded)}` : ''}
                        </p>
                        {isActive ? (
                          <div className="mt-2 flex items-center gap-2.5 max-w-xs">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full bg-[#e11d48] transition-all"
                                style={{ width: `${Math.max(3, rec.progressPercent)}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-semibold text-[#fb7185] tabular-nums">
                              {rec.progressPercent}%
                            </span>
                          </div>
                        ) : rec.status === 'failed' ? (
                          <p className="mt-1 text-xs text-[#fda4af]">
                            {rec.error || 'Download interrupted'}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs text-emerald-300">
                            Ready offline
                            {rec.subtitleCues?.length ? ` · ${rec.subtitleCues.length} Arabic sub lines cached` : ''}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                      {isDone && onPlayOffline && (
                        <button
                          type="button"
                          onClick={() => onPlayOffline(rec)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>Play offline</span>
                        </button>
                      )}
                      {isDone && (
                        exportingMp4Id?.id === rec.id ? (
                          <button
                            type="button"
                            onClick={() => {
                              mp4ExportAbortRef.current?.abort();
                              setExportingMp4Id(null);
                              onShowToast?.('MP4 export cancelled');
                            }}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/15 px-3 text-xs font-semibold text-amber-200 tabular-nums cursor-pointer whitespace-nowrap"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{exportingMp4Id.percent}%</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(exportingMp4Id)}
                            onClick={() => {
                              const ctrl = new AbortController();
                              mp4ExportAbortRef.current = ctrl;
                              setExportingMp4Id({ id: rec.id, percent: 1 });
                              const filename = buildEpisodeDownloadFilename({
                                title: rec.title,
                                kind: rec.kind,
                                season: rec.season,
                                episode: rec.episode,
                              });
                              void exportStreamAsMp4({
                                streamUrl: '',
                                offlineId: rec.id,
                                filename,
                                signal: ctrl.signal,
                                onProgress: (pct) => {
                                  setExportingMp4Id({ id: rec.id, percent: pct });
                                },
                              })
                                .then(() => {
                                  setExportingMp4Id(null);
                                  onShowToast?.(`Saved ${filename}`);
                                })
                                .catch((err: any) => {
                                  setExportingMp4Id(null);
                                  if (err?.name !== 'AbortError') {
                                    onShowToast?.(err?.message || 'Could not export MP4.');
                                  }
                                });
                            }}
                            title="Export offline copy as .MP4 file"
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-semibold text-[#e4dfe0] hover:border-[#e11d48] hover:text-white disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <FileDown className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                            <span>Save .MP4</span>
                          </button>
                        )
                      )}
                      {isActive ? (
                        <button
                          type="button"
                          onClick={() => {
                            void cancelOfflineDownload(rec.id);
                            onShowToast?.('Download cancelled');
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            void deleteOfflineDownload(rec.id);
                            onShowToast?.(`Removed offline copy of ${rec.title}`);
                          }}
                          aria-label={`Delete offline copy of ${rec.title}`}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-20 text-center">
              <h3 className="font-display text-xl xl:text-2xl font-bold text-white">
                No offline downloads yet
              </h3>
              <p className="mt-2 max-w-md mx-auto text-xs xl:text-sm text-[#9e989a]">
                Open any movie, series, or anime and click &ldquo;Save offline&rdquo; to watch without
                internet, or use &ldquo;Download .MP4&rdquo; to save files directly to your device.
              </p>
              <button
                type="button"
                onClick={onBrowseTitles}
                className="mt-5 inline-flex min-h-[44px] items-center rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                Explore titles
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Section Header + Delete All / Select to Delete Controls */}
          <div className="mt-7 mb-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-baseline gap-3">
              {activeCustomList && renamingListId === activeCustomList.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = renameDraft.trim();
                    if (clean && onRenameCustomList) {
                      onRenameCustomList(activeCustomList.id, clean);
                    }
                    setRenamingListId(null);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={60}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label="Rename custom list"
                    className="h-10 rounded-lg border border-[#e11d48] bg-[#161620] px-3 text-sm font-bold text-white"
                  />
                  <button
                    type="submit"
                    className="h-10 rounded-lg bg-[#e11d48] px-3 text-xs font-semibold text-white cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingListId(null)}
                    className="h-10 rounded-lg border border-white/15 px-3 text-xs font-medium text-[#b5afb2] cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <h2 className="font-display text-xl xl:text-2xl font-bold text-white">{meta.label}</h2>
                  <span className="text-xs xl:text-sm text-[#8e888a]">{meta.subhead}</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeCustomList && onRenameCustomList && renamingListId !== activeCustomList.id && (
                <button
                  type="button"
                  onClick={() => {
                    setRenamingListId(activeCustomList.id);
                    setRenameDraft(activeCustomList.name);
                  }}
                  className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rename</span>
                </button>
              )}
              {activeCustomList && onDeleteCustomList && (
                <button
                  type="button"
                  onClick={() => {
                    onDeleteCustomList(activeCustomList.id);
                    setActiveCustomListId(null);
                  }}
                  className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete list</span>
                </button>
              )}

              {!activeCustomList && items.length > 0 && (
                <>
                  {selectMode ? (
                    <>
                      <span className="px-1 text-xs font-medium text-[#b5afb2] tabular-nums">
                        {selectedTitles.size} selected
                      </span>

                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {allSelected ? 'Deselect all' : 'Select all'}
                      </button>

                      <button
                        type="button"
                        disabled={selectedTitles.size === 0}
                        onClick={handleDeleteSelected}
                        className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] disabled:opacity-40 disabled:cursor-not-allowed px-3.5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="tabular-nums">
                          Delete selected{selectedTitles.size > 0 ? ` (${selectedTitles.size})` : ''}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectMode(false);
                          setSelectedTitles(new Set());
                        }}
                        className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1 rounded-lg px-2.5 text-xs xl:text-sm font-medium text-[#9e989a] hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel</span>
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
                        className="inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Select</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (!confirmDeleteAll) {
                            setConfirmDeleteAll(true);
                            return;
                          }
                          setConfirmDeleteAll(false);
                          onClearTab(activeTab);
                        }}
                        className={`inline-flex min-h-[44px] md:h-9 xl:h-10 items-center gap-1.5 rounded-lg border px-3.5 text-xs xl:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          confirmDeleteAll
                            ? 'border-[#e11d48] bg-[#e11d48] font-semibold text-white'
                            : 'border-white/15 bg-white/[0.04] text-[#d4ced0] hover:border-[#e11d48] hover:text-white'
                        }`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{confirmDeleteAll ? 'Confirm delete all?' : 'Delete all'}</span>
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          {items.length > 0 ? (
            <div className="grid w-full min-w-0 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
              {items.map((item) => {
                const alert = alertByTitle.get(item.title);
                return (
                  <MediaCard
                    key={`${item.kind}:${item.title}`}
                    item={item}
                    subtitleOverride={alert ? `New · ${alert.episodeLabel} · ${alert.recencyLabel}` : undefined}
                    highlightSubtitle={Boolean(alert)}
                    isFavorite={collections.favorites.has(item.title)}
                    isLater={collections.later.has(item.title)}
                    personalRating={personalRatings?.[item.title]}
                    selectable={!activeCustomList && selectMode}
                    selected={selectedTitles.has(item.title)}
                    onToggleSelect={toggleSelectItem}
                    onRemove={(target) => {
                      if (activeCustomList && onRemoveFromCustomList) {
                        onRemoveFromCustomList(activeCustomList.id, target.title);
                      } else {
                        onRemoveItems(activeTab, [target.title]);
                      }
                    }}
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onQuickPlay}
                    onToggleFavorite={onToggleFavorite}
                    onToggleLater={onToggleLater}
                  />
                );
              })}
            </div>
          ) : (
            <div className="py-20 text-center">
              <h3 className="font-display text-xl xl:text-2xl font-bold text-white">{meta.emptyTitle}</h3>
              <p className="mt-2 text-xs xl:text-sm text-[#9e989a]">{meta.emptyCopy}</p>
              <button
                type="button"
                onClick={onBrowseTitles}
                className="mt-5 inline-flex min-h-[44px] items-center rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                Explore titles
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
};
