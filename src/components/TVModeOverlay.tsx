import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowRight, Flame, History, Play, Search, Tv, X } from 'lucide-react';
import type { ContinueProgressEntry, MediaItem } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';

interface TVModeOverlayProps {
  open: boolean;
  continueEntries: ContinueProgressEntry[];
  trendingItems: MediaItem[];
  onContinueWatching: () => void;
  onTrending: () => void;
  onSearch: () => void;
  onResumeEntry: (entry: ContinueProgressEntry) => void;
  onOpenTitle: (item: MediaItem) => void;
  onClose: () => void;
}

export const TVModeOverlay: React.FC<TVModeOverlayProps> = ({
  open,
  continueEntries,
  trendingItems,
  onContinueWatching,
  onTrending,
  onSearch,
  onResumeEntry,
  onOpenTitle,
  onClose,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const hasContinue = continueEntries.length > 0;
  const topContinue = continueEntries[0] || null;
  const topTrending = trendingItems[0] || null;

  const ambientBackdrop = useMemo(() => {
    const raw =
      topContinue?.backdrop ||
      topContinue?.poster ||
      topTrending?.backdrop ||
      topTrending?.poster ||
      '';
    return trustedArtworkUrl(raw);
  }, [topContinue, topTrending]);

  const quickPicks = useMemo(() => {
    if (hasContinue) {
      return continueEntries.slice(0, 4).map((entry) => ({
        mode: 'continue' as const,
        key: `cont-${entry.title}`,
        entry,
      }));
    }
    return trendingItems.slice(0, 4).map((item, idx) => ({
      mode: 'trending' as const,
      key: `trend-${item.kind}-${item.id}`,
      item,
      rank: idx + 1,
    }));
  }, [hasContinue, continueEntries, trendingItems]);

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

  if (!open) return null;

  const topContinueProgressPct = topContinue?.durationSeconds
    ? Math.min(99, Math.max(4, Math.round((topContinue.watchedSeconds / topContinue.durationSeconds) * 100)))
    : 0;

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label="TV Mode quick launcher"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#070709]/95 backdrop-blur-2xl"
    >
      {/* Ambient background artwork */}
      {ambientBackdrop && (
        <div className="pointer-events-none fixed inset-0 overflow-hidden">
          <img
            src={ambientBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full scale-105 object-cover opacity-20 blur-2xl"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse at 50% 15%, rgba(225,29,72,0.16), transparent 55%), linear-gradient(180deg, rgba(7,7,9,0.72) 0%, rgba(7,7,9,0.92) 55%, #070709 100%)',
            }}
          />
        </div>
      )}

      <div className="relative z-10 mx-auto flex min-h-full max-w-[1640px] flex-col justify-between px-6 py-6 sm:px-10 sm:py-8 xl:px-14 xl:py-10 2xl:px-20 2xl:py-12">
        {/* Header Bar */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="grid h-12 w-12 place-items-center rounded-2xl border border-[#e11d48]/40 bg-[#e11d48]/15 text-[#fb7185] shadow-[0_8px_28px_rgba(225,29,72,0.25)]">
              <Tv className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <span className="font-display text-xl xl:text-2xl font-extrabold tracking-[0.12em] text-white">
                  DIYNOSK
                </span>
                <span className="text-xs xl:text-sm font-semibold uppercase tracking-[0.14em] text-[#fb7185]">
                  TV Mode
                </span>
              </div>
              <p className="text-xs xl:text-sm text-[#a8a2a6]">
                Jump straight to a destination using your D-pad or keyboard.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center gap-2.5 rounded-xl border border-white/[0.14] bg-[#121218]/90 px-4 py-2.5 text-sm xl:text-base font-medium text-[#e4dfe0] hover:border-white/35 hover:bg-[#1a1a22] hover:text-white transition-colors cursor-pointer"
          >
            <span>Browse standard site</span>
            <X className="h-4 w-4 text-[#a8a2a6]" aria-hidden="true" />
          </button>
        </header>

        {/* Primary 3-Tile D-Pad Destination Hub */}
        <main className="my-auto py-6 xl:py-8 space-y-8 xl:space-y-10">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5 xl:gap-6">
            {/* Tile 1: Continue Watching */}
            <button
              type="button"
              data-tv-initial={hasContinue ? 'true' : undefined}
              onClick={onContinueWatching}
              className="group relative flex min-h-[180px] xl:min-h-[210px] 2xl:min-h-[240px] flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.12] bg-gradient-to-br from-[#16131a] via-[#101016] to-[#0b0b0f] p-6 xl:p-7 text-left transition-all duration-200 hover:-translate-y-1 hover:border-[#fb7185]/70 hover:bg-[#19131b] focus:border-[#fb7185] focus:bg-[#19131b] focus:shadow-[0_0_0_2px_rgba(255,255,255,0.8),0_0_28px_rgba(225,29,72,0.4)] cursor-pointer"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="grid h-12 w-12 xl:h-14 xl:w-14 place-items-center rounded-2xl border border-[#e11d48]/35 bg-[#e11d48]/15 text-[#fb7185] group-hover:bg-[#e11d48] group-hover:text-white group-focus:bg-[#e11d48] group-focus:text-white transition-colors">
                  <History className="h-6 w-6 xl:h-7 xl:w-7" aria-hidden="true" />
                </div>
                <span className="text-xs xl:text-sm font-semibold uppercase tracking-[0.08em] text-[#b5afb2] tabular-nums">
                  {hasContinue
                    ? `${continueEntries.length} ${continueEntries.length === 1 ? 'title' : 'titles'}`
                    : 'Watchlist'}
                </span>
              </div>

              <div className="mt-5 space-y-1.5">
                <h2 className="font-display text-2xl xl:text-[28px] 2xl:text-[32px] font-bold tracking-tight text-white">
                  Continue Watching
                </h2>
                {topContinue ? (
                  <div className="space-y-2">
                    <p className="text-sm xl:text-base text-[#d4ced0] truncate">
                      Resume <span className="font-semibold text-white">{topContinue.title}</span>
                      {topContinue.kind !== 'Film' && topContinue.episode
                        ? ` · S${topContinue.season || 1} E${topContinue.episode}`
                        : ''}
                    </p>
                    {topContinueProgressPct > 0 && (
                      <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-[#e11d48]"
                          style={{ width: `${topContinueProgressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm xl:text-base text-[#a8a2a6]">
                    Jump to your saved watchlist and viewing history.
                  </p>
                )}
              </div>

              <div className="mt-5 inline-flex items-center gap-2 text-sm xl:text-base font-semibold text-[#fb7185] group-hover:text-white group-focus:text-white transition-colors">
                <span>{hasContinue ? 'Open Continue Watching' : 'Open My Library'}</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1 group-focus:translate-x-1" />
              </div>
            </button>

            {/* Tile 2: Trending */}
            <button
              type="button"
              data-tv-initial={!hasContinue ? 'true' : undefined}
              onClick={onTrending}
              className="group relative flex min-h-[180px] xl:min-h-[210px] 2xl:min-h-[240px] flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.12] bg-gradient-to-br from-[#171315] via-[#101016] to-[#0b0b0f] p-6 xl:p-7 text-left transition-all duration-200 hover:-translate-y-1 hover:border-[#fb7185]/70 hover:bg-[#19131b] focus:border-[#fb7185] focus:bg-[#19131b] focus:shadow-[0_0_0_2px_rgba(255,255,255,0.8),0_0_28px_rgba(225,29,72,0.4)] cursor-pointer"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="grid h-12 w-12 xl:h-14 xl:w-14 place-items-center rounded-2xl border border-[#f59e0b]/35 bg-[#f59e0b]/15 text-[#fbbf24] group-hover:bg-[#e11d48] group-hover:border-[#e11d48] group-hover:text-white group-focus:bg-[#e11d48] group-focus:border-[#e11d48] group-focus:text-white transition-colors">
                  <Flame className="h-6 w-6 xl:h-7 xl:w-7" aria-hidden="true" />
                </div>
                <span className="text-xs xl:text-sm font-semibold uppercase tracking-[0.08em] text-[#b5afb2] tabular-nums">
                  {trendingItems.length > 0 ? `${trendingItems.length} featured` : 'Weekly hits'}
                </span>
              </div>

              <div className="mt-5 space-y-1.5">
                <h2 className="font-display text-2xl xl:text-[28px] 2xl:text-[32px] font-bold tracking-tight text-white">
                  Trending
                </h2>
                <p className="text-sm xl:text-base text-[#a8a2a6] line-clamp-2">
                  {topTrending
                    ? `#1 right now: ${topTrending.title} and this week’s top films & series.`
                    : 'Explore what everyone is watching across movies, series, and anime.'}
                </p>
              </div>

              <div className="mt-5 inline-flex items-center gap-2 text-sm xl:text-base font-semibold text-[#fb7185] group-hover:text-white group-focus:text-white transition-colors">
                <span>Jump to Trending now</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1 group-focus:translate-x-1" />
              </div>
            </button>

            {/* Tile 3: Search */}
            <button
              type="button"
              onClick={onSearch}
              className="group relative flex min-h-[180px] xl:min-h-[210px] 2xl:min-h-[240px] flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.12] bg-gradient-to-br from-[#14141d] via-[#101016] to-[#0b0b0f] p-6 xl:p-7 text-left transition-all duration-200 hover:-translate-y-1 hover:border-[#fb7185]/70 hover:bg-[#19131b] focus:border-[#fb7185] focus:bg-[#19131b] focus:shadow-[0_0_0_2px_rgba(255,255,255,0.8),0_0_28px_rgba(225,29,72,0.4)] cursor-pointer"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="grid h-12 w-12 xl:h-14 xl:w-14 place-items-center rounded-2xl border border-white/15 bg-white/[0.08] text-white group-hover:bg-[#e11d48] group-hover:border-[#e11d48] group-focus:bg-[#e11d48] group-focus:border-[#e11d48] transition-colors">
                  <Search className="h-6 w-6 xl:h-7 xl:w-7" aria-hidden="true" />
                </div>
                <span className="text-xs xl:text-sm font-semibold uppercase tracking-[0.08em] text-[#b5afb2]">
                  All sources
                </span>
              </div>

              <div className="mt-5 space-y-1.5">
                <h2 className="font-display text-2xl xl:text-[28px] 2xl:text-[32px] font-bold tracking-tight text-white">
                  Search
                </h2>
                <p className="text-sm xl:text-base text-[#a8a2a6] line-clamp-2">
                  Find any movie, series, or anime by title, genre, release year, or rating.
                </p>
              </div>

              <div className="mt-5 inline-flex items-center gap-2 text-sm xl:text-base font-semibold text-[#fb7185] group-hover:text-white group-focus:text-white transition-colors">
                <span>Open instant search</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1 group-focus:translate-x-1" />
              </div>
            </button>
          </div>

          {/* Direct Quick-Launch Strip */}
          {quickPicks.length > 0 && (
            <section aria-label={hasContinue ? 'Quick resume' : 'Trending spotlight'} className="space-y-3.5">
              <div className="flex items-center justify-between gap-4">
                <h3 className="font-display text-lg xl:text-xl font-bold text-white">
                  {hasContinue ? 'Quick resume' : 'Trending spotlight'}
                </h3>
                <span className="text-xs xl:text-sm text-[#8e888a]">
                  Press ↓ to select a title directly
                </span>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 xl:gap-5">
                {quickPicks.map((pick) => {
                  const title = pick.mode === 'continue' ? pick.entry.title : pick.item.title;
                  const artwork = trustedArtworkUrl(
                    pick.mode === 'continue'
                      ? pick.entry.backdrop || pick.entry.poster
                      : pick.item.backdrop || pick.item.poster
                  );
                  const subtitle =
                    pick.mode === 'continue'
                      ? pick.entry.kind === 'Film'
                        ? 'Resume movie'
                        : `Resume · S${pick.entry.season || 1} E${pick.entry.episode || 1}`
                      : `#${pick.rank} Trending · ${pick.item.kind === 'Film' ? 'Movie' : pick.item.kind}`;

                  const pct =
                    pick.mode === 'continue' && pick.entry.durationSeconds
                      ? Math.min(99, Math.max(4, Math.round((pick.entry.watchedSeconds / pick.entry.durationSeconds) * 100)))
                      : 0;

                  return (
                    <button
                      key={pick.key}
                      type="button"
                      onClick={() => {
                        if (pick.mode === 'continue') {
                          onResumeEntry(pick.entry);
                        } else {
                          onOpenTitle(pick.item);
                        }
                      }}
                      className="group relative aspect-[16/9] overflow-hidden rounded-xl border border-white/[0.1] bg-[#121218] text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-[#fb7185]/70 focus:border-[#fb7185] cursor-pointer"
                    >
                      {artwork ? (
                        <img
                          src={artwork}
                          alt={title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover opacity-80 transition-transform duration-300 group-hover:scale-105 group-focus:scale-105"
                        />
                      ) : (
                        <div className="h-full w-full bg-[#16161f]" />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/45 to-transparent" />

                      <div className="absolute inset-x-0 bottom-0 p-3.5 xl:p-4 space-y-1">
                        <div className="flex items-center gap-1.5 text-[11px] xl:text-xs font-semibold text-[#fb7185]">
                          <Play className="h-3 w-3 fill-current shrink-0" aria-hidden="true" />
                          <span className="truncate">{subtitle}</span>
                        </div>
                        <p className="text-sm xl:text-base font-bold text-white truncate">{title}</p>
                        {pct > 0 && (
                          <div className="h-1 w-full overflow-hidden rounded-full bg-white/15">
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
        </main>

        {/* Bottom Remote / Keyboard Legend */}
        <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-4 text-xs xl:text-sm text-[#9e989a]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span>
              <strong className="font-semibold text-white">Arrow keys / D-Pad</strong> Move focus
            </span>
            <span>
              <strong className="font-semibold text-white">Enter</strong> Select
            </span>
            <span>
              <strong className="font-semibold text-white">Back / Esc</strong> Standard view
            </span>
          </div>
          <span className="text-[#8e888a]">Large-screen TV layout</span>
        </footer>
      </div>
    </div>
  );
};
