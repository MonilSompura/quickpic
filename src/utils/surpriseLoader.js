/**
 * The loading and selection half of `useSurprise`.
 *
 * Only reached through the hook's dynamic import, once a user and circle exist, so
 * the surprise engine, the love/inbox reads and the sweet-message pools stay off
 * the initial route. See `useSurprise` for the behaviour this implements.
 */

import { fetchRecentSnaps } from './firebaseService';
import { fetchLoveNotes, invalidateLoveReads } from './loveService';
import { nameFromSnaps } from './partnerInbox';
import {
  buildCandidates,
  buildInbox,
  inboxItemKey,
  seenFromRecent,
  selectSurprise,
  selectSweetOnly,
  selectUnseenOnOpen,
} from './surpriseEngine';
import {
  markSeen,
  markSeenBeforeFirstRun,
  readRecentKeys,
  readSeenKeys,
  rememberSurprise,
} from './surpriseHistory';
import { loadSweetMessages } from './sweetMessages';

/** The sweet-message service, loaded with the first surprise rather than at startup. */
const importSweetService = () => import('./sweetMessageService');

/**
 * How many recent snaps are read to name the partner. Photos are never shown on
 * open; they only supply the sender's display name for a note or a partner line.
 * `fetchRecentSnaps` caps at 50 regardless.
 */
const SNAP_POOL_SIZE = 50;

function unwrap(result, label) {
  if (result.status === 'fulfilled' && Array.isArray(result.value)) {
    return result.value;
  }
  if (result.status === 'rejected') {
    console.warn(`Surprise: could not load ${label}:`, result.reason);
  }
  return [];
}

/**
 * Loads the notes (for new romantic notes) and, with `photos`, the recent photos
 * that name their author. Memories are inbox-only, so they are not read here.
 *
 * The reads run in parallel and fail INDEPENDENTLY (`allSettled`): a failed photo
 * read only costs the author's name, and a failed notes read leaves the sweet line.
 */
async function loadPools(circleId, viewerUid, { photos }) {
  const [snapsResult, notesResult] = await Promise.allSettled([
    photos ? fetchRecentSnaps(circleId, SNAP_POOL_SIZE) : Promise.resolve([]),
    fetchLoveNotes(circleId, viewerUid),
  ]);
  return {
    snaps: unwrap(snapsResult, 'photos'),
    notes: unwrap(notesResult, 'notes'),
  };
}

/**
 * Loads the sweet-message inputs for the automatic surprise.
 *
 * Each read fails independently. A failed built-in load leaves no built-ins; a
 * failed settings read hides nothing; a failed partner-line read leaves the
 * built-ins alone. With `builtins` false only the partner lines are read.
 */
async function loadSweetPools(circleId, viewerUid, { builtins }) {
  const service = importSweetService();
  const [linesResult, settingsResult, customResult] = await Promise.allSettled([
    builtins ? loadSweetMessages() : Promise.resolve([]),
    builtins
      ? service.then((s) => s.fetchSweetMessageSettings(circleId))
      : Promise.resolve({ hiddenBuiltinIds: [] }),
    service.then((s) => s.fetchSweetMessagesForMe(circleId, viewerUid)),
  ]);
  const warn = (result, label) => {
    if (result.status === 'rejected') {
      console.warn(`Surprise: could not load ${label}:`, result.reason);
    }
  };
  warn(linesResult, 'built-in sweet messages');
  warn(settingsResult, 'sweet message settings');
  warn(customResult, 'sweet messages from your partner');

  const fulfilled = (result) => (result.status === 'fulfilled' ? result.value : undefined);
  const lines = fulfilled(linesResult);
  const settings = fulfilled(settingsResult);
  const custom = fulfilled(customResult);
  return {
    sweetMessages: Array.isArray(lines) ? lines : [],
    hiddenSweetIds: Array.isArray(settings?.hiddenBuiltinIds) ? settings.hiddenBuiltinIds : [],
    customSweetMessages: Array.isArray(custom) ? custom : [],
  };
}

/** The partner's display name, from a photo they sent, for a partner-written line. */
function attachAuthorName(chosen, snaps) {
  if (!chosen || chosen.custom !== true) {
    return chosen;
  }
  const authorName = nameFromSnaps(snaps, chosen.authorId);
  return authorName ? { ...chosen, authorName } : chosen;
}

