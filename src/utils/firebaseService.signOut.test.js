import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

/**
 * Feature: snapit-bug-sweep, Property 1: Bug Condition - Signed-out devices stop receiving pushes
 *
 * **Validates: Requirements 2.1**
 *
 * For any sign-out where this device's registered token T is in
 * `users/{uid}.fcmTokens`, `signOutUser` removes exactly T (and never another
 * device's token U) with `arrayRemove`, before `firebaseSignOut` runs.
 *
 * Firestore, Firebase Auth and the native bridge are mocked. The fake `updateDoc`
 * applies `arrayUnion` / `arrayRemove` to an in-memory user document, and every
 * call is recorded in one ordered log so "before firebaseSignOut" is checkable.
 */

const callLog = [];
const userDocs = new Map();

vi.mock('../firebase', () => ({
  app: { __app: true },
  auth: { currentUser: null },
  db: { __db: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  doc: vi.fn((...args) => {
    if (args.length === 1) {
      return { __ref: true, collection: args[0] && args[0].name, id: 'generated-id' };
    }
    const [, collectionName, id] = args;
    return { __ref: true, collection: collectionName, id };
  }),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(async (ref, payload) => {
    callLog.push({ op: 'updateDoc', ref, payload });
    if (ref.collection !== 'users') return;
    const current = userDocs.get(ref.id) || { fcmTokens: [] };
    const field = payload.fcmTokens;
    if (field && field.__arrayUnion) {
      current.fcmTokens = [...new Set([...current.fcmTokens, ...field.__arrayUnion])];
    } else if (field && field.__arrayRemove) {
      current.fcmTokens = current.fcmTokens.filter((t) => !field.__arrayRemove.includes(t));
    }
    userDocs.set(ref.id, current);
  }),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(() => '__server_timestamp__'),
  deleteField: vi.fn(() => '__delete_field__'),
  arrayUnion: vi.fn((...values) => ({ __arrayUnion: values })),
  arrayRemove: vi.fn((...values) => ({ __arrayRemove: values })),
}));

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(async () => {
    callLog.push({ op: 'firebaseSignOut' });
  }),
  updateProfile: vi.fn(),
  onAuthStateChanged: vi.fn(),
  onIdTokenChanged: vi.fn(),
  GoogleAuthProvider: { credential: vi.fn() },
  signInWithCredential: vi.fn(),
  signInWithPopup: vi.fn(),
  browserPopupRedirectResolver: { kind: 'popup-resolver' },
}));

// The native bridge: getNativeFcmToken yields this device's token T.
const nativeToken = { value: null };
vi.mock('./widgetCache', () => ({
  getNativeFcmToken: vi.fn(async () => nativeToken.value),
  publishAuthTokenToNative: vi.fn(async () => true),
  clearNativeAuthToken: vi.fn(async () => {
    callLog.push({ op: 'clearNativeAuthToken' });
    return true;
  }),
  clearWidgetCache: vi.fn(async () => {
    callLog.push({ op: 'clearWidgetCache' });
    return { cleared: true };
  }),
  syncWidgetCache: vi.fn(async () => ({ synced: false })),
  resetWidgetCacheSyncState: vi.fn(),
}));

vi.mock('./securityValidator', () => ({
  sanitizeInput: vi.fn((value) => (value == null ? '' : String(value))),
  validateDataUrl: vi.fn(() => ({ valid: true })),
}));

vi.mock('./imageOptimizer', () => ({
  makeSnapPayload: vi.fn(async () => ({ thumb: 'thumb-b64', full: 'full-b64' })),
  estimateBase64Bytes: vi.fn(() => 100),
  THUMB_MAX_BYTES: 64 * 1024,
  FULL_MAX_BYTES: 300 * 1024,
}));

vi.mock('./snapModel', () => ({
  normalizeSnap: vi.fn((id, data) => ({ id, ...data })),
  fromFirestoreSnap: vi.fn((id, data) => ({ id, ...data })),
  VALID_FILTER_STYLES: ['normal', 'warm', 'vintage', 'mono'],
}));

import { auth } from '../firebase';
import { captureAndRegisterFcmToken, signOutUser } from './firebaseService';

const UID = 'user-1';

function reset() {
  callLog.length = 0;
  userDocs.clear();
  auth.currentUser = { uid: UID };
}

