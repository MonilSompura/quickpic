/**
 * Surprise Engine
 *
 * Decides WHAT to show on app open, and builds the Lovebox inbox.
 *
 * Pure: no Firestore, no DOM, no clock, no `Math.random` unless one is handed in.
 * The caller injects `now` and `random`. Loading the content is the loader's job;
 * this module only chooses among what it is given.
 *
 * ---------------------------------------------------------------------------
 * WHAT MAY POP UP ON OPEN
 * ---------------------------------------------------------------------------
 *
 * 1. NEW ROMANTIC NOTES FIRST. Unseen romantic notes addressed to the viewer are
 *    shown, newest first (`selectUnseenOnOpen`). Secrets, locked notes, memories
 *    and quizzes never pop up; they wait in the Lovebox inbox (`buildInbox`).
 *
 * 2. OTHERWISE A SWEET LINE, OR NOTHING. With nothing new, the automatic surprise
 *    is one sweet line (`selectSurprise`): cute or motivational, built-in or
 *    written by the partner. The sweet-only audience gets partner-written lines
 *    only (`selectSweetOnly`). An empty pool shows nothing.
 *
 * NEVER A PHOTO, AND NO RANDOM NOTE. Photos are never shown on open, and a romantic
 * note is shown only while it is new; afterwards it lives in the inbox.
 *
 * In the draw, a line still in the recent-memory is skipped while another exists,
 * and repeated only once every line is recent. From 19:00 to 07:00 local no
 * motivational line is offered (`isNight`).
 */

import {
  SURPRISE_TYPES,
  CUSTOM_SWEET_ID_PREFIX,
  CUSTOM_SWEET_SHARE,
  formatMemoryDate,
  isUsablePhoto,
  surpriseKey,
  toDateOrNull,
} from './surpriseTypes';
import { SWEET_CATEGORIES } from './sweetMessages';

/**
 * @typedef {Object} Surprise
 * @property {string} type one of `SURPRISE_TYPES`
 * @property {string} key stable identity, for the recent-memory
 * @property {Object} [snap] the canonical Snap, when the surprise shows a photo
 * @property {Object} [note] the love-note metadata, for message kinds
 * @property {Object} [memory] the memory document, for memory/quiz kinds
 * @property {Object} [quiz] `{ question, options, answerIndex }`, quiz only

 * @property {string} [text] message body, for message kinds
 * @property {string} [dateLabel] a formatted date, ONLY when one was stored
 * @property {boolean} [unlocked] locked kind: whether it may be opened now
 */

/** Uniform pick. Total: returns `undefined` only for an empty list. */
function pickOne(items, random) {
  if (!Array.isArray(items) || items.length === 0) {
    return undefined;
  }
  const index = Math.floor(random() * items.length);
  // `random()` returning exactly 1 (permitted by some injected generators, though
  // not by `Math.random`) would index past the end.
  return items[Math.min(index, items.length - 1)];
}

/* ------------------------------------------------------------------------- *
 * CANDIDATE BUILDERS — each returning a possibly-empty list.
 * ------------------------------------------------------------------------- */

/**
 * Authored memories, with their photo attached when it still exists.
 *
 * A memory whose photo has since been deleted is still a candidate — the story is
 * the point, and the brief says so explicitly. A memory with NEITHER a story nor a
 * photo is not, since that is the empty card the brief forbids.
 */
function buildMemoryCandidates(memories, snapsById) {
  return memories
    .map((memory) => {
      const snap = memory.snapId ? snapsById.get(memory.snapId) : undefined;
      return {
        memory,
        snap: snap && isUsablePhoto(snap) ? snap : undefined,
      };
    })
    .filter(({ memory, snap }) => {
      const hasStory = typeof memory.story === 'string' && memory.story.trim() !== '';
      return hasStory || Boolean(snap);
    })
    .map(({ memory, snap }) => {
      const happenedAt = toDateOrNull(memory.happenedAt);
      return {
        type: SURPRISE_TYPES.MEMORY,
        key: surpriseKey(SURPRISE_TYPES.MEMORY, memory.id),
        memory,
        snap,
        // Only when a date was actually recorded. No date is shown otherwise.
        dateLabel: happenedAt ? formatMemoryDate(happenedAt) : undefined,
      };
    });
}

/**
 * Quizzes, which are authored onto a memory rather than generated.
 *
 * Generating a question would mean inventing an answer — the app does not know
 * where a photo was taken or who took it, and guessing would produce a quiz that
 * is wrong about the couple's own life. So a quiz exists only when someone wrote
 * one, and a malformed one (no question, fewer than two options, an answer index
 * out of range) is discarded rather than shown half-working.
 */
