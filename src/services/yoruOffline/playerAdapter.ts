/**
 * Unified playback adapter for verified YORU-ENC offline videos.
 *
 * Uses the Service Worker virtual routes (`/__yoru_offline__/media/<VIDEO_ID>/...`):
 * - MP4 / WebM: native `<video>` playback with HTTP `206 Partial Content` streaming
 *   and instant seeking directly from decrypted OPFS/IDB chunks.
 * - HLS: `hls.js` loading the local encrypted playlist & segments via SW.
 * - DASH (non-DRM fMP4): lightweight MSE loader attaching video & audio SourceBuffers
 *   directly from the local `/__yoru_offline__/media/<VIDEO_ID>/...` segments with
 *   back-buffer eviction to keep mobile RAM low.
 */

import { getYoruVirtualPaths, type YoruDashTrackDescriptor, type YoruVideoRecord } from './types';
import { getYoruStorageDriver } from './storage';
import { handleYoruOfflineRequest } from './rangeServer';

export interface YoruPlaybackHandle {
  videoId: string;
  streamFormat: YoruVideoRecord['streamFormat'];
  url: string;
  mimeType: string;
  posterUrl?: string;
  usesServiceWorker: boolean;
  attachToVideo?: (video: HTMLVideoElement) => () => void;
  revoke: () => void;
}

/**
 * Ensures the Service Worker is registered and controlling this page so
 * `/__yoru_offline__/media/*` requests are intercepted seamlessly.
 */
export async function ensureYoruServiceWorkerReady(timeoutMs = 2500): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  if (navigator.serviceWorker.controller) {
    return true;
  }
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    if (navigator.serviceWorker.controller) return true;
    await Promise.race([
      new Promise<void>((resolve) => {
        const onCtrl = () => {
          navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
          resolve();
        };
        navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 1200)),
    ]);
    return Boolean(navigator.serviceWorker.controller);
  } catch {
    return false;
  }
}

function buildCodecMime(track: YoruDashTrackDescriptor): string {
  const base = track.mimeType || (track.kind === 'video' ? 'video/mp4' : 'audio/mp4');
  return track.codecs ? `${base}; codecs="${track.codecs}"` : base;
}

function createDashMseAttacher(
  videoId: string,
  tracks: YoruDashTrackDescriptor[],
  durationSeconds: number
): (video: HTMLVideoElement) => () => void {
  return (video: HTMLVideoElement) => {
    const ms = new MediaSource();
    const objectUrl = URL.createObjectURL(ms);
    let aborted = false;
    const cleanups: Array<() => void> = [];

    const onSourceOpen = () => {
      if (aborted || ms.readyState !== 'open') return;
      if (durationSeconds > 0 && Number.isFinite(durationSeconds)) {
        try {
          ms.duration = durationSeconds;
        } catch {
          // ignore duration assignment error
        }
      }

      const activeStates: Array<{
        track: YoruDashTrackDescriptor;
        sb: SourceBuffer;
        nextIndex: number;
        initDone: boolean;
        pumping: boolean;
      }> = [];

      for (const track of tracks) {
        const mime = buildCodecMime(track);
        if (!MediaSource.isTypeSupported(mime)) {
          continue;
        }
        try {
          const sb = ms.addSourceBuffer(mime);
          activeStates.push({
            track,
            sb,
            nextIndex: 0,
            initDone: !track.initKey,
            pumping: false,
          });
        } catch {
          // skip unsupported track
        }
      }

      if (!activeStates.length) {
        try {
          ms.endOfStream('decode');
        } catch {
          // ignore
        }
        return;
      }

      const waitUpdate = (sb: SourceBuffer) =>
        new Promise<void>((resolve, reject) => {
          if (!sb.updating) {
            resolve();
            return;
          }
          const done = () => {
            sb.removeEventListener('updateend', done);
            sb.removeEventListener('error', fail);
            resolve();
          };
          const fail = () => {
            sb.removeEventListener('updateend', done);
            sb.removeEventListener('error', fail);
            reject(new Error('SourceBuffer error'));
          };
          sb.addEventListener('updateend', done);
          sb.addEventListener('error', fail);
        });

      const maybeFinish = () => {
        if (
          !aborted &&
          ms.readyState === 'open' &&
          activeStates.every(
            (st) => st.initDone && st.nextIndex >= st.track.segmentKeys.length && !st.sb.updating
          )
        ) {
          try {
            ms.endOfStream();
          } catch {
            // ignore
          }
        }
      };

      const fetchEntryBytes = async (entryKey: string): Promise<ArrayBuffer> => {
        const { baseUrl } = getYoruVirtualPaths(videoId, 'dash');
        const url = `${baseUrl}/${entryKey}`;
        const res = navigator.serviceWorker?.controller
          ? await fetch(url)
          : await handleYoruOfflineRequest(new Request(`http://localhost${url}`));
        if (!res.ok) throw new Error(`Missing DASH segment ${entryKey}`);
        return res.arrayBuffer();
      };

      const pumpTrack = async (st: (typeof activeStates)[number]) => {
        if (aborted || st.pumping || ms.readyState !== 'open') return;
        st.pumping = true;
        try {
          if (!st.initDone && st.track.initKey) {
            const initBuf = await fetchEntryBytes(st.track.initKey);
            if (aborted || ms.readyState !== 'open') return;
            await waitUpdate(st.sb);
            st.sb.appendBuffer(initBuf);
            await waitUpdate(st.sb);
            st.initDone = true;
          }

          while (!aborted && st.nextIndex < st.track.segmentKeys.length && ms.readyState === 'open') {
            if (st.sb.buffered.length > 0) {
              const ahead = st.sb.buffered.end(st.sb.buffered.length - 1) - video.currentTime;
              if (ahead > 45 && st.nextIndex > 1) break;
              const backCut = video.currentTime - 30;
              const bufStart = st.sb.buffered.start(0);
              if (backCut > bufStart + 8 && !st.sb.updating) {
                st.sb.remove(bufStart, backCut);
                await waitUpdate(st.sb);
              }
            }

            const key = st.track.segmentKeys[st.nextIndex];
            const segBuf = await fetchEntryBytes(key);
            if (aborted || ms.readyState !== 'open') return;
            await waitUpdate(st.sb);
            st.sb.appendBuffer(segBuf);
            await waitUpdate(st.sb);
            st.nextIndex++;
          }
          maybeFinish();
        } catch {
          if (!aborted && ms.readyState === 'open') {
            try {
              ms.endOfStream('network');
            } catch {
              // ignore
            }
          }
        } finally {
          st.pumping = false;
        }
      };

      const onTimeUpdate = () => {
        for (const st of activeStates) {
          if (st.nextIndex < st.track.segmentKeys.length) {
            void pumpTrack(st);
          }
        }
      };
      video.addEventListener('timeupdate', onTimeUpdate);
      cleanups.push(() => video.removeEventListener('timeupdate', onTimeUpdate));

      for (const st of activeStates) {
        void pumpTrack(st);
      }
    };

    ms.addEventListener('sourceopen', onSourceOpen, { once: true });
    video.src = objectUrl;
    video.load();

    return () => {
      aborted = true;
      ms.removeEventListener('sourceopen', onSourceOpen);
      for (const fn of cleanups) fn();
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    };
  };
}

