import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Check, Film, Heart, Play, Sparkles, Star, ThumbsDown, ThumbsUp, Tv, X } from 'lucide-react';
import type { ContinueProgressEntry, MediaItem, PersonalReaction } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';
import { formatPlaybackTime } from '../services/storage';
import { useI18n } from '../services/i18n';

interface MediaCardProps {
  item: MediaItem;
  isFavorite: boolean;
  isLater: boolean;
  personalRating?: PersonalReaction;
  priority?: 'high' | 'auto' | 'lazy';
  rank?: number;
  subtitleOverride?: string;
  highlightSubtitle?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (item: MediaItem) => void;
  onRemove?: (item: MediaItem) => void;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
}

export const MediaCard: React.FC<MediaCardProps> = React.memo(({
  item,
  isFavorite,
  isLater,
  personalRating,
  priority = 'lazy',
  rank,
  subtitleOverride,
  highlightSubtitle = false,
  selectable = false,
  selected = false,
  onToggleSelect,
  onRemove,
  onOpenDetails,
  onQuickPlay,
  onToggleFavorite,
  onToggleLater,
}) => {
  const { t, translateGenreName } = useI18n();
  const [imgFailed, setImgFailed] = useState(false);
  const [heartBurst, setHeartBurst] = useState(false);
  const [hoverPreviewOpen, setHoverPreviewOpen] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);
  const posterUrl = trustedArtworkUrl(item.poster);
  const showImage = Boolean(posterUrl) && !imgFailed;

  useEffect(() => {
    setImgFailed(false);
  }, [posterUrl]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    if (selectable) return;
    if (typeof window === 'undefined' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      return;
    }
    clearHoverTimer();
    hoverTimerRef.current = window.setTimeout(() => {
      setHoverPreviewOpen(true);
    }, 380);
  };

  const handleMouseLeave = () => {
    clearHoverTimer();
    setHoverPreviewOpen(false);
  };

  const cleanSynopsis = item.overview
    ? item.overview.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    : '';

  const initials =
    item.title
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || 'D';

  const metaParts = [
    item.kind === 'Film' ? t('common.movie') : t('common.series'),
    item.year,
    item.genres?.[0] ? translateGenreName(item.genres[0]) : undefined,
  ].filter(Boolean);
  const subLine = subtitleOverride || metaParts.join(' · ') || item.source;

  const isPlayable =
    item.kind === 'Anime'
      ? /^\d+$/.test(String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '')) ||
        item.source === 'WitAnime' ||
        Boolean(item.witanimeSlug)
      : item.source === 'TMDB' && /^\d+$/.test(String(item.apiId || item.id || ''));

  const handleCardClick = () => {
    clearHoverTimer();
    setHoverPreviewOpen(false);
    if (selectable && onToggleSelect) {
      onToggleSelect(item);
      return;
    }
    onOpenDetails(item);
  };

  const isTwoDigitRank = typeof rank === 'number' && rank >= 10;

  return (
    <article
      tabIndex={0}
      role="button"
      data-spatial-card="true"
      aria-label={selectable ? `${selected ? 'Deselect' : 'Select'} ${item.title}` : `View details for ${item.title}`}
      className={`group relative min-w-0 cursor-pointer select-none rounded-lg ${
        rank ? 'flex items-end' : ''
      }`}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={handleCardClick}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && hoverPreviewOpen) {
          clearHoverTimer();
          setHoverPreviewOpen(false);
          return;
        }
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCardClick();
        }
      }}
    >
      {typeof rank === 'number' && rank > 0 && (
        <div
          aria-hidden="true"
          className={`relative z-0 shrink-0 pointer-events-none select-none transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-x-1 ${
            isTwoDigitRank
              ? '-mr-5 w-[90px] sm:w-[114px] xl:w-[128px] 2xl:w-[140px]'
              : '-mr-4 w-[58px] sm:w-[74px] xl:w-[84px] 2xl:w-[92px]'
          }`}
        >
          <svg
            width={isTwoDigitRank ? 114 : 74}
            height={140}
            viewBox={isTwoDigitRank ? '0 0 134 130' : '0 0 84 130'}
            className="block h-[112px] sm:h-[140px] xl:h-[156px] 2xl:h-[172px] w-full overflow-visible"
          >
            <defs>
              <linearGradient id={`rankFill-${rank}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#1e1e28" />
                <stop offset="65%" stopColor="#111116" />
                <stop offset="100%" stopColor="#08080b" />
              </linearGradient>
              <linearGradient id={`rankStroke-${rank}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(255,255,255,0.62)" />
                <stop offset="55%" stopColor="rgba(255,255,255,0.28)" />
                <stop offset="100%" stopColor="rgba(255,255,255,0.10)" />
              </linearGradient>
              <linearGradient id={`rankHoverStroke-${rank}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#fda4af" />
                <stop offset="55%" stopColor="#e11d48" />
                <stop offset="100%" stopColor="rgba(225,29,72,0.28)" />
              </linearGradient>
            </defs>
            <text
              x={isTwoDigitRank ? 128 : 78}
              y="122"
              textAnchor="end"
              fontSize={isTwoDigitRank ? '124' : '130'}
              fontWeight="900"
              letterSpacing={isTwoDigitRank ? '-8' : undefined}
              fill={`url(#rankFill-${rank})`}
              stroke={`url(#rankStroke-${rank})`}
              strokeWidth="2.5"
              strokeLinejoin="round"
              paintOrder="stroke fill"
              className="transition-opacity duration-200 group-hover:opacity-0 group-focus-visible:opacity-0"
              style={{ fontFamily: 'var(--font-display), sans-serif', fontVariantNumeric: 'tabular-nums' }}
            >
              {rank}
            </text>
            <text
              x={isTwoDigitRank ? 128 : 78}
              y="122"
              textAnchor="end"
              fontSize={isTwoDigitRank ? '124' : '130'}
              fontWeight="900"
              letterSpacing={isTwoDigitRank ? '-8' : undefined}
              fill={`url(#rankFill-${rank})`}
              stroke={`url(#rankHoverStroke-${rank})`}
              strokeWidth="2.75"
              strokeLinejoin="round"
              paintOrder="stroke fill"
              className="opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100"
              style={{ fontFamily: 'var(--font-display), sans-serif', fontVariantNumeric: 'tabular-nums' }}
            >
              {rank}
            </text>
          </svg>
        </div>
      )}
      <div
        className={`relative z-10 aspect-[2/3] ${
          rank ? 'flex-1 min-w-0' : 'w-full'
        } overflow-hidden rounded-lg border bg-[#121216] transition-[transform,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          selectable && selected
            ? 'border-[#e11d48] ring-2 ring-[#e11d48]/70 shadow-[0_14px_34px_rgba(225,29,72,0.28)]'
            : 'border-white/[0.08] group-hover:-translate-y-1 group-hover:border-white/25 group-hover:shadow-[0_18px_40px_rgba(0,0,0,0.65)] group-focus-visible:-translate-y-1 group-focus-visible:border-white/50'
        }`}
      >
        {showImage ? (
          <img
            src={posterUrl}
            alt=""
            loading={priority === 'lazy' ? 'lazy' : 'eager'}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03] group-focus-visible:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1d171a] via-[#121216] to-[#0a0a0d]">
            <span className="font-display text-4xl font-extrabold tracking-tighter text-[#e11d48]/25">
              {initials}
            </span>
          </div>
        )}

        {/* Scrim for legible bottom metadata */}
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/35 to-transparent"
          aria-hidden="true"
        />

        {/* Selection Checkbox or Quick Actions (Top-Right) */}
        {selectable ? (
          <button
            type="button"
            data-card-action="true"
            role="checkbox"
            aria-checked={selected}
            aria-label={selected ? `Deselect ${item.title}` : `Select ${item.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(item);
            }}
            className="absolute right-0.5 top-0.5 z-20 grid h-11 w-11 place-items-center rounded-xl cursor-pointer"
          >
            <span
              className={`grid h-8 w-8 place-items-center rounded-lg border transition-colors ${
                selected
                  ? 'border-[#e11d48] bg-[#e11d48] text-white shadow-lg'
                  : 'border-white/40 bg-[#09090c]/85 text-transparent hover:border-white'
              }`}
            >
              <Check className="h-4 w-4 stroke-[2.5]" />
            </span>
          </button>
        ) : (
          <div className="absolute right-0.5 top-0.5 z-20 flex items-center -space-x-1.5 sm:-space-x-1 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity duration-150">
            <button
              type="button"
              data-card-action="true"
              aria-pressed={isFavorite}
              aria-label={isFavorite ? `Remove ${item.title} from favorites` : `Add ${item.title} to favorites`}
              title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={(e) => {
                e.stopPropagation();
                setHeartBurst(true);
                window.setTimeout(() => setHeartBurst(false), 380);
                onToggleFavorite(item);
              }}
              className="group/btn relative grid h-11 w-11 place-items-center rounded-full cursor-pointer"
            >
              <span
                className={`relative grid h-8 w-8 place-items-center rounded-full border transition-colors duration-150 group-hover/btn:scale-110 group-active/btn:scale-90 ${
                  isFavorite
                    ? 'border-[#e11d48] bg-[#e11d48] text-white'
                    : 'border-white/20 bg-[#09090c]/92 text-[#e4dfe0] group-hover/btn:border-[#e11d48] group-hover/btn:text-white'
                }`}
              >
                {heartBurst && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-full border border-[#fb7185] animate-ping"
                  />
                )}
                <Heart className={`h-3.5 w-3.5 ${isFavorite ? 'fill-current' : ''} ${heartBurst ? 'animate-heart-pop' : ''}`} />
              </span>
            </button>

            <button
              type="button"
              data-card-action="true"
              aria-pressed={isLater}
              aria-label={isLater ? `Remove ${item.title} from watch later` : `Add ${item.title} to watch later`}
              title={isLater ? 'Remove from watch later' : 'Add to watch later'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleLater(item);
              }}
              className="group/btn grid h-11 w-11 place-items-center rounded-full cursor-pointer"
            >
              <span
                className={`grid h-8 w-8 place-items-center rounded-full border transition-colors ${
                  isLater
                    ? 'border-[#e11d48] bg-[#e11d48] text-white'
                    : 'border-white/20 bg-[#09090c]/92 text-[#e4dfe0] group-hover/btn:border-[#e11d48] group-hover/btn:text-white'
                }`}
              >
                <Bookmark className={`h-3.5 w-3.5 ${isLater ? 'fill-current' : ''}`} />
              </span>
            </button>

            {onRemove && (
              <button
                type="button"
                data-card-action="true"
                aria-label={`Delete ${item.title} from list`}
                title="Delete from list"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(item);
                }}
                className="group/btn grid h-11 w-11 place-items-center rounded-full cursor-pointer"
              >
                <span className="grid h-8 w-8 place-items-center rounded-full border border-white/20 bg-[#09090c]/92 text-[#e4dfe0] group-hover/btn:border-[#e11d48] group-hover/btn:bg-[#e11d48] group-hover/btn:text-white transition-colors">
                  <X className="h-3.5 w-3.5" />
                </span>
              </button>
            )}
          </div>
        )}

        {/* Clean Unboxed Rating + Personal Reaction in Top-Left */}
        {(item.rating || personalRating) && (
          <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 inline-flex items-center gap-1.5 text-[11px] xl:text-xs 2xl:text-[13px] font-semibold text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)] tabular-nums">
            {item.rating && (
              <span className="inline-flex items-center gap-1">
                <Star className="h-3 w-3 xl:h-3.5 xl:w-3.5 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                <span>{item.rating}</span>
              </span>
            )}
            {personalRating === 'love' && (
              <Heart className="h-3 w-3 fill-[#fb7185] text-[#fb7185]" aria-label="You loved this" />
            )}
            {personalRating === 'like' && (
              <ThumbsUp className="h-3 w-3 text-[#86efac]" aria-label="You liked this" />
            )}
            {personalRating === 'dislike' && (
              <ThumbsDown className="h-3 w-3 text-[#fca5a5]" aria-label="Not for you" />
            )}
          </div>
        )}

        {/* Title & Unboxed Sub-line (hidden when hover mini-preview opens) */}
        <div
          className={`pointer-events-none absolute inset-x-3 bottom-3 z-10 transition-opacity duration-150 ${
            hoverPreviewOpen ? 'opacity-0' : 'opacity-100'
          }`}
        >
          <h3 className="font-display text-[14.5px] xl:text-[15.5px] 2xl:text-[17px] font-bold leading-snug tracking-tight text-white line-clamp-2 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
            {item.title}
          </h3>
          <p
            className={`mt-1 truncate text-[11px] xl:text-xs 2xl:text-[13px] ${
              highlightSubtitle ? 'font-semibold text-[#fb7185]' : 'font-medium text-[#c5bfc2]'
            }`}
          >
            {subLine}
          </p>
        </div>

        {/* Desktop Dwell Hover Mini-Preview + Instant Play */}
        {hoverPreviewOpen && !selectable && (
          <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col justify-end bg-gradient-to-t from-[#07070b] via-[#0b0b11]/95 to-transparent p-3 pt-10">
            <h3 className="font-display text-[14.5px] xl:text-[15.5px] font-bold leading-snug tracking-tight text-white line-clamp-1">
              {item.title}
            </h3>
            <p className="mt-0.5 truncate text-[11px] font-medium text-[#fb7185] tabular-nums">
              {[
                item.kind === 'Film' ? t('common.movie') : t('common.series'),
                item.year,
                item.episodes
                  ? `${item.episodes} eps`
                  : item.genres?.slice(0, 2).map((g) => translateGenreName(g)).join(' · '),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {cleanSynopsis && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-[#d4ced0] line-clamp-2">
                {cleanSynopsis}
              </p>
            )}
            <div className="mt-2.5 flex items-center gap-1.5">
              {onQuickPlay && isPlayable && (
                <button
                  type="button"
                  data-card-action="true"
                  aria-label={`Play ${item.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    clearHoverTimer();
                    setHoverPreviewOpen(false);
                    onQuickPlay(item);
                  }}
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-2.5 text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>{t('common.play')}</span>
                </button>
              )}
              <button
                type="button"
                data-card-action="true"
                onClick={(e) => {
                  e.stopPropagation();
                  clearHoverTimer();
                  setHoverPreviewOpen(false);
                  onOpenDetails(item);
                }}
                className="inline-flex min-h-[34px] flex-1 items-center justify-center rounded-lg border border-white/20 bg-[#161620] hover:border-white/40 px-2.5 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                {t('common.details')}
              </button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
});

