/**
 * Surprise History
 *
 * Two small pieces of memory that keep the experience from being annoying:
 *
 *   - WHAT WAS RECENTLY SHOWN, so the engine can prefer something else. Persisted
 *     across app launches, because "you have already seen this" does not stop being
 *     true when the app is closed — a per-session memory would show the same photo
 *     every single morning.
 *   - WHETHER THIS SESSION ALREADY HAD ITS SURPRISE, so a component remount, a tab
 *     switch, or a realtime snapshot cannot trigger another one.
 *
 * WHY TWO DIFFERENT STORES. The recent list belongs in `localStorage` (it must
 * outlive the session) and the once-per-session flag belongs in `sessionStorage`
 * (it must NOT — a new launch deserves a new surprise). Using one store for both
 * would break one of the two behaviours.
 *
 * EVERY ACCESS IS GUARDED. Web storage throws rather than returning null in several
 * real situations: Safari private browsing, a full quota, and a WebView with DOM
 * storage disabled. This is a decorative feature, so a storage failure degrades to
 * "no memory" — repeats become possible, nothing breaks. There was no storage usage
 * anywhere in this app before this file, so these wrappers are the only place that
 * assumption lives.
 */

import { RECENT_MEMORY_SIZE } from './surpriseTypes';

/** Namespace for every key this module owns, so nothing else can collide. */
const KEY_PREFIX = 'snapit.surprise';

/**
 * In-memory mirror of the session flag.
 *
 * React StrictMode mounts every effect twice in development, and the two mounts
 * race: both can read `sessionStorage` before either writes. A module-level guard
 * settles it synchronously, which `sessionStorage` alone cannot. It also covers the
 * case where storage is unavailable entirely — without it, a private-browsing
 * session would re-trigger the surprise on every remount.
 */
const sessionShown = new Set();

/**
 * The session surprise still being prepared, keyed `uid|circleId`.
 *
 * The session is claimed before the load starts, so an effect that re-runs while it
 * is in flight (StrictMode's mount-unmount-mount, or a settings flip mid-load) finds
 * the claim taken. It adopts the load from here instead of bailing, which would
 * otherwise swallow the session's surprise.
 */
const sessionLoads = new Map();

/**
 * The in-flight session load for this viewer and circle, if any.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @returns {Object|undefined} whatever `setSessionLoad` stored
 */
export function getSessionLoad(viewerUid, circleId) {
  return sessionLoads.get(`${viewerUid}|${circleId}`);
}

/**
 * Stores, or with `undefined` clears, the in-flight session load.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @param {Object|undefined} load
 */
export function setSessionLoad(viewerUid, circleId, load) {
  const key = `${viewerUid}|${circleId}`;
  if (load === undefined) {
    sessionLoads.delete(key);
  } else {
    sessionLoads.set(key, load);
  }
}

/**
 * Scopes a key to a viewer and circle.
 *
 * Two people share a device more often than you would think — and in this app
 * specifically, one partner signing in to check something on the other's phone is
 * entirely plausible. An unscoped key would let her surprises be suppressed by his
 * viewing history.
 */
function scopedKey(kind, viewerUid, circleId) {
  return `${KEY_PREFIX}.${kind}.${viewerUid || 'anon'}.${circleId || 'nocircle'}`;
}

/** Reads a JSON array from a storage area, tolerating every failure. */
function readArray(storage, key) {
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    // A hand-edited or corrupted value must not crash the app on launch.
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Writes a JSON array, tolerating every failure. */
function writeArray(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * The keys of recently-shown surprises, most recent first.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @returns {Array<string>}
 */
export function readRecentKeys(viewerUid, circleId) {
  if (typeof localStorage === 'undefined') {
    return [];
  }
  return readArray(localStorage, scopedKey('recent', viewerUid, circleId));
}

/**
 * Records a surprise as shown, keeping only the most recent `RECENT_MEMORY_SIZE`.
 *
 * De-duplicates first, so re-showing something moves it to the front rather than
 * occupying two slots — otherwise a small collection would fill the whole window
 * with one repeated photo and defeat the memory it is meant to feed.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @param {string} key from `surpriseKey`
 */
export function rememberSurprise(viewerUid, circleId, key) {
  if (typeof localStorage === 'undefined' || typeof key !== 'string' || key === '') {
    return;
  }
  const storageKey = scopedKey('recent', viewerUid, circleId);
  const existing = readArray(localStorage, storageKey).filter((item) => item !== key);
  writeArray(localStorage, storageKey, [key, ...existing].slice(0, RECENT_MEMORY_SIZE));
}

/**
 * Whether this session has already shown its automatic surprise.
 *
 * Checks the in-memory guard FIRST, which is what makes it correct under
 * StrictMode's double mount and when storage is unavailable.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @returns {boolean}
 */
export function hasShownThisSession(viewerUid, circleId) {
  const key = scopedKey('session', viewerUid, circleId);
  if (sessionShown.has(key)) {
    return true;
  }
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key) === '1') {
      // Mirror it forward so subsequent checks skip storage entirely.
      sessionShown.add(key);
      return true;
    }
  } catch {
    // Storage unavailable; the in-memory guard is the whole answer.
  }
  return false;
}

