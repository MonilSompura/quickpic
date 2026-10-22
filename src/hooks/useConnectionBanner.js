import { useEffect, useState } from 'react';

/** How long the listener may stay cache-sourced while online before the banner shows. */
export const RECONNECT_GRACE_MS = 5000;

/**
 * Which connection banner to show, if any.
 *
 * - `'offline'` while the device is offline.
 * - `'reconnecting'` once the device is online, the latest-snap listener is
 *   running, and its deliveries have been cache-sourced for 5 s without a break.
 * - `null` otherwise. A server delivery, the listener stopping, or going offline
 *   ends the cache-sourced stretch and resets the grace period.
 *
 * The timer is keyed on the combined condition, so repeated cache-sourced
 * deliveries do not restart it.
 *
 * @param {object} params
 * @param {boolean} params.online
 * @param {boolean} params.listening latest-snap subscription is active
 * @param {boolean} params.fromCache most recent delivery was cache-sourced
 * @returns {'offline' | 'reconnecting' | null}
 */
export function useConnectionBanner({ online, listening, fromCache }) {
  const stale = Boolean(online && listening && fromCache);

  // `elapsed` belongs to the current stale stretch; a change of `stale` starts a
  // new stretch with the grace period not yet elapsed.
  const [stretch, setStretch] = useState({ stale, elapsed: false });
  if (stretch.stale !== stale) setStretch({ stale, elapsed: false });

  useEffect(() => {
    if (!stale) return undefined;
    const id = setTimeout(() => {
      setStretch((s) => (s.stale && !s.elapsed ? { stale: true, elapsed: true } : s));
    }, RECONNECT_GRACE_MS);
    return () => clearTimeout(id);
  }, [stale]);

  if (!online) return 'offline';
  if (stale && stretch.stale && stretch.elapsed) return 'reconnecting';
  return null;
}
