/**
 * Tells the notification relay that a snap has been published (`notifyPartner`), or
 * that a reaction, love note or memory was saved (`notifyEvent`).
 *
 * This is the client half of the Cloudflare Worker in `worker/`. Firebase's own
 * mechanism for this — a Firestore-triggered Cloud Function — cannot be deployed on the
 * free Spark plan, and without something sending an FCM message the recipient's home
 * screen widget only refreshes while the app is open.
 *
 * Two properties matter more than anything else here:
 *
 *  - It NEVER throws and never rejects. The snap is already saved by the time this
 *    runs; a notification is a courtesy on top. If this could fail a publish, a
 *    Cloudflare outage would stop people sending photos.
 *  - It is a NO-OP when unconfigured. With no relay URL set, the app behaves exactly as
 *    it did before — the widget still updates when the app is opened. That keeps the
 *    Worker optional rather than a new hard dependency, and keeps tests and local
 *    development working without any of it.
 *
 * The request deliberately carries only the snap id. The sender name and caption that
 * appear in the notification are re-read server-side from Firestore, so a tampered
 * client cannot choose what text lands in the partner's notification tray.
 */

import { auth } from '../firebase';

/**
 * Base URL of the deployed Worker, e.g. `https://snapit-notify.<subdomain>.workers.dev`.
 * Unset means "no relay configured", which is a supported state.
 */
const RELAY_URL =
  typeof import.meta.env.VITE_NOTIFY_RELAY_URL === 'string'
    ? import.meta.env.VITE_NOTIFY_RELAY_URL.trim()
    : '';

/**
 * How long to wait before giving up. Short on purpose: nothing downstream is waiting on
 * the result, and a hung request should not keep a fetch alive for a snap the user has
 * already moved on from.
 */
const RELAY_TIMEOUT_MS = 8000;

/** True when a relay URL has been configured. Exported for tests and diagnostics. */
export function isRelayConfigured() {
  return RELAY_URL !== '';
}

/** Event types `notifyEvent` may announce. Snaps go through `notifyPartner`. */
export const NOTIFY_EVENT_TYPES = Object.freeze(['reaction', 'note', 'memory']);

/**
 * Asks the relay to notify the other circle member about `snapId`.
 *
 * @param {string} snapId
 * @returns {Promise<{ notified: boolean, reason?: string }>} always resolves
 */
export async function notifyPartner(snapId) {
  if (!RELAY_URL) {
    return { notified: false, reason: 'no relay configured' };
  }
  if (typeof snapId !== 'string' || snapId === '') {
    return { notified: false, reason: 'no snapId' };
  }
  // The original request shape, which the relay still treats as a snap.
  return postToRelay({ snapId }, 'Snap saved');
}

/**
 * Asks the relay to notify the other circle member about a reaction, love note or
 * memory, identified by `id` (the snap id for a reaction). Same guarantees as
 * `notifyPartner`: never rejects, no-op without a relay, and carries only the id —
 * the relay builds the notification text from Firestore.
 *
 * @param {'reaction'|'note'|'memory'} type
 * @param {string} id
 * @param {{ keepalive?: boolean }} [options] `keepalive` lets the request outlive
 *   the page, for a push sent as the page is hidden
 * @returns {Promise<{ notified: boolean, reason?: string }>} always resolves
 */
export async function notifyEvent(type, id, { keepalive = false } = {}) {
  if (!RELAY_URL) {
    return { notified: false, reason: 'no relay configured' };
  }
  if (!NOTIFY_EVENT_TYPES.includes(type)) {
    return { notified: false, reason: 'unsupported type' };
  }
  if (typeof id !== 'string' || id === '') {
    return { notified: false, reason: 'no id' };
  }
  return postToRelay({ type, id }, `${type[0].toUpperCase()}${type.slice(1)} saved`, {
    keepalive,
  });
}

/**
 * Posts `payload` with the caller's ID token and interprets the relay's answer.
 *
 * @param {object} payload request body
 * @param {string} savedLabel what was saved, for the "not delivered" log line
 * @param {{ keepalive?: boolean }} [options]
 */
async function postToRelay(payload, savedLabel, { keepalive = false } = {}) {
  const current = auth.currentUser;
  if (!current) {
    return { notified: false, reason: 'not signed in' };
  }

  // `AbortController` rather than `Promise.race`: racing a timeout leaves the request
  // running in the background, which on a metered connection keeps uploading for a
  // result nobody will read.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);

  try {
    const idToken = await current.getIdToken();
    const response = await fetch(RELAY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      ...(keepalive ? { keepalive: true } : {}),
    });

    // Parse the body even for non-2xx responses. The relay distinguishes several
    // operational outcomes that HTTP status alone cannot: no other circle member, no
    // registered device, every FCM send failed, or partial success.
    const body = await response.json().catch(() => null);

    if (!response.ok) {
      const reason =
        body && typeof body.reason === 'string' && body.reason !== ''
          ? body.reason
          : `http ${response.status}`;
      console.warn(`Notification relay failed: ${reason}.`);
      return {
        notified: false,
        reason,
        status: response.status,
        failed: Number(body && body.failed) || 0,
      };
    }

    const sent = Number(body && body.sent) || 0;
    const failed = Number(body && body.failed) || 0;
    if (sent < 1) {
      // A 200 means the relay handled the request, not that a device received it. The
      // worker intentionally returns 200 for the normal states "no other members" and
      // "no registered devices"; treating those as notified was the false-success bug
      // that made this pipeline impossible to diagnose.
      const reason =
        body && typeof body.reason === 'string' && body.reason !== ''
          ? body.reason
          : failed > 0
            ? 'delivery failed'
            : 'no delivery target';
      console.warn(`${savedLabel}, but notification was not delivered: ${reason}.`);
      return { notified: false, reason, sent: 0, failed };
    }

    return { notified: true, sent, failed };
  } catch (error) {
    // Includes the abort. Logged, never surfaced to the user: what they wrote was
    // saved successfully, and the partner's app will pick it up when it next syncs.
    console.warn('Could not reach the notification relay:', error && error.message);
    return { notified: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}
