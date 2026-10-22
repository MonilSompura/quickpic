/**
 * Love Service
 *
 * Firestore access for the three things the surprise experience needs that photos
 * cannot provide: written notes, secrets, and locked future surprises (all one
 * collection), plus authored memories and their optional quizzes.
 *
 * ---------------------------------------------------------------------------
 * WHY A NOTE IS TWO DOCUMENTS
 * ---------------------------------------------------------------------------
 *
 * A locked surprise has a hard requirement: the recipient must be able to see that
 * SOMETHING is waiting, and when it opens, without being able to read it early. A
 * single document cannot express that, because Firestore security rules grant or
 * deny a whole document — there is no field-level read rule. Returning the document
 * and hiding the text in the client would be theatre: anyone could read it from the
 * network tab.
 *
 * So a note is split, exactly as a snap already is:
 *
 *   loveNotes/{id}       metadata — kind, recipient, label, unlockAt. Always readable
 *                        by both partners. This is the teaser.
 *   loveNoteBodies/{id}  the words. The rules refuse this to the recipient until
 *                        `unlockAt` has passed, so the text is not merely hidden, it
 *                        is not sent.
 *
 * That mirrors the existing `snaps` + `snapImages` split, which exists for the same
 * structural reason (a hot small doc and a cold heavy one), so it is a pattern this
 * codebase already carries rather than a new idea.
 *
 * ---------------------------------------------------------------------------
 * ONE-SHOT READS, CACHE-FIRST
 * ---------------------------------------------------------------------------
 *
 * Every read here is a single one-shot read, never a listener. The surprise is
 * chosen once when the app opens; realtime updates would serve no purpose and could
 * actively harm — a snapshot arriving mid-reveal would change the pool under a
 * surprise already on screen. The composer refetches explicitly after it writes.
 *
 * A query is answered from the local cache when the server last answered that same
 * query less than `CACHE_FRESH_MS` ago and the cache returns at least one document;
 * otherwise it goes to the server. Only a server-sourced result resets the clock, so
 * an offline fallback to cache is never mistaken for a fresh read. An empty cache
 * result is a miss, which covers a restart onto the memory cache.
 *
 * The clock is kept per query, not per collection. The circle-wide and the
 * author-scoped note queries read the same collection, and a cache query cannot tell
 * whether the documents it holds are the complete result, so a server read of one
 * must not mark the other fresh.
 *
 * A body is written once and never updated, and a locked body is refused by the
 * rules until it unlocks, so it is read cache-first with no clock: it cannot be in
 * the cache early, and a cache miss goes to the server.
 *
 * The clock is dropped (`invalidateLoveReads`) whenever there is reason to think
 * the server has something new: a note, memory, reaction or unlock push arriving in
 * the foreground, and the page becoming visible after `RESUME_INVALIDATE_MS` hidden.
 * The next read of each query then goes to the server.
 */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  getDocsFromCache,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { sanitizeInput } from './securityValidator';
import { parseDateInput, toDateOrNull } from './surpriseTypes';
import { notifyEvent } from './notifyPartner';
import { freshKey, loveReadGeneration, watchLoveReadVisibility } from './loveFreshness';

export {
  invalidateLoveReads,
  RESUME_INVALIDATE_MS,
  subscribeLoveReadsInvalidated,
} from './loveFreshness';

/** The kinds of note. `locked` is the only kind with a time gate. */
export const NOTE_KINDS = Object.freeze({
  ROMANTIC: 'romantic',
  SECRET: 'secret',
  LOCKED: 'locked',
});

/**
 * Length caps. Generous enough for a real note, bounded so a single document
 * cannot approach Firestore's 1 MiB ceiling and so the reveal card never has to
 * render an essay.
 */
export const MAX_NOTE_LENGTH = 600;
export const MAX_LABEL_LENGTH = 80;
export const MAX_STORY_LENGTH = 600;
export const MAX_QUIZ_QUESTION_LENGTH = 140;
export const MAX_QUIZ_OPTION_LENGTH = 60;
export const MAX_QUIZ_OPTIONS = 4;

/** Ceiling on how many notes/memories a single read pulls back. */
const FETCH_LIMIT = 60;

/** Write/read budget, matching `firebaseService`'s own. */
const TIMEOUT_MS = 10000;

/**
 * Local copies of two `firebaseService` helpers.
 *
 * Both are module-private there. Duplicating fifteen lines is preferable to
 * widening that module's public surface for the sake of this one, and it keeps this
 * file independently readable.
 */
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

/** How long after a server read a query may be answered from the local cache. */
export const CACHE_FRESH_MS = 30 * 60 * 1000;

