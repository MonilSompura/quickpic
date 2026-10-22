import { signInWithPopup, GoogleAuthProvider, browserPopupRedirectResolver } from 'firebase/auth';

/**
 * Browser Google sign-in through Firebase's popup flow.
 *
 * Auth is created without a popup/redirect resolver (see `createAuth`), so it is
 * passed explicitly. This module is only reached through a dynamic import and uses
 * named imports, so tree-shaking keeps the rest of the `firebase/auth` surface
 * (other providers, phone auth, multi-factor, redirect) out of the bundle.
 *
 * @param {import('firebase/auth').Auth} auth
 * @returns {Promise<import('firebase/auth').User>}
 */
export async function signInWithGooglePopup(auth) {
  const credential = await signInWithPopup(auth, new GoogleAuthProvider(), browserPopupRedirectResolver);
  return credential.user;
}
