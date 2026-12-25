import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileDown,
  HelpCircle,
  LayoutGrid,
  List,
  ListVideo,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RectangleHorizontal,
  RotateCw,
  Server,
  Share2,
  SkipForward,
  SlidersHorizontal,
  Subtitles,
  Upload,
  X,
} from 'lucide-react';
import type { AnimeAudioTrack, CurrentPlayerTitle, PlayerSourceId, TMDBEpisode, TMDBSeason } from '../types/media';
import {
  fetchAnimeEpisodeMetadata,
  fetchAnimeReleasedCount,
  fetchArabicAnimeSources,
  fetchDirectStreams,
  fetchTMDBSeasonEpisodes,
  fetchTMDBSeasons,
  fetchWitAnimeSources,
  resolveAniListForTitle,
  trustedArtworkUrl,
  type AnimeEpisodeMeta,
  type WitAnimeMirrorOption,
} from '../services/catalogApi';
import {
  getNextPlayableFallbackSource,
  getPlayerSourceInfo,
  isAnimeCompatibleTitle,
  isAsyncAnimeServerForKind,
  isForeignArabicSlug,
  isSourceVisibleForKind,
  PLAYER_SOURCE_ORDER,
  shouldAutoFallbackWitAnimeBlock,
} from '../services/playerProviders';
import {
  decodeSubtitleBytes,
  evaluateSubtitleMatch,
  fetchAndParseSubtitleTrack,
  fetchArabicSubtitleBundle,
  findActiveSubtitleCue,
  findNeighborSubtitleCues,
  getCachedSubtitleCues,
  parseSubtitlesText,
  pickBestWorkingArabicTrack,
  resolveAnimeMalId,
  resolveAnimeTmdbTarget,
  type ExternalSubtitleTrack,
  type SubtitleCue,
  type SubtitleMatchStats,
} from '../services/subtitles';
import {
  copyTextToClipboard,
  episodeWatchEntryKey,
  episodeWatchIdentity,
  formatPlaybackTime,
  loadArabicSubtitlePrefs,
  loadSavedSubtitleOffset,
  loadSavedSubtitleTempo,
  saveArabicSubtitlePrefs,
  saveSubtitleOffset,
  saveSubtitleTempo,
  type ArabicSubtitleSize,
  type ArabicSubtitleStyle,
} from '../services/storage';
import {
  clearServerHealth,
  formatServerSpeedBadge,
  getServerHealth,
  getServerHealthRevision,
  isServerMarkedDead,
  mirrorHealthKey,
  pickBestHealthyMirror,
  recordServerFailure,
  recordServerSuccess,
  serverHealthKey,
  subscribeServerHealth,
} from '../services/serverHealth';
import { fetchSkipSegments, type SkipSegment } from '../services/skipSegments';
import {
  DEFAULT_PLAYER_PREFS,
  loadPlayerPrefs,
  savePlayerPrefs,
  type PlayerPreferences,
} from '../services/playerPreferences';
import { buildEpisodeDownloadFilename, exportStreamAsMp4 } from '../services/mp4Downloader';
import {
  buildOfflineDownloadId,
  buildProxiedMediaUrl,
  cancelOfflineDownload,
  classifyProbeHttpStatus,
  fetchStreamWithFallback,
  importLocalVideoIntoVault,
  isHlsStreamUrl,
  isRetryableMirrorError,
  listOfflineDownloads,
  loadOfflinePlaybackResource,
  parseHlsQualitiesFromManifest,
  pickNextWorkingMirror,
  probeOfflineServerAvailability,
  resumeOfflineDownload,
  startOfflineDownload,
  useOfflineDownloads,
  type OfflineDownloadServer,
  type OfflinePlaybackResource,
  type OfflineQualityOption,
} from '../services/offlineDownloads';
import {
  buildYoruVideoId,
  createYoruPlaybackHandle,
  useYoruDownloads,
  yoruDownloadManager,
} from '../services/yoruOffline';
import { DirectVideoPlayer, type DirectQualityMirrorOption } from './DirectVideoPlayer';
import { OfflineDownloadModal, type ExternalDownloadLink } from './OfflineDownloadModal';

function formatSrtTimestamp(rawSec: number): string {
  const totalMs = Math.max(0, Math.round(rawSec * 1000));
  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function buildSrtFromCues(cues: SubtitleCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}`
    )
    .join('\n\n');
}

const EpisodeThumb: React.FC<{
  epNum: number;
  src: string;
  selected: boolean;
  isWatched: boolean;
  size?: 'sm' | 'md';
}> = ({ epNum, src, selected, isWatched, size = 'md' }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const numLabel = String(epNum).padStart(2, '0');

  if (src && !failed) {
    return (
      <div
        className={`relative shrink-0 overflow-hidden rounded-lg bg-[#16161e] ring-1 ring-inset transition-all ${
          size === 'sm' ? 'h-12 w-[84px]' : 'h-[52px] w-[92px]'
        } ${
          selected
            ? 'ring-[#fb7185]/60 shadow-[0_2px_12px_rgba(225,29,72,0.3)]'
            : 'ring-white/[0.1] group-hover:ring-white/[0.22]'
        }`}
      >
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 ${
            selected
              ? 'bg-black/38'
              : 'bg-gradient-to-t from-black/70 via-black/10 to-transparent'
          }`}
        />
        {selected ? (
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid h-7 w-7 place-items-center rounded-full bg-gradient-to-br from-[#f43f5e] to-[#be123c] text-white shadow-[0_2px_12px_rgba(225,29,72,0.55)]">
              <Play className="h-3 w-3 fill-current ml-0.5" />
            </span>
          </span>
        ) : (
          <span className="absolute bottom-1 left-1 rounded bg-black/72 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white/95 tabular-nums backdrop-blur-[2px]">
            {numLabel}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`relative grid shrink-0 place-items-center rounded-xl border font-display font-bold tracking-tight tabular-nums leading-none transition-all ${
        size === 'sm' ? 'h-9 w-9 text-xs' : 'h-10 w-10 text-[13px]'
      } ${
        selected
          ? 'border-[#fda4af]/45 bg-gradient-to-br from-[#f43f5e] to-[#be123c] text-white shadow-[0_4px_14px_rgba(225,29,72,0.45)]'
          : isWatched
            ? 'border-white/[0.06] bg-white/[0.03] text-[#7f797c]'
            : 'border-white/[0.13] bg-gradient-to-b from-[#262632] to-[#171720] text-[#f5f2f3] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] group-hover:border-[#e11d48]/50 group-hover:from-[#2c1922] group-hover:to-[#1a1217] group-hover:text-white'
      }`}
    >
      {selected ? <Play className="h-3.5 w-3.5 fill-current ml-0.5" /> : numLabel}
    </div>
  );
};

interface WatchViewProps {
  currentTitle: CurrentPlayerTitle;
  watchedMap: Record<string, Record<string, number>>;
  disabledServers?: PlayerSourceId[];
  maintenanceNotice?: string;
  isTvMode?: boolean;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
  onBack: () => void;
  onUpdateTitleState: (updater: (prev: CurrentPlayerTitle) => CurrentPlayerTitle) => void;
  onProgressTick: (pos: { season?: number; episode?: number; currentTime?: number; duration?: number }, force?: boolean) => void;
  onEpisodeEnded: () => void;
  onToggleEpisodeWatched: (item: CurrentPlayerTitle, season: number, episode: number) => void;
  onShowToast: (msg: string) => void;
}

const SOURCES: PlayerSourceId[] = [...PLAYER_SOURCE_ORDER];

