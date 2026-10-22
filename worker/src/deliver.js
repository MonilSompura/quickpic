/**
 * Sends one payload to every device of the given recipients and prunes dead tokens.
 *
 * Shared by the snap path, the other event types and the scheduled unlock sweep, so
 * all of them read tokens, report "no registered devices" and prune exactly the same
 * way.
 */

import { getDocument, removeFromArray } from './firestore.js';
import { sendToTokens } from './fcm.js';
import { tokenTargets, groupDeadTokensByUid } from './recipients.js';

const DEFAULT_IO = { getDocument, removeFromArray, sendToTokens };

/**
 * @param {object} ctx `{ projectId, accessToken, fetchImpl? }`
 * @param {string[]} recipients uids
 * @param {object} payload snap or event payload for `sendToTokens`
 * @param {object} [io] injectable Firestore/FCM functions, for tests
 * @returns {Promise<{
 *   sent: number, failed: number, pruned: number,
 *   errors: Array<{ status: number, code: string }>, reason?: string
 * }>}
 */
export async function deliverToRecipients(ctx, recipients, payload, io = DEFAULT_IO) {
  if (recipients.length === 0) {
    return { sent: 0, failed: 0, pruned: 0, errors: [], reason: 'no other members' };
  }

  // A recipient-profile read failure is an operational failure, NOT the same as a
  // profile with no tokens, so it propagates rather than reading as "no devices".
  const userDocs = await Promise.all(
    recipients.map(async (uid) => ({ uid, user: await io.getDocument(ctx, `users/${uid}`) }))
  );
  const targets = tokenTargets(userDocs);
  if (targets.length === 0) {
    return { sent: 0, failed: 0, pruned: 0, errors: [], reason: 'no registered devices' };
  }

  const result = await io.sendToTokens(
    ctx,
    targets.map((target) => target.token),
    payload
  );

  // Best-effort: the notification has already gone out, and a failed prune must not
  // turn a successful send into an error.
  const deadByUid = groupDeadTokensByUid(targets, result.deadTokens);
  await Promise.all(
    [...deadByUid.entries()].map(([uid, tokens]) =>
      io.removeFromArray(ctx, `users/${uid}`, 'fcmTokens', tokens).catch(() => false)
    )
  );

  return {
    sent: result.sent,
    failed: result.failed,
    pruned: result.deadTokens.length,
    errors: result.errors,
  };
}
