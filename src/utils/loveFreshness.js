/**
 * Love read freshness
 *
 * The clocks behind `loveService`'s cache-first reads: one `localStorage` key per
 * query, `snapit.loveRead.<circleId>.<queryKey>`, holding when the server last
 * answered it. This module owns those keys and the one way to drop them.
 *
 * It is separate from `loveService` so the foreground push handler in
 * `firebaseService` can drop the clocks without pulling the love reads into the
 * startup bundle.
 */

import { EVENT_PUSH_TYPES } from './pushNotification';

const FRESH_PREFIX = 'snapit.loveRead';

/** `queryKey`: 'loveNotes', `loveNotes.author.${uid}`, or 'memories'. */
export const freshKey = (circleId, queryKey) => `${FRESH_PREFIX}.${circleId}.${queryKey}`;

/** How long the page must have been hidden for its return to drop the clocks. */
export const RESUME_INVALIDATE_MS = 30 * 1000;

/** Listeners told when the clocks are dropped, so open views can refetch. */
const listeners = new Set();

/** Bumped by every `invalidateLoveReads`, so a read in flight across one can tell. */
let generation = 0;

/** @returns {number} the current invalidation generation */
export function loveReadGeneration() {
  return generation;
}

/**
 * Drops the freshness clock of every love query, or of one circle's, so the next
 * read of each goes to the server. Listeners are told either way.
 *
 * @param {string} [circleId] limits it to one circle
 */
export function invalidateLoveReads(circleId) {
  generation += 1;
  const prefix = circleId ? `${FRESH_PREFIX}.${circleId}.` : `${FRESH_PREFIX}.`;
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (typeof key === 'string' && key.startsWith(prefix)) {
          keys.push(key);
        }
      }
      keys.forEach((key) => storage.removeItem(key));
    }
  } catch {
    // Storage blocked: there are no clocks to drop.
  }
  for (const listener of [...listeners]) {
    try {
      listener(circleId);
    } catch {
      // A listener's failure must not stop the others.
    }
  }
}

/**
 * Calls `listener(circleId)` after every `invalidateLoveReads`; `circleId` is
 * undefined when every circle was dropped.
 *
 * @param {(circleId?: string) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribeLoveReadsInvalidated(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Drops the clocks for a push that announces love content: a note, memory,
 * reaction or unlock. Scoped to the push's circle when it names one. A snap push
 * or anything else leaves them alone.
 *
 * @param {Record<string, string>|null|undefined} data FCM data payload
 * @returns {boolean} whether the clocks were dropped
 */
export function invalidateLoveReadsForPush(data) {
  const type = data && typeof data.type === 'string' ? data.type.trim() : '';
  if (!EVENT_PUSH_TYPES.includes(type)) {
    return false;
  }
  const circleId = typeof data.circleId === 'string' && data.circleId !== '' ? data.circleId : undefined;
  invalidateLoveReads(circleId);
  return true;
}

let visibilityWatched = false;

/**
 * Drops every clock when the page becomes visible after more than
 * `RESUME_INVALIDATE_MS` hidden. Installs one listener for the life of the page;
 * later calls do nothing.
 */
export function watchLoveReadVisibility() {
  if (visibilityWatched || typeof document === 'undefined') {
    return;
  }
  visibilityWatched = true;
  let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt !== null && Date.now() - hiddenAt > RESUME_INVALIDATE_MS) {
      invalidateLoveReads();
    }
    hiddenAt = null;
  });
}
