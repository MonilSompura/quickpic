import { useEffect, useRef } from 'react';

/**
 * Calls `onResume(hiddenMs)` when the page becomes visible again after being hidden
 * for at least `minHiddenMs`. On Android, tapping a push resumes the existing
 * WebView rather than starting a new page, so this is the only signal that the user
 * has come back. The latest `onResume` is always the one called.
 *
 * @param {(hiddenMs: number) => void} onResume
 * @param {number} minHiddenMs
 */
export function useResume(onResume, minHiddenMs) {
  const callbackRef = useRef(onResume);
  callbackRef.current = onResume;

  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : null;
    const onChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const since = hiddenAt;
      hiddenAt = null;
      if (since === null) {
        return;
      }
      const hiddenMs = Date.now() - since;
      if (hiddenMs >= minHiddenMs) {
        callbackRef.current(hiddenMs);
      }
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [minHiddenMs]);
}
