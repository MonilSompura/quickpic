/**
 * Surprise Types
 *
 * The vocabulary of the surprise experience: what kinds of surprise exist and how
 * a candidate of each kind is identified.
 *
 * Pure and dependency-free — no DOM, no Firestore, no React — so the selection
 * rules in `surpriseEngine.js` can be unit-tested exhaustively under jsdom, where
 * neither Firestore nor `canvas` exists.
 *
 * On open only two kinds pop up: a new romantic note, or a sweet line. Every
 * other kind opens from the Lovebox inbox. Photos never pop up on open.
 */

/**
 * Every surprise kind.
 *
 * Frozen and exported as an object rather than loose strings so a typo in a
 * consumer is a `undefined` key at import time instead of a silently unmatched
 * comparison at runtime.
 */
export const SURPRISE_TYPES = Object.freeze({
  ROMANTIC_MESSAGE: 'romanticMessage',
  MEMORY: 'memory',
  QUIZ: 'quiz',
  SECRET: 'secret',
  LOCKED: 'locked',
  /**
   * A short cute or motivational line: built-in (`sweetMessages.js`) or written by
   * the partner (`sweetMessageService.js`, flagged `custom`). The only kind the
   * automatic surprise draws when nothing is new.
   */
  SWEET_MESSAGE: 'sweetMessage',
});

/**
 * The probability of drawing a partner-written sweet line rather than a built-in
 * one, when both exist. With only one kind present, that kind is drawn every time.
 */
export const CUSTOM_SWEET_SHARE = 0.5;

/** Prefix of a partner-written line's content id: `custom-<docId>`. */
export const CUSTOM_SWEET_ID_PREFIX = 'custom-';

/**
 * How many recently-shown surprises to remember.
 *
 * Large enough to avoid repeating a line for a few app-opens, small next to the
 * built-in pools. Once every line in a pool is recent, a repeat is allowed rather
 * than showing nothing.
 */
export const RECENT_MEMORY_SIZE = 12;

/**
 * A stable identifier for a surprise, used to avoid repeats.
 *
 * Combines the type with the specific content id, so "the same line again" and
 * "a different line of the same kind" are distinguishable. Without the content id
 * the recent-memory would suppress an entire TYPE after one showing.
 *
 * @param {string} type one of `SURPRISE_TYPES`
 * @param {string} [contentId] the snap/note/memory id, when the type has one
 * @returns {string}
 */
export function surpriseKey(type, contentId) {
  const id = typeof contentId === 'string' && contentId !== '' ? contentId : '-';
  return `${type}:${id}`;
}

/**
 * Parses a value into a valid `Date`, or `null`.
 *
 * Accepts what the app actually stores: an ISO-8601 string (the canonical
 * `Snap.createdAt`), a Firestore `Timestamp` or Timestamp-like `{seconds}`, epoch
 * milliseconds, or a `Date`. Mirrors `snapModel.coerceToDate` rather than
 * importing it, because that one is module-private there — and duplicating six
 * lines is preferable to widening another module's public surface for this.
 *
 * @param {unknown} value
 * @returns {Date|null}
 */
export function toDateOrNull(value) {
  if (value === null || value === undefined) {
    return null;
  }
  try {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === 'object' && typeof value.toDate === 'function') {
      const date = value.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
    }
    if (typeof value === 'object' && typeof value.seconds === 'number') {
      const date = new Date(value.seconds * 1000);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
  } catch {
    return null;
  }
  return null;
}

const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parses an `<input type="date">` value (`YYYY-MM-DD`) as local midnight, or
 * `null` when it is not a real calendar date. `new Date('YYYY-MM-DD')` would read
 * it as UTC midnight, which is the previous day west of UTC. Any other value
 * falls through to `toDateOrNull`.
 *
 * @param {unknown} value
 * @returns {Date|null}
 */
export function parseDateInput(value) {
  const match = typeof value === 'string' ? DATE_INPUT_PATTERN.exec(value.trim()) : null;
  if (!match) {
    return toDateOrNull(value);
  }
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  const isRealDay =
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return isRealDay ? date : null;
}

/**
 * Formats a date as the local `YYYY-MM-DD` an `<input type="date">` expects.
 *
 * @param {Date} date
 * @returns {string}
 */
export function toDateInputValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Formats a date as a human month-day-year, e.g. "September 11, 2025".
 *
 * Used wherever a surprise shows a date. It only ever formats a date that came
 * from stored content — nothing here can produce a date that was not recorded,
 * which is the point: the brief forbids inventing dates, so there is deliberately
 * no "approximately" or "sometime in" formatting available.
 *
 * @param {Date} date
 * @returns {string}
 */
export function formatMemoryDate(date) {
  try {
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Whether a photo is usable as surprise content.
 *
 * A snap whose `imageUrl` is empty renders as a broken frame, which is one of the
 * outcomes the brief rules out explicitly. Checking here — before selection —
 * means an unusable photo is never chosen, rather than being chosen and then
 * failing on screen.
 *
 * @param {{ imageUrl?: string, id?: string }} snap
 * @returns {boolean}
 */
export function isUsablePhoto(snap) {
  return Boolean(
    snap &&
      typeof snap.id === 'string' &&
      snap.id !== '' &&
      typeof snap.imageUrl === 'string' &&
      snap.imageUrl.startsWith('data:image/')
  );
}
