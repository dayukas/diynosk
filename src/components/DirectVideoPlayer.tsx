import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls, { type HlsConfig, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js';
import {
  Check,
  Download,
  FileDown,
  Gauge,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  PictureInPicture2,
  Play,
  RectangleHorizontal,
  RotateCcw,
  RotateCw,
  Server,
  Settings2,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { formatPlaybackTime } from '../services/storage';
import {
  buildProxiedMediaUrl,
  isHlsStreamUrl,
  OFFLINE_CACHE_NAME,
  type OfflineDownloadStatus,
} from '../services/offlineDownloads';
import { findActiveSkipSegment, type SkipSegment } from '../services/skipSegments';
import {
  DEFAULT_PLAYER_PREFS,
  shouldAutoSkipSegmentType,
  type PlayerPreferences,
} from '../services/playerPreferences';

export interface DirectQualityMirrorOption {
  id: string;
  label: string;
  quality: string;
  active: boolean;
  ready?: boolean;
}

interface DirectVideoPlayerProps {
  src: string;
  streamKey: string;
  isTvMode?: boolean;
  isOfflinePlayback?: boolean;
  offlineFormat?: 'mp4' | 'webm' | 'hls' | 'dash';
  offlineDecryptEntry?: (virtualPath: string) => Promise<ArrayBuffer | null>;
  offlineAttachToVideo?: (video: HTMLVideoElement) => () => void;
  initialResumeSeconds: number;
  skipSegments: SkipSegment[];
  isFilmMode: boolean;
  hasNextEpisode: boolean;
  qualityOptions?: DirectQualityMirrorOption[];
  onSelectQualityMirror?: (mirrorId: string) => void;
  arSubEnabled: boolean;
  onToggleArSub: () => void;
  activeServerLabel?: string;
  onOpenQuickSwitch?: (tab: 'servers' | 'subtitles' | 'playback') => void;
  playerPrefs?: PlayerPreferences;
  sleepAtEnd?: boolean;
  onSleepAtEndChange?: (enabled: boolean) => void;
  offlineStatus?: OfflineDownloadStatus | 'none';
  offlineProgressPercent?: number;
  onDownloadOffline?: () => void;
  onCancelDownload?: () => void;
  onDownloadMp4?: () => void;
  mp4Downloading?: boolean;
  mp4ProgressPercent?: number;
  onCancelMp4?: () => void;
  theaterMode: boolean;
  isFullscreen: boolean;
  onToggleTheater: () => void;
  onToggleFullscreen: () => void;
  onNextEpisode: () => void;
  onLoaded: () => void;
  onTimeSync: (time: number, duration: number, playing: boolean, isPeriodicTick: boolean) => void;
  onEnded: () => void;
  onError: () => void;
  onShowToast: (msg: string) => void;
  onRegisterMenuBackHandler?: (handler: (() => boolean) | null) => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const PLAYBACK_RATE_STORAGE_KEY = 'diynosk-playback-rate';

function loadSavedPlaybackRate(): number {
  try {
    const raw = Number(localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY));
    if (SPEED_OPTIONS.includes(raw as (typeof SPEED_OPTIONS)[number])) return raw;
  } catch {
    // ignore storage errors
  }
  return 1;
}

function createOfflineCacheHlsLoader(
  decryptEntry?: (virtualPath: string) => Promise<ArrayBuffer | null>
) {
  const BaseLoader = Hls.DefaultConfig.loader;
  return class OfflineCacheLoader extends BaseLoader {
    load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      let targetPath = context.url;
      try {
        targetPath = new URL(context.url, window.location.origin).pathname;
      } catch {
        // use raw context.url
      }
      if (!targetPath.startsWith('/offline-media/')) {
        super.load(context, config, callbacks);
        return;
      }

      this.context = context;
      this.stats.loading.start = performance.now();
      const isBinary = context.responseType === 'arraybuffer';

      const finishSuccess = (data: ArrayBuffer | string) => {
        if (this.stats.aborted) return;
        const size = isBinary ? (data as ArrayBuffer).byteLength : (data as string).length;
        this.stats.loaded = size;
        this.stats.total = size;
        this.stats.loading.first = performance.now();
        this.stats.loading.end = performance.now();
        callbacks.onSuccess({ url: context.url, data }, this.stats, context, null);
      };

      if (decryptEntry) {
        decryptEntry(targetPath)
          .then((buf) => {
            if (this.stats.aborted) return;
            if (!buf || buf.byteLength === 0) {
              callbacks.onError(
                { code: 404, text: 'Encrypted offline segment missing' },
                context,
                null,
                this.stats
              );
              return;
            }
            const data = isBinary ? buf : new TextDecoder('utf-8').decode(buf);
            finishSuccess(data);
          })
          .catch(() => {
            if (!this.stats.aborted) {
              callbacks.onError(
                { code: 500, text: 'Failed to decrypt offline segment' },
                context,
                null,
                this.stats
              );
            }
          });
        return;
      }

      if (typeof caches === 'undefined') {
        callbacks.onError({ code: 404, text: 'Offline cache unavailable' }, context, null, this.stats);
        return;
      }

      caches
        .open(OFFLINE_CACHE_NAME)
        .then((cache) => cache.match(targetPath))
        .then(async (res) => {
          if (this.stats.aborted) return;
          if (!res) {
            callbacks.onError({ code: 404, text: 'Offline segment missing' }, context, null, this.stats);
            return;
          }
          const data = isBinary ? await res.arrayBuffer() : await res.text();
          finishSuccess(data);
        })
        .catch(() => {
          if (!this.stats.aborted) {
            callbacks.onError({ code: 500, text: 'Failed to read offline cache' }, context, null, this.stats);
          }
        });
    }
  };
}

export const DirectVideoPlayer: React.FC<DirectVideoPlayerProps> = ({
  src,
  streamKey,
  isTvMode = false,
  isOfflinePlayback = false,
  offlineFormat,
  offlineDecryptEntry,
  offlineAttachToVideo,
  initialResumeSeconds,
  skipSegments,
  isFilmMode,
  hasNextEpisode,
  qualityOptions = [],
  onSelectQualityMirror,
  arSubEnabled,
  onToggleArSub,
  activeServerLabel,
  onOpenQuickSwitch,
  playerPrefs = DEFAULT_PLAYER_PREFS,
  sleepAtEnd = false,
  onSleepAtEndChange,
  offlineStatus = 'none',
  offlineProgressPercent = 0,
  onDownloadOffline,
  onCancelDownload,
  onDownloadMp4,
  mp4Downloading = false,
  mp4ProgressPercent = 0,
  onCancelMp4,
  theaterMode,
  isFullscreen,
  onToggleTheater,
  onToggleFullscreen,
  onNextEpisode,
  onLoaded,
  onTimeSync,
  onEnded,
  onError,
  onShowToast,
  onRegisterMenuBackHandler,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const surfaceRef = useRef<HTMLButtonElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const speedTriggerRef = useRef<HTMLButtonElement>(null);
  const qualityTriggerRef = useRef<HTMLButtonElement>(null);
  const sleepTriggerRef = useRef<HTMLButtonElement>(null);
  const autoSkippedIdsRef = useRef<Set<string>>(new Set());
  const hlsRef = useRef<Hls | null>(null);
  const scrubTrackRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const initialSeekStreamRef = useRef('');
  const pendingQualitySeekRef = useRef<number | null>(null);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState<number>(loadSavedPlaybackRate);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState<'speed' | 'quality' | 'sleep' | null>(null);
  const [hoverTime, setHoverTime] = useState<{ sec: number; leftPct: number } | null>(null);
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [activeHlsLevel, setActiveHlsLevel] = useState<number>(-1);
  const [useProxiedHlsFallback, setUseProxiedHlsFallback] = useState(false);
  const [useProxiedMp4Fallback, setUseProxiedMp4Fallback] = useState(false);
  const [sleepTargetAt, setSleepTargetAt] = useState<number | null>(null);
  const [sleepRemainMin, setSleepRemainMin] = useState(0);
  const [isPip, setIsPip] = useState(false);
  const pipSupported =
    typeof document !== 'undefined' && Boolean((document as any).pictureInPictureEnabled);

  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onTimeSyncRef = useRef(onTimeSync);
  onTimeSyncRef.current = onTimeSync;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const playingRef = useRef(playing);
  playingRef.current = playing;
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (!playingRef.current || openMenuRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (!playingRef.current || openMenuRef.current) return;
      if (hudRef.current && document.activeElement instanceof HTMLElement && hudRef.current.contains(document.activeElement)) {
        surfaceRef.current?.focus({ preventScroll: true });
      }
      setControlsVisible(false);
    }, isTvMode ? 3600 : 2800);
  }, [isTvMode]);

  useEffect(() => {
    setUseProxiedHlsFallback(false);
    setUseProxiedMp4Fallback(false);
    setHlsLevels([]);
    setActiveHlsLevel(-1);
    setBuffering(true);
    autoSkippedIdsRef.current.clear();
  }, [src, streamKey]);

  useEffect(() => {
    if (!playing || openMenu) {
      setControlsVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      return;
    }
    bumpControls();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [playing, openMenu, bumpControls]);

  useEffect(() => {
    if (!onRegisterMenuBackHandler) return;
    if (!openMenu) {
      onRegisterMenuBackHandler(null);
      return;
    }
    onRegisterMenuBackHandler(() => {
      const prevMenu = openMenu;
      setOpenMenu(null);
      window.requestAnimationFrame(() => {
        if (prevMenu === 'speed') speedTriggerRef.current?.focus({ preventScroll: true });
        if (prevMenu === 'quality') qualityTriggerRef.current?.focus({ preventScroll: true });
        if (prevMenu === 'sleep') sleepTriggerRef.current?.focus({ preventScroll: true });
      });
      return true;
    });
    return () => onRegisterMenuBackHandler(null);
  }, [openMenu, onRegisterMenuBackHandler]);

  useEffect(() => {
    if (!openMenu) return;
    const raf = window.requestAnimationFrame(() => {
      const panel = menuPanelRef.current;
      if (!panel) return;
      const checked =
        panel.querySelector<HTMLElement>('[aria-checked="true"], [data-tv-active="true"]') ||
        panel.querySelector<HTMLElement>('button:not(:disabled)');
      checked?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [openMenu]);

  // Attach video / HLS source cleanly
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !src) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const isYoruRoute = src.startsWith('/__yoru_offline__/media/');
    const useHls = offlineFormat === 'hls' || (!isOfflinePlayback && isHlsStreamUrl(src));

    if (useHls && Hls.isSupported()) {
      const hlsTarget = useProxiedHlsFallback ? buildProxiedMediaUrl(src) : src;
      const config: Partial<HlsConfig> = {
        enableWorker: true,
        lowLatencyMode: false,
      };
      if (isOfflinePlayback && offlineFormat === 'hls' && !isYoruRoute) {
        config.loader = createOfflineCacheHlsLoader(offlineDecryptEntry);
      } else if (useProxiedHlsFallback) {
        config.xhrSetup = (xhr, url) => {
          const proxied = buildProxiedMediaUrl(url);
          if (proxied !== url) {
            xhr.open('GET', proxied, true);
          }
        };
      }

      const hls = new Hls(config);
      hlsRef.current = hls;
      hls.loadSource(hlsTarget);
      hls.attachMedia(vid);

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const levels = data.levels.map((lvl, index) => ({
          index,
          label: lvl.height ? `${lvl.height}p` : `${Math.round((lvl.bitrate || 0) / 1000)}k`,
        }));
        setHlsLevels(levels);
        setActiveHlsLevel(hls.currentLevel);
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
        if (hls.autoLevelEnabled) {
          setActiveHlsLevel(-1);
        } else {
          setActiveHlsLevel(data.level);
        }
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (
          !isOfflinePlayback &&
          !useProxiedHlsFallback &&
          buildProxiedMediaUrl(src) !== src &&
          data.type === Hls.ErrorTypes.NETWORK_ERROR
        ) {
          setUseProxiedHlsFallback(true);
          return;
        }
        hls.destroy();
        hlsRef.current = null;
        onErrorRef.current();
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    // Managed MSE attach for offline DASH or large encrypted legacy fMP4 videos
    if (isOfflinePlayback && offlineFormat !== 'hls' && offlineAttachToVideo) {
      const detach = offlineAttachToVideo(vid);
      return () => {
        detach();
        try {
          vid.pause();
          vid.removeAttribute('src');
          vid.load();
        } catch {
          // ignore media element cleanup errors
        }
      };
    }

    vid.src = !isOfflinePlayback && useProxiedMp4Fallback ? buildProxiedMediaUrl(src) : src;
    vid.load();
    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (isOfflinePlayback) {
        try {
          vid.pause();
          vid.removeAttribute('src');
          vid.load();
        } catch {
          // ignore cleanup error
        }
      }
    };
  }, [
    src,
    streamKey,
    isOfflinePlayback,
    offlineFormat,
    offlineDecryptEntry,
    offlineAttachToVideo,
    useProxiedHlsFallback,
    useProxiedMp4Fallback,
  ]);

  // Apply playbackRate & mute/volume consistently
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = playbackRate;
    try {
      localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, String(playbackRate));
    } catch {
      // ignore storage errors
    }
  }, [playbackRate]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = muted;
    vid.volume = volume;
  }, [muted, volume]);

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    setOpenMenu(null);
    bumpControls();
    if (vid.paused) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [bumpControls]);

  const seekBy = useCallback(
    (delta: number) => {
      const vid = videoRef.current;
      if (!vid || !Number.isFinite(vid.duration)) return;
      const target = Math.max(0, Math.min(vid.duration, vid.currentTime + delta));
      vid.currentTime = target;
      setCurrentTime(target);
      bumpControls();
    },
    [bumpControls]
  );

  const seekTo = useCallback(
    (targetSec: number) => {
      const vid = videoRef.current;
      if (!vid) return;
      const maxDur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : targetSec + 10;
      const clamped = Math.max(0, Math.min(maxDur - 0.5, targetSec));
      vid.currentTime = clamped;
      setCurrentTime(clamped);
      bumpControls();
    },
    [bumpControls]
  );

  const stepSpeed = useCallback(
    (dir: 1 | -1) => {
      const idx = SPEED_OPTIONS.indexOf(playbackRate as (typeof SPEED_OPTIONS)[number]);
      const baseIdx = idx >= 0 ? idx : 2;
      const nextIdx = Math.max(0, Math.min(SPEED_OPTIONS.length - 1, baseIdx + dir));
      const nextRate = SPEED_OPTIONS[nextIdx];
      if (nextRate !== playbackRate) {
        setPlaybackRate(nextRate);
        onShowToast(`Speed ${nextRate}x`);
      }
    },
    [playbackRate, onShowToast]
  );

  // Player keyboard & TV remote shortcuts (scoped so D-pad arrows never hijack HUD button navigation)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }

      const onPlayerSurface = Boolean(target?.hasAttribute('data-player-surface'));
      const onSeekSurface =
        target?.getAttribute('role') === 'slider' || onPlayerSurface;
      const inHudInteractive =
        Boolean(target?.closest('button, [role="menuitem"], [role="menuitemradio"], a')) &&
        !onPlayerSurface;

      const key = e.key.toLowerCase();
      if (e.key === 'MediaPlayPause') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'MediaPlay') {
        e.preventDefault();
        const vid = videoRef.current;
        if (vid && vid.paused) void vid.play().catch(() => {});
        bumpControls();
      } else if (e.key === 'MediaPause') {
        e.preventDefault();
        videoRef.current?.pause();
        bumpControls();
      } else if (e.key === 'MediaFastForward') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'MediaRewind') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'ArrowDown' && onPlayerSurface && !controlsVisible) {
        e.preventDefault();
        bumpControls();
        window.requestAnimationFrame(() => scrubTrackRef.current?.focus({ preventScroll: true }));
      } else if (key === 'k' || (key === ' ' && !inHudInteractive)) {
        e.preventDefault();
        togglePlay();
      } else if (key === 'j' || (e.key === 'ArrowLeft' && onSeekSurface)) {
        e.preventDefault();
        seekBy(-10);
      } else if (key === 'l' || (e.key === 'ArrowRight' && onSeekSurface)) {
        e.preventDefault();
        seekBy(10);
      } else if (key === 'm') {
        e.preventDefault();
        setMuted((m) => !m);
      } else if (e.key === '>') {
        e.preventDefault();
        stepSpeed(1);
      } else if (e.key === '<') {
        e.preventDefault();
        stepSpeed(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, seekBy, stepSpeed, bumpControls, controlsVisible]);

  const activeSkipSegment = useMemo(
    () =>
      findActiveSkipSegment(skipSegments, currentTime, duration, {
        isFilmMode,
        hasNextEpisode,
      }),
    [skipSegments, currentTime, duration, isFilmMode, hasNextEpisode]
  );

  const handleSkipSegmentClick = useCallback(() => {
    if (!activeSkipSegment) return;
    autoSkippedIdsRef.current.add(activeSkipSegment.id);
    if ((activeSkipSegment.type === 'ed' || activeSkipSegment.type === 'mixed-ed') && hasNextEpisode) {
      onNextEpisode();
      return;
    }
    seekTo(activeSkipSegment.endTime);
    onShowToast(
      activeSkipSegment.type === 'recap'
        ? 'Skipped recap'
        : activeSkipSegment.type === 'ed' || activeSkipSegment.type === 'mixed-ed'
          ? 'Skipped outro'
          : 'Skipped intro'
    );
  }, [activeSkipSegment, hasNextEpisode, onNextEpisode, seekTo, onShowToast]);

  // Automatic Skip Intro / Recap / Outro (runs once per segment per episode)
  useEffect(() => {
    if (!playing || !activeSkipSegment) return;
    if (!shouldAutoSkipSegmentType(activeSkipSegment.type, playerPrefs)) return;
    if (autoSkippedIdsRef.current.has(activeSkipSegment.id)) return;
    autoSkippedIdsRef.current.add(activeSkipSegment.id);

    const isOutro = activeSkipSegment.type === 'ed' || activeSkipSegment.type === 'mixed-ed';
    if (isOutro && hasNextEpisode && playerPrefs.autoNextEnabled && !sleepAtEnd) {
      onShowToast('Auto-skipped outro · Next episode');
      onNextEpisode();
      return;
    }
    seekTo(activeSkipSegment.endTime);
    onShowToast(
      activeSkipSegment.type === 'recap'
        ? 'Auto-skipped recap'
        : isOutro
          ? 'Auto-skipped outro'
          : 'Auto-skipped intro'
    );
  }, [playing, activeSkipSegment, playerPrefs, hasNextEpisode, sleepAtEnd, onNextEpisode, seekTo, onShowToast]);

  // Sleep Timer countdown
  useEffect(() => {
    if (!sleepTargetAt) {
      setSleepRemainMin(0);
      return;
    }
    const tick = () => {
      const remainingMs = sleepTargetAt - Date.now();
      if (remainingMs <= 0) {
        setSleepTargetAt(null);
        setSleepRemainMin(0);
        videoRef.current?.pause();
        onShowToast('Sleep timer paused playback');
        return;
      }
      setSleepRemainMin(Math.max(1, Math.ceil(remainingMs / 60_000)));
    };
    tick();
    const id = window.setInterval(tick, 10_000);
    return () => window.clearInterval(id);
  }, [sleepTargetAt, onShowToast]);

  // Track native Picture-in-Picture state
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const onEnter = () => setIsPip(true);
    const onLeave = () => setIsPip(false);
    vid.addEventListener('enterpictureinpicture', onEnter);
    vid.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      vid.removeEventListener('enterpictureinpicture', onEnter);
      vid.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [src, streamKey]);

  const togglePip = useCallback(async () => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await vid.requestPictureInPicture();
      }
    } catch {
      onShowToast('Picture-in-Picture unavailable on this video');
    }
  }, [onShowToast]);

  const handleScrubPointer = useCallback(
    (clientX: number, commit: boolean) => {
      const track = scrubTrackRef.current;
      if (!track || !duration) return;
      const rect = track.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const sec = ratio * duration;
      setHoverTime({ sec, leftPct: ratio * 100 });
      if (commit) {
        seekTo(sec);
      }
    },
    [duration, seekTo]
  );

  const activeQualityLabel = useMemo(() => {
    if (hlsLevels.length > 0) {
      if (activeHlsLevel < 0) return 'Auto';
      return hlsLevels[activeHlsLevel]?.label || 'Auto';
    }
    const activeMirror = qualityOptions.find((q) => q.active);
    return activeMirror?.quality || 'HD';
  }, [hlsLevels, activeHlsLevel, qualityOptions]);

  const hasQualityChoices = hlsLevels.length > 1 || qualityOptions.length > 1;
  const playedPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  const btnSizeClass = isTvMode ? 'h-12 w-12' : 'h-9 w-9';
  const pillBtnClass = isTvMode ? 'h-12 px-4 text-sm' : 'h-9 px-2.5 text-xs';

  return (
    <div
      className="absolute inset-0 z-10 select-none bg-black overflow-hidden"
      onMouseMove={bumpControls}
      onTouchStart={bumpControls}
      onFocusCapture={bumpControls}
      onMouseLeave={() => {
        if (playing && !openMenu) setControlsVisible(false);
      }}
    >
      <video
        ref={videoRef}
        playsInline
        preload="metadata"
        onClick={(e) => {
          e.stopPropagation();
          togglePlay();
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onToggleFullscreen();
        }}
        onLoadedMetadata={(e) => {
          const vid = e.currentTarget;
          vid.playbackRate = playbackRate;
          setDuration(Number.isFinite(vid.duration) ? vid.duration : 0);
          setBuffering(false);
          onLoadedRef.current();

          const qualitySeek = pendingQualitySeekRef.current;
          if (qualitySeek !== null && qualitySeek > 1 && Number.isFinite(vid.duration) && qualitySeek < vid.duration - 2) {
            pendingQualitySeekRef.current = null;
            try {
              vid.currentTime = qualitySeek;
            } catch {
              // ignore
            }
          } else if (
            initialSeekStreamRef.current !== streamKey &&
            initialResumeSeconds > 3 &&
            Number.isFinite(vid.duration) &&
            initialResumeSeconds < vid.duration - 5
          ) {
            initialSeekStreamRef.current = streamKey;
            try {
              vid.currentTime = initialResumeSeconds;
            } catch {
              // ignore
            }
          } else {
            initialSeekStreamRef.current = streamKey;
          }

          onTimeSyncRef.current(vid.currentTime, vid.duration || 0, !vid.paused, false);
        }}
        onPlay={(e) => {
          const vid = e.currentTarget;
          vid.playbackRate = playbackRate;
          setPlaying(true);
          setBuffering(false);
          onTimeSyncRef.current(vid.currentTime, vid.duration || 0, true, false);
        }}
        onPause={(e) => {
          const vid = e.currentTarget;
          setPlaying(false);
          onTimeSyncRef.current(vid.currentTime, vid.duration || 0, false, false);
        }}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => setBuffering(false)}
        onCanPlay={() => setBuffering(false)}
        onProgress={(e) => {
          const vid = e.currentTarget;
          if (vid.buffered.length > 0) {
            setBufferedEnd(vid.buffered.end(vid.buffered.length - 1));
          }
        }}
        onTimeUpdate={(e) => {
          const vid = e.currentTarget;
          setCurrentTime(vid.currentTime);
          if (Number.isFinite(vid.duration) && vid.duration > 0) {
            setDuration(vid.duration);
          }
          onTimeSyncRef.current(vid.currentTime, vid.duration || 0, !vid.paused, true);
        }}
        onEnded={() => {
          setPlaying(false);
          onTimeSyncRef.current(videoRef.current?.duration || 0, videoRef.current?.duration || 0, false, false);
          onEndedRef.current();
        }}
        onError={() => {
          const useHls = offlineFormat === 'hls' || (!isOfflinePlayback && isHlsStreamUrl(src));
          if (!useHls && !isOfflinePlayback && !useProxiedMp4Fallback && /^https?:\/\//i.test(src)) {
            setUseProxiedMp4Fallback(true);
            return;
          }
          setBuffering(false);
          onErrorRef.current();
        }}
        className="h-full w-full bg-black object-contain cursor-pointer"
      />

      {/* Buffering indicator (solid surface — no backdrop-blur flicker on TV WebViews) */}
      {buffering && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="grid h-14 w-14 place-items-center rounded-full border border-white/15 bg-[#09090d]/90 text-white">
            <Loader2 className="h-7 w-7 animate-spin text-[#e11d48]" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* Center Play / Remote Surface Trigger (never opacity-0 so spatial D-pad can always navigate back up to video surface) */}
      <button
        ref={surfaceRef}
        type="button"
        data-player-surface="true"
        data-tv-initial={isTvMode ? 'true' : undefined}
        onClick={(e) => {
          e.stopPropagation();
          togglePlay();
        }}
        aria-label={playing ? 'Pause video (press Left or Right to seek)' : 'Play video'}
        className={`absolute inset-0 z-10 m-auto grid h-16 w-16 place-items-center rounded-full transition-opacity cursor-pointer ${
          !playing && !buffering
            ? 'bg-[#e11d48]/95 text-white shadow-[0_12px_36px_rgba(225,29,72,0.5)] hover:bg-[#e11d48] opacity-100'
            : 'bg-transparent text-transparent opacity-[0.01] focus:opacity-100 focus:bg-black/75 focus:text-white'
        }`}
      >
        {playing ? (
          <Pause className="h-7 w-7 fill-current" aria-hidden="true" />
        ) : (
          <Play className="h-7 w-7 fill-current ml-0.5" aria-hidden="true" />
        )}
      </button>

      {/* Skip Intro / Skip Recap / Skip Outro Floating Action (solid high-contrast surface for glitch-free TV compositing) */}
      {activeSkipSegment && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleSkipSegmentClick();
          }}
          className="absolute bottom-24 sm:bottom-28 right-4 sm:right-6 z-30 inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/35 bg-[#0b0b10]/96 px-4 py-2 text-xs sm:text-sm font-bold tracking-wide text-white shadow-[0_10px_30px_rgba(0,0,0,0.85)] hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer"
        >
          <SkipForward className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {activeSkipSegment.label}
            {(activeSkipSegment.type === 'ed' || activeSkipSegment.type === 'mixed-ed') && hasNextEpisode
              ? ' · Next Ep'
              : ''}
          </span>
        </button>
      )}

      {/* Bottom Gradient Player Control HUD */}
      <div
        ref={hudRef}
        aria-hidden={!controlsVisible}
        data-tv-inert={!controlsVisible ? 'true' : undefined}
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black via-black/88 to-transparent transition-opacity duration-200 ${
          isTvMode ? 'px-4 sm:px-6 pt-14 pb-4' : 'px-3 sm:px-5 pt-12 pb-3.5'
        } ${controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      >
        {/* Interactive Timeline Scrubber with AniSkip Segment Highlights */}
        <div
          ref={scrubTrackRef}
          role="slider"
          tabIndex={0}
          aria-label="Seek video timeline (Left or Right arrow to seek)"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration || 0)}
          aria-valuenow={Math.round(currentTime)}
          onClick={(e) => handleScrubPointer(e.clientX, true)}
          onMouseMove={(e) => handleScrubPointer(e.clientX, false)}
          onMouseLeave={() => setHoverTime(null)}
          onTouchStart={(e) => {
            if (e.touches[0]) handleScrubPointer(e.touches[0].clientX, true);
          }}
          onTouchMove={(e) => {
            if (e.touches[0]) handleScrubPointer(e.touches[0].clientX, true);
          }}
          className={`group relative flex w-full items-center cursor-pointer ${
            isTvMode ? 'mb-3 h-7 px-1' : 'mb-2.5 h-6'
          }`}
        >
          {hoverTime && (
            <div
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-[#09090d]/95 border border-white/15 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums shadow-lg"
              style={{ left: `${Math.max(4, Math.min(96, hoverTime.leftPct))}%` }}
            >
              {formatPlaybackTime(hoverTime.sec)}
            </div>
          )}

          <div
            className={`relative w-full overflow-hidden rounded-full bg-white/25 transition-all ${
              isTvMode ? 'h-2.5 group-focus:h-3' : 'h-1.5 group-hover:h-2 group-focus:h-2.5'
            }`}
          >
            {/* Buffered fill */}
            <div
              className="absolute inset-y-0 left-0 bg-white/30"
              style={{ width: `${bufferedPct}%` }}
            />

            {/* AniSkip segment markers on track */}
            {duration > 0 &&
              skipSegments.map((seg) => {
                const left = Math.max(0, Math.min(100, (seg.startTime / duration) * 100));
                const width = Math.max(0.8, Math.min(100 - left, ((seg.endTime - seg.startTime) / duration) * 100));
                return (
                  <div
                    key={seg.id}
                    title={seg.label}
                    className="absolute inset-y-0 bg-amber-400/75"
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                );
              })}

            {/* Played fill */}
            <div
              className="absolute inset-y-0 left-0 bg-[#e11d48]"
              style={{ width: `${playedPct}%` }}
            />
          </div>

          <div
            className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md transition-opacity ${
              isTvMode
                ? 'h-4 w-4 opacity-95'
                : 'h-4 w-4 opacity-0 group-hover:opacity-100 group-focus:opacity-100'
            }`}
            style={{ left: `${playedPct}%` }}
          />
        </div>

        {/* Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left Controls: Play/Pause, -10s, +10s, Volume/Mute, Time */}
          <div className={`flex items-center ${isTvMode ? 'gap-2' : 'gap-1 sm:gap-1.5'}`}>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? 'Pause' : 'Play'}
              className={`grid ${btnSizeClass} place-items-center rounded-lg text-white hover:bg-white/15 cursor-pointer`}
            >
              {playing ? (
                <Pause className={isTvMode ? 'h-5 w-5 fill-current' : 'h-4 w-4 fill-current'} />
              ) : (
                <Play className={isTvMode ? 'h-5 w-5 fill-current' : 'h-4 w-4 fill-current'} />
              )}
            </button>

            <button
              type="button"
              onClick={() => seekBy(-10)}
              aria-label="Rewind 10 seconds"
              title="Rewind 10s (J)"
              className={`grid ${btnSizeClass} place-items-center rounded-lg text-[#e4dfe0] hover:bg-white/15 hover:text-white cursor-pointer`}
            >
              <RotateCcw className={isTvMode ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => seekBy(10)}
              aria-label="Forward 10 seconds"
              title="Forward 10s (L)"
              className={`grid ${btnSizeClass} place-items-center rounded-lg text-[#e4dfe0] hover:bg-white/15 hover:text-white cursor-pointer`}
            >
              <RotateCw className={isTvMode ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
            </button>

            <div className="hidden sm:flex items-center gap-1.5 mr-1">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
                className={`grid ${btnSizeClass} place-items-center rounded-lg text-[#e4dfe0] hover:bg-white/15 hover:text-white cursor-pointer`}
              >
                {muted || volume === 0 ? (
                  <VolumeX className={isTvMode ? 'h-5 w-5' : 'h-4 w-4'} />
                ) : (
                  <Volume2 className={isTvMode ? 'h-5 w-5' : 'h-4 w-4'} />
                )}
              </button>
              {!isTvMode && (
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  aria-label="Volume"
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setVolume(next);
                    setMuted(next === 0);
                  }}
                  className="h-1.5 w-16 accent-[#e11d48] cursor-pointer"
                />
              )}
            </div>

            <span className="px-1.5 text-xs sm:text-sm font-medium text-[#e4dfe0] tabular-nums">
              {formatPlaybackTime(currentTime)}
              <span className="text-[#8e888a]"> / {formatPlaybackTime(duration)}</span>
            </span>
          </div>

          {/* Right Controls: Next Ep (TV), Speed (0.5x-2x), Quality, Offline Save, Subtitles, Theater, Fullscreen */}
          <div className={`relative flex items-center ${isTvMode ? 'gap-2' : 'gap-1 sm:gap-1.5'}`}>
            {isTvMode && hasNextEpisode && (
              <button
                type="button"
                onClick={onNextEpisode}
                title="Next episode (N)"
                aria-label="Next episode"
                className={`inline-flex ${pillBtnClass} items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 font-semibold text-white hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer`}
              >
                <SkipForward className="h-4 w-4" aria-hidden="true" />
                <span>Next Ep</span>
              </button>
            )}
            {isOfflinePlayback && (
              <span className="hidden md:inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-300">
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>Offline</span>
              </span>
            )}

            {/* Playback Speed Control */}
            <div className="relative">
              <button
                ref={speedTriggerRef}
                type="button"
                aria-expanded={openMenu === 'speed'}
                onClick={() => setOpenMenu((m) => (m === 'speed' ? null : 'speed'))}
                title="Playback speed (0.5x – 2x)"
                className={`inline-flex ${pillBtnClass} items-center gap-1 rounded-lg font-semibold tabular-nums transition-colors cursor-pointer ${
                  playbackRate !== 1 || openMenu === 'speed'
                    ? 'bg-[#e11d48]/25 text-white border border-[#e11d48]/50'
                    : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
                }`}
              >
                <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{playbackRate}x</span>
              </button>

              {openMenu === 'speed' && (
                <div
                  ref={menuPanelRef}
                  role="menu"
                  aria-label="Playback speed"
                  className="absolute bottom-12 right-0 z-40 w-36 rounded-xl border border-white/20 bg-[#0c0c12]/98 p-1.5 shadow-2xl"
                >
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#9e989a]">
                    Speed
                  </div>
                  {SPEED_OPTIONS.map((rate) => {
                    const active = Math.abs(playbackRate - rate) < 0.01;
                    return (
                      <button
                        key={rate}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        onClick={() => {
                          setPlaybackRate(rate);
                          setOpenMenu(null);
                          onShowToast(`Playback speed ${rate}x`);
                          window.requestAnimationFrame(() => speedTriggerRef.current?.focus({ preventScroll: true }));
                        }}
                        className={`flex w-full min-h-[38px] items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold tabular-nums cursor-pointer ${
                          active
                            ? 'bg-[#e11d48] text-white'
                            : 'text-[#e4dfe0] hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span>{rate === 1 ? '1x Normal' : `${rate}x`}</span>
                        {active && <Check className="h-3 w-3" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Quality Selector (HLS ABR levels OR WitAnime multi-mirror quality tiers) */}
            {hasQualityChoices && (
              <div className="relative">
                <button
                  ref={qualityTriggerRef}
                  type="button"
                  aria-expanded={openMenu === 'quality'}
                  onClick={() => setOpenMenu((m) => (m === 'quality' ? null : 'quality'))}
                  title="Switch video quality"
                  className={`inline-flex ${pillBtnClass} items-center gap-1 rounded-lg font-semibold transition-colors cursor-pointer ${
                    openMenu === 'quality'
                      ? 'bg-[#e11d48]/25 text-white border border-[#e11d48]/50'
                      : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
                  }`}
                >
                  <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{activeQualityLabel}</span>
                </button>

                {openMenu === 'quality' && (
                  <div
                    ref={menuPanelRef}
                    role="menu"
                    aria-label="Video quality"
                    className="absolute bottom-12 right-0 z-40 w-48 max-h-60 overflow-y-auto rounded-xl border border-white/20 bg-[#0c0c12]/98 p-1.5 shadow-2xl"
                  >
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#9e989a]">
                      Quality
                    </div>
                    {hlsLevels.length > 1 ? (
                      <>
                        <button
                          type="button"
                          data-tv-active={activeHlsLevel === -1 ? 'true' : undefined}
                          onClick={() => {
                            if (hlsRef.current) hlsRef.current.currentLevel = -1;
                            setActiveHlsLevel(-1);
                            setOpenMenu(null);
                            onShowToast('Quality set to Auto');
                            window.requestAnimationFrame(() => qualityTriggerRef.current?.focus({ preventScroll: true }));
                          }}
                          className={`flex w-full min-h-[38px] items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                            activeHlsLevel === -1
                              ? 'bg-[#e11d48] text-white'
                              : 'text-[#e4dfe0] hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <span>Auto</span>
                          {activeHlsLevel === -1 && <Check className="h-3 w-3" aria-hidden="true" />}
                        </button>
                        {[...hlsLevels].reverse().map((lvl) => {
                          const active = activeHlsLevel === lvl.index;
                          return (
                            <button
                              key={lvl.index}
                              type="button"
                              data-tv-active={active ? 'true' : undefined}
                              onClick={() => {
                                if (hlsRef.current) hlsRef.current.currentLevel = lvl.index;
                                setActiveHlsLevel(lvl.index);
                                setOpenMenu(null);
                                onShowToast(`Quality switched to ${lvl.label}`);
                                window.requestAnimationFrame(() => qualityTriggerRef.current?.focus({ preventScroll: true }));
                              }}
                              className={`flex w-full min-h-[38px] items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold tabular-nums cursor-pointer ${
                                active
                                  ? 'bg-[#e11d48] text-white'
                                  : 'text-[#e4dfe0] hover:bg-white/10 hover:text-white'
                              }`}
                            >
                              <span>{lvl.label}</span>
                              {active && <Check className="h-3 w-3" aria-hidden="true" />}
                            </button>
                          );
                        })}
                      </>
                    ) : (
                      qualityOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          data-tv-active={opt.active ? 'true' : undefined}
                          onClick={() => {
                            if (!opt.active && onSelectQualityMirror) {
                              pendingQualitySeekRef.current = videoRef.current?.currentTime || 0;
                              onSelectQualityMirror(opt.id);
                            }
                            setOpenMenu(null);
                            window.requestAnimationFrame(() => qualityTriggerRef.current?.focus({ preventScroll: true }));
                          }}
                          className={`flex w-full min-h-[38px] items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                            opt.active
                              ? 'bg-[#e11d48] text-white'
                              : 'text-[#e4dfe0] hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <span className="truncate">{opt.label}</span>
                          <span className="shrink-0 text-[10px] uppercase text-white/80">
                            {opt.quality}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Offline Download / Cancel Action inside Player Bar (hidden on Smart TVs) */}
            {!isTvMode && !isOfflinePlayback && onDownloadOffline && (
              offlineStatus === 'downloading' ? (
                <button
                  type="button"
                  onClick={onCancelDownload}
                  title="Cancel offline download"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 tabular-nums cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{offlineProgressPercent}%</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onDownloadOffline}
                  title={
                    offlineStatus === 'completed'
                      ? 'Saved for offline viewing'
                      : 'Download episode for offline viewing'
                  }
                  className={`inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                    offlineStatus === 'completed'
                      ? 'text-emerald-300 hover:bg-white/10'
                      : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
                  }`}
                >
                  {offlineStatus === 'completed' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span className="hidden md:inline">
                    {offlineStatus === 'completed' ? 'Saved' : 'Offline'}
                  </span>
                </button>
              )
            )}

            {/* Direct .MP4 Device Download Action inside Player Bar (hidden on Smart TVs) */}
            {!isTvMode && onDownloadMp4 && (
              mp4Downloading ? (
                <button
                  type="button"
                  onClick={onCancelMp4}
                  title="Cancel MP4 download"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-400/40 bg-[#e11d48]/20 px-2.5 text-xs font-semibold text-white hover:bg-[#e11d48]/35 tabular-nums cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>MP4 {mp4ProgressPercent}%</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onDownloadMp4}
                  title="Download video as .MP4 to your device"
                  className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#e4dfe0] hover:bg-white/15 hover:text-white transition-colors cursor-pointer"
                >
                  <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden md:inline">.MP4</span>
                </button>
              )
            )}

            {onOpenQuickSwitch && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onOpenQuickSwitch('servers');
                }}
                title="Quick switch server or mirror (V)"
                aria-label="Quick switch server or mirror"
                className={`inline-flex ${pillBtnClass} items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 font-semibold text-white hover:border-[#e11d48] hover:bg-[#e11d48] transition-colors cursor-pointer whitespace-nowrap`}
              >
                <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="max-w-[110px] truncate">{activeServerLabel || 'Servers'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (isTvMode && onOpenQuickSwitch) {
                  setOpenMenu(null);
                  onOpenQuickSwitch('subtitles');
                  return;
                }
                onToggleArSub();
              }}
              title={isTvMode && onOpenQuickSwitch ? 'Quick switch Arabic subtitles (C)' : 'Toggle Arabic subtitles (S)'}
              aria-pressed={arSubEnabled}
              aria-label={
                isTvMode && onOpenQuickSwitch
                  ? 'Open subtitle switcher'
                  : arSubEnabled
                    ? 'Disable Arabic subtitles'
                    : 'Enable Arabic subtitles'
              }
              className={`inline-flex ${isTvMode && onOpenQuickSwitch ? `${pillBtnClass} gap-1.5 font-semibold` : `${btnSizeClass} justify-center`} items-center rounded-lg transition-colors cursor-pointer ${
                arSubEnabled
                  ? 'bg-[#e11d48] text-white'
                  : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
              }`}
            >
              <Subtitles className="h-4 w-4 shrink-0" aria-hidden="true" />
              {isTvMode && onOpenQuickSwitch && <span>Subs</span>}
            </button>

            {/* Sleep Timer */}
            <div className="relative">
              <button
                ref={sleepTriggerRef}
                type="button"
                aria-expanded={openMenu === 'sleep'}
                onClick={() => setOpenMenu((m) => (m === 'sleep' ? null : 'sleep'))}
                title="Sleep timer"
                aria-label="Sleep timer"
                className={`inline-flex ${
                  sleepTargetAt || sleepAtEnd ? pillBtnClass : `${btnSizeClass} justify-center`
                } items-center gap-1 rounded-lg font-semibold tabular-nums transition-colors cursor-pointer ${
                  sleepTargetAt || sleepAtEnd || openMenu === 'sleep'
                    ? 'bg-[#e11d48]/25 text-white border border-[#e11d48]/50'
                    : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
                }`}
              >
                <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {sleepTargetAt ? (
                  <span>{sleepRemainMin}m</span>
                ) : sleepAtEnd ? (
                  <span>EoE</span>
                ) : null}
              </button>

              {openMenu === 'sleep' && (
                <div
                  ref={menuPanelRef}
                  role="menu"
                  aria-label="Sleep timer"
                  className="absolute bottom-12 right-0 z-40 w-44 rounded-xl border border-white/20 bg-[#0c0c12]/98 p-1.5 shadow-2xl"
                >
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#9e989a]">
                    Sleep Timer
                  </div>
                  {[
                    { id: 'off', label: 'Off', mins: 0, eoe: false },
                    { id: '15', label: '15 minutes', mins: 15, eoe: false },
                    { id: '30', label: '30 minutes', mins: 30, eoe: false },
                    { id: '45', label: '45 minutes', mins: 45, eoe: false },
                    { id: '60', label: '60 minutes', mins: 60, eoe: false },
                    ...(!isFilmMode
                      ? [{ id: 'eoe', label: 'End of episode', mins: 0, eoe: true }]
                      : []),
                  ].map((opt) => {
                    const active = opt.eoe
                      ? sleepAtEnd
                      : opt.mins === 0
                        ? !sleepTargetAt && !sleepAtEnd
                        : Boolean(sleepTargetAt && Math.abs(sleepRemainMin - opt.mins) <= 1 && !sleepAtEnd);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        onClick={() => {
                          if (opt.eoe) {
                            setSleepTargetAt(null);
                            onSleepAtEndChange?.(true);
                            onShowToast('Will pause after this episode');
                          } else if (opt.mins === 0) {
                            setSleepTargetAt(null);
                            onSleepAtEndChange?.(false);
                            onShowToast('Sleep timer turned off');
                          } else {
                            onSleepAtEndChange?.(false);
                            setSleepTargetAt(Date.now() + opt.mins * 60_000);
                            onShowToast(`Sleep timer set for ${opt.mins}m`);
                          }
                          setOpenMenu(null);
                          window.requestAnimationFrame(() => sleepTriggerRef.current?.focus({ preventScroll: true }));
                        }}
                        className={`flex w-full min-h-[38px] items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                          active
                            ? 'bg-[#e11d48] text-white'
                            : 'text-[#e4dfe0] hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {active && <Check className="h-3 w-3" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Picture-in-Picture */}
            {!isTvMode && pipSupported && (
              <button
                type="button"
                onClick={() => void togglePip()}
                title={isPip ? 'Exit Picture-in-Picture' : 'Picture-in-Picture'}
                aria-pressed={isPip}
                aria-label={isPip ? 'Exit Picture-in-Picture' : 'Enter Picture-in-Picture'}
                className={`hidden sm:grid ${btnSizeClass} place-items-center rounded-lg transition-colors cursor-pointer ${
                  isPip
                    ? 'bg-[#e11d48] text-white'
                    : 'text-[#e4dfe0] hover:bg-white/15 hover:text-white'
                }`}
              >
                <PictureInPicture2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={onToggleTheater}
              title="Toggle theater view (T)"
              aria-label={theaterMode ? 'Split view' : 'Theater view'}
              className={`hidden lg:grid ${btnSizeClass} place-items-center rounded-lg text-[#e4dfe0] hover:bg-white/15 hover:text-white cursor-pointer`}
            >
              <RectangleHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onToggleFullscreen}
              title="Fullscreen (F)"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className={`grid ${btnSizeClass} place-items-center rounded-lg text-[#e4dfe0] hover:bg-white/15 hover:text-white cursor-pointer`}
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
