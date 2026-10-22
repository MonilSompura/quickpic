/**
 * useCircle — the app's single source of truth for circle membership.
 *
 * The app deliberately has no multi-circle switching UI: it always operates on
 * the user's *first* circle, defined as the earliest-created circle the user
 * belongs to (Requirement 15.4). This hook owns that selection plus the
 * create/join flows and the "you belong to no circle yet" prompt state, so
 * `App.jsx` holds no local circle state of its own (Requirement 10.6).
 *
 * Lifecycle:
 * - While `user` is present, it subscribes via `subscribeCircles(uid, cb)` and
 *   keeps `circles` in sync in realtime. The listener is torn down on unmount
 *   and whenever the user changes, and a `mounted` guard prevents any state
 *   update after unmount.
 * - `needsCircle` becomes true once the initial load has settled and the user
 *   belongs to no circle, so the shell can render the create-or-join prompt
 *   (Requirement 15.5).
 *
 * Create/join surface their own `creating`/`joining`/`error` state. On failure
 * the error is captured and exposed while `circle`/`circles` are left untouched,
 * so the current view survives a bad invite code or a denied write
 * (Requirement 15.6).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createCircle as createCircleService,
  joinCircleByCode as joinCircleByCodeService,
  subscribeCircles,
} from '../utils/firebaseService';

/**
 * Converts a Firestore `createdAt` value (Timestamp, `{ seconds }`, epoch ms, or
 * ISO string) to epoch milliseconds for client-side ordering. Missing or
 * unparseable values sort first (treated as epoch 0) so a circle mid-write never
 * jumps ahead of an established one. Mirrors the service's own helper so the
 * hook's "earliest first" selection does not depend on the service's ordering.
 *
 * @param {unknown} value
 * @returns {number}
 */
function createdAtToMillis(value) {
  if (value && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  if (value && typeof value.seconds === 'number') {
    return value.seconds * 1000;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

const EMPTY_CIRCLES = Object.freeze([]);

/**
 * Returns a new array of circles ordered by creation time, earliest first.
 * Pure — the input array is not mutated.
 *
 * @param {Array<Object>} circles
 * @returns {Array<Object>}
 */
function sortByCreatedAtAscending(circles) {
  return [...circles].sort(
    (a, b) => createdAtToMillis(a && a.createdAt) - createdAtToMillis(b && b.createdAt)
  );
}

/**
 * @typedef {Object} UseCircleResult
 * @property {Object|null} circle       the earliest-created circle, or null
 * @property {Array<Object>} circles    all circles the user belongs to, earliest first
 * @property {string|null} partnerUid   the other member's uid, or null if alone
 * @property {boolean} loading          true until the first snapshot settles
 * @property {boolean} needsCircle      true when the user belongs to no circle
 * @property {boolean} creating         a createCircle call is in flight
 * @property {boolean} joining          a joinCircle call is in flight
 * @property {Error|null} error         the last create/join failure, or null
 * @property {(name: string) => Promise<Object|null>} createCircle
 * @property {(code: string) => Promise<Object|null>} joinCircle
 * @property {() => void} clearError
 */

/**
 * @param {{ uid: string }|null} user the authenticated user, or null when signed out
 * @returns {UseCircleResult}
 */
export function useCircle(user) {
  const uid = user ? user.uid : null;

  // The first snapshot of the current subscription, as `{ uid, circles }`, or
  // null until it arrives. It is dropped whenever the uid changes, so a return
  // to a previous uid waits for its new subscription rather than reusing an
  // old result.
  const [snapshot, setSnapshot] = useState(null);
  const [snapshotForUid, setSnapshotForUid] = useState(uid);
  if (snapshotForUid !== uid) {
    setSnapshotForUid(uid);
    setSnapshot(null);
  }

  const [creating, setCreating] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState(null);

  // Guards every setState so a resolved promise or a late snapshot cannot update
  // state after the component has unmounted.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!uid) {
      return undefined;
    }

    let active = true;
    const unsubscribe = subscribeCircles(uid, (nextCircles) => {
      if (!active || !mountedRef.current) {
        return;
      }
      setSnapshot({
        uid,
        circles: sortByCreatedAtAscending(Array.isArray(nextCircles) ? nextCircles : []),
      });
    });

    return () => {
      active = false;
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [uid]);

  // Loading until the current subscription delivers its first snapshot. Signed
  // out is never loading. Circles from a previous uid are never shown.
  const arrived = Boolean(uid) && snapshotForUid === uid && snapshot !== null && snapshot.uid === uid;
  const loading = Boolean(uid) && !arrived;
  const circles = arrived ? snapshot.circles : EMPTY_CIRCLES;

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const createCircle = useCallback(
    async (name) => {
      if (!uid) {
        return null;
      }
      setCreating(true);
      setError(null);
      try {
        const created = await createCircleService(name, uid);
        // The realtime listener will deliver the new circle; nothing else to do.
        return created;
      } catch (err) {
        // Surface the failure but leave circle/circles untouched (Req 15.6).
        if (mountedRef.current) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setCreating(false);
        }
      }
    },
    [uid]
  );

  const joinCircle = useCallback(
    async (code) => {
      if (!uid) {
        return null;
      }
      setJoining(true);
      setError(null);
      try {
        const joined = await joinCircleByCodeService(code, uid);
        return joined;
      } catch (err) {
        // A malformed/unknown code or a full circle surfaces here while the
        // current view and state are preserved (Req 15.6).
        if (mountedRef.current) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setJoining(false);
        }
      }
    },
    [uid]
  );

  // The first circle is the earliest-created one (Req 15.4). `circles` is kept
  // sorted ascending, so the head is that circle.
  const circle = circles.length > 0 ? circles[0] : null;

  // The OTHER member's uid, or null when nobody has joined yet.
  //
  // A circle holds exactly two people, so this is simply "the member who is not
  // me". It drives the widget's snap filter: your home screen shows your partner's
  // photo, never your own. `null` is meaningful and distinct from `undefined` — it
  // means "no partner yet", which tells `useLatestSnap` to watch nothing rather
  // than falling back to showing your own snap.
  const partnerUid = uid && circle && Array.isArray(circle.memberIds)
    ? circle.memberIds.find((memberId) => memberId && memberId !== uid) || null
    : null;

  // Only prompt once we have an authenticated user, the initial load has
  // settled, and there is genuinely no circle (Req 15.5).
  const needsCircle = Boolean(uid) && !loading && circles.length === 0;

  return {
    circle,
    circles,
    partnerUid,
    loading,
    needsCircle,
    creating,
    joining,
    error,
    createCircle,
    joinCircle,
    clearError,
  };
}
