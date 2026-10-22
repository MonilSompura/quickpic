import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

/**
 * Realtime listener tests for `subscribeLatestSnap`, `subscribeSnapHistory` and
 * `subscribeCircles`.
 *
 * `onSnapshot` is replaced by a fake that records every subscribe and its
 * options, captures its `(next, fail)` handlers, and counts teardowns. A test drives a listener by
 * calling the captured handlers of the most recent subscribe.
 */

const subscribes = [];

vi.mock('../firebase', () => ({
  app: { __app: true },
  auth: { currentUser: null },
  db: { __db: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  doc: vi.fn((...args) => ({ __ref: true, collection: args[1], id: args[2] })),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  getDocsFromCache: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(),
  query: vi.fn((ref, ...constraints) => ({ __query: true, collection: ref && ref.name, constraints })),
  where: vi.fn((...args) => ({ where: args })),
  orderBy: vi.fn((...args) => ({ orderBy: args })),
  limit: vi.fn((n) => ({ limit: n })),
  // `(q, next, fail)` or `(q, options, next, fail)`, as the real SDK accepts.
  onSnapshot: vi.fn((q, optionsOrNext, maybeNext, maybeFail) => {
    const hasOptions = typeof optionsOrNext !== 'function';
    const options = hasOptions ? optionsOrNext : undefined;
    const next = hasOptions ? maybeNext : optionsOrNext;
    const fail = hasOptions ? maybeFail : maybeNext;
    const entry = { query: q, options, next, fail, unsubscribed: 0 };
    subscribes.push(entry);
    return () => {
      entry.unsubscribed += 1;
    };
  }),
  serverTimestamp: vi.fn(() => '__server_timestamp__'),
  deleteField: vi.fn(() => '__delete_field__'),
  arrayUnion: vi.fn((...values) => ({ __arrayUnion: values })),
  arrayRemove: vi.fn((...values) => ({ __arrayRemove: values })),
}));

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

import { getDocs, getDocsFromCache } from 'firebase/firestore';
import { auth } from '../firebase';
import {
  fetchRecentSnaps,
  subscribeCircles,
  subscribeLatestSnap,
  subscribeSnapHistory,
} from './firebaseService';

const UID = 'user-1';
const CIRCLE = 'circle-1';

/**
 * A minimal QuerySnapshot with one document. `changes` is what `docChanges()`
 * returns; pass `[]` for a metadata-only snapshot.
 */
function fakeSnapshot(id, { fromCache = false, hasPendingWrites = false, changes } = {}) {
  const data = { circleId: CIRCLE, senderId: 'partner', createdAt: 1000, memberIds: [UID] };
  const docs = [{ id, data: () => data }];
  const docChanges = changes ?? docs.map((d) => ({ type: 'added', doc: d }));
  return {
    docs,
    docChanges: () => docChanges,
    metadata: { fromCache, hasPendingWrites },
  };
}

function firestoreError(code) {
  const error = new Error(`listener failed: ${code}`);
  error.code = code;
  return error;
}

/** The three listeners in scope for M2, each opened with a recording callback. */
const LISTENERS = {
  latestSnap: (cb) => subscribeLatestSnap(CIRCLE, cb),
  snapHistory: (cb) => subscribeSnapHistory(CIRCLE, 10, cb),
  circles: (cb) => subscribeCircles(UID, cb),
};

const ERROR_CODES = ['resource-exhausted', 'permission-denied', 'unavailable', 'internal'];

/** Opens a listener, delivers one data event, then one terminal error. */
function openAndError(listener, code) {
  subscribes.length = 0;
  const calls = [];
  const unsubscribe = LISTENERS[listener]((...args) => calls.push(args));
  expect(subscribes.length, `${listener} subscribed once on open`).toBe(1);
  subscribes[0].next(fakeSnapshot('s1'));
  subscribes[0].fail(firestoreError(code));
  return { calls, unsubscribe };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  subscribes.length = 0;
  auth.currentUser = { uid: UID };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  auth.currentUser = null;
});

