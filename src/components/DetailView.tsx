import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  Check,
  Eye,
  Film,
  FolderPlus,
  Heart,
  Layers,
  Play,
  Plus,
  Share2,
  Star,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type {
  ContinueProgressEntry,
  CustomUserList,
  DetailCastMember,
  DetailExtras,
  MediaItem,
  PersonalRatingsMap,
  PersonalReaction,
  TMDBEpisode,
  TMDBSeason,
} from '../types/media';
import {
  fetchAnimeReleasedCount,
  fetchDetailExtras,
  fetchTMDBSeasonEpisodes,
  fetchTMDBSeasons,
  trustedArtworkUrl,
  trustedTrailerThumbnail,
} from '../services/catalogApi';
import { copyTextToClipboard, episodeWatchEntryKey, episodeWatchIdentity, formatPlaybackTime } from '../services/storage';
import { MediaCard } from './MediaCard';

interface DetailViewProps {
  item: MediaItem;
  progress?: ContinueProgressEntry;
  isFavorite: boolean;
  isLater: boolean;
  personalRating?: PersonalReaction;
  personalRatingsMap?: PersonalRatingsMap;
  customLists?: CustomUserList[];
  favoritesSet: Set<string>;
  laterSet: Set<string>;
  watchedMap: Record<string, Record<string, number>>;
  onBack: () => void;
  onPlay: (item: MediaItem, season: number, episode: number) => void;
  onQuickPlay?: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
  onRateTitle?: (item: MediaItem, reaction: PersonalReaction | null) => void;
  onToggleCustomList?: (listId: string, item: MediaItem) => void;
  onCreateCustomList?: (name: string, initialItem?: MediaItem) => void;
  onToggleEpisodeWatched: (item: MediaItem, season: number, episode: number) => void;
  onOpenOtherDetails: (item: MediaItem) => void;
  onSelectCast?: (person: DetailCastMember) => void;
  onShowToast?: (msg: string) => void;
}

const ANIME_FORMAT_LABELS: Record<string, string> = {
  MOVIE: 'Feature film',
  TV: 'TV',
  TV_SHORT: 'TV short',
  TV_SPECIAL: 'TV special',
  ONA: 'ONA',
  OVA: 'OVA',
  SPECIAL: 'Special',
  MUSIC: 'Music video',
};

