import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  HelpCircle,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  Play,
  RectangleHorizontal,
  RotateCw,
  Share2,
  SkipForward,
  X,
} from 'lucide-react';
import type { AnimeAudioTrack, CurrentPlayerTitle, PlayerSourceId, TMDBEpisode, TMDBSeason } from '../types/media';
import { fetchAnimeReleasedCount, fetchTMDBSeasonEpisodes, fetchTMDBSeasons, trustedArtworkUrl } from '../services/catalogApi';
import { getPlayerSourceInfo } from '../services/playerProviders';
import { copyTextToClipboard, episodeWatchEntryKey, episodeWatchIdentity } from '../services/storage';

interface WatchViewProps {
  currentTitle: CurrentPlayerTitle;
  watchedMap: Record<string, Record<string, number>>;
  onBack: () => void;
  onUpdateTitleState: (updater: (prev: CurrentPlayerTitle) => CurrentPlayerTitle) => void;
  onProgressTick: (pos: { season?: number; episode?: number; currentTime?: number; duration?: number }, force?: boolean) => void;
  onEpisodeEnded: () => void;
  onToggleEpisodeWatched: (item: CurrentPlayerTitle, season: number, episode: number) => void;
  onShowToast: (msg: string) => void;
}

const SOURCES: PlayerSourceId[] = [
  'vidrift',
  'vidcloud',
  'animeembed',
  'megavid',
  'vidy',
  'vidnest',
  'vidprime',
  'vidrock',
  'vidlink',
  'vidsrc',
];

