import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MediaItem } from '../types/media';
import { fetchItemTrailerKey } from '../services/catalogApi';

interface HeroBackdropPreviewProps {
  item: MediaItem | null;
  backdropUrl: string;
  muted: boolean;
  paused?: boolean;
  objectClassName?: string;
  onHasPreviewChange?: (hasPreview: boolean) => void;
  onPreviewPlayingChange?: (playing: boolean) => void;
  onBackdropError?: () => void;
  onBackdropLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onVideoEnded?: () => void;
}

const YOUTUBE_EMBED_ORIGINS = new Set([
  'https://www.youtube-nocookie.com',
  'https://www.youtube.com',
]);

/**
 * Renders a Netflix-style hero background that displays the widescreen backdrop
 * with a gentle Ken Burns motion while fetching the title's official YouTube
 * trailer/teaser shot, then seamlessly cross-fades the muted, chromeless video
 * preview over the backdrop. Keeps strict iframe sandboxing to block all ads,
 * popups, and redirects.
 */
export const HeroBackdropPreview: React.FC<HeroBackdropPreviewProps> = ({
  item,
  backdropUrl,
  muted,
  paused = false,
  objectClassName = 'object-cover object-center sm:object-[center_22%]',
  onHasPreviewChange,
  onPreviewPlayingChange,
  onBackdropError,
  onBackdropLoad,
  onVideoEnded,
}) => {
  const [trailerKey, setTrailerKey] = useState('');
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const revealTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const playStartTimeRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);
  const lastStateRef = useRef<number | null>(null);
  const prevMutedRef = useRef(muted);
  const prevPausedRef = useRef(paused);

  const itemIdentity = item
    ? `${item.kind}:${item.source}:${item.apiId || item.anilistId || item.id || item.title}`
    : '';

  // Respect prefers-reduced-motion: skip background autoplay when enabled
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReducedMotion(mql.matches);
    apply();
    mql.addEventListener?.('change', apply);
    return () => mql.removeEventListener?.('change', apply);
  }, []);

  // Hide preview immediately when the tab goes hidden so no paused overlay flashes back
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        playStartTimeRef.current = null;
        setVideoPlaying(false);
        onPreviewPlayingChange?.(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch trailer key whenever the featured item changes
  useEffect(() => {
    setTrailerKey('');
    setIframeLoaded(false);
    setVideoPlaying(false);
    setVideoFailed(false);
    playStartTimeRef.current = null;
    lastTimeRef.current = null;
    lastStateRef.current = null;
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }

    if (!item || reducedMotion) {
      onHasPreviewChange?.(false);
      onPreviewPlayingChange?.(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    // Slight delay so fast navigation/shuffling doesn't spam API requests
    const debounce = window.setTimeout(() => {
      void fetchItemTrailerKey(item, controller.signal).then((key) => {
        if (cancelled) return;
        const cleanKey = /^[a-zA-Z0-9_-]{6,20}$/.test(key) ? key : '';
        setTrailerKey(cleanKey);
        onHasPreviewChange?.(Boolean(cleanKey));
        if (!cleanKey) {
          onPreviewPlayingChange?.(false);
        }
      });
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(debounce);
      controller.abort();
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      if (stallTimerRef.current !== null) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemIdentity, reducedMotion]);

  const sendYouTubeCommand = useCallback((func: string, args: unknown[] = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        JSON.stringify({ event: 'command', func, args }),
        'https://www.youtube-nocookie.com'
      );
    } catch {
      // ignore cross-origin postMessage edge errors
    }
  }, []);

  // Sync mute state ONLY when user toggles mute (avoids waking YouTube's control overlay on load)
  useEffect(() => {
    if (prevMutedRef.current === muted) return;
    prevMutedRef.current = muted;
    if (!iframeLoaded || !trailerKey || videoFailed) return;
    if (muted) {
      sendYouTubeCommand('mute');
    } else {
      sendYouTubeCommand('unMute');
      sendYouTubeCommand('setVolume', [70]);
      if (!paused) {
        sendYouTubeCommand('playVideo');
      }
    }
  }, [muted, iframeLoaded, trailerKey, videoFailed, paused, sendYouTubeCommand]);

  // Pause/resume ONLY when paused state actually transitions
  useEffect(() => {
    if (prevPausedRef.current === paused) return;
    prevPausedRef.current = paused;
    if (!iframeLoaded || !trailerKey || videoFailed) return;
    if (paused) {
      setVideoPlaying(false);
      onPreviewPlayingChange?.(false);
      sendYouTubeCommand('pauseVideo');
    } else {
      sendYouTubeCommand('playVideo');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, iframeLoaded, trailerKey, videoFailed, sendYouTubeCommand]);

  // Listen for YouTube player state events and only reveal after sustained playback clears overlays
  useEffect(() => {
    if (!trailerKey || videoFailed) return;
    const onMessage = (event: MessageEvent) => {
      if (!YOUTUBE_EMBED_ORIGINS.has(event.origin)) return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      let data: any = event.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data || typeof data !== 'object') return;

      if (data.event === 'onReady') {
        // Embed URL already specifies autoplay=1&mute=1; only send commands if user unmuted before ready
        if (!muted) {
          sendYouTubeCommand('unMute');
          sendYouTubeCommand('setVolume', [70]);
        }
      }

      if (data.event === 'onError') {
        setVideoFailed(true);
        setVideoPlaying(false);
        playStartTimeRef.current = null;
        onHasPreviewChange?.(false);
        onPreviewPlayingChange?.(false);
      }

      const state =
        data.event === 'onStateChange'
          ? data.info
          : data.event === 'infoDelivery' && typeof data.info?.playerState === 'number'
            ? data.info.playerState
            : null;

      const currentTime =
        data.event === 'infoDelivery' && typeof data.info?.currentTime === 'number'
          ? data.info.currentTime
          : null;

      if (state !== null) {
        lastStateRef.current = state;
      }

      if (currentTime !== null) {
        if (lastTimeRef.current !== null && currentTime > lastTimeRef.current + 0.05) {
          if (stallTimerRef.current !== null) {
            window.clearTimeout(stallTimerRef.current);
          }
          stallTimerRef.current = window.setTimeout(() => {
            stallTimerRef.current = null;
            setVideoPlaying(false);
            onPreviewPlayingChange?.(false);
          }, 1500);
        }
        lastTimeRef.current = currentTime;
        if (playStartTimeRef.current === null && state === 1) {
          playStartTimeRef.current = currentTime;
        }
      }

      if (state === 1) {
        if (
          currentTime !== null &&
          playStartTimeRef.current !== null &&
          currentTime - playStartTimeRef.current >= 2.8 &&
          !document.hidden &&
          !paused
        ) {
          if (revealTimerRef.current !== null) {
            window.clearTimeout(revealTimerRef.current);
            revealTimerRef.current = null;
          }
          setVideoPlaying(true);
          onPreviewPlayingChange?.(true);
        } else if (revealTimerRef.current === null) {
          // Wait long enough for YouTube's initial center play/pause overlay to fade out completely
          revealTimerRef.current = window.setTimeout(() => {
            revealTimerRef.current = null;
            if (lastStateRef.current === 1 && !document.hidden && !paused) {
              setVideoPlaying(true);
              onPreviewPlayingChange?.(true);
            }
          }, 3200);
        }
      } else if (state === 2 || state === 3 || state === -1 || state === 5) {
        // Hide immediately when paused/buffering/cued so YouTube's center pause/play overlay never shows
        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        if (stallTimerRef.current !== null) {
          window.clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }
        playStartTimeRef.current = null;
        lastTimeRef.current = null;
        setVideoPlaying(false);
        onPreviewPlayingChange?.(false);
      } else if (state === 0) {
        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        if (stallTimerRef.current !== null) {
          window.clearTimeout(stallTimerRef.current);
          stallTimerRef.current = null;
        }
        playStartTimeRef.current = null;
        lastTimeRef.current = null;
        setVideoPlaying(false);
        onPreviewPlayingChange?.(false);
        if (onVideoEnded) {
          onVideoEnded();
        } else {
          sendYouTubeCommand('seekTo', [6, true]);
          sendYouTubeCommand('playVideo');
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trailerKey, videoFailed, muted, paused, sendYouTubeCommand]);

  const embedUrl = useMemo(() => {
    if (!trailerKey || reducedMotion || videoFailed) return '';
    const origin =
      typeof window !== 'undefined' && window.location.origin
        ? `&origin=${encodeURIComponent(window.location.origin)}`
        : '';
    // Omit playlist/loop params so YouTube never renders previous/next skip buttons;
    // looping is handled cleanly via postMessage on state === 0.
    return (
      `https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailerKey)}` +
      `?autoplay=1&mute=1&start=6&controls=0&rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0` +
      `&disablekb=1&fs=0&playsinline=1&enablejsapi=1${origin}`
    );
  }, [trailerKey, reducedMotion, videoFailed]);

  const handleIframeLoad = () => {
    setIframeLoaded(true);
    // Subscribe to YouTube iframe API events so we only reveal the shot after sustained playback
    try {
      iframeRef.current?.contentWindow?.postMessage(
        JSON.stringify({ event: 'listening' }),
        'https://www.youtube-nocookie.com'
      );
    } catch {
      // ignore
    }
  };

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden bg-[#070709]">
      {/* Static backdrop artwork with subtle Ken Burns cinematic drift */}
      {backdropUrl ? (
        <img
          key={backdropUrl}
          src={backdropUrl}
          alt={item?.title || ''}
          fetchPriority="high"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={onBackdropLoad}
          onError={onBackdropError}
          className={`h-full w-full ${objectClassName} transition-opacity duration-700 ${
            videoPlaying ? 'opacity-30' : 'opacity-100 hero-ken-burns'
          }`}
        />
      ) : (
        <div
          aria-hidden="true"
          className="h-full w-full bg-[radial-gradient(ellipse_at_top_right,rgba(225,29,72,0.18),transparent_55%),linear-gradient(to_bottom,#0b0b11,#070709)]"
        />
      )}

      {/* Chromeless Netflix-style live video shot overlay */}
      {embedUrl && !paused && (
        <div
          className={`absolute inset-0 overflow-hidden transition-opacity ease-out ${
            videoPlaying ? 'opacity-100 duration-700' : 'opacity-0 duration-150'
          }`}
        >
          {/* Aspect-cover scaling crops YouTube title/controls and black letterbox bars */}
          <iframe
            ref={iframeRef}
            key={`hero-shot-${trailerKey}`}
            src={embedUrl}
            title={item ? `${item.title} preview shot` : 'Featured preview shot'}
            tabIndex={-1}
            aria-hidden="true"
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; encrypted-media"
            onLoad={handleIframeLoad}
            className="absolute left-1/2 top-1/2 h-[136%] w-[136%] min-h-[100vw] sm:min-h-full min-w-[177.78vh] -translate-x-1/2 -translate-y-1/2 scale-[1.24] sm:scale-[1.28] border-0 pointer-events-none select-none"
          />
        </div>
      )}
    </div>
  );
};
