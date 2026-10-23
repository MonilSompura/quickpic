/**
 * SnapIt notification relay.
 *
 * Replaces the Cloud Function fan-out (`functions/index.js`) so that snap delivery
 * works WITHOUT the Firebase Blaze plan. Cloud Functions cannot be deployed on the
 * free Spark plan, and without something to send an FCM message the native widget can
 * only ever refresh while the app is open — which defeats the point of a home screen
 * widget.
 *
 * The client calls this immediately after a snap is published, passing its Firebase ID
 * token. The Worker verifies that token, re-reads the snap from Firestore with the
 * project's own credentials, checks the caller really is the sender, and sends a
 * data-only FCM message to the other circle member's devices.
 *
 * WHY THE SNAP IS RE-READ rather than trusted from the request body: the notification
 * text comes from the snap document, so if the client supplied it, a caller could put
 * anything in the partner's notification tray. The request carries only a `snapId`;
 * every value that reaches the notification is read server-side.
 *
 * WHAT THIS INTENTIONALLY DOES NOT DO: carry the photo. FCM data payloads are capped
 * around 4 KB and a thumbnail is far larger, so the message holds only the id and small
 * metadata. `SnapMessagingService` on the device fetches the image itself.
 *
 * OTHER EVENTS. A request may also be `{ type: 'reaction'|'note'|'memory', id }`
 * (see `events.js`); `{ snapId }` with no type is still a snap. Those pushes carry a
 * relay-built `title`/`body` and no `snapId`. A cron trigger (`scheduled` below,
 * `unlock.js`) announces locked notes when they open.
 *
 * ORDER OF GATES. Each request passes, in order: token verification, the
 * `ALLOWED_EMAILS` allowlist (403), the per-uid rate limit (429), body validation
 * (400) and event dedupe (a 200 no-op). Only then is Firestore read, so refused and
 * repeated traffic costs no Firestore reads (see `guard.js`).
 */

import { verifyIdToken } from './verify.js';
import { getAccessToken } from './google.js';
import { getDocument } from './firestore.js';
import { authorizeNotifyRequest, recipientsOf } from './recipients.js';
import { deliverToRecipients } from './deliver.js';
import { parseNotifyRequest, resolveEvent } from './events.js';
import { runUnlockSweep } from './unlock.js';
import {
  checkRateLimit,
  dedupeKey,
  isDuplicateEvent,
  isEmailAllowed,
  parseAllowedEmails,
  rememberEvent,
} from './guard.js';

/** JSON response helper, with CORS so the browser build can call this too. */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      // The packaged Android app posts from the `https://localhost` WebView origin and
      // the browser build from wherever it is served, so the origin is not a useful
      // access control here — the ID token is. Nothing readable is returned to an
      // unauthenticated caller.
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    },
  });
}

