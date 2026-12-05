import React from 'react';
import { ArrowLeft, FileText, ShieldCheck, Scale } from 'lucide-react';

export type LegalPageKind = 'privacy' | 'terms' | 'dmca';

interface LegalViewProps {
  page: LegalPageKind;
  onSelectPage: (page: LegalPageKind) => void;
  onBack: () => void;
}

const TABS: { id: LegalPageKind; label: string; icon: React.ReactNode }[] = [
  { id: 'privacy', label: 'Privacy Policy', icon: <ShieldCheck className="h-4 w-4" aria-hidden="true" /> },
  { id: 'terms', label: 'Terms of Use', icon: <FileText className="h-4 w-4" aria-hidden="true" /> },
  { id: 'dmca', label: 'DMCA & Content Notice', icon: <Scale className="h-4 w-4" aria-hidden="true" /> },
];

export const LegalView: React.FC<LegalViewProps> = ({ page, onSelectPage, onBack }) => {
  return (
    <main className="mx-auto w-full max-w-[1040px] px-4 sm:px-6 lg:px-10 tv-safe-px py-8 sm:py-12 min-h-[70vh]">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/[0.12] bg-[#121218] px-4 text-sm font-semibold text-[#f4f1f0] hover:border-[#e11d48]/70 hover:bg-[#19141a] transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
          <span>Back to Browse</span>
        </button>

        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Legal and policy sections">
          {TABS.map((tab) => {
            const active = page === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectPage(tab.id)}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-[#e11d48] bg-[#e11d48]/18 text-white'
                    : 'border-white/[0.1] bg-[#101016] text-[#b4aeb0] hover:border-white/25 hover:text-white'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <article className="rounded-2xl border border-white/[0.1] bg-[#0e0e13] p-6 sm:p-8 lg:p-10 space-y-6 text-[#d6d0d2]">
        {page === 'privacy' && (
          <>
            <header className="space-y-2 border-b border-white/[0.08] pb-5">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#fb7185]">Privacy Policy</p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Your Data &amp; Cloud Sync</h1>
              <p className="text-xs text-[#8e888a]">Last updated: December 5, 2026</p>
            </header>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">1. Local Browser Storage</h2>
              <p>
                DIYNOSK works without an account by storing your watchlist, favorites, history, episode progress, and
                playback timestamps locally inside your browser&apos;s storage. You can export a backup JSON file or clear
                your saved data at any time from the Library page.
              </p>
            </section>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">2. Optional Google Sign-In &amp; Cloud Sync</h2>
              <p>
                If you choose to sign in with Google, Firebase Authentication verifies your account identity and
                Cloud Firestore stores a private library document linked strictly to your user ID so your lists and
                continue-watching progress sync across phones, tablets, PCs, and TVs.
              </p>
            </section>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">3. External Catalogue &amp; Player Requests</h2>
              <p>
                Catalogue posters, synopses, ratings, and episode listings are fetched directly from public metadata
                APIs (TMDB and AniList). When you open the video player, playback streams load from the selected
                third-party embed provider, which operates under its own privacy practices.
              </p>
            </section>
          </>
        )}

        {page === 'terms' && (
          <>
            <header className="space-y-2 border-b border-white/[0.08] pb-5">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#fb7185]">Terms of Use</p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Using DIYNOSK</h1>
              <p className="text-xs text-[#8e888a]">Last updated: December 5, 2026</p>
            </header>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">1. Service Scope</h2>
              <p>
                DIYNOSK is a discovery and watchlist interface for movies, series, and anime. All catalogue data is
                provided &ldquo;as is&rdquo; for personal, non-commercial use.
              </p>
            </section>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">2. Third-Party Availability</h2>
              <p>
                Metadata accuracy depends on TMDB and AniList. Video playback embeds are served by external providers,
                so stream availability, subtitle tracks, and uptime may vary by title, region, and provider.
              </p>
            </section>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">3. Account Responsibility</h2>
              <p>
                When using cloud sync, you are responsible for keeping your Google account secure and ensuring local
                browser backups are stored safely if you export them.
              </p>
            </section>
          </>
        )}

        {page === 'dmca' && (
          <>
            <header className="space-y-2 border-b border-white/[0.08] pb-5">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#fb7185]">
                DMCA &amp; Content Notice
              </p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
                Metadata Index &amp; External Embeds
              </h1>
              <p className="text-xs text-[#8e888a]">Last updated: December 5, 2026</p>
            </header>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">No Hosted Video Files</h2>
              <p>
                DIYNOSK does not host, upload, store, or distribute any video, audio, or media files on its own servers.
                All title metadata, artwork, trailers, and cast credits are retrieved from public information services
                (TMDB and AniList).
              </p>
            </section>

            <section className="space-y-2 text-sm leading-relaxed">
              <h2 className="font-display text-base font-semibold text-white">Third-Party Embed Providers</h2>
              <p>
                Playback frames connect directly to external third-party embed providers selected in the player bar. Any
                copyright or content takedown request regarding hosted video streams should be directed to the
                originating third-party provider hosting the media file.
              </p>
            </section>
          </>
        )}
      </article>
    </main>
  );
};
