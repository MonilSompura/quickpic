/**
 * widgetCache — WebView → native widget-cache bridge (Requirement 16.6).
 *
 * The native home screen widget (`SnapWidgetProvider`) renders the latest snap
 * from a private `SharedPreferences` store plus a cached image file in the app's
 * files dir. That cache is normally written by the native FCM receiver
 * (`SnapMessagingService`) when a data push arrives. This module is the
 * **foreground backstop**: when the React app is brought to the foreground it
 * writes the latest snap it already holds into the same cache, so a *missed*
 * push (device offline, throttled, no Blaze fan-out) still shows up on the home
 * screen the next time the user opens the app.
 *
 * The app runs inside a Capacitor Android WebView and cannot touch
 * `SharedPreferences` / the files dir directly, so it calls the Capacitor plugin
 * registered as `WidgetCache` (`window.Capacitor.Plugins.WidgetCache.write(entry)`,
 * `WidgetCachePlugin.java`).
 *
 * It receives a field contract which mirrors `SnapWidgetProvider`'s
 * SharedPreferences keys: `snapId`, `senderName`, `caption`, `createdAtMs`
 * (epoch milliseconds), and `imageDataUrl` (the thumbnail data URL). The native
 * side is responsible for the atomic file+prefs commit and the widget refresh,
 * exactly as it is for a push (so the two writers share one code path).
 *
 * When the plugin is absent — a plain browser, or an APK built before the
 * native counterpart lands — every call is a safe no-op. Foreground sync must
 * never break the app just because the widget bridge is unavailable.
 *
 * All functions here are total: `syncWidgetCache` never throws and never
 * rejects; it reports the outcome instead.
 */

import { VALID_FILTER_STYLES } from './snapModel';

/**
 * The write currently crossing the bridge, if any. An identical sync issued while
 * it is in flight (focus and `visibilitychange` fire together) shares its result
 * instead of sending the image twice. It is cleared as soon as the write settles
 * and is never treated as evidence of what native holds: that comes from
 * `readState`.
 *
 * @type {{ key: string, promise: Promise<object> }|null}
 */
let inFlight = null;

/**
 * Identity of a cache entry for de-duplication purposes.
 *
 * Includes the reactions, not just the snapId: a reaction arriving on the SAME snap
 * must still reach the widget, and keying on snapId alone would discard it as
 * "unchanged".
 *
 * @param {{ snapId: string, reactions?: string }} entry
 * @returns {string}
 */
function cacheKeyFor(entry) {
  return `${entry.snapId}|${entry.reactions || ''}|${entry.filterStyle || ''}`;
}

/**
 * Forgets any in-flight write marker, so the next sync goes to the bridge.
 */
export function resetWidgetCacheSyncState() {
  inFlight = null;
}

/**
 * Converts a canonical `Snap` into the flat cache entry the native bridge
 * expects. Pure and total.
 *
 * Returns `null` when there is nothing worth caching — no snap, no id, or no
 * image — so callers can treat "nothing to sync" and "synced" distinctly
 * without a throw.
 *
 * @param {import('./snapModel').Snap|null|undefined} snap
 * @returns {{ snapId: string, senderName: string, caption: string, createdAtMs: number, imageDataUrl: string, reactions: string, filterStyle: string }|null}
 */
export function snapToCacheEntry(snap, reactions = '') {
  if (!snap || typeof snap !== 'object') {
    return null;
  }

  const snapId = typeof snap.id === 'string' ? snap.id : '';
  const imageDataUrl = typeof snap.imageUrl === 'string' ? snap.imageUrl : '';
  if (!snapId || !imageDataUrl) {
    // Without an id we cannot key the cache; without an image the widget has
    // nothing to render. Either way there is nothing useful to write.
    return null;
  }

  const parsedMs = Date.parse(typeof snap.createdAt === 'string' ? snap.createdAt : '');
  const createdAtMs = Number.isNaN(parsedMs) ? 0 : parsedMs;

  return {
    snapId,
    senderName: typeof snap.senderName === 'string' ? snap.senderName : '',
    caption: typeof snap.caption === 'string' ? snap.caption : '',
    createdAtMs,
    imageDataUrl,
    // A short string of the emoji on this snap, rendered in the widget's top-left
    // corner. A plain string rather than a map because the widget only displays
    // them — it has no notion of who left which.
    reactions: typeof reactions === 'string' ? reactions : '',
    // The image is stored unfiltered; native applies this filter when it renders the
    // widget (SnapFilters.java), matching the `.filter-*` CSS the app uses.
    filterStyle: VALID_FILTER_STYLES.includes(snap.filterStyle) ? snap.filterStyle : 'normal',
  };
}

