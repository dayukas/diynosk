import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  Clock,
  Compass,
  LogIn,
  Menu,
  Search,
  SlidersHorizontal,
  Star,
  Tv,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { MediaItem, MediaKind, SortMode } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';
import { PWAInstallButton } from './PWAInstallButton';

export interface SearchQuickPick {
  label: string;
  type: 'All' | MediaKind;
  genre?: string;
  sort?: SortMode;
  trendingBrowse?: boolean;
}

const SEARCH_QUICK_PICKS: ReadonlyArray<SearchQuickPick> = [
  { label: 'Trending Anime', type: 'Anime', sort: 'trending' },
  { label: 'Top Rated Films', type: 'Film', sort: 'rating' },
  { label: 'Action & Sci-Fi', type: 'All', genre: 'Action', trendingBrowse: true },
  { label: 'Mystery Series', type: 'Series', genre: 'Mystery' },
  { label: 'Comedy Picks', type: 'All', genre: 'Comedy', trendingBrowse: true },
  { label: 'Horror & Thriller', type: 'All', genre: 'Thriller', trendingBrowse: true },
];

interface TopBarProps {
  activeView: 'home' | 'browse' | 'library' | 'detail' | 'player' | 'search';
  browseType: 'All' | MediaKind;
  overlayHero?: boolean;
  searchQuery: string;
  searchType: 'All' | MediaKind;
  searchResults?: MediaItem[];
  searchLoading?: boolean;
  searchPageActive?: boolean;
  recentSearches?: string[];
  user?: User | null;
  authBusy?: boolean;
  onSignIn?: () => void;
  onShowToast?: (msg: string) => void;
  onGoHome: () => void;
  onSelectKind: (kind: MediaKind) => void;
  onOpenLibrary: () => void;
  onSearchChange: (value: string) => void;
  onSearchTypeChange: (type: 'All' | MediaKind) => void;
  onSelectSearchResult?: (item: MediaItem) => void;
  onSubmitSearch?: () => void;
  onSelectRecentSearch?: (query: string) => void;
  onRemoveRecentSearch?: (query: string) => void;
  onClearRecentSearches?: () => void;
  onSelectQuickPick?: (pick: SearchQuickPick) => void;
  onOpenAdvancedSearch: () => void;
  focusSearchNonce?: number;
  onOpenTvMode?: () => void;
}

