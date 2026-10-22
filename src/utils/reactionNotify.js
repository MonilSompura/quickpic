/**
 * Debounced reaction pushes.
 *
 * Reactions toggle, and people tap through a few before settling, so pushing on
 * every write would buzz the photo's sender once per tap. Instead each snap gets a
 * quiet timer: every tap holds it, every settled write restarts it, and only when a
 * snap has had `REACTION_QUIET_MS` with no taps and no writes in flight does the
 * relay get one call — and only if the last write that SUCCEEDED set an emoji. A
 * burst that ends cleared sends nothing.
 *
 * A write that timed out (or hit `unavailable`) is still held by the SDK and syncs
 * later, so it is kept as awaiting the server: once a reactions listener sees the
 * caller's chosen value confirmed by the server, it counts as a success.
 *
 * When the page is hidden (`visibilitychange` to hidden, or `pagehide`) an armed
 * push is sent at once, with `keepalive`, rather than lost with the page.
 *
 * The relay re-reads the caller's current reaction anyway, so the push always names
 * the final emoji, and a reaction removed by some other path announces nothing.
 *
 * Module-level rather than per hook instance: the home preview and the archive view
 * can show the same snap, and a write that settles after its view unmounted (or
 * switched to another snap) must still be announced.
 */

import { notifyEvent } from './notifyPartner';

/** Quiet period after the last settled write before the push is sent. */
export const REACTION_QUIET_MS = 3000;

/**
 * snapId -> { value, awaiting, timer }
 * - `value`: the last successful write (emoji, `null` cleared, `undefined` none).
 * - `awaiting`: a timed-out write's value waiting for server confirmation, or `undefined`.
 */
const pending = new Map();

function entryFor(snapId) {
  let entry = pending.get(snapId);
  if (!entry) {
    entry = { value: undefined, awaiting: undefined, timer: null };
    pending.set(snapId, entry);
  }
  return entry;
}

function stopTimer(entry) {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function send(snapId, entry, options) {
  pending.delete(snapId);
  if (typeof entry.value === 'string' && entry.value !== '') {
    void (options ? notifyEvent('reaction', snapId, options) : notifyEvent('reaction', snapId));
  }
}

function arm(snapId, entry) {
  stopTimer(entry);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    send(snapId, entry);
  }, REACTION_QUIET_MS);
}

/** A tap on `snapId`: hold any armed push until the resulting write settles. */
export function holdReactionNotify(snapId) {
  const entry = snapId ? pending.get(snapId) : undefined;
  if (entry) {
    stopTimer(entry);
  }
}

/**
 * A write on `snapId` succeeded with `value` (an emoji, or `null` for cleared).
 *
 * @param {string} snapId
 * @param {string|null} value
 * @param {boolean} settled true when no further write for this snap is queued
 */
export function recordReactionWrite(snapId, value, settled) {
  if (!snapId) return;
  const entry = entryFor(snapId);
  entry.value = value;
  entry.awaiting = undefined;
  if (settled) {
    arm(snapId, entry);
  }
}

/**
 * A write on `snapId` timed out or hit `unavailable`: the SDK keeps it and syncs it
 * later. Its push waits for `confirmReactionFromServer` to see `value`.
 *
 * @param {string} snapId
 * @param {string|null} value
 */
export function awaitReactionFromServer(snapId, value) {
  if (!snapId) return;
  const entry = entryFor(snapId);
  stopTimer(entry);
  entry.awaiting = value;
}

/**
 * A reactions listener delivered the caller's own value on `snapId` as confirmed by
 * the server (not from cache, no pending writes). Completes a write that was
 * awaiting it; anything else is ignored.
 *
 * @param {string} snapId
 * @param {string|null} serverValue the caller's emoji on the server, or `null`
 */
export function confirmReactionFromServer(snapId, serverValue) {
  const entry = snapId ? pending.get(snapId) : undefined;
  if (!entry || entry.awaiting === undefined || entry.awaiting !== serverValue) return;
  entry.value = entry.awaiting;
  entry.awaiting = undefined;
  arm(snapId, entry);
}

/**
 * The write chain on `snapId` went idle without a success to record (a failure, or
 * a queued value equal to the one just written). Re-arms the last success, if any,
 * unless a timed-out write is still awaiting the server.
 */
export function releaseReactionNotify(snapId) {
  const entry = snapId ? pending.get(snapId) : undefined;
  if (!entry) return;
  if (entry.awaiting !== undefined) {
    stopTimer(entry);
  } else if (entry.value !== undefined) {
    arm(snapId, entry);
  } else {
    stopTimer(entry);
    pending.delete(snapId);
  }
}

/**
 * Sends every armed (debounced, quiet-waiting) push now, with `keepalive`, so it
 * survives the page going away. Held and awaiting entries are left alone.
 */
export function flushReactionNotify() {
  for (const [snapId, entry] of [...pending]) {
    if (entry.timer !== null) {
      stopTimer(entry);
      send(snapId, entry, { keepalive: true });
    }
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushReactionNotify();
  });
  window.addEventListener('pagehide', flushReactionNotify);
}

/** Drops every pending push without sending. For tests. */
export function resetReactionNotifyForTests() {
  for (const entry of pending.values()) {
    stopTimer(entry);
  }
  pending.clear();
}