function buildQuizCandidates(memories, snapsById) {
  return memories
    .filter((memory) => {
      const quiz = memory.quiz;
      if (!quiz || typeof quiz.question !== 'string' || quiz.question.trim() === '') {
        return false;
      }
      if (!Array.isArray(quiz.options) || quiz.options.length < 2) {
        return false;
      }
      const answer = quiz.answerIndex;
      return Number.isInteger(answer) && answer >= 0 && answer < quiz.options.length;
    })
    .map((memory) => {
      const snap = memory.snapId ? snapsById.get(memory.snapId) : undefined;
      return {
        type: SURPRISE_TYPES.QUIZ,
        key: surpriseKey(SURPRISE_TYPES.QUIZ, memory.id),
        memory,
        quiz: memory.quiz,
        snap: snap && isUsablePhoto(snap) ? snap : undefined,
      };
    });
}

/**
 * Notes of a given kind addressed to the viewer.
 *
 * `recipientId` is matched here as well as in the security rules. The rules are
 * the boundary that makes it safe; this check is what makes it CORRECT — without
 * it, a note the viewer is allowed to read (because they authored it) would be
 * offered to them as though their partner had left it for them.
 */
function buildNoteCandidates(notes, kind, type, viewerUid) {
  return notes
    .filter(
      (note) =>
        note &&
        note.kind === kind &&
        note.recipientId === viewerUid &&
        note.cancelled !== true &&
        typeof note.text === 'string' &&
        note.text.trim() !== ''
    )
    .map((note) => ({
      type,
      key: surpriseKey(type, note.id),
      note,
      text: note.text,
    }));
}

/**
 * Locked surprises addressed to the viewer — both the still-waiting teasers and
 * the ones whose moment has arrived.
 *
 * A LOCKED candidate carries no body text at all. That is not a UI decision: the
 * body lives in a separate document the security rules will not release early, so
 * a locked teaser physically cannot leak its contents, even to a modified client.
 * `unlocked` reflects whether the body was successfully loaded.
 */
function buildLockedCandidates(notes, viewerUid, now) {
  return notes
    .filter(
      (note) =>
        note &&
        note.kind === 'locked' &&
        note.recipientId === viewerUid &&
        note.cancelled !== true
    )
    .map((note) => {
      const unlockAt = toDateOrNull(note.unlockAt);
      // A locked note with no readable unlock date is treated as still locked
      // rather than open — failing closed is the only safe direction here.
      const unlocked = Boolean(unlockAt) && unlockAt <= now;
      return {
        type: SURPRISE_TYPES.LOCKED,
        key: surpriseKey(SURPRISE_TYPES.LOCKED, note.id),
        note,
        unlocked,
        text: unlocked && typeof note.text === 'string' ? note.text : undefined,
        dateLabel: unlockAt ? formatMemoryDate(unlockAt) : undefined,
      };
    })
    // An unlocked note whose body never arrived would render as an empty reveal,
    // so it is dropped; the still-locked teaser is always showable.
    .filter((candidate) => !candidate.unlocked || Boolean(candidate.text));
}

/**
 * Built-in sweet messages, one candidate per line.
 *
 * Each line keys on its own id, so the shared recent-memory avoids repeating a
 * specific line without suppressing the whole pool.
 */
function buildSweetCandidates(sweetMessages, hiddenIds) {
  return sweetMessages
    .filter(
      (line) =>
        line &&
        typeof line.id === 'string' &&
        line.id !== '' &&
        !hiddenIds.has(line.id) &&
        typeof line.text === 'string' &&
        line.text.trim() !== ''
    )
    .map((line) => ({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, line.id),
      text: line.text,
      category: line.category,
    }));
}

/**
 * Partner-written sweet messages addressed to the viewer.
 *
 * Keyed `custom-<docId>` under the same type, so the recent-memory treats them
 * exactly like built-in lines. `recipientId` is matched here for the same reason
 * as notes: the author may read their own lines, and must not be shown them as
 * though the partner wrote them.
 */
function buildCustomSweetCandidates(lines, viewerUid) {
  return lines
    .filter(
      (line) =>
        line &&
        typeof line.id === 'string' &&
        line.id !== '' &&
        line.recipientId === viewerUid &&
        line.authorId !== viewerUid &&
        typeof line.text === 'string' &&
        line.text.trim() !== ''
    )
    .map((line) => ({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, `${CUSTOM_SWEET_ID_PREFIX}${line.id}`),
      text: line.text,
      category: line.category,
      custom: true,
      authorId: line.authorId,
    }));
}