/** Runs one register-then-sign-out scenario and returns what was observed. */
async function scenario(thisDeviceToken, otherDeviceToken) {
  reset();
  userDocs.set(UID, { fcmTokens: [otherDeviceToken] });
  nativeToken.value = thisDeviceToken;

  const registered = await captureAndRegisterFcmToken(UID);
  expect(registered).toBe(thisDeviceToken);
  expect(userDocs.get(UID).fcmTokens).toEqual([otherDeviceToken, thisDeviceToken]);

  callLog.length = 0;
  await signOutUser();

  const removes = callLog.filter(
    (c) => c.op === 'updateDoc' && c.payload && c.payload.fcmTokens && c.payload.fcmTokens.__arrayRemove
  );
  const signOutIndex = callLog.findIndex((c) => c.op === 'firebaseSignOut');
  return { removes, signOutIndex, log: [...callLog], tokensAfter: userDocs.get(UID).fcmTokens };
}

function assertExpected({ removes, signOutIndex, log, tokensAfter }, T, U) {
  const ctx = `T=${JSON.stringify(T)} U=${JSON.stringify(U)} log=${JSON.stringify(
    log.map((c) => (c.op === 'updateDoc' ? { op: c.op, id: c.ref.id, payload: c.payload } : c))
  )}`;
  // Exactly one arrayRemove, on users/{uid}, naming only T.
  expect(removes.length, `arrayRemove calls (${ctx})`).toBe(1);
  expect(removes[0].ref.collection).toBe('users');
  expect(removes[0].ref.id).toBe(UID);
  expect(removes[0].payload.fcmTokens.__arrayRemove).toEqual([T]);
  expect(removes[0].payload.fcmTokens.__arrayRemove).not.toContain(U);
  // Before the Firebase session ends.
  expect(signOutIndex, `firebaseSignOut ran (${ctx})`).toBeGreaterThanOrEqual(0);
  expect(log.indexOf(removes[0])).toBeLessThan(signOutIndex);
  // Other device's token untouched.
  expect(tokensAfter).toEqual([U]);
}

beforeEach(() => {
  vi.clearAllMocks();
  reset();
});

afterEach(() => {
  auth.currentUser = null;
  nativeToken.value = null;
});

