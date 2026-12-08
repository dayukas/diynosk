import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, RotateCcw, Shuffle, SlidersHorizontal } from 'lucide-react';
import { ORIGIN_LANGUAGE_OPTIONS } from '../services/catalogApi';
import type { ExplicitMode, MediaKind, SortMode } from '../types/media';

export interface FilterOption {
  value: string;
  label: string;
  shortLabel?: string;
}

interface FilterSelectProps {
  label: string;
  value: string;
  defaultValue: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  align?: 'left' | 'right';
  mobileRight?: boolean;
}

const FilterSelect: React.FC<FilterSelectProps> = ({
  label,
  value,
  defaultValue,
  options,
  onChange,
  align = 'left',
  mobileRight = false,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const selectedOption = options.find((opt) => opt.value === value) || options[0];
  const isModified = value !== defaultValue;

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((prev) => !prev)}
        className={`group flex min-h-[44px] w-full sm:w-auto justify-between sm:justify-start items-center gap-2 rounded-xl border px-3.5 text-xs xl:text-sm transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
          isModified
            ? 'border-[#e11d48]/45 bg-[#e11d48]/[0.12] text-white hover:border-[#fb7185]/70'
            : open
              ? 'border-white/25 bg-[#191920] text-white'
              : 'border-white/[0.08] bg-[#14141a] text-[#cfc9cc] hover:border-white/20 hover:bg-[#191920] hover:text-white'
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={isModified ? 'text-[#fda4af]/85 font-normal' : 'text-[#847e81] font-normal'}>
            {label}
          </span>
          <span className="truncate font-semibold tabular-nums text-white">
            {selectedOption?.shortLabel || selectedOption?.label}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-white' : isModified ? 'text-[#fda4af]' : 'text-[#7d777a] group-hover:text-white'
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          id={menuId}
          role="listbox"
          aria-label={label}
          className={`absolute top-[calc(100%+6px)] z-40 min-w-[176px] max-w-[calc(100vw-2.5rem)] max-h-[280px] overflow-y-auto rounded-xl border border-white/[0.12] bg-[#121217] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.72)] ${
            align === 'right'
              ? 'right-0 sm:left-0 xl:left-auto xl:right-0'
              : mobileRight
                ? 'right-0 sm:right-auto sm:left-0'
                : 'left-0'
          }`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex min-h-[44px] lg:min-h-[38px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs xl:text-sm transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#e11d48]/15 font-semibold text-white'
                    : 'font-medium text-[#b8b2b5] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span className="tabular-nums">{opt.label}</span>
                {active && <Check className="h-3.5 w-3.5 text-[#fb7185] shrink-0" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface FilterBarProps {
  mode: 'browse' | 'search';
  typeValue: 'All' | MediaKind;
  onTypeChange: (next: 'All' | MediaKind) => void;
  genre: string;
  genres: string[];
  onGenreChange: (next: string) => void;
  origin?: string;
  onOriginChange?: (next: string) => void;
  year: string;
  years: string[];
  onYearChange: (next: string) => void;
  rating: string;
  onRatingChange: (next: string) => void;
  sort: SortMode;
  onSortChange: (next: SortMode) => void;
  explicit?: ExplicitMode;
  onExplicitChange?: (next: ExplicitMode) => void;
  allowExplicitAnime?: boolean;
  hasActiveFilters: boolean;
  onReset: () => void;
  onSurpriseMe?: () => void;
}

const TYPE_TABS: ReadonlyArray<{ value: 'All' | MediaKind; label: string }> = [
  { value: 'All', label: 'All' },
  { value: 'Film', label: 'Movies' },
  { value: 'Series', label: 'Series' },
  { value: 'Anime', label: 'Anime' },
];

export const FilterBar: React.FC<FilterBarProps> = ({
  mode,
  typeValue,
  onTypeChange,
  genre,
  genres,
  onGenreChange,
  origin = 'All',
  onOriginChange,
  year,
  years,
  onYearChange,
  rating,
  onRatingChange,
  sort,
  onSortChange,
  explicit = 'All',
  onExplicitChange,
  allowExplicitAnime = true,
  hasActiveFilters,
  onReset,
  onSurpriseMe,
}) => {
  const defaultSort: SortMode = mode === 'search' ? 'relevance' : 'trending';

  const genreOptions: FilterOption[] = [
    { value: 'All', label: 'Any genre', shortLabel: 'All' },
    ...genres.map((g) => ({ value: g, label: g })),
  ];

  const originOptions: FilterOption[] = ORIGIN_LANGUAGE_OPTIONS.map((opt) => ({
    value: opt.value,
    label: opt.label,
    shortLabel: opt.value === 'All' ? 'All' : opt.label.split(' ')[0],
  }));

  const yearOptions: FilterOption[] = [
    { value: 'All', label: 'Any year', shortLabel: 'All' },
    ...years.map((y) => ({ value: y, label: y })),
  ];

  const ratingOptions: FilterOption[] = [
    { value: '0', label: 'Any rating', shortLabel: 'All' },
    { value: '6', label: '6.0+', shortLabel: '6+' },
    { value: '7', label: '7.0+', shortLabel: '7+' },
    { value: '8', label: '8.0+', shortLabel: '8+' },
  ];

  const sortOptions: FilterOption[] =
    mode === 'search'
      ? [
          { value: 'relevance', label: 'Relevance' },
          { value: 'rating', label: 'Top rated' },
          { value: 'newest', label: 'Newest' },
          { value: 'az', label: 'A–Z' },
        ]
      : [
          { value: 'trending', label: 'Trending' },
          { value: 'rating', label: 'Top rated' },
          { value: 'newest', label: 'Newest' },
          { value: 'az', label: 'A–Z' },
        ];

  const explicitOptions: FilterOption[] = [
    { value: 'All', label: 'General (no Hentai)', shortLabel: 'General' },
    { value: 'Explicit', label: 'All explicit (18+)', shortLabel: '18+ All' },
    { value: 'Ecchi', label: 'Ecchi', shortLabel: 'Ecchi' },
    { value: 'Hentai', label: 'Hentai (18+)', shortLabel: 'Hentai' },
    { value: 'Adult', label: 'Adult (18+)', shortLabel: 'Adult' },
  ];

  const showCategoryTabs = mode === 'search' || typeValue === 'All';
  const showExplicitFilter =
    allowExplicitAnime && mode === 'browse' && typeValue === 'Anime' && Boolean(onExplicitChange);
  const showOriginFilter = Boolean(onOriginChange) && typeValue !== 'Anime';

  return (
    <div
      className="flex min-w-0 flex-col xl:flex-row xl:items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#0e0e13]/95 p-2.5 sm:p-3 xl:p-3.5"
      role="region"
      aria-label="Filter controls"
    >
      {/* Segmented Category Switcher (shown on Search results or All-category browse; omitted when already inside Movies/Series/Anime) */}
      {showCategoryTabs ? (
        <div className="flex min-w-0 items-center gap-2">
          <div
            className="grid grid-cols-4 w-full sm:w-auto sm:inline-flex items-center gap-1 rounded-xl border border-white/[0.06] bg-[#070709] p-1 shrink-0"
            role="group"
            aria-label="Filter by category"
          >
            {TYPE_TABS.map((tab) => {
              const active = typeValue === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onTypeChange(tab.value)}
                  className={`min-h-[44px] lg:min-h-[38px] rounded-lg px-2 sm:px-3.5 xl:px-4 text-xs xl:text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.35)]'
                      : 'text-[#9e989a] hover:bg-white/[0.05] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="hidden xl:inline-flex items-center gap-2 pl-1 text-xs xl:text-sm font-medium text-[#9e989a] whitespace-nowrap shrink-0">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
          <span>Filter {typeValue === 'Film' ? 'Movies' : typeValue}</span>
        </div>
      )}

      {/* Dropdown Controls (Clean 2x2 grid on Phone, inline wrap on Tablet/TV) */}
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 xl:flex-1 xl:justify-end">
        {showCategoryTabs && (
          <span className="hidden 2xl:inline-flex items-center gap-1.5 pr-1 text-xs font-medium text-[#7d777a] whitespace-nowrap">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Refine
          </span>
        )}

        <FilterSelect
          label="Genre"
          value={genre}
          defaultValue="All"
          options={genreOptions}
          onChange={onGenreChange}
        />

        {showOriginFilter && onOriginChange && (
          <FilterSelect
            label="Origin"
            value={origin}
            defaultValue="All"
            options={originOptions}
            onChange={onOriginChange}
            mobileRight
          />
        )}

        {showExplicitFilter && onExplicitChange && (
          <FilterSelect
            label="Content"
            value={explicit}
            defaultValue="All"
            options={explicitOptions}
            onChange={(val) => onExplicitChange(val as ExplicitMode)}
            mobileRight
          />
        )}

        <FilterSelect
          label="Year"
          value={year}
          defaultValue="All"
          options={yearOptions}
          onChange={onYearChange}
          mobileRight={!(showExplicitFilter || showOriginFilter)}
        />

        <FilterSelect
          label="Rating"
          value={rating}
          defaultValue="0"
          options={ratingOptions}
          onChange={onRatingChange}
          mobileRight={showExplicitFilter || showOriginFilter}
        />

        <FilterSelect
          label="Sort"
          value={sort}
          defaultValue={defaultSort}
          options={sortOptions}
          onChange={(val) => onSortChange(val as SortMode)}
          align="right"
        />

        {mode === 'browse' && onSurpriseMe && (
          <button
            type="button"
            onClick={onSurpriseMe}
            className="col-span-2 sm:col-span-1 inline-flex min-h-[44px] justify-center sm:justify-start items-center gap-1.5 rounded-xl border border-white/[0.12] bg-[#14141a] px-3.5 text-xs xl:text-sm font-semibold text-[#f4f1f0] hover:border-[#e11d48]/65 hover:bg-[#19131a] hover:text-white transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Shuffle className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
            <span>Surprise me</span>
          </button>
        )}

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onReset}
            className="col-span-2 sm:col-span-1 inline-flex min-h-[44px] justify-center sm:justify-start items-center gap-1.5 rounded-xl border border-white/[0.06] sm:border-transparent px-3 text-xs xl:text-sm font-medium text-[#b5afb2] hover:bg-white/[0.06] hover:text-white transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset filters</span>
          </button>
        )}
      </div>
    </div>
  );
};
