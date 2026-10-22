import { beforeEach, describe, expect, it, vi } from 'vitest';
/**
 * Unit tests for `leaveSoleMemberCircle`: it removes exactly the signed-in uid
 * from the circle with `arrayRemove`, and refuses to run without a session.
 *
 * **Validates: Requirements 2.14**
 */
vi.mock('../firebase', () => ({
  app: { __app: true },
  auth: { currentUser: null },
  db: { __db: true },
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn((_db, collectionName, id) => ({ __ref: true, collection: collectionName, id })),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  deleteDoc: vi.fn(),
  updateDoc: vi.fn(async () => undefined),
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

import { auth } from '../firebase';
import { updateDoc } from 'firebase/firestore';
import { leaveSoleMemberCircle } from './firebaseService';

beforeEach(() => {
  vi.clearAllMocks();
  auth.currentUser = null;
});

describe('leaveSoleMemberCircle', () => {
  it('removes the signed-in uid from the circle with arrayRemove', async () => {
    auth.currentUser = { uid: 'user-1' };

    await leaveSoleMemberCircle('XXXXXX');

    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc).toHaveBeenCalledWith(
      { __ref: true, collection: 'circles', id: 'XXXXXX' },
      { memberIds: { __arrayRemove: ['user-1'] } }
    );
  });

  it('requires a signed-in user and writes nothing without one', async () => {
    await expect(leaveSoleMemberCircle('XXXXXX')).rejects.toThrow(/signed in/i);
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('surfaces a denied or failed write as an error', async () => {
    auth.currentUser = { uid: 'user-1' };
    updateDoc.mockRejectedValueOnce(new Error('permission-denied'));

    await expect(leaveSoleMemberCircle('XXXXXX')).rejects.toThrow(/Could not leave your previous circle/);
  });
});
