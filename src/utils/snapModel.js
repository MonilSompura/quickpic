/**
 * Snap Model (Snap_Model)
 *
 * The single canonical `Snap` shape every component reads, plus the pure
 * conversions between that shape and the two Firestore documents that back it
 * (`snaps/{id}` and `snapImages/{id}`). This is the fix for defect A2 — the
 * field-shape mismatch that left widgets and gallery tiles blank.
 *
 * All functions here are pure (no side effects) and `normalizeSnap` is total:
 * it never throws for any input, filling every declared field with a typed
 * default so a malformed document can still render.
 *
 * @typedef {Object} Snap
 * @property {string} id
 * @property {string} circleId
 * @property {string} senderId
 * @property {string} senderName
 * @property {string} imageUrl    thumb data URL for widget/grid; full for detail
 * @property {string} caption
 * @property {string} filterStyle one of {'normal','warm','vintage','mono'}
 * @property {string} createdAt   ISO-8601, always present and valid
 */

/** The only filter styles the UI knows how to render. */
export const VALID_FILTER_STYLES = Object.freeze(['normal', 'warm', 'vintage', 'mono']);

const DEFAULT_FILTER_STYLE = 'normal';

/**
 * Coerces any value to a string, returning '' for anything that is not a
 * string. Keeps `normalizeSnap` total and every field of the declared type.
 *
 * @param {unknown} value
 * @returns {string}
 */
function asString(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * Returns the first argument that is a non-empty string, or '' if none is.
 *
 * @param {...unknown} values
 * @returns {string}
 */
function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') {
      return value;
    }
  }
  return '';
}

/**
 * Collapses any unrecognized filter style to `'normal'` so the dynamic
 * `filter-${style}` class can never dangle.
 *
 * @param {unknown} value
 * @returns {'normal'|'warm'|'vintage'|'mono'}
 */
function normalizeFilterStyle(value) {
  return VALID_FILTER_STYLES.includes(value) ? value : DEFAULT_FILTER_STYLE;
}

/**
 * Attempts to coerce a single candidate into a valid `Date`. Handles Firestore
 * `Timestamp` values (a `toDate()` method or a numeric `seconds` field), finite
 * epoch-millisecond numbers, and parseable date strings (e.g. ISO-8601).
 * Returns `null` when the candidate cannot be interpreted as a valid date.
 *
 * @param {unknown} value
 * @returns {Date|null}
 */
