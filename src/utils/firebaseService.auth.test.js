import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

/**
 * Auth-state delivery tests for `subscribeAuthState` and `signUp`.
 *
 * Firebase Auth is replaced by a fake that keeps one registered
 * `onAuthStateChanged` listener and tracks `auth.currentUser`. Every `getDoc`
 * call (which is how `readUserProfile` reads `users/{uid}`) returns a deferred
 * promise the test resolves explicitly, so the order of auth events and
 * profile-read resolutions is fully controlled.
 */

const authListeners = new Set();
const pendingReads = [];
const profileDocs = new Map();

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
  setDoc: vi.fn(async () => {}),
  getDoc: vi.fn(
    (ref) =>
      new Promise((resolve) => {
        pendingReads.push({
          ref,
          resolve: () => {
            const data = profileDocs.get(ref.id);
            resolve({ exists: () => data !== undefined, data: () => data });
          },
        });
      })
  ),
  getDocs: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(async () => {}),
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
  signOut: vi.fn(async () => {}),
  updateProfile: vi.fn(async () => {}),
  onAuthStateChanged: vi.fn((_auth, listener) => {
    authListeners.add(listener);
    return () => authListeners.delete(listener);
  }),
  onIdTokenChanged: vi.fn(),
  // Constructible for the popup flow, with the static `credential` the native flow uses.
  GoogleAuthProvider: Object.assign(
    vi.fn(function GoogleAuthProvider() {
      this.__googleProvider = true;
    }),
    { credential: vi.fn((idToken) => ({ __googleCredential: idToken })) }
  ),
  signInWithCredential: vi.fn(),
  signInWithPopup: vi.fn(),
  browserPopupRedirectResolver: { __popupResolver: true },
}));

// Browser messaging, reached by the background FCM capture. Unsupported by default.
const messaging = vi.hoisted(() => ({
  isSupported: vi.fn(async () => false),
  getMessaging: vi.fn(() => ({ __messaging: true })),
  getToken: vi.fn(async () => null),
  onMessage: vi.fn(),
}));
vi.mock('firebase/messaging', () => messaging);

// The native `FirebaseAuthentication` bridge, as returned by `registerPlugin`.
const nativeAuthPlugin = vi.hoisted(() => ({ signInWithGoogle: vi.fn() }));

// Browser platform by default; the Google sign-in cases switch it to native.
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn(() => false) },
  registerPlugin: vi.fn(() => nativeAuthPlugin),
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
  sanitizeInput: vi.fn((value) => (value == null ? '' : String(value).trim())),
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
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithCredential,
  signInWithPopup,
  browserPopupRedirectResolver,
  GoogleAuthProvider,
  updateProfile,
} from 'firebase/auth';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { setDoc, updateDoc } from 'firebase/firestore';
import { getNativeFcmToken } from './widgetCache';
import { sanitizeInput } from './securityValidator';
import { avatarDataUrl } from './avatar';
import { signIn, signInWithGoogle, signUp, subscribeAuthState } from './firebaseService';

/** Lets every queued microtask (awaits inside the service) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Emits an auth event to every listener, keeping `auth.currentUser` in step. */
function emitAuth(user) {
  auth.currentUser = user;
  for (const listener of [...authListeners]) listener(user);
}

/**
 * Runs `signInWithGoogle` down the native path: the bridge returns a Google ID
 * token and the web SDK's `signInWithCredential` resolves with `user`.
 */
function startNativeGoogleSignIn(user) {
  Capacitor.isNativePlatform.mockReturnValue(true);
  nativeAuthPlugin.signInWithGoogle.mockResolvedValue({ credential: { idToken: 'google-id-token' } });
  signInWithCredential.mockImplementation(async () => ({ user }));
  return signInWithGoogle();
}

/**
 * Runs `signInWithGoogle` down the browser path: `signInWithPopup` resolves with `user`.
 */
function startWebGoogleSignIn(user) {
  Capacitor.isNativePlatform.mockReturnValue(false);
  signInWithPopup.mockImplementation(async () => ({ user }));
  return signInWithGoogle();
}

