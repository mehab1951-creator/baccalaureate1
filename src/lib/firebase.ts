import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AuthUser } from '../types';

const app = initializeApp(firebaseConfig);

function createFirestoreDb() {
  try {
    return initializeFirestore(
      app,
      { experimentalForceLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreDb();
export const auth = getAuth(app);
export const storage = getStorage(app);
export const googleAuthProvider = new GoogleAuthProvider();

export const AUTH_SESSION_STORAGE_KEY = 'auth_session';
export const CLOUD_READ_OK_EVENT = 'bakaloria:cloud-read-ok';
export const DATA_CHANGED_EVENT = 'bakaloria:data-changed';
const QUOTA_BLOCKED_SESSION_KEY = 'bakaloria_cloud_quota_blocked_until';

export interface StoredAuthSession {
  token: string;
  user: AuthUser;
}

export function loadAuthSession(): StoredAuthSession | null {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuthSession>;
    if (
      parsed &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 10 &&
      parsed.user &&
      typeof parsed.user.id === 'number' &&
      typeof parsed.user.phone === 'string'
    ) {
      return { token: parsed.token, user: parsed.user };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAuthSession(token: string, user: AuthUser): void {
  try {
    localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({ token, user }));
  } catch {
    // Ignore storage quota issues
  }
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function notifyPlatformDataChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT));
  }
}

/**
 * Pure Cloud-Direct Browser Storage Hygiene:
 * Purges any non-session data caches from localStorage/IndexedDB so only tiny `auth_session` remains locally.
 */
export function purgeHeavyBrowserStorage(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || key === AUTH_SESSION_STORAGE_KEY) continue;
      keysToRemove.push(key);
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore localStorage access restrictions
  }

  try {
    if (
      typeof indexedDB !== 'undefined' &&
      typeof (indexedDB as { databases?: () => Promise<Array<{ name?: string }>> }).databases ===
        'function'
    ) {
      void (indexedDB as { databases: () => Promise<Array<{ name?: string }>> })
        .databases()
        .then((dbs) => {
          for (const entry of dbs) {
            const name = entry?.name || '';
            if (!name) continue;
            // Keep Firebase SDK auth/internal DBs; delete any legacy app caches
            if (
              name.startsWith('firebase') ||
              name.startsWith('firestore') ||
              name.startsWith('fcm')
            ) {
              continue;
            }
            try {
              indexedDB.deleteDatabase(name);
            } catch {
              // Ignore
            }
          }
        })
        .catch(() => {
          // Ignore unsupported browser implementations
        });
    }
  } catch {
    // Ignore
  }
}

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
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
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

async function testConnection(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    try {
      sessionStorage.removeItem(QUOTA_BLOCKED_SESSION_KEY);
    } catch {
      // Ignore storage unavailability
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CLOUD_READ_OK_EVENT));
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error ?? '');
    const lower = raw.toLowerCase();

    if (
      lower.includes('quota') ||
      lower.includes('resource-exhausted') ||
      lower.includes('resource_exhausted') ||
      lower.includes('free daily')
    ) {
      try {
        sessionStorage.setItem(
          QUOTA_BLOCKED_SESSION_KEY,
          String(Date.now() + 5 * 60 * 1000)
        );
      } catch {
        // Ignore storage unavailability
      }
      console.warn(
        '[Firebase] Cloud Firestore quota temporarily reached; server operations remain active.'
      );
      return;
    }

    if (lower.includes('the client is offline')) {
      const hasValidConfig =
        Boolean(firebaseConfig.apiKey) &&
        Boolean(firebaseConfig.projectId) &&
        firebaseConfig.projectId !== 'remixed-project-id' &&
        Boolean(firebaseConfig.firestoreDatabaseId);
      if (!hasValidConfig) {
        console.error('Please check your Firebase configuration.');
      } else {
        console.warn(
          '[Firebase] Cloud Firestore backend is temporarily unreachable; server operations continue normally.'
        );
      }
    }
  }
}

void testConnection();
