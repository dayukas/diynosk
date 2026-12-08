import React from 'react';
import { Bookmark, Clapperboard, Home, ShieldCheck, Sparkles, Tv } from 'lucide-react';
import type { MediaKind } from '../types/media';

interface MobileBottomNavProps {
  activeView: 'home' | 'browse' | 'library' | 'detail' | 'player' | 'search' | 'owner';
  browseType: 'All' | MediaKind;
  isOwner?: boolean;
  ownerLabel?: string;
  onGoHome: () => void;
  onSelectKind: (kind: MediaKind) => void;
  onOpenLibrary: () => void;
  onOpenOwner?: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeView,
  browseType,
  isOwner = false,
  ownerLabel = 'Owner',
  onGoHome,
  onSelectKind,
  onOpenLibrary,
  onOpenOwner,
}) => {
  const tabs: Array<{
    label: string;
    active: boolean;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
  }> = [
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
  ];

  if (isOwner && onOpenOwner) {
    tabs.push({
      label: ownerLabel || 'Owner',
      active: activeView === 'owner',
      icon: ShieldCheck,
      onClick: onOpenOwner,
    });
  }

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.09] bg-[#08080c]/95 backdrop-blur-2xl pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_32px_rgba(0,0,0,0.65)]"
    >
      <div className={`grid items-stretch ${tabs.length === 6 ? 'grid-cols-6' : 'grid-cols-5'}`}>
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={tab.onClick}
              aria-current={tab.active ? 'page' : undefined}
              className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 px-0.5 py-1.5 font-medium transition-colors cursor-pointer ${
                tabs.length === 6 ? 'text-[10px] sm:text-[11px]' : 'text-[11px]'
              } ${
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
              <span className="leading-none whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
