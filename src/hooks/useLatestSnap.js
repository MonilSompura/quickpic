/**
 * useLatestSnap (React hook)
 *
 * Owns the realtime "latest snap" state for a circle so that `App.jsx` holds no
 * local snap state (Requirement 10.6). It is a thin binding over
 * `subscribeLatestSnap` from the service layer, which is itself backed by a
 * Firestore `onSnapshot` listener.
 *
 * Behaviour:
 * - Subscribes in a `useEffect` keyed on `circleId`. A falsy `circleId` means
 *   there is nothing to watch (e.g. the user has no circle yet), so the hook
 *   resets to the empty state and does not subscribe.
 * - Delivers new snaps to consumers as they arrive (Requirements 4.2, 4.7).
 * - Dedupes re-deliveries. The listener includes metadata changes, so the same
 *   snap arrives again when only `fromCache` / `hasPendingWrites` flips. Snaps
 *   are never updated in place (an edit is delete + new snap) and the client SDK
 *   exposes no public `updateTime`, so `id` + `createdAt` time identifies a snap
 *   version: when it is unchanged the previous `snap` object is kept, and
 *   `fromServer` / `fromCache` are set only when they change. A metadata-only
 *   delivery that changes nothing exposed therefore causes no re-render.
 * - On a listener error, it surfaces the error while RETAINING the last
 *   delivered snap rather than clearing it (Requirement 4.8). The service
 *   re-passes the retained snap alongside the error; the hook simply leaves
 *   `snap` untouched on the error path.
 * - Cleans up by calling the unsubscribe function on unmount and whenever
 *   `circleId` changes, and guards against post-unmount state updates. Once
 *   unsubscribed, no further updates are applied (Requirement 4.3).
 * - Does NOT implement manual reconnect/backoff. The service re-subscribes
 *   after a listener error (Requirement 1.6).
 * - Does NOT touch the native widget cache. That moved to `useWidgetSync`, which
 *   needs the snap AND its reactions — and the reactions can only be looked up
 *   once this hook has produced the snap's id, so keeping the sync here created a
 *   circular dependency.
 */

import { useEffect, useState } from 'react';
import { subscribeLatestSnap } from '../utils/firebaseService';

/** Epoch ms of a snap's `createdAt`, or NaN when it is missing or unparseable. */
function createdAtTime(snap) {
  const value = snap.createdAt;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

/** True when `prev` and `next` are the same snap version (`id` + `createdAt` time). */
function sameVersion(prev, next) {
  if (prev === next) return true;
  if (!prev || !next || prev.id !== next.id) return false;
  const a = createdAtTime(prev);
  const b = createdAtTime(next);
  return a === b || (Number.isNaN(a) && Number.isNaN(b) && prev.createdAt === next.createdAt);
}

/**
 * Subscribes to the single most recent snap in a circle.
 *
 * @param {string} circleId the circle to watch; falsy means "do not subscribe"
 * @param {string|null|undefined} fromSenderId watch only this sender's snaps — the
 *   partner's uid, so your own snaps never land on your own widget. Pass `null` to
 *   mean "there is no partner yet" (nothing is watched); `undefined` watches the
 *   circle's latest snap from anyone.
 * @returns {{ snap: (import('../utils/snapModel').Snap|null), error: (Error|null), fromServer: boolean, fromCache: boolean }}
 *   `fromServer` is true when the current `snap` came from a server-confirmed
 *   snapshot for this circle and sender, and false before the first delivery or
 *   when the snapshot was served from the local cache. `fromCache` is true only
 *   when the most recent delivery was served from the local cache; it is false
 *   before the first delivery and whenever no listener is running.
 */
export function useLatestSnap(circleId, fromSenderId) {
  const [snap, setSnap] = useState(null);
  const [error, setError] = useState(null);
  const [fromServer, setFromServer] = useState(false);
  const [fromCache, setFromCache] = useState(false);

  useEffect(() => {
    // Reset to the empty state whenever the watched circle changes (or is
    // cleared) so a stale snap from a previous circle is never shown.
    setSnap(null);
    setError(null);
    setFromServer(false);
    setFromCache(false);

    if (!circleId) {
      return undefined;
    }

    // `fromSenderId` is the partner's uid. Until someone joins the circle there is
    // no partner, so there is nothing to watch — and crucially we must NOT fall
    // back to the unfiltered query, or the user would see their own snap on their
    // own widget, which is exactly what the filter exists to prevent.
    if (fromSenderId === null) {
      return undefined;
    }

    let active = true;

    const unsubscribe = subscribeLatestSnap(
      circleId,
      (nextSnap, listenerError, meta) => {
        // Ignore any callback that arrives after cleanup (Requirement 4.3) to
        // avoid a post-unmount / post-unsubscribe state update.
        if (!active) {
          return;
        }

        if (listenerError) {
          // Indicate the error but keep the last delivered snap (Requirement 4.8).
          setError(listenerError);
          return;
        }

        // Functional/primitive updates: React bails out when the value is
        // unchanged, so a metadata-only re-delivery causes no re-render.
        setSnap((prev) => (sameVersion(prev, nextSnap) ? prev : nextSnap));
        setError(null);
        setFromServer(Boolean(meta && meta.fromServer));
        setFromCache(Boolean(meta && meta.fromCache));
      },
      fromSenderId ? { fromSenderId } : undefined
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [circleId, fromSenderId]);

  return { snap, error, fromServer, fromCache };
}
