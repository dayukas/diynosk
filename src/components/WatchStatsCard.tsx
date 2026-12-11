import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ContinueProgressEntry, LibraryTab, MediaItem } from '../types/media';
import type { EpisodeWatchMap } from '../services/storage';
import {
  computeWatchStats,
  formatDurationHoursMinutes,
  formatHoursCompact,
} from '../services/watchStats';

interface WatchStatsCardProps {
  collections: Record<LibraryTab, Set<string>>;
  titleLookup: Map<string, MediaItem>;
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedMap: EpisodeWatchMap;
  onBrowseTitles: () => void;
}

type StatsChartMode = 'time' | 'library';

export const WatchStatsCard: React.FC<WatchStatsCardProps> = ({
  collections,
  titleLookup,
  continueProgress,
  watchedMap,
  onBrowseTitles,
}) => {
  const [mode, setMode] = useState<StatsChartMode>('time');
  const [activeGenre, setActiveGenre] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const stats = useMemo(
    () =>
      computeWatchStats({
        collections,
        titleLookup,
        continueProgress,
        watchedMap,
      }),
    [collections, titleLookup, continueProgress, watchedMap]
  );

  const activeGenres = mode === 'time' ? stats.genreByTime : stats.genreByLibrary;
  const maxPercent = activeGenres.length > 0 ? Math.max(...activeGenres.map((g) => g.percent), 1) : 100;

  const focusedSlice = useMemo(() => {
    if (activeGenres.length === 0) return null;
    if (activeGenre) {
      const found = activeGenres.find((g) => g.genre === activeGenre);
      if (found) return found;
    }
    return activeGenres[0];
  }, [activeGenres, activeGenre]);

  // SVG Donut ring geometry
  const ringRadius = 72;
  const circumference = 2 * Math.PI * ringRadius;
  const donutSegments = useMemo(() => {
    if (activeGenres.length === 0) return [];
    const gap = activeGenres.length > 1 ? 2.5 : 0;
    let cumulative = 0;
    return activeGenres.map((slice) => {
      const arcLength = Math.max(0, (slice.percent / 100) * circumference - gap);
      const offset = circumference - cumulative;
      cumulative += (slice.percent / 100) * circumference;
      return {
        ...slice,
        dashArray: `${arcLength} ${Math.max(0, circumference - arcLength)}`,
        dashOffset: offset,
      };
    });
  }, [activeGenres, circumference]);

  const topGenreTime = stats.genreByTime[0] || null;
  const topGenreLibrary = stats.genreByLibrary[0] || null;
  const displayTopGenre = mode === 'time' ? topGenreTime : topGenreLibrary;

  return (
    <section
      aria-label="Watch time statistics"
      className="mt-6 w-full min-w-0 overflow-hidden rounded-xl border border-white/[0.08] bg-[#101016] px-4 py-5 sm:px-6 sm:py-5"
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base sm:text-lg font-bold tracking-tight text-white">
            Watch statistics
          </h2>
          <p className="mt-0.5 text-xs text-[#9e989a]">
            {mode === 'time'
              ? 'Total playback hours and genre distribution across watched titles.'
              : 'Genre distribution across your saved watch lists and history.'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-white/12 bg-white/[0.03] p-0.5"
            role="group"
            aria-label="Statistics metric mode"
          >
            <button
              type="button"
              onClick={() => {
                setMode('time');
                setActiveGenre(null);
              }}
              aria-pressed={mode === 'time'}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'time'
                  ? 'bg-[#e11d48] text-white'
                  : 'text-[#9e989a] hover:text-white'
              }`}
            >
              By watch time
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('library');
                setActiveGenre(null);
              }}
              aria-pressed={mode === 'library'}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'library'
                  ? 'bg-[#e11d48] text-white'
                  : 'text-[#9e989a] hover:text-white'
              }`}
            >
              By library
            </button>
          </div>

          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand watch statistics charts' : 'Collapse watch statistics charts'}
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/12 bg-white/[0.03] text-[#9e989a] hover:border-white/25 hover:text-white transition-colors cursor-pointer"
          >
            {collapsed ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Primary KPI summary strip (flat grid with hairline dividers, no nested cards) */}
      <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 border-t border-white/[0.07] pt-4">
        <div className="min-w-0">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8e888a]">
            Total watched
          </div>
          <div className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white tabular-nums">
            {formatHoursCompact(stats.totalHours)}
          </div>
          <div className="mt-0.5 text-xs text-[#9e989a] tabular-nums">
            {stats.totalSeconds > 0
              ? `${formatDurationHoursMinutes(stats.totalSeconds)} across playback & completed episodes`
              : 'No playback logged yet'}
          </div>
        </div>

        <div className="min-w-0 lg:border-l lg:border-white/[0.07] lg:pl-6">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8e888a]">
            {mode === 'time' ? 'Activity logged' : 'Saved library'}
          </div>
          <div className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white tabular-nums">
            {mode === 'time' ? stats.episodesWatchedCount : stats.totalLibraryTitles}
          </div>
          <div className="mt-0.5 text-xs text-[#9e989a] tabular-nums">
            {mode === 'time'
              ? `${stats.episodesWatchedCount} episode${stats.episodesWatchedCount === 1 ? '' : 's'} · ${stats.titlesWatchedCount} title${stats.titlesWatchedCount === 1 ? '' : 's'}`
              : `${stats.totalLibraryTitles} unique title${stats.totalLibraryTitles === 1 ? '' : 's'} saved`}
          </div>
        </div>

        <div className="min-w-0 lg:border-l lg:border-white/[0.07] lg:pl-6">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8e888a]">
            Top genre
          </div>
          <div className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white truncate">
            {displayTopGenre ? displayTopGenre.genre : '—'}
          </div>
          <div className="mt-0.5 text-xs text-[#9e989a] tabular-nums">
            {displayTopGenre
              ? mode === 'time'
                ? `${displayTopGenre.percent.toFixed(0)}% of hours · ${formatDurationHoursMinutes(displayTopGenre.seconds)}`
                : `${displayTopGenre.percent.toFixed(0)}% share · ${displayTopGenre.titleCount} title${displayTopGenre.titleCount === 1 ? '' : 's'}`
              : 'Waiting for watch data'}
          </div>
        </div>

        <div className="min-w-0 lg:border-l lg:border-white/[0.07] lg:pl-6">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8e888a]">
            Format split
          </div>
          {stats.formatBreakdown.length > 0 ? (
            <>
              <div
                className="mt-2.5 flex h-2 w-full overflow-hidden rounded-sm bg-white/[0.06]"
                role="img"
                aria-label={stats.formatBreakdown
                  .map((f) => `${f.label} ${Math.round(f.percent)}%`)
                  .join(', ')}
              >
                {stats.formatBreakdown.map((seg) => (
                  <div
                    key={seg.kind}
                    style={{
                      width: `${Math.max(4, seg.percent)}%`,
                      backgroundColor: seg.color,
                    }}
                    title={`${seg.label}: ${formatDurationHoursMinutes(seg.seconds)} (${Math.round(seg.percent)}%)`}
                  />
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#c7c2c4] tabular-nums">
                {stats.formatBreakdown.map((seg) => (
                  <span key={seg.kind} className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-[2px] shrink-0"
                      style={{ backgroundColor: seg.color }}
                      aria-hidden="true"
                    />
                    <span>
                      {seg.label} {Math.round(seg.percent)}%
                    </span>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="mt-2.5 h-2 w-full rounded-sm bg-white/[0.06]" />
              <div className="mt-2 text-xs text-[#9e989a]">
                Anime · Series · Films
              </div>
            </>
          )}
        </div>
      </div>

      {/* Charts area */}
      {!collapsed && (
        <div className="mt-5 border-t border-white/[0.07] pt-5">
          {activeGenres.length > 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              {/* Donut Breakdown Chart */}
              <div className="min-w-0 lg:col-span-5 flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-5">
                <div className="relative h-44 w-44 shrink-0">
                  <svg
                    viewBox="0 0 200 200"
                    className="h-full w-full -rotate-90"
                    role="img"
                    aria-label="Genre share donut chart"
                  >
                    <circle
                      cx="100"
                      cy="100"
                      r={ringRadius}
                      fill="none"
                      stroke="rgba(255,255,255,0.06)"
                      strokeWidth="22"
                    />
                    {donutSegments.map((seg) => {
                      const isHighlighted = focusedSlice?.genre === seg.genre;
                      const isDimmed = Boolean(activeGenre && activeGenre !== seg.genre);
                      return (
                        <circle
                          key={seg.genre}
                          cx="100"
                          cy="100"
                          r={ringRadius}
                          fill="none"
                          stroke={seg.color}
                          strokeWidth={isHighlighted ? 26 : 21}
                          strokeDasharray={seg.dashArray}
                          strokeDashoffset={seg.dashOffset}
                          strokeOpacity={isDimmed ? 0.35 : 1}
                          className="transition-all duration-200 cursor-pointer"
                          onMouseEnter={() => setActiveGenre(seg.genre)}
                          onMouseLeave={() => setActiveGenre(null)}
                          onClick={() =>
                            setActiveGenre((prev) => (prev === seg.genre ? null : seg.genre))
                          }
                        >
                          <title>
                            {seg.genre}: {Math.round(seg.percent)}%
                            {mode === 'time'
                              ? ` (${formatDurationHoursMinutes(seg.seconds)})`
                              : ` (${seg.titleCount} titles)`}
                          </title>
                        </circle>
                      );
                    })}
                  </svg>

                  {/* Center readout */}
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
                    <span className="max-w-[104px] truncate text-[11px] font-medium text-[#9e989a]">
                      {focusedSlice?.genre}
                    </span>
                    <span className="mt-0.5 font-display text-2xl font-extrabold text-white tabular-nums">
                      {focusedSlice ? `${Math.round(focusedSlice.percent)}%` : '0%'}
                    </span>
                    <span className="text-[11px] text-[#c7c2c4] tabular-nums">
                      {focusedSlice
                        ? mode === 'time'
                          ? formatDurationHoursMinutes(focusedSlice.seconds)
                          : `${focusedSlice.titleCount} title${focusedSlice.titleCount === 1 ? '' : 's'}`
                        : ''}
                    </span>
                  </div>
                </div>

                {/* Compact Legend */}
                <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-1 gap-x-4 gap-y-2 w-full max-w-xs">
                  {activeGenres.map((seg) => {
                    const isFocused = focusedSlice?.genre === seg.genre;
                    return (
                      <button
                        key={seg.genre}
                        type="button"
                        onMouseEnter={() => setActiveGenre(seg.genre)}
                        onMouseLeave={() => setActiveGenre(null)}
                        onFocus={() => setActiveGenre(seg.genre)}
                        onBlur={() => setActiveGenre(null)}
                        onClick={() =>
                          setActiveGenre((prev) => (prev === seg.genre ? null : seg.genre))
                        }
                        className={`flex items-center justify-between gap-2 text-left text-xs transition-opacity cursor-pointer ${
                          activeGenre && !isFocused ? 'opacity-45' : 'opacity-100'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                            style={{ backgroundColor: seg.color }}
                            aria-hidden="true"
                          />
                          <span className="truncate font-medium text-[#e4dfe0]">
                            {seg.genre}
                          </span>
                        </span>
                        <span className="shrink-0 text-[#9e989a] tabular-nums">
                          {Math.round(seg.percent)}%
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Ranked Genre Horizontal Bar Chart */}
              <div className="min-w-0 lg:col-span-7 divide-y divide-white/[0.06]">
                {activeGenres.map((seg) => {
                  const barWidth = Math.max(4, (seg.percent / maxPercent) * 100);
                  const isFocused = focusedSlice?.genre === seg.genre;
                  return (
                    <button
                      key={seg.genre}
                      type="button"
                      onMouseEnter={() => setActiveGenre(seg.genre)}
                      onMouseLeave={() => setActiveGenre(null)}
                      onFocus={() => setActiveGenre(seg.genre)}
                      onBlur={() => setActiveGenre(null)}
                      onClick={() =>
                        setActiveGenre((prev) => (prev === seg.genre ? null : seg.genre))
                      }
                      className={`flex w-full min-w-0 items-center gap-2.5 sm:gap-3 py-2.5 px-2 rounded-md text-left transition-colors cursor-pointer ${
                        isFocused ? 'bg-white/[0.04]' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <span className="inline-flex w-24 sm:w-36 shrink-0 items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: seg.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs sm:text-sm font-medium text-white">
                          {seg.genre}
                        </span>
                      </span>

                      <span
                        className="relative h-2 flex-1 overflow-hidden rounded-[3px] bg-white/[0.06]"
                        aria-hidden="true"
                      >
                        <span
                          className="block h-full rounded-[3px] transition-all duration-300"
                          style={{
                            width: `${barWidth}%`,
                            backgroundColor: seg.color,
                          }}
                        />
                      </span>

                      <span className="w-20 sm:w-36 shrink-0 text-right text-xs text-[#c7c2c4] tabular-nums">
                        {mode === 'time' ? (
                          <>
                            <span className="font-semibold text-white">
                              {seg.hours >= 1
                                ? `${seg.hours.toFixed(1)}h`
                                : formatDurationHoursMinutes(seg.seconds)}
                            </span>
                            <span className="text-[#8e888a]">
                              {' '}
                              · {Math.round(seg.percent)}%
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="font-semibold text-white">
                              {seg.titleCount} title{seg.titleCount === 1 ? '' : 's'}
                            </span>
                            <span className="text-[#8e888a]">
                              {' '}
                              · {Math.round(seg.percent)}%
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-4">
              <div>
                <p className="text-sm font-semibold text-white">
                  {mode === 'time'
                    ? 'No watch hours recorded yet'
                    : 'No categorized titles in your library yet'}
                </p>
                <p className="mt-1 text-xs text-[#9e989a]">
                  {mode === 'time'
                    ? 'Play a film or mark episodes watched to build your watch-time breakdown by genre.'
                    : 'Save movies, series, or anime to populate your genre spread.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {mode === 'time' && stats.genreByLibrary.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMode('library')}
                    className="min-h-[38px] rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs font-semibold text-white hover:border-white/35 transition-colors cursor-pointer"
                  >
                    View saved library genres
                  </button>
                )}
                <button
                  type="button"
                  onClick={onBrowseTitles}
                  className="min-h-[38px] rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  Explore titles
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
