/* global firebase */
/**
 * SnapIt browser notification service worker.
 *
 * This is the missing receiver for WEB push. The app previously called
 * `firebase/messaging.getToken()` in a browser but had no
 * `/firebase-messaging-sw.js`, so the Firebase SDK's default service-worker
 * registration failed and `captureAndRegisterFcmToken()` swallowed the error. The
 * browser account therefore had zero `fcmTokens`, which the live dry run confirmed.
 *
 * The Cloudflare relay intentionally sends DATA-ONLY FCM messages because Android
 * must wake `SnapMessagingService` to refresh the widget. A data-only web message
 * does not display itself; this handler is what turns the same payload into a browser
 * notification while the page is hidden or closed.
 *
 * Firebase web configuration is public by design — the same values are compiled into
 * the app bundle and access is enforced by Firebase Auth and Firestore rules, not by
 * hiding an API key. Server credentials must never be added here.
 */

// A classic service worker is what Firebase's default `getToken()` registration
// expects. Compat scripts work in that environment without a module bundling step and
// are cached with the worker after first install.
importScripts('https://www.gstatic.com/firebasejs/12.17.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.17.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyB_IIUWdE_6vpxt1AbW11BLFnFsSRGEhNM',
  authDomain: 'memory-it-b2b35.firebaseapp.com',
  projectId: 'memory-it-b2b35',
  storageBucket: 'memory-it-b2b35.firebasestorage.app',
  messagingSenderId: '11798454740',
  appId: '1:11798454740:web:2f5cfbe19d078c11723641',
});

const messaging = firebase.messaging();

/** Non-snap push types; each carries a relay-built `title` and optional `body`. */
const EVENT_TYPES = ['reaction', 'note', 'memory', 'unlock'];

/** Longest title / body shown, in code points. Matches SnapMessagingService. */
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 240;

/** Single-line, trimmed and capped by code point so an emoji is never split. */
function singleLine(value, max) {
  const line = typeof value === 'string' ? value.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
  return Array.from(line).slice(0, max).join('').trim();
}

/**
 * Builds the notification for a push, or null when there is nothing to show. A
 * missing `type` is a snap, as on Android; an unknown type is ignored.
 */
function notificationFromData(data) {
  const type = data && typeof data.type === 'string' ? data.type.trim() : '';
  if (type === '' || type === 'snap') {
    return snapNotification(data);
  }
  if (!EVENT_TYPES.includes(type)) {
    return null;
  }
  const title = singleLine(data.title, MAX_TITLE_LENGTH);
  if (title === '') {
    return null;
  }
  return {
    title,
    options: {
      body: singleLine(data.body, MAX_BODY_LENGTH) || 'Tap to open QuickPic',
      // One live alert per type, matching Android's per-type notification ids.
      tag: `snapit-${type}`,
      renotify: true,
      data: openData(type, data.eventId, data.circleId),
    },
  };
}

/**
 * What a tap opens: the `quickpic:open` detail the app routes on, and the URL
 * (`/#open=<type>:<id>`) that carries it into a newly opened tab.
 */
function openData(type, id, circleId) {
  const eventId = typeof id === 'string' ? id.trim() : '';
  const detail = { type, eventId };
  if (typeof circleId === 'string' && circleId.trim() !== '') detail.circleId = circleId.trim();
  return { url: `/#open=${encodeURIComponent(`${type}:${eventId}`)}`, open: detail };
}

/** Builds the same human copy the Android notifier uses for a snap. */
function snapNotification(data) {
  const senderName = data && typeof data.senderName === 'string' ? data.senderName : '';
  const caption = data && typeof data.caption === 'string' ? data.caption : '';
  return {
    title: senderName ? `${senderName} sent you a photo` : 'Your partner sent you a photo',
    options: {
      body: caption || 'A new photo is waiting for you.',
      // One live-snap alert, matching Android's fixed notification id. A newer snap
      // replaces the older browser alert instead of building a stale stack.
      tag: 'snapit-new-snap',
      renotify: true,
      data: openData('snap', data && data.snapId, data && data.circleId),
    },
  };
}

messaging.onBackgroundMessage((payload) => {
  const notification = notificationFromData(payload && payload.data);
  if (!notification) {
    return undefined;
  }
  return self.registration.showNotification(notification.title, notification.options);
});

// Tapping the alert focuses an existing QuickPic tab and tells it what to open
// (`quickpic:open` message), otherwise opens one at a URL whose hash carries the
// same request. Explicit because a data-only notification has no automatic click URL.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const destination = new URL(data.url || '/', self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if (data.open) client.postMessage({ type: 'quickpic:open', detail: data.open });
          return client.focus();
        }
      }
      return self.clients.openWindow ? self.clients.openWindow(destination) : undefined;
    })
  );
});