function fakeUser(uid) {
  return { uid, email: `${uid}@example.com`, displayName: null, photoURL: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  authListeners.clear();
  pendingReads.length = 0;
  profileDocs.clear();
  auth.currentUser = null;
  Capacitor.isNativePlatform.mockReturnValue(false);
});

afterEach(() => {
  authListeners.clear();
  auth.currentUser = null;
});

/**
 * Feature: snapit-bug-sweep, Property 7: Bug Condition - Sign-up delivers the chosen profile, and stale reads are dropped
 *
 * **Validates: Requirements 2.11, 2.12**
 */
describe('Property 7 (M5): sign-up profile and stale auth reads', () => {
  it('sign-up: the last delivered user carries the chosen name and avatar', async () => {
    const N = 'Ana';
    const S = 'chosen-seed-42';
    const user = fakeUser('ana-uid');
    user.email = 'ana.smith@example.com';

    // Real ordering: Auth fires the listener as soon as the account exists,
    // before updateProfile / setDoc have resolved.
    let releaseUpdateProfile;
    let releaseSetDoc;
    updateProfile.mockImplementation(
      (u, fields) =>
        new Promise((resolve) => {
          releaseUpdateProfile = () => {
            u.displayName = fields.displayName;
            u.photoURL = fields.photoURL;
            resolve();
          };
        })
    );
    setDoc.mockImplementation(
      (ref, data) =>
        new Promise((resolve) => {
          releaseSetDoc = () => {
            profileDocs.set(ref.id, data);
            resolve();
          };
        })
    );
    createUserWithEmailAndPassword.mockImplementation(async () => {
      emitAuth(user);
      return { user };
    });

    const delivered = [];
    const unsubscribe = subscribeAuthState((u) => delivered.push(u));

    const signUpPromise = signUp(user.email, 'pw-123456', N, S);
    await flush();

    // The first profile read sees no document yet.
    expect(pendingReads.length).toBe(1);
    pendingReads.shift().resolve();
    await flush();

    releaseUpdateProfile();
    await flush();
    releaseSetDoc();
    await signUpPromise;
    await flush();

    unsubscribe();

    const last = delivered[delivered.length - 1];
    expect(
      { name: last && last.name, avatarIsChosen: last && last.avatar === avatarDataUrl(S), deliveries: delivered.length },
      `deliveries=${JSON.stringify(delivered.map((u) => u && u.name))}`
    ).toEqual({ name: sanitizeInput(N), avatarIsChosen: true, deliveries: expect.any(Number) });
  });

  it('stale read: a profile read for A that resolves after sign-out is not delivered', async () => {
    const delivered = [];
    const unsubscribe = subscribeAuthState((u) => delivered.push(u ? u.uid : null));

    emitAuth(fakeUser('user-A'));
    await flush();
    expect(pendingReads.length).toBe(1);

    emitAuth(null);
    await flush();

    pendingReads.shift().resolve();
    await flush();
    unsubscribe();

    const nullIndex = delivered.lastIndexOf(null);
    expect({ last: delivered[delivered.length - 1], afterNull: delivered.slice(nullIndex + 1) }, `deliveries=${JSON.stringify(delivered)}`).toEqual({
      last: null,
      afterNull: [],
    });
  });

  it('for any interleaving of auth events and read resolutions, no superseded result is delivered', async () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('auth'), who: fc.constantFrom('user-A', 'user-B', null) }),
      fc.record({ kind: fc.constant('resolve'), pick: fc.nat({ max: 7 }) })
    );

    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async (ops) => {
        authListeners.clear();
        pendingReads.length = 0;
        auth.currentUser = null;

        let eventIndex = -1;
        const readEvent = new Map(); // pending read -> event index that started it
        const deliveries = []; // { uid, event, latestAtDelivery }
        let resolvingEvent = null;

        const unsubscribe = subscribeAuthState((u) => {
          deliveries.push({
            uid: u ? u.uid : null,
            event: u ? resolvingEvent : eventIndex,
            latestAtDelivery: eventIndex,
          });
        });

        const resolveRead = async (index) => {
          const [read] = pendingReads.splice(index, 1);
          resolvingEvent = readEvent.get(read);
          read.resolve();
          await flush();
          resolvingEvent = null;
        };

        const events = [];
        for (const step of ops) {
          if (step.kind === 'auth') {
            eventIndex += 1;
            events.push(step.who);
            const before = pendingReads.length;
            emitAuth(step.who ? fakeUser(step.who) : null);
            await flush();
            for (const read of pendingReads.slice(before)) readEvent.set(read, eventIndex);
          } else if (pendingReads.length > 0) {
            await resolveRead(step.pick % pendingReads.length);
          }
        }
        while (pendingReads.length > 0) await resolveRead(0);
        unsubscribe();

        if (events.length === 0) return;
        const ctx = `events=${JSON.stringify(events)} deliveries=${JSON.stringify(deliveries)}`;
        for (const d of deliveries) {
          expect(d.event, `superseded delivery (${ctx})`).toBe(d.latestAtDelivery);
        }
        const last = deliveries[deliveries.length - 1];
        expect(last && last.uid, `last delivery (${ctx})`).toBe(events[events.length - 1]);
      }),
      { numRuns: 100 }
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 17: Preservation - Session lifecycle (sign-in, Google, restore)
 *
 * **Validates: Requirements 3.3, 3.9**
 *
 * Oracle recorded from F (no sign-up race, no stale interleaving: every profile
 * read resolves before anything else happens):
 * - sign-in / Google sign-in, profile doc present: no write; the user is
 *   normalizeUser(authUser, doc).
 * - sign-in / Google sign-in, profile doc missing: one setDoc(users/{uid}, {uid,
 *   name: sanitize(displayName) || email local-part || 'User', email, avatar:
 *   photoURL || avatarDataUrl(uid), createdAt}, { merge: true }); the user is
 *   normalizeUser(authUser, { name, email, avatar }).
 * - restore (onAuthStateChanged): delivers exactly one user. A present doc is
 *   not written and gives normalizeUser(authUser, doc); a missing one is
 *   recreated with sign-in's repair write and gives sign-in's user.
 * - sign-up returns the chosen name and avatarDataUrl(seed), or
 *   avatarDataUrl(uid) when the seed is missing or blank.
 * normalizeUser: name = p.name || displayName || local-part ('User' without an
 * email); email = p.email || authEmail || ''; avatar = p.avatar || photoURL ||
 * avatarDataUrl(uid).
 */
