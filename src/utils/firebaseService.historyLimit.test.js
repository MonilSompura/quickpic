import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

/**
 * History limit clamp: `clampHistoryLimit` and the `limit()` it feeds into the
 * `subscribeSnapHistory` and `fetchRecentSnaps` queries.
 *
 * `query` records every query built so a test can read back the `limit()`
 * constraint that was actually passed. Both `getDocs` and `getDocsFromCache`
 * resolve an empty snapshot so the read succeeds whichever path it takes.
 */

const queries = [];

vi.mock('../firebase', () => ({
  app: { __app: true },
  auth: { currentUser: null },
  db: { __db: true },
}));

vi.mock('firebase/firestore', () => {
  const emptySnapshot = () => ({ docs: [], empty: true, size: 0, metadata: { fromCache: false } });
  return {
    collection: vi.fn((_db, name) => ({ __collection: true, name })),
    doc: vi.fn((...args) => ({ __ref: true, collection: args[1], id: args[2] })),
    setDoc: vi.fn(),
    getDoc: vi.fn(),
    getDocs: vi.fn(async () => emptySnapshot()),
    getDocsFromCache: vi.fn(async () => emptySnapshot()),
    getDocsFromServer: vi.fn(async () => emptySnapshot()),
    deleteDoc: vi.fn(),
    updateDoc: vi.fn(),
    query: vi.fn((ref, ...constraints) => {
      const q = { __query: true, collection: ref && ref.name, constraints };
      queries.push(q);
      return q;
    }),
    where: vi.fn((...args) => ({ where: args })),
    orderBy: vi.fn((...args) => ({ orderBy: args })),
    limit: vi.fn((n) => ({ limit: n })),
    onSnapshot: vi.fn(() => () => {}),
    serverTimestamp: vi.fn(() => '__server_timestamp__'),
    deleteField: vi.fn(() => '__delete_field__'),
    arrayUnion: vi.fn((...values) => ({ __arrayUnion: values })),
    arrayRemove: vi.fn((...values) => ({ __arrayRemove: values })),
  };
});

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  onAuthStateChanged: vi.fn(),
  onIdTokenChanged: vi.fn(),
  GoogleAuthProvider: { credential: vi.fn() },
  signInWithCredential: vi.fn(),
  signInWithPopup: vi.fn(),
  browserPopupRedirectResolver: { kind: 'popup-resolver' },
}));

vi.mock('./widgetCache', () => ({
  getNativeFcmToken: vi.fn(async () => null),
  publishAuthTokenToNative: vi.fn(async () => true),
  clearNativeAuthToken: vi.fn(async () => true),
  clearWidgetCache: vi.fn(async () => ({ cleared: true })),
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
import { clampHistoryLimit, fetchRecentSnaps, subscribeSnapHistory } from './firebaseService';
import { SNAP_QUOTA } from './prune';

const UID = 'user-1';
const CIRCLE = 'circle-1';

/** Every `limit()` value passed to a query on `snaps` since the last reset. */
function snapLimits() {
  return queries
    .filter((q) => q.collection === 'snaps')
    .map((q) => q.constraints.find((c) => c && 'limit' in c))
    .map((c) => (c ? c.limit : undefined));
}

/** Requested sizes covering the hostile inputs plus ordinary and oversized ones. */
const requestedLimit = fc.oneof(
  fc.constantFrom(NaN, Infinity, -Infinity, 0, -0, -1, 0.5, 1, 1.999, 29.9, 30, 30.5, 31, 1000),
  fc.double(),
  fc.integer({ min: -1000, max: 1000 }),
  fc.double({ min: -100, max: 100, noNaN: true })
);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  queries.length = 0;
  auth.currentUser = { uid: UID };
});

afterEach(() => {
  vi.restoreAllMocks();
  auth.currentUser = null;
});

describe('clampHistoryLimit', () => {
  it('maps hostile inputs to SNAP_QUOTA and clamps the rest', () => {
    expect(SNAP_QUOTA).toBe(30);
    for (const n of [NaN, Infinity, -Infinity, 0, -5]) {
      expect(clampHistoryLimit(n)).toBe(SNAP_QUOTA);
    }
    expect(clampHistoryLimit(0.5)).toBe(1);
    expect(clampHistoryLimit(10.9)).toBe(10);
    expect(clampHistoryLimit(31)).toBe(SNAP_QUOTA);
  });

  it('Feature: snapit-perf-ux-polish, Property 4: History limit never exceeds SNAP_QUOTA', async () => {
    // **Validates: Requirements 2.5**
    await fc.assert(
      fc.asyncProperty(requestedLimit, async (n) => {
        const k = clampHistoryLimit(n);
        expect(Number.isInteger(k)).toBe(true);
        expect(k).toBeGreaterThanOrEqual(1);
        expect(k).toBeLessThanOrEqual(SNAP_QUOTA);

        queries.length = 0;
        const unsubscribe = subscribeSnapHistory(CIRCLE, n, () => {});
        unsubscribe();
        const subscribeLimits = snapLimits();
        expect(subscribeLimits.length).toBeGreaterThan(0);
        expect(subscribeLimits.every((l) => l === k)).toBe(true);

        queries.length = 0;
        await fetchRecentSnaps(CIRCLE, n);
        const fetchLimits = snapLimits();
        expect(fetchLimits.length).toBeGreaterThan(0);
        expect(fetchLimits.every((l) => l === k)).toBe(true);
      }),
      { numRuns: 200 }
    );
  });
});