/** `localStorage.getItem`, or null where storage is missing or throws. */
function safeGet(key) {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** `localStorage.setItem`, ignoring missing or throwing storage. */
function safeSet(key, value) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage full or blocked: the next read simply goes to the server.
  }
}


/**
 * Cache-first one-shot read of `q`. `now` is a test seam.
 *
 * @param {Object} q the Firestore query
 * @param {string} circleId
 * @param {string} queryKey identifies the query within the circle
 * @param {string} message timeout message for the server read
 * @param {() => number} [now]
 */
export async function readCacheFirst(q, circleId, queryKey, message, now = Date.now) {
  watchLoveReadVisibility();
  const key = freshKey(circleId, queryKey);
  const stored = safeGet(key);
  const last = stored === null ? NaN : Number(stored);
  if (Number.isFinite(last) && now() - last < CACHE_FRESH_MS) {
    let cached = null;
    try {
      cached = await getDocsFromCache(q);
    } catch {
      cached = null;
    }
    if (cached && !cached.empty) {
      return cached;
    }
  }
  const startedAt = loveReadGeneration();
  const snapshot = await withTimeout(getDocs(q), message);
  // A read that was already in flight when the clocks were dropped may predate the
  // new content, so it must not mark the query fresh.
  if (!snapshot?.metadata?.fromCache && startedAt === loveReadGeneration()) {
    safeSet(key, String(now()));
  }
  return snapshot;
}

/** `date` as a local `YYYY-MM-DD`. */
function localDay(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Whether a note's body is readable by this viewer, per the client's own clock. */
function isBodyReadable(note, viewerUid, now) {
  // The author wrote it, so they may always re-read it.
  if (note.authorId === viewerUid) {
    return true;
  }
  if (note.kind !== NOTE_KINDS.LOCKED) {
    return true;
  }
  const unlockAt = toDateOrNull(note.unlockAt);
  return Boolean(unlockAt) && unlockAt <= now;
}

/**
 * Loads a circle's newest notes (up to 60 by `createdAt`), with body text attached
 * only where it is readable.
 *
 * The returned `text` is `undefined` for a note still locked — and that is not the
 * client choosing to withhold it. The body document is simply not requested (and
 * would be refused if it were), so a locked note's words never reach this device.
 *
 * A body read that fails for any other reason — network, a race with a deletion, a
 * rule change — leaves `text` undefined too. The engine treats a locked note with
 * no text as still locked and an unlocked one with no text as unusable, so either
 * way the outcome is a different surprise rather than an empty card.
 *
 * @param {string} circleId
 * @param {string} viewerUid
 * @param {Date} [now]
 * @returns {Promise<Array<Object>>} notes, newest first
 */
export async function fetchLoveNotes(circleId, viewerUid, now = new Date()) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    return [];
  }

  const snapshot = await readCacheFirst(
    query(
      collection(db, 'loveNotes'),
      where('circleId', '==', circleId),
      orderBy('createdAt', 'desc'),
      limit(FETCH_LIMIT)
    ),
    circleId,
    'loveNotes',
    'Loading your notes is taking longer than expected.'
  );

  return attachReadableBodies(snapshot, viewerUid, now);
}

/**
 * Loads the viewer's own notes in a circle, newest first, with their bodies.
 *
 * The query is scoped to `authorId == viewerUid` on the server, so no partner note
 * metadata or body is ever read. The author may always read their own bodies.
 *
 * @param {string} circleId
 * @param {string} authorUid
 * @returns {Promise<Array<Object>>} notes, newest first
 */
export async function fetchMyLoveNotes(circleId, authorUid) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId || !authorUid) {
    return [];
  }

  const snapshot = await readCacheFirst(
    query(
      collection(db, 'loveNotes'),
      where('circleId', '==', circleId),
      where('authorId', '==', authorUid),
      orderBy('createdAt', 'desc'),
      limit(FETCH_LIMIT)
    ),
    circleId,
    `loveNotes.author.${authorUid}`,
    'Loading your notes is taking longer than expected.'
  );

  return attachReadableBodies(snapshot, authorUid, new Date());
}

/**
 * Attaches body text to each note in a query snapshot where the viewer may read it,
 * and returns the notes newest first.
 */
