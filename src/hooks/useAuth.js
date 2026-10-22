/**
 * useAuth
 *
 * Owns the app's authentication state so `App.jsx` holds none of it itself
 * (Requirement 10.6). The hook is a thin React binding over the service layer's
 * `subscribeAuthState`: it starts in a loading state, then reflects whatever
 * session Firebase Auth reports.
 *
 * Contract (design `src/hooks/*`): `useAuth(): { user, loading }`.
 * - `user` is the canonical user shape delivered by `subscribeAuthState`
 *   (or `null` when signed out).
 * - `loading` is `true` until the first auth callback arrives, then `false`.
 *
 * When Firebase Auth accepts a sign-in/sign-up the subscription fires with the
 * returned user, so the authenticated session for that uid is established here
 * without the caller pushing state in (Requirement 5.6).
 */

import { useEffect, useState } from 'react';
import { subscribeAuthState } from '../utils/firebaseService';

/**
 * @returns {{ user: (Object|null), loading: boolean }}
 */
export function useAuth() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Guard against a callback that resolves after unmount so we never call
    // setState on an unmounted component.
    let active = true;

    const unsubscribe = subscribeAuthState((nextUser) => {
      if (!active) {
        return;
      }
      setUser(nextUser);
      setLoading(false);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return { user, loading };
}
