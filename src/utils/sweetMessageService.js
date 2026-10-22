/**
 * Sweet Message Service
 *
 * Firestore access for partner-written sweet messages and the circle's built-in
 * hide list.
 *
 *   sweetMessages/{id}               one line, written BY `authorId` FOR
 *                                    `recipientId`: { circleId, authorId,
 *                                    recipientId, category, text, createdAt,
 *                                    updatedAt }. Readable by its author and its
 *                                    recipient; writable by its author only.
 *   sweetMessageSettings/{circleId}  { hiddenBuiltinIds }: built-in lines left out
 *                                    of the rotation. Any member may read or write.
 *
 * Reads are one-shot and cache-first with the same 30-minute freshness window as
 * `loveService`, and nothing here sends a push notification.
 */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { sanitizeInput } from './securityValidator';
import { CACHE_FRESH_MS, readCacheFirst } from './loveService';
import { BUILTIN_ID_PATTERN, SWEET_CATEGORIES } from './sweetMessages';

/** Longest line, in characters. The rules enforce the same cap. */
export const MAX_SWEET_MESSAGE_LENGTH = 120;

/** Ceiling on how many lines a single read pulls back. */
export const SWEET_FETCH_LIMIT = 200;

const COLLECTION = 'sweetMessages';
const SETTINGS_COLLECTION = 'sweetMessageSettings';
const TIMEOUT_MS = 10000;
const CATEGORIES = Object.freeze(Object.values(SWEET_CATEGORIES));

function requireAuth() {
  const current = auth.currentUser;
  if (!current || !current.uid) {
    throw new Error('You must be signed in to do that.');
  }
  return current;
}

async function withTimeout(promise, message, timeoutMs = TIMEOUT_MS) {
  let timeoutId;
  const timeout = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Normalizes and validates a line's category and text.
 *
 * Unlike notes, an over-long line is rejected rather than truncated: the
 * composer shows a live counter, so a cut-off line would be a silent surprise.
 *
 * @param {{ category: string, text: string }} input
 * @returns {{ category: string, text: string }}
 */
export function validateSweetMessage({ category, text }) {
  if (!CATEGORIES.includes(category)) {
    throw new Error(`Unsupported category: ${String(category)}`);
  }
  const clean = sanitizeInput(text);
  if (clean === '') {
    throw new Error('Write something first.');
  }
  if (clean.length > MAX_SWEET_MESSAGE_LENGTH) {
    throw new Error(`Keep it to ${MAX_SWEET_MESSAGE_LENGTH} characters or fewer.`);
  }
  return { category, text: clean };
}

function toLines(snapshot) {
  return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

/**
 * Lines the viewer wrote in a circle, newest first.
 *
 * @param {string} circleId
 * @param {string} authorUid
 * @returns {Promise<Array<Object>>}
 */
export async function fetchMySweetMessages(circleId, authorUid) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId || !authorUid) {
    return [];
  }
  const snapshot = await readCacheFirst(
    query(
      collection(db, COLLECTION),
      where('circleId', '==', circleId),
      where('authorId', '==', authorUid),
      orderBy('createdAt', 'desc'),
      limit(SWEET_FETCH_LIMIT)
    ),
    circleId,
    `sweetMessages.author.${authorUid}`,
    'Loading your sweet messages is taking longer than expected.'
  );
  return toLines(snapshot);
}

/**
 * Lines the partner wrote for the viewer, newest first.
 *
 * @param {string} circleId
 * @param {string} recipientUid
 * @returns {Promise<Array<Object>>}
 */
export async function fetchSweetMessagesForMe(circleId, recipientUid) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId || !recipientUid) {
    return [];
  }
  const snapshot = await readCacheFirst(
    query(
      collection(db, COLLECTION),
      where('circleId', '==', circleId),
      where('recipientId', '==', recipientUid),
      orderBy('createdAt', 'desc'),
      limit(SWEET_FETCH_LIMIT)
    ),
    circleId,
    `sweetMessages.recipient.${recipientUid}`,
    'Loading sweet messages is taking longer than expected.'
  );
  return toLines(snapshot);
}

/**
 * Writes a line for the partner.
 *
 * @param {Object} input
 * @param {string} input.circleId
 * @param {string} input.recipientId the partner it is for
 * @param {'cute'|'motivational'} input.category
 * @param {string} input.text
 * @returns {Promise<Object>} the stored line, with local timestamps
 */