/**
 * The automatic surprise's draw: sweet lines only, keyed by type. Photos and notes
 * have no pool here; new romantic notes come through `selectUnseenOnOpen`.
 *
 * @param {Object} input
 * @param {Array<Object>} [input.sweetMessages] built-in lines (from `loadSweetMessages`);
 *   the automatic surprise passes the pool, and omitting it leaves partner content only
 * @param {Array<string>} [input.hiddenSweetIds] built-in ids to leave out
 * @param {Array<Object>} [input.customSweetMessages] partner-written sweet-message docs;
 *   only those addressed to `viewerUid` become candidates
 * @param {string} input.viewerUid whose surprises these are
 * @param {Date} [input.now] also decides the quiet hours (`isNight`), which
 *   drop motivational sweet messages, built-in and partner-written alike
 * @returns {Record<string, Array<Surprise>>}
 */
export function buildCandidates({
  sweetMessages = [],
  hiddenSweetIds = [],
  customSweetMessages = [],
  viewerUid = '',
  now = new Date(),
} = {}) {
  const safeSweet = Array.isArray(sweetMessages) ? sweetMessages : [];
  const safeCustom = Array.isArray(customSweetMessages) ? customSweetMessages : [];
  const hidden = new Set(Array.isArray(hiddenSweetIds) ? hiddenSweetIds : []);

  return {
    [SURPRISE_TYPES.SWEET_MESSAGE]: [
      ...buildCustomSweetCandidates(safeCustom, viewerUid),
      ...buildSweetCandidates(safeSweet, hidden),
    ].filter((candidate) => !isNight(now) || candidate.category !== SWEET_CATEGORIES.MOTIVATIONAL),
  };
}

/**
 * Whether `now` falls in the quiet hours, 19:00 to 07:00 local time, when no
 * motivational sweet message is shown. An empty pool after this filter is the
 * same as having no pool.
 *
 * @param {Date} now
 * @returns {boolean}
 */
export function isNight(now) {
  const hour = now instanceof Date ? now.getHours() : NaN;
  return hour >= 19 || hour < 7;
}

/**
 * Picks one sweet message from `pool`.
 *
 * Partner-written lines are preferred: with both kinds present, a partner line is
 * drawn with probability `CUSTOM_SWEET_SHARE`, otherwise the kind that exists is
 * used without spending a draw. Within the chosen kind a line not in `recent` is
 * picked uniformly; if that kind is all recent the other kind's fresh lines are
 * used, and only when everything is recent is a repeat allowed.
 */
function pickSweet(pool, recent, random) {
  const custom = pool.filter((candidate) => candidate.custom === true);
  const builtin = pool.filter((candidate) => candidate.custom !== true);
  let primary = custom.length > 0 ? custom : builtin;
  let secondary = primary === custom ? builtin : [];
  if (custom.length > 0 && builtin.length > 0 && random() >= CUSTOM_SWEET_SHARE) {
    primary = builtin;
    secondary = custom;
  }
  const isFresh = (candidate) => !recent.has(candidate.key);
  const fresh = primary.filter(isFresh);
  if (fresh.length > 0) {
    return pickOne(fresh, random);
  }
  const otherFresh = secondary.filter(isFresh);
  if (otherFresh.length > 0) {
    return pickOne(otherFresh, random);
  }
  return pickOne(primary, random);
}

/**
 * Chooses a partner-written sweet message for a viewer whose automatic surprise
 * is otherwise off.
 *
 * Returns null unless the partner has written something: this mode shows nothing
 * else. Built-in lines are ignored.
 *
 * @param {Object} input
 * @param {Record<string, Array<Surprise>>} input.candidates from `buildCandidates`
 * @param {Array<string>} [input.recentKeys]
 * @param {() => number} [input.random]
 * @returns {Surprise|null}
 */
export function selectSweetOnly({ candidates, recentKeys = [], random = Math.random }) {
  const pools = candidates && typeof candidates === 'object' ? candidates : {};
  const sweet = Array.isArray(pools[SURPRISE_TYPES.SWEET_MESSAGE])
    ? pools[SURPRISE_TYPES.SWEET_MESSAGE]
    : [];
  const custom = sweet.filter((candidate) => candidate && candidate.custom === true);
  if (custom.length === 0) {
    return null;
  }
  const recent = new Set(Array.isArray(recentKeys) ? recentKeys : []);
  return pickSweet(custom, recent, random) || null;
}

