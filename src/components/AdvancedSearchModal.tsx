import React, { useEffect, useState } from 'react';
import { ArrowRight, Mic, X } from 'lucide-react';
import { ORIGIN_LANGUAGE_OPTIONS } from '../services/catalogApi';
import type { MediaKind, SortMode } from '../types/media';
import { useVoiceSearch } from '../hooks/useVoiceSearch';

export interface AdvancedSearchValues {
  query: string;
  type: 'All' | MediaKind;
  genre: string;
  origin?: string;
  year: string;
  rating: string;
  sort: SortMode;
}

interface AdvancedSearchModalProps {
  open: boolean;
  initialValues: AdvancedSearchValues;
  onClose: () => void;
  onSubmit: (values: AdvancedSearchValues) => void;
  onShowToast?: (msg: string) => void;
}

const GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller',
];

export const AdvancedSearchModal: React.FC<AdvancedSearchModalProps> = ({
  open,
  initialValues,
  onClose,
  onSubmit,
  onShowToast,
}) => {
  const [query, setQuery] = useState(initialValues.query);
  const [type, setType] = useState<'All' | MediaKind>(initialValues.type);
  const [genre, setGenre] = useState(initialValues.genre);
  const [origin, setOrigin] = useState(initialValues.origin || 'All');
  const [year, setYear] = useState(initialValues.year);
  const [rating, setRating] = useState(initialValues.rating);
  const [sort, setSort] = useState<SortMode>(initialValues.sort);
  const [errorMsg, setErrorMsg] = useState('');

  const { isListening, toggleListening, stopListening } = useVoiceSearch({
    onTranscript: (text) => {
      setQuery(text);
    },
    onError: (msg) => {
      setErrorMsg(msg);
      onShowToast?.(msg);
    },
  });

  useEffect(() => {
    if (open) {
      setQuery(initialValues.query);
      setType(initialValues.type);
      setGenre(initialValues.genre);
      setOrigin(initialValues.origin || 'All');
      setYear(initialValues.year);
      setRating(initialValues.rating);
      setSort(initialValues.sort);
      setErrorMsg('');
    }
  }, [open, initialValues]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    stopListening();
    const cleanQuery = query.trim();
    const cleanYear = year.trim();
    if (
      !cleanQuery &&
      type === 'All' &&
      genre === 'All' &&
      origin === 'All' &&
      !cleanYear &&
      rating === '0' &&
      sort === 'trending'
    ) {
      setErrorMsg('Enter a title or choose at least one filter.');
      return;
    }
    setErrorMsg('');
    onSubmit({ query: cleanQuery, type, genre, origin, year: cleanYear, rating, sort });
  };

  const handleReset = () => {
    setQuery('');
    setType('All');
    setGenre('All');
    setOrigin('All');
    setYear('');
    setRating('0');
    setSort('trending');
    setErrorMsg('');
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="advancedSearchTitle"
        className="w-full max-w-[580px] xl:max-w-[660px] max-h-[90vh] overflow-auto rounded-2xl border border-white/[0.12] bg-[#121216] p-5 sm:p-6 xl:p-7 shadow-2xl"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 id="advancedSearchTitle" className="font-display text-2xl xl:text-3xl font-bold text-white">
              Advanced search
            </h2>
            <p className="mt-1 text-xs xl:text-sm text-[#9e989a]">Combine title keywords and catalogue filters.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close advanced search"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-[#d4ced0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
            <span>Title or keyword</span>
            <div className="relative flex items-center">
              <input
                data-search-input="true"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isListening ? 'Listening… speak now' : 'Try a title, franchise, or keyword'}
                autoFocus
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] pl-3 pr-11 text-sm xl:text-base text-white placeholder:text-[#7e787b] focus:border-[#e11d48]"
              />
              <button
                type="button"
                onClick={toggleListening}
                aria-pressed={isListening}
                aria-label={isListening ? 'Stop voice input' : 'Dictate keyword by voice'}
                title={isListening ? 'Stop listening' : 'Speak keyword'}
                className={`absolute right-1.5 grid h-8 w-8 place-items-center rounded-md transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-[#e11d48] text-white animate-pulse'
                    : 'text-[#9e989a] hover:bg-white/[0.08] hover:text-[#fb7185]'
                }`}
              >
                <Mic className="h-4 w-4" />
              </button>
            </div>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Type</span>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'All' | MediaKind)}
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white focus:border-[#e11d48]"
              >
                <option value="All">All types</option>
                <option value="Film">Movies</option>
                <option value="Series">Series</option>
                <option value="Anime">Anime</option>
              </select>
            </label>

            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Genre</span>
              <select
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white focus:border-[#e11d48]"
              >
                <option value="All">Any genre</option>
                {GENRES.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Origin / language</span>
              <select
                value={origin}
                onChange={(e) => setOrigin(e.target.value)}
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white focus:border-[#e11d48]"
              >
                {ORIGIN_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Release year</span>
              <input
                type="number"
                min={1900}
                max={2100}
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="Any year"
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white placeholder:text-[#7e787b] focus:border-[#e11d48]"
              />
            </label>

            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Minimum rating</span>
              <select
                value={rating}
                onChange={(e) => setRating(e.target.value)}
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white focus:border-[#e11d48]"
              >
                <option value="0">Any rating</option>
                <option value="6">6+</option>
                <option value="7">7+</option>
                <option value="8">8+</option>
              </select>
            </label>

            <label className="block space-y-1.5 text-xs xl:text-sm font-medium text-[#c8c2c4]">
              <span>Sort by</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortMode)}
                className="h-11 xl:h-12 w-full rounded-lg border border-white/15 bg-[#19191f] px-3 text-xs xl:text-sm text-white focus:border-[#e11d48]"
              >
                <option value="trending">Trending</option>
                <option value="rating">Top rated</option>
                <option value="newest">Newest</option>
                <option value="az">A–Z</option>
              </select>
            </label>
          </div>

          {errorMsg && (
            <p className="text-xs xl:text-sm text-[#fb7185]" role="alert">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-between border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={handleReset}
              className="min-h-[44px] rounded-lg border border-white/15 px-4 text-xs xl:text-sm font-medium text-[#c8c2c4] hover:border-white/35 hover:text-white transition-colors cursor-pointer"
            >
              Reset
            </button>

            <button
              type="submit"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#e11d48] hover:bg-[#be123c] px-5 text-xs xl:text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              <span>Search titles</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
