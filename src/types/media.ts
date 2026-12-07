export type MediaKind = 'Film' | 'Series' | 'Anime';
export type MediaSource = 'TMDB' | 'AniList' | 'Jikan' | '';
export type PlayerSourceId =
  | 'vidrift'
  | 'vidcloud'
  | 'animeembed'
  | 'megavid'
  | 'vidy'
  | 'vidnest'
  | 'vidprime'
  | 'vidrock'
  | 'vidlink'
  | 'vidsrc';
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
  format: string;
  year: string;
  rating: string;
  overview: string;
  poster: string;
  backdrop?: string;
  episodes: number;
  genres?: string[];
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
  kind: MediaKind;
  source: MediaSource;
  sourceProvider: PlayerSourceId | '';
  watchedSeconds: number;
  durationSeconds: number;
  resumePending: boolean;
  apiId: string;
  anilistId: string;
  malId: string;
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
}
