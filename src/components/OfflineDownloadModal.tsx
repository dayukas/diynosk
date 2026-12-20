import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  RotateCcw,
  ShieldOff,
  Upload,
  X,
} from 'lucide-react';
import {
  formatBytesCompact,
  getActiveStorageBackend,
  getOfflineStorageEstimate,
  type OfflineDownloadServer,
  type OfflineQualityOption,
  type OfflineStorageBackend,
  type OfflineStorageEstimate,
} from '../services/offlineDownloads';

export interface ExternalDownloadLink {
  id?: string;
  label: string;
  url: string;
  quality?: string;
  serverName?: string;
}

function isSafeHttpsLink(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

interface OfflineDownloadModalProps {
  open: boolean;
  title: string;
  episodeLabel: string;
  audioTrack?: 'sub' | 'dub';
  isAnime?: boolean;
  loading: boolean;
  error: string;
  options: OfflineQualityOption[];
  servers?: OfflineDownloadServer[];
  selectedServerId?: string;
  onSelectServer?: (serverId: string) => void;
  onRecheckServers?: () => void;
  externalDownloads?: ExternalDownloadLink[];
  alreadySavedQuality?: string;
  onSelect: (option: OfflineQualityOption, serverId?: string) => void;
  onRetry?: () => void;
  onExportMp4?: (server?: OfflineDownloadServer, option?: OfflineQualityOption) => void;
  onImportLocalVideo?: (
    file: File,
    onProgress: (percent: number, stage: string) => void
  ) => Promise<void>;
  onClose: () => void;
}

export const OfflineDownloadModal: React.FC<OfflineDownloadModalProps> = ({
  open,
  title,
  episodeLabel,
  audioTrack,
  isAnime = false,
  loading,
  error,
  options,
  servers = [],
  selectedServerId = '',
  onSelectServer,
  onRecheckServers,
  externalDownloads = [],
  alreadySavedQuality,
  onSelect,
  onRetry,
  onExportMp4,
  onImportLocalVideo,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string>('');
  const [workingOnly, setWorkingOnly] = useState(false);
  const [storageBackend, setStorageBackend] = useState<OfflineStorageBackend>('indexeddb');
  const [localImportState, setLocalImportState] = useState<{
    busy: boolean;
    percent: number;
    stage: string;
    error: string;
  }>({ busy: false, percent: 0, stage: '', error: '' });
  const localFileInputRef = useRef<HTMLInputElement | null>(null);
  const [storage, setStorage] = useState<OfflineStorageEstimate>({
    usageBytes: 0,
    quotaBytes: 0,
    downloadsBytes: 0,
    partialDownloadsBytes: 0,
    otherAppBytes: 0,
  });

  useEffect(() => {
    if (!open) return;
    setWorkingOnly(false);
    setLocalImportState({ busy: false, percent: 0, stage: '', error: '' });
    void getOfflineStorageEstimate().then(setStorage);
    void getActiveStorageBackend().then(setStorageBackend);
  }, [open]);

  const hasServers = servers.length > 0;
  const readyServers = useMemo(
    () => servers.filter((s) => s.status === 'ready'),
    [servers]
  );
  const checkingCount = useMemo(
    () => servers.filter((s) => s.status === 'checking').length,
    [servers]
  );
  const checkedCount = servers.length - checkingCount;

  const activeServer = useMemo(() => {
    if (!hasServers) return undefined;
    return (
      servers.find((s) => s.id === selectedServerId) ||
      readyServers[0] ||
      servers[0]
    );
  }, [hasServers, servers, selectedServerId, readyServers]);

  const displayedServers = useMemo(
    () => (workingOnly ? readyServers : servers),
    [workingOnly, readyServers, servers]
  );

  // Use the selected server's options when server list is active; fall back to flat options otherwise
  const activeOptions = useMemo(() => {
    if (hasServers) {
      return activeServer?.options || [];
    }
    return options;
  }, [hasServers, activeServer, options]);

  useEffect(() => {
    if (!open) return;
    if (!activeOptions.length) {
      setSelectedId('');
      return;
    }
    const stillValid = activeOptions.some((o) => o.id === selectedId);
    if (stillValid) return;
    const preferred =
      activeOptions.find((o) => o.height === 720) ||
      activeOptions.find((o) => o.height > 0 && o.height <= 1080) ||
      activeOptions[0];
    setSelectedId(preferred.id);
  }, [open, activeOptions, selectedId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedOption =
    activeOptions.find((o) => o.id === selectedId) || activeOptions[0] || null;
  const freeBytes =
    storage.quotaBytes > 0 ? Math.max(0, storage.quotaBytes - storage.usageBytes) : 0;
  const safeExternalLinks = externalDownloads.filter((item) => isSafeHttpsLink(item.url));
  const selectedServerReady = !hasServers || activeServer?.status === 'ready';
  const nextWorkingServer = readyServers.find((s) => s.id !== activeServer?.id) || readyServers[0];
  const canSaveOffline =
    Boolean(selectedOption) && selectedServerReady && !(loading && !readyServers.length);
  const mp4TargetServer = activeServer?.status === 'ready' ? activeServer : nextWorkingServer;

  const renderStatusBadge = (server: OfflineDownloadServer) => {
    if (server.status === 'checking') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-[#c8c2c5]">
          <Loader2 className="h-2.5 w-2.5 animate-spin text-[#fb7185]" aria-hidden="true" />
          <span>Checking…</span>
        </span>
      );
    }
    if (server.status === 'ready') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
          <Check className="h-2.5 w-2.5" aria-hidden="true" />
          <span>Ready{server.latencyMs ? ` · ${server.latencyMs}ms` : ''}</span>
        </span>
      );
    }
    if (server.status === 'blocked') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
          <ShieldOff className="h-2.5 w-2.5" aria-hidden="true" />
          <span>{server.reason || 'Blocked (403)'}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
        <span>{server.reason || 'Unavailable'}</span>
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/80 px-4 py-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offlineQualityHeading"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-white/[0.12] bg-[#0f0f14] text-[#f4f1f0] shadow-[0_24px_64px_rgba(0,0,0,0.9)] overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="min-w-0">
            <h2 id="offlineQualityHeading" className="font-display text-base font-bold text-white">
              Download Options
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#9e989a]">
              {title} · {episodeLabel}
              {isAnime && audioTrack ? ` · ${audioTrack.toUpperCase()}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close download options"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-[#9e989a] hover:bg-white/[0.08] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <p className="text-xs leading-relaxed text-[#a8a2a5]">
            Choose a working server and quality for{' '}
            <span className="font-semibold text-white">Download Offline (YORU-ENC)</span> — AES-256-GCM
            encrypted chunks saved inside DIYNOSK — or pick{' '}
            <span className="font-semibold text-white">Download MP4</span> for a standard playable
            external file.
          </p>

          {alreadySavedQuality && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Already saved at {alreadySavedQuality}. Picking another replaces it.</span>
            </div>
          )}

          {/* Server / Mirror Pre-flight Selector */}
          {hasServers && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="font-semibold uppercase tracking-[0.08em] text-[#b5afb2]">
                    Servers &amp; Mirrors
                  </span>
                  <span className="tabular-nums text-[#8e888a]">
                    {readyServers.length} ready · {checkedCount}/{servers.length} checked
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={workingOnly}
                    onClick={() => setWorkingOnly((prev) => !prev)}
                    className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[10px] font-semibold transition-colors cursor-pointer ${
                      workingOnly
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                        : 'border-white/12 bg-white/[0.04] text-[#b5afb2] hover:border-white/25 hover:text-white'
                    }`}
                  >
                    <span>Working only</span>
                    <span className="tabular-nums opacity-80">({readyServers.length})</span>
                  </button>

                  {onRecheckServers && (
                    <button
                      type="button"
                      disabled={loading && checkingCount > 0}
                      onClick={onRecheckServers}
                      title="Re-check all servers"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-white/12 bg-white/[0.04] px-2 text-[10px] font-semibold text-[#c8c2c5] hover:border-white/25 hover:text-white disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <RotateCcw
                        className={`h-3 w-3 ${checkingCount > 0 ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Re-check</span>
                    </button>
                  )}
                </div>
              </div>

              {displayedServers.length === 0 ? (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-3 text-center text-xs text-[#9e989a]">
                  {checkingCount > 0
                    ? 'Still checking servers for a working mirror…'
                    : 'No working servers matched yet.'}
                  {workingOnly && servers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setWorkingOnly(false)}
                      className="ml-2 underline text-[#fb7185] hover:text-white cursor-pointer"
                    >
                      Show all ({servers.length})
                    </button>
                  )}
                </div>
              ) : (
                <div
                  className="max-h-[168px] overflow-y-auto episode-scroll space-y-1.5 pr-1"
                  role="radiogroup"
                  aria-label="Select download server"
                >
                  {displayedServers.map((server) => {
                    const isSelected = activeServer?.id === server.id;
                    return (
                      <button
                        key={server.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => onSelectServer?.(server.id)}
                        className={`flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? server.status === 'ready'
                              ? 'border-emerald-500/60 bg-emerald-500/[0.09] text-white'
                              : 'border-[#e11d48]/70 bg-[#e11d48]/[0.1] text-white'
                            : 'border-white/[0.07] bg-white/[0.03] text-[#d4ced0] hover:border-white/[0.18] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
                              isSelected
                                ? server.status === 'ready'
                                  ? 'border-emerald-400 bg-emerald-500 text-white'
                                  : 'border-[#fb7185] bg-[#e11d48] text-white'
                                : 'border-white/25 bg-transparent'
                            }`}
                          >
                            {isSelected && <Check className="h-2.5 w-2.5" />}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-white">
                              {server.label}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-[#9e989a] tabular-nums">
                              <span>{server.isHls ? 'HLS' : 'MP4'}</span>
                              {server.qualityHint && (
                                <>
                                  <span>·</span>
                                  <span>{server.qualityHint}</span>
                                </>
                              )}
                              {server.supportsRange && (
                                <>
                                  <span>·</span>
                                  <span>Resumable</span>
                                </>
                              )}
                              {server.contentLength && server.contentLength > 0 ? (
                                <>
                                  <span>·</span>
                                  <span>~{formatBytesCompact(server.contentLength)}</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        {renderStatusBadge(server)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quality Selection / Status */}
          {loading && !hasServers ? (
            <div className="flex items-center justify-center gap-2.5 py-8 text-xs text-[#b5afb2]">
              <Loader2 className="h-4 w-4 animate-spin text-[#fb7185]" aria-hidden="true" />
              <span>Finding and checking available servers…</span>
            </div>
          ) : hasServers && activeServer?.status === 'checking' ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-4 text-xs text-[#b5afb2]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#fb7185]" aria-hidden="true" />
              <span>Checking {activeServer.label}…</span>
            </div>
          ) : hasServers && activeServer && activeServer.status !== 'ready' ? (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-3.5 text-center space-y-2.5">
              <p className="text-xs leading-relaxed text-[#fda4af]">
                {activeServer.label}: {activeServer.reason || 'Server unavailable for offline download.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {nextWorkingServer && nextWorkingServer.id !== activeServer.id && (
                  <button
                    type="button"
                    onClick={() => onSelectServer?.(nextWorkingServer.id)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Switch to {nextWorkingServer.label}</span>
                  </button>
                )}
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-3 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Try other servers</span>
                  </button>
                )}
              </div>
            </div>
          ) : error && !activeOptions.length ? (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-5 text-center space-y-3">
              <p className="text-xs leading-relaxed text-[#fda4af]">{error}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-3.5 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Try other servers</span>
                </button>
              )}
            </div>
          ) : activeOptions.length > 0 ? (
            <div className="space-y-1.5">
              {hasServers && (
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#b5afb2]">
                  Available Qualities
                </p>
              )}
              <div
                className="max-h-[180px] overflow-y-auto episode-scroll space-y-1.5 pr-1"
                role="radiogroup"
                aria-label="Select download quality"
              >
                {activeOptions.map((opt) => {
                  const active = selectedOption?.id === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setSelectedId(opt.id)}
                      className={`flex min-h-[50px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#e11d48] bg-[#e11d48]/[0.14] text-white'
                          : 'border-white/[0.07] bg-white/[0.03] text-[#d4ced0] hover:border-white/[0.18] hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          aria-hidden="true"
                          className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                            active
                              ? 'border-[#fb7185] bg-[#e11d48] text-white'
                              : 'border-white/25 bg-transparent'
                          }`}
                        >
                          {active && <Check className="h-3 w-3" />}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold tabular-nums text-white">
                              {opt.label}
                            </span>
                            <span className="truncate text-[11px] text-[#9e989a]">
                              {opt.sourceLabel}
                            </span>
                          </div>
                          {opt.sublabel && (
                            <p className="text-[11px] text-[#8e888a]">{opt.sublabel}</p>
                          )}
                        </div>
                      </div>

                      {opt.estimatedBytes ? (
                        <span className="shrink-0 text-xs font-semibold text-[#c8c2c5] tabular-nums">
                          ~{formatBytesCompact(opt.estimatedBytes)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            !loading && (
              <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-5 text-center space-y-3">
                <p className="text-xs leading-relaxed text-[#fda4af]">
                  No downloadable stream quality is available right now. Try switching to another
                  server first.
                </p>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] px-3.5 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Try other servers</span>
                  </button>
                )}
              </div>
            )
          )}

          {/* Direct host links from WitAnime / Arabic servers when provided */}
          {!loading && safeExternalLinks.length > 0 && (
            <div className="space-y-1.5 border-t border-white/[0.08] pt-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                Direct links from Arabic servers
              </p>
              <div className="max-h-[110px] overflow-y-auto episode-scroll space-y-1.5 pr-1">
                {safeExternalLinks.map((link, idx) => (
                  <a
                    key={link.id || `${link.url}-${idx}`}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[40px] items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-[#e5e0e2] hover:border-white/[0.2] hover:bg-white/[0.07] hover:text-white transition-colors"
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-semibold">{link.label}</span>
                      {link.quality ? (
                        <span className="ml-1.5 text-[#9e989a] tabular-nums">{link.quality}</span>
                      ) : null}
                      {link.serverName ? (
                        <span className="ml-1.5 text-[#7f797c]">· {link.serverName}</span>
                      ) : null}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#9e989a]" aria-hidden="true" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Per-mirror failure diagnostics when all checked servers failed/blocked */}
          {hasServers && checkingCount === 0 && readyServers.length === 0 && (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-3.5 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-rose-200">
                  Mirror diagnostics ({servers.length} failed)
                </span>
                <span className="text-[10px] text-rose-200/80">
                  Direct + Proxy + Range checked
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-[#fda4af]/90">
                Remote CDNs rejected automated requests (hotlink protection, IP gating, or expired
                signed URLs). You can still import a local video file below to encrypt &amp; watch
                offline inside DIYNOSK.
              </p>
              <div className="max-h-[112px] overflow-y-auto episode-scroll space-y-1 pr-1">
                {servers.map((s) => (
                  <div
                    key={`diag-${s.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg bg-black/30 px-2.5 py-1.5 text-[10px]"
                  >
                    <span className="truncate font-semibold text-[#e5e0e2]">{s.label}</span>
                    <span className="shrink-0 tabular-nums text-rose-300">
                      {s.statusCode ? `HTTP ${s.statusCode} · ` : ''}
                      {s.reason || 'Unavailable'}
                      {s.latencyMs ? ` (${s.latencyMs}ms)` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Storage Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-[11px] text-[#9e989a] tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-[#b5afb2]" aria-hidden="true" />
              <span>
                DIYNOSK storage: {formatBytesCompact(storage.downloadsBytes)} ·{' '}
                {storageBackend === 'opfs' ? 'OPFS disk vault' : 'IndexedDB'}
              </span>
            </span>
            {freeBytes > 0 && <span>{formatBytesCompact(freeBytes)} free</span>}
          </div>

          {/* Primary Dual CTAs */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={!canSaveOffline || localImportState.busy}
              onClick={() => selectedOption && onSelect(selectedOption, activeServer?.id)}
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#e11d48] px-4 text-sm font-semibold text-white hover:bg-[#be123c] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>
                {canSaveOffline && selectedOption
                  ? `Save offline · ${selectedOption.label} (YORU-ENC)`
                  : checkingCount > 0
                    ? 'Checking servers…'
                    : 'Select a working server to save'}
              </span>
            </button>

            {onExportMp4 && (
              <button
                type="button"
                disabled={(hasServers && checkingCount === servers.length) || localImportState.busy}
                onClick={() => {
                  const chosenOpt =
                    mp4TargetServer?.id === activeServer?.id
                      ? selectedOption || undefined
                      : mp4TargetServer?.options[0];
                  onClose();
                  onExportMp4(mp4TargetServer, chosenOpt);
                }}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-semibold text-[#e5e0e2] hover:border-white/30 hover:text-white disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {mp4TargetServer
                    ? `Download MP4 via ${mp4TargetServer.label}`
                    : 'Download MP4 (Standard playable file)'}
                </span>
              </button>
            )}

            {onImportLocalVideo && (
              <div className="space-y-1.5">
                <input
                  ref={localFileInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.webm,.mov,.mkv,.ts"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (localFileInputRef.current) localFileInputRef.current.value = '';
                    if (!file) return;
                    setLocalImportState({
                      busy: true,
                      percent: 1,
                      stage: 'Validating video file…',
                      error: '',
                    });
                    void onImportLocalVideo(file, (percent, stage) => {
                      setLocalImportState({ busy: true, percent, stage, error: '' });
                    })
                      .then(() => {
                        setLocalImportState({ busy: false, percent: 100, stage: '', error: '' });
                        onClose();
                      })
                      .catch((err: any) => {
                        setLocalImportState({
                          busy: false,
                          percent: 0,
                          stage: '',
                          error: err?.message || 'Could not import and encrypt local video.',
                        });
                      });
                  }}
                />
                <button
                  type="button"
                  disabled={localImportState.busy}
                  onClick={() => localFileInputRef.current?.click()}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-4 text-xs font-semibold text-emerald-200 hover:border-emerald-400/50 hover:bg-emerald-500/[0.12] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {localImportState.busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {localImportState.busy
                      ? `${localImportState.stage || 'Encrypting…'} (${localImportState.percent}%)`
                      : 'Import & encrypt local video into DIYNOSK'}
                  </span>
                </button>
                {localImportState.error && (
                  <p className="text-center text-[11px] text-[#fda4af]">{localImportState.error}</p>
                )}
              </div>
            )}
          </div>

          <p className="text-center text-[10px] leading-relaxed text-[#7f797c]">
            Offline YORU-ENC videos use AES-256-GCM encryption bound to this browser. Clearing site
            data or switching browsers/devices will remove saved videos and encryption keys.
          </p>
        </div>
      </div>
    </div>
  );
};