/**
 * The unseen romantic notes for this open, newest first, as surprises flagged
 * `isNew` and named after their author where a photo of theirs gives the name.
 * Every other unseen kind is left unseen for the inbox. On a first run, anything
 * older than a day is recorded as seen first, and content already shown as a
 * random surprise before the seen-store existed is recorded as seen rather than
 * shown again.
 */
function unseenQueue(pools, uid, circleId, now) {
  const inbox = buildInbox({ notes: pools.notes, viewerUid: uid, now });
  markSeenBeforeFirstRun(uid, circleId, inbox, now);
  markSeen(uid, circleId, seenFromRecent(inbox, readRecentKeys(uid, circleId)));
  return selectUnseenOnOpen({ inbox, seenKeys: readSeenKeys(uid, circleId) }).map((item) => {
    const authorName = nameFromSnaps(pools.snaps, item.surprise.note?.authorId);
    return { ...item.surprise, isNew: true, ...(authorName ? { authorName } : {}) };
  });
}

/**
 * Prepares the session surprise: the unseen romantic notes when there are any,
 * otherwise one sweet line (`full`: built-in or partner-written; `sweetOnly`:
 * partner-written only). Never a photo. Resolves to `{ chosen, waiting }`, or null
 * when there is nothing to show or the load failed. Nothing is recorded as shown
 * here; that is left to whoever displays it.
 *
 * @param {'full'|'sweetOnly'} mode
 * @param {string} uid
 * @param {string} circleId
 */
export async function prepareSessionSurprise(mode, uid, circleId) {
  try {
    const full = mode === 'full';
    const [pools, sweet] = await Promise.all([
      // Sweet-only reads the partner's romantic notes and lines only: no built-ins,
      // no photos.
      loadPools(circleId, uid, { photos: full }),
      loadSweetPools(circleId, uid, { builtins: full }),
    ]);
    const now = new Date();
    const unseen = unseenQueue(pools, uid, circleId, now);
    if (unseen.length > 0) {
      const [chosen, ...waiting] = unseen;
      return { chosen, waiting };
    }
    // Nothing new: a sweet line only, never a photo or an older note.
    const draw = {
      candidates: buildCandidates({ ...sweet, viewerUid: uid, now }),
      recentKeys: readRecentKeys(uid, circleId),
    };
    const chosen = full
      ? attachAuthorName(selectSurprise(draw), pools.snaps)
      : selectSweetOnly(draw);
    return chosen ? { chosen, waiting: [] } : null;
  } catch (error) {
    // Silent by design — see the `useSurprise` header.
    console.warn('Surprise: could not prepare one for this session:', error);
    return null;
  }
}

/**
 * The unseen romantic notes on a return to the app, read fresh from the server.
 * Photos are read only to name the author, and only when there is something to
 * show in a mode that reads photos at all.
 *
 * @param {'full'|'sweetOnly'} mode
 * @param {string} uid
 * @param {string} circleId
 * @returns {Promise<Array<Object>>}
 */
export async function prepareResumeSurprise(mode, uid, circleId) {
  try {
    invalidateLoveReads(circleId);
    const notes = await fetchLoveNotes(circleId, uid);
    const now = new Date();
    const unseen = unseenQueue({ notes, snaps: [] }, uid, circleId, now);
    if (unseen.length === 0 || mode !== 'full') {
      return unseen;
    }
    const [snapsResult] = await Promise.allSettled([fetchRecentSnaps(circleId, SNAP_POOL_SIZE)]);
    const snaps = unwrap(snapsResult, 'photos');
    return unseen.map((item) => {
      const authorName = nameFromSnaps(snaps, item.note?.authorId);
      return authorName ? { ...item, authorName } : item;
    });
  } catch (error) {
    console.warn('Surprise: could not check for new notes on return:', error);
    return [];
  }
}

/** Records a surprise as displayed: recent-memory, and seen when it is partner content. */
export function recordShown(uid, circleId, shown) {
  rememberSurprise(uid, circleId, shown.key);
  const seenKey = inboxItemKey(shown);
  if (shown.isNew && seenKey) {
    markSeen(uid, circleId, seenKey);
  }
}