async function attachReadableBodies(snapshot, viewerUid, now) {
  const notes = snapshot.docs.map((docSnap) => ({
    id: docSnap.id,
    ...docSnap.data(),
  }));

  // Bodies are fetched in parallel and independently: one failure must not lose the
  // rest, so each read resolves to undefined rather than rejecting the batch.
  const bodies = await Promise.all(
    notes.map(async (note) => {
      if (!isBodyReadable(note, viewerUid, now)) {
        return undefined;
      }
      try {
        // A body never changes once written, and a locked one cannot be cached
        // before it unlocks, so the cache needs no clock; a miss goes to the server.
        const ref = doc(db, 'loveNoteBodies', note.id);
        const bodySnap = await getDocFromCache(ref).catch(() => getDoc(ref));
        if (!bodySnap.exists()) {
          return undefined;
        }
        const text = bodySnap.data().text;
        return typeof text === 'string' ? text : undefined;
      } catch {
        // Denied (still locked, server-side) or unreachable. Either way: no text.
        return undefined;
      }
    })
  );

  return notes
    .map((note, index) => ({ ...note, text: bodies[index] }))
    .sort((a, b) => {
      const aTime = toDateOrNull(a.createdAt);
      const bTime = toDateOrNull(b.createdAt);
      return (bTime ? bTime.getTime() : 0) - (aTime ? aTime.getTime() : 0);
    });
}

/**
 * Writes a note: metadata first, then the body.
 *
 * ORDER MATTERS, and it is the opposite of what you might reach for. The metadata
 * document is written FIRST because the body rule reads it to decide whether the
 * body may be released — a body with no metadata is unreadable by anyone, whereas
 * metadata with no body is a teaser that resolves to "nothing to show" and is
 * skipped. So a failure between the two writes fails safe in the direction of
 * privacy rather than exposure.
 *
 * A failed body write rolls the metadata back, mirroring `publishSnap`, so a note
 * is never left as a permanent empty promise.
 *
 * @param {Object} input
 * @param {string} input.circleId
 * @param {string} input.recipientId the partner this is for
 * @param {'romantic'|'secret'|'locked'} input.kind
 * @param {string} input.text the note itself
 * @param {string} [input.label] shown on a locked teaser, e.g. "Open on our anniversary"
 * @param {Date|string|null} [input.unlockAt] required for `locked`
 * @returns {Promise<{ id: string }>}
 */
export async function createLoveNote({ circleId, recipientId, kind, text, label, unlockAt }) {
  const current = requireAuth();

  if (!circleId || typeof circleId !== 'string') {
    throw new Error('A circleId is required.');
  }
  if (!recipientId || typeof recipientId !== 'string') {
    throw new Error('Add your partner to the circle before leaving them a note.');
  }
  if (!Object.values(NOTE_KINDS).includes(kind)) {
    throw new Error(`Unsupported note kind: ${String(kind)}`);
  }

  const body = sanitizeInput(text).slice(0, MAX_NOTE_LENGTH);
  if (body === '') {
    throw new Error('Write something first.');
  }

  let unlockDate = null;
  if (kind === NOTE_KINDS.LOCKED) {
    // A date-picker `YYYY-MM-DD` unlocks at the author's local midnight, not UTC's.
    unlockDate = parseDateInput(unlockAt);
    if (!unlockDate) {
      throw new Error('Choose when this should unlock.');
    }
    // A locked note that is already open is not a locked note; it would show up
    // immediately, which is certainly not what the author intended to build.
    if (unlockDate <= new Date()) {
      throw new Error('Pick a date in the future.');
    }
  }

  const noteRef = doc(collection(db, 'loveNotes'));
  const noteId = noteRef.id;

  await withTimeout(
    setDoc(noteRef, {
      id: noteId,
      circleId,
      authorId: current.uid,
      recipientId,
      kind,
      label: sanitizeInput(label).slice(0, MAX_LABEL_LENGTH),
      unlockAt: unlockDate,
      // The picked day in the author's own calendar, so the relay can name it in a
      // push without guessing the author's timezone from `unlockAt`.
      ...(unlockDate ? { unlockDay: localDay(unlockDate) } : {}),
      cancelled: false,
      createdAt: serverTimestamp(),
    }),
    'Saving your note is taking longer than expected.'
  );

  try {
    await withTimeout(
      setDoc(doc(db, 'loveNoteBodies', noteId), { noteId, circleId, text: body }),
      'Saving your note is taking longer than expected.'
    );
  } catch (bodyError) {
    try {
      await deleteDoc(noteRef);
    } catch (cleanupError) {
      console.error('Could not roll back an orphaned love note:', cleanupError);
    }
    throw bodyError;
  }

  // Best-effort push to the recipient, only once both documents are saved. Not
  // awaited: `notifyEvent` never rejects, and the author should not wait on the relay.
  // The relay builds the text itself and never reads the body.
  void notifyEvent('note', noteId);

  return { id: noteId };
}

/**
 * Deletes a note for both partners: its metadata and its body, in one batch.
 *
 * One batch so the two documents go together: a body left behind would be words
 * nobody can see, and metadata left behind would be a teaser with nothing in it.
 * Only the author may delete either (see the `loveNotes` and `loveNoteBodies`
 * rules). The body rule reads the metadata to find the author, and inside a batch
 * that read sees the documents as they were before the batch, so the order of the
 * two deletes does not matter. Deleting a note that is already gone is a no-op.
 *
 * @param {string} noteId
 * @returns {Promise<void>}
 */
