/**
 * Lightweight parallel availability probing & auto-fallback helpers for
 * offline download servers/mirrors.
 */

import {
  isDisallowedResponseContentType,
  parseContentRangeHeader,
  validateHlsManifestPayload,
} from './mediaValidation';

export type MirrorProbeStatus = 'checking' | 'ready' | 'blocked' | 'error';

export type MirrorGroup = 'Active' | 'WitAnime' | 'Arabic' | 'Direct';

export interface ProbedQualityOption {
  id: string;
  label: string;
  sublabel?: string;
  height: number;
  bandwidth: number;
  streamUrl: string;
  sourceLabel: string;
  estimatedBytes?: number;
  selectedVariantUrl?: string;
  audioGroupId?: string;
  isHls: boolean;
}

export interface OfflineDownloadServer {
  id: string;
  label: string;
  streamUrl: string;
  downloadProxyUrl?: string;
  qualityHint?: string;
  group?: MirrorGroup;
  isHls: boolean;
  status: MirrorProbeStatus;
  statusCode?: number;
  latencyMs?: number;
  reason?: string;
  supportsRange?: boolean;
  contentLength?: number;
  options: ProbedQualityOption[];
}

export interface MirrorProbeResult {
  status: MirrorProbeStatus;
  statusCode?: number;
  latencyMs: number;
  reason?: string;
  supportsRange?: boolean;
  contentLength?: number;
  options: ProbedQualityOption[];
}

export interface MirrorProbeDeps {
  fetchWithFallback: (
    url: string,
    init?: RequestInit
  ) => Promise<{ response: Response; resolvedUrl: string }>;
  parseHlsQualities: (params: {
    manifestText: string;
    streamUrl: string;
    sourceLabel: string;
    qualityHint?: string;
    durationSeconds?: number;
  }) => ProbedQualityOption[];
}

function qualitySubtitle(height: number): string {
  if (height >= 2160) return 'Ultra HD · Largest file';
  if (height >= 1440) return 'Quad HD · Crisp detail';
  if (height >= 1080) return 'Full HD · Sharp quality';
  if (height >= 720) return 'HD · Balanced size';
  if (height >= 480) return 'Standard · Light storage';
  if (height > 0) return 'Data saver · Smallest file';
  return 'Best available quality';
}

function extractHintHeight(hint?: string): number {
  const match = String(hint || '').match(/(\d{3,4})p/i);
  return match ? Number(match[1]) : 0;
}

function buildSingleMp4Option(
  server: Pick<OfflineDownloadServer, 'id' | 'label' | 'streamUrl' | 'qualityHint'>,
  contentLength?: number
): ProbedQualityOption {
  const hintHeight = extractHintHeight(server.qualityHint);
  return {
    id: `mp4:${encodeURIComponent(server.id)}:${hintHeight || 'hd'}`,
    label: server.qualityHint || (hintHeight ? `${hintHeight}p` : 'HD'),
    sublabel: qualitySubtitle(hintHeight),
    height: hintHeight,
    bandwidth: 0,
    streamUrl: server.streamUrl,
    sourceLabel: server.label,
    estimatedBytes: contentLength && contentLength > 0 ? contentLength : undefined,
    isHls: false,
  };
}

/**
 * Create a child AbortController linked to an optional parent signal and a timeout.
 */
