import React, { useEffect, useRef, useState } from 'react';
import { CheckSquare, Cloud, Download, LogIn, LogOut, Trash2, Upload, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { LibraryTab, MediaItem } from '../types/media';
import type { EpisodeAlert } from '../services/episodeAlerts';
import { EpisodeAlertsSection } from './EpisodeAlertsSection';
import { MediaCard } from './MediaCard';
import { PWAInstallButton } from './PWAInstallButton';

interface LibraryViewProps {
  activeTab: LibraryTab;
  collections: Record<LibraryTab, Set<string>>;
  titleLookup: Map<string, MediaItem>;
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
  onWatchEpisode?: (item: MediaItem, season: number, episode: number) => void;
  onDismissEpisodeAlert?: (alertKey: string) => void;
  onDismissAllEpisodeAlerts?: (alertKeys: string[]) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
  onRemoveItems: (tab: LibraryTab, titles: string[]) => void;
  onClearTab: (tab: LibraryTab) => void;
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
  onWatchEpisode,
  onDismissEpisodeAlert,
  onDismissAllEpisodeAlerts,
  onToggleFavorite,
  onToggleLater,
  onRemoveItems,
  onClearTab,
  onExportBackup,
  onImportBackup,
}) => {
  const [selectMode, setSelectMode] = useState(false);
  const [selectedTitles, setSelectedTitles] = useState<Set<string>>(new Set());
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const alertByTitle = new Map<string, EpisodeAlert>();
  for (const alert of episodeAlerts) {
    if (!alertByTitle.has(alert.title)) alertByTitle.set(alert.title, alert);
  }

  const meta = TAB_META[activeTab];
  let titles = [...collections[activeTab]];
  if (activeTab === 'history') titles.reverse();
  const items = titles.map((t) => titleLookup.get(t)).filter((x): x is MediaItem => Boolean(x));

  // Reset selection & confirm state when switching tabs or when list empties
  useEffect(() => {
    setSelectMode(false);
    setSelectedTitles(new Set());
    setConfirmDeleteAll(false);
  }, [activeTab]);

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
      className="mx-auto min-h-[calc(100vh-140px)] max-w-[1720px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-8 sm:py-10 xl:py-12 pb-20 xl:pb-24"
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

      {/* Underline Tabs */}
      <div className="mt-2 flex items-center gap-5 sm:gap-6 overflow-x-auto no-scrollbar border-b border-white/[0.08]" role="tablist">
        {(['watching', 'later', 'favorites', 'history'] as LibraryTab[]).map((tab) => {
          const selected = activeTab === tab;
          const count = collections[tab].size;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelectTab(tab)}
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
      </div>

      {/* Section Header + Delete All / Select to Delete Controls */}
      <div className="mt-7 mb-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display text-xl xl:text-2xl font-bold text-white">{meta.label}</h2>
          <span className="text-xs xl:text-sm text-[#8e888a]">{meta.subhead}</span>
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
        )}
      </div>

      {items.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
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
                selectable={selectMode}
                selected={selectedTitles.has(item.title)}
                onToggleSelect={toggleSelectItem}
                onRemove={(target) => onRemoveItems(activeTab, [target.title])}
                onOpenDetails={onOpenDetails}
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
    </section>
  );
};
