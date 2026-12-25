import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  Compass,
  LogIn,
  Menu,
  Search,
  Star,
  Tv,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { MediaItem, MediaKind, SortMode } from '../types/media';
import { trustedArtworkUrl } from '../services/catalogApi';
import { useI18n } from '../services/i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { PWAInstallButton } from './PWAInstallButton';

export interface SearchQuickPick {
  label: string;
  labelKey?: string;
  type: 'All' | MediaKind;
  genre?: string;
  sort?: SortMode;
  trendingBrowse?: boolean;
}

const SEARCH_QUICK_PICKS: ReadonlyArray<SearchQuickPick> = [
  { label: 'Trending Shows', labelKey: 'pick.trendingShows', type: 'Series', sort: 'trending' },
  { label: 'Top Rated Films', labelKey: 'pick.topFilms', type: 'Film', sort: 'rating' },
  { label: 'Action & Sci-Fi', labelKey: 'pick.actionSciFi', type: 'All', genre: 'Action', trendingBrowse: true },
  { label: 'Mystery Shows', labelKey: 'pick.mysteryShows', type: 'Series', genre: 'Mystery' },
  { label: 'Comedy Picks', labelKey: 'pick.comedy', type: 'All', genre: 'Comedy', trendingBrowse: true },
  { label: 'Horror & Thriller', labelKey: 'pick.horrorThriller', type: 'All', genre: 'Thriller', trendingBrowse: true },
];

