import React, { useEffect, useState } from 'react';
import { Film, X } from 'lucide-react';
import type { DetailCastMember, MediaItem, PersonFilmography } from '../types/media';
import { fetchPersonFilmography, trustedArtworkUrl } from '../services/catalogApi';
import { MediaCard } from './MediaCard';

interface CastModalProps {
  person: DetailCastMember | null;
  favoritesSet: Set<string>;
  laterSet: Set<string>;
  onClose: () => void;
  onSelectMedia: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
  onToggleLater: (item: MediaItem) => void;
}

export const CastModal: React.FC<CastModalProps> = ({
  person,
  favoritesSet,
  laterSet,
  onClose,
  onSelectMedia,
  onToggleFavorite,
  onToggleLater,
}) => {
  const [filmography, setFilmography] = useState<PersonFilmography | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!person) {
      setFilmography(null);
      setError(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError(false);

    fetchPersonFilmography(person, controller.signal)
      .then((data) => {
        if (!cancelled) setFilmography(data);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [person, retryNonce]);

  useEffect(() => {
    if (!person) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [person, onClose]);

  if (!person) return null;

  const portrait = trustedArtworkUrl(filmography?.image || person.image);
  const credits = filmography?.credits || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-3 sm:px-6 py-4 sm:py-6 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="castModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex max-h-[88vh] w-full max-w-4xl xl:max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0e0e13] text-[#f4f1f0] shadow-[0_28px_80px_rgba(0,0,0,0.9)]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] p-4 sm:p-6">
          <div className="flex items-center gap-4 min-w-0">
            <div className="h-20 w-16 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-[#17171f] grid place-items-center">
              {portrait ? (
                <img
                  src={portrait}
                  alt={filmography?.name || person.name}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <Film className="h-6 w-6 text-[#e11d48]/70" />
              )}
            </div>

            <div className="min-w-0">
              <div className="text-[11px] xl:text-xs font-semibold uppercase tracking-[0.12em] text-[#fb7185]">
                {person.kind === 'anilist_character' ? 'Anime character' : 'Cast filmography'}
              </div>
              <h2 id="castModalTitle" className="mt-0.5 font-display text-xl sm:text-2xl xl:text-3xl font-bold text-white truncate">
                {filmography?.name || person.name}
              </h2>
              {(filmography?.knownFor || person.character) && (
                <p className="mt-1 text-xs xl:text-sm text-[#a8a2a5] truncate">
                  {[person.character ? `as ${person.character}` : '', filmography?.knownFor]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close filmography"
            className="grid h-11 w-11 md:h-9 md:w-9 xl:h-10 xl:w-10 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-[#d4ced0] hover:border-white/25 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {filmography?.biography && (
            <p className="text-xs xl:text-sm leading-relaxed text-[#c9c3c5] line-clamp-4">{filmography.biography}</p>
          )}

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5 sm:gap-4 xl:gap-5" aria-busy="true">
              {Array.from({ length: 8 }, (_, idx) => (
                <div key={idx} className="aspect-[2/3] w-full rounded-lg border border-white/[0.06] skeleton-shimmer" />
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <p className="text-xs xl:text-sm text-[#fda4af]">Could not load filmography right now.</p>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="min-h-[44px] rounded-lg border border-white/15 bg-white/[0.04] px-5 py-2 text-xs xl:text-sm font-medium text-white hover:border-[#e11d48] cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : credits.length > 0 ? (
            <div>
              <h3 className="mb-3 font-display text-sm xl:text-base font-bold text-white">
                Known titles ({credits.length})
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5 sm:gap-4 xl:gap-5">
                {credits.map((credit, idx) => (
                  <MediaCard
                    key={`${credit.kind}:${credit.id}:${idx}`}
                    item={credit}
                    isFavorite={favoritesSet.has(credit.title)}
                    isLater={laterSet.has(credit.title)}
                    onOpenDetails={(item) => {
                      onClose();
                      onSelectMedia(item);
                    }}
                    onToggleFavorite={onToggleFavorite}
                    onToggleLater={onToggleLater}
                  />
                ))}
              </div>
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-[#9e989a]">
              No matching catalogue credits found for this person.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
