import React, { useEffect, useState } from 'react';
import { Film, Info, X } from 'lucide-react';
import type { MediaItem } from '../types/media';
import { fetchItemTrailerKey } from '../services/catalogApi';

interface TrailerModalProps {
  item: MediaItem | null;
  onClose: () => void;
  onOpenDetails: (item: MediaItem) => void;
}

export const TrailerModal: React.FC<TrailerModalProps> = ({ item, onClose, onOpenDetails }) => {
  const [trailerKey, setTrailerKey] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  useEffect(() => {
    if (!item) {
      setTrailerKey('');
      setLoading(false);
      setNotFound(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setTrailerKey('');

    void fetchItemTrailerKey(item, controller.signal).then((key) => {
      if (cancelled) return;
      setTrailerKey(key);
      setNotFound(!key);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [item]);

  if (!item) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/92 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trailerModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[960px] xl:max-w-[1120px] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0e0e13] shadow-[0_32px_90px_rgba(0,0,0,0.85)]">
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] px-4 sm:px-5 py-3">
          <div className="min-w-0 flex items-center gap-2.5">
            <Film className="h-4 w-4 text-[#fb7185] shrink-0" aria-hidden="true" />
            <h2 id="trailerModalTitle" className="font-display truncate text-sm sm:text-base xl:text-lg font-bold text-white">
              {item.title}
              <span className="ml-2 text-xs xl:text-sm font-normal text-[#9e989a]">Official trailer</span>
            </h2>
          </div>

          <button
            type="button"
            data-tv-initial="true"
            onClick={onClose}
            aria-label="Close trailer"
            className="grid h-11 w-11 md:h-9 md:w-9 xl:h-10 xl:w-10 place-items-center rounded-lg text-[#b5afb2] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative aspect-video w-full bg-[#070709]">
          {loading ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs xl:text-sm text-[#a8a2a5]">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-white/15 border-t-[#e11d48]" />
              <span>Loading trailer…</span>
            </div>
          ) : trailerKey ? (
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailerKey)}?autoplay=1&rel=0`}
              title={`${item.title} trailer`}
              sandbox="allow-scripts allow-same-origin allow-presentation"
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
              className="h-full w-full border-0"
            />
          ) : notFound ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-sm xl:text-base font-medium text-[#d4ced0]">
                No official YouTube trailer is listed for this title right now.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenDetails(item);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] px-5 py-2 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                <Info className="h-4 w-4" />
                <span>View full details</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
