/**
 * useCircleReactions — realtime reactions for every snap in a circle, keyed by snap
 * id.
 *
 * The archive grid needs a reaction badge on up to 50 tiles at once. `useSnapReactions`
 * watches ONE snap, so using it per tile would open 50 document listeners. This
 * wraps the single circle-scoped query in `subscribeCircleReactions` instead, so the
 * whole grid costs one subscription.
 *
 * Deliberately read-only: it has no `react()`. Leaving a reaction happens in the
 * detail view, which already owns a `useSnapReactions` for the open snap and needs
 * that hook's own-vs-partner split anyway. Adding a write path here would mean two
 * hooks able to mutate the same document.
 *
 * A falsy `circleId` means there is nothing to watch, so the hook settles on an
 * empty map without subscribing.
 */

import { useEffect, useState } from 'react';
import { subscribeCircleReactions } from '../utils/firebaseService';

/**
 * @param {string|null|undefined} circleId
 * @returns {{
 *   reactionsBySnapId: Record<string, Record<string, string>>,
 *   error: Error|null,
 * }}
 */
export function useCircleReactions(circleId) {
  const [reactionsBySnapId, setReactionsBySnapId] = useState({});
  const [error, setError] = useState(null);

  useEffect(() => {
    setReactionsBySnapId({});
    setError(null);

    if (!circleId) {
      return undefined;
    }

    let active = true;
    const unsubscribe = subscribeCircleReactions(circleId, (next, listenerError) => {
      if (!active) {
        return;
      }
      if (listenerError) {
        // Keep whatever was last delivered. A dropped listener should leave the
        // badges as they were rather than blanking every tile.
        setError(listenerError);
        return;
      }
      setReactionsBySnapId(next);
      setError(null);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [circleId]);

  return { reactionsBySnapId, error };
}
