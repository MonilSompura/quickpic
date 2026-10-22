/**
 * FCM HTTP v1 sending.
 *
 * Data-only messages, matching what `SnapMessagingService` on Android expects: it
 * reads the payload, fetches the thumbnail by `snapId`, updates the widget cache and
 * posts the notification itself. A `notification` block here would make Android draw
 * its own tray notification instead of waking the service, so the widget would never
 * refresh.
 *
 * HTTP v1 has no multicast — the legacy batch endpoint it replaced is gone — so each
 * token is a separate request. With one partner and one or two devices that is one or
 * two calls per snap.
 */

/** Data payload keys. These MUST match the constants in SnapMessagingService.java. */
export const DATA_SNAP_ID = 'snapId';
export const DATA_SENDER_NAME = 'senderName';
export const DATA_CAPTION = 'caption';
export const DATA_CREATED_AT = 'createdAt';
export const DATA_TYPE = 'type';
export const DATA_TITLE = 'title';
export const DATA_BODY = 'body';
export const DATA_EVENT_ID = 'eventId';

/** Value of `type` on snap messages. A message without `type` is also a snap. */
export const TYPE_SNAP = 'snap';

/**
 * FCM error codes meaning a token will never work again, when carried by a 400 or 403.
 *
 * Anything else — a timeout, a 503, a quota error — is transient, and removing a live
 * token because of a momentary failure would silently stop that device receiving
 * anything until the app was reopened. INVALID_ARGUMENT is not here: FCM also returns
 * it for a malformed payload, which would otherwise prune every registered token.
 */
const UNREGISTERED_ERRORS = new Set([
  'UNREGISTERED',
  'NOT_FOUND',
  'SENDER_ID_MISMATCH',
]);

/**
 * Decides whether a failed send means the token is permanently dead.
 *
 * Pure, and exported for tests: this is the judgement that decides whether a token
 * gets deleted, so it deserves direct coverage rather than being reached only through
 * a live FCM error.
 *
 * @param {number} status HTTP status from FCM
 * @param {object|null} body parsed error body, if any
 * @returns {boolean}
 */
export function isTokenPermanentlyDead(status, body) {
  // A 404 on the send endpoint means the token is not registered.
  if (status === 404) {
    return true;
  }
  // Any other server-side failure is transient by assumption.
  if (status !== 400 && status !== 403) {
    return false;
  }

  const details = body && body.error && Array.isArray(body.error.details) ? body.error.details : [];
  for (const detail of details) {
    if (detail && typeof detail.errorCode === 'string' && UNREGISTERED_ERRORS.has(detail.errorCode)) {
      return true;
    }
  }

  const status2 = body && body.error && body.error.status;
  return typeof status2 === 'string' && UNREGISTERED_ERRORS.has(status2);
}

/**
 * Builds the message body for one token.
 *
 * Every data value must be a string — FCM rejects a payload with a number or null in
 * `data`, which would fail the whole send rather than just dropping that field.
 *
 * @param {string} token
 * @param {{ snapId: string, senderName?: string, caption?: string, createdAtMs?: string }} snap
 * @returns {object}
 */
export function buildMessage(token, snap) {
  return {
    message: {
      token,
      data: {
        [DATA_TYPE]: TYPE_SNAP,
        [DATA_SNAP_ID]: String(snap.snapId || ''),
        [DATA_SENDER_NAME]: String(snap.senderName || ''),
        [DATA_CAPTION]: String(snap.caption || ''),
        [DATA_CREATED_AT]: String(snap.createdAtMs || ''),
      },
      android: {
        // High priority so the message is delivered promptly even in Doze, which is
        // the difference between the widget updating now and updating whenever the
        // device next wakes up on its own.
        priority: 'high',
      },
    },
  };
}

