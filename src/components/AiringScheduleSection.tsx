import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, Star } from 'lucide-react';
import type { AiringScheduleEntry, MediaItem } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';

interface AiringScheduleSectionProps {
  entries: AiringScheduleEntry[];
  onOpenDetails: (item: MediaItem) => void;
}

function getLocalDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayTabLabel(dateKey: string, todayKey: string, tomorrowKey: string): string {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === tomorrowKey) return 'Tomorrow';
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString(undefined, { weekday: 'short' });
}

function formatCountdownLabel(airingAt: number, nowMs: number): { text: string; soon: boolean; aired: boolean } {
  const diff = airingAt - nowMs;
  if (diff <= 0) {
    return {
      text: diff > -90 * 60 * 1000 ? 'Just aired' : 'Aired',
      soon: false,
      aired: true,
    };
  }
  const totalMins = Math.max(1, Math.floor(diff / 60000));
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;

  if (days >= 1) {
    return {
      text: hours > 0 ? `In ${days}d ${hours}h` : `In ${days}d`,
      soon: false,
      aired: false,
    };
  }
  if (hours >= 1) {
    return {
      text: mins > 0 ? `In ${hours}h ${mins}m` : `In ${hours}h`,
      soon: hours < 3,
      aired: false,
    };
  }
  return {
    text: `In ${mins}m`,
    soon: true,
    aired: false,
  };
}

function formatLocalClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AiringScheduleSection: React.FC<AiringScheduleSectionProps> = ({
  entries,
  onOpenDetails,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedDay, setSelectedDay] = useState<string>('all');
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const todayKey = useMemo(() => getLocalDateKey(nowMs), [nowMs]);
  const tomorrowKey = useMemo(() => getLocalDateKey(nowMs + 86400 * 1000), [nowMs]);

  const dayTabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const key = getLocalDateKey(entry.airingAt);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const sortedKeys = [...counts.keys()].sort().slice(0, 7);
    return [
      { key: 'all', label: 'All week', count: entries.length },
      ...sortedKeys.map((key) => ({
        key,
        label: formatDayTabLabel(key, todayKey, tomorrowKey),
        count: counts.get(key) || 0,
      })),
    ];
  }, [entries, todayKey, tomorrowKey]);

  const effectiveDay = dayTabs.some((t) => t.key === selectedDay) ? selectedDay : 'all';

  const visibleEntries = useMemo(() => {
    if (effectiveDay === 'all') return entries;
    return entries.filter((entry) => getLocalDateKey(entry.airingAt) === effectiveDay);
  }, [entries, effectiveDay]);

  const displayedEntries = expanded ? visibleEntries : visibleEntries.slice(0, 8);

  if (entries.length === 0) return null;

  return (
    <section aria-label="Weekly airing schedule" className="home-section">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3 sm:gap-4">
          <div className="flex items-baseline gap-3">
            <h2 className="font-display text-xl xl:text-2xl 2xl:text-[26px] font-bold text-white flex items-center gap-2">
              <Calendar className="h-5 w-5 text-[#fb7185] shrink-0" aria-hidden="true" />
              <span>Airing schedule</span>
            </h2>
            <span className="hidden sm:inline text-xs xl:text-sm text-[#8e888a]">
              Next 7 days · local time
            </span>
          </div>

          <div
            role="tablist"
            aria-label="Filter schedule by day"
            className="inline-flex max-w-full overflow-x-auto no-scrollbar items-center rounded-lg border border-white/[0.08] bg-[#101014] p-1 gap-1"
          >
            {dayTabs.map((tab) => {
              const active = effectiveDay === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSelectedDay(tab.key);
                    setExpanded(false);
                  }}
                  className={`min-h-[44px] md:min-h-[34px] rounded-md px-3 py-1.5 text-xs xl:text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    active ? 'bg-[#e11d48] text-white' : 'text-[#b5afb2] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {visibleEntries.length > 8 && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2.5 text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {expanded ? 'Show fewer' : `Show all (${visibleEntries.length}) →`}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-3.5 xl:gap-4">
        {displayedEntries.map((entry) => {
          const poster = trustedArtworkUrl(entry.media.poster);
          const countdown = formatCountdownLabel(entry.airingAt, nowMs);
          const dayTag = formatDayTabLabel(getLocalDateKey(entry.airingAt), todayKey, tomorrowKey);
          const clockText = formatLocalClock(entry.airingAt);

          return (
            <button
              key={`sched-${entry.id}-${entry.episode}`}
              type="button"
              data-spatial-card="true"
              onClick={() => onOpenDetails(entry.media)}
              className="group flex items-center gap-3 rounded-xl border border-white/[0.08] bg-[#101016] p-2.5 text-left hover:border-[#e11d48]/55 hover:bg-[#15131c] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e11d48]"
            >
              <div className="h-[84px] w-[58px] shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#181822]">
                {poster ? (
                  <img
                    src={poster}
                    alt={entry.media.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-xs font-bold text-[#fb7185]">
                    {entry.media.title.slice(0, 2).toUpperCase()}
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                  <span className="font-semibold text-[#fb7185] truncate">
                    Ep {entry.episode} · {dayTag} {clockText}
                  </span>
                  {entry.media.rating && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[#d4ced0] font-medium">
                      <Star className="h-3 w-3 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                      {entry.media.rating}
                    </span>
                  )}
                </div>

                <p className="line-clamp-1 text-sm font-semibold text-white group-hover:text-[#fda4af] transition-colors">
                  {entry.media.title}
                </p>

                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                      countdown.soon
                        ? 'text-[#fb7185]'
                        : countdown.aired
                          ? 'text-[#86efac]'
                          : 'text-[#b5afb2]'
                    }`}
                  >
                    <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{countdown.text}</span>
                  </span>
                  {entry.media.genres?.[0] && (
                    <span className="truncate text-[#868084]">{entry.media.genres[0]}</span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
