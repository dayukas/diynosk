import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Download,
  Eye,
  Film,
  Globe,
  Laptop,
  Megaphone,
  Monitor,
  Play,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  Tv,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  OwnerDashboardData,
  PlayerSourceId,
  SiteConfigSettings,
  VisitorDeviceType,
} from '../types/media';
import {
  ALL_PLAYER_SERVERS,
  DEFAULT_SITE_CONFIG,
  OWNER_EMAILS,
  WAIFU_HELPER_EMAILS,
  getDashboardMeta,
  hasDashboardAccess,
} from '../services/owner';

interface OwnerViewProps {
  user: User | null;
  siteConfig: SiteConfigSettings;
  onSiteConfigSaved: (next: SiteConfigSettings) => void;
  onBackHome: () => void;
  onShowToast: (msg: string) => void;
}

type OwnerSubTab = 'overview' | 'controls' | 'visitors' | 'accounts';

interface HealthCheckState {
  tmdb: 'idle' | 'checking' | 'ok' | 'error';
  anilist: 'idle' | 'checking' | 'ok' | 'error';
  subtitles: 'idle' | 'checking' | 'ok' | 'error';
  witanime: 'idle' | 'checking' | 'ok' | 'error';
  checkedAtMs: number;
}

function formatRelativeTime(ms: number): string {
  if (!ms) return '—';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

function formatShortDayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function getLastNDaysKeys(days: number): string[] {
  const keys: string[] = [];
  const now = Date.now();
  for (let i = days - 1; i >= 0; i--) {
    keys.push(new Date(now - i * 86400 * 1000).toISOString().slice(0, 10));
  }
  return keys;
}

const DEVICE_META: Record<
  VisitorDeviceType,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  desktop: { label: 'Desktop', icon: Laptop },
  mobile: { label: 'Mobile', icon: Smartphone },
  tablet: { label: 'Tablet', icon: Tablet },
  tv: { label: 'TV Mode', icon: Tv },
};

