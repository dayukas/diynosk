import React from 'react';
import { Home, Search } from 'lucide-react';

interface NotFoundViewProps {
  requestedPath: string;
  onGoHome: () => void;
  onFocusSearch: () => void;
}

export const NotFoundView: React.FC<NotFoundViewProps> = ({
  requestedPath,
  onGoHome,
  onFocusSearch,
}) => {
  return (
    <main className="mx-auto grid min-h-[72vh] w-full max-w-[780px] place-items-center px-4 sm:px-6 py-16 text-center">
      <div className="w-full rounded-3xl border border-white/[0.1] bg-[#0e0e14] px-6 py-10 sm:p-12 shadow-2xl space-y-5">
        <p className="font-display text-5xl sm:text-6xl font-extrabold tracking-tight text-[#fb7185]">404</p>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Page not found</h1>
        <p className="mx-auto max-w-md text-sm leading-relaxed text-[#a8a2a5]">
          We couldn&apos;t find{' '}
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs text-white break-all">
            {requestedPath}
          </span>
          . It may have moved or the link may be incomplete.
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onGoHome}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] px-6 text-sm font-semibold text-white transition-colors cursor-pointer"
          >
            <Home className="h-4 w-4" aria-hidden="true" />
            <span>Back to Home</span>
          </button>
          <button
            type="button"
            onClick={onFocusSearch}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-white/[0.14] bg-[#16161f] hover:border-white/30 hover:bg-[#1e1e29] px-6 text-sm font-semibold text-[#f4f1f0] transition-colors cursor-pointer"
          >
            <Search className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
            <span>Search Catalogue</span>
          </button>
        </div>
      </div>
    </main>
  );
};
