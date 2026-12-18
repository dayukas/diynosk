import type { AnimeAudioTrack, CurrentPlayerTitle, PlayerSourceId } from '../types/media';

export interface PlayerSourceInfo {
  label: string;
  url: string;
  reason?: string;
  subtitleCapability?: 'manual';
  subtitleMode?: 'arabic_auto' | 'manual_cc';
  supportsDubToggle?: boolean;
  mediaType?: 'iframe' | 'video';
  referrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
}

export interface PlayerSourceOptions {
  arabicSubUrl?: string;
  witanimeEmbedUrl?: string;
  witanimeError?: string;
  witanimeMediaType?: 'iframe' | 'video';
  witanimeReferrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
  arabicEmbedUrl?: string;
  arabicError?: string;
  arabicMediaType?: 'iframe' | 'video';
  arabicReferrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
}

export const PLAYER_SOURCE_ORDER: readonly PlayerSourceId[] = [
  'witanime',
  'arabic',
  'vidy',
  'vidrift',
  'vidlink',
  'vidsrcsu',
  'vidcore',
  'cinesrc',
  'vidfast',
  'vidnest',
  'vidcloud',
  'animepahe',
  'vidrock',
  'twoembed',
  'vidsrc',
  'vidzee',
  'vidprime',
];

export type AnimeTitleContext = {
  kind?: CurrentPlayerTitle['kind'];
  source?: CurrentPlayerTitle['source'];
  genres?: string[];
  originLanguage?: string;
  anilistId?: string | number;
  witanimeSlug?: string;
};

const FOREIGN_ARABIC_SLUG_PREFIX_RE = /^(?:a4u|risto|myseed|aflaam|cimaclub)--/;

export function isForeignArabicSlug(slug?: string | null): boolean {
  return FOREIGN_ARABIC_SLUG_PREFIX_RE.test(String(slug || '').trim().toLowerCase());
}

export function isAnimeCompatibleTitle(title?: AnimeTitleContext | null): boolean {
  if (!title) return false;
  if (title.kind === 'Anime') return true;
  if (Boolean(title.anilistId) || Boolean(title.witanimeSlug)) return true;
  if (title.source === 'TMDB') {
    const originLang = String(title.originLanguage || '').trim().toLowerCase();
    const genres = Array.isArray(title.genres)
      ? title.genres.map((g) => String(g || '').trim().toLowerCase()).filter(Boolean)
      : [];
    if (originLang === 'ja') {
      return genres.includes('animation') || genres.length === 0;
    }
    if (!originLang && genres.includes('animation')) {
      return true;
    }
  }
  return false;
}

export function isSourceVisibleForKind(
  src: PlayerSourceId,
  kind: CurrentPlayerTitle['kind'],
  title?: AnimeTitleContext | null
): boolean {
  const filmSeriesOnly =
    src === 'vidfast' ||
    src === 'vidzee' ||
    src === 'vidrock' ||
    src === 'vidprime' ||
    src === 'twoembed';
  const animeOnly =
    src === 'vidcloud' ||
    src === 'animepahe' ||
    src === 'witanime' ||
    src === 'animeembed' ||
    src === 'megavid';
  if (filmSeriesOnly && !['Film', 'Series'].includes(kind)) return false;
  if (src === 'witanime') {
    return kind === 'Anime' || isAnimeCompatibleTitle(title);
  }
  if (animeOnly && kind !== 'Anime') return false;
  return true;
}

export function getOrderedSourcesForKind(
  kind: CurrentPlayerTitle['kind'],
  disabledServers: readonly PlayerSourceId[] = [],
  title?: AnimeTitleContext | null
): PlayerSourceId[] {
  const disabled = new Set(disabledServers);
  return PLAYER_SOURCE_ORDER.filter(
    (src) => !disabled.has(src) && isSourceVisibleForKind(src, kind, title)
  );
}

export function getFallbackSourceOrderForKind(
  kind: CurrentPlayerTitle['kind'],
  excludeSource?: PlayerSourceId,
  title?: AnimeTitleContext | null
): PlayerSourceId[] {
  return PLAYER_SOURCE_ORDER.filter(
    (src) => src !== excludeSource && isSourceVisibleForKind(src, kind, title)
  );
}