/**
 * Feature: snapit-bug-sweep, Property 4: Bug Condition - Realtime listeners recover
 *
 * **Validates: Requirements 2.6**
 *
 * For any error on the latest-snap, snap-history or circles listener, the
 * subscription re-subscribes with bounded backoff (at most 60 s), and
 * immediately on window `focus` or `online` while errored.
 */
describe('Property 4 (M2): realtime listeners re-subscribe after an error', () => {
  it('re-subscribes within 60 s of an error, for any listener and error code', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Object.keys(LISTENERS)),
        fc.constantFrom(...ERROR_CODES),
        (listener, code) => {
          const { unsubscribe } = openAndError(listener, code);
          vi.advanceTimersByTime(60_000);
          const count = subscribes.length;
          unsubscribe();
          vi.clearAllTimers();
          expect(count, `${listener} subscribes after ${code} + 60 s`).toBeGreaterThanOrEqual(2);
        }
      ),
      { numRuns: 24 }
    );
  });

  it.each(['focus', 'online'])('re-subscribes immediately on %s while errored', (eventName) => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Object.keys(LISTENERS)),
        fc.constantFrom(...ERROR_CODES),
        (listener, code) => {
          const { unsubscribe } = openAndError(listener, code);
          window.dispatchEvent(new Event(eventName));
          const count = subscribes.length;
          unsubscribe();
          vi.clearAllTimers();
          expect(count, `${listener} subscribes after ${code} + ${eventName}`).toBeGreaterThanOrEqual(2);
        }
      ),
      { numRuns: 24 }
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 18: Preservation - Listener contracts
 *
 * **Validates: Requirements 3.7**
 *
 * Oracle observed on the unfixed code:
 *  - Data: latestSnap delivers `(docs[0] mapped | null, null)`, snapHistory
 *    `(docs mapped, null)`, circles `(docs mapped, sorted by createdAt asc)`.
 *  - Error: latestSnap and snapHistory re-pass `(lastData, error)`
 *    synchronously; circles only logs and delivers nothing.
 *  - Unauthenticated (or no circleId): the callback runs synchronously with
 *    `(null, null)` / `([], null)` / `([])` and `onSnapshot` is never called.
 *
 * Only the argument positions the unfixed code passes are compared, so a
 * trailing argument added later does not break the oracle. Events are emitted
 * the way Firestore does: a torn-down listener's handlers are never invoked.
 */