/**
 * Chooses the automatic surprise when nothing is new: one sweet line, cute or
 * motivational, built-in or partner-written (partner lines preferred, see
 * `pickSweet`). Never a photo and never a note.
 *
 * Returns null when the pool is empty, so nothing is shown. Never throws, for any
 * input including `null`.
 *
 * @param {Object} input
 * @param {Record<string, Array<Surprise>>} input.candidates from `buildCandidates`
 * @param {Array<string>} [input.recentKeys] most-recently-shown keys
 * @param {() => number} [input.random] injectable, for deterministic tests
 * @returns {Surprise|null}
 */
export function selectSurprise(input) {
  const { candidates, recentKeys = [], random = Math.random } =
    input && typeof input === 'object' ? input : {};
  const pools = candidates && typeof candidates === 'object' ? candidates : {};
  const sweet = Array.isArray(pools[SURPRISE_TYPES.SWEET_MESSAGE])
    ? pools[SURPRISE_TYPES.SWEET_MESSAGE].filter(Boolean)
    : [];
  if (sweet.length === 0) {
    return null;
  }
  const recent = new Set(Array.isArray(recentKeys) ? recentKeys : []);
  return pickSweet(sweet, recent, random) || null;
}

/* ------------------------------------------------------------------------- *
 * INBOX — what the partner left for the viewer, and which of it is new.
 * ------------------------------------------------------------------------- */

/**
 * The seen-store key for a surprise that came from the partner, or null.
 *
 * Notes and memories key on their document id, independent of how they are drawn,
 * so a memory seen as a quiz is also seen as a story. A locked note has two keys:
 * `teaser:<id>` while it is still waiting and `note:<id>` once it opens, so seeing
 * the teaser does not hide the words when they arrive.
 *
 * @param {Surprise} surprise
 * @returns {string|null}
 */
export function inboxItemKey(surprise) {
  if (!surprise || typeof surprise !== 'object') {
    return null;
  }
  switch (surprise.type) {
    case SURPRISE_TYPES.ROMANTIC_MESSAGE:
    case SURPRISE_TYPES.SECRET:
      return surprise.note?.id ? `note:${surprise.note.id}` : null;
    case SURPRISE_TYPES.LOCKED:
      if (!surprise.note?.id) {
        return null;
      }
      return surprise.unlocked ? `note:${surprise.note.id}` : `teaser:${surprise.note.id}`;
    case SURPRISE_TYPES.MEMORY:
    case SURPRISE_TYPES.QUIZ:
      return surprise.memory?.id ? `memory:${surprise.memory.id}` : null;
    default:
      return null;
  }
}

/** Milliseconds for sorting; an unreadable date sorts last. */
function timeOf(date) {
  return date ? date.getTime() : -Infinity;
}

/**
 * @typedef {Object} InboxItem
 * @property {string} key from `inboxItemKey`
 * @property {'note'|'memory'} kind
 * @property {boolean} openable false only for a locked note still waiting
 * @property {Date|null} time when it reached the viewer: creation, or the unlock
 *   moment for a note that has opened
 * @property {Surprise} surprise the card it opens as; a waiting locked note's
 *   surprise is its teaser and carries no text
 */

/**
 * Everything the partner left for the viewer, newest first: notes addressed to the
 * viewer (romantic, secret, and locked, waiting or open) and memories the partner
 * created. Cancelled notes, the viewer's own content, and anything with nothing to
 * show are left out.
 *
 * A memory with a valid quiz opens as the quiz, which shows its photo and reveals
 * the story after answering; any other memory opens as the story card.
 *
 * @param {Object} input
 * @param {Array<Object>} [input.notes] from `fetchLoveNotes`
 * @param {Array<Object>} [input.memories] from `fetchMemories`
 * @param {Array<Object>} [input.snaps] for memory photos
 * @param {string} input.viewerUid
 * @param {Date} [input.now]
 * @returns {Array<InboxItem>}
 */
