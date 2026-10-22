/**
 * useToast (React hook)
 *
 * Owns the app's transient toast message so `App.jsx` holds none of it itself
 * (Requirement 10.6). It replaces the three ad-hoc `setTimeout(() => setToast(null))`
 * call sites that never cleared their timers (issue 8).
 *
 * Contract (design `src/hooks/*`):
 *   `useToast(): { toast: string|null, showToast: (msg, ms?) => void }`
 *
 * Timer safety (Requirement 12, Property 13):
 * - At most one pending timer exists per hook instance at any moment. The
 *   pending timer id is held in a ref, and every `showToast` clears the
 *   previous timer before starting a new one (12.1, 12.2).
 * - `showToast` replaces any in-flight message and starts a single display
 *   timer (default 3000 ms) (12.2).
 * - When the timer elapses it clears the message and forgets the timer id, so
 *   no pending timer is left behind (12.3).
 * - On unmount a `useEffect` cleanup clears any pending timer and flips a guard
 *   so a timer that has already fired can never call setState afterwards
 *   (12.4).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_DURATION_MS = 3000;

/**
 * @returns {{ toast: (string|null), showToast: (message: string, ms?: number) => void }}
 */
export function useToast() {
  const [toast, setToast] = useState(null);

  // The single pending timer id for this instance. `null` means no timer is
  // pending, which keeps the "at most one timer" invariant easy to reason about.
  const timerRef = useRef(null);
  // Guards against state updates after the component has unmounted.
  const mountedRef = useRef(true);

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const showToast = useCallback(
    (message, ms = DEFAULT_DURATION_MS) => {
      if (!mountedRef.current) {
        return;
      }

      // Clear any pending timer before starting a new one so there is never
      // more than one live timer for this instance (Requirement 12.1, 12.2).
      clearPendingTimer();

      // Replace any in-flight message with the newest one.
      setToast(message);

      timerRef.current = setTimeout(() => {
        // The timer has fired, so it is no longer pending.
        timerRef.current = null;
        if (mountedRef.current) {
          setToast(null);
        }
      }, ms);
    },
    [clearPendingTimer]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // On unmount, drop the guard first so an already-scheduled timer cannot
      // update state, then clear the pending timer (Requirement 12.4).
      mountedRef.current = false;
      clearPendingTimer();
    };
  }, [clearPendingTimer]);

  return { toast, showToast };
}