function coerceToDate(value) {
  if (value === null || value === undefined) {
    return null;
  }

  try {
    // Native Date instance.
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }

    // Firestore Timestamp: has a toDate() method.
    if (typeof value === 'object' && typeof value.toDate === 'function') {
      const date = value.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
    }

    // Firestore Timestamp-like: has a numeric `seconds` field.
    if (typeof value === 'object' && typeof value.seconds === 'number') {
      const date = new Date(value.seconds * 1000);
      return Number.isNaN(date.getTime()) ? null : date;
    }

    // Epoch milliseconds.
    if (typeof value === 'number' && Number.isFinite(value)) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }

    // Parseable date string (ISO-8601 and friends).
    if (typeof value === 'string' && value.trim() !== '') {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Resolves the canonical `createdAt` ISO-8601 string from a source document.
 *
 * Priority: `createdAt` (Firestore Timestamp / epoch / ISO string), then
 * `createdAtISO`, then `created_at`. When none is present, null, or
 * unparseable, falls back to the normalization time so the result is always a
 * valid ISO-8601 string.
 *
 * @param {Object} data
 * @returns {string}
 */
function resolveCreatedAt(data) {
  const candidates = [data.createdAt, data.createdAtISO, data.created_at];
  for (const candidate of candidates) {
    const date = coerceToDate(candidate);
    if (date) {
      return date.toISOString();
    }
  }
  return new Date().toISOString();
}

/**
 * Normalizes a raw Firestore document (or anything at all) into the canonical
 * `Snap` shape. Total: never throws, and every declared field is present and of
 * its declared type.
 *
 * @param {string} docId the Firestore document id
 * @param {unknown} data the raw document data (may be null/undefined/non-object)
 * @returns {Snap}
 */
export function normalizeSnap(docId, data) {
  const source = data && typeof data === 'object' ? data : {};

  return {
    id: firstNonEmptyString(docId, source.id),
    circleId: asString(source.circleId),
    senderId: asString(source.senderId),
    senderName: asString(source.senderName),
    imageUrl: firstNonEmptyString(source.thumbData, source.imageData, source.image_url),
    caption: asString(source.caption),
    filterStyle: normalizeFilterStyle(source.filterStyle),
    createdAt: resolveCreatedAt(source),
  };
}

/**
 * Splits a canonical `Snap` into the two Firestore documents that back it: the
 * small, hot-path `snaps/{id}` document and the cold-path `snapImages/{id}`
 * document holding the full image.
 *
 * @param {Snap} snap
 * @returns {{ snapDoc: Object, imageDoc: Object }}
 */
export function toFirestoreSnap(snap) {
  const source = snap && typeof snap === 'object' ? snap : {};
  const id = asString(source.id);
  const circleId = asString(source.circleId);
  const imageUrl = asString(source.imageUrl);

  const snapDoc = {
    id,
    circleId,
    senderId: asString(source.senderId),
    senderName: asString(source.senderName),
    thumbData: imageUrl,
    caption: asString(source.caption),
    filterStyle: normalizeFilterStyle(source.filterStyle),
    createdAt: asString(source.createdAt),
  };

  const imageDoc = {
    snapId: id,
    circleId,
    fullData: imageUrl,
  };

  return { snapDoc, imageDoc };
}

/**
 * Ordered elapsed-time buckets, smallest unit first. Each bucket owns a range
 * of elapsed seconds `[0, maxSeconds)` and formats the elapsed time in its unit.
 * The order encodes the unit size (seconds < minutes < hours < days < weeks <
 * months < years), which is what makes `getTimeAgo` monotone: as elapsed time
 * grows, the matched bucket only ever moves toward a larger unit.
 *
 * `Infinity` on the final bucket makes the ladder total for any finite elapsed
 * time.
 */
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const TIME_AGO_BUCKETS = Object.freeze([
  { maxSeconds: MINUTE, format: () => 'Just now' },
  { maxSeconds: HOUR, format: (s) => `${Math.floor(s / MINUTE)}m ago` },
  { maxSeconds: DAY, format: (s) => `${Math.floor(s / HOUR)}h ago` },
  { maxSeconds: WEEK, format: (s) => `${Math.floor(s / DAY)}d ago` },
  { maxSeconds: MONTH, format: (s) => `${Math.floor(s / WEEK)}w ago` },
  { maxSeconds: YEAR, format: (s) => `${Math.floor(s / MONTH)}mo ago` },
  { maxSeconds: Infinity, format: (s) => `${Math.floor(s / YEAR)}y ago` },
]);

/**
 * Formats elapsed time as a short, human-readable "time ago" label.
 *
 * Pure and total: never throws and always returns a non-empty string for any
 * input, including null, undefined, or malformed timestamps.
 *
 * The reference time `now` defaults to the current time. When `now` is omitted
 * or unparseable, the current time is used. When `timestamp` is missing or
 * unparseable, or lies at/after the reference time, the result is `'Just now'`.
 *
 * The formatting is monotone in elapsed time: an older timestamp is always
 * formatted with a time unit no smaller than that of a more recent one
 * (seconds < minutes < hours < days < weeks < months < years).
 *
 * @param {unknown} timestamp a Firestore Timestamp, epoch ms, ISO string, etc.
 * @param {unknown} [now] optional reference time; defaults to the current time
 * @returns {string} a non-empty label such as 'Just now', '5m ago', '3d ago'
 */
export function getTimeAgo(timestamp, now) {
  const reference = coerceToDate(now) ?? new Date();
  const date = coerceToDate(timestamp);
  if (!date) {
    return 'Just now';
  }

  const elapsedSeconds = Math.floor((reference.getTime() - date.getTime()) / 1000);
  // Future or sub-second timestamps collapse to the smallest bucket.
  const clamped = elapsedSeconds > 0 ? elapsedSeconds : 0;

  for (const bucket of TIME_AGO_BUCKETS) {
    if (clamped < bucket.maxSeconds) {
      return bucket.format(clamped);
    }
  }

  // Unreachable: the final bucket's maxSeconds is Infinity.
  return 'Just now';
}

/**
 * Compact form of `getTimeAgo` for tight spaces such as a gallery tile chip:
 * the " ago" suffix is dropped and 'Just now' becomes 'now' (e.g. '3d', '5m').
 * Pure and total, like `getTimeAgo`.
 *
 * @param {unknown} timestamp
 * @param {unknown} [now]
 * @returns {string}
 */
export function compactTimeAgo(timestamp, now) {
  const label = getTimeAgo(timestamp, now);
  return label === 'Just now' ? 'now' : label.replace(/ ago$/, '');
}

/**
 * Alt text for a snap image: who sent it and how long ago, e.g.
 * "Photo from Alice, 5m ago". Shared by the gallery tile, the gallery detail
 * view, and the home screen widget so every snap image is described the same.
 *
 * @param {{ senderName?: string, createdAt?: unknown }} snap
 * @returns {string}
 */
export function snapAltText(snap) {
  return `Photo from ${snap.senderName || 'your partner'}, ${getTimeAgo(snap.createdAt)}`;
}

/**
 * Reads a `snaps/{id}` document back into a canonical `Snap`, with `imageUrl`
 * set to the stored thumbnail. Total, like `normalizeSnap`.
 *
 * @param {string} docId
 * @param {Object} snapDoc
 * @returns {Snap}
 */
export function fromFirestoreSnap(docId, snapDoc) {
  const source = snapDoc && typeof snapDoc === 'object' ? snapDoc : {};

  return {
    id: firstNonEmptyString(docId, source.id),
    circleId: asString(source.circleId),
    senderId: asString(source.senderId),
    senderName: asString(source.senderName),
    imageUrl: asString(source.thumbData),
    caption: asString(source.caption),
    filterStyle: normalizeFilterStyle(source.filterStyle),
    createdAt: resolveCreatedAt(source),
  };
}