/**
 * Locates the native widget-cache plugin on the current WebView as a
 * `{ write(entry, replaceNewer), readState }` façade. `readState` is null when the
 * plugin cannot report what it holds (an older APK); `replaceNewer` is sent only
 * when true.
 *
 * @returns {{
 *   write: (entry: object, replaceNewer?: boolean) => (Promise<unknown>|unknown),
 *   readState: (() => Promise<unknown>)|null,
 * }|null}
 */
function getNativePlugin() {
  if (typeof window === 'undefined' || !window) {
    return null;
  }
  const plugin =
    window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WidgetCache;
  return plugin || null;
}

function getWidgetCacheBridge() {
  if (typeof window === 'undefined' || !window) {
    return null;
  }

  const plugin = getNativePlugin();
  if (plugin && typeof plugin.write === 'function') {
    return {
      write: (entry, replaceNewer) =>
        plugin.write(replaceNewer ? { ...entry, replaceNewer: true } : entry),
      readState: typeof plugin.readState === 'function' ? () => plugin.readState() : null,
    };
  }
  return null;
}

/**
 * Asks native which snap and reactions it currently holds.
 *
 * @returns {Promise<{ snapId: string, reactions: string }|null>} null when the
 *   bridge cannot report its state or the read fails
 */
async function readNativeState(bridge) {
  if (!bridge.readState) {
    return null;
  }
  try {
    const state = await bridge.readState();
    if (!state || typeof state !== 'object') {
      return null;
    }
    return {
      snapId: typeof state.snapId === 'string' ? state.snapId : '',
      reactions: typeof state.reactions === 'string' ? state.reactions : '',
      // null when native does not report it, which skips the filter comparison.
      filterStyle: typeof state.filterStyle === 'string' ? state.filterStyle : null,
    };
  } catch (error) {
    console.warn('Reading the native widget cache state failed:', error);
    return null;
  }
}

async function writeEntry(bridge, entry, replaceNewer) {
  try {
    const result = await bridge.write(entry, replaceNewer);
    if (result && typeof result === 'object' && result.written === false) {
      return { synced: false, reason: 'unchanged', snapId: entry.snapId };
    }
    return { synced: true, snapId: entry.snapId };
  } catch (error) {
    // The bridge is best-effort. A failure here must not surface to the caller;
    // the native push path and the next foreground attempt both remain able to
    // repair the cache.
    console.warn('Widget cache foreground sync failed:', error);
    return { synced: false, reason: 'error', error };
  }
}

/**
 * Writes the latest snap to the native widget cache as the foreground backstop
 * (Requirement 16.6). Total: resolves with a result describing what happened
 * and never rejects.
 *
 * Whether to write is decided from what native reports it holds, never from what
 * this module last sent: a native push can replace or roll back the cache at any
 * time.
 *
 * Behaviour:
 * - No snap / no id / no image → `{ synced: false, reason: 'no-snap' }`.
 * - No native bridge on this platform → `{ synced: false, reason: 'no-bridge' }`.
 * - Native already holds `(snap.id, reactions)`, per `readState` or a write that
 *   reports `{ written: false }` → `{ synced: false, reason: 'unchanged', snapId }`.
 * - Bridge write threw / rejected → `{ synced: false, reason: 'error', error }`
 *   (logged, swallowed — the cache is left to the native side / next attempt).
 * - Otherwise → `{ synced: true, snapId }`.
 *
 * When `readState` is unavailable or fails, the write is sent and native's own
 * snapId idempotence keeps it from rewriting the image.
 *
 * @param {import('./snapModel').Snap|null|undefined} snap
 * @param {string} [reactions]
 * @param {{ replaceNewer?: boolean }} [options] `replaceNewer` lets an older snap
 *   replace a newer one natively; set only for a server-confirmed latest snap
 * @returns {Promise<{ synced: boolean, reason?: string, snapId?: string, error?: unknown }>}
 */