describe('Property 17 (preservation): sign-in, Google sign-in and restore deliver the F user', () => {
  let setDocCalls;

  beforeEach(async () => {
    setDocCalls = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Earlier blocks install deferred setDoc/updateProfile implementations;
    // reset them to plain recorders.
    setDoc.mockImplementation(async (ref, data, options) => {
      setDocCalls.push({ ref, data, options });
    });
    updateProfile.mockImplementation(async () => {});
  });

  afterEach(() => {
    vi.mocked(console.warn).mockRestore();
  });

  /** Runs `promise` to completion, answering every profile read as it appears. */
  async function drive(promise) {
    let done = false;
    let value;
    let error;
    promise.then(
      (v) => {
        done = true;
        value = v;
      },
      (e) => {
        done = true;
        error = e;
      }
    );
    for (let i = 0; i < 50 && !done; i += 1) {
      await flush();
      while (pendingReads.length > 0) pendingReads.shift().resolve();
    }
    if (error) throw error;
    expect(done, 'operation settled').toBe(true);
    return value;
  }

  const localPart = (u) => (u.email ? u.email.split('@')[0] : 'User');
  const sanitize = (v) => (v == null ? '' : String(v).trim());

  function expectedNormalize(u, p = {}) {
    return {
      uid: u.uid,
      id: u.uid,
      name: p.name || u.displayName || localPart(u),
      email: p.email || u.email || '',
      avatar: p.avatar || u.photoURL || avatarDataUrl(u.uid),
    };
  }

  /** F's ensureUserProfile: the repair payload when the doc is missing. */
  function expectedRepair(u) {
    return {
      uid: u.uid,
      name: sanitize(u.displayName) || localPart(u),
      email: u.email,
      avatar: u.photoURL || avatarDataUrl(u.uid),
      createdAt: '__server_timestamp__',
    };
  }

  const authUserArb = fc.record({
    uid: fc.constantFrom('uid-a', 'uid-b', 'uid-c'),
    email: fc.constantFrom(null, '', 'ana.smith@example.com', 'x@y.z'),
    displayName: fc.constantFrom(null, '', '   ', ' Dee ', 'Dee'),
    photoURL: fc.constantFrom(null, '', 'https://photos.example/p.png'),
  });
  const profileDocArb = fc.option(
    fc.record(
      {
        uid: fc.constantFrom('uid-a', 'uid-b'),
        name: fc.constantFrom('', 'Pat', '  Pat  '),
        email: fc.constantFrom('', 'pat@example.com'),
        avatar: fc.constantFrom('', 'data:image/svg+xml;base64,AAAA'),
        createdAt: fc.constant('ts'),
      },
      { requiredKeys: [] }
    ),
    { nil: undefined }
  );

  async function runSignIn(path, authUser, profileDoc) {
    const user = { ...authUser };
    if (profileDoc !== undefined) profileDocs.set(user.uid, profileDoc);
    if (path === 'email') {
      signInWithEmailAndPassword.mockImplementation(async () => ({ user }));
      return { user, result: await drive(signIn('any@example.com', 'pw')) };
    }
    if (path === 'popup') {
      return { user, result: await drive(startWebGoogleSignIn(user)) };
    }
    return { user, result: await drive(startNativeGoogleSignIn(user)) };
  }

  function assertSignIn({ user, result }, profileDoc, ctx) {
    if (profileDoc === undefined) {
      const repair = expectedRepair(user);
      expect(setDocCalls.length, `one repair write (${ctx})`).toBe(1);
      expect(setDocCalls[0].ref, ctx).toMatchObject({ collection: 'users', id: user.uid });
      expect(setDocCalls[0].data, `repaired profile (${ctx})`).toEqual(repair);
      expect(setDocCalls[0].options, ctx).toEqual({ merge: true });
      expect(result, `delivered user (${ctx})`).toEqual(
        expectedNormalize(user, { name: repair.name, email: repair.email, avatar: repair.avatar })
      );
    } else {
      expect(setDocCalls.length, `no write for a present profile (${ctx})`).toBe(0);
      expect(result, `delivered user (${ctx})`).toEqual(expectedNormalize(user, profileDoc));
    }
  }

  it('recorded examples: complete profile, missing doc, missing name, missing avatar', async () => {
    const authUser = { uid: 'uid-a', email: 'ana.smith@example.com', displayName: null, photoURL: null };

    let r = await runSignIn('email', authUser, { name: 'Ana', email: 'ana@x.io', avatar: 'data:a' });
    expect(r.result).toEqual({ uid: 'uid-a', id: 'uid-a', name: 'Ana', email: 'ana@x.io', avatar: 'data:a' });
    expect(setDocCalls).toEqual([]);

    profileDocs.clear();
    r = await runSignIn('email', authUser, undefined);
    expect(r.result).toEqual({
      uid: 'uid-a',
      id: 'uid-a',
      name: 'ana.smith',
      email: 'ana.smith@example.com',
      avatar: avatarDataUrl('uid-a'),
    });
    expect(setDocCalls.map((c) => c.data)).toEqual([
      { uid: 'uid-a', name: 'ana.smith', email: 'ana.smith@example.com', avatar: avatarDataUrl('uid-a'), createdAt: '__server_timestamp__' },
    ]);

    setDocCalls.length = 0;
    profileDocs.clear();
    r = await runSignIn('google', { ...authUser, displayName: 'Ana G', photoURL: 'https://g/p.png' }, { avatar: 'data:b' });
    expect(r.result).toEqual({ uid: 'uid-a', id: 'uid-a', name: 'Ana G', email: 'ana.smith@example.com', avatar: 'data:b' });

    profileDocs.clear();
    r = await runSignIn('google', { ...authUser, displayName: 'Ana G', photoURL: 'https://g/p.png' }, { name: 'Ana' });
    expect(r.result).toEqual({ uid: 'uid-a', id: 'uid-a', name: 'Ana', email: 'ana.smith@example.com', avatar: 'https://g/p.png' });
    expect(setDocCalls).toEqual([]);
  });

  it('sign-in and Google sign-in: repaired profile and delivered user match F for any profile doc', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('email', 'google', 'popup'), authUserArb, profileDocArb, async (path, authUser, profileDoc) => {
        setDocCalls.length = 0;
        profileDocs.clear();
        pendingReads.length = 0;
        const run = await runSignIn(path, authUser, profileDoc);
        assertSignIn(run, profileDoc, `path=${path} user=${JSON.stringify(authUser)} doc=${JSON.stringify(profileDoc)}`);
      }),
      { numRuns: 150 }
    );
  });

  it('restore: one delivery; a missing profile is recreated as sign-in does, a present one is not written', async () => {
    await fc.assert(
      fc.asyncProperty(authUserArb, profileDocArb, async (authUser, profileDoc) => {
        setDocCalls.length = 0;
        profileDocs.clear();
        pendingReads.length = 0;
        authListeners.clear();
        if (profileDoc !== undefined) profileDocs.set(authUser.uid, profileDoc);

        const delivered = [];
        const unsubscribe = subscribeAuthState((u) => delivered.push(u));
        const user = { ...authUser };
        emitAuth(user);
        for (let i = 0; i < 5; i += 1) {
          await flush();
          while (pendingReads.length > 0) pendingReads.shift().resolve();
        }
        await flush();
        unsubscribe();
        emitAuth(null);

        const ctx = `user=${JSON.stringify(authUser)} doc=${JSON.stringify(profileDoc)}`;
        if (profileDoc === undefined) {
          const repair = expectedRepair(user);
          expect(delivered, `deliveries (${ctx})`).toEqual([
            expectedNormalize(user, { name: repair.name, email: repair.email, avatar: repair.avatar }),
          ]);
          expect(setDocCalls.length, `one repair write (${ctx})`).toBe(1);
          expect(setDocCalls[0].ref, ctx).toMatchObject({ collection: 'users', id: user.uid });
          expect(setDocCalls[0].data, `repaired profile (${ctx})`).toEqual(repair);
          expect(setDocCalls[0].options, ctx).toEqual({ merge: true });
        } else {
          expect(delivered, `deliveries (${ctx})`).toEqual([expectedNormalize(user, profileDoc)]);
          expect(setDocCalls, `no write on restore (${ctx})`).toEqual([]);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('sign-up returns the chosen name and avatar seed (uid when the seed is blank)', async () => {
    await fc.assert(
      fc.asyncProperty(
        authUserArb,
        fc.constantFrom('Ana', '  Ana  ', '', '   '),
        fc.option(fc.constantFrom('seed-1', ' seed-2 ', '', '   '), { nil: undefined }),
        async (authUser, displayName, seed) => {
          setDocCalls.length = 0;
          pendingReads.length = 0;
          const user = { ...authUser };
          createUserWithEmailAndPassword.mockImplementation(async () => ({ user }));

          const result = await drive(signUp(user.email, 'pw-123456', displayName, seed));

          const name = sanitize(displayName) || localPart(user);
          const avatar = avatarDataUrl(typeof seed === 'string' && seed.trim() !== '' ? seed : user.uid);
          const ctx = `user=${JSON.stringify(authUser)} name=${JSON.stringify(displayName)} seed=${JSON.stringify(seed)}`;
          expect(result, `returned user (${ctx})`).toEqual(expectedNormalize(user, { name, email: user.email, avatar }));
          expect(updateProfile, ctx).toHaveBeenLastCalledWith(user, { displayName: name, photoURL: avatar });
          expect(setDocCalls.map((c) => c.data), `profile write (${ctx})`).toEqual([
            { uid: user.uid, name, email: user.email, avatar, createdAt: '__server_timestamp__' },
          ]);
        }
      ),
      { numRuns: 60 }
    );
  });
});

/**
 * Google sign-in runs Firebase's popup flow in a browser and the native bridge
 * on the packaged app; on native the bridge's ID token is exchanged through the
 * web SDK.
 */
describe('signInWithGoogle: web popup and native', () => {
  /** Runs `promise`, answering every profile read as it appears. */
  async function settle(promise) {
    for (let i = 0; i < 20 && pendingReads.length === 0; i += 1) await flush();
    while (pendingReads.length > 0) pendingReads.shift().resolve();
    return promise;
  }

  it('on web, signs in through signInWithPopup with a Google provider and the popup resolver', async () => {
    const user = fakeUser('uid-w');
    profileDocs.set(user.uid, { name: 'W', email: user.email, avatar: 'data:w' });

    const result = await settle(startWebGoogleSignIn(user));

    expect(signInWithPopup).toHaveBeenCalledTimes(1);
    const [authArg, providerArg, resolverArg] = signInWithPopup.mock.calls[0];
    expect(authArg).toBe(auth);
    expect(providerArg).toBeInstanceOf(GoogleAuthProvider);
    expect(resolverArg).toBe(browserPopupRedirectResolver);
    expect(nativeAuthPlugin.signInWithGoogle).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
    expect(result).toEqual({ uid: 'uid-w', id: 'uid-w', name: 'W', email: user.email, avatar: 'data:w' });
  });

  it('on web, creates the profile document on first sign-in', async () => {
    setDoc.mockImplementation(async () => {});
    const user = { uid: 'uid-new', email: 'new.person@example.com', displayName: 'New Person', photoURL: null };

    const result = await settle(startWebGoogleSignIn(user));

    expect(setDoc).toHaveBeenCalledTimes(1);
    const [ref, data, options] = setDoc.mock.calls[0];
    expect(ref).toMatchObject({ collection: 'users', id: 'uid-new' });
    expect(data).toEqual({
      uid: 'uid-new',
      name: 'New Person',
      email: 'new.person@example.com',
      avatar: avatarDataUrl('uid-new'),
      createdAt: '__server_timestamp__',
    });
    expect(options).toEqual({ merge: true });
    expect(result).toEqual({
      uid: 'uid-new',
      id: 'uid-new',
      name: 'New Person',
      email: 'new.person@example.com',
      avatar: avatarDataUrl('uid-new'),
    });
  });

  it('on web, propagates a popup rejection unchanged and writes nothing', async () => {
    const error = Object.assign(new Error('Firebase: Error (auth/popup-closed-by-user).'), {
      code: 'auth/popup-closed-by-user',
    });
    signInWithPopup.mockRejectedValue(error);

    await expect(signInWithGoogle()).rejects.toBe(error);
    expect(setDoc).not.toHaveBeenCalled();
    expect(pendingReads).toEqual([]);
  });

  it('on native, exchanges the bridge ID token through signInWithCredential on the web auth', async () => {
    const user = fakeUser('uid-g');
    profileDocs.set(user.uid, { name: 'G', email: user.email, avatar: 'data:g' });

    const promise = startNativeGoogleSignIn(user);
    for (let i = 0; i < 20 && pendingReads.length === 0; i += 1) await flush();
    while (pendingReads.length > 0) pendingReads.shift().resolve();
    const result = await promise;

    // `registerPlugin` is memoized, so whether it runs here depends on test order;
    // what matters is that the call reaches the registered bridge.
    expect(registerPlugin.mock.calls.every(([name]) => name === 'FirebaseAuthentication')).toBe(true);
    expect(nativeAuthPlugin.signInWithGoogle).toHaveBeenCalledTimes(1);
    expect(GoogleAuthProvider.credential).toHaveBeenCalledWith('google-id-token');
    expect(signInWithCredential).toHaveBeenCalledWith(auth, { __googleCredential: 'google-id-token' });
    expect(result).toMatchObject({ uid: 'uid-g', name: 'G' });
  });
});

/**
 * Token capture runs in the background after every sign-in path. Whatever it
 * does, including throwing synchronously from the messaging SDK, the auth call
 * still resolves with the signed-in user and nothing is left unhandled.
 */
describe('background FCM capture never fails an auth flow', () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setDoc.mockImplementation(async () => {});
    updateProfile.mockImplementation(async () => {});
    updateDoc.mockImplementation(async () => {});
    messaging.isSupported.mockImplementation(async () => true);
    messaging.getMessaging.mockImplementation(() => ({ __messaging: true }));
    messaging.getToken.mockImplementation(async () => 'web-token');
  });

  afterEach(() => {
    warnSpy.mockRestore();
    messaging.isSupported.mockImplementation(async () => false);
  });

  /** Runs `promise`, answering profile reads, then lets the background capture finish. */
  async function settleWithCapture(promise) {
    let done = false;
    promise.finally(() => {
      done = true;
    }).catch(() => {});
    for (let i = 0; i < 20 && !done; i += 1) {
      await flush();
      while (pendingReads.length > 0) pendingReads.shift().resolve();
    }
    const result = await promise;
    for (let i = 0; i < 5; i += 1) await flush();
    return result;
  }

  function runPath(path, user) {
    profileDocs.set(user.uid, { name: 'P', email: user.email, avatar: 'data:p' });
    // Signed in, so the token write passes `requireAuth` on the success path.
    auth.currentUser = user;
    if (path === 'signIn') {
      signInWithEmailAndPassword.mockImplementation(async () => ({ user }));
      return signIn(user.email, 'pw-123456');
    }
    if (path === 'signUp') {
      createUserWithEmailAndPassword.mockImplementation(async () => ({ user }));
      return signUp(user.email, 'pw-123456', 'P', 'seed');
    }
    return startWebGoogleSignIn(user);
  }

  const boom = () => {
    throw new Error('sync boom');
  };
  const failures = [
    // [label, arrange, warns]: a throwing `isSupported` reads as "unsupported", so no warning.
    ['the native token bridge rejects', () => getNativeFcmToken.mockRejectedValueOnce(new Error('bridge down')), true],
    ['isSupported throws synchronously', () => messaging.isSupported.mockImplementation(boom), false],
    ['getMessaging throws synchronously', () => messaging.getMessaging.mockImplementation(boom), true],
    ['getToken throws synchronously', () => messaging.getToken.mockImplementation(boom), true],
    ['getToken rejects', () => messaging.getToken.mockRejectedValue(new Error('messaging/token-subscribe-failed')), true],
    ['the token write rejects', () => updateDoc.mockRejectedValue(new Error('permission-denied')), true],
  ];

  it('registers the web token without warnings when capture succeeds', async () => {
    const user = fakeUser('uid-ok');

    const result = await settleWithCapture(runPath('signIn', user));

    expect(result).toMatchObject({ uid: 'uid-ok' });
    expect(updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'users', id: 'uid-ok' }),
      { fcmTokens: { __arrayUnion: ['web-token'] } }
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  for (const path of ['signIn', 'signUp', 'signInWithGoogle']) {
    it.each(failures)(`${path} resolves when %s`, async (_label, arrange, warns) => {
      arrange();
      const user = fakeUser(`uid-${path}`);

      const result = await settleWithCapture(runPath(path, user));

      expect(result).toMatchObject({ uid: user.uid });
      if (warns) {
        expect(warnSpy).toHaveBeenCalledWith('FCM token capture skipped:', expect.any(Error));
      } else {
        expect(warnSpy).not.toHaveBeenCalled();
        expect(updateDoc).not.toHaveBeenCalled();
      }
    });
  }

  it('warns once and stops web capture when messaging IndexedDB fails', async () => {
    const idbError = Object.assign(
      new Error("Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing."),
      { name: 'InvalidStateError' }
    );
    messaging.getToken.mockRejectedValue(idbError);

    const first = await settleWithCapture(runPath('signIn', fakeUser('uid-idb-1')));
    const second = await settleWithCapture(runPath('signInWithGoogle', fakeUser('uid-idb-2')));

    expect(first).toMatchObject({ uid: 'uid-idb-1' });
    expect(second).toMatchObject({ uid: 'uid-idb-2' });
    expect(messaging.getToken).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][1]).toBe(idbError);
    expect(updateDoc).not.toHaveBeenCalled();
  });
});

