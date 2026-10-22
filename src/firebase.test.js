import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mocks are hoisted so `src/firebase.js` sees them at import time (it calls
// `assertFirebaseEnv()` and builds the default app/db/auth on load).
const firestore = vi.hoisted(() => ({
  initializeFirestore: vi.fn(),
  getFirestore: vi.fn(),
  connectFirestoreEmulator: vi.fn(),
  persistentLocalCache: vi.fn(),
  persistentSingleTabManager: vi.fn(),
  memoryLocalCache: vi.fn(),
}));

const capacitor = vi.hoisted(() => ({
  Capacitor: { isNativePlatform: vi.fn(() => false) },
}));
vi.mock('@capacitor/core', () => capacitor);

const env = vi.hoisted(() => ({
  assertFirebaseEnv: vi.fn(),
  firebaseEnv: { apiKey: 'test-key', projectId: 'test-project' },
  firebaseEmulatorConfig: vi.fn(() => null),
}));

vi.mock('firebase/firestore', () => firestore);
vi.mock('./config/env', () => env);
vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  getApps: vi.fn(() => []),
  getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
}));
const authSdk = vi.hoisted(() => ({
  initializeAuth: vi.fn(() => ({ kind: 'auth' })),
  getAuth: vi.fn(() => ({ kind: 'auth' })),
  indexedDBLocalPersistence: { kind: 'indexedDB' },
  browserLocalPersistence: { kind: 'local' },
  inMemoryPersistence: { kind: 'memory' },
  connectAuthEmulator: vi.fn(),
  onAuthStateChanged: vi.fn(),
}));
vi.mock('firebase/auth', () => authSdk);

const PERSISTENT_CACHE = { kind: 'persistent' };
const TAB_MANAGER = { kind: 'single-tab' };
const MEMORY_CACHE = { kind: 'memory' };
const DB = { kind: 'firestore' };
const APP = { name: 'test-app' };

function resetFirestoreMocks() {
  vi.clearAllMocks();
  firestore.persistentSingleTabManager.mockReturnValue(TAB_MANAGER);
  capacitor.Capacitor.isNativePlatform.mockReturnValue(false);
  firestore.persistentLocalCache.mockReturnValue(PERSISTENT_CACHE);
  firestore.memoryLocalCache.mockReturnValue(MEMORY_CACHE);
  firestore.initializeFirestore.mockReturnValue(DB);
  firestore.getFirestore.mockReturnValue(DB);
  env.firebaseEmulatorConfig.mockReturnValue(null);
}