describe('Property 18 (preservation): listener callback contracts', () => {
  const docArb = fc.record({
    id: fc.stringMatching(/^[a-z0-9]{1,6}$/),
    createdAt: fc.integer({ min: 0, max: 10_000 }),
  });
  const snapshotArb = fc.array(docArb, { maxLength: 4 });
  const eventArb = fc.oneof(
    { weight: 4, arbitrary: snapshotArb.map((docs) => ({ type: 'data', docs })) },
    { weight: 1, arbitrary: fc.constant({ type: 'unsubscribe' }) }
  );

  // Every data event in these traces is a real result change, so `docChanges()`
  // is never empty (an empty result after a non-empty one reports a removal).
  function snapshotOf(docs) {
    return {
      docs: docs.map((d) => {
        const data = { circleId: CIRCLE, senderId: 'partner', createdAt: d.createdAt, memberIds: [UID] };
        return { id: d.id, data: () => data };
      }),
      docChanges: () => [{ type: 'modified' }],
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  }

  function mapped(docs) {
    return docs.map((d) => ({
      id: d.id,
      circleId: CIRCLE,
      senderId: 'partner',
      createdAt: d.createdAt,
      memberIds: [UID],
    }));
  }

  /** Expected delivery (compared positions only) for one data event. */
  const EXPECTED = {
    latestSnap: (docs) => [docs.length > 0 ? mapped(docs)[0] : null, null],
    snapHistory: (docs) => [mapped(docs), null],
    circles: (docs) => [[...mapped(docs)].sort((a, b) => a.createdAt - b.createdAt)],
  };
  const ARITY = { latestSnap: 2, snapHistory: 2, circles: 1 };

  /** Firestore-faithful emit: a torn-down listener never fires. */
  function emit(entry, value) {
    if (entry.unsubscribed === 0) {
      entry.next(value);
    }
  }

  it('error-free data|unsubscribe sequences deliver the observed trace and nothing after unsubscribe', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Object.keys(LISTENERS)),
        fc.array(eventArb, { minLength: 1, maxLength: 10 }),
        (listener, events) => {
          subscribes.length = 0;
          const calls = [];
          const unsubscribe = LISTENERS[listener]((...args) => calls.push(args));
          expect(subscribes.length).toBe(1);
          const entry = subscribes[0];

          const expected = [];
          let closed = false;
          for (const event of events) {
            if (event.type === 'unsubscribe') {
              if (!closed) {
                unsubscribe();
                closed = true;
              }
              continue;
            }
            emit(entry, snapshotOf(event.docs));
            if (!closed) {
              expected.push(EXPECTED[listener](event.docs));
            }
          }
          if (!closed) {
            unsubscribe();
          }
          // Late events after teardown, as Firestore would (not) deliver them.
          emit(entry, snapshotOf([{ id: 'late', createdAt: 1 }]));
          vi.runOnlyPendingTimers();

          expect(subscribes.length, 'no extra subscribe without an error').toBe(1);
          expect(entry.unsubscribed, 'unsubscribe tears down the listener').toBeGreaterThanOrEqual(1);
          expect(calls.map((c) => c.slice(0, ARITY[listener]))).toEqual(expected);
        }
      ),
      { numRuns: 150 }
    );
  });

  it('one error re-passes the last data synchronously (latestSnap, snapHistory); circles delivers nothing', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Object.keys(LISTENERS)),
        fc.option(snapshotArb, { nil: undefined }),
        fc.constantFrom(...ERROR_CODES),
        (listener, docs, code) => {
          subscribes.length = 0;
          const calls = [];
          const unsubscribe = LISTENERS[listener]((...args) => calls.push(args));
          const entry = subscribes[0];
          if (docs !== undefined) {
            emit(entry, snapshotOf(docs));
          }
          const before = calls.length;
          const error = firestoreError(code);
          entry.fail(error);
          const delivered = calls.slice(before);
          unsubscribe();
          vi.clearAllTimers();

          if (listener === 'circles') {
            expect(delivered).toEqual([]);
            return;
          }
          const emptyLast = listener === 'latestSnap' ? null : [];
          const last = docs === undefined ? emptyLast : EXPECTED[listener](docs)[0];
          expect(delivered.length).toBe(1);
          expect(delivered[0][0]).toEqual(last);
          expect(delivered[0][1]).toBe(error);
        }
      ),
      { numRuns: 100 }
    );
  });

  it.each([
    ['latestSnap', 'signed out', () => subscribeLatestSnap(CIRCLE, cbHolder.cb), [null, null]],
    ['latestSnap', 'no circleId', () => subscribeLatestSnap('', cbHolder.cb), [null, null]],
    ['snapHistory', 'signed out', () => subscribeSnapHistory(CIRCLE, 10, cbHolder.cb), [[], null]],
    ['snapHistory', 'no circleId', () => subscribeSnapHistory('', 10, cbHolder.cb), [[], null]],
    ['circles', 'signed out', () => subscribeCircles(UID, cbHolder.cb), [[]]],
  ])('%s (%s) delivers the empty result synchronously without a listener', (_name, mode, open, expected) => {
    if (mode === 'signed out') {
      auth.currentUser = null;
    }
    subscribes.length = 0;
    const calls = [];
    cbHolder.cb = (...args) => calls.push(args);
    const unsubscribe = open();
    expect(calls.map((c) => c.slice(0, expected.length))).toEqual([expected]);
    expect(subscribes.length).toBe(0);
    expect(typeof unsubscribe).toBe('function');
    expect(() => unsubscribe()).not.toThrow();
  });
});

/** Holder so `it.each` rows can reference the per-test callback. */
const cbHolder = { cb: () => {} };

