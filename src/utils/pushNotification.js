/**
 * Turns a relay FCM data payload into browser notification copy.
 *
 * Mirrors `notificationFromData` in `public/firebase-messaging-sw.js`, which cannot
 * import this module (it is a classic service worker), and the Android routing in
 * `SnapMessagingService`. A missing `type` is a snap. Reactions, notes, memories and
 * unlocks show the relay's own `title`/`body`. Anything else shows nothing.
 *
 * `options.data` carries what a tap opens: `open` is the `quickpic:open` detail the
 * service worker posts to a focused tab, and `url` carries it as `#open=<type>:<id>`
 * into a newly opened one (see `openIntent`).
 */

/** Non-snap push types; each carries a relay-built `title` and optional `body`. */
export const EVENT_PUSH_TYPES = Object.freeze(['reaction', 'note', 'memory', 'unlock']);

/** Longest title / body shown, in code points. Matches SnapMessagingService. */
export const MAX_PUSH_TITLE_LENGTH = 120;
export const MAX_PUSH_BODY_LENGTH = 240;

/** Single-line, trimmed and capped by code point so an emoji is never split. */
function singleLine(value, max) {
  const line = typeof value === 'string' ? value.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
  return Array.from(line).slice(0, max).join('').trim();
}

/** The notification's click data for `type` and its item id. */
export function openData(type, id, circleId) {
  const eventId = typeof id === 'string' ? id.trim() : '';
  const detail = { type, eventId };
  if (typeof circleId === 'string' && circleId.trim() !== '') detail.circleId = circleId.trim();
  return { url: `/#open=${encodeURIComponent(`${type}:${eventId}`)}`, open: detail };
}

/**
 * @param {Record<string, string>|null|undefined} data FCM data payload
 * @returns {{ title: string, options: NotificationOptions } | null}
 */
export function notificationFromPushData(data) {
  const type = data && typeof data.type === 'string' ? data.type.trim() : '';

  if (type === '' || type === 'snap') {
    const senderName = data && typeof data.senderName === 'string' ? data.senderName : '';
    const caption = data && typeof data.caption === 'string' ? data.caption : '';
    return {
      title: senderName ? `${senderName} sent you a photo` : 'Your partner sent you a photo',
      options: {
        body: caption || 'A new photo is waiting for you.',
        tag: 'snapit-new-snap',
        renotify: true,
        data: openData('snap', data && data.snapId, data && data.circleId),
      },
    };
  }

  if (!EVENT_PUSH_TYPES.includes(type)) {
    return null;
  }
  const title = singleLine(data.title, MAX_PUSH_TITLE_LENGTH);
  if (title === '') {
    return null;
  }
  return {
    title,
    options: {
      body: singleLine(data.body, MAX_PUSH_BODY_LENGTH) || 'Tap to open QuickPic',
      // One live alert per type, matching Android's per-type notification ids.
      tag: `snapit-${type}`,
      renotify: true,
      data: openData(type, data.eventId, data.circleId),
    },
  };
}
