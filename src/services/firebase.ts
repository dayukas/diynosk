import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, type User } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ContinueProgressEntry,
  CustomUserList,
  MediaItem,
  PersonalRatingsMap,
} from '../types/media';
import { sanitizeCustomLists, sanitizePersonalRatings, type EpisodeWatchMap } from './storage';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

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

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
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