export async function syncWidgetCache(snap, reactions = '', options = {}) {
  const entry = snapToCacheEntry(snap, reactions);
  if (!entry) {
    return { synced: false, reason: 'no-snap' };
  }

  const bridge = getWidgetCacheBridge();
  if (!bridge) {
    return { synced: false, reason: 'no-bridge' };
  }

  const replaceNewer = Boolean(options && options.replaceNewer);
  const key = `${cacheKeyFor(entry)}|${replaceNewer ? 1 : 0}`;
  if (inFlight && inFlight.key === key) {
    return inFlight.promise;
  }

  const attempt = {
    key,
    promise: (async () => {
      const state = await readNativeState(bridge);
      if (
        state &&
        state.snapId === entry.snapId &&
        state.reactions === entry.reactions &&
        (state.filterStyle === null || state.filterStyle === entry.filterStyle)
      ) {
        return { synced: false, reason: 'unchanged', snapId: entry.snapId };
      }
      return writeEntry(bridge, entry, replaceNewer);
    })(),
  };
  inFlight = attempt;
  try {
    return await attempt.promise;
  } finally {
    if (inFlight === attempt) {
      inFlight = null;
    }
  }
}

/**
 * Empties the native widget cache and repaints the widget in its empty state.
 * Used on sign-out and when the partner's latest snap is confirmed gone. Total:
 * resolves with the outcome and never rejects.
 *
 * - Capacitor plugin with `clearCache` → its `{ cleared }` result (`true` when
 *   the plugin reports nothing).
 * - No plugin that can clear → `{ cleared: false, reason: 'no-bridge' }`.
 * - Bridge threw / rejected → `{ cleared: false, reason: 'error', error }`.
 *
 * @returns {Promise<{ cleared: boolean, reason?: string, error?: unknown }>}
 */
export async function clearWidgetCache() {
  resetWidgetCacheSyncState();

  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.clearCache !== 'function') {
    return { cleared: false, reason: 'no-bridge' };
  }

  try {
    const result = await plugin.clearCache();
    const cleared =
      result && typeof result === 'object' && typeof result.cleared === 'boolean'
        ? result.cleared
        : true;
    return { cleared };
  } catch (error) {
    console.warn('Clearing the widget cache failed:', error);
    return { cleared: false, reason: 'error', error };
  }
}

/**
 * ----------------------------------------------------
 * NATIVE AUTH / PUSH-TOKEN BRIDGE
 * ----------------------------------------------------
 *
 * The widget's push path (`SnapMessagingService`) runs in the native process with
 * no Firebase Auth session of its own — the session lives here, in the WebView's
 * Firebase JS SDK. Two pieces of state therefore have to be pushed down to
 * native, and both were previously missing entirely:
 *
 *  1. The NATIVE FCM registration token. The web layer used to register a token
 *     obtained from `firebase/messaging`, which is a VAPID *web push* token bound
 *     to a service worker. A data message sent to it is never delivered to a
 *     native `FirebaseMessagingService`, so the widget's push path could not fire
 *     even in principle. `getNativeFcmToken` returns the real native token.
 *
 *  2. The Firebase ID token. The native thumbnail read goes through the Firestore
 *     REST API and needs a bearer token to satisfy the membership-scoped security
 *     rules. Nothing wrote one, so every push fetch was an unauthenticated request
 *     that the rules rejected with HTTP 403.
 *
 * All functions here are total: they resolve with a result and never throw, so a
 * plain browser (no native bridge) degrades to a no-op rather than an error.
 */

/**
 * Obtains this device's NATIVE FCM registration token from the widget bridge.
 *
 * @returns {Promise<string|null>} the token, or null when unavailable (no bridge,
 *   no Google Play services, or no `google-services.json` in the build)
 */
