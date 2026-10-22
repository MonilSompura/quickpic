/**
 * SnapIt Cloud Functions — FCM fan-out.
 *
 * Requirement 16.2: WHEN a snap is created, THE FCM_Function SHALL send a
 * data-only FCM message to every circle member other than the sender.
 *
 * Design note (fetch-by-id variant): FCM data payloads are capped at ~4 KB, so
 * the 64 KB thumbnail cannot ride along inline. This message carries `snapId`
 * (plus small metadata) only; the native SnapMessagingService fetches the
 * thumbnail from Firestore by `snapId`. No image bytes are put in the push.
 *
 * Uses the modular firebase-functions v2 API (`onDocumentCreated`).
 */

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import * as logger from 'firebase-functions/logger';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

initializeApp();

const db = getFirestore();

// Error codes returned by FCM for tokens that are no longer deliverable. When
// we see one of these we remove the offending token from the owning user so the
// token list does not grow stale and waste sends forever.
const UNREGISTERED_TOKEN_ERRORS = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

/**
 * Convert a Firestore Timestamp / Date / number into a millisecond epoch
 * string. FCM data values must all be strings.
 */
function toMillisString(value) {
  if (value == null) return '';
  if (typeof value.toMillis === 'function') return String(value.toMillis());
  if (value instanceof Date) return String(value.getTime());
  if (typeof value === 'number') return String(value);
  return String(value);
}

export const onSnapCreated = onDocumentCreated('snaps/{snapId}', async (event) => {
  const snapshot = event.data;
  if (!snapshot) {
    logger.warn('onSnapCreated invoked with no snapshot; ignoring.');
    return;
  }

  const snap = snapshot.data() || {};
  const snapId = event.params.snapId;
  const { circleId, senderId } = snap;

  if (!circleId) {
    logger.warn('Snap has no circleId; nothing to fan out.', { snapId });
    return;
  }

  // Look up the circle to find who should be notified.
  const circleSnap = await db.doc(`circles/${circleId}`).get();
  if (!circleSnap.exists) {
    logger.warn('Circle not found; skipping fan-out.', { snapId, circleId });
    return;
  }

  const memberIds = Array.isArray(circleSnap.data().memberIds)
    ? circleSnap.data().memberIds
    : [];

  // Every member except the sender.
  const recipients = memberIds.filter((uid) => uid && uid !== senderId);
  if (recipients.length === 0) {
    logger.info('No recipients (sender is the only member); nothing to send.', {
      snapId,
      circleId,
    });
    return;
  }

  // Collect the FCM tokens for each recipient, remembering which uid owns each
  // token so we can clean up unregistered ones afterwards. Each (uid, token)
  // pair is visited at most once (dedupe within a user).
  const userSnaps = await db.getAll(
    ...recipients.map((uid) => db.doc(`users/${uid}`)),
  );

  /** @type {Array<{ token: string, uid: string }>} */
  const targets = [];
  for (const userSnap of userSnaps) {
    if (!userSnap.exists) continue;
    const uid = userSnap.id;
    const tokens = userSnap.data().fcmTokens;
    if (!Array.isArray(tokens)) continue;
    const seen = new Set();
    for (const token of tokens) {
      if (typeof token !== 'string' || token.length === 0) continue;
      if (seen.has(token)) continue;
      seen.add(token);
      targets.push({ token, uid });
    }
  }

  if (targets.length === 0) {
    logger.info('No recipient tokens registered; nothing to send.', {
      snapId,
      circleId,
      recipients: recipients.length,
    });
    return;
  }

  // Data-only, high-priority message. No `notification` block, so Android hands
  // the payload to SnapMessagingService instead of drawing a tray notification.
  // Carries `snapId` + small metadata only — never the image bytes.
  const data = {
    snapId,
    senderName: typeof snap.senderName === 'string' ? snap.senderName : '',
    caption: typeof snap.caption === 'string' ? snap.caption : '',
    createdAt: toMillisString(snap.createdAt),
  };

  const response = await getMessaging().sendEachForMulticast({
    tokens: targets.map((t) => t.token),
    data,
    android: { priority: 'high' },
  });

  logger.info('Snap fan-out complete.', {
    snapId,
    circleId,
    sent: response.successCount,
    failed: response.failureCount,
  });

  // Clean up tokens FCM told us are dead, grouped per user.
  const staleByUid = new Map();
  response.responses.forEach((result, index) => {
    if (result.success) return;
    const code = result.error?.code;
    const { token, uid } = targets[index];
    if (code && UNREGISTERED_TOKEN_ERRORS.has(code)) {
      if (!staleByUid.has(uid)) staleByUid.set(uid, []);
      staleByUid.get(uid).push(token);
    } else {
      // Transient/other failures are logged, not retried — foreground sync is
      // the backstop.
      logger.warn('FCM send failed for a token.', { snapId, uid, code });
    }
  });

  if (staleByUid.size > 0) {
    await Promise.all(
      [...staleByUid.entries()].map(([uid, deadTokens]) =>
        db
          .doc(`users/${uid}`)
          .update({ fcmTokens: FieldValue.arrayRemove(...deadTokens) })
          .catch((err) =>
            logger.warn('Failed to prune stale tokens.', {
              uid,
              error: err.message,
            }),
          ),
      ),
    );
    logger.info('Pruned stale FCM tokens.', {
      users: staleByUid.size,
      tokens: [...staleByUid.values()].reduce((n, arr) => n + arr.length, 0),
    });
  }
});