export const WatchView: React.FC<WatchViewProps> = ({
  currentTitle,
  watchedMap,
  disabledServers = [],
  maintenanceNotice = '',
  isTvMode = false,
  onRegisterBackHandler,
  onBack,
  onUpdateTitleState,
  onProgressTick,
  onEpisodeEnded,
  onToggleEpisodeWatched,
  onShowToast,
}) => {
  const disabledServerSet = useMemo(() => new Set<PlayerSourceId>(disabledServers), [disabledServers]);
  const enabledSources = useMemo(
    () => SOURCES.filter((src) => !disabledServerSet.has(src)),
    [disabledServerSet]
  );

  const isAnimeTitle = isAnimeCompatibleTitle(currentTitle);

  const pickPreferredInitialSource = useCallback((): PlayerSourceId => {
    const fallbackDefault: PlayerSourceId = isAnimeTitle
      ? !disabledServerSet.has('witanime')
        ? 'witanime'
        : 'arabic'
      : 'vidy';
    const candidate = currentTitle.sourceProvider || fallbackDefault;
    if (!disabledServerSet.has(candidate) && isSourceVisibleForKind(candidate, currentTitle.kind, currentTitle)) {
      return candidate;
    }
    const firstEnabled = SOURCES.find(
      (s) => !disabledServerSet.has(s) && isSourceVisibleForKind(s, currentTitle.kind, currentTitle)
    );
    return firstEnabled || candidate;
  }, [currentTitle, isAnimeTitle, disabledServerSet]);

  const titleIdentity = [
    currentTitle.kind,
    currentTitle.apiId || currentTitle.witanimeSlug || currentTitle.title,
  ].join(':');
  const pickPreferredInitialSourceRef = useRef(pickPreferredInitialSource);
  pickPreferredInitialSourceRef.current = pickPreferredInitialSource;

  const [activeSource, setActiveSource] = useState<PlayerSourceId>(pickPreferredInitialSource);
  const [embedded, setEmbedded] = useState(true);
  const [streamReloadKey, setStreamReloadKey] = useState(0);
  const [theaterMode, setTheaterMode] = useState(() => isTvMode);
  const [seasons, setSeasons] = useState<TMDBSeason[]>([]);
  const [tmdbEpisodes, setTmdbEpisodes] = useState<TMDBEpisode[]>([]);
  const [animeEpisodeCount, setAnimeEpisodeCount] = useState(0);
  const [animeEpMeta, setAnimeEpMeta] = useState<Record<number, AnimeEpisodeMeta>>({});
  const [epLoading, setEpLoading] = useState(false);
  const [epError, setEpError] = useState(false);
  const [epOrder, setEpOrder] = useState<1 | -1>(1);
  const [compactMode, setCompactMode] = useState(false);
  const [epLimit, setEpLimit] = useState(24);
  const [activeEpChunk, setActiveEpChunk] = useState(0);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpMessage, setJumpMessage] = useState('');
  const [jumpErr, setJumpErr] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [audioTrack, setAudioTrack] = useState<AnimeAudioTrack>('sub');
  const [playbackConfirmed, setPlaybackConfirmed] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [stallPromptDismissed, setStallPromptDismissed] = useState(false);
  const [showStallHint, setShowStallHint] = useState(false);
  const [streamHelpOpen, setStreamHelpOpen] = useState(false);
  const [embedPopupCount, setEmbedPopupCount] = useState(0);
  const [embedPopupDismissed, setEmbedPopupDismissed] = useState(false);
  const iframeInteractAtRef = useRef<number>(0);
  const embedPopupToastShownRef = useRef<boolean>(false);
  const [episodeDrawerOpen, setEpisodeDrawerOpen] = useState(false);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);
  const [quickSwitchTab, setQuickSwitchTab] = useState<'servers' | 'subtitles' | 'playback'>('servers');
  const [playerPrefs, setPlayerPrefs] = useState<PlayerPreferences>(() => loadPlayerPrefs());
  const [sleepAtEnd, setSleepAtEnd] = useState(false);
  const [healthRev, setHealthRev] = useState(() => getServerHealthRevision());
  const quickSwitchCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const quickSwitchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const quickSwitchWasOpenRef = useRef(false);
  const activeLoadStartRef = useRef<number>(Date.now());
  useEffect(() => subscribeServerHealth(() => setHealthRev(getServerHealthRevision())), []);
  const [witanimeEmbedUrl, setWitanimeEmbedUrl] = useState('');
  const [witanimeError, setWitanimeError] = useState('');
  const [witanimeMediaType, setWitanimeMediaType] = useState<'iframe' | 'video'>('iframe');
  const [witanimeReferrerPolicy, setWitanimeReferrerPolicy] = useState<
    'no-referrer' | 'origin' | 'strict-origin-when-cross-origin'
  >('no-referrer');
  const [witanimeMirrors, setWitanimeMirrors] = useState<WitAnimeMirrorOption[]>([]);
  const [witanimeDownloads, setWitanimeDownloads] = useState<ExternalDownloadLink[]>([]);
  const [witanimeActiveMirror, setWitanimeActiveMirror] = useState('');
  const [witanimeActiveMirrorId, setWitanimeActiveMirrorId] = useState('');
  const [witanimeSwitchingId, setWitanimeSwitchingId] = useState('');
  const [witanimeQualityFilter, setWitanimeQualityFilter] = useState('ALL');
  const [witanimeUnavailableIds, setWitanimeUnavailableIds] = useState<string[]>([]);
  const [witanimeRefreshNonce, setWitanimeRefreshNonce] = useState(0);
  const witanimeForceRefreshRef = useRef(false);
  const witMirrorSwitchRef = useRef<AbortController | null>(null);
  const witResolvedSlugRef = useRef('');
  const witAutoFallbackKeyRef = useRef('');
  const [witPendingBlockFallbackKey, setWitPendingBlockFallbackKey] = useState('');
  const [arabicEmbedUrl, setArabicEmbedUrl] = useState('');
  const [arabicError, setArabicError] = useState('');
  const [arabicMediaType, setArabicMediaType] = useState<'iframe' | 'video'>('iframe');
  const [arabicReferrerPolicy, setArabicReferrerPolicy] = useState<
    'no-referrer' | 'origin' | 'strict-origin-when-cross-origin'
  >('no-referrer');
  const [arabicMirrors, setArabicMirrors] = useState<WitAnimeMirrorOption[]>([]);
  const [arabicDownloads, setArabicDownloads] = useState<ExternalDownloadLink[]>([]);
  const [arabicActiveMirror, setArabicActiveMirror] = useState('');
  const [arabicActiveMirrorId, setArabicActiveMirrorId] = useState('');
  const [arabicSwitchingId, setArabicSwitchingId] = useState('');
  const [arabicQualityFilter, setArabicQualityFilter] = useState('ALL');
  const [arabicUnavailableIds, setArabicUnavailableIds] = useState<string[]>([]);
  const [arabicRefreshNonce, setArabicRefreshNonce] = useState(0);
  const arabicForceRefreshRef = useRef(false);
  const arabicMirrorSwitchRef = useRef<AbortController | null>(null);
  const arabicResolvedSlugRef = useRef('');
  const arabicAutoEnteredKeyRef = useRef('');
  const arabicAutoSteppedKeyRef = useRef('');
  const [arabicPendingFallbackKey, setArabicPendingFallbackKey] = useState('');
  const arabicTokenRetryKeyRef = useRef('');
  const [downloadPanelOpen, setDownloadPanelOpen] = useState(false);
  const [resolvingDownload, setResolvingDownload] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [downloadQualityLoading, setDownloadQualityLoading] = useState(false);
  const [downloadQualityError, setDownloadQualityError] = useState('');
  const [downloadQualityOptions, setDownloadQualityOptions] = useState<OfflineQualityOption[]>([]);
  const [downloadServers, setDownloadServers] = useState<OfflineDownloadServer[]>([]);
  const [downloadSelectedServerId, setDownloadSelectedServerId] = useState<string>('');
  const downloadServersRef = useRef<OfflineDownloadServer[]>([]);
  downloadServersRef.current = downloadServers;
  const downloadManualServerPickRef = useRef<boolean>(false);
  const [downloadExternalLinks, setDownloadExternalLinks] = useState<ExternalDownloadLink[]>([]);
  const downloadProbeAbortRef = useRef<AbortController | null>(null);
  const [mp4Downloading, setMp4Downloading] = useState(false);
  const [mp4ProgressPercent, setMp4ProgressPercent] = useState(0);
  const mp4AbortRef = useRef<AbortController | null>(null);
  const [offlinePlaybackResource, setOfflinePlaybackResource] = useState<
    | (Omit<OfflinePlaybackResource, 'streamFormat'> & {
        streamFormat: 'mp4' | 'webm' | 'hls' | 'dash';
      })
    | null
  >(null);
  const [offlinePlaybackError, setOfflinePlaybackError] = useState('');
  const [offlineRetryNonce, setOfflineRetryNonce] = useState(0);
  const [offlineForceOnline, setOfflineForceOnline] = useState(false);

  // External Arabic Subtitles state
  const [initialSubPrefs] = useState(() => loadArabicSubtitlePrefs());
  const [arSubEnabled, setArSubEnabled] = useState(initialSubPrefs.enabled);
  const [arSubSize, setArSubSize] = useState<ArabicSubtitleSize>(initialSubPrefs.size);
  const [arSubStyle, setArSubStyle] = useState<ArabicSubtitleStyle>(initialSubPrefs.style);
  const [arSubPanelOpen, setArSubPanelOpen] = useState(false);
  const [arTracks, setArTracks] = useState<ExternalSubtitleTrack[]>([]);
  const [arLocalTracks, setArLocalTracks] = useState<ExternalSubtitleTrack[]>([]);
  const [arSelectedTrackId, setArSelectedTrackId] = useState('');
  const [arTracksLoading, setArTracksLoading] = useState(false);
  const [arTracksNote, setArTracksNote] = useState('');
  const [arCues, setArCues] = useState<SubtitleCue[]>([]);
  const [arCuesLoading, setArCuesLoading] = useState(false);
  const [arOffsetSec, setArOffsetSec] = useState(0);
  const [arTempo, setArTempo] = useState(1);
  const [subJumpInput, setSubJumpInput] = useState('');
  const [arExpectedDurationSec, setArExpectedDurationSec] = useState(0);
  const [arTrackScores, setArTrackScores] = useState<Record<string, SubtitleMatchStats>>({});
  const [subClockTick, setSubClockTick] = useState(0);
  const [subHasTelemetry, setSubHasTelemetry] = useState(false);
  const [subPlaying, setSubPlaying] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const subFileInputRef = useRef<HTMLInputElement>(null);
  const arLocalCuesRef = useRef<Record<string, SubtitleCue[]>>({});
  const arSelectedTrackIdRef = useRef('');
  arSelectedTrackIdRef.current = arSelectedTrackId;
  const subClockRef = useRef<{
    baseSec: number;
    capturedAt: number;
    playing: boolean;
    hasTelemetry: boolean;
    hasPeriodicTick: boolean;
    lastTickAt: number;
  }>({
    baseSec: 0,
    capturedAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    playing: false,
    hasTelemetry: false,
    hasPeriodicTick: false,
    lastTickAt: 0,
  });
  const activeEpisodeBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerActiveBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const episodeDrawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const headerBackBtnRef = useRef<HTMLButtonElement | null>(null);
  const episodeDrawerWasOpenRef = useRef(false);
  const playerMenuBackRef = useRef<(() => boolean) | null>(null);
  const onUpdateTitleStateRef = useRef(onUpdateTitleState);
  onUpdateTitleStateRef.current = onUpdateTitleState;
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const disabledServerSetRef = useRef(disabledServerSet);
  disabledServerSetRef.current = disabledServerSet;
  const witanimeEmbedUrlRef = useRef(witanimeEmbedUrl);
  witanimeEmbedUrlRef.current = witanimeEmbedUrl;
  const witResolvedRef = useRef<{ sig: string; slug: string }>({ sig: '', slug: '' });
  const arabicEmbedUrlRef = useRef(arabicEmbedUrl);
  arabicEmbedUrlRef.current = arabicEmbedUrl;
  const arabicResolvedRef = useRef<{ sig: string; slug: string }>({ sig: '', slug: '' });
  const [skipSegments, setSkipSegments] = useState<SkipSegment[]>([]);

  const isAnimeMovie = currentTitle.kind === 'Anime' && currentTitle.format === 'MOVIE';
  const isFilmMode = currentTitle.kind === 'Film' || isAnimeMovie;

  const altTitlesKey = useMemo(
    () => (currentTitle.altTitles || []).map((t) => String(t || '').trim()).filter(Boolean).join('\u0001'),
    [currentTitle.altTitles]
  );

  const playbackSessionKey = [
    activeSource,
    audioTrack,
    currentTitle.kind,
    currentTitle.apiId,
    currentTitle.anilistId,
    currentTitle.malId,
    currentTitle.season,
    currentTitle.episode,
  ].join(':');

  const resumeLockRef = useRef<{ key: string; seconds: number }>({
    key: '',
    seconds: 0,
  });
  if (resumeLockRef.current.key !== playbackSessionKey) {
    resumeLockRef.current = {
      key: playbackSessionKey,
      seconds: Math.max(0, Math.floor(Number(currentTitle.watchedSeconds) || 0)),
    };
  }
  const lockedResumeSeconds = resumeLockRef.current.seconds;

  const lockedTitleForUrl = useMemo<CurrentPlayerTitle>(
    () => ({ ...currentTitle, watchedSeconds: lockedResumeSeconds }),
    [
      currentTitle.title,
      altTitlesKey,
      currentTitle.kind,
      currentTitle.source,
      currentTitle.apiId,
      currentTitle.anilistId,
      currentTitle.malId,
      currentTitle.tmdbId,
      currentTitle.tmdbSeason,
      currentTitle.tmdbEpisodeOffset,
      currentTitle.tmdbMediaType,
      currentTitle.witanimeSlug,
      currentTitle.format,
      currentTitle.season,
      currentTitle.episode,
      lockedResumeSeconds,
    ]
  );
  const lockedTitleForUrlRef = useRef(lockedTitleForUrl);
  lockedTitleForUrlRef.current = lockedTitleForUrl;

  // Automatically resolve missing AniList / MAL IDs so WitAnime & TMDB anime cards work across all anime players
  useEffect(() => {
    if (!isAnimeTitle || currentTitle.anilistId || !currentTitle.title) return;
    const controller = new AbortController();
    let cancelled = false;
    resolveAniListForTitle(currentTitle.title, controller.signal)
      .then((matched) => {
        if (!cancelled && matched?.anilistId) {
          onUpdateTitleStateRef.current((prev) => {
            const mergedAlts = Array.from(
              new Set([
                ...(prev.altTitles || []),
                ...(matched.altTitles || []),
                matched.title,
              ].filter(Boolean))
            );
            return prev.anilistId && (prev.altTitles?.length || 0) >= mergedAlts.length
              ? prev
              : {
                  ...prev,
                  anilistId: prev.anilistId || String(matched.anilistId),
                  malId: prev.malId || String(matched.malId || ''),
                  episodes: prev.episodes || Number(matched.episodes) || 0,
                  altTitles: mergedAlts,
                };
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isAnimeTitle, currentTitle.anilistId, currentTitle.title]);

  // Automatically resolve missing MyAnimeList ID
  useEffect(() => {
    if (!isAnimeTitle || currentTitle.malId || !currentTitle.anilistId) return;
    const controller = new AbortController();
    let cancelled = false;
    resolveAnimeMalId(currentTitle.anilistId, controller.signal)
      .then((mal) => {
        if (!cancelled && mal) {
          onUpdateTitleStateRef.current((prev) => (prev.malId ? prev : { ...prev, malId: mal }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isAnimeTitle, currentTitle.malId, currentTitle.anilistId]);

  // Automatically resolve TMDB ID + Season/Episode offset for Anime so VidLink, VidSrc.su & VidSrc work reliably
  useEffect(() => {
    if (currentTitle.kind !== 'Anime' || currentTitle.tmdbId || !currentTitle.title) return;
    const controller = new AbortController();
    let cancelled = false;
    resolveAnimeTmdbTarget(lockedTitleForUrlRef.current, controller.signal)
      .then((target) => {
        if (!cancelled && target?.tmdbId) {
          onUpdateTitleStateRef.current((prev) =>
            prev.tmdbId === target.tmdbId &&
            prev.tmdbSeason === target.tmdbSeason &&
            prev.tmdbEpisodeOffset === target.tmdbEpisodeOffset &&
            prev.tmdbMediaType === target.tmdbMediaType
              ? prev
              : {
                  ...prev,
                  tmdbId: target.tmdbId,
                  tmdbSeason: target.tmdbSeason,
                  tmdbEpisodeOffset: target.tmdbEpisodeOffset,
                  tmdbMediaType: target.tmdbMediaType,
                }
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentTitle.kind, currentTitle.tmdbId, currentTitle.anilistId, currentTitle.title, altTitlesKey, currentTitle.format, currentTitle.year]);

  // Resolve WitAnime servers directly inside DIYNOSK when WitAnime is active (never reset on mirror switches)
  useEffect(() => {
    if (!isAnimeTitle || activeSource !== 'witanime') {
      witMirrorSwitchRef.current?.abort();
      witResolvedRef.current = { sig: '', slug: '' };
      witResolvedSlugRef.current = '';
      setWitanimeEmbedUrl('');
      setWitanimeError('');
      setWitanimeMirrors([]);
      setWitanimeDownloads([]);
      setWitanimeActiveMirror('');
      setWitanimeActiveMirrorId('');
      setWitanimeSwitchingId('');
      setWitanimeQualityFilter('ALL');
      setWitanimeUnavailableIds([]);
      return;
    }

    const forceRefresh = witanimeForceRefreshRef.current;
    witanimeForceRefreshRef.current = false;

    const incomingSlug =
      currentTitle.witanimeSlug && !isForeignArabicSlug(currentTitle.witanimeSlug)
        ? currentTitle.witanimeSlug
        : '';
    const requestSig = [
      currentTitle.kind,
      currentTitle.title,
      altTitlesKey,
      currentTitle.format,
      currentTitle.season,
      currentTitle.episode,
      activeSource,
      audioTrack,
    ].join('::');

    // Never tear down or re-fetch the active stream on progress ticks or slug backfill unless user clicked Retry
    if (
      !forceRefresh &&
      witResolvedRef.current.sig === requestSig &&
      (!incomingSlug || witResolvedRef.current.slug === incomingSlug) &&
      witanimeEmbedUrlRef.current
    ) {
      return;
    }

    witMirrorSwitchRef.current?.abort();
    const controller = new AbortController();
    let cancelled = false;
    setWitanimeEmbedUrl('');
    setWitanimeError('Loading WitAnime Arabic servers…');
    setWitanimeSwitchingId('');
    setWitanimeQualityFilter('ALL');
    setWitanimeUnavailableIds([]);

    const seasonCandidate =
      currentTitle.source === 'TMDB' &&
      Number(currentTitle.season) >= 2 &&
      !/\bseason\b/i.test(currentTitle.title)
        ? `${currentTitle.title} Season ${currentTitle.season}`
        : '';
    const titleCandidates = Array.from(
      new Set(
        [seasonCandidate, currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
          .map((t) => String(t || '').trim())
          .filter(Boolean)
      )
    );

    const requestWitSources = (refresh = false) =>
      fetchWitAnimeSources(
        {
          slug: incomingSlug,
          title: currentTitle.title,
          titles: titleCandidates,
          format: currentTitle.format,
          episode: currentTitle.episode,
          track: audioTrack,
          refresh,
        },
        controller.signal
      );

    const resolveStartMs = Date.now();
    requestWitSources(forceRefresh)
      .then(async (firstRes) => {
        if (cancelled) return;
        let res = firstRes;
        // Retry once politely on transient 419/429/5xx responses
        if (
          !res.available &&
          (res.statusCode === 419 || res.statusCode === 429 || (res.statusCode && res.statusCode >= 500))
        ) {
          await new Promise((ok) => setTimeout(ok, res.statusCode === 429 ? 1600 : 1000));
          if (cancelled || controller.signal.aborted) return;
          res = await requestWitSources(false).catch(() => firstRes);
          if (cancelled) return;
        }

        const resolveLatency = Date.now() - resolveStartMs;
        const resolvedSlug = res.slug || incomingSlug;
        witResolvedSlugRef.current = resolvedSlug;
        if (res.available && res.sources?.length) {
          witResolvedRef.current = { sig: requestSig, slug: resolvedSlug };
        } else {
          witResolvedRef.current = { sig: '', slug: '' };
        }

        const list = Array.isArray(res.mirrors) ? res.mirrors : [];
        setWitanimeMirrors(list);
        setWitanimeDownloads(
          Array.isArray(res.downloads)
            ? res.downloads
                .filter((d) => Boolean(d?.url))
                .map((d) => ({
                  id: d.id,
                  label: d.label || 'WitAnime Download',
                  url: d.url,
                  quality: d.quality,
                  serverName: 'WitAnime',
                }))
            : []
        );

        if (res.available && res.sources?.length) {
          recordServerSuccess(serverHealthKey('witanime'), resolveLatency);
          const rawPrimary = res.sources[0];
          const rawPrimaryId =
            rawPrimary.id ||
            list.find((m) => m.url === rawPrimary.url)?.id ||
            list[0]?.id ||
            '';
          // Auto-skip if the default mirror is already known-dead in this session
          let pickedPrimary = rawPrimary;
          let pickedId = rawPrimaryId;
          if (!forceRefresh && rawPrimaryId && isServerMarkedDead(mirrorHealthKey('witanime', rawPrimaryId))) {
            const healthyAlt = pickBestHealthyMirror(
              list.filter((m) => Boolean(m.url)),
              'witanime',
              [rawPrimaryId]
            );
            if (healthyAlt?.url) {
              pickedPrimary = {
                id: healthyAlt.id,
                label: healthyAlt.label,
                url: healthyAlt.url,
                quality: healthyAlt.quality,
                mediaType: healthyAlt.mediaType,
                referrerPolicy: healthyAlt.referrerPolicy,
              };
              pickedId = healthyAlt.id;
              onShowToastRef.current(`Skipped dead ${rawPrimary.label || 'mirror'} · Playing ${healthyAlt.label}`);
            }
          } else if (rawPrimaryId) {
            recordServerSuccess(mirrorHealthKey('witanime', rawPrimaryId), resolveLatency);
          }

          if (res.slug && !incomingSlug) {
            onUpdateTitleStateRef.current((prev) =>
              prev.witanimeSlug ? prev : { ...prev, witanimeSlug: res.slug }
            );
          }

          setWitanimeEmbedUrl(pickedPrimary.url);
          setWitanimeMediaType(pickedPrimary.mediaType === 'video' ? 'video' : 'iframe');
          setWitanimeReferrerPolicy(pickedPrimary.referrerPolicy || 'no-referrer');
          setWitanimeActiveMirror(
            `${pickedPrimary.label || ''}${pickedPrimary.quality ? ` · ${pickedPrimary.quality}` : ''}`
          );
          setWitanimeActiveMirrorId(pickedId);
          setWitanimeError('');
          return;
        }

        if (res.statusCode === 403 || res.statusCode === 401) {
          recordServerFailure(serverHealthKey('witanime'));
        } else if (res.statusCode === 429 || (Boolean(res.statusCode) && Number(res.statusCode) >= 500)) {
          recordServerFailure(serverHealthKey('witanime'), { temporary: true });
        }
        if (res.slug && !incomingSlug) {
          onUpdateTitleStateRef.current((prev) =>
            prev.witanimeSlug ? prev : { ...prev, witanimeSlug: res.slug }
          );
        }

        // Auto-switch to the next playable server on unrecoverable 403/401 edge WAF blocks
        // so browser visitors never get stranded on a static error card.
        const episodeFallbackKey = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
        if (
          shouldAutoFallbackWitAnimeBlock(res, { retried: true }) &&
          witAutoFallbackKeyRef.current !== episodeFallbackKey
        ) {
          if (!disabledServerSetRef.current.has('arabic')) {
            witAutoFallbackKeyRef.current = episodeFallbackKey;
            arabicAutoEnteredKeyRef.current = episodeFallbackKey;
            setWitPendingBlockFallbackKey('');
            setWitanimeEmbedUrl('');
            setWitanimeError('');
            setActiveSource('arabic');
            setEmbedded(true);
            setStallPromptDismissed(false);
            onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: 'arabic' }));
            onShowToastRef.current('WitAnime blocked on this edge host · Switched to Arabic');
            return;
          }
          const fallback = getNextPlayableFallbackSource(
            currentTitle.kind,
            'witanime',
            [...disabledServerSetRef.current],
            lockedTitleForUrlRef.current,
            audioTrack
          );
          if (fallback) {
            witAutoFallbackKeyRef.current = episodeFallbackKey;
            setWitPendingBlockFallbackKey('');
            setWitanimeEmbedUrl('');
            setWitanimeError('');
            setActiveSource(fallback.id);
            setEmbedded(true);
            setStallPromptDismissed(false);
            onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: fallback.id }));
            onShowToastRef.current(`WitAnime unavailable on this edge host · Playing via ${fallback.info.label}`);
            return;
          }
          // If AniList/TMDB IDs are still resolving asynchronously, remember the block so
          // the companion effect below auto-switches the instant those IDs arrive.
          setWitPendingBlockFallbackKey(episodeFallbackKey);
        } else {
          setWitPendingBlockFallbackKey('');
        }

        // Keep WitAnime selected for transient 429/404 or explicit manual retry
        setWitanimeEmbedUrl('');
        setWitanimeError(res.reason || 'WitAnime stream is unavailable for this episode.');
      })
      .catch(() => {
        if (!cancelled) {
          witResolvedRef.current = { sig: '', slug: '' };
          setWitPendingBlockFallbackKey('');
          setWitanimeEmbedUrl('');
          setWitanimeError('Could not reach WitAnime stream resolver.');
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    isAnimeTitle,
    currentTitle.kind,
    currentTitle.witanimeSlug,
    currentTitle.title,
    altTitlesKey,
    currentTitle.format,
    currentTitle.season,
    currentTitle.episode,
    activeSource,
    audioTrack,
    witanimeRefreshNonce,
  ]);

  useEffect(() => {
    const episodeFallbackKey = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
    if (
      activeSource !== 'witanime' ||
      witPendingBlockFallbackKey !== episodeFallbackKey ||
      witAutoFallbackKeyRef.current === episodeFallbackKey
    ) {
      return;
    }
    const fallback = getNextPlayableFallbackSource(
      currentTitle.kind,
      'witanime',
      [...disabledServerSetRef.current],
      lockedTitleForUrlRef.current,
      audioTrack
    );
    if (!fallback) return;
    witAutoFallbackKeyRef.current = episodeFallbackKey;
    setWitPendingBlockFallbackKey('');
    setWitanimeEmbedUrl('');
    setWitanimeError('');
    setActiveSource(fallback.id);
    setEmbedded(true);
    setStallPromptDismissed(false);
    onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: fallback.id }));
    onShowToastRef.current(`WitAnime unavailable on this edge host · Playing via ${fallback.info.label}`);
  }, [
    activeSource,
    witPendingBlockFallbackKey,
    titleIdentity,
    currentTitle.kind,
    currentTitle.anilistId,
    currentTitle.tmdbId,
    currentTitle.season,
    currentTitle.episode,
    audioTrack,
  ]);

  const handleSelectWitAnimeMirror = useCallback(
    (mirror: WitAnimeMirrorOption) => {
      if (!mirror || !mirror.id) return;
      if (mirror.id === witanimeActiveMirrorId && witanimeEmbedUrlRef.current) {
        setEmbedded(true);
        return;
      }

      // Fast path: already resolved in batch — instant 0ms server switch with zero network call
      if (mirror.url) {
        witMirrorSwitchRef.current?.abort();
        setWitanimeSwitchingId('');
        setWitanimeUnavailableIds((prev) => prev.filter((id) => id !== mirror.id));
        setWitanimeEmbedUrl(mirror.url);
        setWitanimeMediaType(mirror.mediaType === 'video' ? 'video' : 'iframe');
        setWitanimeReferrerPolicy(mirror.referrerPolicy || 'no-referrer');
        setWitanimeActiveMirrorId(mirror.id);
        setWitanimeActiveMirror(`${mirror.label}${mirror.quality ? ` · ${mirror.quality}` : ''}`);
        setWitanimeError('');
        setEmbedded(true);
        onShowToastRef.current(`WitAnime · ${mirror.label} (${mirror.quality})`);
        return;
      }

      // Lazy resolve additional mirror without clearing the currently playing stream
      witMirrorSwitchRef.current?.abort();
      const controller = new AbortController();
      witMirrorSwitchRef.current = controller;
      setWitanimeSwitchingId(mirror.id);
      const rawWitSlug = witResolvedSlugRef.current || currentTitle.witanimeSlug || '';
      const slug = isForeignArabicSlug(rawWitSlug) ? '' : rawWitSlug;
      const seasonCandidate =
        currentTitle.source === 'TMDB' &&
        Number(currentTitle.season) >= 2 &&
        !/\bseason\b/i.test(currentTitle.title)
          ? `${currentTitle.title} Season ${currentTitle.season}`
          : '';
      const titleCandidates = Array.from(
        new Set(
          [seasonCandidate, currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
            .map((t) => String(t || '').trim())
            .filter(Boolean)
        )
      );

      const requestMirror = () =>
        fetchWitAnimeSources(
          {
            slug,
            title: currentTitle.title,
            titles: titleCandidates,
            format: currentTitle.format,
            episode: currentTitle.episode,
            prefer: mirror.id,
            track: audioTrack,
          },
          controller.signal
        );

      const mirrorStartMs = Date.now();
      requestMirror()
        .then(async (firstRes) => {
          if (controller.signal.aborted) return;
          let res = firstRes;
          if (
            !res.available &&
            (res.statusCode === 419 || (res.statusCode && res.statusCode >= 500))
          ) {
            await new Promise((ok) => setTimeout(ok, 1000));
            if (controller.signal.aborted) return;
            res = await requestMirror().catch(() => firstRes);
            if (controller.signal.aborted) return;
          }

          const latencyMs = Date.now() - mirrorStartMs;
          setWitanimeSwitchingId('');
          const nextMirrors = Array.isArray(res.mirrors) ? res.mirrors : [];
          const picked = res.sources?.find((s) => s.id === mirror.id) || (res.available ? res.sources?.[0] : undefined);

          if (nextMirrors.length || picked?.url) {
            setWitanimeMirrors((prev) => {
              const base = nextMirrors.length ? nextMirrors : prev;
              return base.map((nm) => {
                if (picked?.url && nm.id === (picked.id || mirror.id)) {
                  return {
                    ...nm,
                    url: picked.url,
                    mediaType: picked.mediaType || 'iframe',
                    referrerPolicy: picked.referrerPolicy || 'no-referrer',
                  };
                }
                const old = prev.find((p) => p.id === nm.id);
                return nm.url
                  ? nm
                  : old?.url
                    ? { ...nm, url: old.url, mediaType: old.mediaType, referrerPolicy: old.referrerPolicy }
                    : nm;
              });
            });
          }

          if (res.available && picked?.url && (picked.id === mirror.id || !picked.id)) {
            recordServerSuccess(mirrorHealthKey('witanime', mirror.id), latencyMs);
            recordServerSuccess(serverHealthKey('witanime'), latencyMs);
            setWitanimeUnavailableIds((prev) => prev.filter((id) => id !== mirror.id));
            setWitanimeEmbedUrl(picked.url);
            setWitanimeMediaType(picked.mediaType === 'video' ? 'video' : 'iframe');
            setWitanimeReferrerPolicy(picked.referrerPolicy || 'no-referrer');
            setWitanimeActiveMirrorId(picked.id || mirror.id);
            setWitanimeActiveMirror(`${picked.label || mirror.label}${picked.quality || mirror.quality ? ` · ${picked.quality || mirror.quality}` : ''}`);
            setWitanimeError('');
            setEmbedded(true);
            onShowToastRef.current(`WitAnime · ${picked.label || mirror.label} (${picked.quality || mirror.quality})`);
          } else {
            const isTempBusy = Boolean(res.blockedByAntiBot || res.statusCode === 429);
            recordServerFailure(mirrorHealthKey('witanime', mirror.id), { temporary: isTempBusy });
            if (!isTempBusy) {
              setWitanimeUnavailableIds((prev) => (prev.includes(mirror.id) ? prev : [...prev, mirror.id]));
            }
            onShowToastRef.current(
              res.reason || `${mirror.label} could not load — keeping ${witanimeActiveMirror || 'current server'}`
            );
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            recordServerFailure(mirrorHealthKey('witanime', mirror.id), { temporary: true });
            setWitanimeSwitchingId('');
            onShowToastRef.current(`${mirror.label} timed out — keeping ${witanimeActiveMirror || 'current server'}`);
          }
        });
    },
    [
      witanimeActiveMirrorId,
      witanimeActiveMirror,
      currentTitle.witanimeSlug,
      currentTitle.title,
      currentTitle.format,
      currentTitle.episode,
      audioTrack,
    ]
  );

  // Resolve standalone Arabic servers for Movies, Series, and Anime when Arabic is active
  useEffect(() => {
    if (activeSource !== 'arabic') {
      arabicMirrorSwitchRef.current?.abort();
      arabicResolvedRef.current = { sig: '', slug: '' };
      arabicResolvedSlugRef.current = '';
      setArabicPendingFallbackKey('');
      setArabicEmbedUrl('');
      setArabicError('');
      setArabicMirrors([]);
      setArabicDownloads([]);
      setArabicActiveMirror('');
      setArabicActiveMirrorId('');
      setArabicSwitchingId('');
      setArabicQualityFilter('ALL');
      setArabicUnavailableIds([]);
      return;
    }

    const forceRefresh = arabicForceRefreshRef.current;
    arabicForceRefreshRef.current = false;
    const episodeFallbackKey = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
    const wasAutoEnteredFromWit =
      !forceRefresh && arabicAutoEnteredKeyRef.current === episodeFallbackKey;
    if (forceRefresh) {
      arabicAutoEnteredKeyRef.current = '';
      setArabicPendingFallbackKey('');
    }

    const canReuseArabicSlug =
      currentTitle.kind !== 'Series' || Number(currentTitle.season) <= 1;
    const incomingArabicSlug =
      canReuseArabicSlug &&
      currentTitle.witanimeSlug &&
      (currentTitle.witanimeSlug.startsWith('a4u--') ||
        currentTitle.witanimeSlug.startsWith('risto--') ||
        currentTitle.witanimeSlug.startsWith('myseed--') ||
        currentTitle.witanimeSlug.startsWith('aflaam--') ||
        currentTitle.witanimeSlug.startsWith('cimaclub--'))
        ? currentTitle.witanimeSlug
        : '';
    const requestSig = [
      currentTitle.kind,
      currentTitle.apiId || '',
      currentTitle.year || '',
      currentTitle.title,
      altTitlesKey,
      currentTitle.format,
      currentTitle.season,
      currentTitle.episode,
      activeSource,
    ].join('::');

    if (
      !forceRefresh &&
      arabicResolvedRef.current.sig === requestSig &&
      arabicEmbedUrlRef.current
    ) {
      return;
    }

    arabicMirrorSwitchRef.current?.abort();
    const controller = new AbortController();
    let cancelled = false;
    setArabicEmbedUrl('');
    setArabicError(
      isAnimeTitle
        ? 'Loading Arabic anime servers…'
        : 'Loading Arabic movie & series servers…'
    );
    setArabicSwitchingId('');
    setArabicQualityFilter('ALL');
    setArabicUnavailableIds([]);

    const seasonCandidate =
      isAnimeTitle &&
      currentTitle.source === 'TMDB' &&
      Number(currentTitle.season) >= 2 &&
      !/\bseason\b/i.test(currentTitle.title)
        ? `${currentTitle.title} Season ${currentTitle.season}`
        : '';
    const titleCandidates = Array.from(
      new Set(
        [seasonCandidate, currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
          .map((t) => String(t || '').trim())
          .filter(Boolean)
      )
    );

    const requestArabicSources = (refresh = false) =>
      fetchArabicAnimeSources(
        {
          slug: incomingArabicSlug,
          title: currentTitle.title,
          titles: titleCandidates,
          kind: currentTitle.kind,
          format: currentTitle.format,
          season: currentTitle.season,
          episode: currentTitle.episode,
          year: currentTitle.year,
          refresh,
        },
        controller.signal
      );

    const resolveStartMs = Date.now();
    requestArabicSources(forceRefresh)
      .then(async (firstRes) => {
        if (cancelled) return;
        let res = firstRes;
        if (
          !res.available &&
          (res.statusCode === 419 || res.statusCode === 429 || (res.statusCode && res.statusCode >= 500))
        ) {
          await new Promise((ok) => setTimeout(ok, res.statusCode === 429 ? 1600 : 1000));
          if (cancelled || controller.signal.aborted) return;
          res = await requestArabicSources(false).catch(() => firstRes);
          if (cancelled) return;
        }

        const resolveLatency = Date.now() - resolveStartMs;
        const resolvedSlug = res.slug || incomingArabicSlug;
        arabicResolvedSlugRef.current = resolvedSlug;
        if (res.available && res.sources?.length) {
          arabicResolvedRef.current = { sig: requestSig, slug: resolvedSlug };
        } else {
          arabicResolvedRef.current = { sig: '', slug: '' };
        }

        const list = Array.isArray(res.mirrors) ? res.mirrors : [];
        setArabicMirrors(list);
        setArabicDownloads(
          Array.isArray(res.downloads)
            ? res.downloads
                .filter((d) => Boolean(d?.url))
                .map((d) => ({
                  id: d.id,
                  label: d.label || 'Arabic Download',
                  url: d.url,
                  quality: d.quality,
                  serverName: 'Arabic',
                }))
            : []
        );

        if (res.available && res.sources?.length) {
          recordServerSuccess(serverHealthKey('arabic'), resolveLatency);
          const rawPrimary = res.sources[0];
          const rawPrimaryId =
            rawPrimary.id ||
            list.find((m) => m.url === rawPrimary.url)?.id ||
            list[0]?.id ||
            '';
          let pickedPrimary = rawPrimary;
          let pickedId = rawPrimaryId;
          if (!forceRefresh && rawPrimaryId && isServerMarkedDead(mirrorHealthKey('arabic', rawPrimaryId))) {
            const healthyAlt = pickBestHealthyMirror(
              list.filter((m) => Boolean(m.url)),
              'arabic',
              [rawPrimaryId]
            );
            if (healthyAlt?.url) {
              pickedPrimary = {
                id: healthyAlt.id,
                label: healthyAlt.label,
                url: healthyAlt.url,
                quality: healthyAlt.quality,
                mediaType: healthyAlt.mediaType,
                referrerPolicy: healthyAlt.referrerPolicy,
              };
              pickedId = healthyAlt.id;
              onShowToastRef.current(`Skipped dead ${rawPrimary.label || 'mirror'} · Playing ${healthyAlt.label}`);
            }
          } else if (rawPrimaryId) {
            recordServerSuccess(mirrorHealthKey('arabic', rawPrimaryId), resolveLatency);
          }

          setArabicEmbedUrl(pickedPrimary.url);
          setArabicMediaType(pickedPrimary.mediaType === 'video' ? 'video' : 'iframe');
          setArabicReferrerPolicy(pickedPrimary.referrerPolicy || 'no-referrer');
          setArabicActiveMirror(
            `${pickedPrimary.label || ''}${pickedPrimary.quality ? ` · ${pickedPrimary.quality}` : ''}`
          );
          setArabicActiveMirrorId(pickedId);
          setArabicError('');
          arabicAutoEnteredKeyRef.current = '';
          setArabicPendingFallbackKey('');
          return;
        }

        // Do not globally mark the entire multi-source Arabic server as Dead for a single-episode miss
        if (res.statusCode === 403 || res.statusCode === 401) {
          recordServerFailure(serverHealthKey('arabic'));
        } else if (res.statusCode === 429 || (Boolean(res.statusCode) && Number(res.statusCode) >= 500)) {
          recordServerFailure(serverHealthKey('arabic'), { temporary: true });
        }

        if (wasAutoEnteredFromWit && arabicAutoSteppedKeyRef.current !== episodeFallbackKey) {
          arabicAutoEnteredKeyRef.current = '';
          const fallback = getNextPlayableFallbackSource(
            currentTitle.kind,
            'arabic',
            [...disabledServerSetRef.current],
            lockedTitleForUrlRef.current,
            audioTrack
          );
          if (fallback) {
            arabicAutoSteppedKeyRef.current = episodeFallbackKey;
            setArabicPendingFallbackKey('');
            setArabicEmbedUrl('');
            setArabicError('');
            setActiveSource(fallback.id);
            setEmbedded(true);
            setStallPromptDismissed(false);
            onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: fallback.id }));
            onShowToastRef.current(`Arabic unavailable · Playing via ${fallback.info.label}`);
            return;
          }
          setArabicPendingFallbackKey(episodeFallbackKey);
        }

        setArabicEmbedUrl('');
        setArabicError(res.reason || 'Arabic stream is unavailable for this episode.');
      })
      .catch(() => {
        if (!cancelled) {
          arabicResolvedRef.current = { sig: '', slug: '' };
          if (wasAutoEnteredFromWit && arabicAutoSteppedKeyRef.current !== episodeFallbackKey) {
            arabicAutoEnteredKeyRef.current = '';
            const fallback = getNextPlayableFallbackSource(
              currentTitle.kind,
              'arabic',
              [...disabledServerSetRef.current],
              lockedTitleForUrlRef.current,
              audioTrack
            );
            if (fallback) {
              arabicAutoSteppedKeyRef.current = episodeFallbackKey;
              setArabicPendingFallbackKey('');
              setArabicEmbedUrl('');
              setArabicError('');
              setActiveSource(fallback.id);
              setEmbedded(true);
              setStallPromptDismissed(false);
              onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: fallback.id }));
              onShowToastRef.current(`Arabic unavailable · Playing via ${fallback.info.label}`);
              return;
            }
            setArabicPendingFallbackKey(episodeFallbackKey);
          }
          setArabicEmbedUrl('');
          setArabicError('Could not reach Arabic stream resolver.');
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    isAnimeTitle,
    currentTitle.kind,
    currentTitle.witanimeSlug,
    currentTitle.title,
    altTitlesKey,
    currentTitle.format,
    currentTitle.season,
    currentTitle.episode,
    activeSource,
    audioTrack,
    titleIdentity,
    arabicRefreshNonce,
  ]);

  useEffect(() => {
    const episodeFallbackKey = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
    if (
      activeSource !== 'arabic' ||
      arabicPendingFallbackKey !== episodeFallbackKey ||
      arabicAutoSteppedKeyRef.current === episodeFallbackKey
    ) {
      return;
    }
    const fallback = getNextPlayableFallbackSource(
      currentTitle.kind,
      'arabic',
      [...disabledServerSetRef.current],
      lockedTitleForUrlRef.current,
      audioTrack
    );
    if (!fallback) return;
    arabicAutoSteppedKeyRef.current = episodeFallbackKey;
    setArabicPendingFallbackKey('');
    setArabicEmbedUrl('');
    setArabicError('');
    setActiveSource(fallback.id);
    setEmbedded(true);
    setStallPromptDismissed(false);
    onUpdateTitleStateRef.current((prev) => ({ ...prev, sourceProvider: fallback.id }));
    onShowToastRef.current(`Arabic unavailable · Playing via ${fallback.info.label}`);
  }, [
    activeSource,
    arabicPendingFallbackKey,
    titleIdentity,
    currentTitle.kind,
    currentTitle.anilistId,
    currentTitle.tmdbId,
    currentTitle.season,
    currentTitle.episode,
    audioTrack,
  ]);

  const handleSelectArabicMirror = useCallback(
    (mirror: WitAnimeMirrorOption) => {
      if (!mirror || !mirror.id) return;
      if (mirror.id === arabicActiveMirrorId && arabicEmbedUrlRef.current) {
        setEmbedded(true);
        return;
      }

      if (mirror.url) {
        arabicMirrorSwitchRef.current?.abort();
        setArabicSwitchingId('');
        setArabicUnavailableIds((prev) => prev.filter((id) => id !== mirror.id));
        setArabicEmbedUrl(mirror.url);
        setArabicMediaType(mirror.mediaType === 'video' ? 'video' : 'iframe');
        setArabicReferrerPolicy(mirror.referrerPolicy || 'no-referrer');
        setArabicActiveMirrorId(mirror.id);
        setArabicActiveMirror(`${mirror.label}${mirror.quality ? ` · ${mirror.quality}` : ''}`);
        setArabicError('');
        setEmbedded(true);
        onShowToastRef.current(`Arabic · ${mirror.label} (${mirror.quality})`);
        return;
      }

      arabicMirrorSwitchRef.current?.abort();
      const controller = new AbortController();
      arabicMirrorSwitchRef.current = controller;
      setArabicSwitchingId(mirror.id);
      const slug = arabicResolvedSlugRef.current;
      const titleCandidates = [currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
        .map((t) => String(t || '').trim())
        .filter(Boolean);

      const requestMirror = () =>
        fetchArabicAnimeSources(
          {
            slug,
            title: currentTitle.title,
            titles: titleCandidates,
            kind: currentTitle.kind,
            format: currentTitle.format,
            season: currentTitle.season,
            episode: currentTitle.episode,
            year: currentTitle.year,
            prefer: mirror.id,
          },
          controller.signal
        );

      const mirrorStartMs = Date.now();
      requestMirror()
        .then(async (firstRes) => {
          if (controller.signal.aborted) return;
          let res = firstRes;
          if (
            !res.available &&
            (res.statusCode === 419 || (res.statusCode && res.statusCode >= 500))
          ) {
            await new Promise((ok) => setTimeout(ok, 1000));
            if (controller.signal.aborted) return;
            res = await requestMirror().catch(() => firstRes);
            if (controller.signal.aborted) return;
          }

          const latencyMs = Date.now() - mirrorStartMs;
          setArabicSwitchingId('');
          const nextMirrors = Array.isArray(res.mirrors) ? res.mirrors : [];
          const picked =
            res.sources?.find((s) => s.id === mirror.id) ||
            (res.available ? res.sources?.[0] : undefined);

          if (nextMirrors.length || picked?.url) {
            setArabicMirrors((prev) => {
              const base = nextMirrors.length ? nextMirrors : prev;
              return base.map((nm) => {
                if (picked?.url && nm.id === (picked.id || mirror.id)) {
                  return {
                    ...nm,
                    url: picked.url,
                    mediaType: picked.mediaType || 'iframe',
                    referrerPolicy: picked.referrerPolicy || 'no-referrer',
                  };
                }
                const old = prev.find((p) => p.id === nm.id);
                return nm.url
                  ? nm
                  : old?.url
                    ? { ...nm, url: old.url, mediaType: old.mediaType, referrerPolicy: old.referrerPolicy }
                    : nm;
              });
            });
          }

          if (res.available && picked?.url && (picked.id === mirror.id || !picked.id)) {
            recordServerSuccess(mirrorHealthKey('arabic', mirror.id), latencyMs);
            recordServerSuccess(serverHealthKey('arabic'), latencyMs);
            setArabicUnavailableIds((prev) => prev.filter((id) => id !== mirror.id));
            setArabicEmbedUrl(picked.url);
            setArabicMediaType(picked.mediaType === 'video' ? 'video' : 'iframe');
            setArabicReferrerPolicy(picked.referrerPolicy || 'no-referrer');
            setArabicActiveMirrorId(picked.id || mirror.id);
            setArabicActiveMirror(
              `${picked.label || mirror.label}${picked.quality || mirror.quality ? ` · ${picked.quality || mirror.quality}` : ''}`
            );
            setArabicError('');
            setEmbedded(true);
            onShowToastRef.current(
              `Arabic · ${picked.label || mirror.label} (${picked.quality || mirror.quality})`
            );
          } else {
            const isTempBusy = Boolean(res.blockedByAntiBot || res.statusCode === 429);
            recordServerFailure(mirrorHealthKey('arabic', mirror.id), { temporary: isTempBusy });
            if (!isTempBusy) {
              setArabicUnavailableIds((prev) => (prev.includes(mirror.id) ? prev : [...prev, mirror.id]));
            }
            onShowToastRef.current(
              res.reason || `${mirror.label} could not load — keeping ${arabicActiveMirror || 'current server'}`
            );
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            recordServerFailure(mirrorHealthKey('arabic', mirror.id), { temporary: true });
            setArabicSwitchingId('');
            onShowToastRef.current(`${mirror.label} timed out — keeping ${arabicActiveMirror || 'current server'}`);
          }
        });
    },
    [
      arabicActiveMirrorId,
      arabicActiveMirror,
      currentTitle.title,
      currentTitle.format,
      currentTitle.episode,
    ]
  );

  // Attach synced Arabic WebVTT URL natively to VidLink before playback begins
  const vidlinkArabicSubUrl = useMemo(() => {
    if (!arSubEnabled || typeof window === 'undefined') return '';
    const candidate = arTracks.find((t) => t.id === arSelectedTrackId) || arTracks[0];
    if (!candidate || !candidate.url.startsWith('/api/subtitles/file')) return '';
    const sep = candidate.url.includes('?') ? '&' : '?';
    return `${window.location.origin}${candidate.url}${sep}format=vtt`;
  }, [arSubEnabled, arTracks, arSelectedTrackId]);

  const vidlinkSubLockRef = useRef<{ key: string; url: string }>({ key: '', url: '' });
  if (vidlinkSubLockRef.current.key !== playbackSessionKey) {
    vidlinkSubLockRef.current = { key: playbackSessionKey, url: vidlinkArabicSubUrl };
  } else if (!playbackConfirmed && vidlinkArabicSubUrl && !vidlinkSubLockRef.current.url) {
    vidlinkSubLockRef.current = { key: playbackSessionKey, url: vidlinkArabicSubUrl };
  }
  const sourceOpts = useMemo(
    () => ({
      arabicSubUrl: vidlinkSubLockRef.current.url || undefined,
      witanimeEmbedUrl: witanimeEmbedUrl || undefined,
      witanimeError: witanimeError || undefined,
      witanimeMediaType,
      witanimeReferrerPolicy,
      arabicEmbedUrl: arabicEmbedUrl || undefined,
      arabicError: arabicError || undefined,
      arabicMediaType,
      arabicReferrerPolicy,
    }),
    [
      vidlinkSubLockRef.current.url,
      witanimeEmbedUrl,
      witanimeError,
      witanimeMediaType,
      witanimeReferrerPolicy,
      arabicEmbedUrl,
      arabicError,
      arabicMediaType,
      arabicReferrerPolicy,
    ]
  );

  // Resolve compatible source whenever title/episode changes without reloading on progress ticks
  const sourceInfo = getPlayerSourceInfo(activeSource, lockedTitleForUrl, audioTrack, sourceOpts);
  const activeDisabled = disabledServerSet.has(activeSource);
  const keepExplicitSpecialSource =
    !activeDisabled && isAsyncAnimeServerForKind(activeSource, currentTitle.kind, lockedTitleForUrl);
  const keepPendingTmdbAnime =
    !activeDisabled &&
    currentTitle.kind === 'Anime' &&
    !currentTitle.tmdbId &&
    (activeSource === 'vidlink' || activeSource === 'vidsrcsu' || activeSource === 'vidsrc');
  const effectiveSource: PlayerSourceId | null =
    !activeDisabled && (sourceInfo.url || keepExplicitSpecialSource || keepPendingTmdbAnime)
      ? activeSource
      : enabledSources.find(
          (s) =>
            isSourceVisibleForKind(s, currentTitle.kind, lockedTitleForUrl) &&
            (Boolean(getPlayerSourceInfo(s, lockedTitleForUrl, audioTrack, sourceOpts).url) ||
              isAsyncAnimeServerForKind(s, currentTitle.kind, lockedTitleForUrl))
        ) || null;
  const effectiveInfo = effectiveSource
    ? getPlayerSourceInfo(effectiveSource, lockedTitleForUrl, audioTrack, sourceOpts)
    : enabledSources.some((s) => isSourceVisibleForKind(s, currentTitle.kind, lockedTitleForUrl))
      ? sourceInfo
      : {
          label: 'Players',
          url: '',
          reason: 'Playback servers for this category are temporarily paused.',
        };

  const nextAvailableServer = useMemo(() => {
    const valid = enabledSources.filter((src) => {
      if (!isSourceVisibleForKind(src, currentTitle.kind, lockedTitleForUrl)) return false;
      return (
        Boolean(getPlayerSourceInfo(src, lockedTitleForUrl, audioTrack, sourceOpts).url) ||
        isAsyncAnimeServerForKind(src, currentTitle.kind, lockedTitleForUrl)
      );
    });
    if (!valid.length || !effectiveSource) return null;
    const idx = valid.indexOf(effectiveSource);
    if (idx === -1) {
      const first = valid[0];
      return {
        id: first,
        label: getPlayerSourceInfo(first, lockedTitleForUrl, audioTrack, sourceOpts).label,
      };
    }
    if (valid.length <= 1) return null;
    const nextId = valid[(idx + 1) % valid.length];
    return {
      id: nextId,
      label: getPlayerSourceInfo(nextId, lockedTitleForUrl, audioTrack, sourceOpts).label,
    };
  }, [enabledSources, currentTitle.kind, lockedTitleForUrl, audioTrack, sourceOpts, effectiveSource]);

  const arabicPreferredFallback = useMemo(() => {
    if (
      effectiveSource === 'arabic' &&
      isAnimeTitle &&
      enabledSources.includes('witanime') &&
      isSourceVisibleForKind('witanime', currentTitle.kind, lockedTitleForUrl)
    ) {
      return { id: 'witanime' as PlayerSourceId, label: 'WitAnime (AR)' };
    }
    return nextAvailableServer;
  }, [effectiveSource, isAnimeTitle, enabledSources, currentTitle.kind, lockedTitleForUrl, nextAvailableServer]);

  useEffect(() => {
    if (isTvMode) {
      setTheaterMode(true);
    }
  }, [isTvMode]);

  useEffect(() => {
    setActiveSource(pickPreferredInitialSourceRef.current());
  }, [titleIdentity]);

  useEffect(() => {
    if (effectiveSource && effectiveSource !== activeSource) {
      setActiveSource(effectiveSource);
    }
    if (effectiveSource && currentTitle.sourceProvider !== effectiveSource) {
      onUpdateTitleStateRef.current((prev) =>
        prev.sourceProvider === effectiveSource ? prev : { ...prev, sourceProvider: effectiveSource }
      );
    }
  }, [effectiveSource, activeSource, currentTitle.sourceProvider]);

  const activeStreamKey = `${effectiveInfo.url}:${streamReloadKey}`;

  useEffect(() => {
    setPlaybackConfirmed(false);
    setFrameLoaded(false);
    setStallPromptDismissed(false);
    setShowStallHint(false);
    setEmbedPopupCount(0);
    setEmbedPopupDismissed(false);
    iframeInteractAtRef.current = 0;
    embedPopupToastShownRef.current = false;
    setSubHasTelemetry(false);
    setSubPlaying(false);
    subClockRef.current = {
      baseSec: lockedResumeSeconds,
      capturedAt: performance.now(),
      playing: false,
      hasTelemetry: false,
      hasPeriodicTick: false,
      lastTickAt: 0,
    };
  }, [activeStreamKey, lockedResumeSeconds]);

  // Anti-redirect & popup-steal protection for unsandboxed third-party embed iframes
  const isUnsandboxedIframeActive =
    embedded && Boolean(effectiveInfo.url) && effectiveInfo.mediaType !== 'video';
  useEffect(() => {
    if (!isUnsandboxedIframeActive) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // Blocks silent top.location hijack redirects triggered by third-party embed ad scripts
      e.preventDefault();
      e.returnValue = '';
    };

    const handleWindowBlur = () => {
      if (document.activeElement === frameRef.current) {
        iframeInteractAtRef.current = Date.now();
      }
    };

    let pendingPopupNotice = false;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        const elapsed = Date.now() - iframeInteractAtRef.current;
        if (elapsed >= 0 && elapsed < 2500) {
          iframeInteractAtRef.current = 0;
          pendingPopupNotice = true;
          setEmbedPopupCount((c) => c + 1);
          try {
            window.focus();
          } catch {
            // ignore focus restrictions
          }
        }
      } else if (document.visibilityState === 'visible' && pendingPopupNotice) {
        pendingPopupNotice = false;
        if (!embedPopupToastShownRef.current) {
          embedPopupToastShownRef.current = true;
          onShowToastRef.current(
            `${effectiveInfo.label} triggered a popup tab · Switch server or use an ad blocker`
          );
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isUnsandboxedIframeActive, effectiveInfo.label]);

  useEffect(() => {
    saveArabicSubtitlePrefs({ enabled: arSubEnabled, size: arSubSize, style: arSubStyle });
  }, [arSubEnabled, arSubSize, arSubStyle]);

  const syncSubClock = useCallback(
    (rawSec: unknown, playingState: boolean, fromTelemetry = true, isTimeUpdate = false) => {
      const num = Number(rawSec);
      const hasTime = Number.isFinite(num) && num >= 0;
      const prev = subClockRef.current;
      const now = performance.now();
      const currentEstimated = prev.playing ? prev.baseSec + (now - prev.capturedAt) / 1000 : prev.baseSec;
      const nextPeriodicTick =
        prev.hasPeriodicTick ||
        (isTimeUpdate && playingState && prev.lastTickAt > 0 && now - prev.lastTickAt < 3500);
      subClockRef.current = {
        baseSec: hasTime ? num : currentEstimated,
        capturedAt: now,
        playing: playingState,
        hasTelemetry: prev.hasTelemetry || fromTelemetry,
        hasPeriodicTick: nextPeriodicTick,
        lastTickAt: isTimeUpdate && playingState ? now : prev.lastTickAt,
      };
      if (fromTelemetry) setSubHasTelemetry(true);
      setSubPlaying(playingState);
    },
    []
  );

  const allArTracks = useMemo(() => [...arLocalTracks, ...arTracks], [arLocalTracks, arTracks]);

  const arTrackOffsetKey = useMemo(() => {
    if (!arSelectedTrackId) return '';
    return [
      currentTitle.kind,
      currentTitle.apiId || currentTitle.anilistId || currentTitle.title,
      currentTitle.season,
      currentTitle.episode,
      arSelectedTrackId,
    ].join(':');
  }, [
    currentTitle.kind,
    currentTitle.apiId,
    currentTitle.anilistId,
    currentTitle.title,
    currentTitle.season,
    currentTitle.episode,
    arSelectedTrackId,
  ]);

  // Reset remote & local tracks/cues cleanly when switching title, season, or episode
  useEffect(() => {
    setArTracks([]);
    setArLocalTracks([]);
    setArCues([]);
    setArOffsetSec(0);
    setArTempo(1);
    setSubJumpInput('');
    setArSelectedTrackId('');
    setArTracksNote('');
    setArExpectedDurationSec(0);
    setArTrackScores({});
  }, [
    currentTitle.kind,
    currentTitle.apiId,
    currentTitle.anilistId,
    currentTitle.season,
    currentTitle.episode,
  ]);

  // Load saved sync offset and tempo whenever the active subtitle track changes
  useEffect(() => {
    if (!arTrackOffsetKey) return;
    setArOffsetSec(loadSavedSubtitleOffset(arTrackOffsetKey));
    setArTempo(loadSavedSubtitleTempo(arTrackOffsetKey));
  }, [arTrackOffsetKey]);

  const updateArOffsetSec = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setArOffsetSec((prev) => {
        const raw = typeof updater === 'function' ? updater(prev) : updater;
        const clamped = Math.max(-600, Math.min(600, Number(raw.toFixed(1))));
        if (arTrackOffsetKey) saveSubtitleOffset(arTrackOffsetKey, clamped);
        return clamped;
      });
    },
    [arTrackOffsetKey]
  );

  const updateArTempo = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setArTempo((prev) => {
        const raw = typeof updater === 'function' ? updater(prev) : updater;
        const clamped = Math.max(0.9, Math.min(1.1, Number(raw.toFixed(4))));
        if (arTrackOffsetKey) saveSubtitleTempo(arTrackOffsetKey, clamped);
        return clamped;
      });
    },
    [arTrackOffsetKey]
  );

  const effectiveSubDurationSec =
    currentTitle.durationSeconds > 60 ? currentTitle.durationSeconds : arExpectedDurationSec;

  // Fetch Arabic external subtitle tracks & auto-pick the highest-match working one
  useEffect(() => {
    if (!arSubEnabled && !arSubPanelOpen) return;
    const controller = new AbortController();
    let cancelled = false;
    setArTracksLoading(true);
    setArTracksNote('');

    fetchArabicSubtitleBundle(lockedTitleForUrl, controller.signal)
      .then(async ({ tracks: found, runtimeSeconds }) => {
        if (cancelled) return;
        setArTracks(found);
        if (runtimeSeconds > 0) setArExpectedDurationSec(runtimeSeconds);
        if (!found.length) {
          setArTracksNote('No automatic Arabic match found for this episode — load any .SRT / .VTT file below.');
          return;
        }
        const durationForEval = currentTitle.durationSeconds > 60 ? currentTitle.durationSeconds : runtimeSeconds;
        const best = await pickBestWorkingArabicTrack(found, controller.signal, durationForEval);
        if (cancelled) return;
        if (best?.scoresByTrackId) {
          setArTrackScores((prev) => ({ ...prev, ...best.scoresByTrackId }));
        }
        if (arSelectedTrackIdRef.current.startsWith('local:')) return;
        if (best) {
          setArSelectedTrackId(best.track.id);
          setArCues(best.cues);
        } else {
          setArSelectedTrackId(found[0].id);
          setArTracksNote('Could not load those Arabic files. Try switching track or loading a local .SRT/.VTT file.');
        }
      })
      .catch((err) => {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          setArTracks([]);
          setArTracksNote('Could not reach subtitle index. You can still load a local .SRT / .VTT file.');
        }
      })
      .finally(() => {
        if (!cancelled) setArTracksLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [arSubEnabled, arSubPanelOpen, lockedTitleForUrl]);

  // Load cues for the selected Arabic subtitle track
  useEffect(() => {
    const selected = allArTracks.find((t) => t.id === arSelectedTrackId);
    if (!selected) {
      setArCues([]);
      return;
    }
    if (selected.source === 'Local file') {
      const localCues = arLocalCuesRef.current[selected.id] || [];
      setArCues(localCues);
      const localStats = evaluateSubtitleMatch(localCues, effectiveSubDurationSec);
      if (localStats) setArTrackScores((prev) => ({ ...prev, [selected.id]: localStats }));
      return;
    }
    const cached = getCachedSubtitleCues(selected.url);
    if (cached) {
      setArCues(cached);
      setArCuesLoading(false);
      const cachedStats = evaluateSubtitleMatch(cached, effectiveSubDurationSec);
      if (cachedStats) setArTrackScores((prev) => ({ ...prev, [selected.id]: cachedStats }));
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setArCuesLoading(true);
    fetchAndParseSubtitleTrack(selected.url, controller.signal)
      .then((cues) => {
        if (!cancelled) {
          setArCues(cues);
          const stats = evaluateSubtitleMatch(cues, effectiveSubDurationSec);
          if (stats) setArTrackScores((prev) => ({ ...prev, [selected.id]: stats }));
          if (!cues.length) {
            setArTracksNote('That subtitle file had no readable lines. Try another track below.');
          }
        }
      })
      .catch((err) => {
        if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          setArCues([]);
          setArTracksNote('Failed to load that subtitle file. Try another track.');
        }
      })
      .finally(() => {
        if (!cancelled) setArCuesLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [arSelectedTrackId, allArTracks, effectiveSubDurationSec]);

  // Lightweight local ticker only while subtitles are actively playing or sync panel is open
  useEffect(() => {
    if (!arSubEnabled || arCues.length === 0) return;
    if (!subPlaying && !arSubPanelOpen) return;
    const id = window.setInterval(() => {
      setSubClockTick((n) => (n + 1) % 100000);
    }, 250);
    return () => window.clearInterval(id);
  }, [arSubEnabled, arCues.length, subPlaying, arSubPanelOpen]);

  const currentVideoTimeForSub = useMemo(() => {
    void subClockTick;
    const c = subClockRef.current;
    const rawElapsed = c.playing ? Math.max(0, (performance.now() - c.capturedAt) / 1000) : 0;
    // Cap elapsed time only when the iframe reliably emits periodic timeupdate ticks (prevents 1.3s freeze on play-only embeds)
    const elapsed = c.hasPeriodicTick ? Math.min(2.0, rawElapsed) : rawElapsed;
    return Math.max(0, c.baseSec + elapsed);
  }, [subClockTick, subPlaying]);

  const effectiveSubLookupTime = currentVideoTimeForSub * arTempo + arOffsetSec;

  const activeArabicCue = useMemo(() => {
    if (!arSubEnabled || !arCues.length) return null;
    return findActiveSubtitleCue(arCues, effectiveSubLookupTime);
  }, [arSubEnabled, arCues, effectiveSubLookupTime]);

  const neighborArabicCues = useMemo(() => {
    if (!arCues.length || (!arSubEnabled && !arSubPanelOpen)) return { prev: null, next: null };
    return findNeighborSubtitleCues(arCues, effectiveSubLookupTime);
  }, [arCues, arSubEnabled, arSubPanelOpen, effectiveSubLookupTime]);

  const selectedArTrack = useMemo(
    () => allArTracks.find((t) => t.id === arSelectedTrackId) || null,
    [allArTracks, arSelectedTrackId]
  );

  const activeSubMatch = useMemo(
    () => evaluateSubtitleMatch(arCues, effectiveSubDurationSec),
    [arCues, effectiveSubDurationSec]
  );

  const handleLocalSubtitleUpload = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      try {
        const buffer = await file.arrayBuffer();
        const text = decodeSubtitleBytes(buffer);
        const cues = parseSubtitlesText(text);
        if (!cues.length) {
          onShowToast('Could not read any subtitle cues from that file.');
          return;
        }
        const id = `local:${file.name}:${Date.now()}`;
        arLocalCuesRef.current[id] = cues;
        const cleanName = file.name.replace(/\.(srt|vtt|ass|ssa)$/i, '');
        const track: ExternalSubtitleTrack = {
          id,
          label: `Local · ${cleanName.slice(0, 28)}`,
          releaseName: file.name,
          url: id,
          lang: 'ar',
          source: 'Local file',
        };
        setArLocalTracks((prev) => [track, ...prev]);
        setArSelectedTrackId(id);
        setArSubEnabled(true);
        setArTracksNote('');
        onShowToast(`Loaded ${cues.length} subtitle lines from ${file.name}`);
      } catch {
        onShowToast('Could not read that subtitle file.');
      }
    },
    [onShowToast]
  );

  useEffect(() => {
    if (!embedded || !effectiveInfo.url || playbackConfirmed || stallPromptDismissed) {
      setShowStallHint(false);
      return;
    }
    const delay = frameLoaded ? 9000 : 11000;
    const timer = window.setTimeout(() => {
      setShowStallHint(true);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [embedded, effectiveInfo.url, frameLoaded, playbackConfirmed, stallPromptDismissed, activeStreamKey]);

  const handleTryNextServer = useCallback(() => {
    if (!nextAvailableServer) return;
    if (isAnimeTitle && audioTrack === 'dub') {
      const nextInfo = getPlayerSourceInfo(nextAvailableServer.id, lockedTitleForUrl, 'dub');
      if (!nextInfo.supportsDubToggle) {
        setAudioTrack('sub');
      }
    }
    setActiveSource(nextAvailableServer.id);
    setEmbedded(true);
    setStallPromptDismissed(false);
    setStreamHelpOpen(false);
    onUpdateTitleState((prev) => ({ ...prev, sourceProvider: nextAvailableServer.id }));
    onShowToast(`Switched to ${nextAvailableServer.label}`);
  }, [nextAvailableServer, isAnimeTitle, audioTrack, lockedTitleForUrl, onUpdateTitleState, onShowToast]);

  const animePoster = trustedArtworkUrl(currentTitle.poster);

  const prevTarget = useMemo(() => {
    if (isFilmMode) return null;
    if (currentTitle.kind === 'Anime') {
      const prevEp = Number(currentTitle.episode) - 1;
      if (prevEp < 1) return null;
      return {
        season: 1,
        episode: prevEp,
        label: `EP ${String(prevEp).padStart(2, '0')}`,
      };
    }

    const sortedEps = [...tmdbEpisodes].sort((a, b) => Number(a.episode_number) - Number(b.episode_number));
    const prevInSeason = [...sortedEps]
      .reverse()
      .find((ep) => Number(ep.episode_number) < Number(currentTitle.episode));
    if (prevInSeason) {
      const epNum = Number(prevInSeason.episode_number);
      return {
        season: currentTitle.season,
        episode: epNum,
        label: `S${String(currentTitle.season).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`,
      };
    }
    return null;
  }, [isFilmMode, currentTitle.kind, currentTitle.episode, currentTitle.season, tmdbEpisodes]);

  const nextTarget = useMemo(() => {
    if (isFilmMode) return null;
    if (currentTitle.kind === 'Anime') {
      const nextEp = Number(currentTitle.episode) + 1;
      if (!animeEpisodeCount || nextEp > animeEpisodeCount) return null;
      return {
        season: 1,
        episode: nextEp,
        label: `EP ${String(nextEp).padStart(2, '0')}`,
        title: `Episode ${String(nextEp).padStart(2, '0')}`,
        thumb: animePoster,
      };
    }

    const sortedEps = [...tmdbEpisodes].sort((a, b) => Number(a.episode_number) - Number(b.episode_number));
    const nextInSeason = sortedEps.find((ep) => Number(ep.episode_number) > Number(currentTitle.episode));
    if (nextInSeason) {
      const epNum = Number(nextInSeason.episode_number);
      return {
        season: currentTitle.season,
        episode: epNum,
        label: `S${String(currentTitle.season).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`,
        title: nextInSeason.name || `Episode ${epNum}`,
        thumb: nextInSeason.still_path ? `https://image.tmdb.org/t/p/w300${nextInSeason.still_path}` : '',
      };
    }

    const nextSeason = [...seasons]
      .sort((a, b) => Number(a.season_number) - Number(b.season_number))
      .find((s) => Number(s.season_number) > Number(currentTitle.season));
    if (nextSeason) {
      return {
        season: Number(nextSeason.season_number),
        episode: 1,
        label: `S${String(nextSeason.season_number).padStart(2, '0')} · E01`,
        title: `${nextSeason.name || `Season ${nextSeason.season_number}`} · Episode 1`,
        thumb: '',
      };
    }
    return null;
  }, [isFilmMode, currentTitle.kind, currentTitle.episode, currentTitle.season, animeEpisodeCount, animePoster, tmdbEpisodes, seasons]);

  const goToEpisodeTarget = useCallback(
    (seasonNum: number, epNum: number, label: string, markCurrentDone: boolean) => {
      setAutoNextCountdown(null);
      if (markCurrentDone) onEpisodeEnded();
      onUpdateTitleState((prev) => ({
        ...prev,
        season: seasonNum,
        episode: epNum,
        watchedSeconds: 0,
        durationSeconds: 0,
        resumePending: false,
      }));
      setEmbedded(true);
      onShowToast(`Playing ${label}`);
    },
    [onEpisodeEnded, onUpdateTitleState, onShowToast]
  );

  const advanceToNextEpisode = useCallback(() => {
    if (!nextTarget) return;
    goToEpisodeTarget(nextTarget.season, nextTarget.episode, nextTarget.label, true);
  }, [nextTarget, goToEpisodeTarget]);

  // Reset countdown if user manually switches episode or season
  useEffect(() => {
    setAutoNextCountdown(null);
  }, [currentTitle.season, currentTitle.episode, currentTitle.title]);

  // Keep active episode visible in list when jumping/advancing
  useEffect(() => {
    activeEpisodeBtnRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentTitle.episode, currentTitle.season]);

  useEffect(() => {
    if (!episodeDrawerOpen) return;
    const id = window.requestAnimationFrame(() => {
      drawerActiveBtnRef.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(id);
  }, [episodeDrawerOpen, currentTitle.episode, currentTitle.season]);

  // Countdown tick for auto-next overlay
  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      advanceToNextEpisode();
      return;
    }
    const timer = window.setTimeout(() => {
      setAutoNextCountdown((prev) => (prev === null ? null : prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoNextCountdown, advanceToNextEpisode]);

  const triggerEnded = useCallback(() => {
    onEpisodeEnded();
    if (sleepAtEnd) {
      setSleepAtEnd(false);
      setAutoNextCountdown(null);
      onShowToast('Sleep timer paused after this episode');
      return;
    }
    if (!isFilmMode && nextTarget && embedded && playerPrefs.autoNextEnabled) {
      setAutoNextCountdown((prev) => (prev === null ? 8 : prev));
    }
  }, [onEpisodeEnded, sleepAtEnd, isFilmMode, nextTarget, embedded, playerPrefs.autoNextEnabled, onShowToast]);

  // Listen for player postMessages
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || !event.data) return;
      const win = frame.contentWindow;
      const srcWin = event.source as Window | null;
      if (!win || (srcWin !== win && srcWin?.parent !== win)) return;

      let parsedPayload: unknown = event.data;
      if (typeof parsedPayload === 'string') {
        try {
          parsedPayload = JSON.parse(parsedPayload);
        } catch {
          return;
        }
      }
      if (!parsedPayload || typeof parsedPayload !== 'object') return;
      const msg = parsedPayload as Record<string, any>;

      const isMatchingTelemetryTarget = (repSeason: unknown, repEp: unknown) => {
        const s = Number(repSeason);
        const e = Number(repEp);
        if (Number.isFinite(e) && e > 0) {
          const seasonOk =
            currentTitle.kind !== 'Series' || !Number.isFinite(s) || s <= 0 || s === currentTitle.season;
          return seasonOk && (e === currentTitle.episode || e === currentTitle.episode + 1);
        }
        if (currentTitle.kind === 'Series' && Number.isFinite(s) && s > 0 && s !== currentTitle.season) {
          return false;
        }
        return true;
      };

      if (
        (event.origin === 'https://www.vidy.st' || event.origin === 'https://vidy.st') &&
        effectiveSource === 'vidy'
      ) {
        const data =
          msg.type === 'PLAYER_EVENT' && msg.data && typeof msg.data === 'object'
            ? (msg.data as Record<string, any>)
            : msg.data && typeof msg.data === 'object'
              ? (msg.data as Record<string, any>)
              : msg;
        const eventName = String(data.event || msg.event || msg.type || '').toLowerCase();
        if (!['play', 'playing', 'pause', 'paused', 'seeked', 'timeupdate', 'progress', 'ended'].includes(eventName)) return;
        if (!isMatchingTelemetryTarget(data.season, data.episode)) return;
        const reportedTime = data.currentTime ?? data.timestamp ?? data.time ?? msg.currentTime ?? msg.time;
        const isPlaying = eventName !== 'pause' && eventName !== 'paused' && eventName !== 'ended';
        setPlaybackConfirmed(true);
        syncSubClock(reportedTime, isPlaying, true, eventName === 'timeupdate' || eventName === 'progress');
        onProgressTick(
          {
            season: data.season,
            episode: data.episode,
            currentTime: reportedTime,
            duration: data.duration ?? msg.duration,
          },
          eventName !== 'timeupdate' && eventName !== 'progress' && eventName !== 'play' && eventName !== 'playing'
        );
        if (eventName === 'ended') triggerEnded();
        return;
      }

      if (event.origin === 'https://vidrock.net' && effectiveSource === 'vidrock') {
        if (msg.type !== 'PLAYER_EVENT') return;
        const info = msg.data && typeof msg.data === 'object' ? msg.data : {};
        const status = String(info.event || '').toLowerCase();
        if (!['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(status)) return;
        if (!isMatchingTelemetryTarget(info.season, info.episode)) return;
        setPlaybackConfirmed(true);
        syncSubClock(info.currentTime, status !== 'pause' && status !== 'ended', true, status === 'timeupdate');
        onProgressTick(
          {
            season: info.season,
            episode: info.episode,
            currentTime: info.currentTime,
            duration: info.duration,
          },
          status !== 'timeupdate' && status !== 'play'
        );
        if (status === 'ended') triggerEnded();
        return;
      }

      if (event.origin === 'https://embed.vidrift.net' && effectiveSource === 'vidrift') {
        if (msg.type === 'vidrift:exit') {
          onBack();
          return;
        }
        if (!isMatchingTelemetryTarget(msg.season, msg.episode)) return;
        setPlaybackConfirmed(true);
        if (msg.type === 'vidrift:episode') {
          onProgressTick({ season: msg.season, episode: msg.episode }, true);
        } else if (
          msg.type === 'vidrift:progress' ||
          msg.type === 'vidrift:paused' ||
          msg.type === 'vidrift:ended'
        ) {
          syncSubClock(msg.currentTime, msg.type === 'vidrift:progress', true, msg.type === 'vidrift:progress');
          onProgressTick(msg, msg.type !== 'vidrift:progress');
        }
        if (msg.type === 'vidrift:ended') triggerEnded();
        return;
      }

      if (
        event.origin === 'https://vidsrc.sh' &&
        effectiveSource === 'vidsrc' &&
        ['Film', 'Series'].includes(currentTitle.kind) &&
        msg.type === 'PLAYER_EVENT'
      ) {
        const detail = msg.data || {};
        const info = detail.player_info || {};
        const expected = currentTitle.kind === 'Film' ? 'movie' : 'tv';
        if (String(info.tmdb || '') !== String(currentTitle.apiId) || info.mediaType !== expected) return;
        if (!isMatchingTelemetryTarget(info.season, info.episode)) return;
        const status = String(detail.player_status || '').toLowerCase();
        setPlaybackConfirmed(true);
        syncSubClock(
          detail.player_progress,
          status !== 'paused' && status !== 'ended' && status !== 'completed',
          true,
          status === 'playing'
        );
        onProgressTick(
          {
            season: info.season,
            episode: info.episode,
            currentTime: detail.player_progress,
            duration: detail.player_duration,
          },
          status !== 'playing'
        );
        if (status === 'ended' || status === 'completed') triggerEnded();
        return;
      }

      if (event.origin === 'https://vidlink.pro' && effectiveSource === 'vidlink') {
        const data =
          msg.type === 'PLAYER_EVENT' && msg.data && typeof msg.data === 'object'
            ? msg.data
            : msg.data && typeof msg.data === 'object'
              ? msg.data
              : msg;
        const eventName = String(data.event || msg.event || '').toLowerCase();
        if (eventName === 'nextepisode') {
          advanceToNextEpisode();
          return;
        }
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          if (!isMatchingTelemetryTarget(data.season, data.episode)) return;
          setPlaybackConfirmed(true);
          syncSubClock(data.currentTime, eventName !== 'pause' && eventName !== 'ended', true, eventName === 'timeupdate');
          onProgressTick(
            {
              season: data.season,
              episode: data.episode,
              currentTime: data.currentTime,
              duration: data.duration,
            },
            eventName !== 'timeupdate' && eventName !== 'play'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (
        event.origin === 'https://vidnest.fun' &&
        (effectiveSource === 'vidnest' || effectiveSource === 'animepahe')
      ) {
        const payload = event.data;
        if (!payload || typeof payload !== 'object' || payload.type !== 'PLAYER_EVENT') return;
        const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
        const eventName = String(data.event || '').toLowerCase();
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          if (!isMatchingTelemetryTarget(data.season, data.episode)) return;
          setPlaybackConfirmed(true);
          syncSubClock(data.currentTime, eventName !== 'pause' && eventName !== 'ended', true, eventName === 'timeupdate');
          onProgressTick(
            {
              season: data.season,
              episode: data.episode,
              currentTime: data.currentTime,
              duration: data.duration,
            },
            eventName !== 'timeupdate' && eventName !== 'play'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (
        ((event.origin === 'https://vidfast.pro' || event.origin === 'https://vidfast.vc') && effectiveSource === 'vidfast') ||
        (event.origin === 'https://player.vidzee.wtf' && effectiveSource === 'vidzee') ||
        (event.origin === 'https://vidsrc.su' && effectiveSource === 'vidsrcsu')
      ) {
        const data =
          msg.type === 'PLAYER_EVENT' && msg.data && typeof msg.data === 'object'
            ? (msg.data as Record<string, any>)
            : msg.data && typeof msg.data === 'object'
              ? (msg.data as Record<string, any>)
              : msg;
        const eventName = String(data.event || msg.event || '').toLowerCase();
        if (['play', 'playing', 'pause', 'paused', 'seeked', 'timeupdate', 'progress', 'ended'].includes(eventName)) {
          if (!isMatchingTelemetryTarget(data.season, data.episode)) return;
          const reportedTime = data.currentTime ?? data.time ?? msg.currentTime;
          const isPlaying = eventName !== 'pause' && eventName !== 'paused' && eventName !== 'ended';
          setPlaybackConfirmed(true);
          syncSubClock(reportedTime, isPlaying, true, eventName === 'timeupdate' || eventName === 'progress');
          onProgressTick(
            {
              season: data.season,
              episode: data.episode,
              currentTime: reportedTime,
              duration: data.duration ?? msg.duration,
            },
            eventName !== 'timeupdate' && eventName !== 'progress' && eventName !== 'play' && eventName !== 'playing'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (event.origin === 'https://vidprime.top' && effectiveSource === 'vidprime') {
        const payload = event.data;
        if (!payload || typeof payload !== 'object' || payload.source !== 'vidprime-player') return;
        const eventName = String(payload.event || '').toLowerCase();
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          setPlaybackConfirmed(true);
          syncSubClock(payload.currentTime, eventName !== 'pause' && eventName !== 'ended', true, eventName === 'timeupdate');
          onProgressTick(
            {
              currentTime: payload.currentTime,
              duration: payload.duration,
            },
            eventName !== 'timeupdate' && eventName !== 'play'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (event.origin === 'https://vidcloud.sbs' && effectiveSource === 'vidcloud') {
        const eventName = String(msg.event || '').toLowerCase();
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          setPlaybackConfirmed(true);
          syncSubClock(msg.currentTime, eventName !== 'pause' && eventName !== 'ended', true, eventName === 'timeupdate');
          onProgressTick(
            {
              currentTime: msg.currentTime,
              duration: msg.duration,
            },
            eventName !== 'timeupdate' && eventName !== 'play'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (event.origin === 'https://animeembed.com' && effectiveSource === 'animeembed') {
        if (msg.channel !== 'animeembed') return;
        const eventName = String(msg.event || '').toLowerCase();
        const data = msg.data && typeof msg.data === 'object' ? (msg.data as Record<string, any>) : {};
        if (['play', 'pause', 'progress', 'timeupdate', 'seeked', 'ended'].includes(eventName)) {
          setPlaybackConfirmed(true);
          syncSubClock(
            data.currentTime,
            eventName !== 'pause' && eventName !== 'ended',
            true,
            eventName === 'progress' || eventName === 'timeupdate'
          );
          onProgressTick(
            {
              currentTime: data.currentTime,
              duration: data.duration,
            },
            eventName !== 'progress' && eventName !== 'timeupdate' && eventName !== 'play'
          );
          if (eventName === 'ended') triggerEnded();
        }
        return;
      }

      if (event.origin === 'https://megavid.buzz' && effectiveSource === 'megavid') {
        if (msg.type === 'watching-log') {
          setPlaybackConfirmed(true);
          syncSubClock(msg.currentTime, true, true, true);
          onProgressTick(
            {
              currentTime: msg.currentTime,
              duration: msg.duration,
            },
            false
          );
          return;
        }
        if (msg.channel === 'kisskh' && String(msg.event || '').toLowerCase() === 'complete') {
          setPlaybackConfirmed(true);
          syncSubClock(undefined, false);
          triggerEnded();
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [
    effectiveSource,
    currentTitle.kind,
    currentTitle.apiId,
    currentTitle.anilistId,
    currentTitle.season,
    currentTitle.episode,
    onProgressTick,
    syncSubClock,
    triggerEnded,
    advanceToNextEpisode,
    onBack,
  ]);

  // Fullscreen sync
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Load seasons & episodes for Series / Anime
  useEffect(() => {
    if (isFilmMode) {
      setSeasons([]);
      setTmdbEpisodes([]);
      setAnimeEpisodeCount(0);
      setEpLoading(false);
      setEpError(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const load = async () => {
      setEpLoading(true);
      setEpError(false);
      try {
        if (currentTitle.kind === 'Anime') {
          const count = await fetchAnimeReleasedCount(
            currentTitle.anilistId,
            controller.signal,
            (!disabledServerSetRef.current.has('witanime') || !currentTitle.anilistId) &&
            currentTitle.witanimeSlug &&
            !isForeignArabicSlug(currentTitle.witanimeSlug)
              ? currentTitle.witanimeSlug
              : undefined
          );
          if (cancelled) return;
          setAnimeEpisodeCount(count);
          if (count > 0) {
            onUpdateTitleState((prev) => ({ ...prev, episodes: count }));
          }
        } else if (currentTitle.kind === 'Series') {
          const loadedSeasons = await fetchTMDBSeasons(currentTitle.apiId, controller.signal);
          if (cancelled) return;
          setSeasons(loadedSeasons);
          if (!loadedSeasons.length) {
            setEpError(true);
            setEpLoading(false);
            return;
          }
          const chosenSeason = loadedSeasons.some((s) => Number(s.season_number) === Number(currentTitle.season))
            ? Number(currentTitle.season)
            : Number(loadedSeasons[0].season_number);
          const eps = await fetchTMDBSeasonEpisodes(currentTitle.apiId, chosenSeason, controller.signal);
          if (cancelled) return;
          setTmdbEpisodes(eps);
          onUpdateTitleState((prev) => ({
            ...prev,
            season: chosenSeason,
            episodes: eps.length || prev.episodes,
            episode:
              eps.length === 0 || eps.some((e) => Number(e.episode_number) === Number(prev.episode))
                ? prev.episode
                : Number(eps[0].episode_number),
          }));
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) setEpError(true);
      } finally {
        if (!cancelled) setEpLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    currentTitle.title,
    currentTitle.kind,
    currentTitle.apiId,
    currentTitle.anilistId,
    currentTitle.witanimeSlug,
    currentTitle.season,
    isFilmMode,
    retryNonce,
  ]);

  // Enrich anime episode cards with real episode thumbnails, titles, and runtimes
  useEffect(() => {
    if (isFilmMode || currentTitle.kind !== 'Anime' || !/^\d+$/.test(String(currentTitle.anilistId || ''))) {
      setAnimeEpMeta({});
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    fetchAnimeEpisodeMetadata(currentTitle.anilistId, controller.signal)
      .then((meta) => {
        if (!cancelled) setAnimeEpMeta(meta);
      })
      .catch(() => {
        if (!cancelled) setAnimeEpMeta({});
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentTitle.kind, currentTitle.anilistId, isFilmMode]);

  const EP_CHUNK_SIZE = 50;
  const totalEps = currentTitle.kind === 'Anime' ? animeEpisodeCount : tmdbEpisodes.length;
  const rawList = useMemo(
    () =>
      currentTitle.kind === 'Anime'
        ? Array.from({ length: totalEps }, (_, i) => i + 1)
        : tmdbEpisodes,
    [currentTitle.kind, totalEps, tmdbEpisodes]
  );
  const episodeNumbers = useMemo(
    () =>
      rawList.map((entry) =>
        currentTitle.kind === 'Anime' ? Number(entry) : Number((entry as TMDBEpisode).episode_number)
      ),
    [rawList, currentTitle.kind]
  );
  const minEpNum = episodeNumbers.length ? Math.min(...episodeNumbers) : 1;
  const maxEpNum = episodeNumbers.length ? Math.max(...episodeNumbers) : totalEps;
  const activeEpIndex = useMemo(() => {
    const idx = episodeNumbers.findIndex((n) => n === Number(currentTitle.episode));
    return idx >= 0 ? idx : 0;
  }, [episodeNumbers, currentTitle.episode]);

  const useChunks = totalEps > 60;
  const chunkCount = useChunks ? Math.ceil(totalEps / EP_CHUNK_SIZE) : 1;
  const chunkOptions = useMemo(() => {
    if (!useChunks) return [];
    return Array.from({ length: chunkCount }, (_, idx) => {
      const startIdx = idx * EP_CHUNK_SIZE;
      const endIdx = Math.min(totalEps - 1, startIdx + EP_CHUNK_SIZE - 1);
      const startEp = episodeNumbers[startIdx] ?? startIdx + 1;
      const endEp = episodeNumbers[endIdx] ?? endIdx + 1;
      return { idx, label: `Ep ${startEp}–${endEp}` };
    });
  }, [useChunks, chunkCount, totalEps, episodeNumbers]);

  useEffect(() => {
    if (!useChunks) {
      setActiveEpChunk(0);
      return;
    }
    setActiveEpChunk(Math.floor(activeEpIndex / EP_CHUNK_SIZE));
  }, [useChunks, activeEpIndex, currentTitle.season, currentTitle.title]);

  const safeChunk = useChunks ? Math.max(0, Math.min(chunkCount - 1, activeEpChunk)) : 0;
  const effectiveLimit = Math.max(epLimit, activeEpIndex + 1, 24);
  const visibleLimit = Math.min(effectiveLimit, totalEps);
  const sliced = useChunks
    ? rawList.slice(safeChunk * EP_CHUNK_SIZE, (safeChunk + 1) * EP_CHUNK_SIZE)
    : rawList.slice(0, visibleLimit);
  const displayList = epOrder === -1 ? [...sliced].reverse() : sliced;

  const watchIdentity = episodeWatchIdentity(currentTitle);
  const watchedSet = watchedMap[watchIdentity] || {};

  const episodeLabel =
    currentTitle.kind === 'Series'
      ? `Season ${currentTitle.season} · Episode ${currentTitle.episode}`
      : isFilmMode
        ? 'Feature film'
        : `Episode ${currentTitle.episode}`;

  const offlineDownloads = useOfflineDownloads();
  const yoruDownloads = useYoruDownloads();
  const currentOfflineId = useMemo(
    () => buildOfflineDownloadId(watchIdentity, currentTitle.season, currentTitle.episode),
    [watchIdentity, currentTitle.season, currentTitle.episode]
  );
  const currentYoruId = useMemo(
    () => buildYoruVideoId(watchIdentity, currentTitle.season, currentTitle.episode),
    [watchIdentity, currentTitle.season, currentTitle.episode]
  );
  const currentOfflineRecord = useMemo(
    () => offlineDownloads.find((r) => r.id === currentOfflineId),
    [offlineDownloads, currentOfflineId]
  );
  const currentYoruRecord = useMemo(
    () => yoruDownloads.find((r) => r.id === currentYoruId),
    [yoruDownloads, currentYoruId]
  );

  const currentOfflineRecordRef = useRef(currentOfflineRecord);
  currentOfflineRecordRef.current = currentOfflineRecord;
  const currentOfflineRecordId = currentOfflineRecord?.id || '';
  const currentOfflineRecordStatus = currentOfflineRecord?.status || '';
  const currentOfflineRecordCompletedAt = currentOfflineRecord?.completedAt || 0;
  const currentYoruRecordRef = useRef(currentYoruRecord);
  currentYoruRecordRef.current = currentYoruRecord;
  const currentYoruStatus = currentYoruRecord?.status || '';
  const currentYoruCompletedAt = currentYoruRecord?.completedAt || 0;

  useEffect(() => {
    setOfflineForceOnline(false);
  }, [currentOfflineId, currentYoruId, currentTitle.preferOffline]);

  useEffect(() => {
    let cancelled = false;
    let activeCleanup: (() => void) | null = null;
    const yoruRec = currentYoruRecordRef.current;
    const record = currentOfflineRecordRef.current;
    if (!currentTitle.preferOffline || offlineForceOnline) {
      setOfflinePlaybackError('');
      setOfflinePlaybackResource(null);
      return;
    }

    // Prefer verified YORU-ENC offline copy first (Service Worker HTTP 206 / HLS / DASH)
    if (yoruRec && currentYoruStatus === 'completed') {
      setOfflinePlaybackError('');
      void createYoruPlaybackHandle(yoruRec.id)
        .then((handle) => {
          if (cancelled) {
            handle.revoke();
            return;
          }
          activeCleanup = handle.revoke;
          setOfflinePlaybackResource({
            url: handle.url,
            streamFormat: handle.streamFormat,
            encrypted: true,
            attachToVideo: handle.attachToVideo,
            revoke: handle.revoke,
          });
        })
        .catch((err: any) => {
          if (!cancelled) {
            setOfflinePlaybackResource(null);
            setOfflinePlaybackError(
              err?.message || 'Could not unlock YORU-ENC offline video. Please retry.'
            );
          }
        });
      return () => {
        cancelled = true;
        activeCleanup?.();
      };
    }

    // Legacy vault fallback so existing saved user downloads continue playing
    if (!record || currentOfflineRecordStatus !== 'completed') {
      setOfflinePlaybackResource(null);
      if (currentYoruStatus === 'failed') {
        setOfflinePlaybackError(
          yoruRec?.error || 'Offline download failed. Please retry or re-download.'
        );
      } else if (currentYoruStatus === 'paused') {
        setOfflinePlaybackError('This offline download is paused. Resume it to watch offline.');
      } else if (currentOfflineRecordStatus === 'failed') {
        setOfflinePlaybackError(
          record?.error || 'Offline download failed. Please retry or re-download.'
        );
      } else if (currentOfflineRecordStatus === 'paused') {
        setOfflinePlaybackError('This offline download is paused. Resume it to watch offline.');
      } else {
        setOfflinePlaybackError('');
      }
      return;
    }
    setOfflinePlaybackError('');
    void loadOfflinePlaybackResource(record)
      .then((res) => {
        if (cancelled) {
          res?.revoke?.();
          return;
        }
        if (!res) {
          setOfflinePlaybackResource(null);
          setOfflinePlaybackError('Offline video could not be loaded. Please re-download.');
          return;
        }
        activeCleanup = res.revoke || null;
        setOfflinePlaybackResource(res);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setOfflinePlaybackResource(null);
          setOfflinePlaybackError(
            err?.message || 'Offline video could not be decrypted or played. Please re-download.'
          );
        }
      });
    return () => {
      cancelled = true;
      activeCleanup?.();
    };
  }, [
    currentTitle.preferOffline,
    offlineForceOnline,
    currentYoruId,
    currentYoruStatus,
    currentYoruCompletedAt,
    currentOfflineRecordId,
    currentOfflineRecordStatus,
    currentOfflineRecordCompletedAt,
    offlineRetryNonce,
  ]);

  useEffect(() => {
    return () => {
      mp4AbortRef.current?.abort();
    };
  }, [titleIdentity, currentTitle.season, currentTitle.episode]);

  const resolveDownloadableTarget = useCallback(
    async (
      preferMp4 = false
    ): Promise<{
      url: string;
      downloadProxyUrl?: string;
      quality: string;
      label: string;
    } | null> => {
      const rankQuality = (q?: string) => {
        const up = String(q || '').toUpperCase();
        if (up.includes('4K')) return 4;
        if (up.includes('FHD') || up.includes('1080')) return 3;
        if (up.includes('HD') || up.includes('720')) return 2;
        return 1;
      };

      // 1. Currently playing direct video
      if (effectiveInfo.mediaType === 'video' && effectiveInfo.url) {
        if (!preferMp4 || !/fmt=hls|\.m3u8/i.test(effectiveInfo.url)) {
          return {
            url: effectiveInfo.url,
            quality: effectiveInfo.label,
            label: effectiveInfo.label,
          };
        }
      }

      // 2. Ready direct video mirrors already fetched in memory
      const readyDirects = [...arabicMirrors, ...witanimeMirrors]
        .filter((m) => m.mediaType === 'video' && Boolean(m.url))
        .sort((a, b) => {
          if (preferMp4) {
            const aMp4 = /fmt=mp4|\.mp4/i.test(a.url || '') ? 1 : 0;
            const bMp4 = /fmt=mp4|\.mp4/i.test(b.url || '') ? 1 : 0;
            if (bMp4 !== aMp4) return bMp4 - aMp4;
          }
          return rankQuality(b.quality) - rankQuality(a.quality);
        });
      if (readyDirects[0]?.url) {
        return {
          url: readyDirects[0].url,
          quality: readyDirects[0].quality || 'HD',
          label: readyDirects[0].label || 'Direct Stream',
        };
      }

      // 3. Fallback when watching via an iframe embed: query Arabic & Direct endpoints on-demand
      setResolvingDownload(true);
      try {
        const titleCandidates = Array.from(
          new Set(
            [currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
              .map((t) => String(t || '').trim())
              .filter(Boolean)
          )
        );
        const arRes = await fetchArabicAnimeSources({
          slug: currentTitle.witanimeSlug,
          title: currentTitle.title,
          titles: titleCandidates,
          kind: currentTitle.kind,
          format: currentTitle.format,
          season: currentTitle.season,
          episode: currentTitle.episode,
          year: currentTitle.year,
        }).catch(() => null);

        if (arRes?.available) {
          const arDirects = [
            ...(arRes.sources || []),
            ...(arRes.mirrors || []),
          ].filter((s) => s.mediaType === 'video' && Boolean(s.url));
          arDirects.sort((a, b) => {
            if (preferMp4) {
              const aMp4 = /fmt=mp4|\.mp4/i.test(a.url || '') ? 1 : 0;
              const bMp4 = /fmt=mp4|\.mp4/i.test(b.url || '') ? 1 : 0;
              if (bMp4 !== aMp4) return bMp4 - aMp4;
            }
            return rankQuality(b.quality) - rankQuality(a.quality);
          });
          if (arDirects[0]?.url) {
            return {
              url: arDirects[0].url,
              quality: arDirects[0].quality || 'HD',
              label: arDirects[0].label || 'Arabic Direct',
            };
          }
        }

        const directRes = await fetchDirectStreams({
          kind: currentTitle.kind,
          tmdbId: currentTitle.kind === 'Anime' ? currentTitle.tmdbId : currentTitle.apiId,
          tmdbMediaType: currentTitle.tmdbMediaType,
          tmdbSeason: currentTitle.tmdbSeason,
          tmdbEpisodeOffset: currentTitle.tmdbEpisodeOffset,
          malId: currentTitle.malId,
          title: currentTitle.title,
          titles: titleCandidates,
          format: currentTitle.format,
          season: currentTitle.season,
          episode: currentTitle.episode,
          track: audioTrack,
        }).catch(() => null);

        if (directRes?.available && directRes.sources.length > 0) {
          const sorted = [...directRes.sources].sort((a, b) => {
            if (preferMp4) {
              const aMp4 = a.mediaType === 'mp4' ? 1 : 0;
              const bMp4 = b.mediaType === 'mp4' ? 1 : 0;
              if (bMp4 !== aMp4) return bMp4 - aMp4;
            }
            return rankQuality(b.quality) - rankQuality(a.quality);
          });
          const pick = sorted[0];
          return {
            url: pick.proxiedUrl || pick.url,
            downloadProxyUrl: pick.downloadProxyUrl,
            quality: pick.quality || 'HD',
            label: pick.label || pick.providerLabel,
          };
        }
        return null;
      } finally {
        setResolvingDownload(false);
      }
    },
    [
      effectiveInfo.mediaType,
      effectiveInfo.url,
      effectiveInfo.label,
      arabicMirrors,
      witanimeMirrors,
      currentTitle,
      audioTrack,
    ]
  );

  const handleStartMp4Download = useCallback(
    async (
      preferredServer?: OfflineDownloadServer,
      preferredOption?: OfflineQualityOption
    ) => {
      if (mp4Downloading) {
        mp4AbortRef.current?.abort();
        setMp4Downloading(false);
        onShowToast('MP4 download cancelled');
        return;
      }

      const filename = buildEpisodeDownloadFilename({
        title: currentTitle.title,
        kind: currentTitle.kind,
        season: currentTitle.season,
        episode: currentTitle.episode,
      });

      const isOfflineCompleted = currentOfflineRecord?.status === 'completed';

      // Build ordered candidate list: selected working server first, then remaining working mirrors, then fallback discovery
      type Mp4AttemptTarget = {
        id: string;
        url: string;
        downloadProxyUrl?: string;
        quality: string;
        label: string;
        offlineId?: string;
      };
      const attempts: Mp4AttemptTarget[] = [];

      if (isOfflineCompleted) {
        attempts.push({
          id: 'offline-vault',
          url: '',
          quality: currentOfflineRecord.quality,
          label: 'Offline Copy',
          offlineId: currentOfflineId,
        });
      } else {
        if (preferredServer?.streamUrl) {
          attempts.push({
            id: preferredServer.id,
            url: preferredOption?.streamUrl || preferredServer.streamUrl,
            downloadProxyUrl: preferredServer.downloadProxyUrl,
            quality: preferredOption?.label || preferredServer.qualityHint || 'HD',
            label: preferredServer.label,
          });
        }
        const extraReady = downloadServersRef.current.filter(
          (s) => s.status === 'ready' && s.id !== preferredServer?.id && s.streamUrl
        );
        for (const s of extraReady) {
          attempts.push({
            id: s.id,
            url: s.options[0]?.streamUrl || s.streamUrl,
            downloadProxyUrl: s.downloadProxyUrl,
            quality: s.options[0]?.label || s.qualityHint || 'HD',
            label: s.label,
          });
        }
        if (!attempts.length) {
          const fallbackTarget = await resolveDownloadableTarget(true);
          if (fallbackTarget) {
            attempts.push({
              id: 'resolved-fallback',
              url: fallbackTarget.url,
              downloadProxyUrl: fallbackTarget.downloadProxyUrl,
              quality: fallbackTarget.quality,
              label: fallbackTarget.label,
            });
          }
        }
      }

      if (!attempts.length) {
        onShowToast('No direct MP4/HLS download stream found for this title — try Arabic server first.');
        return;
      }

      const ctrl = new AbortController();
      mp4AbortRef.current = ctrl;
      setMp4Downloading(true);
      setMp4ProgressPercent(1);

      let lastErr: any = null;
      for (let i = 0; i < attempts.length; i++) {
        const target = attempts[i];
        onShowToast(
          i === 0
            ? `Preparing .MP4 via ${target.label} (${target.quality || 'HD'})…`
            : `Switching MP4 download to ${target.label}…`
        );
        try {
          await exportStreamAsMp4({
            streamUrl: target.url,
            downloadProxyUrl: target.downloadProxyUrl,
            filename,
            preferredTrack: audioTrack,
            offlineId: target.offlineId,
            signal: ctrl.signal,
            onProgress: (pct) => setMp4ProgressPercent(pct),
          });
          setMp4Downloading(false);
          setMp4ProgressPercent(100);
          onShowToast(`Saved ${filename}`);
          return;
        } catch (err: any) {
          if (err?.name === 'AbortError' || ctrl.signal.aborted) {
            setMp4Downloading(false);
            return;
          }
          lastErr = err;
          if (!isRetryableMirrorError(err) || i === attempts.length - 1) {
            break;
          }
        }
      }

      setMp4Downloading(false);
      onShowToast(lastErr?.message || 'Could not export MP4.');
    },
    [
      mp4Downloading,
      currentTitle,
      currentOfflineRecord,
      currentOfflineId,
      resolveDownloadableTarget,
      audioTrack,
      onShowToast,
    ]
  );

  const handleConfirmOfflineDownload = useCallback(
    async (option: OfflineQualityOption, serverId?: string) => {
      setDownloadModalOpen(false);
      setDownloadPanelOpen(false);

      const triedIds = new Set<string>();
      const startServer = serverId
        ? downloadServersRef.current.find((s) => s.id === serverId)
        : downloadServersRef.current.find((s) => s.streamUrl === option.streamUrl);

      let currentAttempt: { server?: OfflineDownloadServer; opt: OfflineQualityOption } | null = {
        server: startServer,
        opt: option,
      };
      const preferredHeight = option.height || 0;
      let lastError: any = null;
      let attemptNumber = 0;

      while (currentAttempt) {
        attemptNumber++;
        const { server, opt } = currentAttempt;
        if (server) triedIds.add(server.id);

        onShowToast(
          attemptNumber === 1
            ? `Saving ${opt.label} via ${opt.sourceLabel}…`
            : `Trying next working mirror: ${opt.sourceLabel} (${opt.label})…`
        );

        try {
          const proxiedTarget = buildProxiedMediaUrl(opt.selectedVariantUrl || opt.streamUrl) || opt.streamUrl;
          await yoruDownloadManager.enqueue({
            watchIdentity,
            title: currentTitle.title,
            kind: currentTitle.kind,
            format: currentTitle.format,
            season: currentTitle.season,
            episode: currentTitle.episode,
            episodeLabel,
            poster: currentTitle.poster,
            year: currentTitle.year,
            genres: currentTitle.genres,
            sourceUrl: proxiedTarget,
            preferredTrack: audioTrack,
            quality: opt.label,
            preferredHeight: opt.height || undefined,
            selectedVariantUrl: opt.selectedVariantUrl
              ? buildProxiedMediaUrl(opt.selectedVariantUrl) || opt.selectedVariantUrl
              : undefined,
            sourceLabel: opt.sourceLabel,
            durationSeconds: currentTitle.durationSeconds,
            inlineSubtitleVtt: arCues.length
              ? `WEBVTT\n\n${buildSrtFromCues(arCues).replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`
              : undefined,
            subtitleLanguage: 'ar',
            subtitleLabel: 'Arabic',
            resolveSourceUrl: async () => {
              const refreshed = await resolveDownloadableTarget(false);
              if (!refreshed?.url) return null;
              return {
                url: buildProxiedMediaUrl(refreshed.url) || refreshed.url,
                sourceLabel: refreshed.label,
              };
            },
          });
          onShowToast(`Queued ${currentTitle.title} (${opt.label}) in YORU-ENC offline downloads`);
          return;
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
          lastError = err;
          const msg = String(err?.message || 'Download failed.');
          const statusMatch = msg.match(/\b(401|403|404|410|429|5\d\d)\b/);
          const code = statusMatch ? Number(statusMatch[1]) : undefined;

          if (server) {
            const classified = code
              ? classifyProbeHttpStatus(code)
              : { status: 'error' as const, reason: msg.slice(0, 40) };
            setDownloadServers((prev) =>
              prev.map((s) =>
                s.id === server.id
                  ? {
                      ...s,
                      status: classified.status,
                      statusCode: code,
                      reason: classified.reason,
                    }
                  : s
              )
            );
          }

          if (!isRetryableMirrorError(err)) {
            break;
          }

          // Automatically fail over to the next ready working mirror
          const nextServer = pickNextWorkingMirror(downloadServersRef.current, triedIds);
          if (!nextServer || !nextServer.options.length) {
            break;
          }

          const matchingOpt =
            (preferredHeight > 0
              ? nextServer.options.find((o) => o.height === preferredHeight) ||
                nextServer.options.find((o) => o.height > 0 && o.height < preferredHeight)
              : undefined) || nextServer.options[0];

          onShowToast(
            `${opt.sourceLabel} failed${code ? ` (${code})` : ''} — switching to ${nextServer.label}…`
          );
          currentAttempt = { server: nextServer, opt: matchingOpt };
        }
      }

      // All attempted mirrors failed — reopen modal so user can review badges, re-check, or export MP4
      const failMsg = lastError?.message || 'All working mirrors failed to save offline.';
      setDownloadQualityError(failMsg);
      setDownloadModalOpen(true);
      onShowToast(failMsg);
    },
    [watchIdentity, currentTitle, episodeLabel, audioTrack, arCues, onShowToast]
  );

  const handleOpenOfflineQualityPicker = useCallback(async () => {
    if (currentOfflineRecord?.status === 'downloading') {
      void cancelOfflineDownload(currentOfflineId);
      onShowToast('Offline download cancelled');
      return;
    }
    if (currentOfflineRecord?.status === 'paused' && currentOfflineRecord.streamUrl) {
      void resumeOfflineDownload(currentOfflineId).catch((err: any) => {
        if (err?.name !== 'AbortError') {
          onShowToast(err?.message || 'Could not resume offline download.');
        }
      });
      onShowToast(`Resuming ${currentTitle.title}`);
      return;
    }

    downloadProbeAbortRef.current?.abort();
    const ctrl = new AbortController();
    downloadProbeAbortRef.current = ctrl;
    downloadManualServerPickRef.current = false;

    setDownloadModalOpen(true);
    setDownloadQualityLoading(true);
    setDownloadQualityError('');
    setDownloadQualityOptions([]);
    setDownloadServers([]);
    setDownloadSelectedServerId('');
    setDownloadExternalLinks([]);

    const DOWNLOADABLE_HOST_ORDER = [
      'mail',
      'mp4upload',
      'lulustream',
      'vidmoly',
      'sendvid',
      'mixdrop',
      'uqload',
      'videa',
      'ok',
    ];
    const getDownloadableHostRank = (mirror: WitAnimeMirrorOption): number => {
      const key = `${mirror.id || ''} ${mirror.label || ''}`.toLowerCase();
      for (let i = 0; i < DOWNLOADABLE_HOST_ORDER.length; i++) {
        if (key.includes(DOWNLOADABLE_HOST_ORDER[i])) return i;
      }
      return -1;
    };

    const collectedExternal: ExternalDownloadLink[] = [];
    const seenExternalUrls = new Set<string>();
    const pushExternalLinks = (
      links: Array<{ id?: string; label?: string; url?: string; quality?: string; serverName?: string }>,
      defaultServer: string
    ) => {
      for (const item of links) {
        const u = String(item?.url || '').trim();
        if (!u || seenExternalUrls.has(u)) continue;
        try {
          if (new URL(u).protocol !== 'https:') continue;
        } catch {
          continue;
        }
        seenExternalUrls.add(u);
        collectedExternal.push({
          id: item.id,
          label: item.label || defaultServer,
          url: u,
          quality: item.quality,
          serverName: item.serverName || defaultServer,
        });
      }
    };

    pushExternalLinks(witanimeDownloads, 'WitAnime');
    pushExternalLinks(arabicDownloads, 'Arabic');

    const seenServerUrls = new Set<string>();
    const allDiscoveredServers: OfflineDownloadServer[] = [];
    const registerServer = (entry: {
      id: string;
      label: string;
      streamUrl: string;
      downloadProxyUrl?: string;
      qualityHint?: string;
      group: OfflineDownloadServer['group'];
    }): OfflineDownloadServer | null => {
      const url = String(entry.streamUrl || '').trim();
      if (!url || seenServerUrls.has(url)) return null;
      seenServerUrls.add(url);
      const isHls = isHlsStreamUrl(url) || /\/api\/media\/proxy\?.*m3u8/i.test(url);
      const server: OfflineDownloadServer = {
        id: entry.id,
        label: entry.label,
        streamUrl: url,
        downloadProxyUrl: entry.downloadProxyUrl,
        qualityHint: entry.qualityHint,
        group: entry.group,
        isHls,
        status: 'checking',
        options: [],
      };
      allDiscoveredServers.push(server);
      return server;
    };

    const probeDeps = {
      fetchWithFallback: fetchStreamWithFallback,
      parseHlsQualities: parseHlsQualitiesFromManifest,
    };

    const applyProbeUpdate = (serverId: string, patch: Partial<OfflineDownloadServer>) => {
      if (ctrl.signal.aborted) return;
      setDownloadServers((prev) => {
        const updated = prev.map((s) => (s.id === serverId ? { ...s, ...patch } : s));
        // Auto-select the first working server if user hasn't manually picked one
        if (patch.status === 'ready' && !downloadManualServerPickRef.current) {
          setDownloadSelectedServerId((curr) => {
            const currObj = updated.find((s) => s.id === curr);
            if (currObj && currObj.status === 'ready') return curr;
            return serverId;
          });
        }
        return updated;
      });
    };

    const probeBatchInParallel = async (
      batch: OfflineDownloadServer[]
    ): Promise<OfflineQualityOption[]> => {
      if (!batch.length) return [];
      setDownloadServers((prev) => {
        const existingIds = new Set(prev.map((p) => p.id));
        const additions = batch.filter((b) => !existingIds.has(b.id));
        return additions.length ? [...prev, ...additions] : prev;
      });

      const collected: OfflineQualityOption[] = [];
      await Promise.all(
        batch.map(async (server) => {
          try {
            const result = await probeOfflineServerAvailability(server, probeDeps, {
              durationSeconds: currentTitle.durationSeconds,
              signal: ctrl.signal,
              timeoutMs: 7000,
            });
            if (ctrl.signal.aborted) return;
            applyProbeUpdate(server.id, {
              status: result.status,
              statusCode: result.statusCode,
              latencyMs: result.latencyMs,
              reason: result.reason,
              supportsRange: result.supportsRange,
              contentLength: result.contentLength,
              options: result.options,
            });
            if (result.status === 'ready' && result.options.length > 0) {
              collected.push(...result.options);
            }
          } catch (err: any) {
            if (ctrl.signal.aborted) return;
            applyProbeUpdate(server.id, {
              status: 'error',
              reason: err?.message ? String(err.message).slice(0, 48) : 'Unavailable',
              options: [],
            });
          }
        })
      );
      return collected;
    };

    try {
      // Seed initial known servers immediately so UI lists all mirrors while checking
      const phase1Batch: OfflineDownloadServer[] = [];
      const pushPhase1 = (s: OfflineDownloadServer | null) => {
        if (s) phase1Batch.push(s);
      };

      if (effectiveInfo.mediaType === 'video' && effectiveInfo.url) {
        const prefix =
          effectiveSource === 'witanime'
            ? 'WitAnime · '
            : effectiveSource === 'arabic'
              ? 'Arabic · '
              : '';
        pushPhase1(
          registerServer({
            id: `active:${effectiveSource}:${effectiveInfo.label || 'stream'}`,
            label: `${prefix}${effectiveInfo.label || 'Active Stream'}`,
            streamUrl: effectiveInfo.url,
            qualityHint: effectiveInfo.label,
            group: 'Active',
          })
        );
      }
      witanimeMirrors.forEach((m, idx) => {
        if (m.mediaType === 'video' && m.url) {
          pushPhase1(
            registerServer({
              id: `wit:${m.id || idx}`,
              label: `WitAnime · ${m.label || 'Mirror'}`,
              streamUrl: m.url,
              qualityHint: m.quality,
              group: 'WitAnime',
            })
          );
        }
      });
      arabicMirrors.forEach((m, idx) => {
        if (m.mediaType === 'video' && m.url) {
          pushPhase1(
            registerServer({
              id: `ar:${m.id || idx}`,
              label: `Arabic · ${m.label || 'Mirror'}`,
              streamUrl: m.url,
              qualityHint: m.quality,
              group: 'Arabic',
            })
          );
        }
      });

      const titleCandidates = Array.from(
        new Set(
          [currentTitle.title, ...(lockedTitleForUrlRef.current.altTitles || [])]
            .map((t) => String(t || '').trim())
            .filter(Boolean)
        )
      );

      // Start probing known servers immediately in parallel
      const phase1Promise = probeBatchInParallel(phase1Batch.slice(0, 8));

      // Also discover additional downloadable mirrors (WitAnime/Arabic/Direct) so user sees ALL working options
      const witSlug =
        witResolvedSlugRef.current ||
        (currentTitle.witanimeSlug && !isForeignArabicSlug(currentTitle.witanimeSlug)
          ? currentTitle.witanimeSlug
          : '');
      const arSlug =
        arabicResolvedSlugRef.current ||
        (currentTitle.witanimeSlug && /^(?:a4u|risto)--/i.test(currentTitle.witanimeSlug)
          ? currentTitle.witanimeSlug
          : '');

      const discoveryJobs: Array<Promise<OfflineDownloadServer[]>> = [];

      const lazyWit = witanimeMirrors
        .filter((m) => !m.url && getDownloadableHostRank(m) >= 0)
        .sort((a, b) => getDownloadableHostRank(a) - getDownloadableHostRank(b))
        .slice(0, 2);
      for (const m of lazyWit) {
        discoveryJobs.push(
          fetchWitAnimeSources({
            slug: witSlug,
            title: currentTitle.title,
            titles: titleCandidates,
            format: currentTitle.format,
            episode: currentTitle.episode,
            prefer: m.id,
            track: audioTrack,
          })
            .then((res) => {
              const found: OfflineDownloadServer[] = [];
              if (res?.downloads?.length) {
                pushExternalLinks(
                  res.downloads.map((d) => ({ ...d, serverName: 'WitAnime' })),
                  'WitAnime'
                );
              }
              if (res?.available) {
                for (const s of [...(res.sources || []), ...(res.mirrors || [])]) {
                  if (s.mediaType === 'video' && s.url) {
                    const reg = registerServer({
                      id: `wit-lazy:${s.id || s.label || found.length}`,
                      label: `WitAnime · ${s.label || 'Direct'}`,
                      streamUrl: s.url,
                      qualityHint: s.quality,
                      group: 'WitAnime',
                    });
                    if (reg) found.push(reg);
                  }
                }
              }
              return found;
            })
            .catch(() => [])
        );
      }

      const lazyAr = arabicMirrors
        .filter((m) => !m.url && getDownloadableHostRank(m) >= 0)
        .sort((a, b) => getDownloadableHostRank(a) - getDownloadableHostRank(b))
        .slice(0, 2);
      for (const m of lazyAr) {
        discoveryJobs.push(
          fetchArabicAnimeSources({
            slug: arSlug,
            title: currentTitle.title,
            titles: titleCandidates,
            kind: currentTitle.kind,
            format: currentTitle.format,
            season: currentTitle.season,
            episode: currentTitle.episode,
            year: currentTitle.year,
            prefer: m.id,
          })
            .then((res) => {
              const found: OfflineDownloadServer[] = [];
              if (res?.downloads?.length) {
                pushExternalLinks(
                  res.downloads.map((d) => ({ ...d, serverName: 'Arabic' })),
                  'Arabic'
                );
              }
              if (res?.available) {
                for (const s of [...(res.sources || []), ...(res.mirrors || [])]) {
                  if (s.mediaType === 'video' && s.url) {
                    const reg = registerServer({
                      id: `ar-lazy:${s.id || s.label || found.length}`,
                      label: `Arabic · ${s.label || 'Direct'}`,
                      streamUrl: s.url,
                      qualityHint: s.quality,
                      group: 'Arabic',
                    });
                    if (reg) found.push(reg);
                  }
                }
              }
              return found;
            })
            .catch(() => [])
        );
      }

      if (isAnimeTitle && witanimeMirrors.length === 0) {
        discoveryJobs.push(
          fetchWitAnimeSources({
            slug: witSlug,
            title: currentTitle.title,
            titles: titleCandidates,
            format: currentTitle.format,
            episode: currentTitle.episode,
            prefer: 'mail',
            track: audioTrack,
          })
            .then((res) => {
              const found: OfflineDownloadServer[] = [];
              if (res?.downloads?.length) {
                pushExternalLinks(
                  res.downloads.map((d) => ({ ...d, serverName: 'WitAnime' })),
                  'WitAnime'
                );
              }
              if (res?.available) {
                for (const s of [...(res.sources || []), ...(res.mirrors || [])]) {
                  if (s.mediaType === 'video' && s.url) {
                    const reg = registerServer({
                      id: `wit-disc:${s.id || s.label || found.length}`,
                      label: `WitAnime · ${s.label || 'Direct'}`,
                      streamUrl: s.url,
                      qualityHint: s.quality,
                      group: 'WitAnime',
                    });
                    if (reg) found.push(reg);
                  }
                }
              }
              return found;
            })
            .catch(() => [])
        );
      }

      // Direct backup stream discovery (works for Movies, Series, and Anime)
      discoveryJobs.push(
        fetchDirectStreams({
          kind: currentTitle.kind,
          tmdbId: currentTitle.kind === 'Anime' ? currentTitle.tmdbId : currentTitle.apiId,
          tmdbMediaType: currentTitle.tmdbMediaType,
          tmdbSeason: currentTitle.tmdbSeason,
          tmdbEpisodeOffset: currentTitle.tmdbEpisodeOffset,
          malId: currentTitle.malId,
          title: currentTitle.title,
          titles: titleCandidates,
          format: currentTitle.format,
          season: currentTitle.season,
          episode: currentTitle.episode,
          track: audioTrack,
        })
          .then((res) => {
            const found: OfflineDownloadServer[] = [];
            if (res?.available && Array.isArray(res.sources)) {
              for (let i = 0; i < res.sources.length; i++) {
                const s = res.sources[i];
                const reg = registerServer({
                  id: `direct:${s.provider || s.providerLabel || i}:${i}`,
                  label: s.label || s.providerLabel || 'Direct Stream',
                  streamUrl: s.proxiedUrl || s.url,
                  downloadProxyUrl: s.downloadProxyUrl,
                  qualityHint: s.quality,
                  group: 'Direct',
                });
                if (reg) found.push(reg);
              }
            }
            return found;
          })
          .catch(() => [])
      );

      // Probe phase 1 + discover extra mirrors simultaneously
      const [phase1Options, discoveredGroups] = await Promise.all([
        phase1Promise,
        Promise.all(discoveryJobs),
      ]);
      if (ctrl.signal.aborted) return;

      const phase2Batch = discoveredGroups.flat().slice(0, 8);
      const phase2Options = await probeBatchInParallel(phase2Batch);
      if (ctrl.signal.aborted) return;

      setDownloadExternalLinks(collectedExternal);

      const allOptions = [...phase1Options, ...phase2Options];
      const deduped: OfflineQualityOption[] = [];
      const seenKeys = new Set<string>();
      for (const opt of allOptions) {
        const key = `${opt.height || opt.label}:${opt.isHls ? 'hls' : 'mp4'}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        deduped.push(opt);
      }
      deduped.sort((a, b) => (b.height || b.bandwidth) - (a.height || a.bandwidth));
      setDownloadQualityOptions(deduped);

      // Ensure a default selected server is set even if zero servers succeeded
      setDownloadSelectedServerId((curr) => {
        if (curr) return curr;
        const firstReady = allDiscoveredServers.find((s) =>
          downloadServersRef.current.some((d) => d.id === s.id && d.status === 'ready')
        );
        return firstReady?.id || allDiscoveredServers[0]?.id || '';
      });

      if (!deduped.length) {
        const blockedAny = downloadServersRef.current.some((s) => s.status === 'blocked');
        setDownloadQualityError(
          collectedExternal.length > 0
            ? 'Direct in-app offline stream was unavailable for this episode. Use a direct Arabic link below or try another server.'
            : blockedAny
              ? 'All checked mirrors blocked offline downloads (403). Try Re-check or pick Download MP4.'
              : 'Could not reach any downloadable server for this title right now. Try Re-check.'
        );
      }
    } catch (err: any) {
      if (!ctrl.signal.aborted) {
        setDownloadQualityError(err?.message || 'Could not inspect available servers.');
      }
    } finally {
      if (!ctrl.signal.aborted) setDownloadQualityLoading(false);
    }
  }, [
    currentOfflineRecord,
    currentOfflineId,
    effectiveInfo,
    effectiveSource,
    isAnimeTitle,
    arabicMirrors,
    arabicDownloads,
    witanimeMirrors,
    witanimeDownloads,
    currentTitle,
    audioTrack,
    onShowToast,
  ]);

  const handleStartOfflineDownload = handleOpenOfflineQualityPicker;

  const handleDownloadArabicSrt = useCallback(() => {
    if (!arCues.length) {
      onShowToast('No Arabic subtitle track loaded yet.');
      return;
    }
    const base = buildEpisodeDownloadFilename({
      title: currentTitle.title,
      kind: currentTitle.kind,
      season: currentTitle.season,
      episode: currentTitle.episode,
    }).replace(/\.mp4$/i, '');
    const srtText = buildSrtFromCues(arCues);
    const blob = new Blob([srtText], { type: 'application/x-subrip;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}.ar.srt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    onShowToast(`Downloaded ${base}.ar.srt`);
  }, [arCues, currentTitle, onShowToast]);

  const handleSelectEpisode = (epNum: number) => {
    onUpdateTitleState((prev) => ({
      ...prev,
      episode: epNum,
      watchedSeconds: 0,
      durationSeconds: 0,
      resumePending: false,
    }));
    setEmbedded(true);
    onShowToast(`Episode ${epNum} selected.`);
  };

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(jumpInput);
    const foundIdx = episodeNumbers.indexOf(num);
    if (!Number.isInteger(num) || foundIdx < 0) {
      setJumpErr(true);
      setJumpMessage(totalEps ? `Enter ${minEpNum} to ${maxEpNum}.` : 'Episodes still loading.');
      return;
    }
    setJumpErr(false);
    setJumpMessage('');
    if (useChunks) {
      setActiveEpChunk(Math.floor(foundIdx / EP_CHUNK_SIZE));
    } else if (foundIdx + 1 > epLimit) {
      setEpLimit(Math.ceil((foundIdx + 1) / 24) * 24);
    }
    handleSelectEpisode(num);
    setJumpInput('');
  };

  const toggleFullscreen = useCallback(async () => {
    const stage = stageRef.current;
    if (!stage) return;
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (typeof stage.requestFullscreen === 'function') {
        await stage.requestFullscreen();
      } else {
        setPseudoFullscreen(true);
      }
    } catch {
      setPseudoFullscreen((prev) => !prev);
    }
  }, [pseudoFullscreen]);

  // Register hierarchical Back handler so Back/Esc steps cleanly through player menus, drawers, and fullscreen before exiting
  useEffect(() => {
    if (!onRegisterBackHandler) return;
    onRegisterBackHandler(() => {
      if (playerMenuBackRef.current?.()) {
        return true;
      }
      if (quickSwitchOpen) {
        setQuickSwitchOpen(false);
        return true;
      }
      if (episodeDrawerOpen) {
        setEpisodeDrawerOpen(false);
        return true;
      }
      if (arSubPanelOpen) {
        setArSubPanelOpen(false);
        return true;
      }
      if (downloadPanelOpen) {
        setDownloadPanelOpen(false);
        return true;
      }
      if (streamHelpOpen) {
        setStreamHelpOpen(false);
        return true;
      }
      if (pseudoFullscreen) {
        setPseudoFullscreen(false);
        return true;
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
        return true;
      }
      return false;
    });
    return () => onRegisterBackHandler(null);
  }, [
    onRegisterBackHandler,
    quickSwitchOpen,
    episodeDrawerOpen,
    arSubPanelOpen,
    downloadPanelOpen,
    streamHelpOpen,
    pseudoFullscreen,
  ]);

  useEffect(() => {
    if (quickSwitchOpen) {
      quickSwitchWasOpenRef.current = true;
      const raf = window.requestAnimationFrame(() => {
        quickSwitchCloseBtnRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (quickSwitchWasOpenRef.current) {
      quickSwitchWasOpenRef.current = false;
      const raf = window.requestAnimationFrame(() => {
        const surface = stageRef.current?.querySelector<HTMLElement>('[data-player-surface="true"]');
        (quickSwitchTriggerRef.current || surface || headerBackBtnRef.current)?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [quickSwitchOpen]);

  // Keep TV D-pad focus anchored cleanly on stage entry & when opening/closing the episode drawer
  useEffect(() => {
    if (!isTvMode) return;
    const raf = window.requestAnimationFrame(() => {
      const surface = stageRef.current?.querySelector<HTMLElement>('[data-player-surface="true"]');
      const target = surface || headerBackBtnRef.current;
      target?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isTvMode, titleIdentity]);

  useEffect(() => {
    if (episodeDrawerOpen) {
      episodeDrawerWasOpenRef.current = true;
      const raf = window.requestAnimationFrame(() => {
        const target = drawerActiveBtnRef.current || drawerCloseBtnRef.current;
        target?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (episodeDrawerWasOpenRef.current) {
      episodeDrawerWasOpenRef.current = false;
      const raf = window.requestAnimationFrame(() => {
        const surface = stageRef.current?.querySelector<HTMLElement>('[data-player-surface="true"]');
        const target =
          episodeDrawerTriggerRef.current ||
          surface ||
          headerBackBtnRef.current;
        target?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [episodeDrawerOpen]);

  // Keyboard shortcuts (N next ep, P prev ep, E episodes drawer, T theater, F fullscreen, S subtitles, R reload)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'escape' && quickSwitchOpen) {
        e.preventDefault();
        setQuickSwitchOpen(false);
      } else if (key === 'escape' && episodeDrawerOpen) {
        e.preventDefault();
        setEpisodeDrawerOpen(false);
      } else if (key === 'v') {
        e.preventDefault();
        setEpisodeDrawerOpen(false);
        setQuickSwitchTab('servers');
        setQuickSwitchOpen((prev) => !(prev && quickSwitchTab === 'servers'));
      } else if (key === 'c') {
        e.preventDefault();
        setEpisodeDrawerOpen(false);
        setQuickSwitchTab('subtitles');
        setQuickSwitchOpen((prev) => !(prev && quickSwitchTab === 'subtitles'));
      } else if (key === 'e' && !isFilmMode) {
        e.preventDefault();
        setQuickSwitchOpen(false);
        setEpisodeDrawerOpen((v) => !v);
      } else if (key === 'n' && nextTarget) {
        e.preventDefault();
        advanceToNextEpisode();
      } else if (key === 'p' && prevTarget) {
        e.preventDefault();
        goToEpisodeTarget(prevTarget.season, prevTarget.episode, prevTarget.label, false);
      } else if (key === 't') {
        e.preventDefault();
        setTheaterMode((v) => !v);
      } else if (key === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (key === 's') {
        e.preventDefault();
        setArSubEnabled((v) => {
          const next = !v;
          onShowToast(next ? 'Arabic subtitles ON' : 'Arabic subtitles OFF');
          return next;
        });
      } else if ((e.key === '[' || e.key === '{') && arSubEnabled && arCues.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        const next = Math.max(-600, Math.min(600, Number((arOffsetSec + step).toFixed(1))));
        updateArOffsetSec(next);
        onShowToast(
          Math.abs(next) < 0.05
            ? 'Subtitle sync: 0s'
            : next > 0
              ? `Subtitles ${next.toFixed(1)}s earlier`
              : `Subtitles ${Math.abs(next).toFixed(1)}s later`
        );
      } else if ((e.key === ']' || e.key === '}') && arSubEnabled && arCues.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        const next = Math.max(-600, Math.min(600, Number((arOffsetSec - step).toFixed(1))));
        updateArOffsetSec(next);
        onShowToast(
          Math.abs(next) < 0.05
            ? 'Subtitle sync: 0s'
            : next > 0
              ? `Subtitles ${next.toFixed(1)}s earlier`
              : `Subtitles ${Math.abs(next).toFixed(1)}s later`
        );
      } else if (e.key === '\\' && arSubEnabled && arCues.length > 0) {
        e.preventDefault();
        updateArOffsetSec(0);
        onShowToast('Subtitle sync reset to 0s');
      } else if (key === 'r' && effectiveInfo.url) {
        e.preventDefault();
        setStreamReloadKey((n) => n + 1);
        setEmbedded(true);
        onShowToast(`Reloading ${effectiveInfo.label}…`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    quickSwitchOpen,
    quickSwitchTab,
    episodeDrawerOpen,
    isFilmMode,
    nextTarget,
    prevTarget,
    advanceToNextEpisode,
    goToEpisodeTarget,
    toggleFullscreen,
    arSubEnabled,
    arCues.length,
    arOffsetSec,
    updateArOffsetSec,
    effectiveInfo.url,
    effectiveInfo.label,
    onShowToast,
  ]);

  const handleSelectAudioTrack = (track: AnimeAudioTrack) => {
    if (track === 'dub' && effectiveSource && !getPlayerSourceInfo(effectiveSource, lockedTitleForUrl, 'dub', sourceOpts).supportsDubToggle) {
      const dubFallback = enabledSources.find(
        (s) =>
          isSourceVisibleForKind(s, currentTitle.kind, lockedTitleForUrl) &&
          getPlayerSourceInfo(s, lockedTitleForUrl, 'dub', sourceOpts).supportsDubToggle
      );
      if (dubFallback) {
        setAudioTrack('dub');
        setActiveSource(dubFallback);
        onUpdateTitleState((prev) => ({ ...prev, sourceProvider: dubFallback }));
        const lbl = getPlayerSourceInfo(dubFallback, lockedTitleForUrl, 'dub', sourceOpts).label;
        onShowToast(`Switched to ${lbl} (Dub)`);
      } else {
        onShowToast('Dub-capable anime servers are currently unavailable.');
      }
      return;
    }
    setAudioTrack(track);
    onShowToast(track === 'dub' ? 'Switched audio to Dub' : 'Switched audio to Sub');
  };

  // Fetch AniSkip intro/outro segments when direct playback is active for Anime
  useEffect(() => {
    if (!isAnimeTitle || effectiveInfo.mediaType !== 'video' || !currentTitle.malId) {
      setSkipSegments([]);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    fetchSkipSegments(currentTitle.malId, currentTitle.episode, currentTitle.durationSeconds, controller.signal)
      .then((segs) => {
        if (!cancelled) setSkipSegments(segs);
      })
      .catch(() => {
        if (!cancelled) setSkipSegments([]);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isAnimeTitle, currentTitle.malId, currentTitle.episode, currentTitle.durationSeconds, effectiveInfo.mediaType]);

  const directQualityOptions: DirectQualityMirrorOption[] = useMemo(() => {
    const list =
      effectiveSource === 'arabic'
        ? arabicMirrors
        : effectiveSource === 'witanime'
          ? witanimeMirrors
          : [];
    const activeId =
      effectiveSource === 'arabic'
        ? arabicActiveMirrorId
        : effectiveSource === 'witanime'
          ? witanimeActiveMirrorId
          : '';
    return list
      .filter((m) => m.mediaType === 'video' && Boolean(m.url))
      .map((m) => ({
        id: m.id,
        label: m.label,
        quality: m.quality || 'HD',
        active: m.id === activeId,
        ready: Boolean(m.url),
      }));
  }, [effectiveSource, arabicMirrors, witanimeMirrors, arabicActiveMirrorId, witanimeActiveMirrorId]);

  const handleSelectDirectQualityMirror = useCallback(
    (mirrorId: string) => {
      if (effectiveSource === 'arabic') {
        const mirror = arabicMirrors.find((m) => m.id === mirrorId);
        if (mirror) handleSelectArabicMirror(mirror);
      } else if (effectiveSource === 'witanime') {
        const mirror = witanimeMirrors.find((m) => m.id === mirrorId);
        if (mirror) handleSelectWitAnimeMirror(mirror);
      }
    },
    [effectiveSource, arabicMirrors, witanimeMirrors, handleSelectArabicMirror, handleSelectWitAnimeMirror]
  );

  const handleDirectLoaded = useCallback(() => {
    setFrameLoaded(true);
    setPlaybackConfirmed(true);
    const loadMs = Math.max(50, Date.now() - activeLoadStartRef.current);
    if (effectiveSource) {
      recordServerSuccess(serverHealthKey(effectiveSource), loadMs);
      if (effectiveSource === 'witanime' && witanimeActiveMirrorId) {
        recordServerSuccess(mirrorHealthKey('witanime', witanimeActiveMirrorId), loadMs);
      } else if (effectiveSource === 'arabic' && arabicActiveMirrorId) {
        recordServerSuccess(mirrorHealthKey('arabic', arabicActiveMirrorId), loadMs);
      }
    }
  }, [effectiveSource, witanimeActiveMirrorId, arabicActiveMirrorId]);

  const handleDirectTimeSync = useCallback(
    (time: number, dur: number, playingState: boolean, isPeriodicTick: boolean) => {
      if (playingState || isPeriodicTick) {
        setPlaybackConfirmed(true);
      }
      syncSubClock(time, playingState, true, isPeriodicTick);
      onProgressTick(
        {
          season: currentTitle.season,
          episode: currentTitle.episode,
          currentTime: time,
          duration: dur,
        },
        !playingState && !isPeriodicTick
      );
    },
    [syncSubClock, onProgressTick, currentTitle.season, currentTitle.episode]
  );

  const handleDirectVideoError = useCallback(() => {
    if (offlinePlaybackResource?.url) {
      offlinePlaybackResource.revoke?.();
      setOfflinePlaybackResource(null);
      setOfflinePlaybackError(
        'Offline playback failed — the stored video may be incomplete or corrupted. Try re-downloading.'
      );
      return;
    }
    if (effectiveSource === 'witanime') {
      const failedId = witanimeActiveMirrorId;
      if (failedId) {
        recordServerFailure(mirrorHealthKey('witanime', failedId));
      }
      const nextUnavailable =
        failedId && !witanimeUnavailableIds.includes(failedId)
          ? [...witanimeUnavailableIds, failedId]
          : witanimeUnavailableIds;
      if (failedId && nextUnavailable !== witanimeUnavailableIds) {
        setWitanimeUnavailableIds(nextUnavailable);
      }
      const fallbackMirror = pickBestHealthyMirror(witanimeMirrors, 'witanime', nextUnavailable);
      if (fallbackMirror) {
        activeLoadStartRef.current = Date.now();
        onShowToastRef.current(`Skipped dead ${witanimeActiveMirror || 'mirror'} · Playing ${fallbackMirror.label}`);
        handleSelectWitAnimeMirror(fallbackMirror);
        return;
      }
      recordServerFailure(serverHealthKey('witanime'));
      if (nextAvailableServer) {
        onShowToastRef.current(`All WitAnime mirrors failed · Switching to ${nextAvailableServer.label}`);
        handleTryNextServer();
        return;
      }
    } else if (effectiveSource === 'arabic') {
      const failedId = arabicActiveMirrorId;
      const retrySig = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
      // Signed CDN URLs (MySeed / LuluStream) can expire after pause; re-mint once before failing over
      if (arabicTokenRetryKeyRef.current !== retrySig) {
        arabicTokenRetryKeyRef.current = retrySig;
        arabicForceRefreshRef.current = true;
        activeLoadStartRef.current = Date.now();
        setArabicRefreshNonce((n) => n + 1);
        onShowToastRef.current('Refreshing direct Arabic stream link…');
        return;
      }
      if (failedId) {
        recordServerFailure(mirrorHealthKey('arabic', failedId));
      }
      const nextUnavailable =
        failedId && !arabicUnavailableIds.includes(failedId)
          ? [...arabicUnavailableIds, failedId]
          : arabicUnavailableIds;
      if (failedId && nextUnavailable !== arabicUnavailableIds) {
        setArabicUnavailableIds(nextUnavailable);
      }
      const fallbackMirror = pickBestHealthyMirror(arabicMirrors, 'arabic', nextUnavailable);
      if (fallbackMirror) {
        activeLoadStartRef.current = Date.now();
        onShowToastRef.current(`Skipped dead ${arabicActiveMirror || 'mirror'} · Playing ${fallbackMirror.label}`);
        handleSelectArabicMirror(fallbackMirror);
        return;
      }
      recordServerFailure(serverHealthKey('arabic'));
      if (nextAvailableServer) {
        onShowToastRef.current(`All Arabic mirrors failed · Switching to ${nextAvailableServer.label}`);
        handleTryNextServer();
        return;
      }
    } else if (effectiveSource) {
      recordServerFailure(serverHealthKey(effectiveSource));
    }
    setShowStallHint(true);
  }, [
    effectiveSource,
    titleIdentity,
    currentTitle.season,
    currentTitle.episode,
    witanimeActiveMirrorId,
    witanimeActiveMirror,
    witanimeUnavailableIds,
    witanimeMirrors,
    handleSelectWitAnimeMirror,
    arabicActiveMirrorId,
    arabicActiveMirror,
    arabicUnavailableIds,
    arabicMirrors,
    handleSelectArabicMirror,
    nextAvailableServer,
    handleTryNextServer,
  ]);

  const trimmedMaintenanceNotice = maintenanceNotice.trim();

  const isAsyncLoadingState =
    !effectiveInfo.url &&
    Boolean(effectiveSource && isAsyncAnimeServerForKind(effectiveSource, currentTitle.kind, lockedTitleForUrl)) &&
    /loading|checking/i.test(effectiveSource === 'arabic' ? arabicError : witanimeError);

  const statusText = !effectiveInfo.url
    ? isAsyncLoadingState
      ? `Loading ${effectiveInfo.label}…`
      : arabicPreferredFallback
        ? `${effectiveInfo.reason} Switch to ${arabicPreferredFallback.label} or use Next server above.`
        : `${effectiveInfo.reason} Switch server or reload if playback stalls.`
    : effectiveInfo.mediaType === 'video'
      ? `${effectiveInfo.label} · Ad-free direct stream · Space play/pause · ←/→ seek · S subtitles · E episodes · F fullscreen.`
      : effectiveInfo.subtitleMode === 'arabic_auto'
        ? `${effectiveInfo.label} · Redirect shield on · Use an ad blocker if popups appear · Arabic subtitles requested · Shortcuts: E episodes, N next, P prev, T theater, F fullscreen, S subtitles, R reload.`
        : `${effectiveInfo.label} · Redirect shield on · Use an ad blocker if popups appear · Select Arabic in CC or use Arabic Sub overlay · Shortcuts: E episodes, N next, P prev, T theater, F fullscreen, S subtitles, R reload.`;

  const watchedCountInSeason = Object.keys(watchedSet).filter((k) =>
    currentTitle.kind === 'Anime'
      ? k.startsWith('1:') && watchedSet[k]
      : k.startsWith(`${currentTitle.season}:`) && watchedSet[k]
  ).length;

  return (
    <section
      className="mx-auto min-h-screen max-w-[1720px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-4 sm:py-5 xl:py-7 pb-14 xl:pb-20"
      aria-label="Watch title"
    >
      {/* Clean Theater Header */}
      <div
        data-tv-inert={episodeDrawerOpen ? 'true' : undefined}
        className="mb-4 xl:mb-5 flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4"
      >
        <div className="flex items-center gap-3 min-w-0 lg:max-w-[38vw] xl:max-w-[46vw]">
          <button
            ref={headerBackBtnRef}
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[44px] xl:min-h-[46px] shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-[#121216] px-3.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs xl:text-sm text-[#9e989a] tabular-nums">
              <span className="font-medium text-[#fb7185]">Now watching</span>
              <span aria-hidden="true" className="text-white/25">
                ·
              </span>
              <span className="truncate">{episodeLabel}</span>
            </div>
            <h1 className="font-display text-lg sm:text-xl xl:text-2xl font-bold text-white truncate">
              {currentTitle.title}
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap w-full sm:w-auto items-center justify-end gap-2 shrink-0">
          {prevTarget && (
            <button
              type="button"
              onClick={() => goToEpisodeTarget(prevTarget.season, prevTarget.episode, prevTarget.label, false)}
              title={`Play ${prevTarget.label}`}
              aria-label={`Previous episode ${prevTarget.label}`}
              className="inline-flex min-h-[44px] xl:min-h-[46px] min-w-[44px] items-center justify-center gap-1 rounded-xl border border-white/10 bg-[#121216] px-3 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-white/25 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline tabular-nums">{prevTarget.label}</span>
            </button>
          )}

          {nextTarget && (
            <button
              type="button"
              onClick={advanceToNextEpisode}
              title={`Play next: ${nextTarget.title}`}
              className="inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-1.5 rounded-xl border border-[#e11d48]/40 bg-[#e11d48]/12 px-3.5 text-xs xl:text-sm font-semibold text-white hover:bg-[#e11d48] hover:border-[#e11d48] transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className="tabular-nums">Next · {nextTarget.label}</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              const copied = await copyTextToClipboard(window.location.href);
              onShowToast(copied ? 'Watch link copied' : 'Copy link from your address bar');
            }}
            title="Copy shareable watch link"
            aria-label="Copy shareable watch link"
            className="inline-flex min-h-[44px] xl:min-h-[46px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#121216] px-3 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Share2 className="h-3.5 w-3.5 text-[#fb7185]" />
            <span className="hidden sm:inline">Share</span>
          </button>

          {!isFilmMode && (
            <button
              ref={episodeDrawerTriggerRef}
              type="button"
              aria-expanded={episodeDrawerOpen}
              onClick={() => setEpisodeDrawerOpen((v) => !v)}
              title="Open in-player episode & season switcher drawer (E)"
              className={`inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-1.5 rounded-xl border px-3 text-xs xl:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                episodeDrawerOpen
                  ? 'border-[#e11d48] bg-[#e11d48] text-white'
                  : 'border-white/10 bg-[#121216] text-[#e4dfe0] hover:border-[#e11d48]/70 hover:text-white'
              }`}
            >
              <ListVideo className="h-4 w-4" aria-hidden="true" />
              <span>Episodes</span>
            </button>
          )}

          <button
            type="button"
            aria-pressed={theaterMode}
            onClick={() => setTheaterMode((v) => !v)}
            title={theaterMode ? 'Restore side-by-side layout (T)' : 'Expand theater stage (T)'}
            className={`hidden lg:inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-1.5 rounded-xl border px-3 text-xs xl:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
              theaterMode
                ? 'border-[#e11d48]/60 bg-[#e11d48]/15 text-white'
                : 'border-white/10 bg-[#121216] text-[#d4ced0] hover:border-white/25 hover:text-white'
            }`}
          >
            <RectangleHorizontal className="h-4 w-4" />
            <span>{theaterMode ? 'Split view' : 'Theater'}</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            title="Fullscreen with external Arabic subtitles (F)"
            aria-label={isFullscreen || pseudoFullscreen ? 'Exit fullscreen' : 'Fullscreen with subtitles'}
            className={`inline-flex min-h-[44px] xl:min-h-[46px] items-center gap-1.5 rounded-xl border px-3 text-xs xl:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
              isFullscreen || pseudoFullscreen
                ? 'border-[#e11d48]/60 bg-[#e11d48]/15 text-white'
                : 'border-white/10 bg-[#121216] text-[#d4ced0] hover:border-white/25 hover:text-white'
            }`}
          >
            {isFullscreen || pseudoFullscreen ? (
              <Minimize2 className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{isFullscreen || pseudoFullscreen ? 'Exit full' : 'Fullscreen'}</span>
          </button>
        </div>
      </div>

      {trimmedMaintenanceNotice && (
        <div
          role="status"
          className="mb-4 flex items-center gap-2.5 rounded-xl border border-amber-400/35 bg-[#19150c] px-4 py-2.5 text-xs xl:text-sm text-amber-100"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <p className="min-w-0 leading-relaxed">{trimmedMaintenanceNotice}</p>
        </div>
      )}

      {/* Main Theater Workspace */}
      <div
        className={`grid grid-cols-1 gap-5 xl:gap-6 items-start ${
          theaterMode
            ? ''
            : 'lg:grid-cols-[minmax(0,1fr)_330px] xl:grid-cols-[minmax(0,1fr)_390px] 2xl:grid-cols-[minmax(0,1fr)_440px]'
        }`}
      >
        {/* Video Column */}
        <div className="min-w-0 flex flex-col">
          <div
            ref={stageRef}
            className={
              pseudoFullscreen
                ? 'fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-black grid place-items-center'
                : `relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.1] bg-[#040406] grid place-items-center shadow-[0_24px_70px_rgba(0,0,0,0.85)] ${
                    isTvMode && theaterMode ? 'max-w-[min(100%,calc(74vh*16/9))] mx-auto' : ''
                  }`
            }
          >
            {pseudoFullscreen && (
              <button
                type="button"
                onClick={() => setPseudoFullscreen(false)}
                aria-label="Exit fullscreen"
                className="absolute top-3 right-3 z-40 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/20 bg-black/92 px-3.5 text-xs font-semibold text-white hover:bg-black cursor-pointer"
              >
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
                <span>Exit</span>
              </button>
            )}

            {/* In-Stage Episode, Quick Switch & Fullscreen Top Action Bar (never opacity-0 so D-pad & 720p TV screens always see and reach it) */}
            {!episodeDrawerOpen &&
              !quickSwitchOpen &&
              (isTvMode || isFullscreen || pseudoFullscreen || !isFilmMode) && (
                <div className="absolute top-3 left-3 z-30 flex flex-wrap items-center gap-2">
                  {!isFilmMode && (!isTvMode || isFullscreen || pseudoFullscreen) && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickSwitchOpen(false);
                        setEpisodeDrawerOpen(true);
                      }}
                      title="Browse seasons & episodes without leaving playback (E)"
                      aria-label="Open episode and season drawer"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/20 bg-[#09090d]/92 px-3.5 text-xs font-semibold text-white opacity-90 hover:opacity-100 hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer"
                    >
                      <ListVideo className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                      <span className="tabular-nums">
                        {currentTitle.kind === 'Series'
                          ? `S${currentTitle.season} · E${currentTitle.episode}`
                          : `Ep ${currentTitle.episode}`}
                      </span>
                    </button>
                  )}

                  {(isTvMode || isFullscreen || pseudoFullscreen) && (
                    <>
                      <button
                        ref={quickSwitchTriggerRef}
                        type="button"
                        onClick={() => {
                          setEpisodeDrawerOpen(false);
                          setQuickSwitchTab('servers');
                          setQuickSwitchOpen(true);
                        }}
                        title="Quick switch server or mirror (V)"
                        aria-label="Quick switch streaming server"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/20 bg-[#09090d]/92 px-3.5 text-xs font-semibold text-white opacity-90 hover:opacity-100 hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer"
                      >
                        <Server className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                        <span>Servers</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEpisodeDrawerOpen(false);
                          setQuickSwitchTab('subtitles');
                          setQuickSwitchOpen(true);
                        }}
                        title="Quick switch Arabic subtitle track (C)"
                        aria-label="Quick switch subtitles"
                        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors cursor-pointer ${
                          arSubEnabled
                            ? 'border-[#e11d48]/70 bg-[#e11d48]/25 text-white hover:bg-[#e11d48]'
                            : 'border-white/20 bg-[#09090d]/92 text-white opacity-90 hover:opacity-100 hover:border-[#e11d48] hover:bg-[#e11d48]'
                        }`}
                      >
                        <Subtitles className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                        <span>{arSubEnabled ? 'Subs · ON' : 'Subs'}</span>
                      </button>
                    </>
                  )}

                  {isTvMode && (isFullscreen || pseudoFullscreen) && nextTarget && (
                    <button
                      type="button"
                      onClick={advanceToNextEpisode}
                      title={`Play next: ${nextTarget.title}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#e11d48]/50 bg-[#09090d]/92 px-3.5 text-xs font-semibold text-white hover:bg-[#e11d48] transition-colors cursor-pointer"
                    >
                      <span>Next · {nextTarget.label}</span>
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

            {/* Slide-Out In-Player Episode & Season Switcher Drawer */}
            {!isFilmMode && episodeDrawerOpen && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setEpisodeDrawerOpen(false)}
                  className="absolute inset-0 z-30 bg-black/65"
                />
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Episode and season switcher"
                  className="absolute inset-y-0 right-0 z-40 flex w-[min(92vw,370px)] flex-col border-l border-white/[0.12] bg-[#0b0b10] shadow-[-16px_0_48px_rgba(0,0,0,0.85)]"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#fb7185]">
                        Episode Switcher
                      </p>
                      <h3 className="truncate text-sm font-bold text-white">{currentTitle.title}</h3>
                    </div>
                    <button
                      ref={drawerCloseBtnRef}
                      type="button"
                      data-tv-initial="true"
                      onClick={() => setEpisodeDrawerOpen(false)}
                      aria-label="Close episode drawer"
                      className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-[#15151d] text-[#d4ced0] hover:border-white/30 hover:text-white cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {(seasons.length > 1 || (useChunks && chunkOptions.length > 1) || !isTvMode) && (
                  <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
                    {seasons.length > 1 && (
                      <select
                        aria-label="Switch season inside player"
                        value={currentTitle.season}
                        onChange={(e) => {
                          const nextSeason = Number(e.target.value);
                          setEpLimit(24);
                          setActiveEpChunk(0);
                          onUpdateTitleState((prev) => ({
                            ...prev,
                            season: nextSeason,
                            episode: 1,
                            watchedSeconds: 0,
                            durationSeconds: 0,
                            resumePending: false,
                          }));
                        }}
                        className="min-h-[42px] flex-1 min-w-[120px] rounded-lg border border-white/15 bg-[#171720] px-2.5 text-xs font-semibold text-white focus:border-[#e11d48]"
                      >
                        {seasons.map((s) => (
                          <option key={s.season_number} value={s.season_number}>
                            {s.name || `Season ${s.season_number}`}
                          </option>
                        ))}
                      </select>
                    )}

                    {useChunks && chunkOptions.length > 1 && (
                      <div className="relative flex-1 min-w-[116px]">
                        <select
                          aria-label="Select episode range in drawer"
                          value={safeChunk}
                          onChange={(e) => setActiveEpChunk(Number(e.target.value))}
                          className="min-h-[40px] w-full appearance-none rounded-lg border border-white/[0.1] bg-white/[0.04] pl-3 pr-8 text-xs font-semibold text-white tabular-nums transition-colors hover:bg-white/[0.07] focus:border-[#e11d48]/70 cursor-pointer"
                        >
                          {chunkOptions.map((c) => (
                            <option key={c.idx} value={c.idx} className="bg-[#14141c] text-white">
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9e989a]" />
                      </div>
                    )}

                    {!isTvMode && (
                      <form
                        onSubmit={handleJumpSubmit}
                        className="flex flex-1 min-w-[136px] items-center rounded-lg border border-white/[0.1] bg-white/[0.04] p-0.5 transition-colors focus-within:border-[#e11d48]/70 focus-within:bg-white/[0.06]"
                        noValidate
                      >
                        <input
                          type="number"
                          min={minEpNum}
                          max={Math.max(minEpNum, maxEpNum)}
                          value={jumpInput}
                          onChange={(e) => {
                            setJumpInput(e.target.value);
                            setJumpMessage('');
                            setJumpErr(false);
                          }}
                          placeholder={totalEps ? `Ep ${minEpNum}–${maxEpNum}` : 'Ep #'}
                          disabled={totalEps === 0}
                          aria-label="Jump to episode in drawer"
                          className="min-h-[34px] w-full min-w-0 bg-transparent px-2.5 text-xs text-white placeholder:text-[#7f797c] focus:outline-none disabled:opacity-45 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <button
                          type="submit"
                          disabled={totalEps === 0}
                          className="min-h-[34px] shrink-0 rounded-md bg-[#e11d48]/20 px-3 text-xs font-semibold text-[#fda4af] hover:bg-[#e11d48] hover:text-white disabled:opacity-45 transition-colors cursor-pointer"
                        >
                          Go
                        </button>
                      </form>
                    )}
                  </div>
                  )}

                  <div className="episode-scroll flex-1 overflow-y-auto p-3 space-y-1.5">
                    {epLoading ? (
                      <p className="p-3 text-xs text-[#9e989a]">Loading episodes…</p>
                    ) : totalEps === 0 ? (
                      <p className="p-3 text-xs text-[#9e989a]">No released episodes found.</p>
                    ) : (
                      displayList.map((entry) => {
                        const isAnime = currentTitle.kind === 'Anime';
                        const epNum = isAnime ? Number(entry) : Number((entry as TMDBEpisode).episode_number);
                        const epObj = isAnime ? null : (entry as TMDBEpisode);
                        const epMeta = isAnime ? animeEpMeta[epNum] : undefined;
                        const seasonNum = isAnime ? 1 : currentTitle.season;
                        const selected = epNum === Number(currentTitle.episode);
                        const isWatched = Boolean(watchedSet[episodeWatchEntryKey(seasonNum, epNum)]);
                        const still = isAnime
                          ? epMeta?.image || ''
                          : epObj?.still_path
                            ? `https://image.tmdb.org/t/p/w300${epObj.still_path}`
                            : '';
                        const displayTitle = isAnime
                          ? epMeta?.title || `Episode ${epNum}`
                          : epObj?.name || `Episode ${epNum}`;
                        const runtimeMin = isAnime ? epMeta?.runtime || 0 : Number((epObj as any)?.runtime) || 0;
                        const hasRealTitle = isAnime ? Boolean(epMeta?.title) : true;

                        return (
                          <button
                            key={`drawer-ep-${epNum}`}
                            ref={selected ? drawerActiveBtnRef : null}
                            type="button"
                            title={epMeta?.overview || displayTitle}
                            onClick={() => {
                              handleSelectEpisode(epNum);
                              setEpisodeDrawerOpen(false);
                            }}
                            className={`group flex w-full items-center gap-3 rounded-xl border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                              selected
                                ? 'border-[#e11d48]/50 bg-[#e11d48]/[0.12]'
                                : 'border-white/[0.05] bg-white/[0.025] hover:border-white/[0.14] hover:bg-white/[0.06]'
                            }`}
                          >
                            <EpisodeThumb
                              epNum={epNum}
                              src={still}
                              selected={selected}
                              isWatched={isWatched}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              {!hasRealTitle ? (
                                <div className="flex items-center justify-between gap-2">
                                  <span className={`truncate text-xs font-semibold ${selected ? 'text-white' : isWatched ? 'text-[#a8a2a5]' : 'text-[#ece7e8]'}`}>
                                    {displayTitle}
                                  </span>
                                  {selected && (
                                    <span className="shrink-0 text-[11px] font-semibold text-[#fb7185] whitespace-nowrap">
                                      Playing
                                    </span>
                                  )}
                                  {!selected && isWatched && (
                                    <span className="shrink-0 text-[11px] text-[#9e989a] whitespace-nowrap">
                                      Watched
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <>
                                  <p className={`truncate text-xs font-semibold ${selected ? 'text-white' : isWatched ? 'text-[#a8a2a5]' : 'text-[#ece7e8]'}`}>
                                    {displayTitle}
                                  </p>
                                  <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#9e989a] tabular-nums">
                                    <span>
                                      {isAnime
                                        ? `EP ${String(epNum).padStart(2, '0')}`
                                        : `S${String(seasonNum).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`}
                                    </span>
                                    {runtimeMin > 0 && <span>{`· ${runtimeMin}m`}</span>}
                                    {selected && <span className="font-semibold text-[#fb7185]">· Playing</span>}
                                    {!selected && isWatched && <span className="text-[#9e989a]">· Watched</span>}
                                  </p>
                                </>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </>
            )}

            {/* Slide-Out In-Player Quick Switch Drawer (Servers & Subtitles for TV Remote / Fullscreen) */}
            {quickSwitchOpen && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setQuickSwitchOpen(false)}
                  className="absolute inset-0 z-30 bg-black/70"
                />
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Quick switch servers and subtitles"
                  className="absolute inset-y-0 right-0 z-40 flex w-[min(92vw,390px)] flex-col border-l border-white/[0.12] bg-[#0b0b10] shadow-[-16px_0_48px_rgba(0,0,0,0.85)]"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
                    <div className="inline-flex items-center gap-1.5" role="tablist" aria-label="Quick switch sections">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={quickSwitchTab === 'servers'}
                        onClick={() => setQuickSwitchTab('servers')}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
                          quickSwitchTab === 'servers'
                            ? 'bg-[#e11d48] text-white'
                            : 'border border-white/10 bg-[#15151d] text-[#c8c2c5] hover:border-white/25 hover:text-white'
                        }`}
                      >
                        <Server className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Servers</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={quickSwitchTab === 'subtitles'}
                        onClick={() => setQuickSwitchTab('subtitles')}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                          quickSwitchTab === 'subtitles'
                            ? 'bg-[#e11d48] text-white'
                            : 'border border-white/10 bg-[#15151d] text-[#c8c2c5] hover:border-white/25 hover:text-white'
                        }`}
                      >
                        <Subtitles className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Subs</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={quickSwitchTab === 'playback'}
                        onClick={() => setQuickSwitchTab('playback')}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                          quickSwitchTab === 'playback'
                            ? 'bg-[#e11d48] text-white'
                            : 'border border-white/10 bg-[#15151d] text-[#c8c2c5] hover:border-white/25 hover:text-white'
                        }`}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Playback</span>
                      </button>
                    </div>
                    <button
                      ref={quickSwitchCloseBtnRef}
                      type="button"
                      data-tv-initial="true"
                      onClick={() => setQuickSwitchOpen(false)}
                      aria-label="Close quick switch drawer"
                      className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-[#15151d] text-[#d4ced0] hover:border-white/30 hover:text-white cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
                    {quickSwitchTab === 'servers' ? (
                      <>
                        <div className="space-y-1.5">
                          <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                            Sources
                          </p>
                          <div className="space-y-1.5">
                            {enabledSources.map((src) => {
                              if (!isSourceVisibleForKind(src, currentTitle.kind, lockedTitleForUrl)) return null;
                              const info = getPlayerSourceInfo(src, lockedTitleForUrl, audioTrack, sourceOpts);
                              const isAsyncAnimeServer = isAsyncAnimeServerForKind(src, currentTitle.kind, lockedTitleForUrl);
                              const selected = effectiveSource === src && (Boolean(info.url) || isAsyncAnimeServer);
                              const srvBadge = formatServerSpeedBadge(
                                healthRev >= 0 ? getServerHealth(serverHealthKey(src)) : null
                              );
                              return (
                                <button
                                  key={`qs-srv-${src}`}
                                  type="button"
                                  disabled={!info.url && !isAsyncAnimeServer}
                                  aria-pressed={selected}
                                  onClick={() => {
                                    if (isAnimeTitle && audioTrack === 'dub' && !info.supportsDubToggle) {
                                      setAudioTrack('sub');
                                    }
                                    if (src === 'witanime') {
                                      witAutoFallbackKeyRef.current = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
                                      witanimeForceRefreshRef.current = true;
                                      setWitanimeRefreshNonce((n) => n + 1);
                                    } else if (src === 'arabic') {
                                      arabicAutoEnteredKeyRef.current = '';
                                      setArabicPendingFallbackKey('');
                                      if (activeSource === 'arabic') {
                                        arabicForceRefreshRef.current = true;
                                        setArabicRefreshNonce((n) => n + 1);
                                      }
                                    }
                                    activeLoadStartRef.current = Date.now();
                                    setActiveSource(src);
                                    setEmbedded(true);
                                    onUpdateTitleState((prev) => ({ ...prev, sourceProvider: src }));
                                    if (src !== 'witanime' && src !== 'arabic') {
                                      setQuickSwitchOpen(false);
                                    }
                                  }}
                                  className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                    selected
                                      ? 'border-[#e11d48] bg-[#221218] text-white'
                                      : 'border-white/[0.08] bg-[#14141c] text-[#d4ced0] hover:border-white/25 hover:bg-[#1a1a24] hover:text-white'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate">{info.label}</span>
                                    {(info.subtitleMode === 'arabic_auto' || isAsyncAnimeServer) && (
                                      <span className="shrink-0 text-[10px] font-bold uppercase text-[#fb7185]">
                                        AR
                                      </span>
                                    )}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-2">
                                    {srvBadge && (
                                      <span className={`inline-flex items-center gap-1 text-[10px] font-semibold tabular-nums ${srvBadge.textClass}`}>
                                        <span className={`h-1.5 w-1.5 rounded-full ${srvBadge.dotClass}`} aria-hidden="true" />
                                        {srvBadge.label}
                                      </span>
                                    )}
                                    {selected && <Check className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(effectiveSource === 'witanime' || effectiveSource === 'arabic') && (() => {
                          const isArabicSrv = effectiveSource === 'arabic';
                          const serverMirrors = isArabicSrv ? arabicMirrors : witanimeMirrors;
                          if (!serverMirrors.length) return null;
                          const serverActiveMirrorId = isArabicSrv ? arabicActiveMirrorId : witanimeActiveMirrorId;
                          const serverSwitchingId = isArabicSrv ? arabicSwitchingId : witanimeSwitchingId;
                          const serverUnavailableIds = isArabicSrv ? arabicUnavailableIds : witanimeUnavailableIds;

                          return (
                            <div className="space-y-1.5">
                              <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                                {isArabicSrv ? 'Arabic Mirrors' : 'WitAnime Mirrors'}
                              </p>
                              <div className="space-y-1.5">
                                {serverMirrors.map((mirror) => {
                                  const isActiveMirror = serverActiveMirrorId === mirror.id;
                                  const isLoadingMirror = serverSwitchingId === mirror.id;
                                  const isUnavailable = serverUnavailableIds.includes(mirror.id);
                                  const mirrorBadge = formatServerSpeedBadge(
                                    healthRev >= 0
                                      ? getServerHealth(mirrorHealthKey(isArabicSrv ? 'arabic' : 'witanime', mirror.id))
                                      : null
                                  );
                                  const isDead = isUnavailable || mirrorBadge?.label === 'Dead';

                                  return (
                                    <button
                                      key={`qs-mir-${mirror.id}`}
                                      type="button"
                                      aria-pressed={isActiveMirror}
                                      disabled={Boolean(serverSwitchingId) && !mirror.url}
                                      onClick={() => {
                                        activeLoadStartRef.current = Date.now();
                                        if (isArabicSrv) {
                                          handleSelectArabicMirror(mirror);
                                        } else {
                                          handleSelectWitAnimeMirror(mirror);
                                        }
                                        setQuickSwitchOpen(false);
                                      }}
                                      className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-55 ${
                                        isActiveMirror
                                          ? 'border-[#e11d48] bg-[#221218] text-white'
                                          : isDead
                                            ? 'border-white/[0.06] bg-[#121218] text-[#7f797c] hover:border-white/20 hover:text-[#c8c2c5]'
                                            : 'border-white/[0.08] bg-[#14141c] text-[#d4ced0] hover:border-white/25 hover:bg-[#1a1a24] hover:text-white'
                                      }`}
                                    >
                                      <span className="flex min-w-0 items-center gap-2">
                                        <span className={`truncate ${isDead && !isActiveMirror ? 'line-through' : ''}`}>
                                          {isLoadingMirror ? `${mirror.label}…` : mirror.label}
                                        </span>
                                        <span className="shrink-0 text-[10px] font-bold uppercase text-[#9e989a]">
                                          {mirror.quality}
                                        </span>
                                      </span>
                                      <span className="flex shrink-0 items-center gap-2">
                                        {mirrorBadge ? (
                                          <span className={`inline-flex items-center gap-1 text-[10px] font-semibold tabular-nums ${mirrorBadge.textClass}`}>
                                            <span className={`h-1.5 w-1.5 rounded-full ${mirrorBadge.dotClass}`} aria-hidden="true" />
                                            {mirrorBadge.label}
                                          </span>
                                        ) : mirror.url ? (
                                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300">
                                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                                            Ready
                                          </span>
                                        ) : null}
                                        {isActiveMirror && <Check className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    ) : quickSwitchTab === 'subtitles' ? (
                      <div className="space-y-3">
                        <button
                          type="button"
                          aria-pressed={arSubEnabled}
                          onClick={() => {
                            const next = !arSubEnabled;
                            setArSubEnabled(next);
                            onShowToast(next ? 'Arabic subtitles ON' : 'Arabic subtitles OFF');
                          }}
                          className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                            arSubEnabled
                              ? 'border-[#e11d48] bg-[#e11d48] text-white'
                              : 'border-white/15 bg-[#15151d] text-[#d4ced0] hover:border-white/30 hover:text-white'
                          }`}
                        >
                          <span>Arabic Subtitles</span>
                          <span className="text-[11px] font-bold uppercase tracking-wide">
                            {arSubEnabled ? 'ON' : 'OFF'}
                          </span>
                        </button>

                        {allArTracks.length === 0 ? (
                          <p className="rounded-xl border border-white/[0.08] bg-[#14141c] px-3 py-4 text-center text-xs text-[#9e989a]">
                            No Arabic subtitle tracks loaded for this title yet.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                              Tracks ({allArTracks.length})
                            </p>
                            {allArTracks.map((track) => {
                              const selected = arSubEnabled && arSelectedTrackId === track.id;
                              const score = arTrackScores[track.id];
                              return (
                                <button
                                  key={`qs-sub-${track.id}`}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => {
                                    setArSelectedTrackId(track.id);
                                    setArSubEnabled(true);
                                    onShowToast(`Subtitle: ${track.label}`);
                                    setQuickSwitchOpen(false);
                                  }}
                                  className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                                    selected
                                      ? 'border-[#e11d48] bg-[#221218] text-white'
                                      : 'border-white/[0.08] bg-[#14141c] text-[#d4ced0] hover:border-white/25 hover:bg-[#1a1a24] hover:text-white'
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs font-semibold">{track.label}</p>
                                    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#9e989a] tabular-nums">
                                      <span>{track.source}</span>
                                      {track.isAi && <span className="font-bold text-amber-300">· AI</span>}
                                      {score && (
                                        <span className="font-semibold text-emerald-300">
                                          · {score.matchPercent}% match
                                        </span>
                                      )}
                                    </p>
                                  </div>
                                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#fb7185]" aria-hidden="true" />}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                          Auto-Skip & Binge
                        </p>
                        {(
                          [
                            {
                              key: 'autoSkipIntro',
                              label: 'Auto-Skip Intro',
                              desc: 'Jump past openings automatically once per episode.',
                            },
                            {
                              key: 'autoSkipRecap',
                              label: 'Auto-Skip Recap',
                              desc: 'Skip "Previously on…" recaps when timestamps exist.',
                            },
                            {
                              key: 'autoSkipOutro',
                              label: 'Auto-Skip Outro',
                              desc: 'Jump past endings (or start next episode if enabled).',
                            },
                            {
                              key: 'autoNextEnabled',
                              label: 'Auto-Play Next Episode',
                              desc: 'Show the countdown and continue automatically.',
                            },
                          ] as const
                        ).map((opt) => {
                          const enabled = playerPrefs[opt.key];
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              role="switch"
                              aria-checked={enabled}
                              onClick={() => {
                                setPlayerPrefs((prev) => {
                                  const next = { ...prev, [opt.key]: !prev[opt.key] };
                                  savePlayerPrefs(next);
                                  onShowToast(`${opt.label}: ${next[opt.key] ? 'ON' : 'OFF'}`);
                                  return next;
                                });
                              }}
                              className={`flex min-h-[54px] w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                                enabled
                                  ? 'border-[#e11d48]/50 bg-[#e11d48]/[0.12]'
                                  : 'border-white/[0.08] bg-[#14141c] hover:border-white/25 hover:bg-[#1a1a24]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold text-white">{opt.label}</p>
                                <p className="mt-0.5 text-[11px] leading-snug text-[#9e989a]">{opt.desc}</p>
                              </div>
                              <span
                                aria-hidden="true"
                                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                                  enabled ? 'bg-[#e11d48]' : 'bg-white/[0.14]'
                                }`}
                              >
                                <span
                                  className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                                    enabled ? 'translate-x-5' : 'translate-x-0'
                                  }`}
                                />
                              </span>
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            const reset = { ...DEFAULT_PLAYER_PREFS };
                            setPlayerPrefs(reset);
                            savePlayerPrefs(reset);
                            onShowToast('Playback preferences reset');
                          }}
                          className="min-h-[40px] w-full rounded-xl border border-white/10 bg-[#14141c] text-xs font-medium text-[#b8b1b3] hover:border-white/25 hover:text-white transition-colors cursor-pointer"
                        >
                          Reset playback defaults
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
            {currentTitle.preferOffline && !offlineForceOnline && offlinePlaybackError && !offlinePlaybackResource?.url ? (
              <div className="flex h-full w-full flex-col items-center justify-center bg-[#09090d] px-6 text-center">
                <div className="mb-4 grid h-14 w-14 place-items-center rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[#fda4af]">
                  <AlertCircle className="h-7 w-7" aria-hidden="true" />
                </div>
                <h3 className="font-display text-lg font-bold text-white">
                  Offline playback unavailable
                </h3>
                <p className="mt-2 max-w-md text-xs sm:text-sm leading-relaxed text-[#b8b1b3]">
                  {offlinePlaybackError}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setOfflineRetryNonce((n) => n + 1)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#e11d48] px-4 text-xs font-semibold text-white hover:bg-[#be123c] transition-colors cursor-pointer"
                  >
                    <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry offline</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOfflineForceOnline(true);
                      setOfflinePlaybackError('');
                      void handleOpenOfflineQualityPicker();
                    }}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-semibold text-white hover:border-white/30 transition-colors cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Re-download</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOfflineForceOnline(true);
                      setOfflinePlaybackError('');
                    }}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/15 bg-transparent px-4 text-xs font-medium text-[#d4ced0] hover:text-white transition-colors cursor-pointer"
                  >
                    <span>Watch online</span>
                  </button>
                </div>
              </div>
            ) : offlinePlaybackResource?.url || (embedded && effectiveInfo.url) ? (
              offlinePlaybackResource?.url || effectiveInfo.mediaType === 'video' ? (
                <DirectVideoPlayer
                  src={offlinePlaybackResource?.url || effectiveInfo.url}
                  streamKey={offlinePlaybackResource?.url ? `offline:${currentOfflineId}:${offlineRetryNonce}` : activeStreamKey}
                  initialResumeSeconds={lockedResumeSeconds}
                  skipSegments={skipSegments}
                  isFilmMode={isFilmMode}
                  isTvMode={isTvMode}
                  isOfflinePlayback={Boolean(offlinePlaybackResource?.url)}
                  offlineFormat={offlinePlaybackResource?.streamFormat}
                  offlineDecryptEntry={offlinePlaybackResource?.decryptEntry}
                  offlineAttachToVideo={offlinePlaybackResource?.attachToVideo}
                  hasNextEpisode={Boolean(nextTarget)}
                  qualityOptions={offlinePlaybackResource?.url ? undefined : directQualityOptions}
                  onSelectQualityMirror={handleSelectDirectQualityMirror}
                  offlineStatus={currentOfflineRecord?.status}
                  offlineProgressPercent={currentOfflineRecord?.progressPercent || 0}
                  onDownloadOffline={() => void handleStartOfflineDownload()}
                  onCancelDownload={() => {
                    void cancelOfflineDownload(currentOfflineId);
                    onShowToast('Offline download cancelled');
                  }}
                  arSubEnabled={arSubEnabled}
                  activeServerLabel={effectiveInfo.label}
                  playerPrefs={playerPrefs}
                  sleepAtEnd={sleepAtEnd}
                  onSleepAtEndChange={setSleepAtEnd}
                  onOpenQuickSwitch={(tab) => {
                    setEpisodeDrawerOpen(false);
                    setQuickSwitchTab(tab);
                    setQuickSwitchOpen(true);
                  }}
                  onToggleArSub={() => {
                    setArSubEnabled((prev) => {
                      const next = !prev;
                      onShowToast(next ? 'Arabic subtitles ON' : 'Arabic subtitles OFF');
                      return next;
                    });
                  }}
                  theaterMode={theaterMode}
                  isFullscreen={isFullscreen || pseudoFullscreen}
                  onToggleTheater={() => setTheaterMode((v) => !v)}
                  onToggleFullscreen={() => void toggleFullscreen()}
                  onNextEpisode={advanceToNextEpisode}
                  onRegisterMenuBackHandler={(fn) => {
                    playerMenuBackRef.current = fn;
                  }}
                  onLoaded={handleDirectLoaded}
                  onTimeSync={handleDirectTimeSync}
                  onEnded={triggerEnded}
                  onError={handleDirectVideoError}
                  onShowToast={onShowToast}
                />
              ) : (
                <iframe
                  ref={frameRef}
                  key={`${effectiveInfo.url}:${streamReloadKey}`}
                  src={effectiveInfo.url}
                  title={`${currentTitle.title} via ${effectiveInfo.label}`}
                  allow={
                    effectiveSource === 'vidy' ||
                    effectiveSource === 'vidrock' ||
                    effectiveSource === 'vidlink' ||
                    effectiveSource === 'vidnest' ||
                    effectiveSource === 'vidprime'
                      ? 'encrypted-media; autoplay *; fullscreen *; picture-in-picture *'
                      : 'autoplay; encrypted-media; picture-in-picture; fullscreen'
                  }
                  allowFullScreen
                  referrerPolicy={effectiveInfo.referrerPolicy || 'strict-origin-when-cross-origin'}
                  onLoad={() => {
                    setFrameLoaded(true);
                    if (effectiveSource === 'vidrift' && lockedResumeSeconds > 0) {
                      frameRef.current?.contentWindow?.postMessage(
                        { type: 'vidrift:resume', currentTime: lockedResumeSeconds },
                        'https://embed.vidrift.net'
                      );
                    }
                  }}
                  className="absolute inset-0 z-10 h-full w-full border-0 bg-black"
                />
              )
            ) : (effectiveSource === 'witanime' || effectiveSource === 'arabic') && !effectiveInfo.url ? (
              (() => {
                const isArabicSrv = effectiveSource === 'arabic';
                const statusMsg = isArabicSrv ? arabicError : witanimeError;
                const isLoadingState = /loading|checking/i.test(statusMsg);
                return (
                  <div className="relative z-10 flex flex-col items-center gap-3 text-center px-4 max-w-md">
                    {isLoadingState ? (
                      <>
                        <div className="grid h-14 w-14 place-items-center rounded-full border border-white/15 bg-[#171720] text-[#fb7185]">
                          <RotateCw className="h-6 w-6 animate-spin" />
                        </div>
                        <span className="text-xs font-bold tracking-[0.14em] uppercase text-white">
                          {isArabicSrv ? 'Arabic Stream Servers' : 'WitAnime Arabic Servers'}
                        </span>
                        <span className="text-xs text-[#b5afb2]">{statusMsg}</span>
                      </>
                    ) : (
                      <>
                        <div className="grid h-14 w-14 place-items-center rounded-full border border-white/15 bg-[#171720] text-[#fb7185]">
                          <AlertCircle className="h-6 w-6" />
                        </div>
                        <span className="text-sm font-bold text-white">
                          {isArabicSrv ? 'Arabic Stream Needed Attention' : 'WitAnime Stream Needed Attention'}
                        </span>
                        <span className="text-xs text-[#b5afb2] leading-relaxed">{effectiveInfo.reason}</span>
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                          {!isArabicSrv && nextAvailableServer ? (
                            <>
                              <button
                                type="button"
                                onClick={handleTryNextServer}
                                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                <SkipForward className="h-3.5 w-3.5" />
                                <span>Play via {nextAvailableServer.label}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  witanimeForceRefreshRef.current = true;
                                  setEmbedded(true);
                                  setWitanimeRefreshNonce((n) => n + 1);
                                }}
                                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                <RotateCw className="h-3.5 w-3.5" />
                                <span>Retry WitAnime</span>
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isArabicSrv) {
                                    arabicForceRefreshRef.current = true;
                                    setEmbedded(true);
                                    setArabicRefreshNonce((n) => n + 1);
                                  } else {
                                    witanimeForceRefreshRef.current = true;
                                    setEmbedded(true);
                                    setWitanimeRefreshNonce((n) => n + 1);
                                  }
                                }}
                                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                              >
                                <RotateCw className="h-3.5 w-3.5" />
                                <span>{isArabicSrv ? 'Retry Arabic' : 'Retry WitAnime'}</span>
                              </button>
                              {arabicPreferredFallback && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (arabicPreferredFallback.id === 'witanime') {
                                      setActiveSource('witanime');
                                      setEmbedded(true);
                                      onUpdateTitleState((prev) => ({ ...prev, sourceProvider: 'witanime' }));
                                      onShowToast('Switched to WitAnime (AR)');
                                    } else {
                                      handleTryNextServer();
                                    }
                                  }}
                                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                                >
                                  <SkipForward className="h-3.5 w-3.5" />
                                  <span>Play via {arabicPreferredFallback.label}</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })()
            ) : (
              <div className="relative z-10 flex flex-col items-center gap-3 text-center px-4">
                <button
                  type="button"
                  disabled={!effectiveInfo.url}
                  onClick={() => setEmbedded(true)}
                  className="grid h-16 w-16 place-items-center rounded-full bg-[#e11d48] text-white shadow-xl hover:bg-[#be123c] disabled:opacity-40 cursor-pointer"
                >
                  <Play className="h-7 w-7 fill-current ml-0.5" />
                </button>
                <span className="text-xs font-bold tracking-[0.16em] text-white">
                  {effectiveInfo.url ? 'Play stream' : 'Stream unavailable'}
                </span>
                <span className="text-xs text-[#9e989a]">
                  {effectiveInfo.url ? `Ready via ${effectiveInfo.label}` : effectiveInfo.reason}
                </span>
              </div>
            )}

            {/* Live Synced External Arabic Subtitle Overlay (visible in split, theater & fullscreen) */}
            {arSubEnabled && activeArabicCue && embedded && (
              <div
                aria-live="off"
                className={`pointer-events-none select-none absolute inset-x-4 sm:inset-x-10 z-30 flex justify-center ${
                  isTvMode || isFullscreen || pseudoFullscreen ? 'bottom-16 sm:bottom-20' : 'bottom-11 sm:bottom-14'
                }`}
              >
                <div
                  dir="rtl"
                  lang="ar"
                  className={`font-arabic-sub max-w-[94%] sm:max-w-[82%] rounded-lg px-3.5 py-1.5 sm:px-4 sm:py-2 text-center font-semibold text-white leading-[1.65] ${
                    arSubStyle === 'clean'
                      ? 'bg-transparent [text-shadow:0_2px_6px_rgba(0,0,0,0.95),0_0_14px_rgba(0,0,0,0.9)]'
                      : arSubStyle === 'outline'
                        ? 'bg-transparent [text-shadow:-1.5px_-1.5px_0_#000,1.5px_-1.5px_0_#000,-1.5px_1.5px_0_#000,1.5px_1.5px_0_#000,0_3px_10px_rgba(0,0,0,0.96)]'
                        : 'bg-black/88 shadow-[0_6px_24px_rgba(0,0,0,0.92)]'
                  } ${
                    arSubSize === 'sm'
                      ? 'text-xs sm:text-sm xl:text-base'
                      : arSubSize === 'xl'
                        ? 'text-lg sm:text-2xl xl:text-3xl 2xl:text-4xl'
                        : arSubSize === 'lg'
                          ? 'text-base sm:text-xl xl:text-2xl 2xl:text-3xl'
                          : 'text-sm sm:text-lg xl:text-xl'
                  }`}
                >
                  {activeArabicCue.text.split('\n').map((line, i) => (
                    <span key={i} dir="auto" className="block [unicode-bidi:plaintext]">
                      {line}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Automatic Next Episode Countdown Overlay */}
            {autoNextCountdown !== null && nextTarget && embedded && (
              <div
                role="dialog"
                aria-label="Up next episode"
                className="absolute bottom-4 right-4 z-20 w-[min(90%,340px)] rounded-xl border border-white/15 bg-[#0d0d12] p-3.5 shadow-[0_20px_50px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-center gap-3">
                  {nextTarget.thumb && (
                    <img
                      src={nextTarget.thumb}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-14 w-24 shrink-0 rounded-md object-cover bg-[#17171f]"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-semibold text-[#fb7185] tabular-nums">
                      Up next in {autoNextCountdown}s
                    </div>
                    <div className="mt-0.5 truncate text-xs font-semibold text-white">
                      {nextTarget.label}
                    </div>
                    <div className="truncate text-[11px] text-[#a8a2a5]">{nextTarget.title}</div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoNextCountdown(null)}
                    className="min-h-[44px] md:min-h-[36px] rounded-lg border border-white/15 px-3 py-1.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={advanceToNextEpisode}
                    className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 py-1.5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>Play next</span>
                  </button>
                </div>
              </div>
            )}

            {!embedded && (
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
                className="absolute bottom-3 right-3 z-20 grid h-11 w-11 place-items-center rounded-lg bg-[#16161b]/90 text-white hover:bg-[#23232a] cursor-pointer"
              >
                {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            )}
          </div>

          {embedPopupCount > 0 && !embedPopupDismissed && isUnsandboxedIframeActive && (
            <div
              role="status"
              className="mt-3 rounded-xl border border-rose-500/35 bg-[#190e12] px-4 py-3 text-xs xl:text-sm text-rose-100"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[#fb7185] mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-semibold text-white">
                      Popup redirect detected from {effectiveInfo.label}
                      {embedPopupCount > 1 ? ` (${embedPopupCount}×)` : ''}
                    </p>
                    <p className="mt-0.5 text-[11px] xl:text-xs text-[#e2c6cc] leading-relaxed">
                      Top-page redirects are guarded, but browsers cannot block cross-origin embed popups without an ad blocker. Try another server below or use an ad blocker.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {nextAvailableServer && (
                    <button
                      type="button"
                      onClick={handleTryNextServer}
                      className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 py-1.5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Switch to {nextAvailableServer.label}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEmbedPopupDismissed(true)}
                    aria-label="Dismiss popup warning"
                    className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-md text-[#cfaeb5] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Stream Troubleshooting & One-Tap Server Fallback Helper */}
          {(showStallHint ||
            streamHelpOpen ||
            (!effectiveInfo.url && effectiveSource !== 'witanime' && effectiveSource !== 'arabic')) && (
            <div
              role="status"
              className="mt-3 rounded-xl border border-amber-500/30 bg-[#17130d] px-4 py-3 text-xs xl:text-sm text-amber-100 space-y-2.5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-semibold text-white">
                      {!effectiveInfo.url
                        ? `${effectiveInfo.label} is unavailable for this title.`
                        : `Not playing on ${effectiveInfo.label}?`}
                    </p>
                    <p className="mt-0.5 text-[11px] xl:text-xs text-[#d6ccb4] leading-relaxed">
                      External video servers can occasionally be slow or blocked by your ISP, DNS, or strict browser
                      extensions—DIYNOSK is still online. Try another server below or reload the stream.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {arabicPreferredFallback && (
                    <button
                      type="button"
                      onClick={() => {
                        if (arabicPreferredFallback.id === 'witanime') {
                          setActiveSource('witanime');
                          setEmbedded(true);
                          onUpdateTitleState((prev) => ({ ...prev, sourceProvider: 'witanime' }));
                          onShowToast('Switched to WitAnime (AR)');
                        } else {
                          handleTryNextServer();
                        }
                      }}
                      className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 py-1.5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Try {arabicPreferredFallback.label}</span>
                    </button>
                  )}
                  {effectiveInfo.url && (
                    <button
                      type="button"
                      onClick={() => {
                        setStreamReloadKey((n) => n + 1);
                        setEmbedded(true);
                      }}
                      className="min-h-[44px] md:min-h-[36px] rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs xl:text-sm font-medium text-white hover:bg-white/[0.12] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Reload
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setStallPromptDismissed(true);
                      setStreamHelpOpen(false);
                    }}
                    aria-label="Dismiss stream help"
                    className="grid h-11 w-11 md:h-9 md:w-9 place-items-center rounded-md text-[#b5afb2] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Segmented Source Dock & Stream Actions */}
          <div
            data-tv-inert={episodeDrawerOpen ? 'true' : undefined}
            className={`mt-4 rounded-2xl border border-white/[0.08] bg-[#101015] ${isTvMode ? 'p-4 sm:p-5 space-y-3.5' : 'p-4 xl:p-5 space-y-3'}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs xl:text-sm text-[#c5bfc2] tabular-nums">
                <span>
                  {[currentTitle.year, currentTitle.source, currentTitle.rating ? `★ ${currentTitle.rating}` : '']
                    .filter(Boolean)
                    .join(' · ') || currentTitle.kind}
                </span>

                {isAnimeTitle && (
                  <div
                    role="group"
                    aria-label="Anime audio track"
                    className={`inline-flex items-center rounded-xl border border-white/[0.08] bg-[#16161d] ${isTvMode ? 'gap-1.5 p-1' : 'p-0.5'}`}
                  >
                    {(['sub', 'dub'] as const).map((track) => {
                      const active = audioTrack === track;
                      return (
                        <button
                          key={track}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleSelectAudioTrack(track)}
                          className={`min-h-[44px] md:min-h-[34px] rounded-lg px-3 text-[11px] xl:text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? 'bg-[#e11d48] text-white'
                              : 'text-[#a8a2a5] hover:text-white'
                          }`}
                        >
                          {track}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Streaming servers"
                  className={`inline-flex flex-wrap items-center rounded-xl border border-white/[0.07] bg-[#16161d] ${
                    isTvMode ? 'gap-2 p-2' : 'gap-1 p-1'
                  }`}
                >
                  {enabledSources.filter((src) => isSourceVisibleForKind(src, currentTitle.kind, lockedTitleForUrl)).length === 0 ? (
                    <span className="px-3 py-2 text-xs text-[#9e989a]">No servers enabled for {currentTitle.kind}</span>
                  ) : (
                    enabledSources.map((src) => {
                      if (!isSourceVisibleForKind(src, currentTitle.kind, lockedTitleForUrl)) return null;
                      const info = getPlayerSourceInfo(src, lockedTitleForUrl, audioTrack, sourceOpts);
                      const isAsyncAnimeServer = isAsyncAnimeServerForKind(src, currentTitle.kind, lockedTitleForUrl);
                      const selected = effectiveSource === src && (Boolean(info.url) || isAsyncAnimeServer);
                      const srvBadge = formatServerSpeedBadge(
                        healthRev >= 0 ? getServerHealth(serverHealthKey(src)) : null
                      );
                      return (
                        <button
                          key={src}
                          type="button"
                          data-tv-initial={isFilmMode && selected ? 'true' : undefined}
                          disabled={!info.url && !isAsyncAnimeServer}
                          aria-pressed={selected}
                          title={
                            srvBadge
                              ? `${info.label} · ${srvBadge.label}`
                              : info.subtitleMode === 'arabic_auto' || isAsyncAnimeServer
                                ? `${info.label} · Arabic subtitles supported`
                                : info.label
                          }
                          onClick={() => {
                            if (isAnimeTitle && audioTrack === 'dub' && !info.supportsDubToggle) {
                              setAudioTrack('sub');
                              onShowToast(`${info.label} plays Sub · Switched audio to Sub`);
                            }
                            if (src === 'witanime') {
                              clearServerHealth(serverHealthKey('witanime'));
                              witAutoFallbackKeyRef.current = `${titleIdentity}:${currentTitle.season}:${currentTitle.episode}`;
                              witanimeForceRefreshRef.current = true;
                              setWitanimeRefreshNonce((n) => n + 1);
                            } else if (src === 'arabic') {
                              clearServerHealth(serverHealthKey('arabic'));
                              arabicAutoEnteredKeyRef.current = '';
                              setArabicPendingFallbackKey('');
                              if (activeSource === 'arabic') {
                                arabicForceRefreshRef.current = true;
                                setArabicRefreshNonce((n) => n + 1);
                              }
                            }
                            activeLoadStartRef.current = Date.now();
                            setActiveSource(src);
                            setEmbedded(true);
                            onUpdateTitleState((prev) => ({ ...prev, sourceProvider: src }));
                          }}
                          className={`inline-flex items-center gap-1.5 min-h-[44px] lg:min-h-[38px] xl:min-h-[40px] rounded-lg px-3 sm:px-3.5 xl:px-4 text-xs xl:text-sm font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                            selected
                              ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.38)]'
                              : srvBadge?.label === 'Dead'
                                ? isAsyncAnimeServer
                                  ? 'text-[#b9b3b6] hover:bg-white/[0.06] hover:text-white'
                                  : 'text-[#8e888a] hover:bg-white/[0.06] hover:text-[#d4ced0]'
                                : 'text-[#b9b3b6] hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          {srvBadge && (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                selected
                                  ? 'bg-white'
                                  : srvBadge.label === 'Dead' && isAsyncAnimeServer
                                    ? 'bg-amber-400'
                                    : srvBadge.dotClass
                              }`}
                              aria-hidden="true"
                            />
                          )}
                          <span className={srvBadge?.label === 'Dead' && !selected && !isAsyncAnimeServer ? 'opacity-75' : undefined}>
                            {info.label}
                          </span>
                          {(info.subtitleMode === 'arabic_auto' || isAsyncAnimeServer) && (
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wide ${
                                selected ? 'text-white/85' : 'text-[#fb7185]'
                              }`}
                            >
                              AR
                            </span>
                          )}
                          {srvBadge && (
                            <span
                              className={`hidden sm:inline text-[10px] font-semibold tabular-nums ${
                                selected
                                  ? 'text-white/85'
                                  : srvBadge.label === 'Dead' && isAsyncAnimeServer
                                    ? 'text-amber-300'
                                    : srvBadge.textClass
                              }`}
                            >
                              {srvBadge.label === 'Dead' && isAsyncAnimeServer ? 'Retry' : srvBadge.label}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {effectiveInfo.url && (
                  <button
                    type="button"
                    onClick={() => {
                      setStreamReloadKey((n) => n + 1);
                      setEmbedded(true);
                      onShowToast(`Reloading ${effectiveInfo.label}…`);
                    }}
                    title={`Reload ${effectiveInfo.label} player (R)`}
                    aria-label={`Reload ${effectiveInfo.label} player`}
                    className="inline-flex min-h-[44px] lg:h-[40px] xl:h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161d] px-3.5 text-xs xl:text-sm font-medium text-[#d4ced0] hover:border-white/25 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Reload</span>
                  </button>
                )}

                {nextAvailableServer && (
                  <button
                    type="button"
                    onClick={handleTryNextServer}
                    title={`Not playing? Switch to ${nextAvailableServer.label}`}
                    className="inline-flex min-h-[44px] lg:h-[40px] xl:h-[44px] items-center gap-1.5 rounded-xl border border-[#fb7185]/35 bg-[#e11d48]/10 px-3.5 text-xs xl:text-sm font-semibold text-[#fda4af] hover:border-[#e11d48] hover:bg-[#e11d48] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Next server</span>
                  </button>
                )}

                <div className="inline-flex items-center rounded-xl border border-white/10 bg-[#16161d] p-0.5">
                  <button
                    type="button"
                    aria-pressed={arSubEnabled}
                    onClick={() => {
                      const next = !arSubEnabled;
                      setArSubEnabled(next);
                      onShowToast(next ? 'Arabic subtitles ON' : 'Arabic subtitles OFF');
                    }}
                    title="One-tap Arabic subtitles (Films, Series & Anime)"
                    className={`inline-flex min-h-[42px] lg:h-[38px] xl:h-[42px] items-center gap-1.5 rounded-lg px-3 text-xs xl:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                      arSubEnabled
                        ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.38)]'
                        : 'text-[#d4ced0] hover:text-white'
                    }`}
                  >
                    <Subtitles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {arSubEnabled
                        ? activeSubMatch
                          ? `Arabic Sub · ${activeSubMatch.matchPercent}%`
                          : 'Arabic Sub · ON'
                        : 'Arabic Sub'}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-expanded={arSubPanelOpen}
                    aria-label="Arabic subtitle settings and upload"
                    title="Switch subtitle track, adjust timing sync, or upload .SRT/.VTT"
                    onClick={() => setArSubPanelOpen((prev) => !prev)}
                    className={`grid min-h-[42px] lg:h-[38px] xl:h-[42px] w-10 place-items-center rounded-lg transition-colors cursor-pointer ${
                      arSubPanelOpen
                        ? 'bg-white/10 text-white'
                        : 'text-[#9e989a] hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {!isTvMode && (
                  <button
                    type="button"
                    aria-expanded={downloadPanelOpen}
                    onClick={() => setDownloadPanelOpen((prev) => !prev)}
                    title="Download video (.MP4), save offline, or export Arabic subtitles"
                    className={`inline-flex min-h-[44px] lg:h-[40px] xl:h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs xl:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                      downloadPanelOpen
                        ? 'border-[#e11d48] bg-[#e11d48] text-white'
                        : mp4Downloading ||
                            currentOfflineRecord?.status === 'downloading' ||
                            currentOfflineRecord?.status === 'paused'
                          ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                          : currentOfflineRecord?.status === 'completed'
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400'
                            : 'border-white/10 bg-[#16161d] text-[#d4ced0] hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {resolvingDownload ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : currentOfflineRecord?.status === 'completed' ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {mp4Downloading
                        ? `MP4 ${mp4ProgressPercent}%`
                        : currentOfflineRecord?.status === 'downloading'
                          ? `Offline ${currentOfflineRecord.progressPercent}%`
                          : currentOfflineRecord?.status === 'paused'
                            ? `Paused ${currentOfflineRecord.progressPercent}%`
                            : 'Download'}
                    </span>
                    <ChevronDown className={`h-3 w-3 transition-transform ${downloadPanelOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  aria-expanded={streamHelpOpen}
                  onClick={() => setStreamHelpOpen((prev) => !prev)}
                  title="Playback help & troubleshooting"
                  className={`inline-flex min-h-[44px] lg:h-[40px] xl:h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs xl:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    streamHelpOpen
                      ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                      : 'border-white/10 bg-[#16161d] text-[#a8a2a5] hover:border-white/25 hover:text-white'
                  }`}
                >
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Not playing?</span>
                </button>
              </div>
            </div>

            {!isTvMode && downloadPanelOpen && (
              <div
                role="region"
                aria-label="Download options"
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/[0.1] bg-[#15151d] px-3.5 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={resolvingDownload}
                    onClick={() => void handleOpenOfflineQualityPicker()}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 tabular-nums ${
                      currentOfflineRecord?.status === 'downloading'
                        ? 'border border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        : currentOfflineRecord?.status === 'completed'
                          ? 'border border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                          : 'bg-[#e11d48] text-white hover:bg-[#be123c]'
                    }`}
                  >
                    {currentOfflineRecord?.status === 'downloading' ? (
                      <>
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel Offline ({currentOfflineRecord.progressPercent}%)</span>
                      </>
                    ) : currentOfflineRecord?.status === 'paused' ? (
                      <>
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Resume Offline ({currentOfflineRecord.progressPercent}%)</span>
                      </>
                    ) : currentOfflineRecord?.status === 'completed' ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          Saved Offline ({currentOfflineRecord.quality}
                          {currentOfflineRecord.encrypted ? ' · .diynosk' : ''})
                        </span>
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {resolvingDownload
                            ? 'Finding qualities…'
                            : 'Download Offline (App Format)'}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={resolvingDownload}
                    onClick={() => void handleStartMp4Download()}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 tabular-nums ${
                      mp4Downloading
                        ? 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        : 'border-white/15 bg-white/[0.06] text-[#d4ced0] hover:border-white/30 hover:text-white'
                    }`}
                  >
                    {mp4Downloading ? (
                      <>
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel MP4 ({mp4ProgressPercent}%)</span>
                      </>
                    ) : (
                      <>
                        <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Download MP4</span>
                      </>
                    )}
                  </button>

                  {arCues.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadArabicSrt}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3.5 text-xs font-semibold text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
                    >
                      <Subtitles className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                      <span>Arabic Sub (.SRT)</span>
                    </button>
                  )}
                </div>

                <span className="text-[11px] text-[#9e989a]">
                  App format encrypts chunks inside DIYNOSK · MP4 saves a standard playable file
                </span>
              </div>
            )}

            {(effectiveSource === 'witanime' || effectiveSource === 'arabic') && (() => {
              const isArabicSrv = effectiveSource === 'arabic';
              const serverMirrors = isArabicSrv ? arabicMirrors : witanimeMirrors;
              if (!serverMirrors.length) return null;
              const serverActiveMirror = isArabicSrv ? arabicActiveMirror : witanimeActiveMirror;
              const serverActiveMirrorId = isArabicSrv ? arabicActiveMirrorId : witanimeActiveMirrorId;
              const serverSwitchingId = isArabicSrv ? arabicSwitchingId : witanimeSwitchingId;
              const serverQualityFilter = isArabicSrv ? arabicQualityFilter : witanimeQualityFilter;
              const serverUnavailableIds = isArabicSrv ? arabicUnavailableIds : witanimeUnavailableIds;
              const serverTitle = isArabicSrv ? 'Arabic Servers' : 'WitAnime Servers';

              const qualRank: Record<string, number> = { '4K': 0, FHD: 1, HD: 2, SD: 3 };
              const qualities = Array.from(
                new Set(serverMirrors.map((m) => String(m.quality || 'HD').toUpperCase()))
              ).sort((a, b) => (qualRank[a] ?? 9) - (qualRank[b] ?? 9));
              const activeQualFilter =
                serverQualityFilter !== 'ALL' && qualities.includes(serverQualityFilter)
                  ? serverQualityFilter
                  : 'ALL';
              const visibleMirrors =
                activeQualFilter === 'ALL'
                  ? serverMirrors
                  : serverMirrors.filter(
                      (m) => String(m.quality || 'HD').toUpperCase() === activeQualFilter
                    );

              return (
                <div
                  role="region"
                  aria-label={`${serverTitle} multi-server selector`}
                  className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#14141b] px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#b9b3b6]">
                      {serverTitle}
                      {serverActiveMirror ? ` · ${serverActiveMirror}` : ''}
                      {effectiveInfo.mediaType === 'video' ? ' · Ad-Free' : ''}
                    </span>
                    <div className="flex items-center gap-2">
                      {qualities.length > 1 && (
                        <div role="group" aria-label={`${serverTitle} quality tiers`} className="inline-flex items-center gap-1">
                          {(['ALL', ...qualities] as string[]).map((q) => {
                            const qActive = activeQualFilter === q;
                            return (
                              <button
                                key={q}
                                type="button"
                                aria-pressed={qActive}
                                onClick={() =>
                                  isArabicSrv ? setArabicQualityFilter(q) : setWitanimeQualityFilter(q)
                                }
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide transition-colors cursor-pointer ${
                                  qActive
                                    ? 'bg-[#e11d48] text-white'
                                    : 'bg-white/[0.06] text-[#a8a2a5] hover:bg-white/[0.12] hover:text-white'
                                }`}
                              >
                                {q === 'ALL' ? 'All' : q}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (isArabicSrv) {
                            arabicForceRefreshRef.current = true;
                            setArabicRefreshNonce((n) => n + 1);
                            onShowToast('Refreshing Arabic servers…');
                          } else {
                            witanimeForceRefreshRef.current = true;
                            setWitanimeRefreshNonce((n) => n + 1);
                            onShowToast('Refreshing WitAnime servers…');
                          }
                        }}
                        title={`Refresh ${serverTitle}`}
                        aria-label={`Refresh ${serverTitle}`}
                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] font-semibold text-[#c8c2c5] hover:border-white/25 hover:text-white transition-colors cursor-pointer"
                      >
                        <RotateCw className="h-3 w-3" aria-hidden="true" />
                        <span>Refresh</span>
                      </button>
                    </div>
                  </div>
                  <div className={`inline-flex flex-wrap items-center ${isTvMode ? 'gap-2.5 p-0.5' : 'gap-1.5'}`}>
                    {visibleMirrors.map((mirror) => {
                      const isActiveMirror = serverActiveMirrorId === mirror.id;
                      const isLoadingMirror = serverSwitchingId === mirror.id;
                      const isReady = Boolean(mirror.url);
                      const isUnavailable = serverUnavailableIds.includes(mirror.id);
                      const mirrorBadge = formatServerSpeedBadge(
                        healthRev >= 0
                          ? getServerHealth(mirrorHealthKey(isArabicSrv ? 'arabic' : 'witanime', mirror.id))
                          : null
                      );
                      const isDead = isUnavailable || mirrorBadge?.label === 'Dead';
                      return (
                        <button
                          key={mirror.id}
                          type="button"
                          aria-pressed={isActiveMirror}
                          disabled={Boolean(serverSwitchingId) && !isReady}
                          onClick={() => {
                            activeLoadStartRef.current = Date.now();
                            if (isArabicSrv) {
                              handleSelectArabicMirror(mirror);
                            } else {
                              handleSelectWitAnimeMirror(mirror);
                            }
                          }}
                          title={
                            isDead
                              ? `${mirror.label} (${mirror.quality}) failed earlier — click to retry`
                              : mirrorBadge
                                ? `${mirror.label} (${mirror.quality}) · ${mirrorBadge.label}`
                                : isReady
                                  ? `Instant switch to ${mirror.label} (${mirror.quality})`
                                  : `Load ${mirror.label} (${mirror.quality}) server`
                          }
                          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all duration-150 cursor-pointer disabled:opacity-60 ${
                            isActiveMirror
                              ? 'bg-[#e11d48] text-white shadow-[0_3px_10px_rgba(225,29,72,0.35)]'
                              : isDead
                                ? 'border border-white/[0.06] bg-[#16161d] text-[#7f797c] hover:border-white/20 hover:text-[#c8c2c5]'
                                : 'border border-white/10 bg-[#1a1a23] text-[#c8c2c5] hover:border-white/25 hover:text-white'
                          }`}
                        >
                          {mirrorBadge ? (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${isActiveMirror ? 'bg-white' : mirrorBadge.dotClass}`}
                              aria-hidden="true"
                            />
                          ) : (
                            isReady &&
                            !isActiveMirror &&
                            !isDead && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                            )
                          )}
                          <span className={isDead && !isActiveMirror ? 'line-through' : undefined}>
                            {isLoadingMirror ? `${mirror.label}…` : mirror.label}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase ${
                              isActiveMirror ? 'text-white/85' : 'text-[#9e989a]'
                            }`}
                          >
                            {mirror.quality}
                          </span>
                          {mirrorBadge && (
                            <span
                              className={`text-[10px] font-semibold tabular-nums ${
                                isActiveMirror ? 'text-white/85' : mirrorBadge.textClass
                              }`}
                            >
                              {mirrorBadge.label}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Compact Live Arabic Subtitle Quick Bar (shown whenever Arabic Sub is ON or Settings clicked) */}
            {(arSubEnabled || arSubPanelOpen) && (
              <div
                role="region"
                aria-label="Arabic subtitle controls"
                className="rounded-xl border border-white/[0.1] bg-[#15151d] px-3.5 py-2.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span className="text-xs font-semibold text-white">Arabic Subtitles</span>

                    {activeSubMatch && (
                      <div
                        title={`Sub covers ${formatPlaybackTime(activeSubMatch.coveredSeconds)} of ${formatPlaybackTime(activeSubMatch.expectedSeconds)} (${Math.round(activeSubMatch.arabicRatio * 100)}% Arabic script)`}
                        className="inline-flex items-center gap-2 rounded-md border border-white/10 bg-[#1b1b24] px-2 py-1 text-[11px] tabular-nums"
                      >
                        <span
                          className={`font-bold ${
                            activeSubMatch.matchPercent >= 85
                              ? 'text-emerald-400'
                              : activeSubMatch.matchPercent >= 55
                                ? 'text-amber-300'
                                : 'text-[#fb7185]'
                          }`}
                        >
                          {activeSubMatch.matchPercent}% match
                        </span>
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-12 overflow-hidden rounded-full bg-white/10"
                        >
                          <span
                            className={`block h-full rounded-full ${
                              activeSubMatch.matchPercent >= 85
                                ? 'bg-emerald-400'
                                : activeSubMatch.matchPercent >= 55
                                  ? 'bg-amber-400'
                                  : 'bg-[#e11d48]'
                            }`}
                            style={{ width: `${activeSubMatch.matchPercent}%` }}
                          />
                        </span>
                        <span className="hidden sm:inline text-[#9e989a]">
                          {formatPlaybackTime(activeSubMatch.coveredSeconds)} / {formatPlaybackTime(activeSubMatch.expectedSeconds)}
                        </span>
                      </div>
                    )}

                    <span className="text-[11px] text-[#b5afb2] tabular-nums">
                      {arTracksLoading
                        ? 'Finding Arabic subtitles…'
                        : arCuesLoading
                          ? 'Loading lines…'
                          : allArTracks.length > 0
                            ? `${arCues.length ? `${arCues.length} lines` : 'Ready'} · ${
                                subHasTelemetry
                                  ? `Synced ${formatPlaybackTime(currentVideoTimeForSub)}`
                                  : `Timer ${formatPlaybackTime(currentVideoTimeForSub)}`
                              }`
                            : 'No auto-match'}
                    </span>

                    {!subHasTelemetry && allArTracks.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => syncSubClock(undefined, !subPlaying, false)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#fb7185]/45 bg-[#e11d48]/15 px-2.5 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          {subPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                          <span>{subPlaying ? 'Pause' : 'Start sync'}</span>
                        </button>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const raw = subJumpInput.trim();
                            if (!raw) return;
                            const parts = raw.split(':').map((p) => Number(p.trim()));
                            let sec = NaN;
                            if (parts.length === 1 && Number.isFinite(parts[0]) && parts[0] >= 0) {
                              sec = parts[0];
                            } else if (
                              parts.length === 2 &&
                              Number.isFinite(parts[0]) &&
                              Number.isFinite(parts[1]) &&
                              parts[0] >= 0 &&
                              parts[1] >= 0 &&
                              parts[1] < 60
                            ) {
                              sec = parts[0] * 60 + parts[1];
                            } else if (
                              parts.length === 3 &&
                              Number.isFinite(parts[0]) &&
                              Number.isFinite(parts[1]) &&
                              Number.isFinite(parts[2]) &&
                              parts[0] >= 0 &&
                              parts[1] >= 0 &&
                              parts[1] < 60 &&
                              parts[2] >= 0 &&
                              parts[2] < 60
                            ) {
                              sec = parts[0] * 3600 + parts[1] * 60 + parts[2];
                            }
                            if (!Number.isFinite(sec)) {
                              onShowToast('Enter time like 12:30 or 1:05:00.');
                              return;
                            }
                            syncSubClock(sec, true, false);
                            setSubJumpInput('');
                            onShowToast(`Subtitle timer jumped to ${formatPlaybackTime(sec)}`);
                          }}
                          className="inline-flex items-center gap-1"
                        >
                          <input
                            type="text"
                            inputMode="numeric"
                            value={subJumpInput}
                            onChange={(e) => setSubJumpInput(e.target.value)}
                            placeholder="mm:ss"
                            aria-label="Jump subtitle timer to timestamp (mm:ss)"
                            className="h-[34px] w-[72px] rounded-md border border-white/12 bg-[#1c1c26] px-2 text-[11px] text-white placeholder-[#7d777a] tabular-nums focus:border-[#e11d48] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="min-h-[34px] rounded-md border border-white/12 bg-[#1c1c25] px-2 text-[11px] font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white cursor-pointer"
                          >
                            Jump
                          </button>
                        </form>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {allArTracks.length > 0 && (
                      <select
                        aria-label="Select Arabic subtitle track"
                        value={arSelectedTrackId}
                        onChange={(e) => {
                          setArSelectedTrackId(e.target.value);
                          setArSubEnabled(true);
                        }}
                        className="min-h-[36px] max-w-[230px] rounded-lg border border-white/12 bg-[#1c1c26] px-2.5 text-xs text-white focus:border-[#e11d48]"
                      >
                        {allArTracks.map((t) => {
                          const score = arTrackScores[t.id];
                          return (
                            <option key={t.id} value={t.id}>
                              {score ? `${t.label} · ${score.matchPercent}%` : t.label}
                            </option>
                          );
                        })}
                      </select>
                    )}

                    <input
                      ref={subFileInputRef}
                      type="file"
                      accept=".srt,.vtt,.ass,.ssa,text/vtt,application/x-subrip"
                      className="hidden"
                      onChange={(e) => {
                        void handleLocalSubtitleUpload(e.target.files?.[0]);
                        e.currentTarget.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => subFileInputRef.current?.click()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/12 bg-[#1e1e28] px-2.5 text-xs font-medium text-[#e4dfe0] hover:border-[#fb7185]/60 hover:text-white transition-colors cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                      <span>Upload .SRT</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      title="Use this Fullscreen button (or F) so Arabic subtitles stay visible"
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/12 bg-[#1e1e28] px-2.5 text-xs font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
                    >
                      {isFullscreen || pseudoFullscreen ? (
                        <Minimize2 className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                      )}
                      <span>{isFullscreen || pseudoFullscreen ? 'Exit (F)' : 'Full (F)'}</span>
                    </button>
                  </div>
                </div>

                {arTracksNote ? (
                  <p className="text-[11px] text-[#c8b89a]">{arTracksNote}</p>
                ) : selectedArTrack?.isAi ? (
                  <p className="text-[11px] text-[#c8b89a]">
                    Auto-translated track ({selectedArTrack.source}) — switch track above if a human translation is listed.
                  </p>
                ) : null}

                {arCues.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className="text-[#9e989a] mr-0.5"
                        title="Fullscreen shortcuts: [ earlier 0.5s, ] later 0.5s (hold Shift for 2s), \ reset"
                      >
                        Speech sync:
                      </span>
                      <button
                        type="button"
                        onClick={() => updateArOffsetSec((v) => v + 2)}
                        title="Show subtitles 2 seconds earlier"
                        className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        « Earlier 2s
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArOffsetSec((v) => v + 0.5)}
                        title="Show subtitles 0.5s earlier"
                        className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        -0.5s
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          updateArOffsetSec(0);
                          onShowToast('Subtitle sync reset to 0s');
                        }}
                        className="min-h-[34px] rounded-md border border-white/10 bg-[#121218] px-2.5 font-semibold text-white tabular-nums cursor-pointer"
                        title="Reset timing offset to 0s"
                      >
                        {Math.abs(arOffsetSec) < 0.05
                          ? 'In sync'
                          : arOffsetSec > 0
                            ? `${arOffsetSec.toFixed(1)}s earlier`
                            : `${Math.abs(arOffsetSec).toFixed(1)}s later`}
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArOffsetSec((v) => v - 0.5)}
                        title="Delay subtitles by 0.5s"
                        className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        +0.5s
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArOffsetSec((v) => v - 2)}
                        title="Delay subtitles by 2 seconds"
                        className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        Later 2s »
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {neighborArabicCues.prev && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = neighborArabicCues.prev!;
                            updateArOffsetSec(target.start - currentVideoTimeForSub * arTempo);
                            if (!subHasTelemetry && !subPlaying) syncSubClock(undefined, true, false);
                            onShowToast('Synced to previous spoken line');
                          }}
                          title={`Snap back to: "${neighborArabicCues.prev.text.replace(/\n/g, ' ')}"`}
                          className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2.5 font-medium text-[#d4ced0] hover:border-white/30 hover:text-white cursor-pointer"
                        >
                          Prev line
                        </button>
                      )}
                      {neighborArabicCues.next && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = neighborArabicCues.next!;
                            updateArOffsetSec(target.start - currentVideoTimeForSub * arTempo);
                            if (!subHasTelemetry && !subPlaying) syncSubClock(undefined, true, false);
                            onShowToast('Synced to spoken line');
                          }}
                          title={`Click the moment they speak: "${neighborArabicCues.next.text.replace(/\n/g, ' ')}"`}
                          className="inline-flex min-h-[34px] max-w-[230px] items-center gap-1.5 rounded-md border border-[#fb7185]/45 bg-[#e11d48]/15 px-2.5 font-semibold text-white hover:bg-[#e11d48]/30 cursor-pointer"
                        >
                          <span className="shrink-0">Next line now:</span>
                          <span dir="rtl" className="truncate font-normal text-[#fda4af]">
                            {neighborArabicCues.next.text.replace(/\n/g, ' ')}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {arSubPanelOpen && (
                  <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
                    {selectedArTrack?.releaseName && (
                      <p className="truncate text-[11px] text-[#9e989a]" title={selectedArTrack.releaseName}>
                        Release: <span className="text-[#d4ced0]">{selectedArTrack.releaseName}</span>
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-[#9e989a] mr-0.5">Big jump:</span>
                        {([30, 10] as const).map((delta) => (
                          <button
                            key={`early-${delta}`}
                            type="button"
                            onClick={() => updateArOffsetSec((v) => v + delta)}
                            className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                          >
                            Earlier {delta}s
                          </button>
                        ))}
                        {([10, 30] as const).map((delta) => (
                          <button
                            key={`late-${delta}`}
                            type="button"
                            onClick={() => updateArOffsetSec((v) => v - delta)}
                            className="min-h-[34px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                          >
                            Later {delta}s
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#121218] p-0.5 text-[11px]">
                          <span className="px-2 text-[#9e989a]">Style</span>
                          {([
                            { id: 'boxed', label: 'Box' },
                            { id: 'outline', label: 'Outline' },
                            { id: 'clean', label: 'Clean' },
                          ] as const).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setArSubStyle(opt.id)}
                              className={`min-h-[30px] rounded-md px-2 font-semibold cursor-pointer ${
                                arSubStyle === opt.id ? 'bg-[#e11d48] text-white' : 'text-[#9e989a] hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#121218] p-0.5 text-[11px]">
                          <span className="px-2 text-[#9e989a]">Size</span>
                          {(['sm', 'md', 'lg', 'xl'] as const).map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => setArSubSize(sz)}
                              className={`min-h-[30px] rounded-md px-2 font-semibold uppercase cursor-pointer ${
                                arSubSize === sz ? 'bg-[#e11d48] text-white' : 'text-[#9e989a] hover:text-white'
                              }`}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-[#9e989a] mr-0.5">Tempo (FPS):</span>
                      <button
                        type="button"
                        onClick={() => updateArTempo(0.96)}
                        title="Fix 25fps PAL drift (-4%)"
                        className={`min-h-[32px] rounded-md border px-2 font-medium cursor-pointer tabular-nums ${
                          Math.abs(arTempo - 0.96) < 0.002
                            ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                            : 'border-white/10 bg-[#1c1c25] text-[#e4dfe0] hover:border-white/30'
                        }`}
                      >
                        -4% PAL
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArTempo((v) => v - 0.001)}
                        title="Slow subtitle drift by 0.1%"
                        className="min-h-[32px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        -0.1%
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          updateArTempo(1);
                          onShowToast('Subtitle tempo reset to 1.000x');
                        }}
                        title="Reset subtitle speed to 1.000x"
                        className="min-h-[32px] rounded-md border border-white/10 bg-[#121218] px-2.5 font-semibold text-white cursor-pointer tabular-nums"
                      >
                        {arTempo.toFixed(3)}x
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArTempo((v) => v + 0.001)}
                        title="Speed subtitle drift by 0.1%"
                        className="min-h-[32px] rounded-md border border-white/10 bg-[#1c1c25] px-2 font-medium text-[#e4dfe0] hover:border-white/30 cursor-pointer tabular-nums"
                      >
                        +0.1%
                      </button>
                      <button
                        type="button"
                        onClick={() => updateArTempo(1.0417)}
                        title="Fix 23.976fps vs 25fps drift (+4.2%)"
                        className={`min-h-[32px] rounded-md border px-2 font-medium cursor-pointer tabular-nums ${
                          Math.abs(arTempo - 1.0417) < 0.002
                            ? 'border-[#e11d48] bg-[#e11d48]/20 text-white'
                            : 'border-white/10 bg-[#1c1c25] text-[#e4dfe0] hover:border-white/30'
                        }`}
                      >
                        +4% PAL
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <p
              className={`text-xs xl:text-sm leading-relaxed ${
                !effectiveInfo.url && !isAsyncLoadingState ? 'text-amber-200/85' : 'text-[#958f93]'
              }`}
            >
              {statusText}
            </p>
          </div>
        </div>

        {/* Episodes / About Panel */}
        <aside
          data-tv-inert={episodeDrawerOpen || (isTvMode && theaterMode) ? 'true' : undefined}
          className="flex flex-col rounded-2xl border border-white/[0.07] bg-[#0f0f14] overflow-hidden max-h-[460px] sm:max-h-[520px] lg:max-h-[calc(100vh-140px)]"
        >
          <div className="relative flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3">
            <div className="min-w-0">
              <h2 className="font-display text-base xl:text-lg font-bold tracking-tight text-white">
                {isFilmMode ? 'About this title' : 'Episodes'}
              </h2>
              <p className="text-xs text-[#9e989a] truncate tabular-nums">
                {isFilmMode
                  ? 'Feature presentation'
                  : epLoading
                    ? 'Loading released episodes…'
                    : epError
                      ? 'Episode list unavailable'
                      : watchedCountInSeason > 0
                        ? `${totalEps} episodes · ${watchedCountInSeason} watched`
                        : `${totalEps} released episode${totalEps === 1 ? '' : 's'}`}
              </p>
            </div>

            {!isFilmMode && (
              <div className="flex items-center gap-1.5 shrink-0">
                {seasons.length > 1 && (
                  <div className="relative">
                    <select
                      aria-label="Select season"
                      value={currentTitle.season}
                      onChange={(e) => {
                        const nextSeason = Number(e.target.value);
                        setEpLimit(24);
                        setActiveEpChunk(0);
                        onUpdateTitleState((prev) => ({
                          ...prev,
                          season: nextSeason,
                          episode: 1,
                          watchedSeconds: 0,
                          durationSeconds: 0,
                          resumePending: false,
                        }));
                      }}
                      className="min-h-[40px] lg:h-9 max-w-[132px] appearance-none rounded-lg border border-white/[0.1] bg-white/[0.04] pl-2.5 pr-7 text-xs font-medium text-white transition-colors hover:bg-white/[0.08] focus:border-[#e11d48]/70 cursor-pointer"
                    >
                      {seasons.map((s) => (
                        <option key={s.season_number} value={s.season_number} className="bg-[#14141c] text-white">
                          {s.name || `Season ${s.season_number}`}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9e989a]" />
                  </div>
                )}
                <div className="flex items-center gap-0.5 rounded-lg bg-white/[0.04] p-0.5">
                  <button
                    type="button"
                    onClick={() => setEpOrder((o) => (o === 1 ? -1 : 1))}
                    aria-label="Reverse episode order"
                    title="Reverse episode order"
                    className="grid h-10 w-10 lg:h-8 lg:w-8 xl:h-9 xl:w-9 place-items-center rounded-md text-[#b8b1b3] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
                  >
                    <ArrowUpDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompactMode((c) => !c);
                      setEpLimit((l) => (compactMode ? 24 : Math.max(60, l)));
                    }}
                    aria-pressed={compactMode}
                    aria-label={compactMode ? 'Switch to detailed episode list' : 'Switch to numbered grid'}
                    title={compactMode ? 'Detailed list' : 'Number grid'}
                    className={`grid h-10 w-10 lg:h-8 lg:w-8 xl:h-9 xl:w-9 place-items-center rounded-md transition-colors cursor-pointer ${
                      compactMode
                        ? 'bg-[#e11d48]/22 text-[#fb7185]'
                        : 'text-[#b8b1b3] hover:bg-white/[0.08] hover:text-white'
                    }`}
                  >
                    {compactMode ? <List className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            )}

            {!isFilmMode && totalEps > 0 && watchedCountInSeason > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-white/[0.04]">
                <div
                  className="h-full bg-[#e11d48] transition-[width] duration-300"
                  style={{ width: `${Math.min(100, Math.round((watchedCountInSeason / totalEps) * 100))}%` }}
                />
              </div>
            )}
          </div>

          {!isFilmMode && (
            <div className="border-b border-white/[0.06] px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                {useChunks && chunkOptions.length > 1 && (
                  <div className="relative shrink-0 w-[124px] sm:w-[136px] lg:w-[118px] xl:w-[132px]">
                    <select
                      aria-label="Select episode range"
                      value={safeChunk}
                      onChange={(e) => setActiveEpChunk(Number(e.target.value))}
                      className="min-h-[40px] lg:h-9 w-full appearance-none rounded-lg border border-white/[0.09] bg-white/[0.04] pl-3 pr-7 text-xs font-semibold text-white tabular-nums transition-colors hover:bg-white/[0.07] focus:border-[#e11d48]/70 cursor-pointer"
                    >
                      {chunkOptions.map((c) => (
                        <option key={c.idx} value={c.idx} className="bg-[#14141c] text-white">
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9e989a]" />
                  </div>
                )}
                <form
                  onSubmit={handleJumpSubmit}
                  className="flex min-w-0 flex-1 items-center rounded-lg border border-white/[0.09] bg-white/[0.04] p-0.5 transition-colors focus-within:border-[#e11d48]/70 focus-within:bg-white/[0.06]"
                  noValidate
                >
                  <input
                    type="number"
                    min={minEpNum}
                    max={Math.max(minEpNum, maxEpNum)}
                    value={jumpInput}
                    onChange={(e) => {
                      setJumpInput(e.target.value);
                      setJumpMessage('');
                      setJumpErr(false);
                    }}
                    placeholder={totalEps ? `Jump (${minEpNum}–${maxEpNum})` : 'Jump to ep #'}
                    disabled={totalEps === 0}
                    aria-label="Jump to episode number"
                    className="min-h-[34px] lg:h-8 w-full min-w-0 bg-transparent px-2.5 text-xs xl:text-[13px] text-white placeholder:text-[#7f797c] focus:outline-none disabled:opacity-45 tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <button
                    type="submit"
                    disabled={totalEps === 0}
                    className="min-h-[34px] lg:h-8 shrink-0 rounded-md bg-[#e11d48]/18 px-3.5 text-xs font-semibold text-[#fda4af] hover:bg-[#e11d48] hover:text-white disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Go
                  </button>
                </form>
              </div>
              {jumpMessage && (
                <p className={`mt-1.5 text-[11px] xl:text-xs ${jumpErr ? 'text-[#fda4af]' : 'text-[#9e989a]'}`}>
                  {jumpMessage}
                </p>
              )}
            </div>
          )}

          <div className="episode-scroll flex-1 overflow-y-auto p-3">
            {isFilmMode ? (
              <div className="p-2 space-y-2.5">
                <strong className="block text-sm xl:text-base font-semibold text-white">{currentTitle.title}</strong>
                <p className="text-xs xl:text-sm leading-relaxed text-[#a8a2a5]">
                  {currentTitle.overview || 'Feature presentation. Select an available source to begin playback.'}
                </p>
              </div>
            ) : epError ? (
              <div className="p-3 space-y-3">
                <p className="text-xs xl:text-sm text-[#fda4af]">Could not load released episode data.</p>
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="min-h-[44px] w-full rounded-lg border border-white/15 bg-[#17171c] py-2 text-xs xl:text-sm font-medium text-white hover:border-[#e11d48] cursor-pointer"
                >
                  Retry episode data
                </button>
              </div>
            ) : !epLoading && totalEps === 0 ? (
              <p className="p-3 text-xs xl:text-sm text-[#9e989a]">No released episodes are available yet.</p>
            ) : compactMode ? (
              <div className="space-y-3">
                <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 lg:grid-cols-5 gap-1.5">
                  {displayList.map((entry) => {
                    const isAnime = currentTitle.kind === 'Anime';
                    const epNum = isAnime ? Number(entry) : Number((entry as TMDBEpisode).episode_number);
                    const seasonNum = isAnime ? 1 : currentTitle.season;
                    const selected = epNum === Number(currentTitle.episode);
                    const isWatched = Boolean(watchedSet[episodeWatchEntryKey(seasonNum, epNum)]);
                    return (
                      <button
                        key={epNum}
                        ref={selected ? activeEpisodeBtnRef : null}
                        data-tv-initial={selected ? 'true' : undefined}
                        type="button"
                        onClick={() => handleSelectEpisode(epNum)}
                        title={`Episode ${epNum}${isWatched ? ' (Watched)' : ''}`}
                        className={`relative min-h-[44px] xl:h-11 rounded-lg border text-xs xl:text-sm font-semibold tabular-nums transition-colors cursor-pointer ${
                          selected
                            ? 'border-[#e11d48] bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.4)]'
                            : isWatched
                              ? 'border-white/[0.06] bg-white/[0.025] text-[#8e888a] hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                              : 'border-white/[0.07] bg-white/[0.04] text-[#ece7e8] hover:border-white/22 hover:bg-white/[0.09] hover:text-white'
                        }`}
                      >
                        {String(epNum).padStart(2, '0')}
                        {isWatched && !selected && (
                          <Check className="absolute top-1 right-1 h-2.5 w-2.5 text-[#fb7185]" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>

                {!useChunks && visibleLimit < totalEps && (
                  <button
                    type="button"
                    onClick={() => setEpLimit((l) => l + 48)}
                    className="min-h-[44px] w-full rounded-lg border border-white/12 bg-white/[0.04] py-2.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-[#e11d48]/60 hover:bg-white/[0.07] hover:text-white transition-colors cursor-pointer"
                  >
                    Load {Math.min(48, totalEps - visibleLimit)} more episodes
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div
                  className={
                    currentTitle.kind === 'Anime' &&
                    !displayList.some((entry) => Boolean(animeEpMeta[Number(entry)]?.image || animeEpMeta[Number(entry)]?.title))
                      ? 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-1 gap-1.5'
                      : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2'
                  }
                >
                  {displayList.map((entry) => {
                    const isAnime = currentTitle.kind === 'Anime';
                    const epNum = isAnime ? Number(entry) : Number((entry as TMDBEpisode).episode_number);
                    const epObj = isAnime ? null : (entry as TMDBEpisode);
                    const epMeta = isAnime ? animeEpMeta[epNum] : undefined;
                    const seasonNum = isAnime ? 1 : currentTitle.season;
                    const selected = epNum === Number(currentTitle.episode);
                    const isWatched = Boolean(watchedSet[episodeWatchEntryKey(seasonNum, epNum)]);
                    const realEpisodeStill = isAnime
                      ? epMeta?.image || ''
                      : epObj?.still_path
                        ? `https://image.tmdb.org/t/p/w300${epObj.still_path}`
                        : '';
                    const displayTitle = isAnime
                      ? epMeta?.title || `Episode ${epNum}`
                      : epObj?.name || `Episode ${epNum}`;
                    const runtimeMin = isAnime ? epMeta?.runtime || 0 : Number((epObj as any)?.runtime) || 0;
                    const hasRealTitle = isAnime ? Boolean(epMeta?.title) : true;
                    const compactRow = isAnime && !realEpisodeStill && !hasRealTitle;

                    return (
                      <div
                        key={epNum}
                        className={`group flex items-center rounded-xl border transition-colors ${
                          compactRow ? 'gap-1.5 px-2 py-1.5' : 'gap-2 p-2'
                        } ${
                          selected
                            ? 'border-[#e11d48]/50 bg-[#e11d48]/[0.11]'
                            : 'border-white/[0.045] bg-white/[0.025] hover:border-white/[0.13] hover:bg-white/[0.06]'
                        }`}
                      >
                        <button
                          ref={selected ? activeEpisodeBtnRef : null}
                          data-tv-initial={selected ? 'true' : undefined}
                          type="button"
                          title={epMeta?.overview || displayTitle}
                          onClick={() => handleSelectEpisode(epNum)}
                          className={`flex flex-1 min-w-0 items-center rounded-lg text-left cursor-pointer ${
                            compactRow ? 'min-h-[40px] gap-2.5' : 'min-h-[44px] gap-3'
                          }`}
                        >
                          <EpisodeThumb
                            epNum={epNum}
                            src={realEpisodeStill}
                            selected={selected}
                            isWatched={isWatched}
                            size="md"
                          />

                          <div className="min-w-0 flex-1">
                            {!hasRealTitle ? (
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`text-[13px] xl:text-sm font-semibold truncate ${
                                    selected ? 'text-white' : isWatched ? 'text-[#9e989a]' : 'text-[#ece7e8]'
                                  }`}
                                >
                                  {displayTitle}
                                </span>
                                {selected && (
                                  <span className="shrink-0 text-[11px] font-medium text-[#fb7185] whitespace-nowrap">
                                    Playing
                                  </span>
                                )}
                                {!selected && isWatched && (
                                  <span className="shrink-0 text-[11px] text-[#8e888a] whitespace-nowrap">
                                    Watched
                                  </span>
                                )}
                              </div>
                            ) : (
                              <>
                                <div
                                  className={`text-[13px] xl:text-sm font-semibold leading-snug line-clamp-1 ${
                                    selected ? 'text-white' : isWatched ? 'text-[#a8a2a5]' : 'text-[#f2eeef]'
                                  }`}
                                >
                                  {displayTitle}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] xl:text-xs text-[#918b8e] tabular-nums">
                                  <span>
                                    {isAnime
                                      ? `EP ${String(epNum).padStart(2, '0')}`
                                      : `S${String(seasonNum).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`}
                                  </span>
                                  {runtimeMin > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{`${runtimeMin}m`}</span>
                                    </>
                                  )}
                                  {selected && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-semibold text-[#fb7185]">Playing</span>
                                    </>
                                  )}
                                  {!selected && isWatched && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-[#9e989a]">Watched</span>
                                    </>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        </button>

                        <button
                          type="button"
                          data-card-action="true"
                          aria-pressed={isWatched}
                          aria-label={isWatched ? `Mark episode ${epNum} unwatched` : `Mark episode ${epNum} watched`}
                          title={isWatched ? 'Watched · click to clear' : 'Mark watched'}
                          onClick={() => onToggleEpisodeWatched(currentTitle, seasonNum, epNum)}
                          className={`grid shrink-0 place-items-center rounded-lg border transition-colors cursor-pointer ${
                            compactRow ? 'h-9 w-9' : 'h-10 w-10 lg:h-9 lg:w-9'
                          } ${
                            isWatched
                              ? 'border-[#e11d48]/40 bg-[#e11d48]/15 text-[#fb7185]'
                              : 'border-transparent bg-transparent text-[#6f696c] hover:border-white/12 hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {!useChunks && visibleLimit < totalEps && (
                  <button
                    type="button"
                    onClick={() => setEpLimit((l) => l + 24)}
                    className="mt-2 min-h-[44px] w-full rounded-xl border border-white/12 bg-white/[0.04] py-2.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-[#e11d48]/60 hover:bg-white/[0.07] hover:text-white transition-colors cursor-pointer"
                  >
                    Load {Math.min(24, totalEps - visibleLimit)} more episodes
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      <OfflineDownloadModal
        open={downloadModalOpen}
        title={currentTitle.title}
        episodeLabel={episodeLabel}
        audioTrack={audioTrack}
        isAnime={currentTitle.kind === 'Anime'}
        loading={downloadQualityLoading}
        error={downloadQualityError}
        options={downloadQualityOptions}
        servers={downloadServers}
        selectedServerId={downloadSelectedServerId}
        onSelectServer={(id) => {
          downloadManualServerPickRef.current = true;
          setDownloadSelectedServerId(id);
        }}
        onRecheckServers={() => void handleOpenOfflineQualityPicker()}
        externalDownloads={downloadExternalLinks}
        alreadySavedQuality={
          currentOfflineRecord?.status === 'completed' ? currentOfflineRecord.quality : undefined
        }
        onSelect={(opt, srvId) => void handleConfirmOfflineDownload(opt, srvId)}
        onRetry={() => void handleOpenOfflineQualityPicker()}
        onExportMp4={(srv, opt) => void handleStartMp4Download(srv, opt)}
        onImportLocalVideo={async (file, onProgress) => {
          const rec = await importLocalVideoIntoVault({
            file,
            id: currentOfflineId,
            watchIdentity,
            title: currentTitle.title,
            kind: currentTitle.kind,
            format: currentTitle.format,
            season: currentTitle.season,
            episode: currentTitle.episode,
            episodeLabel,
            poster: currentTitle.poster || '',
            year: currentTitle.year || '',
            genres: currentTitle.genres || [],
            quality: 'Local',
            durationSeconds: currentTitle.durationSeconds || 0,
            onProgress,
          });
          await listOfflineDownloads();
          onShowToast(
            `Encrypted "${rec.title}" into DIYNOSK (${rec.storageBackend === 'opfs' ? 'OPFS' : 'IndexedDB'})`
          );
        }}
        onClose={() => {
          downloadProbeAbortRef.current?.abort();
          setDownloadModalOpen(false);
        }}
      />
    </section>
  );
};