export const DetailView: React.FC<DetailViewProps> = ({
  item,
  progress,
  isFavorite,
  isLater,
  personalRating,
  personalRatingsMap,
  customLists = [],
  favoritesSet,
  laterSet,
  watchedMap,
  onBack,
  onPlay,
  onQuickPlay,
  onToggleFavorite,
  onToggleLater,
  onRateTitle,
  onToggleCustomList,
  onCreateCustomList,
  onToggleEpisodeWatched,
  onOpenOtherDetails,
  onSelectCast,
  onShowToast,
}) => {
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [seasons, setSeasons] = useState<TMDBSeason[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number>(progress?.season || 1);
  const [episodes, setEpisodes] = useState<Array<TMDBEpisode | number>>([]);
  const [epStart, setEpStart] = useState(1);
  const [epLoading, setEpLoading] = useState(false);
  const [epStatus, setEpStatus] = useState('');
  const [epError, setEpError] = useState(false);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpError, setJumpError] = useState(false);
  const [epRetryNonce, setEpRetryNonce] = useState(0);

  const [extras, setExtras] = useState<DetailExtras>({ trailerKey: '', cast: [], recommendations: [] });
  const [extrasLoading, setExtrasLoading] = useState(false);
  const [extrasError, setExtrasError] = useState(false);
  const [extrasRetryNonce, setExtrasRetryNonce] = useState(0);
  const [trailerPlaying, setTrailerPlaying] = useState(false);
  const [listMenuOpen, setListMenuOpen] = useState(false);
  const [newListName, setNewListName] = useState('');

  const trailerRef = useRef<HTMLElement>(null);
  const listMenuRef = useRef<HTMLDivElement>(null);

  const isFilmLike = item.kind === 'Film' || (item.kind === 'Anime' && item.format === 'MOVIE');
  const numericApiId = /^\d+$/.test(String(item.apiId || item.id || ''));
  const numericAnimeId = /^\d+$/.test(String(item.anilistId || (item.source === 'AniList' ? item.id : '') || ''));
  const hasWitAnime = item.source === 'WitAnime' || Boolean(item.witanimeSlug);
  const canPlay = item.kind === 'Anime' ? numericAnimeId || hasWitAnime : item.source === 'TMDB' && numericApiId;

  const resumeSeason = Math.max(1, Number(progress?.season) || 1);
  const resumeEpisode = Math.max(1, Number(progress?.episode) || 1);
  const resumeWatched = Math.max(0, Number(progress?.watchedSeconds) || 0);
  const hasResume = Boolean(progress) || resumeWatched > 0;

  useEffect(() => {
    setOverviewExpanded(false);
    setSelectedSeason(progress?.season || 1);
    setEpStart(1);
    setJumpInput('');
    setJumpError(false);
    setTrailerPlaying(false);
    setListMenuOpen(false);
  }, [item.title, item.kind, item.id]);

  useEffect(() => {
    if (!listMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (listMenuRef.current && !listMenuRef.current.contains(e.target as Node)) {
        setListMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setListMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [listMenuOpen]);

  // Load seasons / episodes
  useEffect(() => {
    if (isFilmLike) {
      setSeasons([]);
      setEpisodes([]);
      setEpStatus('');
      setEpError(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const load = async () => {
      setEpLoading(true);
      setEpError(false);
      setEpisodes([]);
      setEpStart(1);

      try {
        if (item.kind === 'Series') {
          setEpStatus('Loading released seasons…');
          const apiId = String(item.apiId || item.id || '');
          const loadedSeasons = await fetchTMDBSeasons(apiId, controller.signal);
          if (cancelled) return;
          setSeasons(loadedSeasons);
          if (!loadedSeasons.length) {
            setEpStatus('No released seasons are available.');
            setEpLoading(false);
            return;
          }
          const chosen = loadedSeasons.some((s) => Number(s.season_number) === selectedSeason)
            ? selectedSeason
            : Number(loadedSeasons[0].season_number);
          if (chosen !== selectedSeason) setSelectedSeason(chosen);
          setEpStatus(`Loading Season ${chosen} episodes…`);
          const seasonEps = await fetchTMDBSeasonEpisodes(apiId, chosen, controller.signal);
          if (cancelled) return;
          setEpisodes(seasonEps);
          if (hasResume && chosen === resumeSeason) {
            const idx = seasonEps.findIndex((e) => Number(e.episode_number) === resumeEpisode);
            if (idx >= 0) setEpStart(Math.floor(idx / 24) * 24 + 1);
          }
          setEpStatus(seasonEps.length ? '' : 'No released episodes are listed for this season yet.');
        } else if (item.kind === 'Anime') {
          const slug = item.witanimeSlug || (item.source === 'WitAnime' ? String(item.id || '') : '');
          setSeasons([]);
          setEpStatus(slug && !item.anilistId ? 'Checking WitAnime episode list…' : 'Checking AniList release schedule…');
          const anilistId = String(item.anilistId || (item.source === 'AniList' ? item.id : '') || '');
          const count = await fetchAnimeReleasedCount(anilistId, controller.signal, slug);
          if (cancelled) return;
          const animeList = Array.from({ length: count }, (_, idx) => idx + 1);
          setEpisodes(animeList);
          if (hasResume && resumeEpisode >= 1 && resumeEpisode <= count) {
            setEpStart(Math.floor((resumeEpisode - 1) / 24) * 24 + 1);
          }
          setEpStatus(count ? '' : 'No episodes have aired yet; upcoming episodes are hidden.');
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          setEpError(true);
          setEpStatus(
            item.kind === 'Series'
              ? 'Could not load released seasons or episodes.'
              : 'Could not load the AniList release schedule.'
          );
        }
      } finally {
        if (!cancelled) setEpLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [item.title, item.kind, item.id, selectedSeason, isFilmLike, epRetryNonce]);

  // Load trailer, cast, recommendations
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setExtras({ trailerKey: '', cast: [], recommendations: [] });
    setExtrasError(false);

    const id = item.kind === 'Anime' ? String(item.anilistId || item.id || '') : String(item.apiId || item.id || '');
    const isWit = item.kind === 'Anime' && (item.source === 'WitAnime' || Boolean(item.witanimeSlug));
    if (!isWit && (!/^\d+$/.test(id) || (item.kind !== 'Anime' && item.source !== 'TMDB'))) {
      setExtrasLoading(false);
      return;
    }

    setExtrasLoading(true);
    fetchDetailExtras(item, controller.signal)
      .then((data) => {
        if (!cancelled) setExtras(data);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) setExtrasError(true);
      })
      .finally(() => {
        if (!cancelled) setExtrasLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [item.title, item.kind, item.id, extrasRetryNonce]);

  const backdrop = trustedArtworkUrl(item.backdrop);
  const poster = trustedArtworkUrl(item.poster);
  const heroArt = backdrop || poster;
  const posterOnly = !backdrop && Boolean(poster);

  const initials =
    item.title
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || 'D';

  const watchIdentity = episodeWatchIdentity(item);
  const watchedSet = watchedMap[watchIdentity] || {};

  const PAGE_LIMIT = 24;
  const totalEps = episodes.length;
  const episodeNumbers = episodes.map((ep) =>
    item.kind === 'Anime' ? Number(ep) : Number((ep as TMDBEpisode).episode_number)
  );
  const minEpNum = episodeNumbers.length ? Math.min(...episodeNumbers) : 1;
  const maxEpNum = episodeNumbers.length ? Math.max(...episodeNumbers) : totalEps;
  const maxStart = Math.max(1, totalEps - PAGE_LIMIT + 1);
  const safeStart = Math.max(1, Math.min(maxStart, epStart));
  const visibleEps = episodes.slice(safeStart - 1, safeStart - 1 + PAGE_LIMIT);
  const firstVisibleEp = visibleEps.length
    ? item.kind === 'Anime'
      ? Number(visibleEps[0])
      : Number((visibleEps[0] as TMDBEpisode).episode_number)
    : safeStart;
  const lastVisibleEp = visibleEps.length
    ? item.kind === 'Anime'
      ? Number(visibleEps[visibleEps.length - 1])
      : Number((visibleEps[visibleEps.length - 1] as TMDBEpisode).episode_number)
    : Math.min(totalEps, safeStart + PAGE_LIMIT - 1);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(jumpInput);
    if (!totalEps || !Number.isInteger(num) || !episodeNumbers.includes(num)) {
      setJumpError(true);
      setEpStatus(
        totalEps
          ? `Enter an episode from ${minEpNum} to ${maxEpNum}.`
          : 'Episode data is still loading.'
      );
      return;
    }
    setJumpError(false);
    setEpStatus('');
    onPlay(item, item.kind === 'Series' ? selectedSeason : 1, num);
  };

  const trailerThumb = trustedTrailerThumbnail(extras.trailerKey);
  const trailerArt = backdrop || poster || trailerThumb;

  return (
    <section className="min-h-screen bg-[#070709] text-[#f4f1f0]" aria-labelledby="detailTitle">
      {/* Hero Banner */}
      <div className="relative min-h-[410px] sm:min-h-[490px] xl:min-h-[580px] 2xl:min-h-[640px] w-full overflow-x-clip bg-[#0c0c10] flex items-end">
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          {heroArt ? (
            <img
              src={heroArt}
              alt=""
              decoding="async"
              referrerPolicy="no-referrer"
              className={`h-full w-full object-cover ${
                posterOnly ? 'scale-105 opacity-30' : 'object-center'
              }`}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-end pr-12 bg-[#111115]">
              <span className="font-display text-[180px] font-extrabold tracking-tighter text-[#e11d48]/15">
                {initials}
              </span>
            </div>
          )}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(90deg, rgba(7,7,9,0.98) 0%, rgba(7,7,9,0.86) 34%, rgba(7,7,9,0.44) 68%, rgba(7,7,9,0.22) 100%), linear-gradient(0deg, #070709 0%, rgba(7,7,9,0.45) 20%, transparent 62%)',
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#070709] via-[#070709]/65 to-transparent sm:hidden" />
        </div>

        <div
          className={`relative ${
            listMenuOpen ? 'z-30' : 'z-10'
          } mx-auto flex w-full max-w-[1720px] flex-col justify-between gap-6 sm:gap-10 px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-5 sm:py-8 pb-8 sm:pb-12 min-h-[410px] sm:min-h-[490px] xl:min-h-[580px] 2xl:min-h-[640px]`}
        >
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-2 rounded-lg border border-white/15 bg-[#0c0c10]/80 px-4 text-xs xl:text-sm font-medium text-[#f4f1f0] backdrop-blur-md hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                const copied = await copyTextToClipboard(window.location.href);
                onShowToast?.(copied ? 'Share link copied' : 'Copy link from your address bar');
              }}
              aria-label={`Copy share link for ${item.title}`}
              className="inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-2 rounded-lg border border-white/15 bg-[#0c0c10]/80 px-4 text-xs xl:text-sm font-medium text-[#f4f1f0] backdrop-blur-md hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
            >
              <Share2 className="h-3.5 w-3.5 text-[#fb7185]" />
              <span>Share</span>
            </button>
          </div>

          <div className="flex items-end justify-between gap-8 lg:gap-10">
            <div className="w-full max-w-[740px] xl:max-w-[820px]">
              {/* Unboxed Metadata Line */}
              <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs xl:text-sm font-medium text-[#d4ced0]">
                <span className="uppercase tracking-[0.12em] font-semibold text-[#fb7185]">
                  {item.kind === 'Film' ? 'Movie' : item.kind}
                </span>
                {item.year && (
                  <>
                    <span className="text-white/30">·</span>
                    <span className="tabular-nums">{item.year}</span>
                  </>
                )}
                {item.kind === 'Anime' && item.format && (
                  <>
                    <span className="text-white/30">·</span>
                    <span>
                      {ANIME_FORMAT_LABELS[item.format] ||
                        item.format.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}
                    </span>
                  </>
                )}
                {item.rating && (
                  <>
                    <span className="text-white/30">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-white tabular-nums">
                      <Star className="h-3.5 w-3.5 fill-[#f5c542] text-[#f5c542]" />
                      {item.rating}
                    </span>
                  </>
                )}
                {item.genres?.length > 0 && (
                  <>
                    <span className="text-white/30">·</span>
                    <span className="text-[#b5afb2]">{item.genres.slice(0, 4).join(' / ')}</span>
                  </>
                )}
              </div>

              <h1
                id="detailTitle"
                className="font-display text-3xl sm:text-5xl lg:text-[54px] xl:text-6xl 2xl:text-[66px] font-extrabold leading-[1.01] tracking-tight text-white [text-wrap:balance]"
              >
                {item.title}
              </h1>

              {item.overview && (
                <div className="mt-4">
                  <p
                    className={`max-w-[64ch] text-sm sm:text-[15px] xl:text-base 2xl:text-[17px] leading-relaxed text-[#d6d0d2] ${
                      !overviewExpanded && item.overview.length > 300 ? 'line-clamp-5' : ''
                    }`}
                  >
                    {item.overview}
                  </p>
                  {item.overview.length > 300 && (
                    <button
                      type="button"
                      onClick={() => setOverviewExpanded((p) => !p)}
                      className="mt-1.5 inline-flex min-h-[44px] lg:min-h-0 items-center text-xs xl:text-sm font-semibold text-[#fb7185] underline underline-offset-4 hover:text-white cursor-pointer"
                    >
                      {overviewExpanded ? 'Show less' : 'Read full description'}
                    </button>
                  )}
                </div>
              )}

              {hasResume && (
                <p className="mt-3 text-xs xl:text-sm font-medium text-[#fda4af] tabular-nums">
                  {item.kind === 'Series'
                    ? `Resume Season ${resumeSeason} · Episode ${resumeEpisode}`
                    : item.kind === 'Anime'
                      ? `Resume Episode ${resumeEpisode}`
                      : 'Continue from your saved position'}
                  {resumeWatched > 0 ? ` · ${formatPlaybackTime(resumeWatched)}` : ''}
                </p>
              )}

              <div className="mt-6 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 xl:gap-3.5">
                <button
                  type="button"
                  data-tv-initial="true"
                  disabled={!canPlay}
                  onClick={() =>
                    onPlay(
                      item,
                      item.kind === 'Series' ? (hasResume ? resumeSeason : selectedSeason) : 1,
                      hasResume
                        ? resumeEpisode
                        : item.kind === 'Series'
                          ? Number((episodes[0] as TMDBEpisode)?.episode_number || 1)
                          : 1
                    )
                  }
                  className="inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[50px] sm:min-w-[146px] items-center justify-center gap-2 rounded-lg bg-[#e11d48] hover:bg-[#be123c] disabled:opacity-45 disabled:cursor-not-allowed px-6 text-sm xl:text-base font-semibold text-white shadow-lg shadow-[#e11d48]/25 transition-colors cursor-pointer"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{canPlay ? (hasResume ? 'Resume' : 'Watch now') : 'Playback unavailable'}</span>
                </button>

                <button
                  type="button"
                  aria-pressed={isLater}
                  onClick={() => onToggleLater(item)}
                  className={`inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[50px] items-center justify-center gap-2 rounded-lg border px-4 xl:px-5 text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
                    isLater
                      ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                      : 'border-white/20 bg-white/[0.05] text-[#e4dfe0] hover:border-white/40 hover:text-white'
                  }`}
                >
                  <Bookmark className={`h-4 w-4 ${isLater ? 'fill-current' : ''}`} />
                  <span>{isLater ? 'Saved for later' : 'Save for later'}</span>
                </button>

                <button
                  type="button"
                  aria-pressed={isFavorite}
                  onClick={() => onToggleFavorite(item)}
                  className={`inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[50px] items-center justify-center gap-2 rounded-lg border px-4 xl:px-5 text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
                    isFavorite
                      ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                      : 'border-white/20 bg-white/[0.05] text-[#e4dfe0] hover:border-white/40 hover:text-white'
                  }`}
                >
                  <Heart className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} />
                  <span>{isFavorite ? 'Favorited' : 'Add to favorites'}</span>
                </button>

                {trailerThumb && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrailerPlaying(true);
                      trailerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }}
                    className="inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[50px] items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/[0.05] px-4 xl:px-5 text-xs xl:text-sm font-semibold text-[#e4dfe0] hover:border-white/40 hover:text-white transition-colors cursor-pointer"
                  >
                    <Film className="h-4 w-4 text-[#fb7185]" />
                    <span>Trailer</span>
                  </button>
                )}

                {onToggleCustomList && (
                  <div ref={listMenuRef} className="relative w-full sm:w-auto">
                    <button
                      type="button"
                      aria-expanded={listMenuOpen}
                      onClick={() => setListMenuOpen((prev) => !prev)}
                      className={`inline-flex w-full sm:w-auto min-h-[44px] sm:min-h-[46px] xl:min-h-[50px] items-center justify-center gap-2 rounded-lg border px-4 xl:px-5 text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
                        customLists.some((l) => l.items.includes(item.title))
                          ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                          : 'border-white/20 bg-white/[0.05] text-[#e4dfe0] hover:border-white/40 hover:text-white'
                      }`}
                    >
                      <FolderPlus className="h-4 w-4 text-[#fb7185]" />
                      <span>Add to List</span>
                    </button>

                    {listMenuOpen && (
                      <div
                        role="dialog"
                        aria-label="Manage custom lists"
                        className="absolute left-0 top-full mt-2 z-50 w-[min(calc(100vw-2rem),300px)] rounded-xl border border-white/[0.14] bg-[#0e0e14] p-3.5 shadow-[0_24px_60px_rgba(0,0,0,0.9)] space-y-2.5"
                      >
                        <p className="text-xs font-bold text-white">Your Custom Lists</p>
                        {customLists.length > 0 ? (
                          <div className="max-h-44 overflow-y-auto space-y-1">
                            {customLists.map((list) => {
                              const included = list.items.includes(item.title);
                              return (
                                <button
                                  key={list.id}
                                  type="button"
                                  onClick={() => onToggleCustomList(list.id, item)}
                                  className="flex w-full min-h-[38px] items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#161620] px-2.5 py-1.5 text-left text-xs text-[#e4dfe0] hover:border-[#e11d48]/60 hover:text-white cursor-pointer"
                                >
                                  <span className="truncate font-medium">{list.name}</span>
                                  <span
                                    className={`grid h-5 w-5 shrink-0 place-items-center rounded border ${
                                      included
                                        ? 'border-[#e11d48] bg-[#e11d48] text-white'
                                        : 'border-white/25 text-transparent'
                                    }`}
                                  >
                                    <Check className="h-3 w-3" />
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="text-[11px] text-[#9e989a]">Create a folder like “Movie Night” below.</p>
                        )}

                        {onCreateCustomList && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const clean = newListName.trim();
                              if (!clean) return;
                              onCreateCustomList(clean, item);
                              setNewListName('');
                            }}
                            className="flex items-center gap-1.5 pt-1 border-t border-white/[0.08]"
                          >
                            <input
                              type="text"
                              maxLength={60}
                              value={newListName}
                              onChange={(e) => setNewListName(e.target.value)}
                              placeholder="New list name…"
                              aria-label="New custom list name"
                              className="min-h-[36px] flex-1 rounded-lg border border-white/15 bg-[#171722] px-2.5 text-xs text-white placeholder:text-[#7f797c] focus:border-[#e11d48]"
                            />
                            <button
                              type="submit"
                              aria-label="Create custom list"
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-2.5 text-xs font-semibold text-white cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>Add</span>
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {onRateTitle && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] xl:text-xs font-semibold uppercase tracking-[0.12em] text-[#9e989a] mr-1">
                    Rate title
                  </span>
                  {(
                    [
                      { id: 'love', label: 'Love it', Icon: Heart },
                      { id: 'like', label: 'Like', Icon: ThumbsUp },
                      { id: 'dislike', label: 'Not for me', Icon: ThumbsDown },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = personalRating === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onRateTitle(item, active ? null : id)}
                        className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? id === 'dislike'
                              ? 'border-white/40 bg-white/15 text-white'
                              : 'border-[#e11d48] bg-[#e11d48]/25 text-white'
                            : 'border-white/12 bg-white/[0.04] text-[#b5afb2] hover:border-white/30 hover:text-white'
                        }`}
                      >
                        <Icon className={`h-3.5 w-3.5 ${active && id === 'love' ? 'fill-current text-[#fb7185]' : ''}`} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {!canPlay && (
                <p className="mt-3 text-xs xl:text-sm text-[#fda4af]">
                  This result has no compatible playback ID. You can still save it to your library.
                </p>
              )}
            </div>

            {posterOnly && (
              <div className="hidden md:block shrink-0">
                <div className="h-[280px] lg:h-[340px] xl:h-[380px] aspect-[2/3] overflow-hidden rounded-xl border border-white/15 bg-[#121216] shadow-2xl">
                  <img
                    src={poster}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Content Sections */}
      <div className="mx-auto w-full min-w-0 max-w-[1720px] space-y-12 xl:space-y-14 px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-8 sm:py-10 xl:py-12">
        {/* Episodes Section */}
        {!isFilmLike && (
          <section aria-labelledby="detailEpisodeHeading">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
              <div>
                <h2 id="detailEpisodeHeading" className="font-display text-2xl xl:text-3xl font-bold text-white">
                  Episodes
                </h2>
                <p className="mt-1 text-xs xl:text-sm text-[#9e989a] tabular-nums">
                  {item.kind === 'Series'
                    ? `${item.title} · Season ${selectedSeason} · ${totalEps} released episode${totalEps === 1 ? '' : 's'}`
                    : `${item.title} · ${totalEps} released episodes`}
                </p>
              </div>

              {seasons.length > 1 && (
                <div className="flex items-center gap-5 overflow-x-auto no-scrollbar" role="tablist" aria-label="Seasons">
                  {seasons.map((s) => {
                    const active = Number(s.season_number) === selectedSeason;
                    return (
                      <button
                        key={s.season_number}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSelectedSeason(Number(s.season_number))}
                        className={`relative min-h-[44px] whitespace-nowrap text-xs xl:text-sm font-semibold transition-colors cursor-pointer ${
                          active ? 'text-white' : 'text-[#9e989a] hover:text-white'
                        }`}
                      >
                        {s.name || `Season ${s.season_number}`}
                        {active && (
                          <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#e11d48]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Jump & Pagination Tools */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
              <form onSubmit={handleJumpSubmit} className="flex items-center gap-2" noValidate>
                <label htmlFor="detailEpisodeJump" className="text-xs xl:text-sm text-[#b5afb2]">
                  Jump to episode
                </label>
                <input
                  id="detailEpisodeJump"
                  type="number"
                  min={minEpNum}
                  max={Math.max(minEpNum, maxEpNum)}
                  value={jumpInput}
                  onChange={(e) => {
                    setJumpInput(e.target.value);
                    setJumpError(false);
                  }}
                  placeholder={totalEps ? `${minEpNum}–${maxEpNum}` : '#'}
                  disabled={totalEps === 0}
                  className="min-h-[44px] xl:h-12 w-24 rounded-lg border border-white/15 bg-[#121216] px-3 text-xs xl:text-sm text-white tabular-nums focus:border-[#e11d48] disabled:opacity-45"
                />
                <button
                  type="submit"
                  disabled={totalEps === 0}
                  className="min-h-[44px] xl:h-12 rounded-lg border border-[#e11d48]/40 bg-[#e11d48]/15 px-4 text-xs xl:text-sm font-semibold text-white hover:bg-[#e11d48] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  Watch
                </button>
              </form>

              {totalEps > PAGE_LIMIT && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeStart <= 1}
                    onClick={() => setEpStart((s) => Math.max(1, s - PAGE_LIMIT))}
                    className="min-h-[44px] xl:h-12 rounded-lg border border-white/15 px-3.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-white/35 disabled:opacity-40 cursor-pointer"
                  >
                    Previous 24
                  </button>
                  <span className="min-w-[82px] text-center text-xs xl:text-sm tabular-nums text-[#9e989a]">
                    {firstVisibleEp === safeStart && lastVisibleEp === Math.min(totalEps, safeStart + PAGE_LIMIT - 1)
                      ? `${safeStart}–${Math.min(totalEps, safeStart + PAGE_LIMIT - 1)} of ${totalEps}`
                      : `Ep ${firstVisibleEp}–${lastVisibleEp} (${totalEps})`}
                  </span>
                  <button
                    type="button"
                    disabled={safeStart + PAGE_LIMIT > totalEps}
                    onClick={() => setEpStart((s) => s + PAGE_LIMIT)}
                    className="min-h-[44px] xl:h-12 rounded-lg border border-white/15 px-3.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-white/35 disabled:opacity-40 cursor-pointer"
                  >
                    Next 24
                  </button>
                </div>
              )}
            </div>

            {epStatus && (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <p className={`text-xs xl:text-sm ${epError || jumpError ? 'text-[#fda4af]' : 'text-[#9e989a]'}`}>
                  {epStatus}
                </p>
                {epError && (
                  <button
                    type="button"
                    onClick={() => setEpRetryNonce((n) => n + 1)}
                    className="min-h-[44px] md:min-h-[34px] rounded-md border border-white/15 px-3.5 py-1.5 text-xs xl:text-sm font-medium text-white hover:border-[#e11d48] cursor-pointer"
                  >
                    Retry episode data
                  </button>
                )}
              </div>
            )}

            {epLoading && !episodes.length ? (
              <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5 sm:gap-4 xl:gap-5">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="h-44 skeleton-shimmer rounded-lg border border-white/[0.06] bg-[#121216]" />
                ))}
              </div>
            ) : (
              <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5 sm:gap-4 xl:gap-5">
                {visibleEps.map((ep) => {
                  const isAnime = item.kind === 'Anime';
                  const epNum = isAnime ? Number(ep) : Number((ep as TMDBEpisode).episode_number);
                  const seasonNum = isAnime ? 1 : selectedSeason;
                  const epObj = isAnime ? null : (ep as TMDBEpisode);
                  const isWatched = Boolean(watchedSet[episodeWatchEntryKey(seasonNum, epNum)]);
                  const isSelected = seasonNum === resumeSeason && epNum === resumeEpisode && hasResume;
                  const stillUrl = epObj?.still_path
                    ? `https://image.tmdb.org/t/p/w500${epObj.still_path}`
                    : isAnime
                      ? poster
                      : '';

                  return (
                    <div
                      key={`${seasonNum}:${epNum}`}
                      className={`group relative overflow-hidden rounded-lg border bg-[#101014] transition-all duration-150 ${
                        isSelected
                          ? 'border-[#e11d48]'
                          : isWatched
                            ? 'border-[#e11d48]/40'
                            : 'border-white/[0.08] hover:border-white/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onPlay(item, seasonNum, epNum)}
                        className="block w-full text-left cursor-pointer rounded-lg"
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-[#17171c]">
                          {stillUrl ? (
                            <img
                              src={stillUrl}
                              alt=""
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <div className="grid h-full w-full place-items-center font-display text-xl font-bold text-white/40">
                              E{String(epNum).padStart(2, '0')}
                            </div>
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                          <span className="absolute bottom-2 left-2.5 text-[11px] xl:text-xs font-semibold text-white/90 tabular-nums">
                            {isAnime
                              ? `Episode ${String(epNum).padStart(2, '0')}`
                              : `S${String(seasonNum).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`}
                          </span>
                        </div>

                        <div className="p-3 xl:p-3.5">
                          <div className="text-xs xl:text-sm font-semibold text-white line-clamp-1">
                            {isAnime ? `Episode ${String(epNum).padStart(2, '0')}` : epObj?.name || `Episode ${epNum}`}
                          </div>
                          {epObj?.air_date && (
                            <div className="mt-1 text-[11px] xl:text-xs text-[#8d8789] tabular-nums">{epObj.air_date}</div>
                          )}
                          {epObj?.overview && (
                            <p className="mt-1.5 text-[11px] xl:text-xs leading-relaxed text-[#a09a9c] line-clamp-2">
                              {epObj.overview}
                            </p>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        data-card-action="true"
                        aria-pressed={isWatched}
                        aria-label={
                          isWatched
                            ? `Mark episode ${epNum} as unwatched`
                            : `Mark episode ${epNum} as watched`
                        }
                        title={isWatched ? 'Watched · click to clear' : 'Mark watched'}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleEpisodeWatched(item, seasonNum, epNum);
                        }}
                        className="group/btn absolute right-0.5 top-0.5 z-10 grid h-11 w-11 place-items-center rounded-full cursor-pointer"
                      >
                        <span
                          className={`grid h-8 w-8 place-items-center rounded-full border transition-colors ${
                            isWatched
                              ? 'border-[#e11d48] bg-[#e11d48] text-white'
                              : 'border-white/20 bg-[#09090c]/90 text-[#d4ced0] group-hover/btn:border-[#e11d48] group-hover/btn:text-white'
                          }`}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Extras Status */}
        {extrasLoading && (
          <p className="text-xs xl:text-sm text-[#9e989a]">Loading trailer, cast, and recommendations…</p>
        )}
        {extrasError && (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs xl:text-sm text-[#fda4af]">Extra title details could not be loaded.</p>
            <button
              type="button"
              onClick={() => setExtrasRetryNonce((n) => n + 1)}
              className="min-h-[44px] md:min-h-[34px] rounded-md border border-white/15 px-3.5 py-1.5 text-xs xl:text-sm font-medium text-white hover:border-[#e11d48] cursor-pointer"
            >
              Retry details
            </button>
          </div>
        )}

        {/* Trailer */}
        {trailerThumb && (
          <section ref={trailerRef} aria-labelledby="detailTrailerHeading">
            <div className="mb-4 flex items-center justify-between gap-4 max-w-[820px] xl:max-w-[960px]">
              <h2 id="detailTrailerHeading" className="font-display text-xl xl:text-2xl font-bold text-white">
                Trailer
              </h2>
              <a
                href={`https://www.youtube.com/watch?v=${encodeURIComponent(extras.trailerKey)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] md:min-h-0 items-center text-xs xl:text-sm font-medium text-[#b5afb2] hover:text-[#fb7185] transition-colors"
              >
                Open on YouTube ↗
              </a>
            </div>
            <div className="group relative aspect-video w-full max-w-[820px] xl:max-w-[960px] overflow-hidden rounded-xl border border-white/10 bg-[#101014]">
              {trailerPlaying ? (
                <iframe
                  src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(extras.trailerKey)}?autoplay=1&rel=0`}
                  title={`${item.title} trailer`}
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                  className="h-full w-full border-0"
                />
              ) : (
                <>
                  {trailerArt && (
                    <img
                      src={trailerArt}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  )}
                  <div className="absolute inset-0 bg-black/40 transition-colors duration-200 group-hover:bg-black/30" />
                  <button
                    type="button"
                    onClick={() => setTrailerPlaying(true)}
                    aria-label={`Play trailer for ${item.title}`}
                    className="absolute inset-0 grid place-items-center cursor-pointer"
                  >
                    <span className="grid h-16 w-16 place-items-center rounded-full border border-[#fb7185]/60 bg-[#e11d48]/90 text-white shadow-[0_0_28px_rgba(225,29,72,0.55)] transition-transform duration-200 group-hover:scale-110">
                      <Play className="h-6 w-6 fill-current ml-0.5" />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrailerPlaying(true)}
                    className="absolute bottom-4 left-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 text-xs xl:text-sm font-semibold text-white shadow-lg shadow-[#e11d48]/30 transition-colors cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play trailer</span>
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {/* Cast / Characters */}
        {extras.cast.length > 0 && (
          <section aria-labelledby="detailCastHeading">
            <h2 id="detailCastHeading" className="font-display text-xl xl:text-2xl font-bold text-white mb-4">
              {item.kind === 'Anime' ? 'Characters' : 'Cast'}
            </h2>
            <div className="flex gap-3.5 xl:gap-4 overflow-x-auto no-scrollbar -mx-4 px-4 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-1 pb-3 pt-1 snap-x snap-mandatory">
              {extras.cast.map((person, idx) => {
                const monogram =
                  person.name
                    .split(/\s+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((w) => w[0])
                    .join('')
                    .toUpperCase() || '•';
                const clickable = Boolean(person.id && onSelectCast);
                return (
                  <article key={`${person.name}-${idx}`} className="w-28 sm:w-32 xl:w-36 shrink-0 snap-start">
                    {clickable ? (
                      <button
                        type="button"
                        onClick={() => onSelectCast?.(person)}
                        aria-label={`View filmography for ${person.name}`}
                        className="group block w-full rounded-lg text-left cursor-pointer"
                      >
                        <div className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-white/10 bg-[#131318] grid place-items-center transition-colors group-hover:border-[#e11d48]/70">
                          {person.image ? (
                            <img
                              src={person.image}
                              alt={person.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                          ) : (
                            <span className="font-display text-2xl font-bold text-[#e11d48]/70">{monogram}</span>
                          )}
                        </div>
                        <p className="mt-2 text-xs xl:text-sm font-semibold text-[#f4f1f0] group-hover:text-[#fb7185] transition-colors line-clamp-2">
                          {person.name}
                        </p>
                        {person.character && (
                          <p className="mt-0.5 text-[11px] xl:text-xs text-[#9e989a] line-clamp-2">{person.character}</p>
                        )}
                      </button>
                    ) : (
                      <>
                        <div className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-white/10 bg-[#131318] grid place-items-center">
                          {person.image ? (
                            <img
                              src={person.image}
                              alt={person.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="font-display text-2xl font-bold text-[#e11d48]/70">{monogram}</span>
                          )}
                        </div>
                        <p className="mt-2 text-xs xl:text-sm font-semibold text-[#f4f1f0] line-clamp-2">{person.name}</p>
                        {person.character && (
                          <p className="mt-0.5 text-[11px] xl:text-xs text-[#9e989a] line-clamp-2">{person.character}</p>
                        )}
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Franchise & Sequel Collection ("Part of the Saga") */}
        {extras.franchiseParts && extras.franchiseParts.length > 0 && (
          <section aria-labelledby="detailFranchiseHeading">
            <div className="mb-4 flex items-center gap-2.5">
              <Layers className="h-5 w-5 text-[#fb7185]" aria-hidden="true" />
              <h2 id="detailFranchiseHeading" className="font-display text-xl xl:text-2xl font-bold text-white">
                {extras.franchiseTitle || 'Part of the Saga'}
              </h2>
              <span className="text-xs xl:text-sm text-[#8e888a] tabular-nums">
                {extras.franchiseParts.length} {extras.franchiseParts.length === 1 ? 'entry' : 'entries'} in watch order
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
              {extras.franchiseParts.map((part, i) => {
                const isCurrent =
                  part.item.kind === item.kind &&
                  String(part.item.id) === String(item.id);
                return (
                  <MediaCard
                    key={`saga-${part.item.kind}-${part.item.id}-${i}`}
                    item={part.item}
                    subtitleOverride={
                      isCurrent
                        ? `Current · ${part.relationLabel || part.item.year}`
                        : part.relationLabel
                    }
                    highlightSubtitle={isCurrent}
                    isFavorite={favoritesSet.has(part.item.title)}
                    isLater={laterSet.has(part.item.title)}
                    personalRating={personalRatingsMap?.[part.item.title]}
                    onOpenDetails={onOpenOtherDetails}
                    onQuickPlay={onQuickPlay}
                    onToggleFavorite={onToggleFavorite}
                    onToggleLater={onToggleLater}
                  />
                );
              })}
            </div>
          </section>
        )}

        {/* Recommendations */}
        {extras.recommendations.length > 0 && (
          <section aria-labelledby="detailRecsHeading">
            <h2 id="detailRecsHeading" className="font-display text-xl xl:text-2xl font-bold text-white mb-4">
              More like this
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5 sm:gap-4 xl:gap-5 2xl:gap-6">
              {extras.recommendations.slice(0, 12).map((rec, i) => (
                <MediaCard
                  key={`${rec.kind}:${rec.id}:${i}`}
                  item={rec}
                  isFavorite={favoritesSet.has(rec.title)}
                  isLater={laterSet.has(rec.title)}
                  personalRating={personalRatingsMap?.[rec.title]}
                  onOpenDetails={onOpenOtherDetails}
                  onQuickPlay={onQuickPlay}
                  onToggleFavorite={onToggleFavorite}
                  onToggleLater={onToggleLater}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </section>
  );
};
