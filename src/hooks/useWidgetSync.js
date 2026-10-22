/**
 * useWidgetSync — keeps the native home screen widget cache current.
 *
 * The app-foreground backstop for Requirement 16.6: when the app is brought to the
 * foreground it writes the snap it already holds into the native widget cache, so a
 * missed FCM push still surfaces on the home screen the next time the app is
 * opened. It also syncs whenever the snap or its reactions change while the app is
 * already open.
 *
 * WHY THIS IS SEPARATE FROM `useLatestSnap`, which used to own it: the widget cache
 * needs BOTH the snap and its reactions, and the reactions can only be fetched once
 * the snap's id is known. Keeping the sync inside `useLatestSnap` therefore created
 * a cycle — the hook that produces the snap would have needed the reactions that
 * are derived from it. Splitting the sync out makes the data flow linear:
 *
 *   useLatestSnap -> snap -> useSnapReactions -> reactions -> useWidgetSync
 *
 * `visibilitychange` and window `focus` are the foreground signals available without
 * an extra Capacitor plugin. `syncWidgetCache` is total (never throws), checks what
 * native already holds, and no-ops when there is no native bridge — so firing on
 * both events, and on mount, is harmless.
 *
 * A server-confirmed snap may replace a newer one in the native cache (the partner
 * deleted their newest snap), so `fromServer` is forwarded as `replaceNewer`. A
 * server-confirmed `null` means the partner has no snap left: the widget is cleared
 * at once, whether or not the app is in the foreground, because showing a deleted
 * photo is a privacy leak. A cache-sourced or initial `null` never clears.
 */

import { useEffect, useRef } from 'react';
import { clearWidgetCache, syncWidgetCache } from '../utils/widgetCache';

/**
 * True when the document is currently in the foreground. Guards against SSR /
 * non-DOM environments where `document` is absent.
 *
 * @returns {boolean}
 */
function isForeground() {
  return typeof document !== 'undefined' && document.visibilityState !== 'hidden';
}

/**
 * @param {import('../utils/snapModel').Snap|null|undefined} snap the snap the
 *   widget should display
 * @param {string} [reactionSummary] emoji to show in the widget's corner
 * @param {{ fromServer?: boolean }} [options] `fromServer` is true when `snap`
 *   came from a server-confirmed latest-snap delivery
 */
export function useWidgetSync(snap, reactionSummary = '', options = {}) {
  const fromServer = Boolean(options && options.fromServer);

  // Held in refs so the foreground listeners read current values without being
  // re-attached on every snap or reaction change.
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const reactionsRef = useRef(reactionSummary);
  reactionsRef.current = reactionSummary;
  const fromServerRef = useRef(fromServer);
  fromServerRef.current = fromServer;

  // True once the current server-confirmed null has been cleared, so the clear
  // runs once per transition to null rather than on every rerender.
  const clearedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const onForeground = () => {
      if (isForeground()) {
        // Fire-and-forget: syncWidgetCache never throws or rejects.
        void syncWidgetCache(snapRef.current, reactionsRef.current, {
          replaceNewer: fromServerRef.current,
        });
      }
    };

    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);

    // The mount itself is a foreground event (the user just opened the app).
    onForeground();

    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
    };
  }, []);

  // While the app is already open, sync each freshly delivered snap and each change
  // to its reactions, rather than waiting for the next foreground transition.
  useEffect(() => {
    if (snap && isForeground()) {
      void syncWidgetCache(snap, reactionSummary, { replaceNewer: fromServer });
    }
  }, [snap, reactionSummary, fromServer]);

  // Clear the widget when the server confirms there is no latest snap.
  useEffect(() => {
    if (snap) {
      clearedRef.current = false;
      return;
    }
    if (snap === null && fromServer && !clearedRef.current) {
      clearedRef.current = true;
      // Fire-and-forget: clearWidgetCache never throws or rejects.
      void clearWidgetCache();
    }
  }, [snap, fromServer]);
}