export async function createSweetMessage({ circleId, recipientId, category, text }) {
  const current = requireAuth();
  if (!circleId || typeof circleId !== 'string') {
    throw new Error('A circleId is required.');
  }
  if (!recipientId || typeof recipientId !== 'string') {
    throw new Error('Your partner needs to join the circle first.');
  }
  if (recipientId === current.uid) {
    throw new Error('Sweet messages are for your partner.');
  }
  const valid = validateSweetMessage({ category, text });

  const ref = doc(collection(db, COLLECTION));
  await withTimeout(
    setDoc(ref, {
      circleId,
      authorId: current.uid,
      recipientId,
      category: valid.category,
      text: valid.text,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    'Saving your line is taking longer than expected.'
  );
  const now = new Date();
  return {
    id: ref.id,
    circleId,
    authorId: current.uid,
    recipientId,
    ...valid,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Edits one of the viewer's lines. Only the text and category may change.
 *
 * @param {string} id
 * @param {{ category: string, text: string }} changes
 * @returns {Promise<{ category: string, text: string }>} the stored values
 */
export async function updateSweetMessage(id, { category, text }) {
  requireAuth();
  if (!id || typeof id !== 'string') {
    throw new Error('A sweet message id is required.');
  }
  const valid = validateSweetMessage({ category, text });
  await withTimeout(
    updateDoc(doc(db, COLLECTION, id), { ...valid, updatedAt: serverTimestamp() }),
    'Saving your line is taking longer than expected.'
  );
  return valid;
}

/**
 * Deletes one of the viewer's lines.
 *
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteSweetMessage(id) {
  requireAuth();
  if (!id || typeof id !== 'string') {
    throw new Error('A sweet message id is required.');
  }
  await withTimeout(
    deleteDoc(doc(db, COLLECTION, id)),
    'Deleting your line is taking longer than expected.'
  );
}

/* ---- settings ----------------------------------------------------------- */

const SETTINGS_FRESH_PREFIX = 'snapit.sweetSettingsRead';

function safeGet(key) {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(key, value) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage full or blocked: the next read simply goes to the server.
  }
}

/**
 * Validates a hide list: built-in ids only, de-duplicated, at most `maxCount`.
 *
 * @param {Array<string>} ids
 * @param {number} maxCount the number of built-in lines
 * @returns {Array<string>}
 */
export function normalizeHiddenIds(ids, maxCount) {
  if (!Array.isArray(ids)) {
    throw new Error('hiddenBuiltinIds must be a list.');
  }
  const unique = [...new Set(ids)];
  for (const id of unique) {
    if (typeof id !== 'string' || !BUILTIN_ID_PATTERN.test(id)) {
      throw new Error(`Not a built-in line id: ${String(id)}`);
    }
  }
  if (!Number.isInteger(maxCount) || maxCount < 0) {
    throw new Error('The built-in line count is required.');
  }
  if (unique.length > maxCount) {
    throw new Error('Cannot hide more lines than there are.');
  }
  return unique;
}

/**
 * Reads a circle's hide list, cache-first within the freshness window. A
 * missing document is an empty list.
 *
 * @param {string} circleId
 * @param {() => number} [now] test seam
 * @returns {Promise<{ hiddenBuiltinIds: Array<string> }>}
 */
export async function fetchSweetMessageSettings(circleId, now = Date.now) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    return { hiddenBuiltinIds: [] };
  }
  const ref = doc(db, SETTINGS_COLLECTION, circleId);
  const key = `${SETTINGS_FRESH_PREFIX}.${circleId}`;
  const stored = safeGet(key);
  const last = stored === null ? NaN : Number(stored);

  let snapshot = null;
  if (Number.isFinite(last) && now() - last < CACHE_FRESH_MS) {
    try {
      snapshot = await getDocFromCache(ref);
    } catch {
      snapshot = null;
    }
  }
  if (!snapshot) {
    snapshot = await withTimeout(getDoc(ref), 'Loading settings is taking longer than expected.');
    if (!snapshot?.metadata?.fromCache) {
      safeSet(key, String(now()));
    }
  }
  const ids = snapshot.exists() ? snapshot.data().hiddenBuiltinIds : [];
  return {
    hiddenBuiltinIds: Array.isArray(ids)
      ? ids.filter((id) => typeof id === 'string' && BUILTIN_ID_PATTERN.test(id))
      : [],
  };
}

/**
 * Replaces a circle's hide list.
 *
 * @param {string} circleId
 * @param {Array<string>} ids
 * @param {number} maxCount the number of built-in lines
 * @returns {Promise<Array<string>>} the stored list
 */
export async function saveHiddenBuiltinIds(circleId, ids, maxCount) {
  requireAuth();
  if (!circleId || typeof circleId !== 'string') {
    throw new Error('A circleId is required.');
  }
  const hiddenBuiltinIds = normalizeHiddenIds(ids, maxCount);
  await withTimeout(
    setDoc(doc(db, SETTINGS_COLLECTION, circleId), { hiddenBuiltinIds }),
    'Saving your changes is taking longer than expected.'
  );
  return hiddenBuiltinIds;
}