/**
 * A restored session whose `users/{uid}` document is gone (a wiped database):
 * the profile is recreated before the device token is recorded on it, and the user
 * is delivered without waiting on that write.
 */
describe('restore with a missing profile document', () => {
  async function drain() {
    for (let i = 0; i < 6; i += 1) {
      await flush();
      while (pendingReads.length > 0) pendingReads.shift().resolve();
    }
  }

  it('recreates the profile, then registers the FCM token on it', async () => {
    getNativeFcmToken.mockResolvedValue('device-token');
    const delivered = [];
    const unsubscribe = subscribeAuthState((u) => delivered.push(u));
    const user = fakeUser('uid-wiped');
    emitAuth(user);
    await drain();
    unsubscribe();

    expect(delivered).toEqual([
      { uid: 'uid-wiped', id: 'uid-wiped', name: 'uid-wiped', email: 'uid-wiped@example.com', avatar: avatarDataUrl('uid-wiped') },
    ]);
    expect(setDoc).toHaveBeenCalledTimes(1);
    expect(setDoc.mock.calls[0][0]).toMatchObject({ collection: 'users', id: 'uid-wiped' });
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc.mock.calls[0]).toEqual([
      expect.objectContaining({ collection: 'users', id: 'uid-wiped' }),
      { fcmTokens: { __arrayUnion: ['device-token'] } },
    ]);
    expect(setDoc.mock.invocationCallOrder[0]).toBeLessThan(updateDoc.mock.invocationCallOrder[0]);
  });

  it('delivers the user while the repair write is still pending, and registers once it lands', async () => {
    getNativeFcmToken.mockResolvedValue('device-token');
    let land;
    setDoc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = resolve;
        })
    );
    const delivered = [];
    const unsubscribe = subscribeAuthState((u) => delivered.push(u ? u.uid : null));
    emitAuth(fakeUser('uid-offline'));
    await drain();
    expect(delivered).toEqual(['uid-offline']);
    expect(updateDoc).not.toHaveBeenCalled();

    land();
    await drain();
    unsubscribe();
    expect(updateDoc).toHaveBeenCalledTimes(1);
  });

  it('does not write a profile while a sign-up is writing its own', async () => {
    const user = fakeUser('uid-new');
    let releaseSetDoc;
    setDoc.mockImplementation(
      (ref, data) =>
        new Promise((resolve) => {
          releaseSetDoc = () => {
            profileDocs.set(ref.id, data);
            resolve();
          };
        })
    );
    createUserWithEmailAndPassword.mockImplementation(async () => {
      emitAuth(user);
      return { user };
    });
    const unsubscribe = subscribeAuthState(() => {});
    const signUpPromise = signUp(user.email, 'pw-123456', 'Neo', 'seed');
    await drain();
    expect(setDoc).toHaveBeenCalledTimes(1);
    releaseSetDoc();
    await signUpPromise;
    await drain();
    unsubscribe();
    expect(setDoc).toHaveBeenCalledTimes(1);
    expect(setDoc.mock.calls[0][1]).toMatchObject({ name: 'Neo', avatar: avatarDataUrl('seed') });
  });
});
