export type MediaKind = 'Film' | 'Series' | 'Anime';
export type MediaSource = 'TMDB' | 'AniList' | 'Jikan' | 'WitAnime' | '';
export type PlayerSourceId =
  | 'arabic'
  | 'vidrift'
  | 'vidlink'
  | 'vidfast'
  | 'vidzee'
  | 'vidsrcsu'
  | 'vidcloud'
  | 'animepahe'
  | 'witanime'
  | 'animeembed'
  | 'megavid'
  | 'vidy'
  | 'vidnest'
  | 'vidprime'
  | 'vidrock'
  | 'vidcore'
  | 'cinesrc'
  | 'twoembed'
  | 'vidsrc'
  | 'direct';
export type LibraryTab = 'watching' | 'later' | 'favorites' | 'history';
export type SortMode = 'trending' | 'rating' | 'newest' | 'az' | 'relevance';
export type ExplicitMode = 'All' | 'Explicit' | 'Ecchi' | 'Hentai' | 'Adult';
export type AnimeAudioTrack = 'sub' | 'dub';

export type OriginStudioHubId =
  | 'kdrama'
  | 'ghibli'
  | 'mappa'
  | 'hbo'
  | 'a24'
  | 'turkish'
  | 'arabic'
  | 'netflix';

export type PersonalReaction = 'love' | 'like' | 'dislike';
export type PersonalRatingsMap = Record<string, PersonalReaction>;

export interface CustomUserList {
  id: string;
  name: string;
  items: string[];
  createdAt: number;
  updatedAt: number;
}

export interface MediaItem {
  id: string | number;
  apiId?: string;
  anilistId?: string | number;
  malId?: string | number;
  witanimeSlug?: string;
  witanimeUrl?: string;
  title: string;
  altTitles?: string[];
  kind: MediaKind;
  source: MediaSource;
  format?: string;
  isAdult?: boolean;
  year: string;
  rating: string;
  overview: string;
  poster: string;
  backdrop: string;
  genres: string[];
  originLanguage?: string;
  episodes?: number;
  trendRank?: number;
  searchOrder?: number;
  spotlightLabel?: string;
  statusCue?: string;
  nextEpisodeNumber?: number;
  nextAiringAt?: number;
}

export interface AiringScheduleEntry {
  id: number;
  episode: number;
  airingAt: number;
  media: MediaItem;
}

export interface ContinueProgressEntry {
  title: string;
  kind: MediaKind;
  source: MediaSource;
  id: string;
  apiId: string;
  anilistId: string;
  malId: string;
  witanimeSlug?: string;
  witanimeUrl?: string;
  format: string;
  year: string;
  rating: string;
  overview: string;
  poster: string;
  backdrop?: string;
  episodes: number;
  genres?: string[];
  originLanguage?: string;
  season: number;
  episode: number;
  provider: PlayerSourceId | '';
  watchedSeconds: number;
  durationSeconds: number;
  updatedAt: number;
}

export interface TMDBSeason {
  season_number: number;
  name: string;
  air_date: string;
  episode_count?: number;
}

export interface TMDBEpisode {
  episode_number: number;
  name: string;
  air_date: string;
  overview?: string;
  still_path?: string | null;
}

export interface DetailCastMember {
  id?: string | number;
  kind?: 'tmdb_person' | 'anilist_character';
  name: string;
  character: string;
  image: string;
}

export interface PersonFilmography {
  id: string | number;
  kind: 'tmdb_person' | 'anilist_character';
  name: string;
  role: string;
  image: string;
  biography: string;
  knownFor: string;
  credits: MediaItem[];
}

export interface FranchisePart {
  item: MediaItem;
  relationLabel?: string;
}

export interface DetailExtras {
  trailerKey: string;
  cast: DetailCastMember[];
  recommendations: MediaItem[];
  franchiseTitle?: string;
  franchiseParts?: FranchisePart[];
}

export interface CurrentPlayerTitle {
  title: string;
  altTitles?: string[];
  kind: MediaKind;
  source: MediaSource;
  sourceProvider: PlayerSourceId | '';
  watchedSeconds: number;
  durationSeconds: number;
  resumePending: boolean;
  apiId: string;
  anilistId: string;
  malId: string;
  tmdbId?: string;
  tmdbSeason?: number;
  tmdbEpisodeOffset?: number;
  tmdbMediaType?: 'movie' | 'tv';
  witanimeSlug?: string;
  witanimeUrl?: string;
  format: string;
  season: number;
  episode: number;
  year: string;
  rating: string;
  overview: string;
  poster: string;
  backdrop: string;
  episodes: number;
  genres: string[];
  originLanguage?: string;
  preferOffline?: boolean;
}

export type VisitorDeviceType = 'desktop' | 'mobile' | 'tablet' | 'tv';

export interface SiteVisitRecord {
  visitId: string;
  dateKey: string;
  visitorId: string;
  entryPath: string;
  deviceType: VisitorDeviceType;
  signedIn: boolean;
  referrerHost: string;
  createdAtMs: number;
}

export interface SiteEventRecord {
  eventId: string;
  eventType: 'play';
  dateKey: string;
  visitorId: string;
  mediaKind: MediaKind;
  mediaId: string;
  mediaTitle: string;
  provider: string;
  createdAtMs: number;
}

export interface SiteConfigSettings {
  configId: 'settings';
  announcementEnabled: boolean;
  announcementText: string;
  announcementTone: 'info' | 'highlight' | 'alert';
  maintenanceNotice: string;
  defaultFilmServer: PlayerSourceId;
  defaultAnimeServer: PlayerSourceId;
  disabledServers: PlayerSourceId[];
  allowExplicitAnime: boolean;
  enableEpisodeAlerts: boolean;
  enableTvMode: boolean;
  updatedBy: string;
  updatedAtMs?: number;
}

export interface OwnerUserSummary {
  uid: string;
  watchingCount: number;
  laterCount: number;
  favoritesCount: number;
  historyCount: number;
  continueCount: number;
  watchedEpisodesCount: number;
  ratingsCount: number;
  customListsCount: number;
  updatedAtMs: number;
}

export interface OwnerDashboardData {
  totalVisitsAllTime: number;
  totalUsersAllTime: number;
  recentVisits: SiteVisitRecord[];
  recentEvents: SiteEventRecord[];
  userSummaries: OwnerUserSummary[];
  siteConfig: SiteConfigSettings;
  fetchedAtMs: number;
}