interface ContinueCardProps {
  entry: ContinueProgressEntry;
  newEpisodeCue?: string;
  onOpenDetails: (entry: ContinueProgressEntry) => void;
  onResume: (entry: ContinueProgressEntry) => void;
  onRemove: (title: string) => void;
}

export const ContinueCard: React.FC<ContinueCardProps> = React.memo(({
  entry,
  newEpisodeCue,
  onOpenDetails,
  onResume,
  onRemove,
}) => {
  const { t } = useI18n();
  const backdropUrl = trustedArtworkUrl(entry.backdrop);
  const posterUrl = trustedArtworkUrl(entry.poster);
  const artworkCandidates = [backdropUrl, posterUrl].filter(
    (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx
  );
  const [candidateIdx, setCandidateIdx] = useState(0);
  const artwork = artworkCandidates[candidateIdx] || '';
  const showImage = Boolean(artwork);
  const initials =
    entry.title
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || 'D';

  useEffect(() => {
    setCandidateIdx(0);
  }, [backdropUrl, posterUrl]);

  const watched = Math.max(0, Number(entry.watchedSeconds) || 0);
  const duration = Math.max(0, Number(entry.durationSeconds) || 0);

  const statusText =
    entry.kind === 'Series'
      ? `S${entry.season} · E${entry.episode}`
      : entry.kind === 'Anime'
        ? t('common.episodeNum', { num: entry.episode })
        : watched > 0
          ? t('common.atTime', { time: formatPlaybackTime(watched) })
          : t('common.continueMovie');

  const pct =
    duration > 0
      ? Math.round((watched / duration) * 100)
      : Number(entry.episodes) > 0
        ? Math.round((Number(entry.episode || 1) / Number(entry.episodes)) * 100)
        : 0;

  return (
    <article
      tabIndex={0}
      role="button"
      data-spatial-card="true"
      aria-label={`View details for ${entry.title}`}
      className="group relative min-w-0 cursor-pointer select-none rounded-lg"
      onClick={() => onOpenDetails(entry)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenDetails(entry);
        }
      }}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#121216] transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-white/25 group-focus-visible:-translate-y-0.5 group-focus-visible:border-white/50">
        {showImage ? (
          <img
            src={artwork}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setCandidateIdx((prev) => prev + 1)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04] group-focus-visible:scale-[1.04]"
          />
        ) : (
          <div className="relative flex h-full w-full flex-col items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(225,29,72,0.28),transparent_58%),linear-gradient(135deg,#1d171c_0%,#0f1016_60%,#0a0a0f_100%)] pb-5">
            {entry.kind === 'Anime' ? (
              <Sparkles className="mb-1 h-5 w-5 text-[#fb7185]/70" aria-hidden="true" />
            ) : entry.kind === 'Series' ? (
              <Tv className="mb-1 h-5 w-5 text-[#fb7185]/70" aria-hidden="true" />
            ) : (
              <Film className="mb-1 h-5 w-5 text-[#fb7185]/70" aria-hidden="true" />
            )}
            <span className="font-display text-lg font-extrabold tracking-wider text-white/35 select-none">
              {initials}
            </span>
          </div>
        )}

        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/40 to-transparent"
          aria-hidden="true"
        />

        <button
          type="button"
          data-card-action="true"
          aria-label={`Remove ${entry.title} from Continue Watching`}
          title="Remove from Continue Watching"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(entry.title);
          }}
          className="group/btn absolute right-0.5 top-0.5 z-20 grid h-11 w-11 place-items-center rounded-full cursor-pointer"
        >
          <span className="grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-[#09090c]/80 text-[#d4ced0] group-hover/btn:border-[#e11d48] group-hover/btn:text-white transition-colors">
            <X className="h-3.5 w-3.5" />
          </span>
        </button>

        <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-10">
          {newEpisodeCue && (
            <p className="mb-0.5 truncate text-[11px] font-semibold text-[#fb7185] drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)] tabular-nums">
              {newEpisodeCue}
            </p>
          )}
          <h3 className="font-display text-sm xl:text-[15px] 2xl:text-base font-bold leading-tight text-white truncate drop-shadow">
            {entry.title}
          </h3>
        </div>
      </div>

      {/* Progress Track */}
      {(duration > 0 || Number(entry.episodes) > 0) && (
        <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-white/15">
          <div
            className="h-full rounded-full bg-[#e11d48]"
            style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
          />
        </div>
      )}

      {/* Resume Row */}
      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs xl:text-[13px]">
        <span className="text-[#a09a9c] tabular-nums truncate">
          {statusText}
          {watched > 0 && entry.kind !== 'Film' ? ` · ${formatPlaybackTime(watched)}` : ''}
        </span>
        <button
          type="button"
          data-card-action="true"
          onClick={(e) => {
            e.stopPropagation();
            onResume(entry);
          }}
          className="inline-flex min-h-[44px] lg:min-h-0 items-center gap-1 rounded-lg px-3 py-1.5 lg:px-2 lg:py-1 text-xs xl:text-[13px] font-semibold text-[#fb7185] hover:bg-[#e11d48]/15 hover:text-white transition-colors cursor-pointer shrink-0"
        >
          <Play className="h-3 w-3 fill-current" />
          {t('common.resume')}
        </button>
      </div>
    </article>
  );
});