export const WatchView: React.FC<WatchViewProps> = ({
  currentTitle,
  watchedMap,
  onBack,
  onUpdateTitleState,
  onProgressTick,
  onEpisodeEnded,
  onToggleEpisodeWatched,
  onShowToast,
}) => {
  const [activeSource, setActiveSource] = useState<PlayerSourceId>(
    currentTitle.sourceProvider || 'vidrift'
  );
  const [embedded, setEmbedded] = useState(true);
  const [streamReloadKey, setStreamReloadKey] = useState(0);
  const [theaterMode, setTheaterMode] = useState(false);
  const [seasons, setSeasons] = useState<TMDBSeason[]>([]);
  const [tmdbEpisodes, setTmdbEpisodes] = useState<TMDBEpisode[]>([]);
  const [animeEpisodeCount, setAnimeEpisodeCount] = useState(0);
  const [epLoading, setEpLoading] = useState(false);
  const [epError, setEpError] = useState(false);
  const [epOrder, setEpOrder] = useState<1 | -1>(1);
  const [compactMode, setCompactMode] = useState(false);
  const [epLimit, setEpLimit] = useState(24);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpMessage, setJumpMessage] = useState('');
  const [jumpErr, setJumpErr] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [audioTrack, setAudioTrack] = useState<AnimeAudioTrack>('sub');
  const [playbackConfirmed, setPlaybackConfirmed] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [stallPromptDismissed, setStallPromptDismissed] = useState(false);
  const [showStallHint, setShowStallHint] = useState(false);
  const [streamHelpOpen, setStreamHelpOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const activeEpisodeBtnRef = useRef<HTMLButtonElement | null>(null);

  const isAnimeMovie = currentTitle.kind === 'Anime' && currentTitle.format === 'MOVIE';
  const isFilmMode = currentTitle.kind === 'Film' || isAnimeMovie;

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
      currentTitle.kind,
      currentTitle.source,
      currentTitle.apiId,
      currentTitle.anilistId,
      currentTitle.malId,
      currentTitle.format,
      currentTitle.season,
      currentTitle.episode,
      lockedResumeSeconds,
    ]
  );

  // Resolve compatible source whenever title/episode changes without reloading on progress ticks
  const sourceInfo = getPlayerSourceInfo(activeSource, lockedTitleForUrl, audioTrack);
  const effectiveSource: PlayerSourceId | null = sourceInfo.url
    ? activeSource
    : SOURCES.find((s) => getPlayerSourceInfo(s, lockedTitleForUrl, audioTrack).url) || null;
  const effectiveInfo = effectiveSource
    ? getPlayerSourceInfo(effectiveSource, lockedTitleForUrl, audioTrack)
    : sourceInfo;

  const nextAvailableServer = useMemo(() => {
    const valid = SOURCES.filter((src) => {
      const filmSeriesOnly = src === 'vidsrc' || src === 'vidlink' || src === 'vidrock' || src === 'vidprime';
      const animeOnly = src === 'vidcloud' || src === 'animeembed' || src === 'megavid';
      const hidden =
        (filmSeriesOnly && !['Film', 'Series'].includes(currentTitle.kind)) ||
        (animeOnly && currentTitle.kind !== 'Anime');
      if (hidden) return false;
      return Boolean(getPlayerSourceInfo(src, lockedTitleForUrl, audioTrack).url);
    });
    if (valid.length <= 1 || !effectiveSource) return null;
    const idx = valid.indexOf(effectiveSource);
    const nextId = valid[(idx + 1) % valid.length];
    return {
      id: nextId,
      label: getPlayerSourceInfo(nextId, lockedTitleForUrl, audioTrack).label,
    };
  }, [currentTitle.kind, lockedTitleForUrl, audioTrack, effectiveSource]);

  useEffect(() => {
    setActiveSource(currentTitle.sourceProvider || 'vidrift');
  }, [currentTitle.kind, currentTitle.apiId, currentTitle.anilistId, currentTitle.malId]);

  useEffect(() => {
    if (effectiveSource && effectiveSource !== activeSource) {
      setActiveSource(effectiveSource);
    }
    if (effectiveSource && currentTitle.sourceProvider !== effectiveSource) {
      onUpdateTitleState((prev) => ({ ...prev, sourceProvider: effectiveSource }));
    }
  }, [effectiveSource, activeSource]);

  const activeStreamKey = `${effectiveInfo.url}:${streamReloadKey}`;

  useEffect(() => {
    setPlaybackConfirmed(false);
    setFrameLoaded(false);
    setStallPromptDismissed(false);
    setShowStallHint(false);
  }, [activeStreamKey]);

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
    if (currentTitle.kind === 'Anime' && audioTrack === 'dub') {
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
  }, [nextAvailableServer, currentTitle.kind, audioTrack, lockedTitleForUrl, onUpdateTitleState, onShowToast]);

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
    if (!isFilmMode && nextTarget && embedded) {
      setAutoNextCountdown((prev) => (prev === null ? 8 : prev));
    }
  }, [onEpisodeEnded, isFilmMode, nextTarget, embedded]);

  // Listen for player postMessages
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow || !event.data) return;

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

      if (
        (event.origin === 'https://www.vidy.st' || event.origin === 'https://vidy.st') &&
        effectiveSource === 'vidy'
      ) {
        if (msg.type !== 'PLAYER_EVENT') return;
        const data = msg.data && typeof msg.data === 'object' ? (msg.data as Record<string, any>) : {};
        const eventName = String(data.event || '').toLowerCase();
        if (!['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) return;
        setPlaybackConfirmed(true);
        onProgressTick(
          {
            season: data.season,
            episode: data.episode,
            currentTime: data.currentTime ?? data.timestamp,
            duration: data.duration,
          },
          eventName !== 'timeupdate' && eventName !== 'play'
        );
        if (eventName === 'ended') triggerEnded();
        return;
      }

      if (event.origin === 'https://vidrock.net' && effectiveSource === 'vidrock') {
        if (msg.type !== 'PLAYER_EVENT') return;
        const info = msg.data && typeof msg.data === 'object' ? msg.data : {};
        const status = String(info.event || '').toLowerCase();
        if (!['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(status)) return;
        setPlaybackConfirmed(true);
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
        setPlaybackConfirmed(true);
        if (msg.type === 'vidrift:episode') {
          onProgressTick({ season: msg.season, episode: msg.episode }, true);
        } else if (
          msg.type === 'vidrift:progress' ||
          msg.type === 'vidrift:paused' ||
          msg.type === 'vidrift:ended'
        ) {
          onProgressTick(msg, msg.type !== 'vidrift:progress');
        }
        if (msg.type === 'vidrift:ended') triggerEnded();
        else if (msg.type === 'vidrift:exit') onBack();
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
        const status = String(detail.player_status || '').toLowerCase();
        setPlaybackConfirmed(true);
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
          setPlaybackConfirmed(true);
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

      if (event.origin === 'https://vidnest.fun' && effectiveSource === 'vidnest') {
        const payload = event.data;
        if (!payload || typeof payload !== 'object' || payload.type !== 'PLAYER_EVENT') return;
        const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
        const eventName = String(data.event || '').toLowerCase();
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          setPlaybackConfirmed(true);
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

      if (event.origin === 'https://vidprime.top' && effectiveSource === 'vidprime') {
        const payload = event.data;
        if (!payload || typeof payload !== 'object' || payload.source !== 'vidprime-player') return;
        const eventName = String(payload.event || '').toLowerCase();
        if (['play', 'pause', 'seeked', 'timeupdate', 'ended'].includes(eventName)) {
          setPlaybackConfirmed(true);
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
          triggerEnded();
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [effectiveSource, currentTitle.kind, currentTitle.apiId, currentTitle.anilistId, onProgressTick, triggerEnded, advanceToNextEpisode, onBack]);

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
          const count = await fetchAnimeReleasedCount(currentTitle.anilistId, controller.signal);
          if (cancelled) return;
          setAnimeEpisodeCount(count);
          onUpdateTitleState((prev) => ({ ...prev, episodes: count }));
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
            episodes: eps.length,
            episode: eps.some((e) => Number(e.episode_number) === Number(prev.episode))
              ? prev.episode
              : Number(eps[0]?.episode_number || 1),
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
  }, [currentTitle.title, currentTitle.kind, currentTitle.apiId, currentTitle.anilistId, currentTitle.season, isFilmMode, retryNonce]);

  const totalEps = currentTitle.kind === 'Anime' ? animeEpisodeCount : tmdbEpisodes.length;
  const effectiveLimit = Math.max(epLimit, Number(currentTitle.episode) || 24);
  const visibleLimit = Math.min(effectiveLimit, totalEps);
  const rawList =
    currentTitle.kind === 'Anime'
      ? Array.from({ length: totalEps }, (_, i) => i + 1)
      : tmdbEpisodes;
  const sliced = rawList.slice(0, visibleLimit);
  const displayList = epOrder === -1 ? [...sliced].reverse() : sliced;

  const watchIdentity = episodeWatchIdentity(currentTitle);
  const watchedSet = watchedMap[watchIdentity] || {};

  const episodeLabel =
    currentTitle.kind === 'Series'
      ? `Season ${currentTitle.season} · Episode ${currentTitle.episode}`
      : isFilmMode
        ? 'Feature film'
        : `Episode ${currentTitle.episode}`;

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
    if (!Number.isInteger(num) || num < 1 || num > totalEps) {
      setJumpErr(true);
      setJumpMessage(totalEps ? `Enter 1 to ${totalEps}.` : 'Episodes still loading.');
      return;
    }
    setJumpErr(false);
    setJumpMessage('');
    if (num > epLimit) setEpLimit(Math.ceil(num / 24) * 24);
    handleSelectEpisode(num);
    setJumpInput('');
  };

  const toggleFullscreen = useCallback(async () => {
    const stage = stageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (typeof stage.requestFullscreen === 'function') {
        await stage.requestFullscreen();
      } else {
        onShowToast('Full screen is not supported in this browser.');
      }
    } catch {
      onShowToast('Full screen is unavailable for this player.');
    }
  }, [onShowToast]);

  // Keyboard shortcuts (N next ep, P prev ep, T theater, F fullscreen, R reload)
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
      if (key === 'n' && nextTarget) {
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
      } else if (key === 'r' && effectiveInfo.url) {
        e.preventDefault();
        setStreamReloadKey((n) => n + 1);
        setEmbedded(true);
        onShowToast(`Reloading ${effectiveInfo.label}…`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [nextTarget, prevTarget, advanceToNextEpisode, goToEpisodeTarget, toggleFullscreen, effectiveInfo.url, effectiveInfo.label, onShowToast]);

  const handleSelectAudioTrack = (track: AnimeAudioTrack) => {
    setAudioTrack(track);
    if (track === 'dub' && effectiveSource && !getPlayerSourceInfo(effectiveSource, lockedTitleForUrl, 'dub').supportsDubToggle) {
      setActiveSource('vidcloud');
      onUpdateTitleState((prev) => ({ ...prev, sourceProvider: 'vidcloud' }));
      onShowToast('Switched to VidCloud (Dub)');
    } else {
      onShowToast(track === 'dub' ? 'Switched audio to Dub' : 'Switched audio to Sub');
    }
  };

  const statusText = !effectiveInfo.url
    ? `${effectiveInfo.reason} Switch server or reload if playback stalls.`
    : effectiveInfo.subtitleMode === 'arabic_auto'
      ? `${effectiveInfo.label} · Arabic subtitles requested by default when available · Shortcuts: N next, P prev, T theater, F fullscreen, R reload.`
      : effectiveSource === 'vidy' && currentTitle.kind === 'Anime'
        ? `${effectiveInfo.label} · Select Arabic in CC if available (VidRift requests Arabic automatically) · Click the speaker icon inside Vidy if muted.`
        : `${effectiveInfo.label} · Select Arabic in the player CC menu if available (${currentTitle.kind === 'Anime' ? 'VidRift' : 'VidRift, VidSrc & VidRock'} request Arabic by default) · Shortcuts: N next, P prev, T theater, F fullscreen, R reload.`;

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
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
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
              <span>{episodeLabel}</span>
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
        </div>
      </div>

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
            className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.1] bg-[#040406] grid place-items-center shadow-[0_24px_70px_rgba(0,0,0,0.85)]"
          >
            {embedded && effectiveInfo.url ? (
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
                referrerPolicy="strict-origin-when-cross-origin"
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

            {/* Automatic Next Episode Countdown Overlay */}
            {autoNextCountdown !== null && nextTarget && embedded && (
              <div
                role="dialog"
                aria-label="Up next episode"
                className="absolute bottom-4 right-4 z-20 w-[min(90%,340px)] rounded-xl border border-white/15 bg-[#0d0d12]/95 p-3.5 backdrop-blur-xl shadow-[0_20px_50px_rgba(0,0,0,0.85)]"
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

          {/* Stream Troubleshooting & One-Tap Server Fallback Helper */}
          {(showStallHint || streamHelpOpen || !effectiveInfo.url) && (
            <div
              role="status"
              className="mt-3 rounded-xl border border-amber-500/30 bg-[#17130d] px-4 py-3 text-xs xl:text-sm text-amber-100 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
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
                  {nextAvailableServer && (
                    <button
                      type="button"
                      onClick={handleTryNextServer}
                      className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 py-1.5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Try {nextAvailableServer.label}</span>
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
          <div className="mt-4 rounded-2xl border border-white/[0.08] bg-[#101015] p-4 xl:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs xl:text-sm text-[#c5bfc2] tabular-nums">
                <span>
                  {[currentTitle.year, currentTitle.source, currentTitle.rating ? `★ ${currentTitle.rating}` : '']
                    .filter(Boolean)
                    .join(' · ') || currentTitle.kind}
                </span>

                {currentTitle.kind === 'Anime' && (
                  <div
                    role="group"
                    aria-label="Anime audio track"
                    className="inline-flex items-center rounded-xl border border-white/[0.08] bg-[#16161d] p-0.5"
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
                  className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.07] bg-[#16161d] p-1"
                >
                  {SOURCES.map((src) => {
                    const filmSeriesOnly = src === 'vidsrc' || src === 'vidlink' || src === 'vidrock' || src === 'vidprime';
                    const animeOnly = src === 'vidcloud' || src === 'animeembed' || src === 'megavid';
                    const hidden =
                      (filmSeriesOnly && !['Film', 'Series'].includes(currentTitle.kind)) ||
                      (animeOnly && currentTitle.kind !== 'Anime');
                    if (hidden) return null;
                    const info = getPlayerSourceInfo(src, lockedTitleForUrl, audioTrack);
                    const selected = effectiveSource === src && Boolean(info.url);
                    return (
                      <button
                        key={src}
                        type="button"
                        data-tv-initial={isFilmMode && selected ? 'true' : undefined}
                        disabled={!info.url}
                        aria-pressed={selected}
                        onClick={() => {
                          if (currentTitle.kind === 'Anime' && audioTrack === 'dub' && !info.supportsDubToggle) {
                            setAudioTrack('sub');
                            onShowToast(`${info.label} plays Sub · Switched audio to Sub`);
                          }
                          setActiveSource(src);
                          setEmbedded(true);
                          onUpdateTitleState((prev) => ({ ...prev, sourceProvider: src }));
                        }}
                        className={`min-h-[44px] lg:min-h-[38px] xl:min-h-[40px] rounded-lg px-3 sm:px-3.5 xl:px-4 text-xs xl:text-sm font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                          selected
                            ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.38)]'
                            : 'text-[#b9b3b6] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        {info.label}
                      </button>
                    );
                  })}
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

            <p className={`text-xs xl:text-sm leading-relaxed ${!effectiveInfo.url ? 'text-[#fda4af]' : 'text-[#958f93]'}`}>
              {statusText}
            </p>
          </div>
        </div>

        {/* Episodes / About Panel */}
        <aside className="flex flex-col rounded-2xl border border-white/[0.08] bg-[#101015] overflow-hidden max-h-[460px] sm:max-h-[520px] lg:max-h-[calc(100vh-140px)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3.5">
            <div className="min-w-0">
              <h2 className="font-display text-base xl:text-lg font-bold text-white">
                {isFilmMode ? 'About this title' : 'Episodes'}
              </h2>
              <p className="text-xs xl:text-sm text-[#9e989a] truncate tabular-nums">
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
                  <select
                    aria-label="Select season"
                    value={currentTitle.season}
                    onChange={(e) => {
                      const nextSeason = Number(e.target.value);
                      setEpLimit(24);
                      onUpdateTitleState((prev) => ({
                        ...prev,
                        season: nextSeason,
                        episode: 1,
                        watchedSeconds: 0,
                        durationSeconds: 0,
                        resumePending: false,
                      }));
                    }}
                    className="min-h-[44px] md:h-9 xl:h-10 max-w-[130px] rounded-lg border border-white/15 bg-[#191921] px-2.5 text-xs xl:text-sm text-white focus:border-[#e11d48]"
                  >
                    {seasons.map((s) => (
                      <option key={s.season_number} value={s.season_number}>
                        {s.name || `Season ${s.season_number}`}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setEpOrder((o) => (o === 1 ? -1 : 1))}
                  aria-label="Reverse episode order"
                  title="Reverse episode order"
                  className="grid h-11 w-11 lg:h-9 lg:w-9 xl:h-10 xl:w-10 place-items-center rounded-lg bg-[#191921] text-[#d4ced0] hover:bg-[#24242e] hover:text-white transition-colors cursor-pointer"
                >
                  <ArrowUpDown className="h-4 w-4" />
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
                  className={`grid h-11 w-11 lg:h-9 lg:w-9 xl:h-10 xl:w-10 place-items-center rounded-lg transition-colors cursor-pointer ${
                    compactMode
                      ? 'bg-[#e11d48]/20 text-[#fb7185]'
                      : 'bg-[#191921] text-[#d4ced0] hover:bg-[#24242e] hover:text-white'
                  }`}
                >
                  {compactMode ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
                </button>
              </div>
            )}
          </div>

          {!isFilmMode && (
            <div className="border-b border-white/[0.06] px-3.5 py-2.5">
              <form onSubmit={handleJumpSubmit} className="flex items-center gap-2" noValidate>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, totalEps)}
                  value={jumpInput}
                  onChange={(e) => {
                    setJumpInput(e.target.value);
                    setJumpMessage('');
                    setJumpErr(false);
                  }}
                  placeholder={totalEps ? `Jump to ep (1–${totalEps})` : 'Jump to ep #'}
                  disabled={totalEps === 0}
                  aria-label="Jump to episode number"
                  className="min-h-[44px] lg:h-9 xl:h-10 w-full rounded-lg border border-white/12 bg-[#16161d] px-3 text-xs xl:text-sm text-white placeholder:text-[#7f797c] focus:border-[#e11d48] disabled:opacity-45"
                />
                <button
                  type="submit"
                  disabled={totalEps === 0}
                  className="min-h-[44px] lg:h-9 xl:h-10 shrink-0 rounded-lg border border-[#e11d48]/40 bg-[#e11d48]/15 px-4 text-xs xl:text-sm font-semibold text-white hover:bg-[#e11d48] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  Go
                </button>
              </form>
              {jumpMessage && (
                <p className={`mt-1.5 text-[11px] xl:text-xs ${jumpErr ? 'text-[#fda4af]' : 'text-[#9e989a]'}`}>
                  {jumpMessage}
                </p>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-3 xl:p-3.5">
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
                <div className="grid grid-cols-5 sm:grid-cols-7 md:grid-cols-9 lg:grid-cols-4 gap-2">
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
                            ? 'border-[#e11d48] bg-[#e11d48] text-white shadow-[0_4px_12px_rgba(225,29,72,0.35)]'
                            : isWatched
                              ? 'border-white/[0.08] bg-[#181822] text-[#a8a2a5] hover:border-white/25 hover:text-white'
                              : 'border-white/[0.08] bg-[#15151c] text-[#e4dfe0] hover:border-white/25 hover:bg-[#1d1d26] hover:text-white'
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

                {visibleLimit < totalEps && (
                  <button
                    type="button"
                    onClick={() => setEpLimit((l) => l + 48)}
                    className="min-h-[44px] w-full rounded-lg border border-white/15 bg-[#17171c] py-2.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white cursor-pointer"
                  >
                    Load {Math.min(48, totalEps - visibleLimit)} more episodes
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                  {displayList.map((entry) => {
                    const isAnime = currentTitle.kind === 'Anime';
                    const epNum = isAnime ? Number(entry) : Number((entry as TMDBEpisode).episode_number);
                    const epObj = isAnime ? null : (entry as TMDBEpisode);
                    const seasonNum = isAnime ? 1 : currentTitle.season;
                    const selected = epNum === Number(currentTitle.episode);
                    const isWatched = Boolean(watchedSet[episodeWatchEntryKey(seasonNum, epNum)]);
                    // Only show episode stills when real episode artwork exists (no repetitive anime cover clones)
                    const realEpisodeStill = epObj?.still_path ? `https://image.tmdb.org/t/p/w300${epObj.still_path}` : '';

                    return (
                      <div
                        key={epNum}
                        className={`group flex items-center gap-2 rounded-xl border p-2 transition-colors ${
                          selected
                            ? 'border-[#e11d48]/55 bg-[#201419]'
                            : 'border-white/[0.05] bg-[#14141b]/70 hover:border-white/[0.12] hover:bg-[#191922]'
                        }`}
                      >
                        <button
                          ref={selected ? activeEpisodeBtnRef : null}
                          data-tv-initial={selected ? 'true' : undefined}
                          type="button"
                          onClick={() => handleSelectEpisode(epNum)}
                          className="flex min-h-[44px] flex-1 min-w-0 items-center gap-3 rounded-lg text-left cursor-pointer"
                        >
                          {realEpisodeStill ? (
                            <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-[#181820]">
                              <img
                                src={realEpisodeStill}
                                alt=""
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                              {selected && (
                                <span className="absolute inset-0 grid place-items-center bg-black/45">
                                  <Play className="h-3.5 w-3.5 fill-white text-white" />
                                </span>
                              )}
                            </div>
                          ) : (
                            <div
                              className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg text-xs xl:text-sm font-bold tabular-nums transition-colors ${
                                selected
                                  ? 'bg-[#e11d48] text-white'
                                  : isWatched
                                    ? 'bg-white/[0.05] text-[#8e888a]'
                                    : 'bg-white/[0.07] text-[#e4dfe0] group-hover:bg-white/[0.12]'
                              }`}
                            >
                              {selected ? <Play className="h-3.5 w-3.5 fill-current ml-0.5" /> : String(epNum).padStart(2, '0')}
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-[13px] xl:text-sm font-semibold truncate ${
                                selected ? 'text-white' : isWatched ? 'text-[#a8a2a5]' : 'text-[#e4dfe0]'
                              }`}
                            >
                              {isAnime ? `Episode ${epNum}` : epObj?.name || `Episode ${epNum}`}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] xl:text-xs text-[#8e888a] tabular-nums">
                              <span>
                                {isAnime ? `Ep ${String(epNum).padStart(2, '0')}` : `S${String(seasonNum).padStart(2, '0')} · E${String(epNum).padStart(2, '0')}`}
                              </span>
                              {selected && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-medium text-[#fb7185]">Playing</span>
                                </>
                              )}
                              {!selected && isWatched && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[#9e989a]">Watched</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          data-card-action="true"
                          aria-pressed={isWatched}
                          aria-label={isWatched ? `Mark episode ${epNum} unwatched` : `Mark episode ${epNum} watched`}
                          title={isWatched ? 'Watched · click to clear' : 'Mark watched'}
                          onClick={() => onToggleEpisodeWatched(currentTitle, seasonNum, epNum)}
                          className={`grid h-11 w-11 lg:h-9 lg:w-9 shrink-0 place-items-center rounded-lg border transition-colors cursor-pointer ${
                            isWatched
                              ? 'border-[#e11d48]/50 bg-[#e11d48]/18 text-[#fb7185]'
                              : 'border-transparent bg-transparent text-[#7d777a] hover:border-white/15 hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {visibleLimit < totalEps && (
                  <button
                    type="button"
                    onClick={() => setEpLimit((l) => l + 24)}
                    className="mt-2 min-h-[44px] w-full rounded-xl border border-white/12 bg-[#16161d] py-2.5 text-xs xl:text-sm font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                  >
                    Load {Math.min(24, totalEps - visibleLimit)} more episodes
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
};