export function createProbeTimeoutController(
  parentSignal?: AbortSignal,
  timeoutMs = 7000
): { controller: AbortController; isTimedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = globalThis.setTimeout(() => {
    if (!controller.signal.aborted) {
      timedOut = true;
      controller.abort(new DOMException('Probe timed out', 'TimeoutError'));
    }
  }, Math.max(1000, timeoutMs));

  const cleanup = () => {
    globalThis.clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return { controller, isTimedOut: () => timedOut, cleanup };
}

/**
 * Determine whether a download failure should automatically fail over to the next working mirror.
 * Never retries user cancellations or local device storage quota errors.
 */
export function isRetryableMirrorError(err: unknown): boolean {
  const domErr = err as { name?: string; message?: string } | null;
  if (domErr?.name === 'AbortError') return false;
  const msg = String(domErr?.message || '');
  if (!msg) return true;
  if (/quota|not enough device storage|indexeddb|web crypto|cancelled|aborted/i.test(msg)) {
    return false;
  }
  return /403|401|404|410|429|5\d\d|blocked|cors|failed to fetch|network|timed? out|web page|json error|invalid hls|no downloadable segments|segment \d+ (?:failed|invalid)|expired|removed|could not reach/i.test(
    msg
  );
}

/**
 * Classify a non-OK HTTP status code into a concise user-facing badge state.
 */
export function classifyProbeHttpStatus(status: number): {
  status: MirrorProbeStatus;
  reason: string;
} {
  if (status === 403 || status === 401) {
    return { status: 'blocked', reason: `Blocked (${status})` };
  }
  if (status === 404 || status === 410) {
    return { status: 'error', reason: `Expired (${status})` };
  }
  if (status === 429) {
    return { status: 'blocked', reason: 'Rate limited (429)' };
  }
  if (status >= 500) {
    return { status: 'error', reason: `Server error (${status})` };
  }
  return { status: 'error', reason: `HTTP ${status}` };
}

/**
 * Select the next available working server, excluding any already attempted IDs.
 * Prefers servers with lower measured latency.
 */
export function pickNextWorkingMirror(
  servers: OfflineDownloadServer[],
  excludeIds: Set<string>
): OfflineDownloadServer | null {
  const ready = servers.filter((s) => s.status === 'ready' && !excludeIds.has(s.id));
  if (!ready.length) return null;
  ready.sort((a, b) => (a.latencyMs ?? 99_999) - (b.latencyMs ?? 99_999));
  return ready[0];
}

/**
 * Probe a single server/mirror using lightweight HEAD / Range or HLS manifest check.
 * Cancels response bodies immediately on MP4 Range probes so no video payload is downloaded.
 */
export async function probeOfflineServerAvailability(
  server: OfflineDownloadServer,
  deps: MirrorProbeDeps,
  options?: {
    durationSeconds?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<MirrorProbeResult> {
  const startedAt = Date.now();
  const { controller, isTimedOut, cleanup } = createProbeTimeoutController(
    options?.signal,
    options?.timeoutMs ?? 7000
  );

  try {
    if (server.isHls) {
      const { response: res } = await deps.fetchWithFallback(server.streamUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      if (!res.ok) {
        const proxyReason = res.headers.get('x-diynosk-proxy-reason') || '';
        void res.body?.cancel().catch(() => {});
        const classified = classifyProbeHttpStatus(res.status);
        return {
          status: classified.status,
          statusCode: res.status,
          latencyMs,
          reason: proxyReason ? proxyReason.slice(0, 80) : classified.reason,
          options: [],
        };
      }
      const ct = res.headers.get('content-type');
      if (isDisallowedResponseContentType(ct)) {
        void res.body?.cancel().catch(() => {});
        return {
          status: 'blocked',
          statusCode: res.status,
          latencyMs,
          reason: 'Returned web page instead of stream',
          options: [],
        };
      }
      const manifestText = await res.text();
      const check = validateHlsManifestPayload(manifestText);
      if (!check.ok) {
        return {
          status: 'error',
          statusCode: res.status,
          latencyMs,
          reason: 'Invalid playlist response',
          options: [],
        };
      }
      const parsedOptions = deps.parseHlsQualities({
        manifestText,
        streamUrl: server.streamUrl,
        sourceLabel: server.label,
        qualityHint: server.qualityHint,
        durationSeconds: options?.durationSeconds,
      });
      if (!parsedOptions.length) {
        return {
          status: 'error',
          statusCode: res.status,
          latencyMs,
          reason: 'No playable qualities',
          options: [],
        };
      }
      return {
        status: 'ready',
        statusCode: res.status,
        latencyMs,
        supportsRange: false,
        options: parsedOptions,
      };
    }

    // MP4 / progressive direct stream: try lightweight HEAD first
    let headRes: Response | null = null;
    try {
      const headAttempt = await deps.fetchWithFallback(server.streamUrl, {
        method: 'HEAD',
        signal: controller.signal,
      });
      headRes = headAttempt.response;
    } catch (err) {
      if (options?.signal?.aborted) throw err;
      // Fall through to Range GET probe (some CDNs drop/CORS-block HEAD while allowing GET Range)
      headRes = null;
    }

    if (headRes && (headRes.status === 403 || headRes.status === 401)) {
      const proxyReason = headRes.headers.get('x-diynosk-proxy-reason') || '';
      const latencyMs = Math.max(1, Date.now() - startedAt);
      return {
        status: 'blocked',
        statusCode: headRes.status,
        latencyMs,
        reason: proxyReason ? proxyReason.slice(0, 80) : `Blocked (${headRes.status})`,
        options: [],
      };
    }

    if (headRes && headRes.ok) {
      const ct = headRes.headers.get('content-type');
      if (isDisallowedResponseContentType(ct)) {
        const latencyMs = Math.max(1, Date.now() - startedAt);
        return {
          status: 'blocked',
          statusCode: headRes.status,
          latencyMs,
          reason: 'Returned web page instead of video',
          options: [],
        };
      }
      const contentLength = Math.max(0, Number(headRes.headers.get('content-length') || 0));
      const acceptRanges = String(headRes.headers.get('accept-ranges') || '').toLowerCase();
      const supportsRange = acceptRanges.includes('bytes');
      const latencyMs = Math.max(1, Date.now() - startedAt);
      return {
        status: 'ready',
        statusCode: headRes.status,
        latencyMs,
        supportsRange,
        contentLength: contentLength > 0 ? contentLength : undefined,
        options: [buildSingleMp4Option(server, contentLength > 0 ? contentLength : undefined)],
      };
    }

    // Lightweight Range GET probe (only bytes 0-1, body cancelled immediately)
    const { response: rangeRes } = await deps.fetchWithFallback(server.streamUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      signal: controller.signal,
    });
    const rangeProxyReason = rangeRes.headers.get('x-diynosk-proxy-reason') || '';
    void rangeRes.body?.cancel().catch(() => {});
    const latencyMs = Math.max(1, Date.now() - startedAt);

    if (!rangeRes.ok && rangeRes.status !== 206) {
      const classified = classifyProbeHttpStatus(rangeRes.status);
      return {
        status: classified.status,
        statusCode: rangeRes.status,
        latencyMs,
        reason: rangeProxyReason ? rangeProxyReason.slice(0, 80) : classified.reason,
        options: [],
      };
    }

    const ct = rangeRes.headers.get('content-type');
    if (isDisallowedResponseContentType(ct)) {
      return {
        status: 'blocked',
        statusCode: rangeRes.status,
        latencyMs,
        reason: 'Returned web page instead of video',
        options: [],
      };
    }

    const rangeInfo = parseContentRangeHeader(rangeRes.headers.get('content-range'));
    const rawCl = Math.max(0, Number(rangeRes.headers.get('content-length') || 0));
    const contentLength =
      rangeInfo?.total || (rangeRes.status === 200 && rawCl > 0 ? rawCl : 0) || undefined;
    const supportsRange =
      rangeRes.status === 206 ||
      String(rangeRes.headers.get('accept-ranges') || '')
        .toLowerCase()
        .includes('bytes');

    return {
      status: 'ready',
      statusCode: rangeRes.status,
      latencyMs,
      supportsRange,
      contentLength,
      options: [buildSingleMp4Option(server, contentLength)],
    };
  } catch (err: any) {
    if (options?.signal?.aborted) {
      throw err;
    }
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (isTimedOut()) {
      return {
        status: 'error',
        latencyMs,
        reason: 'Timed out',
        options: [],
      };
    }
    const msg = String(err?.message || '');
    const isCorsOrNetwork =
      err?.name === 'TypeError' || /failed to fetch|network|cors|load failed/i.test(msg);
    return {
      status: 'error',
      latencyMs,
      reason: isCorsOrNetwork ? 'CORS or proxy error' : msg.slice(0, 60) || 'Unavailable',
      options: [],
    };
  } finally {
    cleanup();
  }
}
