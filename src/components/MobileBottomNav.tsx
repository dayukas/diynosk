import React from 'react';
import { Bookmark, Clapperboard, Home, Sparkles, Tv } from 'lucide-react';
import type { MediaKind } from '../types/media';

interface MobileBottomNavProps {
  activeView: 'home' | 'browse' | 'library' | 'detail' | 'player' | 'search';
  browseType: 'All' | MediaKind;
  onGoHome: () => void;
  onSelectKind: (kind: MediaKind) => void;
  onOpenLibrary: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeView,
  browseType,
  onGoHome,
  onSelectKind,
  onOpenLibrary,
}) => {
  const tabs = [
    {
      label: 'Home',
      active: activeView === 'home',
      icon: Home,
      onClick: onGoHome,
    },
    {
      label: 'Movies',
      active: activeView === 'browse' && browseType === 'Film',
      icon: Clapperboard,
      onClick: () => onSelectKind('Film'),
    },
    {
      label: 'Series',
      active: activeView === 'browse' && browseType === 'Series',
      icon: Tv,
      onClick: () => onSelectKind('Series'),
    },
    {
      label: 'Anime',
      active: activeView === 'browse' && browseType === 'Anime',
      icon: Sparkles,
      onClick: () => onSelectKind('Anime'),
    },
    {
      label: 'Library',
      active: activeView === 'library',
      icon: Bookmark,
      onClick: onOpenLibrary,
    },
  ] as const;

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.09] bg-[#08080c]/95 backdrop-blur-2xl pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_32px_rgba(0,0,0,0.65)]"
    >
      <div className="grid grid-cols-5 items-stretch">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={tab.onClick}
              aria-current={tab.active ? 'page' : undefined}
              className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                tab.active ? 'text-white font-semibold' : 'text-[#9e989a] hover:text-white'
              }`}
            >
              {tab.active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-3 top-0 h-[2.5px] rounded-b-full bg-[#e11d48]"
                />
              )}
              <Icon
                className={`h-[18px] w-[18px] transition-colors ${
                  tab.active ? 'text-[#fb7185]' : 'text-[#9e989a]'
                }`}
                aria-hidden="true"
              />
              <span className="leading-none">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