describe('Property 1 (H1): sign-out removes this device FCM token', () => {
  it('removes exactly T with arrayRemove before firebaseSignOut, never U', async () => {
    const T = 'device-token-this';
    const U = 'device-token-other';
    assertExpected(await scenario(T, U), T, U);
  });

  it('holds for any pair of distinct device tokens', async () => {
    const token = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim() !== '');
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(token, token).filter(([a, b]) => a !== b),
        async ([T, U]) => {
          assertExpected(await scenario(T, U), T, U);
        }
      ),
      { numRuns: 50 }
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 2: Bug Condition - Widget is cleared on sign-out
 *
 * **Validates: Requirements 2.3**
 *
 * `signOutUser` must call the native widget clear (`clearWidgetCache`) so the
 * partner's photo does not stay on the home screen.
 */
describe('Property 2 (H2): sign-out clears the widget cache', () => {
  it('calls clearWidgetCache exactly once and still ends the session', async () => {
    await signOutUser();
    const ops = callLog.map((c) => c.op);
    expect(
      { clears: ops.filter((op) => op === 'clearWidgetCache').length, ops },
      'sign-out call log'
    ).toEqual({ clears: 1, ops: expect.arrayContaining(['firebaseSignOut']) });
  });
});

/**
 * Feature: snapit-bug-sweep, Property 17: Preservation - Session lifecycle (sign-out)
 *
 * **Validates: Requirements 3.3, 3.4**
 *
 * Observed on F: `signOutUser` fires `clearNativeAuthToken()` without awaiting it
 * and then ends the Firebase session. Whatever the native bridge does (absent,
 * resolves, rejects, never resolves), sign-out still clears the native tokens
 * when a bridge exists, reaches `firebaseSignOut` promptly, leaves every other
 * device's token in `fcmTokens`, and never throws.
 *
 * The bridge functions here delegate to the REAL `./widgetCache` module, driven
 * by a fake `window.Capacitor.Plugins.WidgetCache`, so "absent" is the genuine
 * plain-browser path (no plugin) and "rejects" is swallowed exactly as the real
 * module swallows it. Time is faked and advanced by SIGN_OUT_CLEANUP_MS + slack,
 * so the bound holds both for F (immediate) and for a fixed version that waits
 * up to 3000 ms on the token removal.
 */
const SIGN_OUT_CLEANUP_MS = 3000;
const SLACK_MS = 500;

describe('Property 17 (preservation): sign-out across native bridge behaviors', () => {
  let actual;

  beforeEach(async () => {
    // The real bridge logs swallowed failures; keep the run output readable.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    actual = await vi.importActual('./widgetCache');
    const bridge = await import('./widgetCache');
    bridge.getNativeFcmToken.mockImplementation(() => actual.getNativeFcmToken());
    bridge.clearNativeAuthToken.mockImplementation(async () => {
      callLog.push({ op: 'clearNativeAuthToken' });
      return actual.clearNativeAuthToken();
    });
    bridge.clearWidgetCache.mockImplementation(async () => {
      callLog.push({ op: 'clearWidgetCache' });
      return typeof actual.clearWidgetCache === 'function'
        ? actual.clearWidgetCache()
        : { cleared: false, reason: 'no-bridge' };
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.mocked(console.warn).mockRestore();
    delete window.Capacitor;
    const bridge = await import('./widgetCache');
    bridge.getNativeFcmToken.mockImplementation(async () => nativeToken.value);
    bridge.clearNativeAuthToken.mockImplementation(async () => {
      callLog.push({ op: 'clearNativeAuthToken' });
      return true;
    });
    bridge.clearWidgetCache.mockImplementation(async () => {
      callLog.push({ op: 'clearWidgetCache' });
      return { cleared: true };
    });
  });

  /** A fake WidgetCache plugin whose bridge calls all behave the same way. */
  function makePlugin(behavior, token) {
    const act = (value) => {
      if (behavior === 'rejects') return Promise.reject(new Error('bridge failure'));
      if (behavior === 'never') return new Promise(() => {});
      return Promise.resolve(value);
    };
    return {
      getFcmToken: vi.fn(() => act({ token })),
      clearAuthToken: vi.fn(() => act(undefined)),
      clearCache: vi.fn(() => act({ cleared: true })),
      clear: vi.fn(() => act(undefined)),
      write: vi.fn(() => act({ written: true })),
      readState: vi.fn(() => act({ snapId: '', reactions: '' })),
    };
  }

  async function runSignOut({ behavior, registered, T, U }) {
    reset();
    vi.useFakeTimers();
    userDocs.set(UID, { fcmTokens: [U] });

    // Registration always runs against a healthy bridge (that is how T got into
    // fcmTokens); the bridge behavior under test applies from sign-out onwards.
    if (registered) {
      window.Capacitor = { Plugins: { WidgetCache: makePlugin('resolves', T) } };
      const p = captureAndRegisterFcmToken(UID);
      await vi.advanceTimersByTimeAsync(0);
      expect(await p).toBe(T);
      expect(userDocs.get(UID).fcmTokens).toEqual([U, T]);
    }

    const plugin = behavior === 'absent' ? null : makePlugin(behavior, T);
    if (plugin) window.Capacitor = { Plugins: { WidgetCache: plugin } };
    else delete window.Capacitor;

    callLog.length = 0;
    let settled = null;
    const promise = signOutUser().then(
      () => (settled = { ok: true }),
      (error) => (settled = { ok: false, error })
    );
    await vi.advanceTimersByTimeAsync(SIGN_OUT_CLEANUP_MS + SLACK_MS);
    const reachedSignOut = callLog.some((c) => c.op === 'firebaseSignOut');
    await vi.advanceTimersByTimeAsync(0);
    void promise;

    return { plugin, settled, reachedSignOut, tokensAfter: userDocs.get(UID).fcmTokens, log: [...callLog] };
  }

  const behaviorArb = fc.constantFrom('absent', 'resolves', 'rejects', 'never');
  const tokenArb = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim() !== '');

  it('holds for every bridge behavior, registered or not', async () => {
    await fc.assert(
      fc.asyncProperty(
        behaviorArb,
        fc.boolean(),
        fc.tuple(tokenArb, tokenArb).filter(([a, b]) => a !== b),
        async (behavior, registered, [T, U]) => {
          const r = await runSignOut({ behavior, registered, T, U });
          const ctx = `behavior=${behavior} registered=${registered} log=${JSON.stringify(r.log.map((c) => c.op))}`;

          expect(r.reachedSignOut, `reached firebaseSignOut within ${SIGN_OUT_CLEANUP_MS}+${SLACK_MS} ms (${ctx})`).toBe(true);
          expect(r.settled, `signOutUser resolved (${ctx})`).toEqual({ ok: true });
          if (r.plugin) {
            expect(r.plugin.clearAuthToken, `native tokens cleared (${ctx})`).toHaveBeenCalledTimes(1);
          }
          expect(r.tokensAfter, `other device token kept (${ctx})`).toContain(U);
        }
      ),
      { numRuns: 60 }
    );
  });

  it('plain browser: no bridge at all, sign-out does not throw and ends the session', async () => {
    const r = await runSignOut({ behavior: 'absent', registered: false, T: 't', U: 'u' });
    expect(r.settled).toEqual({ ok: true });
    expect(r.reachedSignOut).toBe(true);
    expect(r.tokensAfter).toEqual(['u']);
  });
});
