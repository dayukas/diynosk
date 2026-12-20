export type ServerHealthStatus = 'fast' | 'ok' | 'slow' | 'dead';

export interface ServerHealthRecord {
  status: ServerHealthStatus;
  latencyMs?: number;
  lastCheckedAt: number;
  failCount: number;
  deadUntil?: number;
}

const STORAGE_KEY = 'diynosk-server-health-v1';
const MAX_RECORDS = 160;
const RECORD_TTL_MS = 1000 * 60 * 45; // 45 min rolling memory
const FAST_THRESHOLD_MS = 1200;
const SLOW_THRESHOLD_MS = 3200;
const FIRST_FAIL_COOLDOWN_MS = 1000 * 60 * 5;
const REPEAT_FAIL_COOLDOWN_MS = 1000 * 60 * 10;

const healthMap = new Map<string, ServerHealthRecord>();
const listeners = new Set<() => void>();
let hydrated = false;
let revision = 0;

function emitChange(): void {
  revision++;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

function hydrateFromSession(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ServerHealthRecord>;
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [key, rec] of Object.entries(parsed)) {
      if (!rec || typeof rec !== 'object') continue;
      if (now - (Number(rec.lastCheckedAt) || 0) > RECORD_TTL_MS) continue;
      healthMap.set(key, rec);
    }
  } catch {
    // ignore storage errors
  }
}

function persistToSession(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const obj: Record<string, ServerHealthRecord> = {};
    for (const [key, rec] of healthMap.entries()) {
      obj[key] = rec;
    }
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage quota errors
  }
}

function setBoundedHealth(key: string, rec: ServerHealthRecord): void {
  if (healthMap.has(key)) healthMap.delete(key);
  healthMap.set(key, rec);
  while (healthMap.size > MAX_RECORDS) {
    const oldest = healthMap.keys().next().value;
    if (oldest === undefined) break;
    healthMap.delete(oldest);
  }
}

export function serverHealthKey(serverId: string): string {
  return `srv:${String(serverId || '').trim().toLowerCase()}`;
}

export function mirrorHealthKey(serverId: string, mirrorId: string): string {
  return `mir:${String(serverId || '').trim().toLowerCase()}:${String(mirrorId || '').trim().toLowerCase()}`;
}

export function classifyLatency(latencyMs: number): Exclude<ServerHealthStatus, 'dead'> {
  if (latencyMs <= FAST_THRESHOLD_MS) return 'fast';
  if (latencyMs <= SLOW_THRESHOLD_MS) return 'ok';
  return 'slow';
}

export function recordServerSuccess(key: string, latencyMs?: number, now = Date.now()): ServerHealthRecord {
  hydrateFromSession();
  const cleanLatency =
    typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0
      ? Math.round(Math.min(latencyMs, 60000))
      : undefined;
  const status: Exclude<ServerHealthStatus, 'dead'> =
    cleanLatency !== undefined ? classifyLatency(cleanLatency) : 'ok';
  const rec: ServerHealthRecord = {
    status,
    ...(cleanLatency !== undefined ? { latencyMs: cleanLatency } : {}),
    lastCheckedAt: now,
    failCount: 0,
  };
  setBoundedHealth(key, rec);
  persistToSession();
  emitChange();
  return rec;
}

export function recordServerFailure(
  key: string,
  options?: { temporary?: boolean; now?: number }
): ServerHealthRecord {
  hydrateFromSession();
  const now = options?.now ?? Date.now();
  const prev = healthMap.get(key);
  const failCount = (prev?.failCount || 0) + 1;
  const isTemp = Boolean(options?.temporary);
  const cooldown = isTemp
    ? 1000 * 60
    : failCount >= 2
      ? REPEAT_FAIL_COOLDOWN_MS
      : FIRST_FAIL_COOLDOWN_MS;
  const rec: ServerHealthRecord = {
    status: isTemp ? 'slow' : 'dead',
    lastCheckedAt: now,
    failCount,
    ...(isTemp ? {} : { deadUntil: now + cooldown }),
  };
  setBoundedHealth(key, rec);
  persistToSession();
  emitChange();
  return rec;
}

export function getServerHealth(key: string, now = Date.now()): ServerHealthRecord | null {
  hydrateFromSession();
  const rec = healthMap.get(key);
  if (!rec) return null;
  if (now - rec.lastCheckedAt > RECORD_TTL_MS) {
    healthMap.delete(key);
    return null;
  }
  if (rec.status === 'dead' && rec.deadUntil && now >= rec.deadUntil) {
    // Cooldown expired — allow mirror to be retried freshly
    return null;
  }
  return rec;
}

export function isServerMarkedDead(key: string, now = Date.now()): boolean {
  const rec = getServerHealth(key, now);
  return rec?.status === 'dead';
}

export function formatLatencyLabel(latencyMs?: number): string {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs) || latencyMs < 0) return '';
  if (latencyMs < 1000) return `${Math.round(latencyMs)}ms`;
  return `${(latencyMs / 1000).toFixed(1)}s`;
}

export function formatServerSpeedBadge(rec: ServerHealthRecord | null): {
  label: string;
  dotClass: string;
  textClass: string;
} | null {
  if (!rec) return null;
  if (rec.status === 'dead') {
    return { label: 'Dead', dotClass: 'bg-rose-400', textClass: 'text-rose-300' };
  }
  const lat = formatLatencyLabel(rec.latencyMs);
  if (rec.status === 'fast') {
    return {
      label: lat ? `Fast · ${lat}` : 'Fast',
      dotClass: 'bg-emerald-400',
      textClass: 'text-emerald-300',
    };
  }
  if (rec.status === 'slow') {
    return {
      label: lat ? `Slow · ${lat}` : 'Slow',
      dotClass: 'bg-amber-400',
      textClass: 'text-amber-300',
    };
  }
  return {
    label: lat || 'OK',
    dotClass: 'bg-sky-400',
    textClass: 'text-sky-300',
  };
}

export function pickBestHealthyMirror<T extends { id: string; url?: string }>(
  mirrors: T[],
  serverId: string,
  excludeIds: ReadonlyArray<string> = [],
  now = Date.now()
): T | null {
  const excluded = new Set(excludeIds);
  const candidates = mirrors.filter((m) => m && m.id && !excluded.has(m.id));
  if (!candidates.length) return null;

  const statusRank: Record<ServerHealthStatus, number> = {
    fast: 0,
    ok: 1,
    slow: 2,
    dead: 4,
  };

  let best: T | null = null;
  let bestScore = Infinity;

  candidates.forEach((m, index) => {
    const rec = getServerHealth(mirrorHealthKey(serverId, m.id), now);
    const dead = rec?.status === 'dead';
    // Skip dead mirrors when any healthy candidate exists
    const base = dead ? 1000 : rec ? statusRank[rec.status] * 100 : 150;
    const readyBonus = m.url ? 0 : 30;
    const latencyTie = rec?.latencyMs !== undefined ? Math.min(25, rec.latencyMs / 400) : 10;
    const orderTie = index * 0.01;
    const score = base + readyBonus + latencyTie + orderTie;
    if (score < bestScore) {
      bestScore = score;
      best = m;
    }
  });

  if (best && isServerMarkedDead(mirrorHealthKey(serverId, (best as T).id), now)) {
    return null;
  }
  return best;
}

export function subscribeServerHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getServerHealthRevision(): number {
  return revision;
}

export function clearServerHealth(key: string): void {
  hydrateFromSession();
  if (!healthMap.delete(key)) return;
  persistToSession();
  emitChange();
}

export function resetServerHealthForTests(): void {
  healthMap.clear();
  hydrated = true;
  emitChange();
}
