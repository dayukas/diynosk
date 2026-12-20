import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileDown,
  HardDrive,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  cancelOfflineDownload,
  clearAllOfflineDownloads,
  computeStorageBreakdown,
  CONTAINER_EXTENSION,
  deleteOfflineDownload,
  exportVaultAsContainerFile,
  formatBytesCompact,
  formatEtaCompact,
  formatSpeedCompact,
  importContainerFileIntoVault,
  listOfflineDownloads,
  offlineCacheBasePath,
  pauseAllOfflineDownloads,
  pauseOfflineDownload,
  resumeAllOfflineDownloads,
  resumeOfflineDownload,
  retryOfflineDownload,
  summarizeOfflineDownloads,
  type OfflineStorageEstimate,
  type OfflineVideoRecord,
  type StorageBreakdownSegment,
} from '../services/offlineDownloads';
import { buildEpisodeDownloadFilename, exportStreamAsMp4 } from '../services/mp4Downloader';
import {
  getYoruVirtualPaths,
  useYoruDownloads,
  yoruDownloadManager,
  YORU_STATE_LABELS,
  type YoruVideoRecord,
} from '../services/yoruOffline';

type ManagerFilter = 'all' | 'active' | 'completed' | 'failed';

interface DownloadManagerViewProps {
  downloads: OfflineVideoRecord[];
  storageEstimate: OfflineStorageEstimate;
  onPlayOffline?: (record: OfflineVideoRecord) => void;
  onBrowseTitles: () => void;
  onShowToast?: (msg: string) => void;
}

const SEGMENT_COLOR_CLASS: Record<StorageBreakdownSegment['key'], string> = {
  film: 'bg-[#e11d48]',
  series: 'bg-amber-500',
  anime: 'bg-indigo-500',
  partial: 'bg-sky-400',
  other: 'bg-white/25',
};

const STATUS_SORT_ORDER: Record<OfflineVideoRecord['status'], number> = {
  downloading: 0,
  paused: 1,
  failed: 2,
  completed: 3,
};

const KIND_LABEL: Record<OfflineVideoRecord['kind'], string> = {
  Film: 'Film',
  Series: 'Series',
  Anime: 'Anime',
};

