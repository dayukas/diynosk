import React, { useEffect, useState } from 'react';
import { Check, Download, ExternalLink, HardDrive, Loader2, RotateCcw, X } from 'lucide-react';
import {
  formatBytesCompact,
  getOfflineStorageEstimate,
  type OfflineQualityOption,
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
  externalDownloads?: ExternalDownloadLink[];
  alreadySavedQuality?: string;
  onSelect: (option: OfflineQualityOption) => void;
  onRetry?: () => void;
  onExportMp4?: () => void;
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
  externalDownloads = [],
  alreadySavedQuality,
  onSelect,
  onRetry,
  onExportMp4,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string>('');
  const [storage, setStorage] = useState<OfflineStorageEstimate>({
    usageBytes: 0,
    quotaBytes: 0,
    downloadsBytes: 0,
    partialDownloadsBytes: 0,
    otherAppBytes: 0,
  });

  useEffect(() => {
    if (!open) return;
    void getOfflineStorageEstimate().then(setStorage);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!options.length) {
      setSelectedId('');
      return;
    }
    const preferred =
      options.find((o) => o.height === 720) ||
      options.find((o) => o.height > 0 && o.height <= 1080) ||
      options[0];
    setSelectedId(preferred.id);
  }, [open, options]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedOption = options.find((o) => o.id === selectedId) || options[0] || null;
  const freeBytes = storage.quotaBytes > 0 ? Math.max(0, storage.quotaBytes - storage.usageBytes) : 0;
  const safeExternalLinks = externalDownloads.filter((item) => isSafeHttpsLink(item.url));

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/80 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offlineQualityHeading"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-white/[0.12] bg-[#0f0f14] text-[#f4f1f0] shadow-[0_24px_64px_rgba(0,0,0,0.9)] overflow-hidden">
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
            aria-label="Close download quality picker"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-[#9e989a] hover:bg-white/[0.08] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <p className="text-xs leading-relaxed text-[#a8a2a5]">
            Choose a quality for <span className="font-semibold text-white">Download Offline (.diynosk)</span> — encrypted AES-GCM chunks played inside DIYNOSK only — or pick <span className="font-semibold text-white">Download MP4</span> for a standard playable file.
          </p>

          {alreadySavedQuality && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Already saved at {alreadySavedQuality}. Picking another replaces it.</span>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2.5 py-8 text-xs text-[#b5afb2]">
              <Loader2 className="h-4 w-4 animate-spin text-[#fb7185]" aria-hidden="true" />
              <span>Checking available qualities…</span>
            </div>
          ) : error || !options.length ? (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-5 text-center space-y-3">
              <p className="text-xs leading-relaxed text-[#fda4af]">
                {error || 'No downloadable stream quality is available right now. Try switching to another server first.'}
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
          ) : (
            <div className="max-h-[260px] overflow-y-auto episode-scroll space-y-1.5 pr-1" role="radiogroup" aria-label="Select download quality">
              {options.map((opt) => {
                const active = selectedOption?.id === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedId(opt.id)}
                    className={`flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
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
                          <span className="text-sm font-bold tabular-nums text-white">{opt.label}</span>
                          <span className="truncate text-[11px] text-[#9e989a]">{opt.sourceLabel}</span>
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
          )}

          {/* Direct host links from WitAnime / Arabic servers when provided */}
          {!loading && safeExternalLinks.length > 0 && (
            <div className="space-y-1.5 border-t border-white/[0.08] pt-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                Direct links from Arabic servers
              </p>
              <div className="max-h-[120px] overflow-y-auto episode-scroll space-y-1.5 pr-1">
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

          {/* Storage Footer */}
          <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-[11px] text-[#9e989a] tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-[#b5afb2]" aria-hidden="true" />
              <span>DIYNOSK storage used: {formatBytesCompact(storage.downloadsBytes)}</span>
            </span>
            {freeBytes > 0 && <span>{formatBytesCompact(freeBytes)} free</span>}
          </div>

          {/* Primary Dual CTAs */}
          <div className="space-y-2">
            {(loading || selectedOption || !onRetry) && (
              <button
                type="button"
                disabled={loading || !selectedOption}
                onClick={() => selectedOption && onSelect(selectedOption)}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#e11d48] px-4 text-sm font-semibold text-white hover:bg-[#be123c] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>
                  {selectedOption
                    ? `Download Offline · ${selectedOption.label} (.diynosk)`
                    : 'Download Offline (App Format)'}
                </span>
              </button>
            )}

            {onExportMp4 && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onExportMp4();
                }}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-semibold text-[#e5e0e2] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download MP4 (Standard playable file)</span>
              </button>
            )}
          </div>

          <p className="text-center text-[10px] leading-relaxed text-[#7f797c]">
            Offline .diynosk files use AES-GCM encryption bound to this browser/account (not hardware DRM).
          </p>
        </div>
      </div>
    </div>
  );
};
