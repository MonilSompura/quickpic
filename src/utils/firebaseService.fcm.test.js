import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit tests for FCM token registration in the Firebase_Service (task 22.1).
 *
 * Covers Requirement 16.2's client half: a device token is recorded onto
 * `users/{uid}.fcmTokens` via `arrayUnion` (idempotent, additive), requires an
 * authenticated session, and validates its inputs. Also covers the graceful
 * guard in `captureAndRegisterFcmToken` when messaging is unavailable (e.g. a
 * plain browser without the native bridge) — it must resolve to null and never
 * throw, so it cannot break sign-in.
 *
 * Every external dependency is mocked so only the service's own control flow is
 * exercised, mirroring firebaseService.error.test.js.
 */

// --- Mock the Firebase app singletons. `auth.currentUser` is mutated per-test. ---
vi.mock('../firebase', () => ({
  app: { __app: true },
  auth: { currentUser: null },
  db: { __db: true },
}));

// --- Mock the Firestore SDK surface the service imports. ---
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
  updateDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(() => '__server_timestamp__'),
  // Tag the token so the write payload can be asserted.
  arrayUnion: vi.fn((...values) => ({ __arrayUnion: values })),
}));

// --- Mock firebase/auth so the module loads (its functions are unused here). ---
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

// --- Mock firebase/messaging so the dynamic import in captureAndRegisterFcmToken
//     resolves deterministically without a browser/service-worker environment. ---
const isSupportedMock = vi.fn();
const getTokenMock = vi.fn();
const onMessageMock = vi.fn();
vi.mock('firebase/messaging', () => ({
  getMessaging: vi.fn(() => ({ __messaging: true })),
  getToken: (...args) => getTokenMock(...args),
  isSupported: (...args) => isSupportedMock(...args),
  onMessage: (...args) => onMessageMock(...args),
}));

// --- Mock the pure helpers so the module's other imports resolve. ---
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
import { doc, updateDoc, arrayUnion } from 'firebase/firestore';
import { registerFcmToken, captureAndRegisterFcmToken } from './firebaseService';

beforeEach(() => {
  vi.clearAllMocks();
  auth.currentUser = { uid: 'user-1' };
});

afterEach(() => {
  auth.currentUser = null;
});

describe('registerFcmToken (Requirement 16.2)', () => {
  it('appends the token to users/{uid}.fcmTokens with arrayUnion', async () => {
    updateDoc.mockResolvedValueOnce(undefined);

    await registerFcmToken('user-1', 'token-abc');

    // Wrote to the correct user document.
    const userRef = doc.mock.results.find((r) => r.value.collection === 'users').value;
    expect(userRef.id).toBe('user-1');

    // Used arrayUnion with the token so the write is additive and idempotent.
    expect(arrayUnion).toHaveBeenCalledWith('token-abc');
    expect(updateDoc).toHaveBeenCalledTimes(1);
    const [, payload] = updateDoc.mock.calls[0];
    expect(payload).toEqual({ fcmTokens: { __arrayUnion: ['token-abc'] } });
  });

  it('rejects when there is no authenticated session', async () => {
    auth.currentUser = null;
    await expect(registerFcmToken('user-1', 'token-abc')).rejects.toThrow(/signed in/i);
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('rejects when the uid is missing', async () => {
    await expect(registerFcmToken('', 'token-abc')).rejects.toThrow(/uid is required/i);
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('rejects when the token is missing', async () => {
    await expect(registerFcmToken('user-1', '')).rejects.toThrow(/token is required/i);
    expect(updateDoc).not.toHaveBeenCalled();
  });
});

describe('captureAndRegisterFcmToken graceful guard (Requirement 16.2)', () => {
  it('resolves to null without writing when messaging is unsupported', async () => {
    isSupportedMock.mockResolvedValueOnce(false);

    const result = await captureAndRegisterFcmToken('user-1');

    expect(result).toBeNull();
    expect(getTokenMock).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('registers and returns the token when messaging yields one', async () => {
    isSupportedMock.mockResolvedValueOnce(true);
    getTokenMock.mockResolvedValueOnce('device-token-xyz');
    updateDoc.mockResolvedValueOnce(undefined);

    const result = await captureAndRegisterFcmToken('user-1');

    expect(result).toBe('device-token-xyz');
    expect(arrayUnion).toHaveBeenCalledWith('device-token-xyz');
    expect(updateDoc).toHaveBeenCalledTimes(1);
  });

  it('never throws when token acquisition fails, resolving to null', async () => {
    isSupportedMock.mockResolvedValueOnce(true);
    getTokenMock.mockRejectedValueOnce(new Error('no service worker'));

    const result = await captureAndRegisterFcmToken('user-1');

    expect(result).toBeNull();
    expect(updateDoc).not.toHaveBeenCalled();
  });
});

describe('handleForegroundPush: love pushes drop the cached love reads', () => {
  it.each(['note', 'memory', 'reaction', 'unlock'])('a %s push clears that circle\'s freshness keys', async (type) => {
    const { handleForegroundPush } = await import('./firebaseService');
    localStorage.setItem('snapit.loveRead.C1.loveNotes', '1');
    localStorage.setItem('snapit.loveRead.C2.loveNotes', '1');
    await handleForegroundPush({ type, circleId: 'C1', title: 'Hi' });
    expect(localStorage.getItem('snapit.loveRead.C1.loveNotes')).toBeNull();
    expect(localStorage.getItem('snapit.loveRead.C2.loveNotes')).toBe('1');
    localStorage.clear();
  });

  it('a snap push leaves them', async () => {
    const { handleForegroundPush } = await import('./firebaseService');
    localStorage.setItem('snapit.loveRead.C1.loveNotes', '1');
    await handleForegroundPush({ senderName: 'Her' });
    expect(localStorage.getItem('snapit.loveRead.C1.loveNotes')).toBe('1');
    localStorage.clear();
  });
});
