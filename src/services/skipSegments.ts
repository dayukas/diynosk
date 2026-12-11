export type SkipSegmentType = 'op' | 'ed' | 'recap' | 'mixed-op' | 'mixed-ed';

export interface SkipSegment {
  id: string;
  type: SkipSegmentType;
  label: string;
  startTime: number;
  endTime: number;
  source: 'aniskip' | 'smart';
}

const aniSkipCache = new Map<string, SkipSegment[]>();

function labelForSegmentType(type: SkipSegmentType): string {
  if (type === 'recap') return 'Skip Recap';
  if (type === 'ed' || type === 'mixed-ed') return 'Skip Outro';
  return 'Skip Intro';
}

export async function fetchSkipSegments(
  malId: string | number | undefined,
  episode: number,
  episodeLengthSeconds = 0,
  signal?: AbortSignal
): Promise<SkipSegment[]> {
  const cleanMal = String(malId || '').trim();
  const cleanEp = Math.max(1, Math.floor(Number(episode) || 1));
  if (!cleanMal || !/^\d+$/.test(cleanMal)) return [];

  const cacheKey = `${cleanMal}:${cleanEp}`;
  const cached = aniSkipCache.get(cacheKey);
  if (cached) return cached;

  const lengthParam =
    Number.isFinite(episodeLengthSeconds) && episodeLengthSeconds > 60
      ? `&episodeLength=${Math.round(episodeLengthSeconds)}`
      : '';
  const url = `https://api.aniskip.com/v2/skip-times/${encodeURIComponent(cleanMal)}/${cleanEp}?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed${lengthParam}`;

  try {
    const res = await fetch(url, { signal });
    if (res.status === 404) {
      aniSkipCache.set(cacheKey, []);
      return [];
    }
    if (!res.ok) return [];
    const data = (await res.json()) as {
      found?: boolean;
      results?: Array<{
        skipId?: string;
        skipType?: SkipSegmentType;
        interval?: { startTime?: number; endTime?: number };
      }>;
    };
    const rawResults = Array.isArray(data?.results) ? data.results : [];
    const parsed: SkipSegment[] = [];
    for (const entry of rawResults) {
      const startTime = Number(entry?.interval?.startTime);
      const endTime = Number(entry?.interval?.endTime);
      const type = entry?.skipType;
      if (
        !type ||
        !Number.isFinite(startTime) ||
        !Number.isFinite(endTime) ||
        endTime <= startTime + 1
      ) {
        continue;
      }
      parsed.push({
        id: String(entry.skipId || `${type}:${startTime.toFixed(1)}`),
        type,
        label: labelForSegmentType(type),
        startTime,
        endTime,
        source: 'aniskip',
      });
    }
    parsed.sort((a, b) => a.startTime - b.startTime);
    aniSkipCache.set(cacheKey, parsed);
    return parsed;
  } catch {
    return [];
  }
}

export function findActiveSkipSegment(
  segments: SkipSegment[],
  currentTime: number,
  duration: number,
  options?: {
    isFilmMode?: boolean;
    hasNextEpisode?: boolean;
  }
): SkipSegment | null {
  const t = Number(currentTime);
  const dur = Number(duration);
  if (!Number.isFinite(t) || t < 0) return null;

  for (const seg of segments) {
    if (t >= seg.startTime && t < seg.endTime - 0.5) {
      return seg;
    }
  }

  if (options?.isFilmMode || !Number.isFinite(dur) || dur < 420) {
    return null;
  }

  const hasIntroSeg = segments.some((s) => s.type === 'op' || s.type === 'mixed-op');
  if (!hasIntroSeg && t >= 4 && t <= 150) {
    return {
      id: 'smart-op',
      type: 'op',
      label: 'Skip Intro (+85s)',
      startTime: 4,
      endTime: Math.min(dur - 5, t + 85),
      source: 'smart',
    };
  }

  const hasOutroSeg = segments.some((s) => s.type === 'ed' || s.type === 'mixed-ed');
  if (!hasOutroSeg && options?.hasNextEpisode && t >= dur - 95 && t < dur - 3) {
    return {
      id: 'smart-ed',
      type: 'ed',
      label: 'Skip Outro',
      startTime: dur - 95,
      endTime: dur,
      source: 'smart',
    };
  }

  return null;
}

export function clearSkipSegmentsCacheForTest(): void {
  aniSkipCache.clear();
}
