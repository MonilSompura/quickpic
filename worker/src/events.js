/**
 * Non-snap notifications: reactions, love notes and memories.
 *
 * Same rules as the snap path in `index.js`:
 *
 *  - The request names an event by id and nothing else. Every word in the
 *    notification is built HERE from documents read as the service account, so a
 *    tampered client cannot choose what lands in the partner's notification tray.
 *  - The caller must own the event (their reaction, their note, their memory), be a
 *    member of its circle, and the recipient must be the other member.
 *
 * Love-note BODIES are never read. The notification for a secret or locked note must
 * not spoil it, and the cheapest way to guarantee that is for the words never to
 * reach this process. The `label` of a note is not used either: on a locked note it
 * is a teaser the author wrote for the reveal card, not for the lock screen.
 *
 * Romantic notes do not show their text either. The app delivers them as a surprise
 * that "can show up any time she opens the app" (see `LoveComposer`), so printing
 * the words on the lock screen would spend that surprise early.
 */

import { recipientsOf } from './recipients.js';

/** Request types the relay accepts. */
export const REQUEST_TYPES = Object.freeze(['snap', 'reaction', 'note', 'memory']);

/** FCM `type` for the scheduled "your locked note opened" push. */
export const TYPE_UNLOCK = 'unlock';

/** Ids are interpolated into document paths, so nothing that could escape one. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The emoji a reaction may be. Mirrors `REACTION_EMOJIS` in
 * `src/utils/firebaseService.js`. The security rules do not constrain the value, so
 * a direct API write could store any text there; only these are ever announced.
 */
export const REACTION_EMOJIS = Object.freeze(['❤️', '🔥', '😍', '😂', '😮', '👍']);

/** U+FE0F VARIATION SELECTOR-16, the "render as emoji" suffix. */
const VS16 = /\uFE0F/g;

/** Comparison form of an emoji: VS16 removed, so "❤" and "❤️" are the same reaction. */
export function normalizeEmoji(value) {
  return typeof value === 'string' ? value.replace(VS16, '') : '';
}

/** Normalized form -> the canonical emoji from `REACTION_EMOJIS`, used in the title. */
const CANONICAL_EMOJI = new Map(REACTION_EMOJIS.map((emoji) => [normalizeEmoji(emoji), emoji]));

/**
 * The canonical emoji for a stored reaction value, or `null` when it is not one of
 * `REACTION_EMOJIS`. VS16 is optional on input: keyboards, older builds and other
 * clients store "❤" (U+2764) and "❤️" (U+2764 U+FE0F) interchangeably.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function canonicalReactionEmoji(value) {
  return CANONICAL_EMOJI.get(normalizeEmoji(value)) || null;
}

const NOTE_KINDS = new Set(['romantic', 'secret', 'locked']);

/** Longest sender name shown, in code points. */
export const MAX_NAME_LENGTH = 40;

/** Shown when the sender's profile has no usable name. */
export const FALLBACK_NAME = 'Your partner';

export const UNLOCK_TITLE = '💌 Your locked note just opened';

/**
 * Parses and validates the request body.
 *
 * `{ snapId }` with no `type` is the original snap request and stays valid, so an
 * app build that predates typed requests keeps working unchanged.
 *
 * @param {unknown} body parsed JSON
 * @returns {{ type: string, id: string } | { error: string }}
 */
export function parseNotifyRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Body must be a JSON object' };
  }
  const type = body.type === undefined ? 'snap' : body.type;
  if (typeof type !== 'string' || !REQUEST_TYPES.includes(type)) {
    return { error: 'Unsupported type' };
  }
  const rawId = type === 'snap' && body.id === undefined ? body.snapId : body.id;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!ID_PATTERN.test(id)) {
    return { error: type === 'snap' ? 'A valid snapId is required' : 'A valid id is required' };
  }
  return { type, id };
}

/**
 * The sender's name as it may appear in a notification: from their profile,
 * single-line, length-capped, and never empty.
 *
 * @param {{ name?: string }|null} user decoded `users/{uid}` document
 * @returns {string}
 */