/**
 * Metadata changes on the latest-snap and history listeners.
 *
 * **Validates: Requirements 13.3, 13.4**
 */
describe('listener metadata changes', () => {
  it.each(['latestSnap', 'snapHistory'])('%s registers with includeMetadataChanges', (listener) => {
    const unsubscribe = LISTENERS[listener](() => {});
    expect(subscribes).toHaveLength(1);
    expect(subscribes[0].options).toEqual({ includeMetadataChanges: true });
    unsubscribe();
  });

  it('latest-snap meta carries fromServer, fromCache and hasPendingWrites', () => {
    const calls = [];
    const unsubscribe = subscribeLatestSnap(CIRCLE, (...args) => calls.push(args));

    subscribes[0].next(fakeSnapshot('s1', { fromCache: true, hasPendingWrites: true }));
    subscribes[0].next(fakeSnapshot('s1', { changes: [] }));
    unsubscribe();

    expect(calls[0][2]).toEqual({ fromServer: false, fromCache: true, hasPendingWrites: true });
    expect(calls[1][2]).toEqual({ fromServer: true, fromCache: false, hasPendingWrites: false });
  });

  it('a metadata-only history snapshot re-delivers the identical array', () => {
    const calls = [];
    const unsubscribe = subscribeSnapHistory(CIRCLE, 10, (...args) => calls.push(args));

    subscribes[0].next(fakeSnapshot('s1', { fromCache: true }));
    subscribes[0].next(fakeSnapshot('s1', { changes: [] }));
    unsubscribe();

    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toBe(calls[0][0]);
    expect(calls[0][2]).toEqual({ fromCache: true, hasPendingWrites: false });
    expect(calls[1][2]).toEqual({ fromCache: false, hasPendingWrites: false });
  });
});

/**
 * `fetchRecentSnaps` reads the local cache first and only goes to the server
 * when the cache is empty or the cache read fails.
 *
 * **Validates: Requirements 2.4**
 */
describe('fetchRecentSnaps: cache-first read', () => {
  const emptySnapshot = { empty: true, docs: [], metadata: { fromCache: true } };

  function withEmpty(snapshot) {
    return { ...snapshot, empty: snapshot.docs.length === 0 };
  }

  beforeEach(() => {
    getDocs.mockReset();
    getDocsFromCache.mockReset();
  });

  it('returns the cached snaps and skips getDocs when the cache is non-empty', async () => {
    getDocsFromCache.mockResolvedValue(withEmpty(fakeSnapshot('cached-1')));

    const snaps = await fetchRecentSnaps(CIRCLE, 10);

    expect(getDocsFromCache).toHaveBeenCalledTimes(1);
    expect(getDocs).not.toHaveBeenCalled();
    expect(snaps.map((s) => s.id)).toEqual(['cached-1']);
  });

  it('falls back to getDocs when the cache is empty', async () => {
    getDocsFromCache.mockResolvedValue(emptySnapshot);
    getDocs.mockResolvedValue(withEmpty(fakeSnapshot('server-1')));

    const snaps = await fetchRecentSnaps(CIRCLE, 10);

    expect(getDocsFromCache).toHaveBeenCalledTimes(1);
    expect(getDocs).toHaveBeenCalledTimes(1);
    expect(getDocs.mock.calls[0][0]).toBe(getDocsFromCache.mock.calls[0][0]);
    expect(snaps.map((s) => s.id)).toEqual(['server-1']);
  });

  it('falls back to getDocs when the cache read throws', async () => {
    getDocsFromCache.mockRejectedValue(firestoreError('unavailable'));
    getDocs.mockResolvedValue(withEmpty(fakeSnapshot('server-2')));

    const snaps = await fetchRecentSnaps(CIRCLE, 10);

    expect(getDocsFromCache).toHaveBeenCalledTimes(1);
    expect(getDocs).toHaveBeenCalledTimes(1);
    expect(snaps.map((s) => s.id)).toEqual(['server-2']);
  });
});