/**
 * Builds the message body for one token for a non-snap event (reaction, note,
 * memory, unlock).
 *
 * The payload deliberately has NO `snapId` key. An APK that predates typed pushes
 * routes every message to its snap handler, which ignores a payload without a
 * `snapId`; carrying one here would make such a device announce a "new photo" and
 * fetch a thumbnail for what is really a reaction.
 *
 * @param {string} token
 * @param {{ type: string, eventId?: string, title: string, body?: string }} event
 * @returns {object}
 */
export function buildEventMessage(token, event) {
  return {
    message: {
      token,
      data: {
        [DATA_TYPE]: String(event.type || ''),
        [DATA_EVENT_ID]: String(event.eventId || ''),
        [DATA_TITLE]: String(event.title || ''),
        [DATA_BODY]: String(event.body || ''),
      },
      android: {
        priority: 'high',
      },
    },
  };
}

/** Picks the builder for a payload: snaps keep their original shape. */
function messageFor(token, payload) {
  return payload && payload.type && payload.type !== TYPE_SNAP
    ? buildEventMessage(token, payload)
    : buildMessage(token, payload);
}

/**
 * Extracts a non-sensitive diagnostic code from an FCM error body.
 *
 * Returned to the Worker handler and written to logs, never the registration token.
 * The code is what distinguishes a dead token from a disabled API, bad service-account
 * role, quota exhaustion, and a transient outage — all of which previously collapsed
 * into the same `{ failed: 1 }` counter.
 */
function fcmErrorCode(status, body) {
  const details = body && body.error && Array.isArray(body.error.details)
    ? body.error.details
    : [];
  const detail = details.find(
    (entry) => entry && typeof entry.errorCode === 'string' && entry.errorCode !== ''
  );
  if (detail) {
    return detail.errorCode;
  }
  const googleStatus = body && body.error && body.error.status;
  if (typeof googleStatus === 'string' && googleStatus !== '') {
    return googleStatus;
  }
  return status > 0 ? `HTTP_${status}` : 'NETWORK_ERROR';
}

/**
 * Sends a data-only message to each token.
 *
 * Never throws: a notification is best-effort, and the snap it refers to has already
 * been saved. Failures are reported in the result so the caller can prune dead tokens
 * and log the rest.
 *
 * @param {object} ctx
 * @param {string} ctx.projectId
 * @param {string} ctx.accessToken
 * @param {typeof fetch} [ctx.fetchImpl]
 * @param {string[]} tokens
 * @param {object} snap a snap (see `buildMessage`), or an event with a non-snap
 *   `type` (see `buildEventMessage`)
 * @returns {Promise<{
 *   sent: number,
 *   failed: number,
 *   deadTokens: string[],
 *   errors: Array<{ status: number, code: string }>
 * }>}
 */
export async function sendToTokens({ projectId, accessToken, fetchImpl = fetch }, tokens, snap) {
  const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

  const outcomes = await Promise.all(
    tokens.map(async (token) => {
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(messageFor(token, snap)),
        });

        if (response.ok) {
          return { ok: true, token };
        }
        const body = await response.json().catch(() => null);
        return {
          ok: false,
          token,
          dead: isTokenPermanentlyDead(response.status, body),
          status: response.status,
          code: fcmErrorCode(response.status, body),
        };
      } catch {
        // Network failure: transient by definition, so the token is kept. It is still
        // reported, rather than disappearing into the aggregate counter.
        return { ok: false, token, dead: false, status: 0, code: 'NETWORK_ERROR' };
      }
    })
  );

  return {
    sent: outcomes.filter((outcome) => outcome.ok).length,
    failed: outcomes.filter((outcome) => !outcome.ok).length,
    deadTokens: outcomes.filter((outcome) => !outcome.ok && outcome.dead).map((o) => o.token),
    // Never include tokens in diagnostics. Status+code is enough to identify the
    // operational failure without leaking a device credential into Worker logs or
    // the client response.
    errors: outcomes
      .filter((outcome) => !outcome.ok)
      .map((outcome) => ({ status: outcome.status, code: outcome.code })),
  };
}