/**
 * Marks this session as having shown its surprise.
 *
 * Called at the moment the surprise is DISPLAYED, not when it is dismissed. If it
 * were deferred to dismissal, a user who closed the app mid-reveal would be shown
 * another one on reopening — and someone opening the app repeatedly would get a
 * fresh surprise each time, which is exactly the behaviour the brief rules out.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 */
export function markShownThisSession(viewerUid, circleId) {
  const key = scopedKey('session', viewerUid, circleId);
  sessionShown.add(key);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, '1');
    }
  } catch {
    // Fine: the in-memory guard still holds for the life of this page.
  }
}

/**
 * How many seen item keys to keep per viewer and circle.
 *
 * Above the most the inbox can hold (60 notes, each with a teaser key, plus 60
 * memories), so a key is never evicted while its item can still be listed, which
 * would make it count as new again.
 */
export const SEEN_MEMORY_SIZE = 300;

/** Listeners told when a viewer's seen set changes, so an open inbox can redraw. */
const seenListeners = new Set();

/**
 * The item keys this viewer has already been shown, most recent first.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @returns {Array<string>}
 */
export function readSeenKeys(viewerUid, circleId) {
  if (typeof localStorage === 'undefined') {
    return [];
  }
  return readArray(localStorage, scopedKey('seen', viewerUid, circleId));
}

/**
 * Records item keys as seen, keeping the newest `SEEN_MEMORY_SIZE`. A storage
 * failure leaves them unseen, so they show again next open rather than never.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @param {string|Array<string>} keys from `inboxItemKey`
 */
export function markSeen(viewerUid, circleId, keys) {
  const fresh = (Array.isArray(keys) ? keys : [keys]).filter(
    (key) => typeof key === 'string' && key !== ''
  );
  if (typeof localStorage === 'undefined' || fresh.length === 0) {
    return;
  }
  const storageKey = scopedKey('seen', viewerUid, circleId);
  const existing = readArray(localStorage, storageKey);
  if (fresh.every((key) => existing.includes(key))) {
    return;
  }
  const rest = existing.filter((key) => !fresh.includes(key));
  writeArray(localStorage, storageKey, [...fresh, ...rest].slice(0, SEEN_MEMORY_SIZE));
  for (const listener of seenListeners) {
    try {
      listener(viewerUid, circleId);
    } catch {
      // A listener's failure must not stop the others.
    }
  }
}

/** How recent an item must be, on a viewer's first run, to still count as new. */
export const FIRST_RUN_NEW_MS = 24 * 60 * 60 * 1000;

/**
 * Marks items from before this viewer's first run as seen, so a first open (a new
 * install, or the first since the seen-store existed) does not flag every old note
 * and memory as new.
 *
 * The first call for a viewer and circle with no seen-store yet records a cutoff,
 * `FIRST_RUN_NEW_MS` before `now`. That call and every later one mark each item whose
 * `time` is before the cutoff as seen, so the memories the inbox reads later get the
 * same treatment as the notes the on-open surprise read first. A viewer who already
 * had a seen-store gets no cutoff and nothing is marked.
 *
 * @param {string} viewerUid
 * @param {string} circleId
 * @param {Array<{ key: string, time: Date|null }>} items from `buildInbox`
 * @param {Date} [now]
 */
export function markSeenBeforeFirstRun(viewerUid, circleId, items, now = new Date()) {
  if (typeof localStorage === 'undefined') {
    return;
  }
  const cutoffKey = scopedKey('seenCutoff', viewerUid, circleId);
  let cutoff;
  try {
    const stored = localStorage.getItem(cutoffKey);
    if (stored !== null) {
      cutoff = Number(stored);
    } else if (localStorage.getItem(scopedKey('seen', viewerUid, circleId)) !== null) {
      return;
    } else {
      cutoff = now.getTime() - FIRST_RUN_NEW_MS;
      localStorage.setItem(cutoffKey, String(cutoff));
    }
  } catch {
    // Storage unavailable: nothing can be remembered as seen anyway.
    return;
  }
  if (!Number.isFinite(cutoff)) {
    return;
  }
  const old = (Array.isArray(items) ? items : [])
    .filter((item) => item && item.time instanceof Date && item.time.getTime() < cutoff)
    .map((item) => item.key);
  markSeen(viewerUid, circleId, old);
}

/**
 * Calls `listener(viewerUid, circleId)` whenever `markSeen` records something.
 *
 * @param {(viewerUid: string, circleId: string) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribeSeen(listener) {
  seenListeners.add(listener);
  return () => {
    seenListeners.delete(listener);
  };
}

/**
 * Clears the session guard. Exported for tests and for sign-out.
 *
 * Signing out and back in as the other person should not inherit the first
 * person's "already seen it" state — the key is uid-scoped, so this is belt and
 * braces rather than load bearing, but it keeps the in-memory Set from growing
 * across account switches.
 *
 * @param {string} [viewerUid]
 * @param {string} [circleId]
 */
export function resetSessionGuard(viewerUid, circleId) {
  if (viewerUid === undefined && circleId === undefined) {
    sessionShown.clear();
    sessionLoads.clear();
    return;
  }
  const key = scopedKey('session', viewerUid, circleId);
  sessionShown.delete(key);
  sessionLoads.delete(`${viewerUid}|${circleId}`);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing to do.
  }
}