export function displayNameOf(user) {
  const raw = user && typeof user.name === 'string' ? user.name : '';
  // eslint-disable-next-line no-control-regex
  const singleLine = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  // By code point, so a name is never cut through the middle of an emoji.
  const capped = Array.from(singleLine).slice(0, MAX_NAME_LENGTH).join('').trim();
  return capped || FALLBACK_NAME;
}

const MONTHS = Object.freeze([
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]);

/**
 * Formats a locked note's `unlockDay` (`YYYY-MM-DD`, the calendar day the author
 * picked) as e.g. "14 Feb 2026". Built from the y/m/d parts with no timezone
 * conversion, so it always prints the picked day.
 *
 * @param {unknown} value
 * @returns {string} '' when absent or not a real calendar day
 */
export function formatUnlockDay(value) {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return '';
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day > daysInMonth) return '';
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * Formats an `unlockAt` timestamp as e.g. "14 Feb 2026", in UTC. Used only for
 * notes without `unlockDay`; for an author east of UTC this can print the day
 * before the one they picked, which is why `unlockDay` takes precedence.
 *
 * @param {string|null|undefined} value ISO timestamp
 * @returns {string} '' when absent or invalid
 */
export function formatUnlockDate(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) {
    return '';
  }
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(ms));
}

export function reactionTitle(name, emoji) {
  return `${name} reacted ${emoji} to your photo`;
}

/**
 * The notification line for a new note. Only the kind, the sender's name and the
 * unlock date are used — never the body or the label. The date is `unlockDay`
 * when valid, otherwise `unlockAt` in UTC.
 */
export function noteTitle(name, note) {
  switch (note.kind) {
    case 'secret':
      return `🔐 ${name} left you a secret`;
    case 'locked': {
      const date = formatUnlockDay(note.unlockDay) || formatUnlockDate(note.unlockAt);
      return date
        ? `🔒 Something is waiting for you until ${date}`
        : '🔒 Something is waiting for you';
    }
    default:
      return `💌 ${name} left you a note`;
  }
}

function hasQuiz(memory) {
  const quiz = memory && memory.quiz;
  return Boolean(
    quiz && typeof quiz === 'object' && typeof quiz.question === 'string' && quiz.question !== ''
  );
}

export function memoryTitle(name, memory) {
  return hasQuiz(memory) ? `🧠 ${name} added a memory quiz` : `🕰️ ${name} added a memory`;
}

function memberIdsOf(circle) {
  return circle && Array.isArray(circle.memberIds) ? circle.memberIds : [];
}

const deny = (error) => ({ status: 'deny', error });
const skip = (reason) => ({ status: 'skip', reason });

/**
 * Decides a reaction notification.
 *
 * The caller must be a member of the snap's circle and must not be its sender (you
 * cannot react to your own photo — the rules enforce the same). The recipient is the
 * snap's sender, never the reactor. The emoji is the caller's CURRENT value in the
 * reactions document, so a reaction that was removed again before this ran
 * announces nothing.
 *
 * @returns {{ status: 'deny', error: string }
 *   | { status: 'skip', reason: string }
 *   | { status: 'send', recipients: string[], emoji: string }}
 */
export function authorizeReaction(snap, circle, reactionDoc, callerUid) {
  if (!snap) return deny('Snap not found');
  if (typeof callerUid !== 'string' || callerUid === '') return deny('No caller identity');
  if (!circle) return deny('Circle not found');
  const members = memberIdsOf(circle);
  if (!members.includes(callerUid)) return deny('Caller is not a member of the circle');
  if (snap.senderId === callerUid) return deny('Cannot react to your own snap');
  if (typeof snap.senderId !== 'string' || !members.includes(snap.senderId)) {
    return deny('Snap sender is not a member of the circle');
  }
  if (reactionDoc && reactionDoc.circleId !== snap.circleId) {
    return deny('Reaction belongs to a different circle');
  }

  const reactions =
    reactionDoc && reactionDoc.reactions && typeof reactionDoc.reactions === 'object'
      ? reactionDoc.reactions
      : {};
  const emoji = reactions[callerUid];
  if (typeof emoji !== 'string' || emoji === '') {
    // Cleared again, or never landed. Nothing to announce, and not an error.
    return skip('no reaction');
  }
  const canonical = canonicalReactionEmoji(emoji);
  if (!canonical) return deny('Unsupported reaction');

  return { status: 'send', recipients: [snap.senderId], emoji: canonical };
}