export function shouldAutoFallbackWitAnimeBlock(
  res: { available?: boolean; statusCode?: number; reason?: string; blockedByAntiBot?: boolean } | null | undefined,
  opts?: { retried?: boolean }
): boolean {
  if (!res || res.available) return false;
  if (res.statusCode === 403 || res.statusCode === 401) return true;
  if (typeof res.reason === 'string' && /\bHTTP\s+(?:401|403)\b/i.test(res.reason)) return true;
  if (opts?.retried && (res.statusCode === 429 || res.blockedByAntiBot)) return true;
  return false;
}

export function isAsyncAnimeServerForKind(
  src: PlayerSourceId,
  kind: CurrentPlayerTitle['kind'],
  title?: AnimeTitleContext | null
): boolean {
  return src === 'arabic' || (src === 'witanime' && (kind === 'Anime' || isAnimeCompatibleTitle(title)));
}

export function getNextPlayableFallbackSource(
  kind: CurrentPlayerTitle['kind'],
  excludeSource: PlayerSourceId,
  disabledServers: readonly PlayerSourceId[],
  currentTitle: CurrentPlayerTitle,
  audioTrack: AnimeAudioTrack = 'sub',
  options?: PlayerSourceOptions
): { id: PlayerSourceId; info: PlayerSourceInfo } | null {
  const disabled = new Set(disabledServers);
  const candidates = PLAYER_SOURCE_ORDER.filter(
    (src) =>
      src !== excludeSource &&
      !disabled.has(src) &&
      isSourceVisibleForKind(src, kind, currentTitle)
  );
  for (const id of candidates) {
    const info = getPlayerSourceInfo(id, currentTitle, audioTrack, options);
    if (info.url || isAsyncAnimeServerForKind(id, kind, currentTitle)) {
      return { id, info };
    }
  }
  return null;
}

