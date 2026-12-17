import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ContinueProgressEntry,
  CustomUserList,
  MediaItem,
  MediaKind,
  OwnerDashboardData,
  OwnerUserSummary,
  PersonalRatingsMap,
  SiteConfigSettings,
  SiteEventRecord,
  SiteVisitRecord,
  VisitorDeviceType,
} from '../types/media';
import {
  DEFAULT_SITE_CONFIG,
  hasDashboardAccess,
  loadCachedSiteConfig,
  sanitizeSiteConfig,
  saveCachedSiteConfig,
  WITANIME_DEFAULT_ENABLED_CUTOFF_MS,
} from './owner';
import { sanitizeCustomLists, sanitizePersonalRatings, type EpisodeWatchMap } from './storage';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export interface CloudLibrarySnapshot {
  watching: string[];
  later: string[];
  favorites: string[];
  history: string[];
  continueProgress: Record<string, ContinueProgressEntry>;
  watchedEpisodes: EpisodeWatchMap;
  titleCache: Record<string, MediaItem>;
  ratings?: PersonalRatingsMap;
  customLists?: CustomUserList[];
}

const sanitizeStringArray = (items: string[], maxItems = 500): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const val = String(raw || '').trim().slice(0, 300);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
};

const stripUndefined = <T,>(obj: T): T => JSON.parse(JSON.stringify(obj)) as T;

export function buildBoundedCloudPayload(snapshot: CloudLibrarySnapshot) {
  const watching = sanitizeStringArray(snapshot.watching, 500);
  const later = sanitizeStringArray(snapshot.later, 500);
  const favorites = sanitizeStringArray(snapshot.favorites, 500);
  const history = sanitizeStringArray(snapshot.history.slice(-500), 500);

  const continueProgress: Record<string, ContinueProgressEntry> = {};
  for (const [k, v] of Object.entries(snapshot.continueProgress || {})
    .sort(([, a], [, b]) => Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0))
    .slice(0, 200)) {
    if (k && v) continueProgress[k.slice(0, 300)] = stripUndefined(v);
  }

  const watchedEpisodes: EpisodeWatchMap = {};
  for (const [k, v] of Object.entries(snapshot.watchedEpisodes || {}).slice(0, 300)) {
    if (k && v && typeof v === 'object') watchedEpisodes[k.slice(0, 300)] = stripUndefined(v);
  }

  const ratings = sanitizePersonalRatings(snapshot.ratings || {});
  const customLists = sanitizeCustomLists(snapshot.customLists || []).map((list) => ({
    id: list.id,
    name: list.name,
    items: list.items,
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
  }));

  // Prioritize titles referenced in active lists, custom lists & continueWatching so titleCache stays bounded <= 500
  const priorityTitles = new Set<string>([
    ...watching,
    ...later,
    ...favorites,
    ...customLists.flatMap((list) => list.items),
    ...Object.keys(continueProgress),
    ...history.slice(-150),
  ]);
  const titleCache: Record<string, MediaItem> = {};
  for (const titleKey of priorityTitles) {
    const item = snapshot.titleCache?.[titleKey];
    if (item && Object.keys(titleCache).length < 500) {
      titleCache[titleKey.slice(0, 300)] = stripUndefined(item);
    }
  }

  return {
    watching,
    later,
    favorites,
    history,
    continueProgress,
    watchedEpisodes,
    titleCache,
    ratings,
    customLists,
  };
}