interface TopBarProps {
  activeView: 'home' | 'browse' | 'library' | 'detail' | 'player' | 'search' | 'owner';
  browseType: 'All' | MediaKind;
  overlayHero?: boolean;
  searchQuery: string;
  searchType: 'All' | MediaKind;
  searchResults?: MediaItem[];
  searchLoading?: boolean;
  searchPageActive?: boolean;
  recentSearches?: string[];
  user?: User | null;
  isOwner?: boolean;
  ownerLabel?: string;
  authBusy?: boolean;
  onSignIn?: () => void;
  onShowToast?: (msg: string) => void;
  onGoHome: () => void;
  onSelectKind: (kind: MediaKind) => void;
  onOpenLibrary: () => void;
  onOpenOwner?: () => void;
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

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  browseType,
  searchQuery,
  searchType: _searchType,
  searchResults = [],
  searchLoading = false,
  searchPageActive = false,
  recentSearches = [],
  user = null,
  isOwner = false,
  ownerLabel = 'Owner',
  authBusy = false,
  onSignIn,
  onShowToast,
  onGoHome,
  onSelectKind,
  onOpenLibrary,
  onOpenOwner,
  onSearchChange,
  onSearchTypeChange: _onSearchTypeChange,
  onSelectSearchResult,
  onSubmitSearch,
  onSelectRecentSearch,
  onRemoveRecentSearch,
  onClearRecentSearches,
  onSelectQuickPick,
  onOpenAdvancedSearch: _onOpenAdvancedSearch,
  focusSearchNonce = 0,
  onOpenTvMode,
}) => {
  const { t, lang, dir, translateGenreName } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [hoveredNavIdx, setHoveredNavIdx] = useState<number | null>(null);
  const [activePill, setActivePill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const [activePillAnimate, setActivePillAnimate] = useState(false);
  const [hoverPill, setHoverPill] = useState<{ left: number; width: number; visible: boolean }>({
    left: 0,
    width: 0,
    visible: false,
  });

  const desktopSearchBoxRef = useRef<HTMLDivElement>(null);
  const mobileSearchContainerRef = useRef<HTMLDivElement>(null);
  const mobileSearchToggleRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const navItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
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
      const timer = window.setTimeout(() => {
        mobileInputRef.current?.focus();
        setDropdownOpen(true);
      }, 40);
      return () => window.clearTimeout(timer);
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
    const onDocPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      const inDesktopSearch = desktopSearchBoxRef.current?.contains(target);
      const inMobileSearch = mobileSearchContainerRef.current?.contains(target);
      const inMobileToggle = mobileSearchToggleRef.current?.contains(target);
      if (!inDesktopSearch && !inMobileSearch && !inMobileToggle) {
        setDropdownOpen(false);
        setSearchFocused(false);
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
        if (menuOpen || dropdownOpen || mobileSearchOpen) {
          e.preventDefault();
          setMenuOpen(false);
          setDropdownOpen(false);
          setMobileSearchOpen(false);
          setSearchFocused(false);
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

    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, dropdownOpen, mobileSearchOpen]);

  const navItems: Array<{ label: string; active: boolean; onClick: () => void }> = [
    {
      label: t('nav.home'),
      active: activeView === 'home' && browseType === 'All',
      onClick: () => {
        setMenuOpen(false);
        onGoHome();
      },
    },
    {
      label: t('nav.movies'),
      active: (activeView === 'browse' || activeView === 'home') && browseType === 'Film',
      onClick: () => {
        setMenuOpen(false);
        onSelectKind('Film');
      },
    },
    {
      label: t('nav.shows'),
      active: (activeView === 'browse' || activeView === 'home') && browseType === 'Series',
      onClick: () => {
        setMenuOpen(false);
        onSelectKind('Series');
      },
    },
    {
      label: t('nav.library'),
      active: activeView === 'library',
      onClick: () => {
        setMenuOpen(false);
        onOpenLibrary();
      },
    },
    ...(isOwner && onOpenOwner
      ? [
          {
            label: ownerLabel || 'Owner',
            active: activeView === 'owner',
            onClick: () => {
              setMenuOpen(false);
              onOpenOwner();
            },
          },
        ]
      : []),
  ];

  const activeNavIdx = navItems.findIndex((item) => item.active);

  const measureNavPills = useCallback(() => {
    if (menuOpen) return;
    if (activeNavIdx >= 0) {
      const btn = navItemRefs.current[activeNavIdx];
      if (btn && btn.offsetWidth > 0) {
        setActivePill({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
      }
    } else {
      setActivePill((prev) => (prev.ready ? { ...prev, ready: false } : prev));
    }

    if (hoveredNavIdx !== null && hoveredNavIdx !== activeNavIdx) {
      const hBtn = navItemRefs.current[hoveredNavIdx];
      if (hBtn && hBtn.offsetWidth > 0) {
        setHoverPill({ left: hBtn.offsetLeft, width: hBtn.offsetWidth, visible: true });
        return;
      }
    }
    const fallbackBtn = activeNavIdx >= 0 ? navItemRefs.current[activeNavIdx] : null;
    if (fallbackBtn && fallbackBtn.offsetWidth > 0) {
      setHoverPill({ left: fallbackBtn.offsetLeft, width: fallbackBtn.offsetWidth, visible: false });
    } else {
      setHoverPill((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    }
  }, [activeNavIdx, hoveredNavIdx, menuOpen]);

  useLayoutEffect(() => {
    measureNavPills();
  }, [measureNavPills, lang]);

  useEffect(() => {
    if (!activePill.ready || activePillAnimate) return;
    const raf = window.requestAnimationFrame(() => setActivePillAnimate(true));
    return () => window.cancelAnimationFrame(raf);
  }, [activePill.ready, activePillAnimate]);

  useEffect(() => {
    const navEl = navRef.current;
    if (!navEl) return;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureNavPills());
      ro.observe(navEl);
    }
    document.fonts?.ready?.then(() => measureNavPills()).catch(() => {});
    return () => {
      ro?.disconnect();
    };
  }, [measureNavPills]);

  const renderInstantResultsDropdown = (isMobile = false) => {
    if (!dropdownOpen || searchPageActive) return null;
    const hasQuery = Boolean(searchQuery.trim());

    const posClass = isMobile
      ? 'inset-x-0 top-[calc(100%+6px)] max-h-[min(60dvh,390px)] overflow-y-auto overscroll-contain'
      : 'right-0 top-[calc(100%+10px)] w-[min(calc(100vw-24px),410px)] max-h-[min(72vh,460px)] overflow-y-auto overscroll-contain';

    if (!hasQuery) {
      return (
        <div
          role="region"
          aria-label="Recent searches and quick picks"
          className={`absolute ${posClass} z-50 rounded-2xl border border-white/[0.12] bg-[#101016]/98 shadow-[0_24px_60px_rgba(0,0,0,0.88)] p-3 space-y-3.5`}
        >
          {recentSearches.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
                  <Clock className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                  {t('search.recent')}
                </span>
                {onClearRecentSearches && (
                  <button
                    type="button"
                    onClick={onClearRecentSearches}
                    className="min-h-[32px] px-1.5 text-[11px] font-medium text-[#9e989a] hover:text-white transition-colors cursor-pointer"
                  >
                    {t('search.clear')}
                  </button>
                )}
              </div>
              <div className="space-y-1">
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    className="flex items-center gap-1 rounded-xl hover:bg-white/[0.05] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDropdownOpen(false);
                        setMobileSearchOpen(false);
                        setSearchFocused(false);
                        inputRef.current?.blur();
                        mobileInputRef.current?.blur();
                        onSelectRecentSearch?.(term);
                      }}
                      className="flex flex-1 min-w-0 min-h-[42px] items-center gap-2.5 px-2.5 text-start text-xs xl:text-sm font-medium text-[#ece7e8] hover:text-white cursor-pointer"
                    >
                      <Search className="h-3.5 w-3.5 shrink-0 text-[#868084]" aria-hidden="true" />
                      <span className="truncate">{term}</span>
                    </button>
                    {onRemoveRecentSearch && (
                      <button
                        type="button"
                        onClick={() => onRemoveRecentSearch(term)}
                        aria-label={`Remove ${term} from recent searches`}
                        className="grid h-10 w-10 shrink-0 place-items-center text-[#868084] hover:text-[#fb7185] transition-colors cursor-pointer"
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
                {t('search.quickPicks')}
              </span>
              <span className="text-[11px] text-[#787276]">{t('search.instantFilter')}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {SEARCH_QUICK_PICKS.map((pick) => (
                <button
                  key={pick.label}
                  type="button"
                  onClick={() => {
                    setDropdownOpen(false);
                    setMobileSearchOpen(false);
                    setSearchFocused(false);
                    inputRef.current?.blur();
                    mobileInputRef.current?.blur();
                    onSelectQuickPick?.(pick);
                  }}
                  className="flex min-h-[42px] items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-start text-xs font-medium text-[#e4dfe0] hover:border-[#e11d48]/50 hover:bg-[#e11d48]/12 hover:text-white transition-colors cursor-pointer"
                >
                  <span className="truncate">{pick.labelKey ? t(pick.labelKey) : pick.label}</span>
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
        className={`absolute ${posClass} z-50 rounded-2xl border border-white/[0.12] bg-[#101016]/98 shadow-[0_24px_60px_rgba(0,0,0,0.88)]`}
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
            <div className="p-1.5 space-y-1">
              {searchResults.slice(0, 6).map((item, idx) => {
                const thumb = trustedArtworkUrl(item.poster);
                const kindLabel = item.kind === 'Film' ? t('common.movie') : t('common.series');
                const metaLine = [
                  kindLabel,
                  item.year,
                  item.genres?.[0] ? translateGenreName(item.genres[0]) : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <button
                    key={`${item.kind}:${item.id}:${idx}`}
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      setMobileSearchOpen(false);
                      setSearchFocused(false);
                      onSelectSearchResult?.(item);
                    }}
                    className="flex w-full min-h-[52px] items-center gap-3 rounded-xl p-2 text-left hover:bg-white/[0.06] transition-colors cursor-pointer group"
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#17171f]">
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
                setSearchFocused(false);
                onSubmitSearch?.();
              }}
              className="sticky bottom-0 flex w-full min-h-[44px] items-center justify-between border-t border-white/[0.08] bg-[#101016]/98 px-3.5 py-2.5 text-xs xl:text-sm font-semibold text-[#fb7185] hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer rounded-b-2xl"
            >
              <span className="truncate">
                {t('top.seeAllResults', { count: searchResults.length, query: searchQuery.trim() })}
              </span>
              <span aria-hidden="true">{dir === 'rtl' ? '←' : '→'}</span>
            </button>
          </>
        ) : (
          <div className="p-4 text-center">
            <p className="text-xs text-[#9e989a]">
              {t('top.noMatched', { query: searchQuery.trim() })}
            </p>
            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                setMobileSearchOpen(false);
                setSearchFocused(false);
                onSubmitSearch?.();
              }}
              className="mt-2 min-h-[44px] px-3 text-xs font-semibold text-[#fb7185] hover:text-white transition-colors cursor-pointer"
            >
              {t('top.openFullSearch')} {dir === 'rtl' ? '←' : '→'}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <header className="sticky top-0 z-40 w-full px-2.5 sm:px-5 lg:px-8 pt-2 pb-1.5 bg-gradient-to-b from-[#070709] via-[#070709]/92 to-transparent pointer-events-none">
      <div
        className={`pointer-events-auto relative mx-auto flex h-[50px] sm:h-[54px] xl:h-[58px] max-w-[1680px] items-center justify-between gap-2 sm:gap-3 lg:gap-4 px-2 sm:px-3.5 lg:px-4.5 rounded-2xl border transition-colors duration-150 ${
          scrolled
            ? 'border-white/[0.13] bg-[#0b0b11]/[0.98] shadow-[0_14px_40px_rgba(0,0,0,0.8)] backdrop-blur-md'
            : 'border-white/[0.08] bg-[#0a0a0f]/95 shadow-[0_8px_28px_rgba(0,0,0,0.45)] backdrop-blur-sm'
        }`}
      >
        {/* Zone 1: Clean Cinema Brand Wordmark + Mobile Menu Trigger */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            ref={menuBtnRef}
            type="button"
            className="md:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#f4f1f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
            aria-label={menuOpen ? t('nav.closeMenu') : t('nav.openMenu')}
            aria-expanded={menuOpen}
            onClick={() => {
              setMobileSearchOpen(false);
              setDropdownOpen(false);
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
            className="group font-display inline-flex h-10 items-center gap-2 rounded-xl px-1 text-[15px] sm:text-base xl:text-[18px] font-bold tracking-[0.14em] text-white whitespace-nowrap shrink-0"
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 40 40"
              fill="none"
              aria-hidden="true"
              className="h-7 w-7 sm:h-7.5 sm:w-7.5 xl:h-8 xl:w-8 shrink-0 transition-transform duration-200 group-hover:scale-105 group-hover:drop-shadow-[0_0_12px_rgba(225,29,72,0.55)]"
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

        {/* Zone 2: Fluid Shared-Layout Nav Rail */}
        <nav
          ref={navRef}
          aria-label="Primary navigation"
          onMouseLeave={() => setHoveredNavIdx(null)}
          className={`${
            menuOpen
              ? 'flex flex-col absolute inset-x-0 top-[calc(100%+8px)] p-2.5 gap-1 rounded-2xl bg-[#101016]/98 border border-white/[0.12] shadow-2xl z-50'
              : 'hidden'
          } md:relative md:inset-auto md:flex md:flex-row md:items-center md:gap-0.5 lg:gap-1 md:rounded-full md:border md:border-white/[0.07] md:bg-white/[0.025] md:p-1 md:shadow-none md:shrink-0`}
        >
          {/* Smoothly gliding hover pill (desktop/tablet) */}
          {!menuOpen && (
            <span
              aria-hidden="true"
              style={{
                width: `${hoverPill.width}px`,
                transform: `translate3d(${hoverPill.left}px, -50%, 0)`,
              }}
              className={`hidden md:block pointer-events-none absolute left-0 top-1/2 h-8 xl:h-[34px] rounded-full bg-white/[0.06] transition-[transform,width,opacity] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                hoverPill.visible ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}

          {/* Smoothly gliding active crimson pill + rose indicator (desktop/tablet) */}
          {!menuOpen && activePill.ready && (
            <span
              aria-hidden="true"
              style={{
                width: `${activePill.width}px`,
                transform: `translate3d(${activePill.left}px, -50%, 0)`,
              }}
              className={`hidden md:flex pointer-events-none absolute left-0 top-1/2 h-8 xl:h-[34px] items-end justify-center rounded-full border border-white/[0.11] bg-gradient-to-b from-white/[0.11] to-white/[0.05] shadow-[0_4px_16px_rgba(0,0,0,0.45),0_0_20px_rgba(225,29,72,0.12)] ${
                activePillAnimate
                  ? 'transition-[transform,width,opacity] duration-[340ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
                  : ''
              }`}
            >
              <span className="h-[2px] w-6 rounded-full nav-active-bar translate-y-[1px]" />
            </span>
          )}

          {navItems.map((item, idx) => (
            <button
              key={item.label}
              ref={(el) => {
                navItemRefs.current[idx] = el;
              }}
              type="button"
              onClick={item.onClick}
              onMouseEnter={() => setHoveredNavIdx(idx)}
              onFocus={() => setHoveredNavIdx(idx)}
              onBlur={() => setHoveredNavIdx((prev) => (prev === idx ? null : prev))}
              aria-current={item.active ? 'page' : undefined}
              className={`relative z-10 flex items-center min-h-[44px] md:min-h-[32px] md:h-8 xl:h-[34px] px-3.5 md:px-2.5 lg:px-3 xl:px-3.5 2xl:px-4 text-[14px] md:text-[12.5px] lg:text-[13px] xl:text-[13.5px] 2xl:text-[14px] tracking-[0.01em] whitespace-nowrap shrink-0 rounded-xl md:rounded-full transition-[color,transform] duration-200 active:scale-[0.96] cursor-pointer ${
                item.active
                  ? 'text-white font-semibold bg-white/[0.08] md:bg-transparent'
                  : 'text-[#a8a2a6] font-medium hover:text-white hover:bg-white/[0.04] md:hover:bg-transparent'
              }`}
            >
              <span>{item.label}</span>
            </button>
          ))}

          {menuOpen && (
            <div className="mt-1 pt-2 border-t border-white/[0.08] flex flex-col gap-2 md:hidden">
              <LanguageSwitcher variant="menu" onAfterSelect={() => setMenuOpen(false)} />
              {onOpenTvMode && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenTvMode();
                  }}
                  className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-3.5 text-[14px] font-medium text-[#d4cfd1] hover:bg-white/[0.06] hover:text-white cursor-pointer"
                >
                  <Tv className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                  <span>{t('nav.tvMode')}</span>
                </button>
              )}
              <div className="px-1">
                <PWAInstallButton variant="button" onInstalledToast={onShowToast} />
              </div>
            </div>
          )}
        </nav>

        {/* Zone 3: Unified Spotlight Search Control + TV / Account Actions */}
        <div className="relative flex flex-1 items-center justify-end gap-1.5 sm:gap-2 min-w-0">
          {/* Phone Search Toggle (< 640px) */}
          <button
            ref={mobileSearchToggleRef}
            type="button"
            onClick={() => {
              setMenuOpen(false);
              if (mobileSearchOpen) {
                setMobileSearchOpen(false);
                setDropdownOpen(false);
                setSearchFocused(false);
              } else {
                setMobileSearchOpen(true);
              }
            }}
            aria-expanded={mobileSearchOpen}
            aria-label={mobileSearchOpen ? t('search.close') : t('search.open')}
            className={`sm:hidden relative grid h-10 w-10 shrink-0 place-items-center rounded-full border transition-colors cursor-pointer ${
              mobileSearchOpen || searchQuery.trim()
                ? 'border-[#e11d48]/75 bg-[#181219] text-white'
                : 'border-white/[0.12] bg-[#121219] text-[#e4dfe0] hover:border-white/25'
            }`}
          >
            {mobileSearchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
            {!mobileSearchOpen && searchQuery.trim() && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#e11d48]"
              />
            )}
          </button>

          {/* Tablet / Desktop / TV Inline Spotlight Search (>= 640px) */}
          <div ref={desktopSearchBoxRef} className="relative hidden sm:block flex-1 min-w-0 max-w-[230px] md:max-w-[220px] lg:max-w-[265px] xl:max-w-[295px] 2xl:max-w-[355px]">
            <div
              role="search"
              className={`search-shell flex h-9 xl:h-[38px] w-full items-center rounded-full border transition-colors duration-150 ${
                searchFocused
                  ? 'border-[#e11d48]/80 bg-[#13131b] shadow-[0_0_22px_rgba(225,29,72,0.22)]'
                  : 'border-white/[0.11] bg-[#121218] hover:border-white/[0.22] hover:bg-[#16161f]'
              }`}
            >
              <div className="relative flex flex-1 items-center min-w-0 pl-3.5 pr-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#9e989a]" aria-hidden="true" />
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
                      setSearchFocused(false);
                      inputRef.current?.blur();
                      onSubmitSearch?.();
                    }
                  }}
                  aria-label={t('search.placeholder')}
                  placeholder={t('search.placeholder')}
                  autoComplete="off"
                  className="w-full min-w-0 bg-transparent ps-2.5 pe-1 text-xs xl:text-[13px] text-white placeholder:text-[#868084]"
                />

                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchChange('');
                      setDropdownOpen(false);
                    }}
                    aria-label="Clear search text"
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[#a8a2a5] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  !searchFocused && (
                    <kbd
                      aria-hidden="true"
                      className="hidden xl:inline-flex items-center justify-center rounded-md border border-white/[0.12] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-[#8e888a] mr-0.5 select-none shrink-0"
                    >
                      /
                    </kbd>
                  )
                )}
              </div>
            </div>

            {renderInstantResultsDropdown(false)}
          </div>

          <LanguageSwitcher variant="compact" />

          {onOpenTvMode && (
            <button
              type="button"
              onClick={onOpenTvMode}
              title={t('nav.tvMode')}
              aria-label={t('nav.tvMode')}
              className="hidden lg:inline-flex h-9 xl:h-[38px] w-9 xl:w-9 2xl:w-auto shrink-0 items-center justify-center gap-1.5 rounded-full border border-white/[0.12] bg-[#121219] px-0 2xl:px-3.5 text-xs font-semibold text-[#e4dfe0] hover:border-[#fb7185]/70 hover:bg-[#1a131a] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Tv className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
              <span className="hidden 2xl:inline">{t('nav.tvMode')}</span>
            </button>
          )}

          <div className="hidden 2xl:flex items-center shrink-0">
            <PWAInstallButton variant="compact" onInstalledToast={onShowToast} />
          </div>

          {user ? (
            <button
              type="button"
              onClick={onOpenLibrary}
              title={`${user.displayName || user.email || ''} · ${t('common.openFavorites')}`}
              aria-label={t('common.openFavorites')}
              className="grid h-10 w-10 sm:h-9 sm:w-9 xl:h-[38px] xl:w-[38px] shrink-0 place-items-center overflow-hidden rounded-full border border-[#e11d48]/55 bg-[#14141b] text-white hover:border-[#e11d48] transition-colors cursor-pointer"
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
              aria-label={authBusy ? t('nav.signingIn') : t('nav.signIn')}
              title={t('nav.signIn')}
              className="inline-flex h-10 sm:h-9 xl:h-[38px] w-10 sm:w-9 lg:w-auto shrink-0 items-center justify-center gap-1.5 rounded-full border border-white/[0.12] bg-[#121219] px-0 lg:px-3.5 text-xs font-semibold text-[#f4f1f0] hover:border-[#e11d48]/70 hover:bg-[#1a131a] hover:text-white disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
              <span className="hidden lg:inline">{authBusy ? t('nav.signingIn') : t('nav.signIn')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Expandable Sleek Mobile Search Bar (< 640px) */}
      {mobileSearchOpen && (
        <div
          ref={mobileSearchContainerRef}
          className="pointer-events-auto sm:hidden relative mx-auto mt-1.5 max-w-[1680px] rounded-2xl border border-white/[0.12] bg-[#0b0b11]/98 px-2.5 py-2 shadow-[0_14px_36px_rgba(0,0,0,0.75)]"
        >
          <div
            role="search"
            className={`search-shell flex h-11 w-full items-center rounded-full border transition-colors ${
              searchFocused
                ? 'border-[#e11d48]/80 bg-[#14141d] shadow-[0_0_20px_rgba(225,29,72,0.22)]'
                : 'border-white/[0.12] bg-[#121219]'
            }`}
          >
            <Search className="h-4 w-4 shrink-0 text-[#9e989a] ml-3.5" aria-hidden="true" />
            <input
              ref={mobileInputRef}
              data-search-input="true"
              type="search"
              enterKeyHint="search"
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
                  setSearchFocused(false);
                  mobileInputRef.current?.blur();
                  onSubmitSearch?.();
                }
              }}
              aria-label={t('search.placeholder')}
              placeholder={t('search.placeholder')}
              autoComplete="off"
              className="flex-1 min-w-0 bg-transparent px-3 text-base text-white placeholder:text-[#868084]"
            />

            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  setDropdownOpen(true);
                  mobileInputRef.current?.focus();
                }}
                aria-label="Clear search text"
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#a8a2a5] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {renderInstantResultsDropdown(true)}
        </div>
      )}
    </header>
  );
};
