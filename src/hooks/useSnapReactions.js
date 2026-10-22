/**
 * useSnapReactions — realtime reactions on a single snap.
 *
 * Binds `subscribeSnapReactions` / `setSnapReaction` / `clearSnapReaction` into
 * React state, so the home preview and the archive detail view share one
 * implementation of "show the reactions and let me leave one".
 *
 * Behaviour:
 * - Subscribes in a `useEffect` keyed on `snapId`. A falsy `snapId` means there is
 *   nothing to watch, so the hook resets to an empty map without subscribing.
 * - `react(emoji)` TOGGLES against the displayed value: tapping the emoji you have
 *   already left removes it, so a tap is reversible without a separate control.
 * - Optimistic overlay: the caller's latest choice is shown at once, before the write
 *   settles, so the bar never has to be disabled while a write is in flight. The
 *   overlay is dropped on success, on a definitive server refusal (Firestore reverts
 *   its own local echo, so the previous value returns), or once the listener's value
 *   matches it. A timeout or `unavailable` keeps it: the SDK still holds the write
 *   and will sync it later.
 * - Serialized writes: at most one write is in flight. Taps during a write update the
 *   overlay and replace a single queued value, which is written when the current
 *   write settles, so the latest choice wins.
 * - Results that arrive after unmount or after `snapId` changes are ignored.
 * - Partner push: successful writes feed `reactionNotify`, which sends at most one
 *   push per burst of taps on a snap, for the final emoji, ~3 s after it goes quiet,
 *   and none when the burst ends cleared. A write that timed out or hit
 *   `unavailable` pushes once the listener shows the chosen value confirmed by the
 *   server.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { auth } from '../firebase';
import {
  subscribeSnapReactions,
  setSnapReaction,
  clearSnapReaction,
} from '../utils/firebaseService';
import {
  awaitReactionFromServer,
  confirmReactionFromServer,
  holdReactionNotify,
  recordReactionWrite,
  releaseReactionNotify,
} from '../utils/reactionNotify';

const DEFINITIVE = new Set(['permission-denied', 'not-found', 'invalid-argument']);

const FAILED_TOAST = 'Could not save your reaction. Please try again.';
const WILL_SYNC_TOAST = "Saved — will sync when you're back online";

/**
 * True when the server refused the write, so it will never land and the display
 * should roll back. Anything else (a timeout with no `code`, `unavailable`, other
 * codes) is treated as saved locally and still pending sync.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isDefinitiveFailure(err) {
  return DEFINITIVE.has(err?.code);
}

const toError = (err) => (err instanceof Error ? err : new Error(String(err)));

/** The given uid's emoji in a reactions map, or `null` when there is none. */
const ownValue = (map, uid) =>
  uid && typeof map[uid] === 'string' && map[uid] !== '' ? map[uid] : null;

const currentUid = () => (auth.currentUser ? auth.currentUser.uid : null);