export function mergeCloudAndLocalLibrary(
  localData: CloudLibrarySnapshot,
  remoteData: CloudLibrarySnapshot
): CloudLibrarySnapshot {
  const mergeLists = (a: string[], b: string[]) => sanitizeStringArray([...a, ...b], 500);

  const continueProgress: Record<string, ContinueProgressEntry> = { ...localData.continueProgress };
  for (const [key, remoteEntry] of Object.entries(remoteData.continueProgress || {})) {
    const localEntry = continueProgress[key];
    if (!localEntry || Number(remoteEntry.updatedAt || 0) >= Number(localEntry.updatedAt || 0)) {
      continueProgress[key] = remoteEntry;
    }
  }

  const watchedEpisodes: EpisodeWatchMap = { ...localData.watchedEpisodes };
  for (const [identity, eps] of Object.entries(remoteData.watchedEpisodes || {})) {
    watchedEpisodes[identity] = { ...(watchedEpisodes[identity] || {}), ...eps };
  }

  const titleCache: Record<string, MediaItem> = {
    ...localData.titleCache,
    ...remoteData.titleCache,
  };

  const ratings: PersonalRatingsMap = {
    ...sanitizePersonalRatings(localData.ratings || {}),
    ...sanitizePersonalRatings(remoteData.ratings || {}),
  };

  const mergedCustomMap = new Map<string, CustomUserList>();
  for (const list of sanitizeCustomLists(localData.customLists || [])) {
    mergedCustomMap.set(list.id, list);
  }
  for (const remoteList of sanitizeCustomLists(remoteData.customLists || [])) {
    const existingList = mergedCustomMap.get(remoteList.id);
    if (!existingList) {
      mergedCustomMap.set(remoteList.id, remoteList);
    } else {
      const newer = remoteList.updatedAt >= existingList.updatedAt ? remoteList : existingList;
      mergedCustomMap.set(remoteList.id, {
        ...newer,
        items: sanitizeStringArray([...existingList.items, ...remoteList.items], 250),
      });
    }
  }

  return {
    watching: mergeLists(localData.watching, remoteData.watching),
    later: mergeLists(localData.later, remoteData.later),
    favorites: mergeLists(localData.favorites, remoteData.favorites),
    history: mergeLists(localData.history, remoteData.history),
    continueProgress,
    watchedEpisodes,
    titleCache,
    ratings,
    customLists: sanitizeCustomLists([...mergedCustomMap.values()]),
  };
}

const TV_WEBVIEW_UA_RE = /\b(DIYNOSK-TV|Android TV|GoogleTV|SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|AFT[A-Z0-9]*|FireTV|TV Bro|BrowseHere)\b/i;
const PENDING_REDIRECT_SIGNIN_KEY = 'diynosk-pending-google-redirect-v1';

export function shouldPreferRedirectSignIn(): boolean {
  if (typeof navigator === 'undefined') return false;
  return TV_WEBVIEW_UA_RE.test(navigator.userAgent || '');
}

