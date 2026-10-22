/**
 * Notification taps that should open a specific item.
 *
 * Three sources deliver the same `{ type, eventId?, snapId?, circleId? }` detail:
 * - Android: `MainActivity` dispatches `window` `CustomEvent('quickpic:open')` for a
 *   tap while the app runs, and parks the detail for `WidgetCache.takePendingOpen()`
 *   so a cold start (before this listener exists) still sees it.
 * - The web service worker posts `{ type: 'quickpic:open', detail }` to a focused
 *   tab, or opens a new one at `/#open=<type>:<id>`.
 */

/** The window event name, shared with `MainActivity`. */
export const OPEN_EVENT = 'quickpic:open';

const TYPES = ['snap', 'reaction', 'note', 'memory', 'unlock'];
const HASH_PREFIX = '#open=';

const str = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Normalizes an open request, or returns null when it names no known type.
 *
 * @param {unknown} detail
 * @returns {{ type: string, id: string, circleId: string }|null}
 */
export function parseOpenDetail(detail) {
  if (!detail || typeof detail !== 'object') return null;
  const type = str(detail.type) || (str(detail.snapId) ? 'snap' : '');
  if (!TYPES.includes(type)) return null;
  return { type, id: str(detail.eventId) || str(detail.snapId), circleId: str(detail.circleId) };
}

/**
 * Where an open request goes.
 * - snap → Lovebox
 * - reaction → Memory Jar, opening that snap when it is in the list
 * - note, memory, unlock → Lovebox, scrolled to "Little things", with the love
 *   reads refreshed and a new-notes check
 *
 * @param {{ type: string, id: string }} request
 * @returns {{ tab: 'home'|'gallery', snapId?: string, inbox?: boolean }}
 */
export function routeForOpen(request) {
  if (request.type === 'reaction') {
    return { tab: 'gallery', ...(request.id ? { snapId: request.id } : {}) };
  }
  if (request.type === 'snap') {
    return { tab: 'home' };
  }
  return { tab: 'home', inbox: true };
}

/** `#open=<type>:<id>` → detail, or null. */
export function parseOpenHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(HASH_PREFIX)) return null;
  const [type, ...rest] = decodeURIComponent(hash.slice(HASH_PREFIX.length)).split(':');
  return parseOpenDetail({ type, eventId: rest.join(':') });
}

/** The URL hash for a detail; used by the service worker. */
export function openHashFor(detail) {
  const request = parseOpenDetail(detail);
  return request ? `${HASH_PREFIX}${encodeURIComponent(`${request.type}:${request.id}`)}` : '';
}

function nativePlugin() {
  const plugins = typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins;
  return plugins && plugins.WidgetCache && typeof plugins.WidgetCache.takePendingOpen === 'function'
    ? plugins.WidgetCache
    : null;
}

/** Takes (and clears) the request parked natively for a cold start. */
async function takeNativePending() {
  const plugin = nativePlugin();
  if (!plugin) return null;
  try {
    const result = await plugin.takePendingOpen();
    return result && result.open ? result.open : null;
  } catch {
    return null;
  }
}

/**
 * Calls `handler(request)` for every open request: one already in the URL hash or
 * parked natively at subscribe time, and each later window event or service
 * worker message.
 *
 * @param {(request: { type: string, id: string, circleId: string }) => void} handler
 * @returns {() => void} unsubscribe
 */
export function subscribeOpenRequests(handler) {
  if (typeof window === 'undefined') return () => {};
  let active = true;
  const deliver = (detail) => {
    const request = parseOpenDetail(detail);
    if (active && request) handler(request);
  };

  const onEvent = (event) => {
    deliver(event.detail);
    // Delivered live, so the parked copy must not replay on a later start.
    void takeNativePending();
  };
  const onMessage = (event) => {
    if (event.data && event.data.type === OPEN_EVENT) deliver(event.data.detail);
  };
  window.addEventListener(OPEN_EVENT, onEvent);
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  sw?.addEventListener?.('message', onMessage);

  const fromHash = parseOpenHash(window.location.hash);
  if (fromHash) {
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
    handler(fromHash);
  }
  takeNativePending().then(deliver);

  return () => {
    active = false;
    window.removeEventListener(OPEN_EVENT, onEvent);
    sw?.removeEventListener?.('message', onMessage);
  };
}