const SEARCH_LABELS: Record<'All' | MediaKind, string> = {
  All: 'All',
  Film: 'Movies',
  Series: 'Series',
  Anime: 'Anime',
};

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  browseType,
  searchQuery,
  searchType,
  searchResults = [],
  searchLoading = false,
  searchPageActive = false,
  recentSearches = [],
  user = null,
  authBusy = false,
  onSignIn,
  onShowToast,
  onGoHome,
  onSelectKind,
  onOpenLibrary,
  onSearchChange,
  onSearchTypeChange,
  onSelectSearchResult,
  onSubmitSearch,
  onSelectRecentSearch,
  onRemoveRecentSearch,
  onClearRecentSearches,
  onSelectQuickPick,
  onOpenAdvancedSearch,
  focusSearchNonce = 0,
  onOpenTvMode,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const typeWrapRef = useRef<HTMLDivElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const mobileSearchContainerRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 12);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (mobileSearchOpen) {
      window.setTimeout(() => mobileInputRef.current?.focus(), 40);
    }
  }, [mobileSearchOpen]);

  useEffect(() => {
    if (!focusSearchNonce) return;
    const timer = window.setTimeout(() => {
      if (window.innerWidth >= 640) {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else {
        setMobileSearchOpen(true);
        window.setTimeout(() => mobileInputRef.current?.focus(), 40);
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusSearchNonce]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (typeWrapRef.current && !typeWrapRef.current.contains(target)) {
        setTypeMenuOpen(false);
      }
      const inDesktopSearch = searchContainerRef.current?.contains(target);
      const inMobileSearch = mobileSearchContainerRef.current?.contains(target);
      if (!inDesktopSearch && !inMobileSearch) {
        setDropdownOpen(false);
      }
      if (
        navRef.current &&
        menuBtnRef.current &&
        !navRef.current.contains(target) &&
        !menuBtnRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typeMenuOpen || menuOpen || dropdownOpen || mobileSearchOpen) {
          e.preventDefault();
          setTypeMenuOpen(false);
          setMenuOpen(false);
          setDropdownOpen(false);
          if (!searchQuery.trim()) setMobileSearchOpen(false);
          inputRef.current?.blur();
          mobileInputRef.current?.blur();
        }
      } else if (
        e.key === '/' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        if (window.innerWidth < 640) {
          setMobileSearchOpen(true);
        } else {
          inputRef.current?.focus();
        }
      }
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [typeMenuOpen, menuOpen, dropdownOpen, mobileSearchOpen, searchQuery]);

  const navItems: Array<{ label: string; active: boolean; onClick: () => void }> = [
    {
      label: 'Home',
      active: activeView === 'home' && browseType === 'All',
      onClick: () => {
        setMenuOpen(false);
        onGoHome();
      },
    },
    {
      label: 'Movies',
      active: (activeView === 'browse' || activeView === 'home') && browseType === 'Film',
      onClick: () => {
        setMenuOpen(false);
        onSelectKind('Film');
      },
    },
    {
      label: 'Series',
      active: (activeView === 'browse' || activeView === 'home') && browseType === 'Series',
      onClick: () => {
        setMenuOpen(false);
        onSelectKind('Series');
      },
    },
    {
      label: 'Anime',
      active: (activeView === 'browse' || activeView === 'home') && browseType === 'Anime',
      onClick: () => {
        setMenuOpen(false);
        onSelectKind('Anime');
      },
    },
    {
      label: 'My library',
      active: activeView === 'library',
      onClick: () => {
        setMenuOpen(false);
        onOpenLibrary();
      },
    },
  ];

  const renderInstantResultsDropdown = (isMobile = false) => {
    if (!dropdownOpen || searchPageActive) return null;
    const hasQuery = Boolean(searchQuery.trim());

    if (!hasQuery) {
      return (
        <div
          role="region"
          aria-label="Recent searches and quick picks"
          onMouseDown={(e) => e.preventDefault()}
          className={`absolute ${
            isMobile ? 'inset-x-3 top-[calc(100%+6px)]' : 'right-0 top-[calc(100%+8px)] w-[min(92vw,420px)]'
          } z-50 overflow-hidden rounded-xl border border-white/[0.12] bg-[#101016]/98 backdrop-blur-2xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] p-3 space-y-3.5`}
        >
          {recentSearches.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                  <Clock className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                  Recent searches
                </span>
                {onClearRecentSearches && (
                  <button
                    type="button"
                    onClick={onClearRecentSearches}
                    className="min-h-[32px] px-1.5 text-[11px] font-medium text-[#9e989a] hover:text-white transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="space-y-1">
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    className="flex items-center gap-1 rounded-lg hover:bg-white/[0.05] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDropdownOpen(false);
                        setMobileSearchOpen(false);
                        inputRef.current?.blur();
                        mobileInputRef.current?.blur();
                        onSelectRecentSearch?.(term);
                      }}
                      className="flex flex-1 min-w-0 min-h-[44px] items-center gap-2.5 px-2.5 text-left text-xs xl:text-sm font-medium text-[#ece7e8] hover:text-white cursor-pointer"
                    >
                      <Search className="h-3.5 w-3.5 shrink-0 text-[#868084]" aria-hidden="true" />
                      <span className="truncate">{term}</span>
                    </button>
                    {onRemoveRecentSearch && (
                      <button
                        type="button"
                        onClick={() => onRemoveRecentSearch(term)}
                        aria-label={`Remove ${term} from recent searches`}
                        className="grid h-11 w-10 shrink-0 place-items-center text-[#868084] hover:text-[#fb7185] transition-colors cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                <Compass className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                Quick picks
              </span>
              <span className="text-[11px] text-[#787276]">Instant filter</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {SEARCH_QUICK_PICKS.map((pick) => (
                <button
                  key={pick.label}
                  type="button"
                  onClick={() => {
                    setDropdownOpen(false);
                    setMobileSearchOpen(false);
                    inputRef.current?.blur();
                    mobileInputRef.current?.blur();
                    onSelectQuickPick?.(pick);
                  }}
                  className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-left text-xs font-medium text-[#e4dfe0] hover:border-[#e11d48]/50 hover:bg-[#e11d48]/12 hover:text-white transition-colors cursor-pointer"
                >
                  <span className="truncate">{pick.label}</span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#868084]" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        role="region"
        aria-label="Instant search results"
        onMouseDown={(e) => e.preventDefault()}
        className={`absolute ${
          isMobile ? 'inset-x-3 top-[calc(100%+6px)]' : 'right-0 top-[calc(100%+8px)] w-[min(92vw,420px)]'
        } z-50 overflow-hidden rounded-xl border border-white/[0.12] bg-[#101016]/98 backdrop-blur-2xl shadow-[0_24px_60px_rgba(0,0,0,0.85)]`}
      >
        {searchLoading ? (
          <div className="p-2.5 space-y-2" aria-busy="true">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 rounded-lg p-1.5">
                <div className="h-14 w-10 shrink-0 rounded-md skeleton-shimmer" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-3/4 rounded skeleton-shimmer" />
                  <div className="h-2.5 w-1/2 rounded skeleton-shimmer" />
                </div>
              </div>
            ))}
          </div>
        ) : searchResults.length > 0 ? (
          <>
            <div className="max-h-[380px] overflow-y-auto p-1.5 space-y-1">
              {searchResults.slice(0, 6).map((item, idx) => {
                const thumb = trustedArtworkUrl(item.poster);
                const kindLabel = item.kind === 'Film' ? 'Movie' : item.kind;
                const metaLine = [kindLabel, item.year, item.genres?.[0]].filter(Boolean).join(' · ');
                return (
                  <button
                    key={`${item.kind}:${item.id}:${idx}`}
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      setMobileSearchOpen(false);
                      onSelectSearchResult?.(item);
                    }}
                    className="flex w-full min-h-[52px] items-center gap-3 rounded-lg p-2 text-left hover:bg-white/[0.06] transition-colors cursor-pointer group"
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-white/[0.08] bg-[#17171f]">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="grid h-full w-full place-items-center text-[10px] font-bold text-[#fb7185]">
                          {item.title.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] xl:text-sm font-semibold text-white group-hover:text-[#fb7185] transition-colors">
                        {item.title}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] xl:text-xs text-[#9e989a] tabular-nums">
                        <span className="truncate">{metaLine}</span>
                        {item.rating && (
                          <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-[#f4f1f0]">
                            <Star className="h-3 w-3 fill-[#f5c542] text-[#f5c542]" aria-hidden="true" />
                            {item.rating}
                          </span>
                        )}
                      </div>
                    </div>

                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#6e686b] group-hover:text-white transition-colors" />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                setMobileSearchOpen(false);
                onSubmitSearch?.();
              }}
              className="flex w-full min-h-[44px] items-center justify-between border-t border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 text-xs xl:text-sm font-semibold text-[#fb7185] hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
            >
              <span className="truncate">
                See all {searchResults.length} results for “{searchQuery.trim()}”
              </span>
              <span aria-hidden="true">→</span>
            </button>
          </>
        ) : (
          <div className="p-4 text-center">
            <p className="text-xs text-[#9e989a]">
              No titles matched “{searchQuery.trim()}”.
            </p>
            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                setMobileSearchOpen(false);
                onSubmitSearch?.();
              }}
              className="mt-2 min-h-[44px] px-3 text-xs font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer"
            >
              Open full search &amp; filters →
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <header
      className={`sticky top-0 z-40 w-full bg-[#070709] border-b border-white/[0.08] transition-shadow duration-200 ${
        scrolled ? 'shadow-[0_14px_40px_rgba(0,0,0,0.75)]' : ''
      }`}
    >
      <div className="relative mx-auto flex h-16 md:h-[68px] xl:h-[76px] 2xl:h-20 max-w-[1720px] items-center justify-between gap-2.5 sm:gap-3 md:gap-3 lg:gap-4 xl:gap-5 2xl:gap-7 px-3 sm:px-6 lg:px-8 xl:px-10 2xl:px-16">
        {/* Zone 1: Clean Cinema Brand Wordmark + Mobile Menu Trigger */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            ref={menuBtnRef}
            type="button"
            className="md:hidden inline-flex h-11 w-11 items-center justify-center rounded-xl text-[#f4f1f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => {
              setMobileSearchOpen(false);
              setMenuOpen((prev) => !prev);
            }}
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>

          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              e.currentTarget.blur();
              onGoHome();
            }}
            aria-label="Diynosk home"
            className="group font-display inline-flex min-h-[44px] items-center gap-2 sm:gap-2.5 rounded-lg px-1 py-1 text-base sm:text-lg md:text-[19px] xl:text-[22px] 2xl:text-2xl font-bold tracking-[0.14em] sm:tracking-[0.16em] text-white whitespace-nowrap shrink-0"
          >
            <svg
              viewBox="0 0 40 40"
              fill="none"
              aria-hidden="true"
              className="h-8 w-8 sm:h-9 sm:w-9 2xl:h-10 2xl:w-10 shrink-0 transition-transform duration-200 group-hover:scale-105 group-hover:drop-shadow-[0_0_12px_rgba(225,29,72,0.55)]"
            >
              <defs>
                <linearGradient id="diynoskDemonStroke" x1="20" y1="2" x2="20" y2="38" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#fda4af" />
                  <stop offset="48%" stopColor="#e11d48" />
                  <stop offset="100%" stopColor="#9f1239" />
                </linearGradient>
                <linearGradient id="diynoskDemonFill" x1="20" y1="6" x2="20" y2="36" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#161016" />
                  <stop offset="100%" stopColor="#09090d" />
                </linearGradient>
              </defs>

              <path
                d="M20 10.6 L24.4 9.0 C28.4 7.4 31.2 4.6 32.8 1.6 C35.6 7.4 35.0 13.8 31.4 18.2 L33.4 19.8 L28.8 28.4 L23.2 35.6 L20 38.0 L16.8 35.6 L11.2 28.4 L6.6 19.8 L8.6 18.2 C5.0 13.8 4.4 7.4 7.2 1.6 C8.8 4.6 11.6 7.4 15.6 9.0 Z"
                fill="url(#diynoskDemonStroke)"
              />
              <path
                d="M20 12.2 L24.4 10.7 C27.8 9.2 30.0 7.4 31.3 5.0 C33.1 9.4 32.4 14.0 29.0 17.6 L31.3 19.6 L27.3 27.4 L22.3 33.9 L20 35.7 L17.7 33.9 L12.7 27.4 L8.7 19.6 L11.0 17.6 C7.6 14.0 6.9 9.4 8.7 5.0 C10.0 7.4 12.2 9.2 15.6 10.7 Z"
                fill="url(#diynoskDemonFill)"
              />

              <path d="M20 13.6 L21.2 16.2 L20 18.2 L18.8 16.2 Z" fill="#e11d48" fillOpacity="0.85" />
              <path d="M11.6 17.4 L18.6 20.3 L18.0 21.1 L12.0 18.4 Z" fill="#e11d48" fillOpacity="0.38" />
              <path d="M28.4 17.4 L21.4 20.3 L22.0 21.1 L28.0 18.4 Z" fill="#e11d48" fillOpacity="0.38" />
              <path d="M20 29.2 L20.55 31.8 L20 33.8 L19.45 31.8 Z" fill="#e11d48" fillOpacity="0.5" />

              <path d="M12.0 19.9 L18.4 22.8 L16.3 24.8 L12.8 22.7 Z" fill="#e11d48" fillOpacity="0.38" />
              <path d="M28.0 19.9 L21.6 22.8 L23.7 24.8 L27.2 22.7 Z" fill="#e11d48" fillOpacity="0.38" />
              <path d="M12.6 20.4 L17.9 22.8 L16.2 24.3 L13.2 22.5 Z" fill="#ff2a4b" />
              <path d="M27.4 20.4 L22.1 22.8 L23.8 24.3 L26.8 22.5 Z" fill="#ff2a4b" />
            </svg>
            <span className="transition-colors duration-150 group-hover:text-[#f4f1f0]">DIYNOSK</span>
          </a>
        </div>

        {/* Zone 2: Clean Architectural Nav Links (Collapsible Mobile Menu + Tablet/Desktop/TV Row) */}
        <nav
          ref={navRef}
          aria-label="Primary navigation"
          className={`${
            menuOpen
              ? 'flex flex-col absolute inset-x-3 top-[calc(100%+6px)] p-2.5 gap-1 rounded-2xl bg-[#101016]/98 backdrop-blur-2xl border border-white/[0.12] shadow-2xl z-50'
              : 'hidden'
          } md:static md:inset-auto md:flex md:h-full md:flex-row md:items-center md:gap-0.5 lg:gap-1 xl:gap-1.5 2xl:gap-2.5 md:bg-transparent md:border-0 md:p-0 md:shadow-none md:shrink-0`}
        >
          {navItems.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={item.onClick}
              aria-current={item.active ? 'page' : undefined}
              className={`group relative flex items-center min-h-[44px] md:h-full px-3.5 md:px-1.5 lg:px-2.5 xl:px-3 2xl:px-4 text-[14px] md:text-[12.5px] lg:text-[13.5px] xl:text-[14px] 2xl:text-base tracking-[0.01em] whitespace-nowrap shrink-0 rounded-xl md:rounded-none transition-colors duration-150 cursor-pointer ${
                item.active
                  ? 'text-white font-semibold bg-white/[0.06] md:bg-transparent'
                  : 'text-[#a8a2a6] font-medium hover:text-white hover:bg-white/[0.04] md:hover:bg-transparent'
              }`}
            >
              <span className="relative z-10">{item.label}</span>

              <span
                aria-hidden="true"
                className={`hidden md:block absolute left-2 right-2 lg:left-2.5 lg:right-2.5 bottom-0 h-[2.5px] 2xl:h-[3px] rounded-full transition-all duration-200 ${
                  item.active
                    ? 'nav-active-bar opacity-100 scale-x-100'
                    : 'bg-white/35 opacity-0 scale-x-50 group-hover:opacity-100 group-hover:scale-x-100'
                }`}
              />
            </button>
          ))}

          {menuOpen && (
            <div className="mt-1 pt-2 border-t border-white/[0.08] flex flex-col gap-1.5 md:hidden">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAdvancedSearch();
                }}
                className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-3.5 text-[14px] font-medium text-[#d4cfd1] hover:bg-white/[0.06] hover:text-white cursor-pointer"
              >
                <SlidersHorizontal className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                <span>Advanced search &amp; filters</span>
              </button>
              <div className="px-1">
                <PWAInstallButton variant="button" onInstalledToast={onShowToast} />
              </div>
            </div>
          )}
        </nav>

        {/* Zone 3: Unified Spotlight Search Control + Account / Install Actions */}
        <div
          ref={searchContainerRef}
          className="relative flex flex-1 items-center justify-end gap-2 sm:gap-2.5 min-w-0"
        >
          {/* Phone Search Toggle (< 640px) */}
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setMobileSearchOpen((prev) => !prev);
            }}
            aria-expanded={mobileSearchOpen}
            aria-label={mobileSearchOpen ? 'Close search' : 'Search titles'}
            className={`sm:hidden grid h-11 w-11 shrink-0 place-items-center rounded-xl border transition-colors cursor-pointer ${
              mobileSearchOpen || searchQuery.trim()
                ? 'border-[#e11d48]/70 bg-[#181219] text-white'
                : 'border-white/[0.12] bg-[#101016] text-[#e4dfe0] hover:border-white/25'
            }`}
          >
            {mobileSearchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
          </button>

          {/* Tablet / Desktop / TV Inline Spotlight Search (>= 640px) */}
          <div
            role="search"
            className={`search-shell hidden sm:flex h-11 2xl:h-12 w-full min-w-[140px] max-w-[190px] md:max-w-[180px] lg:max-w-[260px] xl:max-w-[260px] 2xl:max-w-[380px] focus-within:md:max-w-[200px] focus-within:lg:max-w-[290px] focus-within:xl:max-w-[300px] focus-within:2xl:max-w-[420px] items-center rounded-xl border transition-all duration-200 ${
              searchFocused
                ? 'border-[#e11d48]/70 bg-[#121219] shadow-[0_0_24px_rgba(225,29,72,0.16)]'
                : 'border-white/[0.11] bg-[#101015] hover:border-white/[0.22] hover:bg-[#14141b]'
            }`}
          >
            <div ref={typeWrapRef} className="relative h-full flex items-center shrink-0">
              <button
                type="button"
                onClick={() => setTypeMenuOpen((prev) => !prev)}
                aria-haspopup="listbox"
                aria-expanded={typeMenuOpen}
                aria-label={`Search category: ${SEARCH_LABELS[searchType]}`}
                className="inline-flex h-full items-center gap-1.5 px-2.5 lg:px-3 text-xs xl:text-[13px] font-medium text-[#e4dfe0] border-r border-white/[0.08] hover:text-white whitespace-nowrap cursor-pointer"
              >
                <span>{SEARCH_LABELS[searchType]}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[#9e989a]" />
              </button>

              {typeMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Search category"
                  className="absolute left-0 top-[calc(100%+8px)] z-50 w-52 rounded-xl border border-white/[0.12] bg-[#121218]/98 backdrop-blur-2xl p-1.5 shadow-2xl"
                >
                  {(['All', 'Film', 'Series', 'Anime'] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      role="option"
                      aria-selected={searchType === type}
                      onClick={() => {
                        onSearchTypeChange(type);
                        setTypeMenuOpen(false);
                      }}
                      className={`flex w-full min-h-[44px] items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                        searchType === type
                          ? 'bg-[#e11d48]/18 text-white font-semibold'
                          : 'text-[#d4cfd1] hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <span>{type === 'All' ? 'All titles' : SEARCH_LABELS[type]}</span>
                      {searchType === type && <span className="h-1.5 w-1.5 rounded-full bg-[#e11d48]" />}
                    </button>
                  ))}
                  <div className="my-1.5 h-px bg-white/[0.08]" />
                  <button
                    type="button"
                    onClick={() => {
                      setTypeMenuOpen(false);
                      setDropdownOpen(false);
                      onOpenAdvancedSearch();
                    }}
                    className="flex w-full min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[#e4dfe0] hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[#fb7185]" />
                    <span>Advanced search</span>
                  </button>
                </div>
              )}
            </div>

            <div className="relative flex flex-1 items-center min-w-0 pl-2.5 pr-1.5">
              <Search className="h-3.5 w-3.5 2xl:h-4 2xl:w-4 shrink-0 text-[#9e989a]" aria-hidden="true" />
              <input
                ref={inputRef}
                data-search-input="true"
                type="search"
                value={searchQuery}
                onFocus={() => {
                  setSearchFocused(true);
                  setDropdownOpen(true);
                }}
                onBlur={() => setSearchFocused(false)}
                onChange={(e) => {
                  const val = e.target.value;
                  onSearchChange(val);
                  setDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    e.preventDefault();
                    setDropdownOpen(false);
                    inputRef.current?.blur();
                    onSubmitSearch?.();
                  }
                }}
                aria-label="Search titles"
                placeholder="Search titles…"
                autoComplete="off"
                className="w-full min-w-0 bg-transparent pl-2 pr-1 text-xs xl:text-sm text-white placeholder:text-[#868084]"
              />

              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    onSearchChange('');
                    setDropdownOpen(false);
                  }}
                  aria-label="Clear search text"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[#a8a2a5] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <>
                  {!searchFocused && (
                    <kbd
                      aria-hidden="true"
                      className="hidden xl:inline-flex items-center justify-center rounded border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-[#8e888a] mr-1 select-none shrink-0"
                    >
                      /
                    </kbd>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      onOpenAdvancedSearch();
                    }}
                    title="Advanced search filters"
                    aria-label="Open advanced search filters"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[#9e989a] hover:bg-white/[0.08] hover:text-[#fb7185] transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {renderInstantResultsDropdown(false)}

          {onOpenTvMode && (
            <button
              type="button"
              onClick={onOpenTvMode}
              title="Open TV Mode quick launcher"
              aria-label="Open TV Mode quick launcher"
              className="hidden xl:inline-flex h-11 shrink-0 items-center gap-2 rounded-xl border border-white/[0.12] bg-[#101016] px-3.5 text-xs xl:text-sm font-semibold text-[#e4dfe0] hover:border-[#fb7185]/70 hover:bg-[#181318] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Tv className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
              <span>TV Mode</span>
            </button>
          )}

          <div className="hidden xl:flex items-center shrink-0">
            <PWAInstallButton variant="compact" onInstalledToast={onShowToast} />
          </div>

          {user ? (
            <button
              type="button"
              onClick={onOpenLibrary}
              title={`Signed in as ${user.displayName || user.email || 'Account'} · Open library`}
              aria-label="Open synced library"
              className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl border border-[#e11d48]/50 bg-[#14141b] text-white hover:border-[#e11d48] transition-colors cursor-pointer"
            >
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <UserIcon className="h-4 w-4 text-[#fb7185]" />
              )}
            </button>
          ) : onSignIn ? (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignIn}
              aria-label={authBusy ? 'Signing in' : 'Sign in'}
              title="Sign in with Google to sync your watch history and favorites across devices"
              className="inline-flex h-11 w-11 lg:w-auto shrink-0 items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-[#101016] px-0 lg:px-3.5 xl:px-4 text-xs xl:text-sm font-semibold text-[#f4f1f0] hover:border-[#e11d48]/70 hover:bg-[#181318] hover:text-white disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogIn className="h-4 w-4 lg:h-3.5 lg:w-3.5 text-[#fb7185]" aria-hidden="true" />
              <span className="hidden lg:inline">{authBusy ? 'Signing in…' : 'Sign in'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Expandable Full-Width Mobile Search Row (< 640px) */}
      {(mobileSearchOpen || Boolean(searchQuery.trim())) && (
        <div
          ref={mobileSearchContainerRef}
          className="sm:hidden relative border-t border-white/[0.08] bg-[#09090d] px-3 py-2.5"
        >
          <div
            role="search"
            className="search-shell flex h-11 w-full items-center rounded-xl border border-white/[0.14] bg-[#121218]"
          >
            <select
              aria-label="Search category"
              value={searchType}
              onChange={(e) => onSearchTypeChange(e.target.value as 'All' | MediaKind)}
              className="h-full bg-transparent pl-3 pr-2 text-xs font-medium text-[#e4dfe0] border-r border-white/[0.08] rounded-l-xl"
            >
              <option value="All" className="bg-[#121218]">All</option>
              <option value="Film" className="bg-[#121218]">Movies</option>
              <option value="Series" className="bg-[#121218]">Series</option>
              <option value="Anime" className="bg-[#121218]">Anime</option>
            </select>

            <input
              ref={mobileInputRef}
              data-search-input="true"
              type="search"
              value={searchQuery}
              onFocus={() => {
                setSearchFocused(true);
                setDropdownOpen(true);
              }}
              onBlur={() => setSearchFocused(false)}
              onChange={(e) => {
                const val = e.target.value;
                onSearchChange(val);
                setDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchQuery.trim()) {
                  e.preventDefault();
                  setDropdownOpen(false);
                  setMobileSearchOpen(false);
                  mobileInputRef.current?.blur();
                  onSubmitSearch?.();
                }
              }}
              aria-label="Search titles"
              placeholder="Search titles…"
              autoComplete="off"
              className="flex-1 min-w-0 bg-transparent px-3 text-sm text-white placeholder:text-[#868084]"
            />

            {searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  setDropdownOpen(false);
                }}
                aria-label="Clear search text"
                className="grid h-11 w-11 shrink-0 place-items-center text-[#a8a2a5] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen(false);
                  onOpenAdvancedSearch();
                }}
                aria-label="Open advanced search filters"
                className="grid h-11 w-11 shrink-0 place-items-center text-[#9e989a] hover:text-[#fb7185] cursor-pointer"
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            )}
          </div>

          {renderInstantResultsDropdown(true)}
        </div>
      )}
    </header>
  );
};
