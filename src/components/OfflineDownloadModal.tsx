import React, { useEffect, useState } from 'react';
import { Check, Download, HardDrive, Loader2, X } from 'lucide-react';
import {
  formatBytesCompact,
  getOfflineStorageEstimate,
  type OfflineQualityOption,
  type OfflineStorageEstimate,
} from '../services/offlineDownloads';

interface OfflineDownloadModalProps {
  open: boolean;
  title: string;
  episodeLabel: string;
  audioTrack?: 'sub' | 'dub';
  isAnime?: boolean;
  loading: boolean;
  error: string;
  options: OfflineQualityOption[];
  alreadySavedQuality?: string;
  onSelect: (option: OfflineQualityOption) => void;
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
  alreadySavedQuality,
  onSelect,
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
              Download inside DIYNOSK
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
            Choose a quality to save privately inside DIYNOSK so you can watch offline with no internet. Nothing is saved to your device files.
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
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-5 text-center text-xs text-[#fda4af]">
              {error || 'No downloadable stream quality is available right now. Try switching to another server first.'}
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

          {/* Storage Footer */}
          <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-[11px] text-[#9e989a] tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-[#b5afb2]" aria-hidden="true" />
              <span>DIYNOSK storage used: {formatBytesCompact(storage.downloadsBytes)}</span>
            </span>
            {freeBytes > 0 && <span>{formatBytesCompact(freeBytes)} free</span>}
          </div>

          {/* Primary CTA */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || !selectedOption}
              onClick={() => selectedOption && onSelect(selectedOption)}
              className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#e11d48] px-4 text-sm font-semibold text-white hover:bg-[#be123c] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>
                {selectedOption ? `Save ${selectedOption.label} offline` : 'Save offline'}
              </span>
            </button>
          </div>

          {onExportMp4 && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onExportMp4();
              }}
              className="w-full py-1 text-center text-[11px] text-[#7f797c] hover:text-[#d4ced0] transition-colors cursor-pointer"
            >
              Or export as .MP4 file to device
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