/**
 * Decides a new-note notification. The caller must be the author and a member of
 * the circle; the recipient must be the other member.
 */
export function authorizeNote(note, circle, callerUid) {
  if (!note) return deny('Note not found');
  if (typeof callerUid !== 'string' || callerUid === '') return deny('No caller identity');
  if (note.authorId !== callerUid) return deny('Only the author may announce a note');
  if (!circle) return deny('Circle not found');
  const members = memberIdsOf(circle);
  if (!members.includes(callerUid)) return deny('Caller is not a member of the circle');
  if (!NOTE_KINDS.has(note.kind)) return deny('Unsupported note kind');
  const recipient = note.recipientId;
  if (typeof recipient !== 'string' || recipient === '' || recipient === callerUid) {
    return deny('Note has no valid recipient');
  }
  if (!members.includes(recipient)) return deny('Recipient is not a member of the circle');
  if (note.cancelled === true) return skip('cancelled');
  if (note.kind === 'locked') {
    const unlockMs = typeof note.unlockAt === 'string' ? Date.parse(note.unlockAt) : NaN;
    if (!Number.isFinite(unlockMs)) return skip('no unlock date');
    // Already open: the scheduled unlock push covers it, and "waiting until <a past
    // date>" would be wrong.
    if (unlockMs <= Date.now()) return skip('already unlocked');
  }
  return { status: 'send', recipients: [recipient] };
}

/**
 * Decides a new-memory notification. The caller must be the author and a member of
 * the memory's circle; everyone else in the circle is notified.
 */
export function authorizeMemory(memory, circle, callerUid) {
  if (!memory) return deny('Memory not found');
  if (typeof callerUid !== 'string' || callerUid === '') return deny('No caller identity');
  if (memory.authorId !== callerUid) return deny('Only the author may announce a memory');
  if (!circle) return deny('Circle not found');
  if (!memberIdsOf(circle).includes(callerUid)) {
    return deny('Caller is not a member of the circle');
  }
  return { status: 'send', recipients: recipientsOf(circle, callerUid) };
}

/**
 * Reads what a non-snap request refers to and decides what (if anything) to send.
 *
 * @param {{ type: 'reaction'|'note'|'memory', id: string }} request
 * @param {string} callerUid verified uid
 * @param {(path: string) => Promise<Record<string, *>|null>} getDoc
 * @returns {Promise<{ status: 'deny', error: string }
 *   | { status: 'skip', reason: string }
 *   | { status: 'send', recipients: string[], payload: { type, eventId, title, body } }>}
 */
export async function resolveEvent({ type, id }, callerUid, getDoc) {
  const circleOf = (docData) =>
    docData && typeof docData.circleId === 'string' && ID_PATTERN.test(docData.circleId)
      ? getDoc(`circles/${docData.circleId}`)
      : null;
  const callerName = async () => displayNameOf(await getDoc(`users/${callerUid}`));
  const payload = (title) => ({ type, eventId: id, title, body: '' });

  if (type === 'reaction') {
    const snap = await getDoc(`snaps/${id}`);
    const [circle, reactionDoc] = await Promise.all([
      circleOf(snap),
      snap ? getDoc(`snapReactions/${id}`) : null,
    ]);
    const decision = authorizeReaction(snap, circle, reactionDoc, callerUid);
    if (decision.status !== 'send') return decision;
    return {
      status: 'send',
      recipients: decision.recipients,
      payload: payload(reactionTitle(await callerName(), decision.emoji)),
    };
  }

  if (type === 'note') {
    const note = await getDoc(`loveNotes/${id}`);
    const decision = authorizeNote(note, await circleOf(note), callerUid);
    if (decision.status !== 'send') return decision;
    return {
      status: 'send',
      recipients: decision.recipients,
      payload: payload(noteTitle(await callerName(), note)),
    };
  }

  if (type === 'memory') {
    const memory = await getDoc(`memories/${id}`);
    const decision = authorizeMemory(memory, await circleOf(memory), callerUid);
    if (decision.status !== 'send') return decision;
    return {
      status: 'send',
      recipients: decision.recipients,
      payload: payload(memoryTitle(await callerName(), memory)),
    };
  }

  return deny('Unsupported type');
}
