/**
 * Scheduled sweep: tells a locked note's recipient when it opens.
 *
 * Runs from the Worker's cron trigger. Finds locked notes whose `unlockAt` has
 * passed, that are not cancelled and have no `unlockNotifiedAt`, claims each one by
 * writing `unlockNotifiedAt`, and only then sends.
 *
 * CLAIM BEFORE SEND. The claim is a write with an `updateTime` precondition, so if
 * two runs overlap only one of them wins a given note. The price is at-most-once
 * delivery: a note whose send fails after the claim is not retried. A repeated "your
 * note just opened" is the worse failure of the two.
 *
 * Firestore cannot query for a MISSING field, so the query selects by kind,
 * cancelled and an `unlockAt` window, and the not-yet-notified filter runs here. The
 * window's lower bound keeps the result set from growing forever with notes that
 * opened (and were announced) long ago. A note that opened before the window — the
 * Worker was down for a week — is never announced, which is right: "just opened"
 * would no longer be true.
 *
 * The note body is never read; the push text is fixed.
 */

import { getDocument, runQuery, updateFieldsIfUnchanged } from './firestore.js';
import { deliverToRecipients } from './deliver.js';
import { TYPE_UNLOCK, UNLOCK_TITLE } from './events.js';

/** How far back an unlock still counts as "just opened". */
export const UNLOCK_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Most notes read per run. Far above what two people produce in a week. */
export const UNLOCK_QUERY_LIMIT = 200;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The structured query for locked, uncancelled notes that unlocked inside the window.
 * Needs the composite index `loveNotes (kind, cancelled, unlockAt)`.
 *
 * @param {number} nowMs
 * @returns {object} Firestore REST StructuredQuery
 */
export function dueLockedNotesQuery(nowMs) {
  const field = (fieldPath, op, value) => ({
    fieldFilter: { field: { fieldPath }, op, value },
  });
  return {
    from: [{ collectionId: 'loveNotes' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          field('kind', 'EQUAL', { stringValue: 'locked' }),
          field('cancelled', 'EQUAL', { booleanValue: false }),
          field('unlockAt', 'GREATER_THAN', {
            timestampValue: new Date(nowMs - UNLOCK_LOOKBACK_MS).toISOString(),
          }),
          field('unlockAt', 'LESS_THAN_OR_EQUAL', {
            timestampValue: new Date(nowMs).toISOString(),
          }),
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'unlockAt' }, direction: 'ASCENDING' }],
    limit: UNLOCK_QUERY_LIMIT,
  };
}

/**
 * Filters query results down to the notes that still need announcing. Re-checks
 * every condition the query expressed, so a loosened query can never cause a send.
 *
 * @param {Array<{ id: string, updateTime: string, data: object }>} docs
 * @param {number} nowMs
 * @returns {Array<{ id: string, updateTime: string, data: object }>}
 */
export function selectDueLockedNotes(docs, nowMs) {
  return docs.filter(({ id, data }) => {
    if (!ID_PATTERN.test(id) || !data) return false;
    if (data.kind !== 'locked' || data.cancelled !== false) return false;
    if (data.unlockNotifiedAt !== undefined && data.unlockNotifiedAt !== null) return false;
    const unlockMs = typeof data.unlockAt === 'string' ? Date.parse(data.unlockAt) : NaN;
    if (!Number.isFinite(unlockMs)) return false;
    if (unlockMs > nowMs || unlockMs <= nowMs - UNLOCK_LOOKBACK_MS) return false;
    return typeof data.recipientId === 'string' && data.recipientId !== '';
  });
}

const DEFAULT_IO = {
  runQuery,
  getDocument,
  updateFieldsIfUnchanged,
  deliver: deliverToRecipients,
};

/**
 * One sweep. Never throws for a single note's failure; the query itself failing
 * does throw, so the run is visibly failed in the Worker's logs.
 *
 * @param {object} ctx `{ projectId, accessToken }`
 * @param {number} nowMs
 * @param {object} [io] injectable functions, for tests
 * @returns {Promise<{ due: number, claimed: number, sent: number }>}
 */
export async function runUnlockSweep(ctx, nowMs, io = DEFAULT_IO) {
  const docs = await io.runQuery(ctx, dueLockedNotesQuery(nowMs));
  if (docs.length >= UNLOCK_QUERY_LIMIT) {
    console.warn(`Unlock sweep hit its ${UNLOCK_QUERY_LIMIT}-note limit; some may wait a run.`);
  }
  const due = selectDueLockedNotes(docs, nowMs);
  let claimed = 0;
  let sent = 0;

  for (const note of due) {
    try {
      const won = await io.updateFieldsIfUnchanged(
        ctx,
        `loveNotes/${note.id}`,
        { unlockNotifiedAt: { timestampValue: new Date(nowMs).toISOString() } },
        note.updateTime
      );
      if (!won) {
        // Another run claimed it, or it changed (e.g. was cancelled) since the query.
        continue;
      }
      claimed += 1;

      const circle =
        typeof note.data.circleId === 'string' && ID_PATTERN.test(note.data.circleId)
          ? await io.getDocument(ctx, `circles/${note.data.circleId}`)
          : null;
      const members = circle && Array.isArray(circle.memberIds) ? circle.memberIds : [];
      if (!members.includes(note.data.recipientId)) {
        continue;
      }

      const result = await io.deliver(ctx, [note.data.recipientId], {
        type: TYPE_UNLOCK,
        eventId: note.id,
        title: UNLOCK_TITLE,
        body: '',
      });
      sent += result.sent;
    } catch (error) {
      console.error(`Unlock notify failed for ${note.id}:`, error.message);
    }
  }

  return { due: due.length, claimed, sent };
}