export async function deleteLoveNote(noteId) {
  requireAuth();
  if (!noteId || typeof noteId !== 'string') {
    throw new Error('A noteId is required.');
  }
  const batch = writeBatch(db);
  batch.delete(doc(db, 'loveNoteBodies', noteId));
  batch.delete(doc(db, 'loveNotes', noteId));
  await withTimeout(batch.commit(), 'Deleting this note is taking longer than expected.');
}

/**
 * Loads a circle's authored memories.
 *
 * Unlike notes, a memory has nothing to hide — both partners wrote them together
 * and both may read them — so there is no body split and no time gate.
 *
 * @param {string} circleId
 * @returns {Promise<Array<Object>>}
 */
export async function fetchMemories(circleId) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    return [];
  }

  const snapshot = await readCacheFirst(
    query(
      collection(db, 'memories'),
      where('circleId', '==', circleId),
      orderBy('createdAt', 'desc'),
      limit(FETCH_LIMIT)
    ),
    circleId,
    'memories',
    'Loading your memories is taking longer than expected.'
  );

  return snapshot.docs.map((docSnap) => ({
    id: docSnap.id,
    ...docSnap.data(),
  }));
}

/**
 * Normalizes and validates an authored quiz, or returns null.
 *
 * A quiz is only ever authored, never generated — the app does not know where a
 * photo was taken or who took it, so a generated question would be inventing facts
 * about someone's life. Rejecting a malformed one here rather than at render time
 * means a broken quiz is never stored in the first place.
 */
function normalizeQuiz(quiz) {
  if (!quiz || typeof quiz !== 'object') {
    return null;
  }

  const question = sanitizeInput(quiz.question).slice(0, MAX_QUIZ_QUESTION_LENGTH);
  if (question === '') {
    return null;
  }

  const options = (Array.isArray(quiz.options) ? quiz.options : [])
    .map((option) => sanitizeInput(option).slice(0, MAX_QUIZ_OPTION_LENGTH))
    .filter((option) => option !== '')
    .slice(0, MAX_QUIZ_OPTIONS);

  if (options.length < 2) {
    return null;
  }

  const answerIndex = Number(quiz.answerIndex);
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
    return null;
  }

  return { question, options, answerIndex };
}

/**
 * Writes a memory: a story, optionally pinned to a photo, optionally with a quiz.
 *
 * A memory with neither a story nor a photo is rejected — that is the empty card the
 * experience must never show, and the cheapest place to prevent it is before it is
 * stored.
 *
 * @param {Object} input
 * @param {string} input.circleId
 * @param {string} [input.snapId] the photo this memory is about
 * @param {string} [input.story] the words
 * @param {Date|string|null} [input.happenedAt] when it happened, if known
 * @param {Object} [input.quiz] `{ question, options, answerIndex }`
 * @returns {Promise<{ id: string }>}
 */
export async function createMemory({ circleId, snapId, story, happenedAt, quiz }) {
  const current = requireAuth();

  if (!circleId || typeof circleId !== 'string') {
    throw new Error('A circleId is required.');
  }

  const text = sanitizeInput(story).slice(0, MAX_STORY_LENGTH);
  const photoId = typeof snapId === 'string' && snapId !== '' ? snapId : null;

  if (text === '' && !photoId) {
    throw new Error('Add a story, a photo, or both.');
  }

  const memoryRef = doc(collection(db, 'memories'));

  await withTimeout(
    setDoc(memoryRef, {
      id: memoryRef.id,
      circleId,
      authorId: current.uid,
      snapId: photoId,
      story: text,
      happenedAt: parseDateInput(happenedAt),
      // Stored as null rather than omitted when invalid, so a reader never has to
      // distinguish "no quiz" from "a quiz that failed validation".
      quiz: normalizeQuiz(quiz),
      createdAt: serverTimestamp(),
    }),
    'Saving this memory is taking longer than expected.'
  );

  // Best-effort push to the partner after the write succeeded; never rejects.
  void notifyEvent('memory', memoryRef.id);

  return { id: memoryRef.id };
}

/**
 * Deletes a memory. Its photo is untouched — the memory is an annotation on a snap,
 * not a container for it, so removing the note must not remove the picture.
 *
 * @param {string} memoryId
 * @returns {Promise<void>}
 */
export async function deleteMemory(memoryId) {
  requireAuth();
  if (!memoryId || typeof memoryId !== 'string') {
    throw new Error('A memoryId is required.');
  }
  await withTimeout(
    deleteDoc(doc(db, 'memories', memoryId)),
    'Deleting this memory is taking longer than expected.'
  );
}
