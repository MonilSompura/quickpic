import { Capacitor } from '@capacitor/core';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  connectFirestoreEmulator,
  persistentLocalCache,
  persistentSingleTabManager,
  memoryLocalCache,
} from 'firebase/firestore';
import {
  initializeAuth,
  getAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  connectAuthEmulator,
  onAuthStateChanged,
} from 'firebase/auth';
import { assertFirebaseEnv, firebaseEnv, firebaseEmulatorConfig } from './config/env';

/**
 * Firebase initialization (Firebase_Bootstrap).
 *
 * Configuration comes exclusively from build-time environment variables via
 * `src/config/env.js`. `assertFirebaseEnv()` throws (naming every missing
 * variable) when the build is misconfigured, so there is no demo mode, no
 * `localStorage` config path, and no runtime config modal. Firebase Storage is
 * intentionally not initialized or imported.
 *
 * When `VITE_FIREBASE_EMULATOR_HOST` is set, Auth and Firestore are pointed at
 * the local emulators instead of the real project. That switch is opt-in and
 * absent from a normal build, so production behaviour is unchanged; it exists so
 * the app and the integration dry-run suite can be exercised end to end without a
 * live Firebase project.
 */
assertFirebaseEnv();

/**
 * Create the Firestore instance with an offline cache.
 *
 * The browser build uses a memory cache. The persistent IndexedDB cache is not
 * used on the web because when the page is hidden or backgrounded the SDK's
 * IndexedDB connection can close mid-transaction ("The database connection is
 * closing"), after which live listeners stop delivering. The native app runs in a
 * single WebView, so it uses the persistent cache with the single-tab manager,
 * which keeps the offline cache without the multi-tab lease machinery.
 *
 * A missing IndexedDB on native is not a failure, so it falls back to a memory
 * cache silently. A synchronous `failed-precondition` means Firestore was already
 * initialised for this app (module re-evaluated, e.g. Vite HMR) and the existing
 * instance is returned. Any other synchronous throw logs once and falls back to
 * a memory cache. Asynchronous IndexedDB failures are handled inside the SDK.
 *
 * @param {import('firebase/app').FirebaseApp} firebaseApp
 * @returns {import('firebase/firestore').Firestore}
 */
export function createFirestore(firebaseApp) {
  const usePersistentCache = Capacitor.isNativePlatform() && typeof indexedDB !== 'undefined';
  try {
    return initializeFirestore(firebaseApp, {
      localCache: usePersistentCache
        ? persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
        : memoryLocalCache(),
    });
  } catch (error) {
    if (error && error.code === 'failed-precondition') return getFirestore(firebaseApp);
    console.warn('[firebase] Persistent cache unavailable, using memory cache:', error);
    return initializeFirestore(firebaseApp, { localCache: memoryLocalCache() });
  }
}

/**
 * Create the Auth instance with durable persistence and no popup/redirect
 * resolver, so the `/__/auth/iframe` is not loaded at startup. Native Google
 * sign-in needs no resolver; the browser popup flow in `signInWithGoogle` passes
 * `browserPopupRedirectResolver` explicitly. An
 * `auth/already-initialized` throw means the module was re-evaluated (e.g. Vite
 * HMR) and the existing instance is returned.
 *
 * The browser build persists the session in `localStorage`, falling back to
 * memory. IndexedDB persistence is not used on the web because the SDK closes
 * its IndexedDB connection whenever the page is hidden and then rejects every
 * write with "Database is closing/hidden" until the page is shown again; a
 * sign-in or sign-up that persisted the new user in that window failed outright.
 * The native app keeps IndexedDB first, then `localStorage`.
 *
 * @param {import('firebase/app').FirebaseApp} firebaseApp
 * @returns {import('firebase/auth').Auth}
 */
export function createAuth(firebaseApp) {
  const persistence = Capacitor.isNativePlatform()
    ? [indexedDBLocalPersistence, browserLocalPersistence]
    : [browserLocalPersistence, inMemoryPersistence];
  try {
    return initializeAuth(firebaseApp, { persistence });
  } catch (error) {
    if (error && error.code === 'auth/already-initialized') return getAuth(firebaseApp);
    throw error;
  }
}
const app = getApps().length === 0 ? initializeApp(firebaseEnv) : getApp();
const db = createFirestore(app);
const auth = createAuth(app);

const emulator = firebaseEmulatorConfig();
if (emulator) {
  // `disableWarnings` suppresses the banner the Auth emulator logs on every
  // call; the connection is already an explicit, deliberate opt-in here.
  connectAuthEmulator(auth, `http://${emulator.host}:${emulator.authPort}`, {
    disableWarnings: true,
  });
  connectFirestoreEmulator(db, emulator.host, emulator.firestorePort);
  console.info(
    `[firebase] Using local emulators at ${emulator.host} ` +
      `(auth:${emulator.authPort}, firestore:${emulator.firestorePort})`
  );
}

export { app, db, auth };

/**
 * Subscribe to Firebase Auth state changes.
 *
 * @param {(user: import('firebase/auth').User | null) => void} callback
 * @returns {import('firebase/auth').Unsubscribe} unsubscribe function
 */
export const subscribeAuthState = (callback) => onAuthStateChanged(auth, callback);