export async function createYoruPlaybackHandle(videoId: string): Promise<YoruPlaybackHandle> {
  const video = await getYoruStorageDriver().getVideo(videoId);
  if (!video) {
    throw new Error('Offline video record not found.');
  }
  if (video.status !== 'completed') {
    throw new Error('Offline video is not verified as completed yet.');
  }

  const paths = getYoruVirtualPaths(video.id, video.streamFormat, video.masterManifestKey);
  const swReady = await ensureYoruServiceWorkerReady();

  if (video.streamFormat === 'dash' && video.dashTracks?.length) {
    if (typeof MediaSource === 'undefined') {
      throw new Error('This browser does not support MediaSource playback for offline DASH streams.');
    }
    return {
      videoId: video.id,
      streamFormat: 'dash',
      url: paths.manifestUrl,
      mimeType: video.mimeType,
      posterUrl: video.hasPosterChunk ? paths.posterUrl : undefined,
      usesServiceWorker: swReady,
      attachToVideo: createDashMseAttacher(video.id, video.dashTracks, video.durationSeconds),
      revoke: () => {},
    };
  }

  if (swReady) {
    return {
      videoId: video.id,
      streamFormat: video.streamFormat,
      url: paths.manifestUrl,
      mimeType: video.mimeType,
      posterUrl: video.hasPosterChunk ? paths.posterUrl : undefined,
      usesServiceWorker: true,
      revoke: () => {},
    };
  }

  // First-load fallback before SW claims the tab: decrypt progressive MP4/WebM via rangeServer into a managed Blob URL
  if (video.streamFormat === 'mp4' || video.streamFormat === 'webm') {
    const res = await handleYoruOfflineRequest(new Request(`http://localhost${paths.manifestUrl}`));
    if (!res.ok) {
      throw new Error('Could not decrypt offline video for playback.');
    }
    const blob = new Blob([await res.arrayBuffer()], { type: video.mimeType || 'video/mp4' });
    const blobUrl = URL.createObjectURL(blob);
    return {
      videoId: video.id,
      streamFormat: video.streamFormat,
      url: blobUrl,
      mimeType: video.mimeType,
      posterUrl: video.hasPosterChunk ? paths.posterUrl : undefined,
      usesServiceWorker: false,
      revoke: () => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
      },
    };
  }

  throw new Error('Service Worker is required for offline HLS playback. Reload the app once online and try again.');
}