export async function signInWithGoogle(): Promise<User | null> {
  if (shouldPreferRedirectSignIn()) {
    try {
      sessionStorage.setItem(PENDING_REDIRECT_SIGNIN_KEY, '1');
    } catch {
      // ignore storage failure
    }
    await signInWithRedirect(auth, googleProvider);
    return null;
  }

  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  } catch (err: unknown) {
    const code = typeof err === 'object' && err !== null ? String((err as { code?: unknown }).code || '') : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/web-storage-unsupported'
    ) {
      try {
        sessionStorage.setItem(PENDING_REDIRECT_SIGNIN_KEY, '1');
      } catch {
        // ignore storage failure
      }
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

export async function completeGoogleRedirectSignIn(): Promise<User | null> {
  let hadPending = false;
  try {
    hadPending = sessionStorage.getItem(PENDING_REDIRECT_SIGNIN_KEY) === '1';
  } catch {
    hadPending = false;
  }
  const res = await getRedirectResult(auth);
  if (hadPending) {
    try {
      sessionStorage.removeItem(PENDING_REDIRECT_SIGNIN_KEY);
    } catch {
      // ignore storage failure
    }
  }
  return res?.user || null;
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export function observeAuth(cb: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, cb);
}

export function subscribeUserLibrary(
  uid: string,
  onData: (remote: CloudLibrarySnapshot | null) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `users/${uid}`;
  const docRef = doc(db, 'users', uid);
  return onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data() as Record<string, any>;
      onData({
        watching: Array.isArray(data.watching) ? data.watching : [],
        later: Array.isArray(data.later) ? data.later : [],
        favorites: Array.isArray(data.favorites) ? data.favorites : [],
        history: Array.isArray(data.history) ? data.history : [],
        continueProgress:
          data.continueProgress && typeof data.continueProgress === 'object' ? data.continueProgress : {},
        watchedEpisodes:
          data.watchedEpisodes && typeof data.watchedEpisodes === 'object' ? data.watchedEpisodes : {},
        titleCache: data.titleCache && typeof data.titleCache === 'object' ? data.titleCache : {},
        ratings: sanitizePersonalRatings(data.ratings || {}),
        customLists: sanitizeCustomLists(data.customLists || []),
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveUserLibraryToCloud(
  uid: string,
  snapshot: CloudLibrarySnapshot,
  existsInCloud: boolean
): Promise<void> {
  const path = `users/${uid}`;
  const docRef = doc(db, 'users', uid);
  const bounded = buildBoundedCloudPayload(snapshot);
  try {
    if (!existsInCloud) {
      await setDoc(docRef, {
        ownerId: uid,
        ...bounded,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        ...bounded,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsInCloud ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

// ---------- Visitor Telemetry, Live Site Config & Owner Console ----------

const VISITOR_ID_KEY = 'diynosk-visitor-id-v1';
const SESSION_VISIT_LOGGED_KEY = 'diynosk-session-visit-logged-v1';
const SESSION_PLAY_EVENTS_KEY = 'diynosk-session-play-events-v1';

function randomToken(len = 10): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function getUtcDateKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

export function getOrCreateVisitorId(): string {
  try {
    const existingId = localStorage.getItem(VISITOR_ID_KEY);
    if (existingId && /^[a-zA-Z0-9_-]{8,64}$/.test(existingId)) {
      return existingId;
    }
    const created = `vis_${Date.now().toString(36)}_${randomToken(8)}`;
    localStorage.setItem(VISITOR_ID_KEY, created);
    return created;
  } catch {
    return `vis_${Date.now().toString(36)}_${randomToken(8)}`;
  }
}

export async function recordSiteVisit(
  entryPath: string,
  deviceType: VisitorDeviceType,
  signedIn: boolean
): Promise<void> {
  try {
    if (sessionStorage.getItem(SESSION_VISIT_LOGGED_KEY) === '1') return;
    sessionStorage.setItem(SESSION_VISIT_LOGGED_KEY, '1');
  } catch {
    // proceed best-effort if sessionStorage is restricted
  }

  const dateKey = getUtcDateKey();
  const visitId = `v_${dateKey.replace(/-/g, '')}_${Date.now().toString(36)}_${randomToken(6)}`;
  const visitorId = getOrCreateVisitorId().slice(0, 64);
  const cleanPath = (String(entryPath || '/').split('?')[0] || '/').slice(0, 160) || '/';

  let referrerHost = '';
  try {
    if (typeof document !== 'undefined' && document.referrer) {
      const refUrl = new URL(document.referrer);
      if (refUrl.hostname && refUrl.hostname !== window.location.hostname) {
        referrerHost = refUrl.hostname.slice(0, 120);
      }
    }
  } catch {
    referrerHost = '';
  }

  const path = `site_visits/${visitId}`;
  try {
    await setDoc(doc(db, 'site_visits', visitId), {
      visitId,
      dateKey,
      visitorId,
      entryPath: cleanPath,
      deviceType,
      signedIn: Boolean(signedIn),
      referrerHost,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Telemetry is silent to visitors
    }
  }
}

export async function recordPlayEvent(
  mediaKind: MediaKind,
  mediaId: string,
  mediaTitle: string,
  provider: string
): Promise<void> {
  const cleanKind: MediaKind =
    mediaKind === 'Film' || mediaKind === 'Series' || mediaKind === 'Anime' ? mediaKind : 'Film';
  const cleanId = String(mediaId || mediaTitle || 'unknown').trim().slice(0, 64) || 'unknown';
  const cleanTitle = String(mediaTitle || 'Untitled').trim().slice(0, 160) || 'Untitled';
  const cleanProvider = String(provider || '').trim().slice(0, 32);
  const dedupeKey = `${cleanKind}:${cleanId}:${cleanProvider || 'default'}`;

  try {
    const raw = sessionStorage.getItem(SESSION_PLAY_EVENTS_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (list.includes(dedupeKey) || list.length >= 12) return;
    sessionStorage.setItem(SESSION_PLAY_EVENTS_KEY, JSON.stringify([...list, dedupeKey]));
  } catch {
    // best-effort session throttle
  }

  const dateKey = getUtcDateKey();
  const eventId = `e_${dateKey.replace(/-/g, '')}_${Date.now().toString(36)}_${randomToken(6)}`;
  const visitorId = getOrCreateVisitorId().slice(0, 64);
  const path = `site_events/${eventId}`;

  try {
    await setDoc(doc(db, 'site_events', eventId), {
      eventId,
      eventType: 'play',
      dateKey,
      visitorId,
      mediaKind: cleanKind,
      mediaId: cleanId,
      mediaTitle: cleanTitle,
      provider: cleanProvider,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      // Telemetry is silent to visitors
    }
  }
}

export async function fetchPublicSiteConfig(forceRefresh = false): Promise<SiteConfigSettings> {
  if (!forceRefresh) {
    const cached = loadCachedSiteConfig();
    if (cached) return cached;
  }

  const path = 'site_config/settings';
  try {
    const snap = await getDoc(doc(db, 'site_config', 'settings'));
    if (!snap.exists()) {
      saveCachedSiteConfig(DEFAULT_SITE_CONFIG);
      return DEFAULT_SITE_CONFIG;
    }
    const raw = snap.data() as Record<string, any>;
    const sanitized = sanitizeSiteConfig({
      ...raw,
      updatedAtMs: timestampToMs(raw.updatedAt),
    });
    saveCachedSiteConfig(sanitized);
    return sanitized;
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.GET, path);
    } catch {
      return DEFAULT_SITE_CONFIG;
    }
  }
}

export async function fetchOwnerDashboardData(): Promise<OwnerDashboardData> {
  if (!hasDashboardAccess(auth.currentUser)) {
    throw new Error('Owner verification required.');
  }

  const visitsCol = collection(db, 'site_visits');
  const eventsCol = collection(db, 'site_events');
  const usersCol = collection(db, 'users');

  let totalVisitsAllTime = 0;
  let totalUsersAllTime = 0;

  try {
    const [visitsCountSnap, usersCountSnap] = await Promise.all([
      getCountFromServer(visitsCol),
      getCountFromServer(usersCol),
    ]);
    totalVisitsAllTime = visitsCountSnap.data().count;
    totalUsersAllTime = usersCountSnap.data().count;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'site_visits|users');
  }

  let recentVisits: SiteVisitRecord[] = [];
  try {
    const visitsSnap = await getDocs(query(visitsCol, orderBy('createdAt', 'desc'), limit(300)));
    recentVisits = visitsSnap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        visitId: String(data.visitId || d.id),
        dateKey: String(data.dateKey || ''),
        visitorId: String(data.visitorId || ''),
        entryPath: String(data.entryPath || '/'),
        deviceType:
          data.deviceType === 'mobile' || data.deviceType === 'tablet' || data.deviceType === 'tv'
            ? data.deviceType
            : 'desktop',
        signedIn: Boolean(data.signedIn),
        referrerHost: String(data.referrerHost || ''),
        createdAtMs: timestampToMs(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'site_visits');
  }

  let recentEvents: SiteEventRecord[] = [];
  try {
    const eventsSnap = await getDocs(query(eventsCol, orderBy('createdAt', 'desc'), limit(200)));
    recentEvents = eventsSnap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      return {
        eventId: String(data.eventId || d.id),
        eventType: 'play',
        dateKey: String(data.dateKey || ''),
        visitorId: String(data.visitorId || ''),
        mediaKind:
          data.mediaKind === 'Series' || data.mediaKind === 'Anime' ? data.mediaKind : 'Film',
        mediaId: String(data.mediaId || ''),
        mediaTitle: String(data.mediaTitle || ''),
        provider: String(data.provider || ''),
        createdAtMs: timestampToMs(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'site_events');
  }

  let userSummaries: OwnerUserSummary[] = [];
  try {
    const usersSnap = await getDocs(query(usersCol, orderBy('updatedAt', 'desc'), limit(60)));
    userSummaries = usersSnap.docs.map((d) => {
      const data = d.data() as Record<string, any>;
      const watchedEpisodesObj =
        data.watchedEpisodes && typeof data.watchedEpisodes === 'object' ? data.watchedEpisodes : {};
      let watchedEpisodesCount = 0;
      for (const eps of Object.values(watchedEpisodesObj)) {
        if (eps && typeof eps === 'object') {
          watchedEpisodesCount += Object.keys(eps as Record<string, unknown>).length;
        }
      }
      return {
        uid: d.id,
        watchingCount: Array.isArray(data.watching) ? data.watching.length : 0,
        laterCount: Array.isArray(data.later) ? data.later.length : 0,
        favoritesCount: Array.isArray(data.favorites) ? data.favorites.length : 0,
        historyCount: Array.isArray(data.history) ? data.history.length : 0,
        continueCount:
          data.continueProgress && typeof data.continueProgress === 'object'
            ? Object.keys(data.continueProgress).length
            : 0,
        watchedEpisodesCount,
        ratingsCount:
          data.ratings && typeof data.ratings === 'object' ? Object.keys(data.ratings).length : 0,
        customListsCount: Array.isArray(data.customLists) ? data.customLists.length : 0,
        updatedAtMs: timestampToMs(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }

  const siteConfig = await fetchPublicSiteConfig(true);

  return {
    totalVisitsAllTime: Math.max(totalVisitsAllTime, recentVisits.length),
    totalUsersAllTime: Math.max(totalUsersAllTime, userSummaries.length),
    recentVisits,
    recentEvents,
    userSummaries,
    siteConfig,
    fetchedAtMs: Date.now(),
  };
}

export async function saveOwnerSiteConfig(nextConfig: SiteConfigSettings): Promise<SiteConfigSettings> {
  if (!hasDashboardAccess(auth.currentUser) || !auth.currentUser?.email) {
    throw new Error('Owner verification required.');
  }

  const path = 'site_config/settings';
  const docRef = doc(db, 'site_config', 'settings');
  const sanitized = sanitizeSiteConfig({
    ...nextConfig,
    updatedBy: auth.currentUser.email,
    updatedAtMs: Math.max(Date.now(), WITANIME_DEFAULT_ENABLED_CUTOFF_MS + 1),
  });

  const payload = {
    configId: 'settings' as const,
    announcementEnabled: sanitized.announcementEnabled,
    announcementText: sanitized.announcementText,
    announcementTone: sanitized.announcementTone,
    maintenanceNotice: sanitized.maintenanceNotice,
    defaultFilmServer: sanitized.defaultFilmServer,
    defaultAnimeServer: sanitized.defaultAnimeServer,
    disabledServers: sanitized.disabledServers,
    allowExplicitAnime: sanitized.allowExplicitAnime,
    enableEpisodeAlerts: sanitized.enableEpisodeAlerts,
    enableTvMode: sanitized.enableTvMode,
    updatedBy: sanitized.updatedBy,
    updatedAt: serverTimestamp(),
  };

  try {
    const existingSnap = await getDoc(docRef);
    if (!existingSnap.exists()) {
      await setDoc(docRef, payload);
    } else {
      await updateDoc(docRef, payload);
    }
    const saved: SiteConfigSettings = { ...sanitized, updatedAtMs: Date.now() };
    saveCachedSiteConfig(saved);
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteOwnerSiteVisit(visitId: string): Promise<void> {
  if (!hasDashboardAccess(auth.currentUser)) {
    throw new Error('Owner verification required.');
  }
  const cleanId = String(visitId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return;
  const path = `site_visits/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'site_visits', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteOwnerSiteVisits(visitIds: string[]): Promise<number> {
  if (!hasDashboardAccess(auth.currentUser)) {
    throw new Error('Owner verification required.');
  }
  const cleanIds = [...new Set(visitIds.map((id) => String(id || '').trim()).filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)))].slice(0, 100);
  if (cleanIds.length === 0) return 0;

  try {
    const batch = writeBatch(db);
    for (const id of cleanIds) {
      batch.delete(doc(db, 'site_visits', id));
    }
    await batch.commit();
    return cleanIds.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `site_visits batch(${cleanIds.length})`);
  }
}

export async function publishWitAnimeCacheFromResult(
  result: {
    available?: boolean;
    slug?: string;
    episode?: number;
    watchUrl?: string;
    sources?: Array<{
      id?: string;
      label: string;
      url: string;
      quality?: string;
      mediaType?: 'iframe' | 'video';
      referrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
    }>;
    mirrors?: Array<{
      id: string;
      label: string;
      quality: string;
      version: string;
      lang: string;
      url?: string;
      mediaType?: 'iframe' | 'video';
      referrerPolicy?: 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin';
    }>;
    subtitleTracks?: Array<{ label: string; url: string; lang: 'ar' }>;
  },
  track: 'sub' | 'dub' = 'sub',
  titleCandidates: string[] = [],
  format = ''
): Promise<void> {
  if (!hasDashboardAccess(auth.currentUser) || !auth.currentUser?.email) return;
  const updatedBy = auth.currentUser.email.slice(0, 120);
  const { isContaminatedWitStreamData, sanitizeWitCacheWritePayload, sanitizeWitSlugCachePayload } =
    await import('../../server/witanimeCacheStore');

  const safeResult = {
    available: Boolean(result.available),
    slug: String(result.slug || ''),
    episode: Number(result.episode) || 1,
    watchUrl: String(result.watchUrl || ''),
    sources: result.sources || [],
    mirrors: result.mirrors || [],
    downloads: [],
    subtitleTracks: result.subtitleTracks || [],
  };
  if (!safeResult.available || isContaminatedWitStreamData(safeResult)) return;

  const epPayload = sanitizeWitCacheWritePayload(safeResult, track);

  if (epPayload) {
    try {
      await setDoc(doc(db, 'witanime_cache', epPayload.cacheId), {
        ...epPayload,
        updatedBy,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, `witanime_cache/${epPayload.cacheId}`);
      } catch {
        // Best-effort community cache publish; never disrupt playback
      }
    }
  }

  const verifiedSlug = epPayload?.slug || safeResult.slug.trim().toLowerCase();
  const writtenSlugIds = new Set<string>();
  for (const title of titleCandidates.slice(0, 4)) {
    if (writtenSlugIds.size >= 3) break;
    const slugPayload = sanitizeWitSlugCachePayload(title, verifiedSlug, format);
    if (!slugPayload || writtenSlugIds.has(slugPayload.cacheId)) continue;
    writtenSlugIds.add(slugPayload.cacheId);
    try {
      await setDoc(doc(db, 'witanime_cache', slugPayload.cacheId), {
        ...slugPayload,
        updatedBy,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, `witanime_cache/${slugPayload.cacheId}`);
      } catch {
        // Best-effort community cache publish
      }
    }
  }
}

