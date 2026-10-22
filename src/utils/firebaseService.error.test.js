import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit tests for the Firebase_Service error paths (task 9.3).
 *
 * These cover two acceptance criteria that are about what the service does NOT
 * do on failure:
 *  - Requirement 2.5: a rejected Firebase write surfaces as a rejected promise
 *    and returns NO fabricated success object.
 *  - Requirement 4.6: a missing full-size image document makes `loadFullImage`
 *    fall back to the thumbnail and complete without raising an error.
 *
 * Every external dependency is mocked so the tests exercise only the service's
 * own control flow: the Firestore SDK (`firebase/firestore`), the app's Firebase
 * singletons (`../firebase`), the image optimizer, the security validator, and
 * the snap model.
 */

// --- Mock the Firebase app singletons. `auth.currentUser` is mutated per-test. ---
vi.mock('../firebase', () => ({
  auth: { currentUser: null },
  db: { __db: true },
}));

// --- Mock the Firestore SDK surface the service imports. ---
vi.mock('firebase/firestore', () => ({
  // `collection(db, name)` returns a tagged handle; `doc()` reads the tag.
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  // `doc(collectionRef)` mints an auto-id ref; `doc(db, name, id)` addresses a
  // specific document. Both return a fresh, identity-stable object per call so
  // the service can hold one ref and reuse it (setDoc then deleteDoc).
  doc: vi.fn((...args) => {
    if (args.length === 1) {
      return { __ref: true, collection: args[0] && args[0].name, id: 'generated-snap-id' };
    }
    const [, collectionName, id] = args;
    return { __ref: true, collection: collectionName, id };
  }),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(() => '__server_timestamp__'),
  arrayUnion: vi.fn(),
}));

// --- Mock firebase/auth so the module loads (its functions are unused here). ---
vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  onAuthStateChanged: vi.fn(),
}));

// --- Mock the pure helpers so publishSnap's guards always pass in these tests. ---
vi.mock('./securityValidator', () => ({
  sanitizeInput: vi.fn((value) => (value == null ? '' : String(value))),
  validateDataUrl: vi.fn(() => ({ valid: true })),
}));

vi.mock('./imageOptimizer', () => ({
  makeSnapPayload: vi.fn(async () => ({ thumb: 'thumb-b64', full: 'full-b64' })),
  estimateBase64Bytes: vi.fn(() => 100), // well under both caps
  THUMB_MAX_BYTES: 64 * 1024,
  FULL_MAX_BYTES: 300 * 1024,
}));

vi.mock('./snapModel', () => ({
  normalizeSnap: vi.fn((id, data) => ({ id, ...data })),
  fromFirestoreSnap: vi.fn((id, data) => ({ id, ...data })),
  VALID_FILTER_STYLES: ['normal', 'warm', 'vintage', 'mono'],
}));

import { auth } from '../firebase';
import { setDoc, getDoc, deleteDoc } from 'firebase/firestore';
import { publishSnap, loadFullImage } from './firebaseService';

const AUTHED_USER = { uid: 'user-1', name: 'Alice', email: 'alice@example.com' };

const VALID_INPUT = {
  circleId: 'circle-1',
  caption: 'hello',
  filterStyle: 'normal',
  imageDataUrl: 'data:image/png;base64,AAAA',
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.currentUser = { uid: AUTHED_USER.uid };
});

afterEach(() => {
  auth.currentUser = null;
});

describe('publishSnap error paths (Requirement 2.5)', () => {
  it('rejects and fabricates no success object when the snaps write fails', async () => {
    const writeError = new Error('permission-denied: snaps write rejected');
    setDoc.mockRejectedValueOnce(writeError);

    let resolved;
    let caught;
    try {
      resolved = await publishSnap(VALID_INPUT, AUTHED_USER);
    } catch (error) {
      caught = error;
    }

    // The failure surfaces as a rejected promise...
    expect(caught).toBe(writeError);
    // ...and no fabricated success object is produced.
    expect(resolved).toBeUndefined();
    // Only the snaps write was attempted; the image write never ran.
    expect(setDoc).toHaveBeenCalledTimes(1);
    // Nothing to roll back because the first write never landed.
    expect(deleteDoc).not.toHaveBeenCalled();
  });

  it('rejects and deletes the orphaned snaps doc when the snapImages write fails (Requirement 2.8)', async () => {
    const imageError = new Error('unavailable: snapImages write rejected');
    // First write (snaps/{id}) succeeds; second write (snapImages/{id}) fails.
    setDoc.mockResolvedValueOnce(undefined).mockRejectedValueOnce(imageError);
    deleteDoc.mockResolvedValueOnce(undefined);

    let resolved;
    let caught;
    try {
      resolved = await publishSnap(VALID_INPUT, AUTHED_USER);
    } catch (error) {
      caught = error;
    }

    // The original image-write failure is surfaced, not swallowed or replaced.
    expect(caught).toBe(imageError);
    expect(resolved).toBeUndefined();

    // Both writes were attempted.
    expect(setDoc).toHaveBeenCalledTimes(2);

    // The orphaned snaps/{id} doc is rolled back with the exact ref that was
    // written, so no snap is left without its image document.
    const snapRefWritten = setDoc.mock.calls[0][0];
    expect(deleteDoc).toHaveBeenCalledTimes(1);
    expect(deleteDoc).toHaveBeenCalledWith(snapRefWritten);
    expect(snapRefWritten.collection).toBe('snaps');
  });
});

describe('loadFullImage fallback (Requirement 4.6)', () => {
  it('falls back to the thumbnail and completes without error when the image doc is missing', async () => {
    // First read: snapImages/{id} is missing.
    // Second read: snaps/{id} exists and carries the thumbnail.
    getDoc
      .mockResolvedValueOnce({ exists: () => false })
      .mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ thumbData: 'thumb-data-url' }),
      });

    const result = await loadFullImage('snap-1');

    expect(result).toBe('thumb-data-url');
    expect(getDoc).toHaveBeenCalledTimes(2);
  });

  it('returns an empty string without error when neither the image nor the thumbnail exists', async () => {
    getDoc
      .mockResolvedValueOnce({ exists: () => false })
      .mockResolvedValueOnce({ exists: () => false });

    const result = await loadFullImage('snap-missing');

    expect(result).toBe('');
    expect(getDoc).toHaveBeenCalledTimes(2);
  });
});