export function buildInbox({ notes = [], memories = [], snaps = [], viewerUid = '', now = new Date() }) {
  if (!viewerUid) {
    return [];
  }
  const safeNotes = Array.isArray(notes) ? notes : [];
  const safeSnaps = Array.isArray(snaps) ? snaps : [];
  const partnerMemories = (Array.isArray(memories) ? memories : []).filter(
    (memory) =>
      memory &&
      typeof memory.id === 'string' &&
      memory.id !== '' &&
      typeof memory.authorId === 'string' &&
      memory.authorId !== '' &&
      memory.authorId !== viewerUid
  );
  const snapsById = new Map(
    safeSnaps.filter((snap) => snap && snap.id).map((snap) => [snap.id, snap])
  );

  const items = [];
  const addNote = (candidate) => {
    // A waiting locked note never carries words, even if a caller passed them.
    const surprise =
      candidate.type === SURPRISE_TYPES.LOCKED && !candidate.unlocked
        ? { ...candidate, text: undefined, note: { ...candidate.note, text: undefined } }
        : candidate;
    const created = toDateOrNull(surprise.note.createdAt);
    const unlockAt = surprise.unlocked ? toDateOrNull(surprise.note.unlockAt) : null;
    const time = unlockAt && timeOf(unlockAt) > timeOf(created) ? unlockAt : created;
    items.push({
      key: inboxItemKey(surprise),
      kind: 'note',
      openable: surprise.type !== SURPRISE_TYPES.LOCKED || surprise.unlocked === true,
      time,
      surprise,
    });
  };

  buildNoteCandidates(safeNotes, 'romantic', SURPRISE_TYPES.ROMANTIC_MESSAGE, viewerUid).forEach(addNote);
  buildNoteCandidates(safeNotes, 'secret', SURPRISE_TYPES.SECRET, viewerUid).forEach(addNote);
  buildLockedCandidates(safeNotes, viewerUid, now).forEach(addNote);

  const quizById = new Map(
    buildQuizCandidates(partnerMemories, snapsById).map((quiz) => [quiz.memory.id, quiz])
  );
  const storyById = new Map(
    buildMemoryCandidates(partnerMemories, snapsById).map((story) => [story.memory.id, story])
  );
  for (const memory of partnerMemories) {
    const surprise = quizById.get(memory.id) || storyById.get(memory.id);
    if (!surprise) {
      continue;
    }
    items.push({
      key: inboxItemKey(surprise),
      kind: 'memory',
      openable: true,
      time: toDateOrNull(memory.createdAt),
      surprise,
    });
  }

  return items
    .filter((item) => item.key)
    .sort((a, b) => timeOf(b.time) - timeOf(a.time));
}

/**
 * The inbox items not yet seen, newest first.
 *
 * @param {Object} input
 * @param {Array<InboxItem>} input.inbox from `buildInbox`
 * @param {Array<string>} [input.seenKeys] from `readSeenKeys`
 * @returns {Array<InboxItem>}
 */
export function selectUnseen({ inbox, seenKeys = [] }) {
  const seen = new Set(Array.isArray(seenKeys) ? seenKeys : []);
  return (Array.isArray(inbox) ? inbox : []).filter((item) => item && !seen.has(item.key));
}

/**
 * The unseen inbox items that may pop up on open, newest first: romantic notes
 * only. Every other kind stays unseen and waits in the inbox.
 *
 * @param {Object} input
 * @param {Array<InboxItem>} input.inbox from `buildInbox`
 * @param {Array<string>} [input.seenKeys] from `readSeenKeys`
 * @returns {Array<InboxItem>}
 */
export function selectUnseenOnOpen({ inbox, seenKeys = [] }) {
  return selectUnseen({ inbox, seenKeys }).filter(
    (item) => item.surprise?.type === SURPRISE_TYPES.ROMANTIC_MESSAGE
  );
}

/**
 * Inbox keys already shown as a random surprise, read from the recent-memory, so
 * content seen before the seen-store existed is not shown again as new.
 *
 * Locked notes are skipped: their recent key is the same before and after unlock,
 * so it cannot tell a seen teaser from seen words.
 *
 * @param {Array<InboxItem>} inbox
 * @param {Array<string>} recentKeys
 * @returns {Array<string>}
 */
export function seenFromRecent(inbox, recentKeys) {
  const recent = new Set(Array.isArray(recentKeys) ? recentKeys : []);
  return (Array.isArray(inbox) ? inbox : [])
    .filter((item) => {
      const { surprise } = item;
      if (surprise.type === SURPRISE_TYPES.LOCKED) {
        return false;
      }
      if (item.kind === 'memory') {
        return (
          recent.has(surpriseKey(SURPRISE_TYPES.MEMORY, surprise.memory.id)) ||
          recent.has(surpriseKey(SURPRISE_TYPES.QUIZ, surprise.memory.id))
        );
      }
      return recent.has(surprise.key);
    })
    .map((item) => item.key);
}