/** Extracts the bearer token from an Authorization header. */
function bearerFrom(request) {
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

/**
 * Converts the snap's `createdAt` timestamp to epoch millis as a string, which is what
 * the Android side parses. Returns '' when absent so the device falls back to the
 * value on the fetched document.
 */
function createdAtMillis(snap) {
  const value = snap && snap.createdAt;
  if (typeof value !== 'string' || value === '') {
    return '';
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? String(parsed) : '';
}

/** Mints the service-account context, or throws. */
async function projectContext(env) {
  return {
    projectId: env.FIREBASE_PROJECT_ID,
    accessToken: await getAccessToken(env.SERVICE_ACCOUNT_JSON, fetch, env.FIREBASE_PROJECT_ID),
  };
}

/** Characters of a uid or document id kept in logs: enough to tell people apart. */
export const LOG_ID_CHARS = 6;

/** A uid or id cut to `LOG_ID_CHARS`, so logs correlate without holding full ids. */
export function shortId(value) {
  return typeof value === 'string' && value !== '' ? value.slice(0, LOG_ID_CHARS) : '';
}

/**
 * An error message with any path segment that looks like an id cut short, since
 * Firestore errors name the document (`users/<uid>`) they failed on.
 */
export function redactMessage(message) {
  return String(message || '').replace(
    new RegExp(`/([A-Za-z0-9_-]{${LOG_ID_CHARS}})[A-Za-z0-9_-]+`, 'g'),
    '/$1…'
  );
}

/** `deliverToRecipients` reasons for a send with no target -> log outcome. */
const NO_TARGET_OUTCOMES = Object.freeze({
  'no other members': 'no_recipients',
  'no registered devices': 'no_tokens',
});

/**
 * Turns a delivery outcome into the HTTP response every request type shares, and
 * records it on the request's log line.
 *
 * @param {Awaited<ReturnType<typeof deliverToRecipients>>} result
 * @param {Record<string, unknown>} log the request's log line
 */
function deliveryResponse(result, log) {
  if (result.reason) {
    // "no other members" / "no registered devices": the relay worked, there was just
    // no device to send to. Reported rather than treated as success, so the cause is
    // visible when notifications appear not to arrive.
    log.outcome = NO_TARGET_OUTCOMES[result.reason] || 'not_sent';
    log.reason = result.reason;
    log.sent = 0;
    return json({ ok: true, sent: 0, reason: result.reason });
  }

  log.sent = result.sent;
  log.failed = result.failed;
  if (result.pruned > 0) log.pruned = result.pruned;
  if (result.failed > 0) {
    // Status and FCM error code only; tokens never reach the log.
    log.fcmErrors = result.errors.map((entry) => `${entry.code}:${entry.status}`);
  }
  log.outcome = result.sent > 0 ? (result.failed > 0 ? 'partial' : 'sent') : 'fcm_failed';

  const response = {
    ok: result.sent > 0,
    sent: result.sent,
    failed: result.failed,
    pruned: result.pruned,
    errors: result.errors,
  };

  // All attempts failed is a delivery failure, not HTTP success. This distinction is
  // what lets the client tell "saved but notification failed" from a real delivery
  // instead of declaring every 2xx response notified.
  return result.sent === 0 && result.failed > 0
    ? json({ ...response, reason: 'all sends failed' }, 502)
    : json(response);
}

/** Snaps: the caller must be the snap's sender and a member of its circle. */
async function notifySnap(ctx, snapId, callerUid, log) {
  const snap = await getDocument(ctx, `snaps/${snapId}`);
  const circle = snap && snap.circleId
    ? await getDocument(ctx, `circles/${snap.circleId}`)
    : null;

  const authorized = authorizeNotifyRequest(snap, circle, callerUid);
  if (!authorized.allowed) {
    log.outcome = 'refused';
    log.reason = authorized.error;
    // 403 rather than 404: the caller is authenticated, so this is a permission
    // outcome, and it must not reveal whether the snap exists.
    return json({ error: 'Forbidden' }, 403);
  }
  log.recipients = recipientsOf(circle, snap.senderId).map(shortId);

  const result = await deliverToRecipients(ctx, recipientsOf(circle, snap.senderId), {
    snapId,
    senderName: snap.senderName,
    caption: snap.caption,
    createdAtMs: createdAtMillis(snap),
  });
  return deliveryResponse(result, log);
}

/** Reactions, notes and memories. */
async function notifyEvent(ctx, request, callerUid, log) {
  const decision = await resolveEvent(request, callerUid, (path) => getDocument(ctx, path));
  if (decision.status === 'deny') {
    log.outcome = 'refused';
    log.reason = decision.error;
    // Same as snaps: a permission outcome that does not reveal whether the doc exists.
    return json({ error: 'Forbidden' }, 403);
  }
  if (decision.status === 'skip') {
    log.outcome = 'skipped';
    log.reason = decision.reason;
    log.sent = 0;
    return json({ ok: true, sent: 0, reason: decision.reason });
  }
  log.recipients = decision.recipients.map(shortId);
  const result = await deliverToRecipients(ctx, decision.recipients, decision.payload);
  return deliveryResponse(result, log);
}

/**
 * Handles one notify POST, recording what happened on `log` as it goes. Every
 * return path sets `log.outcome`.
 *
 * @param {Request} request
 * @param {object} env
 * @param {Record<string, unknown>} log
 * @returns {Promise<Response>}
 */
async function handleNotify(request, env, log) {
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    log.outcome = 'misconfigured';
    log.reason = 'FIREBASE_PROJECT_ID is not set';
    return json({ error: 'Worker is misconfigured: FIREBASE_PROJECT_ID is not set' }, 500);
  }

  // --- Authenticate the caller -------------------------------------------
  let caller;
  try {
    caller = await verifyIdToken(bearerFrom(request), projectId);
  } catch (error) {
    // Deliberately vague to the caller, specific in the logs: telling an
    // unauthenticated client exactly which check failed helps nobody but an attacker.
    log.outcome = 'unauthorized';
    log.reason = redactMessage(error.message);
    return json({ error: 'Unauthorized' }, 401);
  }
  const callerUid = caller.uid;
  log.caller = shortId(callerUid);

  // --- Refuse unwanted callers before any Firestore read -------------------
  if (!isEmailAllowed(parseAllowedEmails(env.ALLOWED_EMAILS), caller.email)) {
    log.outcome = 'refused';
    // Whether the token had an email at all, never the email itself.
    log.reason = caller.email ? 'email not in ALLOWED_EMAILS' : 'token has no email';
    return json({ error: 'Forbidden' }, 403);
  }
  if (!(await checkRateLimit(env, callerUid))) {
    log.outcome = 'rate_limited';
    return json({ error: 'Too many requests' }, 429);
  }

  // `{ type, id }`, or the original `{ snapId }`. Ids are validated against a strict
  // pattern so nothing can escape the document path it is interpolated into.
  let notifyRequest;
  try {
    notifyRequest = parseNotifyRequest(await request.json());
  } catch {
    log.outcome = 'bad_request';
    log.reason = 'body is not JSON';
    return json({ error: 'Body must be JSON' }, 400);
  }
  if (notifyRequest.error) {
    log.outcome = 'bad_request';
    log.reason = notifyRequest.error;
    return json({ error: notifyRequest.error }, 400);
  }
  log.type = notifyRequest.type;
  log.id = shortId(notifyRequest.id);

  // The same event from the same caller is delivered once per dedupe window. Only
  // a 200 is remembered, so a failed or refused attempt can be retried.
  const eventKey = dedupeKey(callerUid, notifyRequest.type, notifyRequest.id);
  if (await isDuplicateEvent(eventKey)) {
    log.outcome = 'duplicate';
    log.sent = 0;
    return json({ ok: true, sent: 0, reason: 'duplicate' });
  }

  // --- Act as the project ------------------------------------------------
  let ctx;
  try {
    ctx = await projectContext(env);
  } catch (error) {
    log.outcome = 'misconfigured';
    log.reason = `google auth: ${redactMessage(error.message)}`;
    return json({ error: 'Notification service is misconfigured' }, 500);
  }

  try {
    const response =
      notifyRequest.type === 'snap'
        ? await notifySnap(ctx, notifyRequest.id, callerUid, log)
        : await notifyEvent(ctx, notifyRequest, callerUid, log);
    if (response.status === 200) {
      await rememberEvent(eventKey);
    }
    return response;
  } catch (error) {
    log.outcome = 'error';
    log.reason = redactMessage(error.message);
    return json({ error: 'Could not send the notification' }, 502);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return json({ ok: true });
    }

    // One structured line per request (Workers Logs). Holds short uids/ids, outcome,
    // reason and FCM error codes; never a token or an email.
    const log = { msg: 'notify', type: null, outcome: null };
    let response;
    try {
      if (request.method !== 'POST') {
        log.outcome = 'bad_request';
        log.reason = `method ${request.method}`;
        response = json({ error: 'Use POST' }, 405);
      } else {
        response = await handleNotify(request, env, log);
      }
      return response;
    } finally {
      log.status = response ? response.status : 500;
      if (!log.outcome) log.outcome = 'error';
      const line = JSON.stringify(log);
      if (log.status >= 500) console.error(line);
      else if (log.status >= 400) console.warn(line);
      else console.log(line);
    }
  },

  /** Cron trigger (see `[triggers]` in wrangler.toml): announce locked notes that opened. */
  async scheduled(_event, env, executionCtx) {
    const sweep = async () => {
      if (!env.FIREBASE_PROJECT_ID) {
        console.error('Unlock sweep skipped: FIREBASE_PROJECT_ID is not set');
        return;
      }
      try {
        const ctx = await projectContext(env);
        const result = await runUnlockSweep(ctx, Date.now());
        if (result.due > 0) {
          console.log(`Unlock sweep: ${JSON.stringify(result)}`);
        }
      } catch (error) {
        console.error('Unlock sweep failed:', error.message);
      }
    };
    executionCtx.waitUntil(sweep());
  },
};