export function getPlayerSourceInfo(
  provider: PlayerSourceId,
  currentTitle: CurrentPlayerTitle,
  audioTrack: AnimeAudioTrack = 'sub',
  options?: PlayerSourceOptions
): PlayerSourceInfo {
  const track = audioTrack === 'dub' ? 'dub' : 'sub';
  const numeric = (value?: string) => /^\d+$/.test(String(value || ''));
  const episode = String(Math.max(1, Number(currentTitle.episode) || 1));
  const season = String(Math.max(1, Number(currentTitle.season) || 1));
  const apiId = String(currentTitle.apiId || '');
  const resumeSeconds = Math.floor(Number(currentTitle.watchedSeconds) || 0);
  const resumeParam = resumeSeconds > 0 ? `?startAt=${resumeSeconds}` : '';
  const arabicSubUrl = String(options?.arabicSubUrl || '').trim();

  if (provider === 'vidrift') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidRift',
            url: `https://embed.vidrift.net/embed/movie/${apiId}?exit=1&autoplay=0&brand=DIYNOSK&brandColor=E11D48&sub=ar`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidRift', url: '', reason: 'This title has no TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidRift',
            url: `https://embed.vidrift.net/embed/tv/${apiId}/${season}/${episode}?exit=1&autoplay=0&brand=DIYNOSK&brandColor=E11D48&sub=ar`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidRift', url: '', reason: 'This title has no TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const id = String(currentTitle.anilistId || '');
      return numeric(id)
        ? {
            label: 'VidRift',
            url: `https://embed.vidrift.net/embed/anilist/${id}${currentTitle.format === 'MOVIE' ? '' : `/${episode}`}?exit=1&autoplay=0&brand=DIYNOSK&brandColor=E11D48&sub=ar`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidRift', url: '', reason: 'This anime has no AniList ID.' };
    }
  }

  if (provider === 'vidlink') {
    const params = new URLSearchParams({
      player: 'jw',
      primaryColor: 'E11D48',
      secondaryColor: '121216',
      iconColor: 'F4F1F0',
      title: 'true',
      poster: 'true',
      autoplay: 'false',
    });
    if (resumeSeconds > 0) params.set('startAt', String(resumeSeconds));
    if (arabicSubUrl) {
      params.set('sub_file', arabicSubUrl);
      params.set('sub_label', 'العربية');
    }
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidLink',
            url: `https://vidlink.pro/movie/${apiId}?${params}`,
            ...(arabicSubUrl ? { subtitleMode: 'arabic_auto' as const } : {}),
          }
        : { label: 'VidLink', url: '', reason: 'VidLink requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      params.set('nextbutton', 'true');
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidLink',
            url: `https://vidlink.pro/tv/${apiId}/${season}/${episode}?${params}`,
            ...(arabicSubUrl ? { subtitleMode: 'arabic_auto' as const } : {}),
          }
        : { label: 'VidLink', url: '', reason: 'VidLink requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const tmdbId = String(currentTitle.tmdbId || '').trim();
      if (!numeric(tmdbId)) {
        return {
          label: 'VidLink',
          url: '',
          reason: 'Matching TMDB entry for VidLink…',
          ...(arabicSubUrl ? { subtitleMode: 'arabic_auto' as const } : {}),
        };
      }
      const isTmdbMovie =
        currentTitle.tmdbMediaType === 'movie' || currentTitle.format === 'MOVIE';
      if (isTmdbMovie) {
        return {
          label: 'VidLink',
          url: `https://vidlink.pro/movie/${tmdbId}?${params}`,
          ...(arabicSubUrl ? { subtitleMode: 'arabic_auto' as const } : {}),
        };
      }
      const mappedSeason = String(Math.max(1, Number(currentTitle.tmdbSeason) || 1));
      const mappedEp = String(
        Math.max(1, Number(episode) + (Number(currentTitle.tmdbEpisodeOffset) || 0))
      );
      params.set('nextbutton', 'true');
      return {
        label: 'VidLink',
        url: `https://vidlink.pro/tv/${tmdbId}/${mappedSeason}/${mappedEp}?${params}`,
        ...(arabicSubUrl ? { subtitleMode: 'arabic_auto' as const } : {}),
      };
    }
  }

  if (provider === 'vidfast') {
    const params = new URLSearchParams({
      theme: 'E11D48',
      autoPlay: 'false',
      sub: 'ar',
    });
    if (resumeSeconds > 0) params.set('startAt', String(resumeSeconds));
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidFast',
            url: `https://vidfast.pro/movie/${apiId}?${params}`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidFast', url: '', reason: 'VidFast requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      params.set('nextButton', 'true');
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidFast',
            url: `https://vidfast.pro/tv/${apiId}/${season}/${episode}?${params}`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidFast', url: '', reason: 'VidFast requires a TMDB series ID.' };
    }
    return { label: 'VidFast', url: '', reason: 'VidFast is available for films and series only.' };
  }

  if (provider === 'vidsrcsu') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidSrc.su',
            url: `https://vidsrc.su/embed/movie/${apiId}?sub=ar`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidSrc.su', url: '', reason: 'VidSrc.su requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidSrc.su',
            url: `https://vidsrc.su/embed/tv/${apiId}/${season}/${episode}?sub=ar`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidSrc.su', url: '', reason: 'VidSrc.su requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const tmdbId = String(currentTitle.tmdbId || '').trim();
      if (!numeric(tmdbId)) {
        return {
          label: 'VidSrc.su',
          url: '',
          reason: 'Matching TMDB entry for VidSrc.su…',
          subtitleMode: 'arabic_auto',
        };
      }
      const isTmdbMovie =
        currentTitle.tmdbMediaType === 'movie' || currentTitle.format === 'MOVIE';
      if (isTmdbMovie) {
        return {
          label: 'VidSrc.su',
          url: `https://vidsrc.su/embed/movie/${tmdbId}?sub=ar`,
          subtitleMode: 'arabic_auto',
        };
      }
      const mappedSeason = String(Math.max(1, Number(currentTitle.tmdbSeason) || 1));
      const mappedEp = String(
        Math.max(1, Number(episode) + (Number(currentTitle.tmdbEpisodeOffset) || 0))
      );
      return {
        label: 'VidSrc.su',
        url: `https://vidsrc.su/embed/tv/${tmdbId}/${mappedSeason}/${mappedEp}?sub=ar`,
        subtitleMode: 'arabic_auto',
      };
    }
  }

  if (provider === 'vidzee') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidZee',
            url: `https://player.vidzee.wtf/embed/movie/${apiId}`,
            subtitleCapability: 'manual',
          }
        : { label: 'VidZee', url: '', reason: 'VidZee requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidZee',
            url: `https://player.vidzee.wtf/embed/tv/${apiId}/${season}/${episode}`,
            subtitleCapability: 'manual',
          }
        : { label: 'VidZee', url: '', reason: 'VidZee requires a TMDB series ID.' };
    }
    return { label: 'VidZee', url: '', reason: 'VidZee is available for films and series only.' };
  }

  if (provider === 'vidy') {
    const params = new URLSearchParams({ color: 'E11D48', autoplay: 'false' });
    if (resumeSeconds > 0) params.set('progress', String(resumeSeconds));
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'Vidy',
            url: `https://www.vidy.st/movie/${apiId}?${params}`,
          }
        : { label: 'Vidy', url: '', reason: 'Vidy requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      params.set('nextEpisode', 'true');
      params.set('episodeSelector', 'true');
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'Vidy',
            url: `https://www.vidy.st/tv/${apiId}/${season}/${episode}?${params}`,
          }
        : { label: 'Vidy', url: '', reason: 'Vidy requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const id = String(currentTitle.anilistId || '');
      const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
      if (currentTitle.format !== 'MOVIE') {
        params.set('nextEpisode', 'true');
        params.set('episodeSelector', 'true');
      }
      return numeric(id)
        ? {
            label: 'Vidy',
            url: `https://www.vidy.st/anime/${id}/${ep}?${params}`,
          }
        : { label: 'Vidy', url: '', reason: 'This anime has no AniList ID.' };
    }
  }

  if (provider === 'vidnest') {
    const resumeQuery = resumeSeconds > 0 ? `?startAt=${resumeSeconds}` : '';
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidNest',
            url: `https://vidnest.fun/movie/${apiId}${resumeQuery}`,
          }
        : { label: 'VidNest', url: '', reason: 'VidNest requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidNest',
            url: `https://vidnest.fun/tv/${apiId}/${season}/${episode}${resumeQuery}`,
          }
        : { label: 'VidNest', url: '', reason: 'VidNest requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const id = String(currentTitle.anilistId || '');
      const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
      return numeric(id)
        ? {
            label: 'VidNest',
            url: `https://vidnest.fun/anime/${id}/${ep}/${track}${resumeQuery}`,
            supportsDubToggle: true,
          }
        : { label: 'VidNest', url: '', reason: 'This anime has no AniList ID.' };
    }
  }

  if (provider === 'animepahe') {
    if (currentTitle.kind !== 'Anime') {
      return { label: 'AnimePahe', url: '', reason: 'AnimePahe is available for anime only.' };
    }
    const id = String(currentTitle.anilistId || '');
    if (!numeric(id)) {
      return { label: 'AnimePahe', url: '', reason: 'This anime has no AniList ID.' };
    }
    const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
    const resumeQuery = resumeSeconds > 0 ? `?startAt=${resumeSeconds}` : '';
    return {
      label: 'AnimePahe',
      url: `https://vidnest.fun/animepahe/${id}/${ep}/${track}${resumeQuery}`,
      supportsDubToggle: true,
    };
  }

  if (provider === 'vidprime') {
    const params = new URLSearchParams({ theme: 'E11D48' });
    if (resumeSeconds > 0) params.set('t', String(resumeSeconds));
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidPrime',
            url: `https://vidprime.top/movie/${apiId}?${params}`,
          }
        : { label: 'VidPrime', url: '', reason: 'VidPrime requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidPrime',
            url: `https://vidprime.top/tv/${apiId}/${season}/${episode}?${params}`,
          }
        : { label: 'VidPrime', url: '', reason: 'VidPrime requires a TMDB series ID.' };
    }
    return { label: 'VidPrime', url: '', reason: 'VidPrime is available for films and series only.' };
  }

  if (provider === 'vidsrc') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidSrc',
            url: `https://vidsrc.sh/embed/movie/${apiId}${resumeParam}${resumeParam ? '&' : '?'}ds_lang=ar`,
            subtitleMode: 'arabic_auto',
            referrerPolicy: 'origin',
          }
        : { label: 'VidSrc', url: '', reason: 'VidSrc requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidSrc',
            url: `https://vidsrc.sh/embed/tv/${apiId}/${season}/${episode}${resumeParam}${resumeParam ? '&' : '?'}ds_lang=ar`,
            subtitleMode: 'arabic_auto',
            referrerPolicy: 'origin',
          }
        : { label: 'VidSrc', url: '', reason: 'VidSrc requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const tmdbId = String(currentTitle.tmdbId || '').trim();
      if (!numeric(tmdbId)) {
        return {
          label: 'VidSrc',
          url: '',
          reason: 'Matching TMDB entry for VidSrc…',
          subtitleMode: 'arabic_auto',
        };
      }
      const isTmdbMovie =
        currentTitle.tmdbMediaType === 'movie' || currentTitle.format === 'MOVIE';
      if (isTmdbMovie) {
        return {
          label: 'VidSrc',
          url: `https://vidsrc.sh/embed/movie/${tmdbId}${resumeParam}${resumeParam ? '&' : '?'}ds_lang=ar`,
          subtitleMode: 'arabic_auto',
          referrerPolicy: 'origin',
        };
      }
      const mappedSeason = String(Math.max(1, Number(currentTitle.tmdbSeason) || 1));
      const mappedEp = String(
        Math.max(1, Number(episode) + (Number(currentTitle.tmdbEpisodeOffset) || 0))
      );
      return {
        label: 'VidSrc',
        url: `https://vidsrc.sh/embed/tv/${tmdbId}/${mappedSeason}/${mappedEp}${resumeParam}${resumeParam ? '&' : '?'}ds_lang=ar`,
        subtitleMode: 'arabic_auto',
        referrerPolicy: 'origin',
      };
    }
  }

  if (provider === 'vidrock') {
    const params = new URLSearchParams({
      theme: 'E11D48',
      download: 'false',
      lang: 'ar',
    });
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidRock',
            url: `https://vidrock.net/movie/${apiId}?${params}`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidRock', url: '', reason: 'VidRock requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      params.set('nextbutton', 'true');
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidRock',
            url: `https://vidrock.net/tv/${apiId}/${season}/${episode}?${params}`,
            subtitleMode: 'arabic_auto',
          }
        : { label: 'VidRock', url: '', reason: 'VidRock requires a TMDB series ID.' };
    }
    return { label: 'VidRock', url: '', reason: 'VidRock is available for films and series only.' };
  }

  if (provider === 'vidcloud') {
    if (currentTitle.kind !== 'Anime') {
      return { label: 'VidCloud', url: '', reason: 'VidCloud is available for anime only.' };
    }
    const id = String(currentTitle.anilistId || '');
    if (!numeric(id)) {
      return { label: 'VidCloud', url: '', reason: 'This anime has no AniList ID.' };
    }
    const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
    const params = new URLSearchParams({
      track,
      autoPlay: '0',
      autoSkip: '1',
    });
    if (resumeSeconds > 0) params.set('time', String(resumeSeconds));
    return {
      label: 'VidCloud',
      url: `https://vidcloud.sbs/embed/ani/${id}/${ep}?${params}`,
      supportsDubToggle: true,
    };
  }

  if (provider === 'animeembed') {
    if (currentTitle.kind !== 'Anime') {
      return { label: 'AnimeEmbed', url: '', reason: 'AnimeEmbed is available for anime only.' };
    }
    const id = String(currentTitle.anilistId || '');
    if (!numeric(id)) {
      return { label: 'AnimeEmbed', url: '', reason: 'This anime has no AniList ID.' };
    }
    const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
    const params = new URLSearchParams({
      track,
      accent: 'E11D48',
      autoSkip: '1',
      autoplay: '0',
      muted: '0',
    });
    if (resumeSeconds > 0) params.set('start', String(resumeSeconds));
    return {
      label: 'AnimeEmbed',
      url: `https://animeembed.com/embed/ani/${id}/${ep}?${params}`,
      supportsDubToggle: true,
    };
  }

  if (provider === 'megavid') {
    if (currentTitle.kind !== 'Anime') {
      return { label: 'MegaVid', url: '', reason: 'MegaVid is available for anime only.' };
    }
    const id = String(currentTitle.anilistId || '');
    if (!numeric(id)) {
      return { label: 'MegaVid', url: '', reason: 'This anime has no AniList ID.' };
    }
    const ep = currentTitle.format === 'MOVIE' ? '1' : episode;
    const params = new URLSearchParams({
      color: '#E11D48',
      autoplay: 'false',
    });
    return {
      label: 'MegaVid',
      url: `https://megavid.buzz/ani/${id}/${ep}/${track}?${params}`,
      supportsDubToggle: true,
    };
  }

  if (provider === 'witanime') {
    if (!isAnimeCompatibleTitle(currentTitle)) {
      return { label: 'WitAnime', url: '', reason: 'WitAnime is available for anime only.' };
    }
    const embedUrl = String(options?.witanimeEmbedUrl || '').trim();
    if (embedUrl) {
      return {
        label: 'WitAnime',
        url: embedUrl,
        subtitleMode: 'arabic_auto',
        mediaType: options?.witanimeMediaType || 'iframe',
        referrerPolicy: options?.witanimeReferrerPolicy || 'no-referrer',
      };
    }
    return {
      label: 'WitAnime',
      url: '',
      reason: options?.witanimeError || 'Checking WitAnime Arabic stream sources…',
    };
  }

  if (provider === 'vidcore') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidCore',
            url: `https://vidcore.org/embed/movie/${apiId}?theme=E11D48&autoplay=false`,
          }
        : { label: 'VidCore', url: '', reason: 'VidCore requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'VidCore',
            url: `https://vidcore.org/embed/tv/${apiId}/${season}/${episode}?theme=E11D48&autoplay=false`,
          }
        : { label: 'VidCore', url: '', reason: 'VidCore requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const tmdbId = String(currentTitle.tmdbId || '').trim();
      if (!numeric(tmdbId)) {
        return {
          label: 'VidCore',
          url: '',
          reason: 'Matching TMDB entry for VidCore…',
        };
      }
      const isTmdbMovie =
        currentTitle.tmdbMediaType === 'movie' || currentTitle.format === 'MOVIE';
      if (isTmdbMovie) {
        return {
          label: 'VidCore',
          url: `https://vidcore.org/embed/movie/${tmdbId}?theme=E11D48&autoplay=false`,
        };
      }
      const mappedSeason = String(Math.max(1, Number(currentTitle.tmdbSeason) || 1));
      const mappedEp = String(
        Math.max(1, Number(episode) + (Number(currentTitle.tmdbEpisodeOffset) || 0))
      );
      return {
        label: 'VidCore',
        url: `https://vidcore.org/embed/tv/${tmdbId}/${mappedSeason}/${mappedEp}?theme=E11D48&autoplay=false`,
      };
    }
  }

  if (provider === 'cinesrc') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'CineSrc',
            url: `https://cinesrc.st/embed/movie/${apiId}`,
          }
        : { label: 'CineSrc', url: '', reason: 'CineSrc requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: 'CineSrc',
            url: `https://cinesrc.st/embed/tv/${apiId}?s=${season}&e=${episode}`,
          }
        : { label: 'CineSrc', url: '', reason: 'CineSrc requires a TMDB series ID.' };
    }
    if (currentTitle.kind === 'Anime') {
      const tmdbId = String(currentTitle.tmdbId || '').trim();
      if (!numeric(tmdbId)) {
        return {
          label: 'CineSrc',
          url: '',
          reason: 'Matching TMDB entry for CineSrc…',
        };
      }
      const isTmdbMovie =
        currentTitle.tmdbMediaType === 'movie' || currentTitle.format === 'MOVIE';
      if (isTmdbMovie) {
        return {
          label: 'CineSrc',
          url: `https://cinesrc.st/embed/movie/${tmdbId}`,
        };
      }
      const mappedSeason = String(Math.max(1, Number(currentTitle.tmdbSeason) || 1));
      const mappedEp = String(
        Math.max(1, Number(episode) + (Number(currentTitle.tmdbEpisodeOffset) || 0))
      );
      return {
        label: 'CineSrc',
        url: `https://cinesrc.st/embed/tv/${tmdbId}?s=${mappedSeason}&e=${mappedEp}`,
      };
    }
  }

  if (provider === 'twoembed') {
    if (currentTitle.kind === 'Film') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: '2Embed',
            url: `https://www.2embed.cc/embed/${apiId}`,
          }
        : { label: '2Embed', url: '', reason: '2Embed requires a TMDB movie ID.' };
    }
    if (currentTitle.kind === 'Series') {
      return currentTitle.source === 'TMDB' && numeric(apiId)
        ? {
            label: '2Embed',
            url: `https://www.2embed.cc/embedtv/${apiId}&s=${season}&e=${episode}`,
          }
        : { label: '2Embed', url: '', reason: '2Embed requires a TMDB series ID.' };
    }
    return { label: '2Embed', url: '', reason: '2Embed is available for films and series only.' };
  }

  if (provider === 'arabic') {
    const embedUrl = String(options?.arabicEmbedUrl || '').trim();
    if (embedUrl) {
      return {
        label: 'Arabic',
        url: embedUrl,
        subtitleMode: 'arabic_auto',
        mediaType: options?.arabicMediaType || 'iframe',
        referrerPolicy: options?.arabicReferrerPolicy || 'no-referrer',
      };
    }
    return {
      label: 'Arabic',
      url: '',
      subtitleMode: 'arabic_auto',
      reason:
        options?.arabicError ||
        (currentTitle.kind === 'Anime'
          ? 'Loading Arabic anime stream sources…'
          : 'Loading Arabic movie & series stream sources…'),
    };
  }

  return { label: provider, url: '', reason: 'Unknown streaming provider.' };
}
