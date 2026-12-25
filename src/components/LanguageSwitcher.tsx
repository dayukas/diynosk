import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Globe, Search, X } from 'lucide-react';
import { LANGUAGE_OPTIONS, useI18n } from '../services/i18n';

interface LanguageSwitcherProps {
  variant?: 'compact' | 'menu';
  onAfterSelect?: () => void;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  variant = 'compact',
  onAfterSelect,
}) => {
  const { lang, setLang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const current = LANGUAGE_OPTIONS.find((o) => o.code === lang) || LANGUAGE_OPTIONS[0];

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return LANGUAGE_OPTIONS;
    return LANGUAGE_OPTIONS.filter((option) => {
      const haystack = `${option.label} ${option.nativeLabel} ${option.code} ${option.short} ${option.keywords ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (variant === 'menu') {
    return (
      <div className="space-y-2 px-1">
        <div className="flex items-center gap-2 px-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e989a]">
          <Globe className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
          <span>{t('nav.language')}</span>
        </div>

        <div className="relative px-1">
          <Search
            className="pointer-events-none absolute start-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8f898b]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('lang.searchPlaceholder')}
            aria-label={t('lang.searchPlaceholder')}
            className="h-9 w-full rounded-xl border border-white/[0.12] bg-white/[0.04] ps-8 pe-8 text-xs text-white placeholder-[#8f898b] outline-none focus:border-[#e11d48]/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('search.clear')}
              className="absolute end-3 top-1/2 -translate-y-1/2 text-[#9e989a] hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {filteredOptions.length === 0 ? (
          <p className="px-2.5 py-3 text-center text-xs text-[#9e989a]">{t('lang.noResults')}</p>
        ) : (
          <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto px-1">
            {filteredOptions.map((option) => {
              const active = option.code === lang;
              return (
                <button
                  key={option.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setLang(option.code);
                    setQuery('');
                    onAfterSelect?.();
                  }}
                  className={`flex min-h-[40px] flex-col items-start justify-center rounded-xl border px-2.5 py-1.5 text-start transition-colors cursor-pointer ${
                    active
                      ? 'border-[#e11d48]/75 bg-[#e11d48]/20 text-white'
                      : 'border-white/[0.1] bg-white/[0.03] text-[#cfc9cc] hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <span className="truncate text-xs font-semibold">{option.nativeLabel}</span>
                  {option.nativeLabel !== option.label && (
                    <span className="truncate text-[10px] text-[#9e989a]">{option.label}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('nav.language')}: ${current.nativeLabel}`}
        title={t('nav.language')}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-10 sm:h-9 xl:h-[38px] items-center gap-1.5 rounded-full border px-2.5 sm:px-3 text-xs font-semibold text-[#e4dfe0] transition-colors cursor-pointer whitespace-nowrap ${
          open
            ? 'border-[#e11d48]/70 bg-[#1a131a] text-white'
            : 'border-white/[0.12] bg-[#121219] hover:border-white/30 hover:text-white'
        }`}
      >
        <Globe className="h-3.5 w-3.5 text-[#fb7185] shrink-0" aria-hidden="true" />
        <span>{current.short}</span>
        <ChevronDown
          className={`hidden sm:block h-3 w-3 text-[#9e989a] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="absolute end-0 top-[calc(100%+8px)] z-50 w-72 overflow-hidden rounded-2xl border border-white/[0.12] bg-[#101016]/98 shadow-[0_20px_48px_rgba(0,0,0,0.9)] backdrop-blur-xl">
          <div className="border-b border-white/[0.08] p-2.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8f898b]"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredOptions.length > 0) {
                    e.preventDefault();
                    setLang(filteredOptions[0].code);
                    setOpen(false);
                    onAfterSelect?.();
                  }
                }}
                placeholder={t('lang.searchPlaceholder')}
                aria-label={t('lang.searchPlaceholder')}
                className="h-9 w-full rounded-xl border border-white/[0.12] bg-white/[0.05] ps-8 pe-8 text-xs text-white placeholder-[#8f898b] outline-none focus:border-[#e11d48]/70"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  aria-label={t('search.clear')}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 text-[#9e989a] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div
            role="listbox"
            aria-label={t('nav.language')}
            className="max-h-[min(340px,62vh)] overflow-y-auto py-1.5"
          >
            {filteredOptions.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-[#9e989a]">{t('lang.noResults')}</p>
            ) : (
              filteredOptions.map((option) => {
                const active = option.code === lang;
                return (
                  <button
                    key={option.code}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      setLang(option.code);
                      setOpen(false);
                      onAfterSelect?.();
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-start transition-colors cursor-pointer ${
                      active
                        ? 'bg-white/[0.09] text-white'
                        : 'text-[#d4cfd1] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className={`truncate text-sm ${active ? 'font-bold' : 'font-medium'}`}>
                        {option.nativeLabel}
                      </div>
                      {option.nativeLabel !== option.label && (
                        <div className="truncate text-[11px] text-[#9e989a]">{option.label}</div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-[#9e989a]">
                        {option.short}
                      </span>
                      {active && <Check className="h-4 w-4 text-[#fb7185] shrink-0" aria-hidden="true" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
