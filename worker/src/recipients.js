/**
 * Who gets notified, and whether the caller is allowed to ask.
 *
 * Kept pure and separate from the request handler because these are the Worker's
 * authorisation decisions. Reaching them only through a live HTTP request with a real
 * signed token would mean they were effectively untested, and they are the rules that
 * stop the endpoint being useful to anyone but the two people in the circle.
 */

/**
 * Decides whether `callerUid` may trigger notifications for `snap`.
 *
 * Two independent conditions, both required:
 *
 *  - The caller must be the snap's SENDER. The notification says "X sent you a
 *    photo", so only the person who sent it has any business announcing it. Without
 *    this, either member could re-announce the other's snap repeatedly.
 *  - The snap must belong to a circle the caller is in. This is belt-and-braces given
 *    the sender check, but it means a snap whose `circleId` has been tampered with, or
 *    a circle the caller has since left, cannot be used as a delivery vector.
 *
 * @param {{ senderId?: string, circleId?: string }|null} snap decoded snap document
 * @param {{ memberIds?: string[] }|null} circle decoded circle document
 * @param {string} callerUid verified uid from the ID token
 * @returns {{ allowed: boolean, error?: string }}
 */
export function authorizeNotifyRequest(snap, circle, callerUid) {
  if (!snap) {
    return { allowed: false, error: 'Snap not found' };
  }
  if (typeof callerUid !== 'string' || callerUid === '') {
    return { allowed: false, error: 'No caller identity' };
  }
  if (snap.senderId !== callerUid) {
    return { allowed: false, error: 'Only the sender may announce a snap' };
  }
  if (!circle) {
    return { allowed: false, error: 'Circle not found' };
  }

  const memberIds = Array.isArray(circle.memberIds) ? circle.memberIds : [];
  if (!memberIds.includes(callerUid)) {
    return { allowed: false, error: 'Caller is not a member of the circle' };
  }

  return { allowed: true };
}

/**
 * The circle members who should receive the notification: everyone but the sender.
 *
 * @param {{ memberIds?: string[] }|null} circle
 * @param {string} senderId
 * @returns {string[]} de-duplicated recipient uids
 */
export function recipientsOf(circle, senderId) {
  const memberIds = circle && Array.isArray(circle.memberIds) ? circle.memberIds : [];
  const seen = new Set();
  const recipients = [];
  for (const uid of memberIds) {
    if (typeof uid !== 'string' || uid === '' || uid === senderId || seen.has(uid)) {
      continue;
    }
    seen.add(uid);
    recipients.push(uid);
  }
  return recipients;
}

/**
 * Flattens recipient user documents into the tokens to send to, remembering which uid
 * owns each so a dead token can be pruned from the right document.
 *
 * De-duplicates across users as well as within one: the same physical device could end
 * up registered against both accounts if the app were signed in and out, and sending
 * twice to one device would show the notification twice.
 *
 * @param {Array<{ uid: string, user: { fcmTokens?: string[] }|null }>} userDocs
 * @returns {Array<{ token: string, uid: string }>}
 */
export function tokenTargets(userDocs) {
  const seen = new Set();
  const targets = [];
  for (const entry of userDocs) {
    if (!entry || !entry.user) {
      continue;
    }
    const tokens = Array.isArray(entry.user.fcmTokens) ? entry.user.fcmTokens : [];
    for (const token of tokens) {
      if (typeof token !== 'string' || token === '' || seen.has(token)) {
        continue;
      }
      seen.add(token);
      targets.push({ token, uid: entry.uid });
    }
  }
  return targets;
}

/**
 * Groups dead tokens by the user document they need removing from.
 *
 * @param {Array<{ token: string, uid: string }>} targets
 * @param {string[]} deadTokens
 * @returns {Map<string, string[]>} uid -> tokens
 */
export function groupDeadTokensByUid(targets, deadTokens) {
  const dead = new Set(deadTokens);
  const byUid = new Map();
  for (const { token, uid } of targets) {
    if (!dead.has(token)) {
      continue;
    }
    if (!byUid.has(uid)) {
      byUid.set(uid, []);
    }
    byUid.get(uid).push(token);
  }
  return byUid;
}