export const OwnerView: React.FC<OwnerViewProps> = ({
  user,
  siteConfig,
  onSiteConfigSaved,
  onBackHome,
  onShowToast,
}) => {
  const verifiedOwner = hasDashboardAccess(user);
  const dashboardMeta = useMemo(() => getDashboardMeta(user), [user]);
  const [activeTab, setActiveTab] = useState<OwnerSubTab>('overview');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [permissionBlocked, setPermissionBlocked] = useState(false);
  const [data, setData] = useState<OwnerDashboardData | null>(null);
  const [configDraft, setConfigDraft] = useState<SiteConfigSettings>(siteConfig);
  const [savingConfig, setSavingConfig] = useState(false);
  const [deletingVisitId, setDeletingVisitId] = useState('');
  const [visitorSearch, setVisitorSearch] = useState('');
  const [visitorDeviceFilter, setVisitorDeviceFilter] = useState<'all' | VisitorDeviceType>('all');
  const [visitorAccountFilter, setVisitorAccountFilter] = useState<'all' | 'signedIn' | 'guest'>('all');
  const [confirmBulkClear, setConfirmBulkClear] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [health, setHealth] = useState<HealthCheckState>({
    tmdb: 'idle',
    anilist: 'idle',
    subtitles: 'idle',
    witanime: 'idle',
    checkedAtMs: 0,
  });

  const onSiteConfigSavedRef = React.useRef(onSiteConfigSaved);
  onSiteConfigSavedRef.current = onSiteConfigSaved;

  useEffect(() => {
    setConfigDraft(siteConfig);
  }, [siteConfig]);

  const loadAnalytics = useCallback(async () => {
    if (!verifiedOwner) return;
    setLoading(true);
    setErrorMsg('');
    setPermissionBlocked(false);
    try {
      const fb = await import('../services/firebase');
      const result = await fb.fetchOwnerDashboardData();
      setData(result);
      setConfigDraft(result.siteConfig);
      onSiteConfigSavedRef.current(result.siteConfig);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isPerm = /permission|insufficient/i.test(msg);
      setPermissionBlocked(isPerm);
      setErrorMsg(
        isPerm
          ? 'Firestore rejected the dashboard query. Make sure the updated firestore.rules are deployed to your Firebase database.'
          : 'Could not load dashboard analytics right now.'
      );
    } finally {
      setLoading(false);
    }
  }, [verifiedOwner]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    setConfirmBulkClear(false);
  }, [visitorSearch, visitorDeviceFilter, visitorAccountFilter, activeTab]);

  const runHealthChecks = useCallback(async () => {
    setHealth({
      tmdb: 'checking',
      anilist: 'checking',
      subtitles: 'checking',
      witanime: 'checking',
      checkedAtMs: Date.now(),
    });

    const checkTmdb = fetch(
      'https://api.themoviedb.org/3/configuration?api_key=ac1271906b48afb25efe70114396f54a'
    )
      .then((r) => (r.ok ? 'ok' : 'error'))
      .catch(() => 'error') as Promise<'ok' | 'error'>;

    const checkAnilist = fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ Page(page: 1, perPage: 1) { media(type: ANIME) { id } } }' }),
    })
      .then((r) => (r.ok ? 'ok' : 'error'))
      .catch(() => 'error') as Promise<'ok' | 'error'>;

    const checkSubtitles = fetch('/api/subtitles?tmdb_id=550')
      .then((r) => (r.status === 200 || r.status === 400 ? 'ok' : 'error'))
      .catch(() => 'error') as Promise<'ok' | 'error'>;

    const checkWitAnime = fetch('/api/witanime/catalog?page=1')
      .then((r) => (r.ok ? 'ok' : 'error'))
      .catch(() => 'error') as Promise<'ok' | 'error'>;

    const [tmdb, anilist, subtitles, witanime] = await Promise.all([
      checkTmdb,
      checkAnilist,
      checkSubtitles,
      checkWitAnime,
    ]);
    setHealth({ tmdb, anilist, subtitles, witanime, checkedAtMs: Date.now() });
    onShowToast('Service health check complete');
  }, [onShowToast]);

  const analytics = useMemo(() => {
    const visits = data?.recentVisits || [];
    const events = data?.recentEvents || [];
    const todayKey = new Date().toISOString().slice(0, 10);
    const sevenDaysCutoff = Date.now() - 7 * 86400 * 1000;

    const todayVisits = visits.filter((v) => v.dateKey === todayKey).length;
    const last7dVisits = visits.filter((v) => v.createdAtMs >= sevenDaysCutoff).length;

    const uniqueVisitorIds = new Set<string>();
    const todayUniqueIds = new Set<string>();
    let signedInVisits = 0;

    const deviceCounts: Record<VisitorDeviceType, number> = {
      desktop: 0,
      mobile: 0,
      tablet: 0,
      tv: 0,
    };
    const pathCounts = new Map<string, number>();
    const referrerCounts = new Map<string, number>();
    const dayCounts = new Map<string, number>();

    for (const v of visits) {
      if (v.visitorId) {
        uniqueVisitorIds.add(v.visitorId);
        if (v.dateKey === todayKey) todayUniqueIds.add(v.visitorId);
      }
      if (v.signedIn) signedInVisits += 1;
      deviceCounts[v.deviceType] = (deviceCounts[v.deviceType] || 0) + 1;
      const entry = v.entryPath || '/';
      pathCounts.set(entry, (pathCounts.get(entry) || 0) + 1);
      if (v.referrerHost) {
        referrerCounts.set(v.referrerHost, (referrerCounts.get(v.referrerHost) || 0) + 1);
      }
      if (v.dateKey) {
        dayCounts.set(v.dateKey, (dayCounts.get(v.dateKey) || 0) + 1);
      }
    }

    const last14Days = getLastNDaysKeys(14).map((dateKey) => ({
      dateKey,
      label: formatShortDayLabel(dateKey),
      count: dayCounts.get(dateKey) || 0,
    }));
    const peakDayCount = Math.max(1, ...last14Days.map((d) => d.count));

    const kindCounts = { Film: 0, Series: 0, Anime: 0 };
    const titleCounts = new Map<string, { title: string; kind: string; count: number }>();
    const providerCounts = new Map<string, number>();

    for (const ev of events) {
      kindCounts[ev.mediaKind] = (kindCounts[ev.mediaKind] || 0) + 1;
      const tKey = `${ev.mediaKind}:${ev.mediaTitle}`;
      const prev = titleCounts.get(tKey);
      if (prev) prev.count += 1;
      else titleCounts.set(tKey, { title: ev.mediaTitle, kind: ev.mediaKind, count: 1 });
      if (ev.provider) {
        providerCounts.set(ev.provider, (providerCounts.get(ev.provider) || 0) + 1);
      }
    }

    const topPaths = [...pathCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    const topReferrers = [...referrerCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const topTitles = [...titleCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
    const topProviders = [...providerCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);

    return {
      todayVisits,
      last7dVisits,
      uniqueVisitors: uniqueVisitorIds.size,
      todayUniqueVisitors: todayUniqueIds.size,
      signedInVisits,
      deviceCounts,
      last14Days,
      peakDayCount,
      kindCounts,
      topPaths,
      topReferrers,
      topTitles,
      topProviders,
      totalPlaysRecent: events.length,
    };
  }, [data]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const fb = await import('../services/firebase');
      const saved = await fb.saveOwnerSiteConfig(configDraft);
      setConfigDraft(saved);
      onSiteConfigSaved(saved);
      setData((prev) => (prev ? { ...prev, siteConfig: saved } : prev));
      onShowToast('Live site settings saved');
    } catch {
      onShowToast('Could not save settings. Check Firestore rules deployment.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleDisabledServer = (serverId: PlayerSourceId) => {
    setConfigDraft((prev) => {
      const exists = prev.disabledServers.includes(serverId);
      const nextDisabled = exists
        ? prev.disabledServers.filter((s) => s !== serverId)
        : [...prev.disabledServers, serverId];
      return { ...prev, disabledServers: nextDisabled };
    });
  };

  const handleDeleteVisit = async (visitId: string) => {
    setDeletingVisitId(visitId);
    try {
      const fb = await import('../services/firebase');
      await fb.deleteOwnerSiteVisit(visitId);
      setData((prev) =>
        prev
          ? {
              ...prev,
              totalVisitsAllTime: Math.max(0, prev.totalVisitsAllTime - 1),
              recentVisits: prev.recentVisits.filter((v) => v.visitId !== visitId),
            }
          : prev
      );
      onShowToast('Visit record removed');
    } catch {
      onShowToast('Could not delete visit record');
    } finally {
      setDeletingVisitId('');
    }
  };

  const filteredVisits = useMemo(() => {
    const visits = data?.recentVisits || [];
    const q = visitorSearch.trim().toLowerCase();
    return visits.filter((v) => {
      if (visitorDeviceFilter !== 'all' && v.deviceType !== visitorDeviceFilter) return false;
      if (visitorAccountFilter === 'signedIn' && !v.signedIn) return false;
      if (visitorAccountFilter === 'guest' && v.signedIn) return false;
      if (q) {
        const hay = `${v.visitorId} ${v.entryPath} ${v.referrerHost || 'direct'}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data?.recentVisits, visitorSearch, visitorDeviceFilter, visitorAccountFilter]);

  const handleBulkDeleteVisits = async () => {
    const targetIds = filteredVisits.slice(0, 100).map((v) => v.visitId);
    if (targetIds.length === 0) return;
    setBulkDeleting(true);
    try {
      const fb = await import('../services/firebase');
      const deletedCount = await fb.deleteOwnerSiteVisits(targetIds);
      const deletedSet = new Set(targetIds);
      setData((prev) =>
        prev
          ? {
              ...prev,
              totalVisitsAllTime: Math.max(0, prev.totalVisitsAllTime - deletedCount),
              recentVisits: prev.recentVisits.filter((v) => !deletedSet.has(v.visitId)),
            }
          : prev
      );
      setConfirmBulkClear(false);
      onShowToast(`Removed ${deletedCount} visit record${deletedCount === 1 ? '' : 's'}`);
    } catch {
      onShowToast('Could not clear visitor records');
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleExportAnalytics = () => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `diynosk-${dashboardMeta.isWaifuHelper ? 'waifu-hub' : 'owner'}-analytics-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onShowToast(`${dashboardMeta.navLabel} analytics exported`);
  };

  if (!verifiedOwner) return null;

  const totalRecentVisits = Math.max(1, data?.recentVisits.length || 0);

  return (
    <section
      aria-label={dashboardMeta.studioTitle}
      className="mx-auto min-h-[75vh] w-full max-w-[1720px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 pt-6 pb-20 space-y-6"
    >
      {/* Top Studio Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#e11d48]/45 bg-[#e11d48]/14 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#fb7185]">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {dashboardMeta.badgeLabel}
            </span>
            <span className="text-xs text-[#9e989a] truncate">{user?.email}</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl xl:text-4xl font-extrabold tracking-tight text-white">
            {dashboardMeta.studioTitle}
          </h1>
          <p className="text-xs sm:text-sm text-[#9e989a]">
            Live visitor traffic, stream telemetry, synced accounts, and site-wide server &amp; announcement controls.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-white/12 bg-[#121218] px-3.5 text-xs sm:text-sm font-medium text-[#e4dfe0] hover:border-white/30 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to site</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAnalytics()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-white/12 bg-[#121218] px-3.5 text-xs sm:text-sm font-semibold text-white hover:border-[#e11d48]/65 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 text-[#fb7185] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </button>

          {data && (
            <button
              type="button"
              onClick={handleExportAnalytics}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#e11d48]/40 bg-[#e11d48]/14 px-3.5 text-xs sm:text-sm font-semibold text-white hover:bg-[#e11d48] transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Export JSON</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div
        role="tablist"
        aria-label={`${dashboardMeta.navLabel} dashboard sections`}
        className="flex max-w-full overflow-x-auto no-scrollbar items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#0e0e14] p-1.5"
      >
        {(
          [
            { id: 'overview', label: 'Traffic & Streams', icon: BarChart3 },
            { id: 'controls', label: 'Site Controls & Servers', icon: Server },
            { id: 'visitors', label: `Recent Visitors (${data?.recentVisits.length ?? 0})`, icon: Eye },
            { id: 'accounts', label: `Synced Accounts (${data?.totalUsersAllTime ?? 0})`, icon: Users },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-lg px-4 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#e11d48] text-white shadow-[0_4px_14px_rgba(225,29,72,0.35)]'
                  : 'text-[#a8a2a6] hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Rules / Permission Warning Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-amber-500/40 bg-[#1a140c] p-4 sm:p-5 text-xs sm:text-sm text-amber-100"
        >
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold text-white">{errorMsg}</p>
              {permissionBlocked && (
                <p className="text-xs text-[#d6ccb4] leading-relaxed">
                  Dashboard reads require the updated <code className="text-white">firestore.rules</code> (with{' '}
                  <code className="text-white">site_visits</code>, <code className="text-white">site_events</code>,{' '}
                  <code className="text-white">site_config</code>, and verified dashboard access on{' '}
                  <code className="text-white">users</code>) to be deployed to your Firebase project.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            className="min-h-[40px] rounded-lg border border-white/20 bg-white/10 px-3.5 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !data ? (
        <div className="space-y-6" aria-busy="true">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="h-32 rounded-2xl border border-white/[0.06] skeleton-shimmer" />
            ))}
          </div>
          <div className="h-72 rounded-2xl border border-white/[0.06] skeleton-shimmer" />
        </div>
      ) : (
        <>
          {/* OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* Top 4 KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <article className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                      Total Site Visits
                    </span>
                    <Globe className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                  </div>
                  <p className="font-display text-3xl xl:text-4xl font-extrabold text-white tabular-nums">
                    {(data?.totalVisitsAllTime ?? 0).toLocaleString()}
                  </p>
                  <p className="text-xs text-[#b5afb2] tabular-nums">
                    <span className="font-semibold text-emerald-400">{analytics.todayVisits} today</span>
                    {' · '}
                    <span>{analytics.last7dVisits} in last 7 days</span>
                  </p>
                </article>

                <article className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                      Unique Visitors
                    </span>
                    <Eye className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                  </div>
                  <p className="font-display text-3xl xl:text-4xl font-extrabold text-white tabular-nums">
                    {analytics.uniqueVisitors.toLocaleString()}
                  </p>
                  <p className="text-xs text-[#b5afb2] tabular-nums">
                    <span className="font-semibold text-white">{analytics.todayUniqueVisitors} unique today</span>
                    {' · '}
                    <span>{analytics.signedInVisits} signed-in sessions</span>
                  </p>
                </article>

                <article className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                      Streams Started
                    </span>
                    <Play className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                  </div>
                  <p className="font-display text-3xl xl:text-4xl font-extrabold text-white tabular-nums">
                    {analytics.totalPlaysRecent.toLocaleString()}
                  </p>
                  <p className="text-xs text-[#b5afb2] tabular-nums">
                    Movies {analytics.kindCounts.Film} · Series {analytics.kindCounts.Series} · Anime{' '}
                    {analytics.kindCounts.Anime}
                  </p>
                </article>

                <article className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#9e989a]">
                      Cloud Sync Accounts
                    </span>
                    <Users className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                  </div>
                  <p className="font-display text-3xl xl:text-4xl font-extrabold text-white tabular-nums">
                    {(data?.totalUsersAllTime ?? 0).toLocaleString()}
                  </p>
                  <p className="text-xs text-[#b5afb2] tabular-nums">
                    {dashboardMeta.isWaifuHelper
                      ? 'Waifu Hub · Verified access'
                      : `Authorized owners: ${OWNER_EMAILS.length} verified emails`}
                  </p>
                </article>
              </div>

              {/* 14-Day Daily Visitors Bar Chart + Device Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <section className="lg:col-span-2 rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-bold text-white">Visits — Last 14 Days</h2>
                      <p className="text-xs text-[#9e989a]">Daily session count (UTC calendar days)</p>
                    </div>
                    <span className="text-xs font-medium text-[#b5afb2] tabular-nums">
                      Recent window: {data?.recentVisits.length ?? 0} sessions
                    </span>
                  </div>

                  <div className="overflow-x-auto pb-1">
                    <div className="grid min-w-[490px] sm:min-w-0 grid-cols-14 items-end gap-1.5 sm:gap-2 pt-4 h-48">
                      {analytics.last14Days.map((day) => {
                        const heightPct = day.count > 0 ? Math.max(10, Math.round((day.count / analytics.peakDayCount) * 100)) : 4;
                        return (
                          <div key={day.dateKey} className="flex h-full flex-col items-center justify-end gap-1.5 group">
                            <span className="text-[10px] font-semibold text-[#e4dfe0] opacity-80 group-hover:opacity-100 tabular-nums">
                              {day.count > 0 ? day.count : ''}
                            </span>
                            <div className="w-full flex-1 flex items-end">
                              <div
                                title={`${day.label}: ${day.count} visit${day.count === 1 ? '' : 's'}`}
                                style={{ height: `${heightPct}%` }}
                                className={`w-full rounded-t-md transition-all ${
                                  day.count > 0
                                    ? 'bg-gradient-to-t from-[#9f1239] to-[#fb7185] group-hover:from-[#e11d48] group-hover:to-[#fda4af]'
                                    : 'bg-white/[0.06]'
                                }`}
                              />
                            </div>
                            <span className="text-[10px] text-[#8e888a] truncate max-w-full tabular-nums">
                              {day.dateKey.slice(5)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">Devices &amp; Surfaces</h2>
                    <p className="text-xs text-[#9e989a]">How visitors browse DIYNOSK</p>
                  </div>

                  <div className="space-y-3">
                    {(['desktop', 'mobile', 'tablet', 'tv'] as VisitorDeviceType[]).map((dev) => {
                      const meta = DEVICE_META[dev];
                      const Icon = meta.icon;
                      const count = analytics.deviceCounts[dev] || 0;
                      const pct = Math.round((count / totalRecentVisits) * 100);
                      return (
                        <div key={dev} className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-2 font-medium text-[#e4dfe0]">
                              <Icon className="h-3.5 w-3.5 text-[#fb7185]" />
                              {meta.label}
                            </span>
                            <span className="text-[#b5afb2] tabular-nums">
                              {count} ({pct}%)
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#e11d48] to-[#fb7185]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {analytics.topReferrers.length > 0 && (
                    <div className="pt-3 border-t border-white/[0.07] space-y-2">
                      <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                        Top Referrers
                      </p>
                      <div className="space-y-1">
                        {analytics.topReferrers.map(([host, count]) => (
                          <div key={host} className="flex items-center justify-between text-xs text-[#d4ced0]">
                            <span className="truncate">{host}</span>
                            <span className="tabular-nums font-semibold text-white">{count}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>

              {/* Popular Titles + Server Usage + Entry Paths + Health Check */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                      <Film className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                      Most Played Titles
                    </h2>
                  </div>
                  {analytics.topTitles.length === 0 ? (
                    <p className="text-xs text-[#9e989a] py-4">No play events recorded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.topTitles.map((entry, idx) => (
                        <div
                          key={`${entry.kind}-${entry.title}`}
                          className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#14141d] px-3 py-2"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-xs font-bold text-[#fb7185] tabular-nums w-4">
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-white truncate">{entry.title}</p>
                              <p className="text-[11px] text-[#8e888a]">{entry.kind}</p>
                            </div>
                          </div>
                          <span className="text-xs font-bold text-[#e4dfe0] tabular-nums shrink-0">
                            {entry.count} play{entry.count === 1 ? '' : 's'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-3">
                  <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                    <Monitor className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                    Servers &amp; Entry Routes
                  </h2>

                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                      Player Servers Used
                    </p>
                    {analytics.topProviders.length === 0 ? (
                      <p className="text-xs text-[#8e888a]">No server usage recorded yet.</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {analytics.topProviders.map(([prov, count]) => (
                          <span
                            key={prov}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#15151f] px-2.5 py-1 text-xs text-white tabular-nums"
                          >
                            <span className="font-semibold uppercase">{prov}</span>
                            <span className="text-[#fb7185]">{count}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-white/[0.07] space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                      Top Entry Pages
                    </p>
                    {analytics.topPaths.length === 0 ? (
                      <p className="text-xs text-[#8e888a]">No entry routes recorded yet.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {analytics.topPaths.map(([p, count]) => (
                          <div key={p} className="flex items-center justify-between text-xs">
                            <code className="truncate text-[#d4ced0]">{p}</code>
                            <span className="tabular-nums font-semibold text-white">{count}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                      <Activity className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                      API &amp; Proxy Health
                    </h2>
                    <button
                      type="button"
                      onClick={() => void runHealthChecks()}
                      className="min-h-[34px] rounded-lg border border-white/15 bg-[#161620] px-3 text-xs font-semibold text-white hover:border-[#e11d48] cursor-pointer"
                    >
                      Run check
                    </button>
                  </div>

                  <div className="space-y-2.5 text-xs">
                    {[
                      { key: 'tmdb' as const, label: 'TMDB Catalogue API' },
                      { key: 'anilist' as const, label: 'AniList GraphQL API' },
                      { key: 'subtitles' as const, label: 'Arabic Subtitle Proxy (/api/subtitles)' },
                      { key: 'witanime' as const, label: 'WitAnime Arabic Proxy (/api/witanime)' },
                    ].map((svc) => {
                      const status = health[svc.key];
                      return (
                        <div
                          key={svc.key}
                          className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#14141d] px-3.5 py-2.5"
                        >
                          <span className="font-medium text-[#e4dfe0]">{svc.label}</span>
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              status === 'ok'
                                ? 'text-emerald-400'
                                : status === 'error'
                                  ? 'text-[#fb7185]'
                                  : status === 'checking'
                                    ? 'text-amber-300'
                                    : 'text-[#8e888a]'
                            }`}
                          >
                            {status === 'ok' && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                            {status === 'idle'
                              ? 'Not checked'
                              : status === 'checking'
                                ? 'Checking…'
                                : status === 'ok'
                                  ? 'Online'
                                  : 'Unreachable'}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
                    {dashboardMeta.isWaifuHelper ? (
                      <>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                          Waifu Hub Access
                        </p>
                        <div className="space-y-1 text-xs text-[#d4ced0]">
                          {WAIFU_HELPER_EMAILS.map((email) => (
                            <div key={email} className="flex items-center justify-between gap-2">
                              <span className="truncate">{email}</span>
                              {user?.email?.toLowerCase() === email && (
                                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                                  Active
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                            Authorized Owner Emails
                          </p>
                          <div className="space-y-1 text-xs text-[#d4ced0]">
                            {OWNER_EMAILS.map((email) => (
                              <div key={email} className="flex items-center justify-between gap-2">
                                <span className="truncate">{email}</span>
                                {user?.email?.toLowerCase() === email && (
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                                    Active
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="space-y-1.5 pt-1.5 border-t border-white/[0.05]">
                          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#9e989a]">
                            Waifu Hub Helper
                          </p>
                          <div className="space-y-1 text-xs text-[#d4ced0]">
                            {WAIFU_HELPER_EMAILS.map((email) => (
                              <div key={email} className="flex items-center justify-between gap-2">
                                <span className="truncate">{email}</span>
                                <span className="text-[10px] font-bold uppercase tracking-wider text-[#fb7185]">
                                  Waifu Hub
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* SITE CONTROLS & SERVERS TAB */}
          {activeTab === 'controls' && (
            <form onSubmit={handleSaveConfig} className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Announcement Banner Control */}
                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                        <Megaphone className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                        Site-Wide Announcement Banner
                      </h2>
                      <p className="text-xs text-[#9e989a]">
                        Display a live banner across the home screen for all visitors.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={configDraft.announcementEnabled}
                      onClick={() =>
                        setConfigDraft((p) => ({ ...p, announcementEnabled: !p.announcementEnabled }))
                      }
                      className={`min-h-[36px] rounded-lg px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                        configDraft.announcementEnabled
                          ? 'bg-[#e11d48] text-white'
                          : 'border border-white/15 bg-[#161620] text-[#a8a2a6]'
                      }`}
                    >
                      {configDraft.announcementEnabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-[#d4ced0] mb-1.5">
                        Banner message
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={configDraft.announcementText}
                        onChange={(e) =>
                          setConfigDraft((p) => ({ ...p, announcementText: e.target.value }))
                        }
                        placeholder="e.g. Arabic subtitles upgraded · Try VidRift for auto-Arabic!"
                        className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#14141d] px-3.5 text-sm text-white placeholder:text-[#787276] focus:border-[#e11d48] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-[#9e989a] mr-1">Banner tone:</span>
                      {(['highlight', 'info', 'alert'] as const).map((tone) => (
                        <button
                          key={tone}
                          type="button"
                          onClick={() => setConfigDraft((p) => ({ ...p, announcementTone: tone }))}
                          className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold capitalize cursor-pointer ${
                            configDraft.announcementTone === tone
                              ? 'bg-[#e11d48] text-white'
                              : 'border border-white/12 bg-[#14141d] text-[#b5afb2] hover:text-white'
                          }`}
                        >
                          {tone}
                        </button>
                      ))}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#d4ced0] mb-1.5">
                        Player notice (shown inside Watch View if filled)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={configDraft.maintenanceNotice}
                        onChange={(e) =>
                          setConfigDraft((p) => ({ ...p, maintenanceNotice: e.target.value }))
                        }
                        placeholder="Optional stream notice for viewers…"
                        className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#14141d] px-3.5 text-sm text-white placeholder:text-[#787276] focus:border-[#e11d48] focus:outline-none"
                      />
                    </div>
                  </div>
                </section>

                {/* Feature Flags & Defaults */}
                <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-[#fb7185]" aria-hidden="true" />
                      Default Servers &amp; Site Features
                    </h2>
                    <p className="text-xs text-[#9e989a]">
                      Choose default playback servers and toggle site-wide discovery features.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#d4ced0] mb-1.5">
                        Default Film &amp; Series server
                      </label>
                      <select
                        value={configDraft.defaultFilmServer}
                        onChange={(e) =>
                          setConfigDraft((p) => ({
                            ...p,
                            defaultFilmServer: e.target.value as PlayerSourceId,
                          }))
                        }
                        className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#14141d] px-3 text-sm text-white focus:border-[#e11d48]"
                      >
                        {ALL_PLAYER_SERVERS.filter((s) => s.scope !== 'anime').map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#d4ced0] mb-1.5">
                        Default Anime server
                      </label>
                      <select
                        value={configDraft.defaultAnimeServer}
                        onChange={(e) =>
                          setConfigDraft((p) => ({
                            ...p,
                            defaultAnimeServer: e.target.value as PlayerSourceId,
                          }))
                        }
                        className="min-h-[42px] w-full rounded-xl border border-white/12 bg-[#14141d] px-3 text-sm text-white focus:border-[#e11d48]"
                      >
                        {ALL_PLAYER_SERVERS.filter((s) => s.scope !== 'film_series').map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    {(
                      [
                        {
                          key: 'enableEpisodeAlerts' as const,
                          label: 'Watchlist Episode Alerts',
                          desc: 'Notify visitors when a new episode airs for their saved shows.',
                        },
                        {
                          key: 'enableTvMode' as const,
                          label: '10-Foot TV Mode',
                          desc: 'Show the TV Mode launcher button in navigation.',
                        },
                        {
                          key: 'allowExplicitAnime' as const,
                          label: 'Explicit Anime Filter',
                          desc: 'Allow the Explicit age-gate filter on the Anime browse page.',
                        },
                      ] as const
                    ).map((toggle) => {
                      const enabled = configDraft[toggle.key];
                      return (
                        <div
                          key={toggle.key}
                          className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#14141d] px-3.5 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white">{toggle.label}</p>
                            <p className="text-[11px] text-[#8e888a]">{toggle.desc}</p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={enabled}
                            onClick={() =>
                              setConfigDraft((p) => ({ ...p, [toggle.key]: !p[toggle.key] }))
                            }
                            className={`min-h-[34px] shrink-0 rounded-lg px-3 text-xs font-bold cursor-pointer ${
                              enabled ? 'bg-[#e11d48] text-white' : 'bg-white/[0.08] text-[#9e989a]'
                            }`}
                          >
                            {enabled ? 'ON' : 'OFF'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>

              {/* Embed Server Availability Switchboard */}
              <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">
                      Embed Server Switchboard
                    </h2>
                    <p className="text-xs text-[#9e989a]">
                      Temporarily disable any broken external player server site-wide without redeploying code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfigDraft(DEFAULT_SITE_CONFIG)}
                    className="min-h-[36px] rounded-lg border border-white/12 bg-[#161620] px-3 text-xs font-medium text-[#d4ced0] hover:text-white cursor-pointer"
                  >
                    Reset defaults
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                  {ALL_PLAYER_SERVERS.map((srv) => {
                    const isDisabled = configDraft.disabledServers.includes(srv.id);
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        aria-pressed={!isDisabled}
                        onClick={() => handleToggleDisabledServer(srv.id)}
                        className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                          isDisabled
                            ? 'border-[#e11d48]/45 bg-[#1b1014] text-[#fda4af]'
                            : 'border-white/[0.1] bg-[#14141d] text-white hover:border-white/25'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="text-xs font-bold">{srv.label}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                              isDisabled
                                ? 'bg-[#e11d48]/25 text-[#fda4af]'
                                : 'bg-emerald-500/18 text-emerald-400'
                            }`}
                          >
                            {isDisabled ? 'Off' : 'Live'}
                          </span>
                        </div>
                        <span className="text-[11px] text-[#8e888a]">
                          {srv.id === 'witanime' && isDisabled
                            ? 'Anime only · Hidden until Live'
                            : srv.scope === 'all'
                              ? 'Movies, Series & Anime'
                              : srv.scope === 'anime'
                                ? 'Anime only'
                                : 'Movies & Series'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.07]">
                  <p className="text-xs text-[#8e888a]">
                    {configDraft.updatedBy
                      ? `Last saved by ${configDraft.updatedBy}${
                          configDraft.updatedAtMs ? ` · ${formatRelativeTime(configDraft.updatedAtMs)}` : ''
                        }`
                      : 'Not yet customized in Firestore (using built-in defaults).'}
                  </p>
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#e11d48] hover:bg-[#be123c] px-5 text-sm font-semibold text-white disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    <span>{savingConfig ? 'Saving…' : 'Save Live Settings'}</span>
                  </button>
                </div>
              </section>
            </form>
          )}

          {/* RECENT VISITORS TAB */}
          {activeTab === 'visitors' && (
            <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] overflow-hidden">
              <div className="flex flex-col gap-3.5 border-b border-white/[0.08] px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">Recent Visitor Sessions</h2>
                    <p className="text-xs text-[#9e989a] tabular-nums">
                      Showing {Math.min(filteredVisits.length, 100)} of {filteredVisits.length} matching sessions ({data?.recentVisits.length ?? 0} total loaded, non-PII telemetry).
                    </p>
                  </div>

                  {filteredVisits.length > 0 && (
                    <div className="flex items-center gap-2">
                      {!confirmBulkClear ? (
                        <button
                          type="button"
                          disabled={bulkDeleting}
                          onClick={() => setConfirmBulkClear(true)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-[#14141d] px-3 text-xs font-semibold text-[#e4dfe0] hover:border-[#e11d48]/60 hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[#fb7185]" aria-hidden="true" />
                          <span>
                            Clear {Math.min(filteredVisits.length, 100)} shown
                          </span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={bulkDeleting}
                            onClick={() => void handleBulkDeleteVisits()}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#e11d48] px-3 text-xs font-semibold text-white hover:bg-[#be123c] disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {bulkDeleting
                                ? 'Clearing…'
                                : `Confirm delete (${Math.min(filteredVisits.length, 100)})`}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={bulkDeleting}
                            onClick={() => setConfirmBulkClear(false)}
                            className="min-h-[38px] rounded-xl border border-white/12 bg-[#14141d] px-3 text-xs font-medium text-[#b5afb2] hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Filter Controls */}
                <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8e888a]"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={visitorSearch}
                      onChange={(e) => setVisitorSearch(e.target.value)}
                      placeholder="Filter by visitor ID, route (/anime), or referrer…"
                      aria-label="Filter recent visitors"
                      className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#14141d] pl-9 pr-8 text-xs text-white placeholder:text-[#787276] focus:border-[#e11d48] focus:outline-none"
                    />
                    {visitorSearch && (
                      <button
                        type="button"
                        onClick={() => setVisitorSearch('')}
                        aria-label="Clear visitor search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 grid h-6 w-6 place-items-center rounded-full text-[#9e989a] hover:bg-white/10 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <select
                    aria-label="Filter by device type"
                    value={visitorDeviceFilter}
                    onChange={(e) => setVisitorDeviceFilter(e.target.value as 'all' | VisitorDeviceType)}
                    className="min-h-[40px] rounded-xl border border-white/12 bg-[#14141d] px-3 text-xs font-medium text-white focus:border-[#e11d48]"
                  >
                    <option value="all">All devices</option>
                    <option value="desktop">Desktop</option>
                    <option value="mobile">Mobile</option>
                    <option value="tablet">Tablet</option>
                    <option value="tv">TV Mode</option>
                  </select>

                  <select
                    aria-label="Filter by account status"
                    value={visitorAccountFilter}
                    onChange={(e) => setVisitorAccountFilter(e.target.value as 'all' | 'signedIn' | 'guest')}
                    className="min-h-[40px] rounded-xl border border-white/12 bg-[#14141d] px-3 text-xs font-medium text-white focus:border-[#e11d48]"
                  >
                    <option value="all">All visitors</option>
                    <option value="guest">Guests only</option>
                    <option value="signedIn">Signed-in only</option>
                  </select>
                </div>
              </div>

              {!filteredVisits.length ? (
                <p className="px-5 py-10 text-sm text-[#9e989a] text-center">
                  {data?.recentVisits.length
                    ? 'No visitor sessions match your current filter.'
                    : 'No visitor sessions logged yet.'}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/[0.08] bg-[#12121a] text-[11px] uppercase tracking-[0.08em] text-[#9e989a]">
                      <tr>
                        <th className="px-4 py-3 font-semibold">When</th>
                        <th className="px-4 py-3 font-semibold">Visitor</th>
                        <th className="px-4 py-3 font-semibold">Device</th>
                        <th className="px-4 py-3 font-semibold">Entry Route</th>
                        <th className="px-4 py-3 font-semibold">Account</th>
                        <th className="px-4 py-3 font-semibold">Referrer</th>
                        <th className="px-4 py-3 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {filteredVisits.slice(0, 100).map((v) => {
                        const devMeta = DEVICE_META[v.deviceType];
                        const DevIcon = devMeta.icon;
                        return (
                          <tr key={v.visitId} className="hover:bg-white/[0.025]">
                            <td className="px-4 py-3 whitespace-nowrap text-[#d4ced0] tabular-nums">
                              {v.createdAtMs ? formatRelativeTime(v.createdAtMs) : v.dateKey}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-[#b5afb2]">
                              {v.visitorId.slice(0, 14)}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap text-white">
                              <span className="inline-flex items-center gap-1.5">
                                <DevIcon className="h-3.5 w-3.5 text-[#fb7185]" />
                                {devMeta.label}
                              </span>
                            </td>
                            <td className="px-4 py-3 max-w-[240px] truncate font-mono text-[11px] text-[#e4dfe0]">
                              {v.entryPath}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  v.signedIn
                                    ? 'bg-emerald-500/18 text-emerald-400'
                                    : 'bg-white/[0.07] text-[#9e989a]'
                                }`}
                              >
                                {v.signedIn ? 'Signed In' : 'Guest'}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-[#9e989a] max-w-[180px] truncate">
                              {v.referrerHost || 'Direct'}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                disabled={deletingVisitId === v.visitId || bulkDeleting}
                                onClick={() => void handleDeleteVisit(v.visitId)}
                                aria-label={`Delete visit ${v.visitId}`}
                                title="Delete visit entry"
                                className="inline-grid h-8 w-8 place-items-center rounded-lg text-[#8e888a] hover:bg-white/[0.08] hover:text-[#fb7185] disabled:opacity-40 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* SYNCED ACCOUNTS TAB */}
          {activeTab === 'accounts' && (
            <section className="rounded-2xl border border-white/[0.09] bg-[#0e0e14] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">
                    Cloud-Synced User Libraries
                  </h2>
                  <p className="text-xs text-[#9e989a]">
                    Total accounts in Firestore: {data?.totalUsersAllTime ?? 0} (showing most recently active).
                  </p>
                </div>
              </div>

              {!data?.userSummaries.length ? (
                <p className="px-5 py-10 text-sm text-[#9e989a] text-center">
                  No cloud-synced user libraries found yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/[0.08] bg-[#12121a] text-[11px] uppercase tracking-[0.08em] text-[#9e989a]">
                      <tr>
                        <th className="px-4 py-3 font-semibold">User ID</th>
                        <th className="px-4 py-3 font-semibold">Watching</th>
                        <th className="px-4 py-3 font-semibold">Watch Later</th>
                        <th className="px-4 py-3 font-semibold">Favorites</th>
                        <th className="px-4 py-3 font-semibold">History</th>
                        <th className="px-4 py-3 font-semibold">Ratings</th>
                        <th className="px-4 py-3 font-semibold">Episodes Watched</th>
                        <th className="px-4 py-3 font-semibold">Custom Lists</th>
                        <th className="px-4 py-3 font-semibold">Last Synced</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {data.userSummaries.map((u) => (
                        <tr key={u.uid} className="hover:bg-white/[0.025] tabular-nums">
                          <td className="px-4 py-3 font-mono text-[11px] text-white">
                            {u.uid.slice(0, 12)}…
                            {user?.uid === u.uid && (
                              <span className="ml-2 rounded bg-[#e11d48]/20 px-1.5 py-0.5 font-sans text-[10px] font-bold text-[#fb7185]">
                                You
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.watchingCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.laterCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.favoritesCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.historyCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.ratingsCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.watchedEpisodesCount}</td>
                          <td className="px-4 py-3 text-[#e4dfe0]">{u.customListsCount}</td>
                          <td className="px-4 py-3 text-[#9e989a] whitespace-nowrap">
                            {formatRelativeTime(u.updatedAtMs)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
};
