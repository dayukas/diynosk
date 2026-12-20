import React, { useState } from 'react';
import { Download, Share, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'button' | 'compact';
  onInstalledToast?: (msg: string) => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'button', onInstalledToast }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || (!isInstallable && !isIOS)) return null;

  const handleInstall = async () => {
    if (isIOS) {
      setShowIOSGuide(true);
      return;
    }
    const accepted = await install();
    if (accepted) {
      onInstalledToast?.('DIYNOSK installed on this device');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleInstall()}
        title="Install DIYNOSK as an app"
        className={
          variant === 'compact'
            ? 'inline-flex min-h-[44px] md:h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#e4dfe0] hover:border-[#e11d48] hover:text-white transition-colors cursor-pointer whitespace-nowrap'
            : 'inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#e11d48]/40 bg-[#e11d48]/12 px-4 text-xs xl:text-sm font-semibold text-white hover:bg-[#e11d48] transition-colors cursor-pointer whitespace-nowrap'
        }
      >
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Install app</span>
      </button>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/80 px-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-labelledby="iosInstallHeading"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIOSGuide(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#111116] p-6 text-[#f4f1f0] shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="iosInstallHeading" className="font-display text-lg font-bold text-white">
                  Install DIYNOSK on iPhone / iPad
                </h2>
                <p className="mt-1 text-xs text-[#9e989a]">
                  Add to your Home Screen for full-screen playback and quick launch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close install instructions"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[#9e989a] hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ol className="space-y-3 text-xs leading-relaxed text-[#d4ced0]">
              <li className="flex items-center gap-2.5">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#e11d48]/20 font-bold text-[#fb7185]">
                  1
                </span>
                <span>
                  Tap the <Share className="inline h-3.5 w-3.5 text-[#fb7185] mx-0.5" /> <strong>Share</strong> button in Safari&apos;s toolbar.
                </span>
              </li>
              <li className="flex items-center gap-2.5">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#e11d48]/20 font-bold text-[#fb7185]">
                  2
                </span>
                <span>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </span>
              </li>
              <li className="flex items-center gap-2.5">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#e11d48]/20 font-bold text-[#fb7185]">
                  3
                </span>
                <span>
                  Tap <strong>Add</strong> to finish installing.
                </span>
              </li>
            </ol>

            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="min-h-[44px] w-full rounded-xl bg-[#e11d48] hover:bg-[#be123c] py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};

interface OfflineIndicatorProps {
  onOpenDownloads?: () => void;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ onOpenDownloads }) => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-4 right-4 z-50 flex items-center gap-2.5 rounded-xl border border-amber-500/40 bg-[#1a1510]/96 px-3.5 py-2 text-xs font-medium text-amber-200 shadow-2xl"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
      <span>Offline mode</span>
      {onOpenDownloads && (
        <button
          type="button"
          onClick={onOpenDownloads}
          className="min-h-[30px] rounded-lg bg-[#e11d48] px-2.5 text-[11px] font-semibold text-white hover:bg-[#be123c] transition-colors whitespace-nowrap cursor-pointer"
        >
          Open Downloads
        </button>
      )}
    </div>
  );
};
