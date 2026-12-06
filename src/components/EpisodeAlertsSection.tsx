import React, { useState } from 'react';
import { Bell, Play, X } from 'lucide-react';
import type { EpisodeAlert } from '../services/episodeAlerts';
import type { MediaItem } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';

interface EpisodeAlertsSectionProps {
  alerts: EpisodeAlert[];
  compactHeading?: boolean;
  onWatchEpisode: (item: MediaItem, season: number, episode: number) => void;
  onOpenDetails: (item: MediaItem) => void;
  onDismissAlert: (alertKey: string) => void;
  onDismissAll: (alertKeys: string[]) => void;
}

const LIST_LABEL: Record<EpisodeAlert['listSource'], string> = {
  watching: 'Watching now',
  later: 'Watch later',
  favorites: 'Favorites',
};

export const EpisodeAlertsSection: React.FC<EpisodeAlertsSectionProps> = ({
  alerts,
  compactHeading = false,
  onWatchEpisode,
  onOpenDetails,
  onDismissAlert,
  onDismissAll,
}) => {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  if (alerts.length === 0) return null;

  return (
    <section
      aria-label="New episodes for your list"
      className={compactHeading ? 'mb-7' : 'scroll-mt-24'}
    >
      <div className="mb-3.5 flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3 min-w-0">
          <h2
            className={`font-display font-bold text-white flex items-center gap-2 ${
              compactHeading ? 'text-lg xl:text-xl' : 'text-xl xl:text-2xl 2xl:text-[26px]'
            }`}
          >
            <Bell className="h-4.5 w-4.5 text-[#fb7185] shrink-0" aria-hidden="true" />
            <span className="truncate">New episodes for your list</span>
          </h2>
          <span className="text-xs xl:text-sm font-semibold text-[#fb7185] tabular-nums shrink-0">
            {alerts.length}
          </span>
        </div>

        {alerts.length > 1 && (
          <button
            type="button"
            onClick={() => onDismissAll(alerts.map((a) => a.alertKey))}
            className="inline-flex min-h-[44px] md:min-h-[36px] items-center rounded-lg px-2.5 text-xs xl:text-sm font-medium text-[#9e989a] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Dismiss all
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-3.5">
        {alerts.slice(0, 8).map((alert) => {
          const poster = trustedArtworkUrl(alert.item.poster);
          const showImg = Boolean(poster) && !failedImages[alert.alertKey];
          const watchBtnLabel =
            alert.item.kind === 'Series'
              ? `Watch S${alert.season} E${alert.episode}`
              : `Watch Ep ${alert.episode}`;

          return (
            <article
              key={alert.alertKey}
              data-spatial-card="true"
              className="group relative flex items-stretch gap-3 rounded-xl border border-white/[0.1] bg-[#101016] p-2.5 transition-colors hover:border-[#e11d48]/50 hover:bg-[#14121b]"
            >
              <button
                type="button"
                aria-label={`Open details for ${alert.title}`}
                onClick={() => onOpenDetails(alert.item)}
                className="relative h-[94px] w-[64px] shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#181822] cursor-pointer"
              >
                {showImg ? (
                  <img
                    src={poster}
                    alt={alert.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedImages((prev) => ({ ...prev, [alert.alertKey]: true }))
                    }
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-xs font-bold text-[#fb7185]">
                    {alert.title.slice(0, 2).toUpperCase()}
                  </div>
                )}
              </button>

              <div className="min-w-0 flex-1 flex flex-col justify-between py-0.5 pr-7">
                <div className="space-y-0.5">
                  <p className="text-[11px] font-semibold text-[#fb7185] tabular-nums truncate">
                    {alert.episodeLabel} · {alert.recencyLabel}
                  </p>
                  <button
                    type="button"
                    onClick={() => onOpenDetails(alert.item)}
                    className="block w-full text-left font-display text-sm font-bold leading-snug text-white hover:text-[#fda4af] transition-colors truncate cursor-pointer"
                  >
                    {alert.title}
                  </button>
                  <p className="text-[11px] text-[#9e989a] truncate">
                    {alert.episodeTitle || LIST_LABEL[alert.listSource]}
                  </p>
                </div>

                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onWatchEpisode(alert.item, alert.season, alert.episode)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3 py-1 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                    <span>{watchBtnLabel}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenDetails(alert.item)}
                    className="inline-flex min-h-[36px] items-center rounded-lg px-2 py-1 text-xs font-medium text-[#b5afb2] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Details
                  </button>
                </div>
              </div>

              <button
                type="button"
                aria-label={`Dismiss new episode alert for ${alert.title}`}
                title="Dismiss alert"
                onClick={() => onDismissAlert(alert.alertKey)}
                className="absolute right-1 top-1 grid h-9 w-9 place-items-center rounded-lg text-[#8e888a] hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
};