export const DownloadManagerView: React.FC<DownloadManagerViewProps> = ({
  downloads,
  storageEstimate,
  onPlayOffline,
  onBrowseTitles,
  onShowToast,
}) => {
  const [filter, setFilter] = useState<ManagerFilter>('all');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [exportingMp4Id, setExportingMp4Id] = useState<{ id: string; percent: number } | null>(null);
  const [exportingContainerId, setExportingContainerId] = useState<{ id: string; percent: number } | null>(null);
  const [importingContainer, setImportingContainer] = useState(false);
  const mp4ExportAbortRef = useRef<AbortController | null>(null);
  const containerImportInputRef = useRef<HTMLInputElement | null>(null);
  const yoruDownloads = useYoruDownloads();

  const playYoruRecord = (yrec: YoruVideoRecord) => {
    if (yrec.status !== 'completed' || !onPlayOffline) return;
    const mapped: OfflineVideoRecord = {
      id: yrec.mediaKey,
      watchIdentity: yrec.watchIdentity,
      title: yrec.title,
      kind: yrec.kind,
      format: yrec.format,
      season: yrec.season,
      episode: yrec.episode,
      episodeLabel: yrec.episodeLabel,
      poster: yrec.poster,
      year: yrec.year,
      genres: yrec.genres,
      quality: yrec.quality,
      streamFormat: yrec.streamFormat === 'hls' ? 'hls' : 'mp4',
      sourceLabel: yrec.sourceLabel,
      status: 'completed',
      bytesDownloaded: yrec.bytesDownloaded,
      totalBytes: yrec.totalBytes,
      progressPercent: 100,
      durationSeconds: yrec.durationSeconds,
      createdAt: yrec.createdAt,
      completedAt: yrec.completedAt,
      encrypted: true,
    };
    onPlayOffline(mapped);
  };

  useEffect(() => {
    if (!confirmClearAll) return;
    const timer = window.setTimeout(() => setConfirmClearAll(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmClearAll]);

  const summary = useMemo(() => summarizeOfflineDownloads(downloads), [downloads]);
  const storageBreakdown = useMemo(
    () => computeStorageBreakdown(summary, storageEstimate),
    [summary, storageEstimate]
  );

  const activeQueueCount = summary.activeCount + summary.pausedCount;
  const resumablePausedCount = useMemo(
    () => downloads.filter((r) => r.status === 'paused' && Boolean(r.streamUrl)).length,
    [downloads]
  );

  const filteredDownloads = useMemo(() => {
    const base = downloads.filter((rec) => {
      if (filter === 'active') return rec.status === 'downloading' || rec.status === 'paused';
      if (filter === 'completed') return rec.status === 'completed';
      if (filter === 'failed') return rec.status === 'failed';
      return true;
    });
    return [...base].sort((a, b) => {
      const orderDiff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
      if (orderDiff !== 0) return orderDiff;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }, [downloads, filter]);

  const filterTabs: Array<{ id: ManagerFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: summary.total },
    { id: 'active', label: 'Active & Paused', count: activeQueueCount },
    { id: 'completed', label: 'Completed', count: summary.completedCount },
    { id: 'failed', label: 'Failed', count: summary.failedCount },
  ];

  const handleResume = (rec: OfflineVideoRecord) => {
    void resumeOfflineDownload(rec.id)
      .then((res) => {
        if (!res) {
          onShowToast?.('Open this title online to restart the download.');
        }
      })
      .catch((err: any) => {
        if (err?.name !== 'AbortError') {
          onShowToast?.(err?.message || 'Could not resume download.');
        }
      });
  };

  const handleRetry = (rec: OfflineVideoRecord) => {
    void retryOfflineDownload(rec.id)
      .then((res) => {
        if (!res) {
          onShowToast?.('Open this title online to restart the download.');
        }
      })
      .catch((err: any) => {
        if (err?.name !== 'AbortError') {
          onShowToast?.(err?.message || 'Could not retry download.');
        }
      });
  };

  const handleExportMp4 = (rec: OfflineVideoRecord) => {
    const ctrl = new AbortController();
    mp4ExportAbortRef.current = ctrl;
    setExportingMp4Id({ id: rec.id, percent: 1 });
    const filename = buildEpisodeDownloadFilename({
      title: rec.title,
      kind: rec.kind,
      season: rec.season,
      episode: rec.episode,
    });
    void exportStreamAsMp4({
      streamUrl: '',
      offlineId: rec.id,
      filename,
      signal: ctrl.signal,
      onProgress: (pct) => {
        setExportingMp4Id({ id: rec.id, percent: pct });
      },
    })
      .then(() => {
        setExportingMp4Id(null);
        onShowToast?.(`Saved ${filename}`);
      })
      .catch((err: any) => {
        setExportingMp4Id(null);
        if (err?.name !== 'AbortError') {
          onShowToast?.(err?.message || 'Could not export MP4.');
        }
      });
  };

  const handleExportContainer = (rec: OfflineVideoRecord) => {
    setExportingContainerId({ id: rec.id, percent: 5 });
    void exportVaultAsContainerFile(rec, {
      onProgress: (pct) => setExportingContainerId({ id: rec.id, percent: pct }),
    })
      .then(({ filename }) => {
        setExportingContainerId(null);
        onShowToast?.(`Saved encrypted ${filename}`);
      })
      .catch((err: any) => {
        setExportingContainerId(null);
        if (err?.name !== 'AbortError') {
          onShowToast?.(err?.message || `Could not export ${CONTAINER_EXTENSION} file.`);
        }
      });
  };

  const handleImportContainerFile = (file: File | undefined) => {
    if (!file) return;
    setImportingContainer(true);
    void importContainerFileIntoVault(file)
      .then(async (rec) => {
        await listOfflineDownloads();
        onShowToast?.(`Imported "${rec.title}" (${CONTAINER_EXTENSION})`);
      })
      .catch((err: any) => {
        onShowToast?.(err?.message || `Could not import ${CONTAINER_EXTENSION} file.`);
      })
      .finally(() => {
        setImportingContainer(false);
        if (containerImportInputRef.current) {
          containerImportInputRef.current.value = '';
        }
      });
  };

  return (
    <div className="mt-7 space-y-5">
      {/* Header & Global Queue Controls */}
      <div className="flex flex-wrap items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl xl:text-2xl font-bold text-white">
            Download Manager
          </h2>
          <p className="mt-1 text-xs xl:text-sm text-[#9e989a]">
            Monitor active downloads, pause or resume anytime, and manage space saved inside DIYNOSK.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={containerImportInputRef}
            type="file"
            accept={`${CONTAINER_EXTENSION},application/octet-stream`}
            className="hidden"
            onChange={(e) => handleImportContainerFile(e.target.files?.[0])}
          />
          <button
            type="button"
            disabled={importingContainer}
            onClick={() => containerImportInputRef.current?.click()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs font-semibold text-[#e4dfe0] hover:border-white/30 hover:text-white disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>{importingContainer ? 'Importing…' : `Import ${CONTAINER_EXTENSION}`}</span>
          </button>

          {summary.activeCount > 0 && (
            <button
              type="button"
              onClick={() => {
                void pauseAllOfflineDownloads().then(() => {
                  onShowToast?.('Paused active downloads');
                });
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs font-semibold text-[#e4dfe0] hover:border-amber-400/50 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Pause className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>Pause all</span>
            </button>
          )}

          {resumablePausedCount > 0 && (
            <button
              type="button"
              onClick={() => {
                void resumeAllOfflineDownloads();
                onShowToast?.(`Resuming ${resumablePausedCount} download${resumablePausedCount === 1 ? '' : 's'}`);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Resume all ({resumablePausedCount})</span>
            </button>
          )}

          {downloads.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (!confirmClearAll) {
                  setConfirmClearAll(true);
                  return;
                }
                setConfirmClearAll(false);
                void clearAllOfflineDownloads().then(() => {
                  onShowToast?.('Cleared all offline downloads');
                });
              }}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                confirmClearAll
                  ? 'border-[#e11d48] bg-[#e11d48] font-semibold text-white'
                  : 'border-white/15 bg-white/[0.04] text-[#d4ced0] hover:border-[#e11d48] hover:text-white'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{confirmClearAll ? 'Confirm remove all?' : 'Remove all'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Storage Usage Overview Card */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101016] p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#e11d48]/14 text-[#fb7185]">
              <HardDrive className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-medium text-[#9e989a]">DIYNOSK offline video storage</p>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span className="font-display text-2xl sm:text-3xl font-extrabold text-white">
                  {formatBytesCompact(summary.totalStoredBytes)}
                </span>
                {storageEstimate.quotaBytes > 0 && (
                  <span className="text-xs text-[#9e989a]">
                    of {formatBytesCompact(storageEstimate.quotaBytes)} browser capacity ·{' '}
                    <span className="text-[#e4dfe0]">
                      {formatBytesCompact(storageBreakdown.freeBytes)} free
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
            <div>
              <span className="text-[#8e888a]">Ready </span>
              <span className="font-semibold text-white">{summary.completedCount}</span>
            </div>
            <div>
              <span className="text-[#8e888a]">Active </span>
              <span className="font-semibold text-white">{summary.activeCount}</span>
            </div>
            <div>
              <span className="text-[#8e888a]">Paused </span>
              <span className="font-semibold text-white">{summary.pausedCount}</span>
            </div>
            {summary.activeCount > 0 && summary.totalSpeedBps > 0 && (
              <div className="text-[#fb7185] font-semibold">
                {formatSpeedCompact(summary.totalSpeedBps)}
              </div>
            )}
          </div>
        </div>

        {/* Segmented Storage Bar */}
        <div
          className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
          role="img"
          aria-label={`Storage breakdown: ${formatBytesCompact(summary.totalStoredBytes)} used by offline videos`}
        >
          {storageBreakdown.segments.map((seg) => (
            <div
              key={seg.key}
              className={`${SEGMENT_COLOR_CLASS[seg.key]} h-full transition-all duration-300`}
              style={{ width: `${seg.percent}%` }}
              title={`${seg.label}: ${formatBytesCompact(seg.bytes)}`}
            />
          ))}
        </div>

        {/* Category Legend */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-[11px] sm:text-xs text-[#b5afb2] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {storageBreakdown.segments.length > 0 ? (
              storageBreakdown.segments.map((seg) => (
                <span key={seg.key} className="inline-flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${SEGMENT_COLOR_CLASS[seg.key]}`}
                    aria-hidden="true"
                  />
                  <span className="text-[#d4ced0]">{seg.label}</span>
                  <span className="text-[#8e888a]">{formatBytesCompact(seg.bytes)}</span>
                </span>
              ))
            ) : (
              <span className="text-[#8e888a]">
                No offline videos saved yet — downloaded titles stay inside DIYNOSK.
              </span>
            )}
          </div>
          {storageEstimate.quotaBytes > 0 && (
            <span className="text-[#8e888a]">{storageBreakdown.usedPercent}% of storage used</span>
          )}
        </div>
      </div>

      {/* Browser Storage & Key Retention Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-4 py-3 text-xs text-amber-100/90">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
        <p className="leading-relaxed">
          <span className="font-semibold text-white">YORU-ENC encrypted storage:</span> Offline
          videos are encrypted with AES-256-GCM using a non-exportable key stored inside this
          browser. Clearing site data, uninstalling the browser, or switching devices will lose
          saved offline files and decryption keys.
        </p>
      </div>

      {/* YORU-ENC Live Queue & Verified Downloads */}
      {yoruDownloads.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-[#e4dfe0]">
              YORU-ENC Encrypted Queue ({yoruDownloads.length})
            </h3>
            <span className="text-[11px] text-[#9e989a]">
              OPFS + IndexedDB · Service Worker Range Playback
            </span>
          </div>
          <div className="rounded-xl border border-emerald-500/20 bg-[#101016] divide-y divide-white/[0.07]">
            {yoruDownloads.map((yrec) => {
              const isBusy =
                yrec.status === 'waiting' ||
                yrec.status === 'resolving' ||
                yrec.status === 'downloading' ||
                yrec.status === 'encrypting' ||
                yrec.status === 'verifying';
              const isDone = yrec.status === 'completed';
              const isPaused = yrec.status === 'paused';
              const isFailed = yrec.status === 'failed';
              const posterSrc = yrec.hasPosterChunk
                ? getYoruVirtualPaths(yrec.id, yrec.streamFormat, yrec.masterManifestKey).posterUrl
                : yrec.poster;

              return (
                <div
                  key={yrec.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 transition-colors hover:bg-white/[0.015]"
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    {posterSrc ? (
                      <img
                        src={posterSrc}
                        alt=""
                        className="h-20 w-14 shrink-0 rounded-md object-cover bg-[#181820]"
                      />
                    ) : (
                      <div className="grid h-20 w-14 shrink-0 place-items-center rounded-md bg-[#181820] text-[#7f797c]">
                        <WifiOff className="h-5 w-5" aria-hidden="true" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="truncate text-sm font-bold text-white">{yrec.title}</h4>
                        <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                          YORU-ENC
                        </span>
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-[#c8c2c5]">
                          {YORU_STATE_LABELS[yrec.status]}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#b5afb2] tabular-nums">
                        {yrec.episodeLabel} · {yrec.quality} · {yrec.streamFormat.toUpperCase()}
                        {yrec.bytesDownloaded > 0 && ` · ${formatBytesCompact(yrec.bytesDownloaded)}`}
                        {yrec.totalBytes > 0 && !isDone ? ` / ${formatBytesCompact(yrec.totalBytes)}` : ''}
                        {` · ${yrec.storageBackend === 'opfs' ? 'OPFS' : 'IndexedDB'}`}
                      </p>
                      {isBusy && (
                        <div className="mt-2 max-w-md space-y-1">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full bg-[#e11d48] transition-all duration-300"
                                style={{ width: `${Math.max(4, yrec.progressPercent)}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-semibold text-[#fb7185] tabular-nums">
                              {yrec.progressPercent}%
                            </span>
                          </div>
                          <p className="text-[11px] text-[#9e989a] tabular-nums">
                            {YORU_STATE_LABELS[yrec.status]}
                            {yrec.speedBytesPerSec > 0 ? ` · ${formatSpeedCompact(yrec.speedBytesPerSec)}` : ''}
                          </p>
                        </div>
                      )}
                      {isFailed && (
                        <p className="mt-1 text-xs text-[#fda4af] truncate">
                          {yrec.error || 'Download failed'}
                        </p>
                      )}
                      {isPaused && (
                        <p className="mt-1 text-xs text-amber-200/85 truncate">
                          {yrec.error || 'Paused — resume anytime from saved chunks.'}
                        </p>
                      )}
                      {isDone && (
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-emerald-300 tabular-nums">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            Verified offline · {yrec.chunkCount} encrypted chunks
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                    {isBusy && (
                      <>
                        <button
                          type="button"
                          onClick={() => void yoruDownloadManager.pause(yrec.id)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-3 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                        >
                          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Pause</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void yoruDownloadManager.cancel(yrec.id)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs text-[#e4dfe0] hover:border-[#e11d48] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      </>
                    )}
                    {isPaused && (
                      <button
                        type="button"
                        onClick={() =>
                          void yoruDownloadManager.resume(yrec.id).catch((err: any) => {
                            onShowToast?.(err?.message || 'Could not resume download.');
                          })
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-3.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Resume</span>
                      </button>
                    )}
                    {isFailed && (
                      <button
                        type="button"
                        onClick={() =>
                          void yoruDownloadManager.retry(yrec.id).catch((err: any) => {
                            onShowToast?.(err?.message || 'Could not retry download.');
                          })
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#e11d48]/50 bg-[#e11d48]/14 hover:bg-[#e11d48] px-3.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}
                    {isDone && onPlayOffline && (
                      <button
                        type="button"
                        onClick={() => playYoruRecord(yrec)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Play offline</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void yoruDownloadManager.delete(yrec.id);
                        onShowToast?.(`Removed YORU-ENC download for ${yrec.title}`);
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs text-[#d4ced0] hover:border-[#e11d48] hover:text-white cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      {downloads.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar" role="tablist" aria-label="Filter downloads">
            {filterTabs.map((tab) => {
              const selected = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setFilter(tab.id)}
                  className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg border px-3.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    selected
                      ? 'border-[#e11d48] bg-[#e11d48] text-white'
                      : 'border-white/12 bg-[#121218] text-[#b5afb2] hover:border-white/25 hover:text-white'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className={`tabular-nums text-[11px] ${selected ? 'text-white/90' : 'text-[#7f797c]'}`}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Task List */}
      {filteredDownloads.length > 0 ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#101016] divide-y divide-white/[0.07]">
          {filteredDownloads.map((rec) => {
            const isActive = rec.status === 'downloading';
            const isPaused = rec.status === 'paused';
            const isFailed = rec.status === 'failed';
            const isDone = rec.status === 'completed';
            const canResume = Boolean(rec.streamUrl);
            const remainingBytes =
              rec.totalBytes > rec.bytesDownloaded ? rec.totalBytes - rec.bytesDownloaded : 0;
            const eta =
              isActive && rec.speedBytesPerSec
                ? formatEtaCompact(remainingBytes, rec.speedBytesPerSec)
                : null;

            return (
              <div
                key={rec.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5 transition-colors hover:bg-white/[0.015]"
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  {rec.poster ? (
                    <img
                      src={rec.poster}
                      onError={(e) => {
                        const fallbackPoster = `${offlineCacheBasePath(rec.id)}/poster`;
                        if (!e.currentTarget.src.endsWith('/poster')) {
                          e.currentTarget.src = fallbackPoster;
                        } else {
                          e.currentTarget.style.display = 'none';
                        }
                      }}
                      alt=""
                      className="h-20 w-14 shrink-0 rounded-md object-cover bg-[#181820]"
                    />
                  ) : (
                    <div className="grid h-20 w-14 shrink-0 place-items-center rounded-md bg-[#181820] text-[#7f797c]">
                      <WifiOff className="h-5 w-5" aria-hidden="true" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-sm sm:text-base font-bold text-white">
                        {rec.title}
                      </h3>
                      <span className="text-[11px] font-medium text-[#8e888a]">
                        {KIND_LABEL[rec.kind]}
                      </span>
                    </div>

                    <p className="mt-0.5 text-xs text-[#b5afb2] tabular-nums">
                      {rec.episodeLabel} · {rec.quality} · {rec.streamFormat.toUpperCase()}
                      {rec.bytesDownloaded > 0 && (
                        <>
                          {' '}
                          · {formatBytesCompact(rec.bytesDownloaded)}
                          {rec.totalBytes > 0 && !isDone
                            ? ` / ${formatBytesCompact(rec.totalBytes)}`
                            : ''}
                        </>
                      )}
                    </p>

                    {isActive && (
                      <div className="mt-2.5 max-w-md space-y-1">
                        <div className="flex items-center gap-2.5">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full bg-[#e11d48] transition-all duration-300"
                              style={{ width: `${Math.max(3, rec.progressPercent)}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-semibold text-[#fb7185] tabular-nums">
                            {rec.progressPercent}%
                          </span>
                        </div>
                        <p className="text-[11px] text-[#9e989a] tabular-nums">
                          Downloading
                          {rec.speedBytesPerSec && rec.speedBytesPerSec > 0
                            ? ` · ${formatSpeedCompact(rec.speedBytesPerSec)}`
                            : ''}
                          {eta ? ` · ~${eta} left` : ''}
                        </p>
                      </div>
                    )}

                    {isPaused && (
                      <div className="mt-2.5 max-w-md space-y-1">
                        <div className="flex items-center gap-2.5">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full bg-amber-400/90 transition-all duration-300"
                              style={{ width: `${Math.max(3, rec.progressPercent)}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-semibold text-amber-300 tabular-nums">
                            {rec.progressPercent}%
                          </span>
                        </div>
                        <p className="text-[11px] text-amber-200/85">
                          {rec.error ||
                            (canResume
                              ? 'Paused — tap Resume to pick up where you left off'
                              : 'Paused — open this title online to restart')}
                        </p>
                      </div>
                    )}

                    {isFailed && (
                      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-[#fda4af]">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{rec.error || 'Download interrupted'}</span>
                      </p>
                    )}

                    {isDone && (
                      <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Ready offline</span>
                        {rec.encrypted ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-200/90 tabular-nums">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            <span>
                              DIYNV1{rec.chunkCount ? ` · ${rec.chunkCount} chunks` : ''}
                              {rec.storageBackend === 'opfs' ? ' · OPFS' : ''}
                            </span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-amber-300/90">Legacy cache</span>
                        )}
                        {rec.subtitleCues?.length ? (
                          <span className="text-[11px] text-emerald-200/80">
                            · {rec.subtitleCues.length} sub lines
                          </span>
                        ) : null}
                      </p>
                    )}
                  </div>
                </div>

                {/* Per-Task Actions */}
                <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                  {isActive && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void pauseOfflineDownload(rec.id);
                          onShowToast?.(`Paused ${rec.title}`);
                        }}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-3.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Pause</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void cancelOfflineDownload(rec.id);
                          onShowToast?.('Download cancelled');
                        }}
                        aria-label={`Cancel download for ${rec.title}`}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel</span>
                      </button>
                    </>
                  )}

                  {isPaused && (
                    <>
                      <button
                        type="button"
                        disabled={!canResume}
                        onClick={() => handleResume(rec)}
                        title={
                          canResume
                            ? `Resume downloading ${rec.title}`
                            : 'Stream link unavailable — open title online to restart'
                        }
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] disabled:opacity-45 disabled:cursor-not-allowed px-4 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Resume</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void deleteOfflineDownload(rec.id);
                          onShowToast?.(`Removed paused download for ${rec.title}`);
                        }}
                        aria-label={`Delete paused download for ${rec.title}`}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}

                  {isFailed && (
                    <>
                      {canResume && (
                        <button
                          type="button"
                          onClick={() => handleRetry(rec)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#e11d48]/50 bg-[#e11d48]/14 hover:bg-[#e11d48] px-3.5 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Retry</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          void deleteOfflineDownload(rec.id);
                          onShowToast?.(`Removed failed download for ${rec.title}`);
                        }}
                        aria-label={`Delete failed download for ${rec.title}`}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}

                  {isDone && (
                    <>
                      {onPlayOffline && (
                        <button
                          type="button"
                          onClick={() => onPlayOffline(rec)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-4 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>Play offline</span>
                        </button>
                      )}
                      {rec.encrypted && (
                        <button
                          type="button"
                          disabled={Boolean(exportingContainerId)}
                          onClick={() => handleExportContainer(rec)}
                          title={`Save encrypted ${CONTAINER_EXTENSION} backup container`}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-200 hover:border-emerald-400/60 hover:text-white disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                        >
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {exportingContainerId?.id === rec.id
                              ? `${exportingContainerId.percent}%`
                              : `Save ${CONTAINER_EXTENSION}`}
                          </span>
                        </button>
                      )}
                      {exportingMp4Id?.id === rec.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            mp4ExportAbortRef.current?.abort();
                            setExportingMp4Id(null);
                            onShowToast?.('MP4 export cancelled');
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/15 px-3 text-xs font-semibold text-amber-200 tabular-nums cursor-pointer whitespace-nowrap"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{exportingMp4Id.percent}%</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(exportingMp4Id)}
                          onClick={() => handleExportMp4(rec)}
                          title="Export offline copy as standard playable .MP4 file"
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-semibold text-[#e4dfe0] hover:border-[#e11d48] hover:text-white disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <FileDown className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                          <span>Save .MP4</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          void deleteOfflineDownload(rec.id);
                          onShowToast?.(`Removed offline copy of ${rec.title}`);
                        }}
                        aria-label={`Delete offline copy of ${rec.title}`}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-white/[0.06] bg-[#101016]/60 py-16 px-4 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-white/[0.04] text-[#fb7185]">
            <Download className="h-6 w-6" aria-hidden="true" />
          </div>
          <h3 className="font-display text-lg xl:text-xl font-bold text-white">
            {downloads.length === 0
              ? 'No offline downloads yet'
              : filter === 'active'
                ? 'No active or paused downloads'
                : filter === 'failed'
                  ? 'No failed downloads'
                  : 'No completed downloads yet'}
          </h3>
          <p className="mt-2 max-w-md mx-auto text-xs xl:text-sm text-[#9e989a]">
            {downloads.length === 0
              ? 'Open any movie, series, or anime and tap Download to save your preferred quality inside DIYNOSK for offline viewing.'
              : 'Switch tabs to view your other saved titles or start a new download.'}
          </p>
          {downloads.length === 0 ? (
            <button
              type="button"
              onClick={onBrowseTitles}
              className="mt-5 inline-flex min-h-[44px] items-center rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              Explore titles
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setFilter('all')}
              className="mt-5 inline-flex min-h-[40px] items-center rounded-lg border border-white/15 bg-white/[0.04] hover:border-white/30 px-4 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              Show all downloads
            </button>
          )}
        </div>
      )}
    </div>
  );
};
