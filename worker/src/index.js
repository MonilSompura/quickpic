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

/**
 * Turns a delivery outcome into the HTTP response every request type shares.
 *
 * @param {string} label id for logs
 * @param {Awaited<ReturnType<typeof deliverToRecipients>>} result
 */
function deliveryResponse(label, result) {
  if (result.reason) {
    // "no other members" / "no registered devices": the relay worked, there was just
    // no device to send to. Reported rather than treated as success, so the cause is
    // visible when notifications appear not to arrive.
    return json({ ok: true, sent: 0, reason: result.reason });
  }

  if (result.failed > 0) {
    console.error(
      `FCM delivery failures for ${label}: ` +
        result.errors.map((entry) => `${entry.code} (${entry.status})`).join(', ')
    );
  }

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
async function notifySnap(ctx, snapId, callerUid) {
  const snap = await getDocument(ctx, `snaps/${snapId}`);
  const circle = snap && snap.circleId
    ? await getDocument(ctx, `circles/${snap.circleId}`)
    : null;

  const authorized = authorizeNotifyRequest(snap, circle, callerUid);
  if (!authorized.allowed) {
    console.warn(`Refused notify for ${snapId}: ${authorized.error}`);
    // 403 rather than 404: the caller is authenticated, so this is a permission
    // outcome, and it must not reveal whether the snap exists.
    return json({ error: 'Forbidden' }, 403);
  }

  const result = await deliverToRecipients(ctx, recipientsOf(circle, snap.senderId), {
    snapId,
    senderName: snap.senderName,
    caption: snap.caption,
    createdAtMs: createdAtMillis(snap),
  });
  return deliveryResponse(snapId, result);
}

/** Reactions, notes and memories. */
async function notifyEvent(ctx, request, callerUid) {
  const decision = await resolveEvent(request, callerUid, (path) => getDocument(ctx, path));
  const label = `${request.type} ${request.id}`;
  if (decision.status === 'deny') {
    console.warn(`Refused notify for ${label}: ${decision.error}`);
    // Same as snaps: a permission outcome that does not reveal whether the doc exists.
    return json({ error: 'Forbidden' }, 403);
  }
  if (decision.status === 'skip') {
    return json({ ok: true, sent: 0, reason: decision.reason });
  }
  const result = await deliverToRecipients(ctx, decision.recipients, decision.payload);
  return deliveryResponse(label, result);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return json({ ok: true });
    }
    if (request.method !== 'POST') {
      return json({ error: 'Use POST' }, 405);
    }

    const projectId = env.FIREBASE_PROJECT_ID;
    if (!projectId) {
      return json({ error: 'Worker is misconfigured: FIREBASE_PROJECT_ID is not set' }, 500);
    }

    // --- Authenticate the caller -------------------------------------------
    let caller;
    try {
      caller = await verifyIdToken(bearerFrom(request), projectId);
    } catch (error) {
      // Deliberately vague to the caller, specific in the logs: telling an
      // unauthenticated client exactly which check failed helps nobody but an attacker.
      console.warn('Rejected a notify request:', error.message);
      return json({ error: 'Unauthorized' }, 401);
    }
    const callerUid = caller.uid;

    // --- Refuse unwanted callers before any Firestore read -------------------
    if (!isEmailAllowed(parseAllowedEmails(env.ALLOWED_EMAILS), caller.email)) {
      console.warn(`Refused notify from ${callerUid}: not in ALLOWED_EMAILS`);
      return json({ error: 'Forbidden' }, 403);
    }
    if (!(await checkRateLimit(env, callerUid))) {
      console.warn(`Rate-limited notify from ${callerUid}`);
      return json({ error: 'Too many requests' }, 429);
    }

    // `{ type, id }`, or the original `{ snapId }`. Ids are validated against a strict
    // pattern so nothing can escape the document path it is interpolated into.
    let notifyRequest;
    try {
      notifyRequest = parseNotifyRequest(await request.json());
    } catch {
      return json({ error: 'Body must be JSON' }, 400);
    }
    if (notifyRequest.error) {
      return json({ error: notifyRequest.error }, 400);
    }

    // The same event from the same caller is delivered once per dedupe window. Only
    // a 200 is remembered, so a failed or refused attempt can be retried.
    const eventKey = dedupeKey(callerUid, notifyRequest.type, notifyRequest.id);
    if (await isDuplicateEvent(eventKey)) {
      return json({ ok: true, sent: 0, reason: 'duplicate' });
    }

    // --- Act as the project ------------------------------------------------
    let ctx;
    try {
      ctx = await projectContext(env);
    } catch (error) {
      console.error('Could not authenticate to Google:', error.message);
      return json({ error: 'Notification service is misconfigured' }, 500);
    }

    try {
      const response =
        notifyRequest.type === 'snap'
          ? await notifySnap(ctx, notifyRequest.id, callerUid)
          : await notifyEvent(ctx, notifyRequest, callerUid);
      if (response.status === 200) {
        await rememberEvent(eventKey);
      }
      return response;
    } catch (error) {
      console.error('Notify failed:', error.message);
      return json({ error: 'Could not send the notification' }, 502);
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