/** True when two `{ uid: emoji }` maps hold the same entries. */
function sameReactions(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

/**
 * @param {string|null|undefined} snapId the snap to watch
 * @param {string|null|undefined} circleId the snap's circle, required in order to write
 * @param {{ onToast?: (message: string) => void }} [options]
 * @returns {{
 *   reactions: Record<string, string>,
 *   myReaction: string|null,
 *   partnerReactions: string[],
 *   react: (emoji: string) => Promise<void>,
 *   pending: boolean,
 *   error: Error|null,
 * }}
 */
export function useSnapReactions(snapId, circleId, { onToast } = {}) {
  // What the listener holds.
  const [server, setServer] = useState({});
  // The caller's own latest choice: `undefined` = none, `null` = cleared, string = emoji.
  const [optimistic, setOptimistic] = useState(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);

  // Mirrors read by the stable callbacks. `optimisticRef` is written together with
  // the state so two taps before a re-render still toggle against the right value.
  const serverRef = useRef(server);
  // The caller's own value in the last server-confirmed snapshot (`undefined` = none yet).
  const confirmedRef = useRef(undefined);
  const optimisticRef = useRef(optimistic);
  const inFlightRef = useRef(false);
  const queuedRef = useRef(undefined);
  const snapIdRef = useRef(snapId);
  snapIdRef.current = snapId;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setOverlay = useCallback((value) => {
    optimisticRef.current = value;
    setOptimistic(value);
  }, []);

  useEffect(() => {
    serverRef.current = {};
    confirmedRef.current = undefined;
    setServer({});
    setOverlay(undefined);
    inFlightRef.current = false;
    queuedRef.current = undefined;
    setPending(false);
    setError(null);

    if (!snapId) {
      return undefined;
    }

    let active = true;
    const unsubscribe = subscribeSnapReactions(snapId, (next, listenerError, meta) => {
      if (!active) {
        return;
      }
      if (listenerError) {
        setError(listenerError);
        return;
      }
      // A server-confirmed value completes a timed-out write's pending push.
      if (meta && !meta.fromCache && !meta.hasPendingWrites) {
        confirmedRef.current = ownValue(next, currentUid());
        confirmReactionFromServer(snapId, confirmedRef.current);
      }
      // Metadata-only re-deliveries carry the same map; skip the re-render.
      if (!sameReactions(serverRef.current, next)) {
        serverRef.current = next;
        setServer(next);
      }
      setError(null);
      // The listener caught up with the overlay, so the overlay has nothing left to add.
      if (
        optimisticRef.current !== undefined &&
        ownValue(next, currentUid()) === optimisticRef.current
      ) {
        setOverlay(undefined);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [snapId, setOverlay]);

  const writeRef = useRef(null);
  const write = useCallback(
    async (value) => {
      const snapAtStart = snapId;
      const stale = () => !mountedRef.current || snapIdRef.current !== snapAtStart;

      inFlightRef.current = true;
      setPending(true);
      setError(null);
      try {
        if (value === null) {
          await clearSnapReaction(snapId);
        } else {
          await setSnapReaction(snapId, circleId, value);
        }
        // Recorded even when stale: the write landed, so the partner should still hear
        // about it after this view has moved on. A stale chain has no queued follow-up.
        recordReactionWrite(snapAtStart, value, stale() || queuedRef.current === undefined);
        if (stale()) return;
        // The listener already holds it. A newer queued choice keeps its overlay.
        if (queuedRef.current === undefined) {
          setOverlay(undefined);
        }
      } catch (err) {
        if (!isDefinitiveFailure(err)) {
          // The SDK still holds the write: push once a listener sees it confirmed by
          // the server. It may already have been confirmed while the timeout fired.
          awaitReactionFromServer(snapAtStart, value);
          if (!stale() && confirmedRef.current === value) {
            confirmReactionFromServer(snapAtStart, value);
          }
        }
        if (stale()) {
          // Nothing will settle this chain any more; re-arm an earlier success.
          releaseReactionNotify(snapAtStart);
          return;
        }
        setError(toError(err));
        if (isDefinitiveFailure(err)) {
          queuedRef.current = undefined;
          // Firestore reverts its local echo, so the display returns to the previous value.
          setOverlay(undefined);
          onToastRef.current?.(FAILED_TOAST);
        } else {
          // Timeout / unavailable: the SDK still holds the write. Keep the overlay
          // until the listener's value matches.
          onToastRef.current?.(WILL_SYNC_TOAST);
        }
      } finally {
        if (!stale()) {
          inFlightRef.current = false;
          const queued = queuedRef.current;
          queuedRef.current = undefined;
          if (queued !== undefined && queued !== value) {
            writeRef.current(queued);
          } else {
            setPending(false);
            // The chain is idle. Re-arms the push for the last successful write when
            // this one failed or a queued duplicate was skipped.
            releaseReactionNotify(snapAtStart);
          }
        }
      }
    },
    [snapId, circleId, setOverlay]
  );
  writeRef.current = write;

  const react = useCallback(
    async (emoji) => {
      if (!snapId || !circleId) {
        return;
      }

      const uid = currentUid();
      if (!uid) {
        setError(new Error('You must be signed in to react to a snap.'));
        return;
      }

      const shown =
        optimisticRef.current !== undefined
          ? optimisticRef.current
          : ownValue(serverRef.current, uid);
      // Toggle off: the same emoji tapped twice clears it.
      const next = shown === emoji ? null : emoji;
      setOverlay(next);
      // Hold any pending partner push until this tap's write settles.
      holdReactionNotify(snapId);
      if (inFlightRef.current) {
        queuedRef.current = next;
        return;
      }
      await write(next);
    },
    [snapId, circleId, write, setOverlay]
  );

  const reactions = useMemo(() => {
    if (optimistic === undefined) return server;
    const uid = currentUid();
    if (!uid) return server;
    const merged = { ...server };
    if (optimistic === null) delete merged[uid];
    else merged[uid] = optimistic;
    return merged;
  }, [server, optimistic]);

  // Split the map into "mine" and "theirs" so the UI can highlight the caller's own
  // choice while still showing what the partner left.
  const { myReaction, partnerReactions } = useMemo(() => {
    const uid = currentUid();
    const mine = ownValue(reactions, uid);
    const theirs = Object.entries(reactions)
      .filter(([who, emoji]) => who !== uid && typeof emoji === 'string' && emoji !== '')
      .map(([, emoji]) => emoji);
    return { myReaction: mine, partnerReactions: theirs };
  }, [reactions]);

  return { reactions, myReaction, partnerReactions, react, pending, error };
}