describe('Firestore bootstrap (createFirestore)', () => {
  let createFirestore;
  let warnSpy;

  beforeEach(async () => {
    resetFirestoreMocks();
    ({ createFirestore } = await import('./firebase'));
    vi.clearAllMocks();
    resetFirestoreMocks();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it('uses a memory cache in the browser even when IndexedDB exists', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(false);
    vi.stubGlobal('indexedDB', {});

    const result = createFirestore(APP);

    expect(result).toBe(DB);
    expect(firestore.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(firestore.initializeFirestore).toHaveBeenCalledWith(APP, { localCache: MEMORY_CACHE });
    expect(firestore.persistentLocalCache).not.toHaveBeenCalled();
    expect(firestore.persistentSingleTabManager).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('uses a persistent cache with the single-tab manager on native when IndexedDB exists', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(true);
    vi.stubGlobal('indexedDB', {});

    const result = createFirestore(APP);

    expect(result).toBe(DB);
    expect(firestore.persistentSingleTabManager).toHaveBeenCalledTimes(1);
    expect(firestore.persistentSingleTabManager).toHaveBeenCalledWith({});
    expect(firestore.persistentLocalCache).toHaveBeenCalledWith({ tabManager: TAB_MANAGER });
    expect(firestore.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(firestore.initializeFirestore).toHaveBeenCalledWith(APP, {
      localCache: PERSISTENT_CACHE,
    });
    expect(firestore.memoryLocalCache).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('uses a memory cache silently on native when IndexedDB is missing', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(true);
    vi.stubGlobal('indexedDB', undefined);

    const result = createFirestore(APP);

    expect(result).toBe(DB);
    expect(firestore.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(firestore.initializeFirestore).toHaveBeenCalledWith(APP, { localCache: MEMORY_CACHE });
    expect(firestore.persistentLocalCache).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs one warning and falls back to a memory cache when initialization throws', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(true);
    vi.stubGlobal('indexedDB', {});
    const failure = Object.assign(new Error('boom'), { code: 'unimplemented' });
    const fallbackDb = { kind: 'fallback' };
    firestore.initializeFirestore
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockReturnValueOnce(fallbackDb);

    const result = createFirestore(APP);

    expect(result).toBe(fallbackDb);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toContain(failure);
    expect(firestore.initializeFirestore).toHaveBeenCalledTimes(2);
    expect(firestore.initializeFirestore).toHaveBeenLastCalledWith(APP, {
      localCache: MEMORY_CACHE,
    });
    expect(firestore.getFirestore).not.toHaveBeenCalled();
  });

  it('returns the existing instance via getFirestore on failed-precondition', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(true);
    vi.stubGlobal('indexedDB', {});
    const existing = { kind: 'existing' };
    firestore.getFirestore.mockReturnValue(existing);
    firestore.initializeFirestore.mockImplementationOnce(() => {
      throw Object.assign(new Error('already initialized'), { code: 'failed-precondition' });
    });

    const result = createFirestore(APP);

    expect(result).toBe(existing);
    expect(firestore.getFirestore).toHaveBeenCalledWith(APP);
    expect(firestore.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('Firestore emulator wiring', () => {
  let infoSpy;

  beforeEach(() => {
    vi.resetModules();
    resetFirestoreMocks();
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  it('connects the Firestore emulator on the instance createFirestore returned', async () => {
    env.firebaseEmulatorConfig.mockReturnValue({
      host: '127.0.0.1',
      authPort: 9099,
      firestorePort: 8080,
    });

    const { db } = await import('./firebase');

    expect(db).toBe(DB);
    expect(firestore.connectFirestoreEmulator).toHaveBeenCalledTimes(1);
    expect(firestore.connectFirestoreEmulator).toHaveBeenCalledWith(DB, '127.0.0.1', 8080);
  });

  it('does not connect the emulator when no emulator host is configured', async () => {
    await import('./firebase');

    expect(firestore.connectFirestoreEmulator).not.toHaveBeenCalled();
  });
});

/**
 * **Validates: Requirements 3.4, 3.5**
 */
describe('Auth bootstrap (createAuth)', () => {
  let createAuth;
  const AUTH = { kind: 'auth-instance' };
  beforeEach(async () => {
    resetFirestoreMocks();
    ({ createAuth } = await import('./firebase'));
    vi.clearAllMocks();
    authSdk.initializeAuth.mockReset().mockReturnValue(AUTH);
    authSdk.getAuth.mockReset().mockReturnValue(AUTH);
  });

  it('initializes web Auth with local then in-memory persistence and never IndexedDB', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(false);
    const result = createAuth(APP);
    expect(result).toBe(AUTH);
    expect(authSdk.initializeAuth).toHaveBeenCalledTimes(1);
    const [appArg, deps] = authSdk.initializeAuth.mock.calls[0];
    expect(appArg).toBe(APP);
    expect(deps.persistence).toHaveLength(2);
    expect(deps.persistence[0]).toBe(authSdk.browserLocalPersistence);
    expect(deps.persistence[1]).toBe(authSdk.inMemoryPersistence);
    expect(deps.persistence).not.toContain(authSdk.indexedDBLocalPersistence);
    expect(deps).not.toHaveProperty('popupRedirectResolver');
    expect(authSdk.getAuth).not.toHaveBeenCalled();
  });

  it('initializes native Auth with IndexedDB then local persistence and no popup resolver', () => {
    capacitor.Capacitor.isNativePlatform.mockReturnValue(true);
    const result = createAuth(APP);
    expect(result).toBe(AUTH);
    expect(authSdk.initializeAuth).toHaveBeenCalledTimes(1);
    const [appArg, deps] = authSdk.initializeAuth.mock.calls[0];
    expect(appArg).toBe(APP);
    expect(deps.persistence).toEqual([
      authSdk.indexedDBLocalPersistence,
      authSdk.browserLocalPersistence,
    ]);
    expect(deps.persistence[0]).toBe(authSdk.indexedDBLocalPersistence);
    expect(deps.persistence[1]).toBe(authSdk.browserLocalPersistence);
    expect(deps).not.toHaveProperty('popupRedirectResolver');
    expect(authSdk.getAuth).not.toHaveBeenCalled();
  });

  it('returns the existing instance via getAuth on auth/already-initialized (HMR)', () => {
    const existing = { kind: 'existing-auth' };
    authSdk.getAuth.mockReturnValue(existing);
    authSdk.initializeAuth.mockImplementationOnce(() => {
      throw Object.assign(new Error('already'), { code: 'auth/already-initialized' });
    });
    expect(createAuth(APP)).toBe(existing);
    expect(authSdk.getAuth).toHaveBeenCalledWith(APP);
  });

  it('rethrows any other initialization error', () => {
    const failure = Object.assign(new Error('boom'), { code: 'auth/internal-error' });
    authSdk.initializeAuth.mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => createAuth(APP)).toThrow(failure);
    expect(authSdk.getAuth).not.toHaveBeenCalled();
  });
});