export async function getNativeFcmToken() {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.getFcmToken !== 'function') {
    return null;
  }

  try {
    const result = await plugin.getFcmToken();
    const token = result && typeof result.token === 'string' ? result.token : '';
    return token || null;
  } catch (error) {
    console.warn('Native FCM token lookup failed:', error);
    return null;
  }
}

/**
 * Publishes a Firebase ID token (and its expiry) to the native side so the push
 * path can authenticate its thumbnail read.
 *
 * `refreshToken` is what makes that read work while the app is CLOSED. An ID token
 * lasts an hour and only this WebView can mint one, so on its own it leaves the push
 * path dead for any device idle longer than that — the notification arrived but the
 * widget kept the previous photo until the app was reopened. With a refresh token the
 * native side mints its own ID token and completes the read unattended.
 *
 * It is optional: omitted, the native side keeps whatever refresh token it already had
 * and simply behaves as before if it has none.
 *
 * @param {string} idToken a current Firebase ID token
 * @param {number} expiresAtMs epoch milliseconds at which the token expires
 * @param {string} [refreshToken] the session's refresh token
 * @returns {Promise<boolean>} true when the token reached the native side
 */
export async function publishAuthTokenToNative(idToken, expiresAtMs, refreshToken) {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.setAuthToken !== 'function') {
    return false;
  }
  if (typeof idToken !== 'string' || idToken === '') {
    return false;
  }

  try {
    await plugin.setAuthToken({
      idToken,
      expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : 0,
      // Sent only when present, so this never clears a stored token by passing '' —
      // the native side treats an empty value as "leave what you have".
      ...(typeof refreshToken === 'string' && refreshToken !== '' ? { refreshToken } : {}),
    });
    return true;
  } catch (error) {
    console.warn('Publishing the auth token to the widget bridge failed:', error);
    return false;
  }
}

/**
 * Revokes the ID token held natively. Called on sign-out so a signed-out device
 * cannot keep reading snaps in the background.
 *
 * @returns {Promise<boolean>} true when the token was cleared
 */
export async function clearNativeAuthToken() {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.clearAuthToken !== 'function') {
    return false;
  }

  try {
    await plugin.clearAuthToken();
    return true;
  } catch (error) {
    console.warn('Clearing the native auth token failed:', error);
    return false;
  }
}

/**
 * Reads Android's real notification state.
 *
 * A manifest permission is not enough: Android can silently discard notifications
 * because the runtime permission, app-level toggle, or channel is disabled. This
 * bridge reports all three. On the web there is no native plugin, so it reports the
 * browser Notification permission instead.
 *
 * @returns {Promise<{
 *   platform: 'android'|'web',
 *   enabled: boolean,
 *   permissionGranted: boolean,
 *   appEnabled?: boolean,
 *   channelEnabled?: boolean,
 * }|null>}
 */
export async function getNotificationStatus() {
  const plugin = getNativePlugin();
  if (plugin && typeof plugin.getNotificationStatus === 'function') {
    try {
      const result = await plugin.getNotificationStatus();
      return { platform: 'android', ...result };
    } catch (error) {
      console.warn('Reading Android notification status failed:', error);
      return null;
    }
  }

  if (typeof Notification !== 'undefined') {
    return {
      platform: 'web',
      enabled: Notification.permission === 'granted',
      permissionGranted: Notification.permission === 'granted',
    };
  }
  return null;
}

/**
 * Opens the relevant notification settings.
 *
 * Android gets the real system settings screen. A browser has no equivalent page an
 * application is allowed to open, so it requests permission when the state is still
 * `default` and otherwise returns false (a denied browser permission must be changed
 * through the browser's own site controls).
 *
 * @returns {Promise<boolean>} whether an action was taken
 */
export async function openNotificationSettings() {
  const plugin = getNativePlugin();
  if (plugin && typeof plugin.openNotificationSettings === 'function') {
    try {
      await plugin.openNotificationSettings();
      return true;
    } catch (error) {
      console.warn('Opening Android notification settings failed:', error);
      return false;
    }
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    try {
      return (await Notification.requestPermission()) === 'granted';
    } catch {
      return false;
    }
  }
  return false;
}
