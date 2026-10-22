import { useEffect, useState } from 'react';

/**
 * Tracks the browser's online state. Starts from `navigator.onLine` (treating an
 * unknown value as online) and follows the window `online` / `offline` events.
 *
 * @returns {boolean} true while the device reports a network connection
 */
export function useOnlineStatus() {
  const [online, setOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}
