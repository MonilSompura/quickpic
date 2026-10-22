/**
 * Firebase Service (Firebase_Service)
 *
 * The Firestore-only service layer. It owns authentication, circles, and (in
 * the snap read/publish section below) snap read/write operations. There is a
 * single backend — Firebase Auth + Firestore — and a single code path: every
 * Express/WebSocket/SQLite fallback has been removed (defect A1), along with the
 * dead `subscribeToCircleSnaps`/`subscribeToAuthState` exports that were never
 * imported (defect A3).
 *
 * Design decisions encoded here:
 * - Emails are passed to Firebase Auth exactly as entered — never run through
 *   `sanitizeInput` — so an address containing `&`, `'`, `/`, etc. is not
 *   silently corrupted (defect A7 / Requirement 5.4).
 * - Every read/write requires an authenticated session; unauthenticated calls
 *   are rejected and return no data (Requirement 1.5). The Firestore security
 *   rules are the authoritative server-side boundary — these client guards are
 *   a fast-fail UX layer on top of them.
 * - Realtime uses Firestore `onSnapshot`. The SDK reconnects transient drops;
 *   `resilientSnapshot` re-subscribes listeners that end on an error
 *   (Requirements 1.4, 1.6).
 * - The invite code doubles as the circle document id. This is what makes
 *   joining possible under the membership-scoped rules: a non-member cannot
 *   read or query `circles`, but they can issue a rules-checked `update` to a
 *   circle whose id they know, appending only their own uid. The code is
 *   exchanged out of band between the two people pairing.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { app, auth, db } from '../firebase';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  onAuthStateChanged,
  onIdTokenChanged,
  GoogleAuthProvider,
  signInWithCredential,
} from 'firebase/auth';
import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  getDocsFromCache,
  deleteDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  deleteField,
} from 'firebase/firestore';
import { sanitizeInput, validateDataUrl } from './securityValidator';
import {
  getNativeFcmToken,
  publishAuthTokenToNative,
  clearNativeAuthToken,
  clearWidgetCache,
} from './widgetCache';
import { avatarDataUrl } from './avatar';
import { resilientSnapshot } from './resilientSnapshot';
import { makeSnapPayload, estimateBase64Bytes, THUMB_MAX_BYTES, FULL_MAX_BYTES } from './imageOptimizer';
import { normalizeSnap, fromFirestoreSnap, VALID_FILTER_STYLES } from './snapModel';
import { pruneCircle, SNAP_QUOTA } from './prune';
import { notifyPartner } from './notifyPartner';
import { notificationFromPushData } from './pushNotification';
import { invalidateLoveReadsForPush } from './loveFreshness';
import { isIndexedDbError } from './storageErrors';

/**
 * ----------------------------------------------------
 * SHARED HELPERS
 * ----------------------------------------------------
 */

/**
 * Ensures there is an authenticated Firebase Auth session and returns the
 * current user. Throwing here turns any `async` service call into a rejected
 * promise, satisfying the "reject unauthenticated writes" contract
 * (Requirement 1.5). The Firestore rules enforce the same server-side.
 *
 * @returns {import('firebase/auth').User}
 * @throws {Error} when no user is signed in
 */
function requireAuth() {
  const current = auth.currentUser;
  if (!current || !current.uid) {
    throw new Error('You must be signed in to perform this action.');
  }
  return current;
}

/**
 * Wall-clock budget for a single Firestore write before it is reported as
 * failed to the caller.
 *
 * WHY THIS EXISTS: a Firestore write promise resolves only when the SERVER
 * acknowledges the write. While the device is offline (or on a black-hole
 * connection) the SDK queues the write and the promise neither resolves nor
 * rejects — it simply stays pending, potentially for hours. Every call site
 * awaited these promises to drive a spinner, so going offline mid-action left
 * `Sending…` / `Creating…` on screen forever with no error and no way out.
 *
 * Bounding the wait converts that indefinite hang into an actionable error.
 */
const WRITE_TIMEOUT_MS = 12000;

/**
 * Races `promise` against a timeout, rejecting with `message` if the timeout
 * wins. The timer is always cleared, so a settled race never leaves a dangling
 * handle (which would keep a test's fake timers or a Node process alive).
 *
 * IMPORTANT SEMANTICS: a timed-out Firestore write is NOT cancelled. The SDK
 * keeps it queued and will deliver it once connectivity returns. The timeout
 * therefore means "this did not complete in time", not "this did not happen".
 * Callers must not present it as a definitive failure of the underlying data —
 * see `publishSnap`, which says as much in its error text.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {string} message rejection message when the timeout wins
 * @param {number} [timeoutMs=WRITE_TIMEOUT_MS]
 * @returns {Promise<T>}
 */
async function withTimeout(promise, message, timeoutMs = WRITE_TIMEOUT_MS) {
  let timeoutId;
  const timeout = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * True when a Firestore error indicates the write was refused by the security
 * rules, as opposed to failing for a transient/network reason. Used by
 * `createCircle` to tell "this invite code is taken" apart from "the network is
 * down", which the previous catch-all retry loop conflated.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isPermissionDenied(error) {
  const code = error && typeof error === 'object' ? error.code : undefined;
  return code === 'permission-denied' || code === 'firestore/permission-denied';
}

/**
 * Projects a Firebase Auth user (plus an optional Firestore profile document)
 * into the app's canonical user shape. Every field is always present so the UI
 * never reads `undefined`.
 *
 * @param {import('firebase/auth').User} firebaseUser
 * @param {{ name?: string, email?: string, avatar?: string }} [profile]
 * @returns {{ uid: string, id: string, name: string, email: string, avatar: string }}
 */
function normalizeUser(firebaseUser, profile = {}) {
  const uid = firebaseUser.uid;
  const emailLocalPart = firebaseUser.email ? firebaseUser.email.split('@')[0] : 'User';
  // Generated locally: the previous default pointed at api.dicebear.com with the
  // user's uid as the seed, which sent that uid to a third party on every avatar
  // render and left the avatar broken with no network.
  const defaultAvatar = avatarDataUrl(uid);

  return {
    uid,
    id: uid, // alias retained for components still reading `user.id`
    name: profile.name || firebaseUser.displayName || emailLocalPart,
    email: profile.email || firebaseUser.email || '',
    avatar: profile.avatar || firebaseUser.photoURL || defaultAvatar,
  };
}

/**
 * Best-effort read of the caller's own `users/{uid}` profile document. A
 * missing or unreadable profile is not fatal — auth succeeded, so we fall back
 * to the Firebase Auth fields.
 *
 * @param {string} uid
 * @returns {Promise<Object>} the profile data, or `{}` on any failure
 */
async function readUserProfile(uid) {
  try {
    const snapshot = await getDoc(doc(db, 'users', uid));
    return snapshot.exists() ? snapshot.data() : {};
  } catch (error) {
    console.warn('Failed to read user profile document:', error);
    return {};
  }
}

/**
 * ----------------------------------------------------
 * FCM TOKEN REGISTRATION
 * ----------------------------------------------------
 *
 * The native home screen widget cannot hold a Firestore listener open, so it is
 * woken by an FCM push (design D4). The fan-out Cloud Function (task 27) needs
 * to know which device tokens belong to each circle member; those tokens are
 * recorded on the sender's/receiver's own `users/{uid}` document under an
 * `fcmTokens` array and appended with `arrayUnion`, so re-registering the same
 * token is a no-op and a user with multiple devices accumulates tokens rather
 * than clobbering them (Requirement 16.2).
 *
 * Obtaining a token is runtime-dependent: the browser Web SDK needs
 * `firebase/messaging` support (a service worker plus a VAPID key), which a
 * plain browser tab without the native bridge does not have. Every capture step
 * is therefore guarded and any failure is swallowed with a warning — a device
 * that never registers a token simply relies on the app-foreground and
 * WorkManager backstops (design's error-handling table), and sign-in must never
 * break because messaging is unavailable.
 */

/** Optional Web-push VAPID key; only needed for browser token acquisition. */
const FCM_VAPID_KEY =
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_FIREBASE_VAPID_KEY
    : undefined;

/**
 * Whether the browser foreground-message handler has already been installed.
 *
 * Token capture runs after explicit sign-in AND every restored session. Installing an
 * `onMessage` callback inside that path without a guard would add another listener on
 * each launch/sign-in, making one snap display several identical notifications.
 */
let webForegroundMessageHandlerStarted = false;

/**
 * Set once the browser messaging SDK's IndexedDB has failed. Web token capture
 * is skipped for the rest of the session after that; the native token path is
 * unaffected.
 */
let webMessagingStorageFailed = false;

/**
 * Displays the relay's data-only payload while the web page is in the foreground.
 *
 * Background/closed-page delivery is handled by `public/firebase-messaging-sw.js`.
 * FCM deliberately does not deliver the same message to the service worker while the
 * page is focused; it invokes `onMessage` here instead, so both handlers are required
 * for consistent browser notifications.
 *
 * @param {Object} data FCM data payload
 */
async function showWebNotification(data) {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    typeof navigator === 'undefined' ||
    !navigator.serviceWorker
  ) {
    return;
  }

  const notification = notificationFromPushData(data);
  if (!notification) {
    return;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification(notification.title, notification.options);
  } catch (error) {
    // Courtesy only: a browser notification failure must not affect the live
    // Firestore listener or the snap itself.
    console.warn('Could not display the foreground web notification:', error);
  }
}

/**
 * Handles a relay push that arrived while the page is in the foreground: a note,
 * memory, reaction or unlock push drops the love reads' freshness clocks so the
 * next read sees the new content, then the notification is shown.
 *
 * @param {Object} data FCM data payload
 * @returns {Promise<void>}
 */
export function handleForegroundPush(data) {
  invalidateLoveReadsForPush(data);
  return showWebNotification(data);
}

/** Installs the one foreground listener described above. */
function ensureWebForegroundMessageHandler(messaging, onMessage) {
  if (webForegroundMessageHandlerStarted) {
    return;
  }
  webForegroundMessageHandlerStarted = true;
  onMessage(messaging, (payload) => {
    void handleForegroundPush(payload && payload.data);
  });
}

/**
 * Records a device FCM registration token onto `users/{uid}.fcmTokens`.
 *
 * Idempotent per token thanks to `arrayUnion`. Requires an authenticated
 * session (the Firestore rules also scope `users/{uid}` writes to the owner).
 *
 * @param {string} uid the owner uid (must be the signed-in user)
 * @param {string} token a non-empty FCM registration token
 * @returns {Promise<void>}
 * @throws {Error} when unauthenticated, or when uid/token is missing
 */
export async function registerFcmToken(uid, token) {
  requireAuth();

  if (!uid || typeof uid !== 'string') {
    throw new Error('A uid is required to register an FCM token.');
  }
  if (!token || typeof token !== 'string') {
    throw new Error('A non-empty FCM token is required.');
  }

  await withTimeout(
    updateDoc(doc(db, 'users', uid), {
      fcmTokens: arrayUnion(token),
    }),
    'Registering this device for snap notifications timed out.'
  );
}

/**
 * Attempts to obtain this device's FCM registration token via the Firebase Web
 * SDK, returning `null` when messaging is unsupported or a token cannot be
 * produced. `firebase/messaging` is imported dynamically so a runtime that
 * cannot support it never pulls the module into the critical path.
 *
 * @returns {Promise<string|null>}
 */
async function obtainFcmToken() {
  // 1. PREFERRED: the native registration token, via the widget bridge.
  //
  //    This is the token that actually routes a data message to
  //    `SnapMessagingService` and therefore to the home screen widget. The Web
  //    SDK path below yields a VAPID *web push* token tied to a service worker;
  //    a data message fanned out to that token is delivered to the service
  //    worker, never to a native `FirebaseMessagingService`. Registering only the
  //    web token meant the Cloud Function dutifully sent pushes that the native
  //    widget path could never receive.
  const nativeToken = await getNativeFcmToken();
  if (nativeToken) {
    return nativeToken;
  }

  // 2. FALLBACK: the Web SDK token, for running in a plain browser. Requires
  //    service-worker support and a VAPID key; absent either, there is no token.
  //    Skipped for the rest of the session once messaging's IndexedDB has failed.
  if (webMessagingStorageFailed) {
    return null;
  }
  const { getMessaging, getToken, isSupported, onMessage } = await import('firebase/messaging');

  // `isSupported` can throw synchronously as well as reject.
  const supported = await Promise.resolve()
    .then(() => isSupported())
    .catch(() => false);
  if (!supported) {
    return null;
  }

  const messaging = getMessaging(app);
  const token = await getToken(messaging, FCM_VAPID_KEY ? { vapidKey: FCM_VAPID_KEY } : undefined);
  if (token) {
    ensureWebForegroundMessageHandler(messaging, onMessage);
  }
  return token || null;
}

/**
 * The FCM token this device last registered on its user document, so sign-out
 * can remove exactly this device's token without another bridge round trip.
 * @type {string|null}
 */
let registeredFcmToken = null;

/**
 * Upper bound on the sign-out cleanup that runs before the Firebase session
 * ends. A slow or offline token removal never delays sign-out past this.
 */
const SIGN_OUT_CLEANUP_MS = 3000;

/**
 * Removes this device's FCM token from `users/{uid}.fcmTokens`, leaving every
 * other device's token in place. Does nothing when no token is known.
 *
 * @param {string} uid the signed-in user's uid
 * @returns {Promise<void>}
 */
async function unregisterThisDeviceFcmToken(uid) {
  const token = registeredFcmToken || (await getNativeFcmToken());
  if (!token) {
    return;
  }
  await updateDoc(doc(db, 'users', uid), {
    fcmTokens: arrayRemove(token),
  });
}

/**
 * Best-effort: obtain this device's FCM token and register it on the user
 * document. Called at sign-in/sign-up. Never rejects — any failure (messaging
 * unsupported, no service worker, denied notification permission, write error)
 * is logged and swallowed so it cannot break the auth flow (Requirement 16.2).
 *
 * @param {string} uid the signed-in user's uid
 * @returns {Promise<string|null>} the registered token, or null when unavailable
 */
export async function captureAndRegisterFcmToken(uid) {
  try {
    const token = await obtainFcmToken();
    if (!token) {
      return null;
    }
    await registerFcmToken(uid, token);
    registeredFcmToken = token;
    return token;
  } catch (error) {
    if (isIndexedDbError(error)) {
      // Messaging keeps its token in IndexedDB; once that store fails, retrying on
      // every auth event only repeats the failure. Warn once and stop trying.
      if (!webMessagingStorageFailed) {
        webMessagingStorageFailed = true;
        console.warn('FCM token capture disabled: browser storage is unavailable.', error);
      }
      return null;
    }
    console.warn('FCM token capture skipped:', error);
    return null;
  }
}

/**
 * Starts `captureAndRegisterFcmToken` without awaiting it, so token capture can
 * never delay or reject an auth flow.
 *
 * @param {string} uid the signed-in user's uid
 */
function captureFcmTokenInBackground(uid) {
  captureAndRegisterFcmToken(uid).catch(() => {});
}

/**
 * ----------------------------------------------------
 * AUTHENTICATION SERVICES
 * ----------------------------------------------------
 */

/**
 * Deliverers of every active `subscribeAuthState` subscription. Each one takes
 * `(firebaseUser, profile)` and hands the subscriber the refreshed user.
 * @type {Set<(firebaseUser: import('firebase/auth').User, profile: Object) => void>}
 */
const profileRefreshDeliverers = new Set();

/** Re-delivers `firebaseUser` with `profile` to every active auth subscription. */
function notifyProfileRefreshed(firebaseUser, profile) {
  for (const deliver of [...profileRefreshDeliverers]) deliver(firebaseUser, profile);
}

/**
 * How many `signUp` calls are between creating the account and writing its profile.
 * Auth reports the new session before that write, so a restore that finds no profile
 * then leaves it to `signUp` rather than repairing it with the wrong name.
 */
let signUpsInFlight = 0;

/**
 * Registers a new user with Firebase Auth email/password and creates their
 * `users/{uid}` profile document.
 *
 * The email is passed to Firebase Auth exactly as entered (Requirement 5.4);
 * only the display name — free text — is sanitized. A rejection from Firebase
 * (e.g. `auth/email-already-in-use`) propagates as a rejected promise; no
 * success object is fabricated (Requirement 5.7).
 *
 * @param {string} email raw email, unmodified
 * @param {string} password
 * @param {string} displayName
 * @param {string} [avatarSeed] the seed chosen in the sign-up avatar picker;
 *   defaults to the new uid when omitted
 * @returns {Promise<{ uid, id, name, email, avatar }>}
 */
export async function signUp(email, password, displayName, avatarSeed) {
  signUpsInFlight += 1;
  try {
    return await createAccount(email, password, displayName, avatarSeed);
  } finally {
    signUpsInFlight -= 1;
  }
}

/** `signUp`'s body; `signUp` counts it in `signUpsInFlight`. */
async function createAccount(email, password, displayName, avatarSeed) {
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  const user = credential.user;

  const name = sanitizeInput(displayName) || (user.email ? user.email.split('@')[0] : 'User');
  // Honour the seed the user actually picked. The sign-up form has always shown
  // an avatar preview with a "Randomize" button, but the seed it chose was
  // discarded here in favour of `seed=${user.uid}` — so the avatar you ended up
  // with was never the one you were shown, and Randomize did nothing at all.
  const avatar = avatarDataUrl(
    typeof avatarSeed === 'string' && avatarSeed.trim() !== '' ? avatarSeed : user.uid
  );

  await updateProfile(user, { displayName: name, photoURL: avatar });

  await setDoc(doc(db, 'users', user.uid), {
    uid: user.uid,
    name,
    email: user.email,
    avatar,
    createdAt: serverTimestamp(),
  });

  // Auth fires its listener before the profile writes above land, so active
  // subscriptions are handed the chosen profile once they have.
  notifyProfileRefreshed(user, { name, email: user.email, avatar });

  // Best-effort device-token capture; deliberately not awaited so a missing or
  // unavailable token never delays or breaks sign-up (Requirement 16.2).
  captureFcmTokenInBackground(user.uid);

  return normalizeUser(user, { name, email: user.email, avatar });
}

/**
 * Creates the `users/{uid}` profile document if it is not already there, and returns
 * the profile either way.
 *
 * WHY THIS IS SEPARATE, AND IDEMPOTENT. `signUp` creates the Auth account first and the
 * profile document second, with no rollback — so a failure between the two leaves an
 * account that can sign in but has no profile. That is not hypothetical: it is exactly
 * the state one test account was found in. Google sign-in has the same shape by nature,
 * since a first-time Google user arrives already authenticated and needs a profile
 * created on the spot.
 *
 * Making the write idempotent solves both: every sign-in repairs a missing profile
 * instead of assuming one exists, so the broken state heals itself on next login rather
 * than needing a manual fix.
 *
 * `merge: true` so a repair can never clobber fields (a chosen avatar, say) that this
 * function does not know about.
 *
 * @param {import('firebase/auth').User} user
 * @returns {Promise<{ name: string, email: string, avatar: string }>}
 */
async function ensureUserProfile(user) {
  const { profile, written } = await readOrRepairUserProfile(user);
  await written;
  return profile;
}

/**
 * `ensureUserProfile` without waiting for the repair: resolves once the profile is
 * known, with `written` settling when a repair write lands (or at once when none was
 * needed). A session restore delivers the user on `profile` and waits on `written`
 * only for work that needs the document, so an offline repair never holds the app
 * on its loading screen.
 *
 * @param {import('firebase/auth').User} user
 * @returns {Promise<{ profile: { name: string, email: string, avatar: string }, written: Promise<void> }>}
 */
async function readOrRepairUserProfile(user) {
  const reference = doc(db, 'users', user.uid);

  // `readUserProfile` flattens a missing document to `{}`, which cannot be told apart
  // from a present-but-empty one, so existence is checked directly here.
  const snapshot = await getDoc(reference);
  if (snapshot.exists()) {
    return { profile: snapshot.data(), written: Promise.resolve() };
  }

  const name =
    sanitizeInput(user.displayName) || (user.email ? user.email.split('@')[0] : 'User');
  // Prefer the provider's own picture; fall back to a locally generated identicon so an
  // account with no photo still gets a stable avatar and no third-party request.
  const avatar = user.photoURL || avatarDataUrl(user.uid);

  const profile = {
    uid: user.uid,
    name,
    email: user.email,
    avatar,
    createdAt: serverTimestamp(),
  };
  const written = setDoc(reference, profile, { merge: true });

  return { profile: { name, email: user.email, avatar }, written };
}

let nativeFirebaseAuthentication;

/**
 * The `@capacitor-firebase/authentication` native bridge, created on first use.
 * Native only: there is no web implementation behind this proxy.
 */
function getNativeFirebaseAuthentication() {
  if (!nativeFirebaseAuthentication) {
    nativeFirebaseAuthentication = registerPlugin('FirebaseAuthentication');
  }
  return nativeFirebaseAuthentication;
}

/**
 * Signs in with Google in a browser through Firebase's popup flow.
 *
 * The popup code lives in `./googlePopup`, which uses named imports and is
 * loaded on demand, so only the popup path is bundled and it stays off the
 * initial route's static import graph.
 *
 * @returns {Promise<import('firebase/auth').User>}
 */
async function signInWithGooglePopup() {
  const popup = await import('./googlePopup');
  return popup.signInWithGooglePopup(auth);
}

/**
 * Signs in with Google natively on the packaged app.
 *
 * Google refuses OAuth inside an embedded WebView (`disallowed_useragent`), so the
 * native Google Sign-In flow runs through `@capacitor-firebase/authentication` and
 * returns a Google ID token. That token is then exchanged for a Firebase session by
 * the WEB SDK via `signInWithCredential`.
 *
 * Routing it through the web SDK is deliberate and load bearing. Everything downstream —
 * the ID tokens `notifyPartner` sends to the relay, the token the widget bridge
 * publishes natively, every Firestore read — reads `auth` from `src/firebase.js`. The
 * plugin is configured with `skipNativeAuth: true` for the same reason: letting it
 * establish its own native session would produce a second, independent session that
 * none of that code can see, and the app would behave as though nobody had signed in.
 *
 * The plugin is reached through a bare `registerPlugin` proxy rather than its npm
 * entry point, so the build carries none of the plugin's web implementation (and the
 * `firebase/auth` popup, redirect and phone code it pulls in). Only the native bridge
 * is ever called.
 *
 * @returns {Promise<import('firebase/auth').User>}
 */
async function signInWithGoogleNative() {
  const result = await getNativeFirebaseAuthentication().signInWithGoogle();

  const googleIdToken = result && result.credential && result.credential.idToken;
  if (!googleIdToken) {
    // Reached when the user backs out of the account chooser, and when Google declines
    // to issue a token. Neither is an app fault, so the message stays plain.
    throw new Error('Google sign-in was not completed.');
  }

  const credential = await signInWithCredential(
    auth,
    GoogleAuthProvider.credential(googleIdToken)
  );
  return credential.user;
}

/**
 * Signs in with Google: the native flow on the packaged app, the popup flow in a
 * browser. Either way the profile document is created on first sign-in.
 *
 * @returns {Promise<{ uid, id, name, email, avatar }>}
 */
export async function signInWithGoogle() {
  const user = Capacitor.isNativePlatform()
    ? await signInWithGoogleNative()
    : await signInWithGooglePopup();
  const profile = await ensureUserProfile(user);

  // Best-effort device-token capture, matching the email/password paths.
  captureFcmTokenInBackground(user.uid);

  return normalizeUser(user, profile);
}

/**
 * Signs an existing user in with Firebase Auth email/password.
 *
 * The email is passed to Firebase Auth exactly as entered (Requirement 5.4). A
 * rejection propagates unchanged so the caller can surface the real Firebase
 * reason; no success object is fabricated (Requirement 5.7).
 *
 * @param {string} email raw email, unmodified
 * @param {string} password
 * @returns {Promise<{ uid, id, name, email, avatar }>}
 */
export async function signIn(email, password) {
  const credential = await signInWithEmailAndPassword(auth, email, password);
  const user = credential.user;
  // `ensureUserProfile` rather than a plain read, so an account whose profile write
  // failed during sign-up is repaired on its next sign-in instead of staying broken.
  const profile = await ensureUserProfile(user);

  // Best-effort device-token capture; deliberately not awaited so a missing or
  // unavailable token never delays or breaks sign-in (Requirement 16.2).
  captureFcmTokenInBackground(user.uid);

  return normalizeUser(user, profile);
}

/**
 * Signs the current user out. Removes this device's FCM token from the user
 * document so the partner's snaps stop being pushed here, revokes the tokens
 * held by the native widget bridge, and clears the widget so the partner's
 * photo does not stay on the home screen.
 *
 * @returns {Promise<void>}
 */
export async function signOutUser() {
  const uid = auth.currentUser?.uid;
  if (uid) {
    // Bounded and best-effort: a slow, offline or failing removal must not
    // block signing out. A queued removal is still applied by the SDK later.
    await withTimeout(
      unregisterThisDeviceFcmToken(uid),
      'Removing this device from snap notifications timed out.',
      SIGN_OUT_CLEANUP_MS
    ).catch((error) => {
      console.warn('FCM token removal on sign-out skipped:', error);
    });
  }

  // Not awaited: a bridge that is absent (plain browser) or unresponsive must
  // not block signing out.
  void clearNativeAuthToken();
  void clearWidgetCache();
  await firebaseSignOut(auth);
  registeredFcmToken = null;
}

/**
 * Keeps the native widget bridge supplied with a current Firebase ID token.
 *
 * WHY THIS EXISTS: the home screen widget's push path reads
 * `snaps/{snapId}.thumbData` through the Firestore REST API from the NATIVE
 * process, which has no Firebase Auth session — the session lives in this
 * WebView. That read needs a bearer token to satisfy the membership-scoped
 * security rules. Nothing ever published one, so every push-triggered fetch was
 * an unauthenticated request that the rules rejected, and the widget never
 * updated from a push.
 *
 * `onIdTokenChanged` fires on sign-in, on sign-out, and on every proactive token
 * refresh the SDK performs while the app is open, so the native side is kept
 * current for as long as the app runs.
 *
 * The session's REFRESH token is published alongside the ID token, and that is what
 * makes the push path work while the app is closed. ID tokens live one hour and only
 * this WebView can mint them, so previously a device idle longer than that could not
 * authenticate the thumbnail read at all: the notification arrived, the fetch was
 * abandoned, and the widget kept showing the previous photo until the app was next
 * opened — which defeated the point of a widget. With the refresh token on hand the
 * native side mints its own ID token (see `SnapMessagingService#exchangeRefreshToken`)
 * and completes the read unattended.
 *
 * REMAINING LIMITATION: a FORCE-STOPPED app receives no data-only FCM messages at all,
 * so nothing here helps that case. It is platform behaviour, not a gap in this path.
 *
 * Safe to call in a plain browser: every bridge call no-ops without a native
 * plugin.
 *
 * @returns {import('firebase/auth').Unsubscribe} stops the sync
 */
export function startNativeAuthTokenSync() {
  return onIdTokenChanged(auth, async (user) => {
    if (!user) {
      void clearNativeAuthToken();
      return;
    }

    try {
      const result = await user.getIdTokenResult();
      const expiresAtMs = Date.parse(result.expirationTime);
      await publishAuthTokenToNative(
        result.token,
        Number.isNaN(expiresAtMs) ? 0 : expiresAtMs,
        // Read off the User rather than the token result: `refreshToken` lives on the
        // user object, and it is re-published on every id-token change so a rotated
        // one replaces its predecessor.
        user.refreshToken
      );
    } catch (error) {
      // A failure here costs the push path only; the foreground sync still works.
      console.warn('Could not publish the ID token to the widget bridge:', error);
    }
  });
}

/**
 * The restored user's profile, recreating a missing document as sign-in does.
 * Never rejects: an unreadable profile falls back to `{}` with no repair, and a
 * failed repair is logged. During a sign-up the profile is left to `signUp`.
 *
 * @param {import('firebase/auth').User} user
 * @returns {Promise<{ profile: Object, written: Promise<void> }>}
 */
async function restoreUserProfile(user) {
  if (signUpsInFlight > 0) {
    return { profile: await readUserProfile(user.uid), written: Promise.resolve() };
  }
  try {
    const { profile, written } = await readOrRepairUserProfile(user);
    return {
      profile,
      written: written.catch((error) => {
        console.warn('Could not recreate the missing user profile document:', error);
      }),
    };
  } catch (error) {
    console.warn('Failed to read user profile document:', error);
    return { profile: {}, written: Promise.resolve() };
  }
}

/**
 * Subscribes to Firebase Auth state changes, delivering the canonical user
 * shape (enriched with the Firestore profile) or `null` when signed out.
 *
 * @param {(user: ({ uid, id, name, email, avatar }) | null) => void} callback
 * @returns {import('firebase/auth').Unsubscribe}
 */
export function subscribeAuthState(callback) {
  // Each auth event, and each profile refresh, takes the next sequence number.
  // A profile read is delivered only if nothing newer arrived while it was in
  // flight and the read user is still the signed-in one.
  let sequence = 0;

  const deliverer = (user, profile) => {
    sequence += 1;
    if (auth.currentUser?.uid === user.uid) {
      callback(normalizeUser(user, profile));
    }
  };
  profileRefreshDeliverers.add(deliverer);

  const unsubscribeAuth = onAuthStateChanged(auth, async (user) => {
    const mine = ++sequence;

    if (!user) {
      callback(null);
      return;
    }

    // Re-register this device's push token on every session restore, not only on
    // an explicit sign-in. Firebase persists the session, so the common path into
    // the app is a restore that never calls `signIn` — which meant a token that
    // rotated while the app was closed (or one that failed to register on first
    // run, e.g. before Play services were ready) was never recorded, and pushes
    // silently stopped. `arrayUnion` makes this idempotent, so repeating it on
    // every launch costs one no-op write at most.
    //
    // A restored session can outlive its `users/{uid}` document (a wiped
    // database), so a missing one is recreated as sign-in would. The token is
    // recorded with `updateDoc`, which needs that document, so capture waits for
    // the repair write; the user is delivered without waiting for it.
    const { profile, written } = await restoreUserProfile(user);
    void written.finally(() => captureFcmTokenInBackground(user.uid));

    if (mine !== sequence || auth.currentUser?.uid !== user.uid) return;
    callback(normalizeUser(user, profile));
  });

  return () => {
    profileRefreshDeliverers.delete(deliverer);
    unsubscribeAuth();
  };
}

/**
 * ----------------------------------------------------
 * CIRCLE SERVICES
 * ----------------------------------------------------
 *
 * A circle pairs the two users via a `memberIds` array and a 6-character
 * uppercase-alphanumeric invite code. The invite code IS the circle document
 * id — see the module header for why this is required under the
 * membership-scoped security rules.
 */

/** Invite codes are 6 uppercase alphanumeric characters. */
const INVITE_CODE_LENGTH = 6;
const INVITE_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const INVITE_CODE_PATTERN = /^[A-Z0-9]{6}$/;

/** Bounded retries when a freshly generated invite code collides. */
const CREATE_CIRCLE_MAX_ATTEMPTS = 5;

/** A circle pairs exactly two people. */
const MAX_CIRCLE_MEMBERS = 2;

/**
 * Generates a random 6-character uppercase-alphanumeric invite code.
 *
 * @returns {string}
 */
function generateInviteCode() {
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
    code += INVITE_CODE_ALPHABET[Math.floor(Math.random() * INVITE_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Converts a Firestore `createdAt` value (Timestamp, epoch ms, or ISO string)
 * to epoch milliseconds for client-side ordering. Missing/unparseable values
 * sort first (treated as epoch 0) so a circle mid-write never jumps ahead of an
 * established one.
 *
 * @param {unknown} value
 * @returns {number}
 */
function createdAtToMillis(value) {
  if (value && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  if (value && typeof value.seconds === 'number') {
    return value.seconds * 1000;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/**
 * Creates a new circle owned by the caller and returns it, including its
 * displayable invite code.
 *
 * A unique invite code is generated and used as the document id. Uniqueness is
 * enforced structurally: if a generated code already names an existing circle,
 * the write is evaluated as an `update` by the rules (not the caller's own
 * append) and is denied, so we retry with a fresh code. After
 * `CREATE_CIRCLE_MAX_ATTEMPTS` failures we surface an error rather than loop.
 *
 * @param {string} name a display name for the circle
 * @param {string} [uid] owner uid; defaults to the current user
 * @returns {Promise<{ id, name, inviteCode, memberIds, createdBy, createdAt }>}
 */
export async function createCircle(name, uid) {
  const current = requireAuth();
  const ownerUid = uid || current.uid;
  const cleanName = sanitizeInput(name) || 'Our Circle';

  let lastError = null;
  for (let attempt = 0; attempt < CREATE_CIRCLE_MAX_ATTEMPTS; attempt += 1) {
    const code = generateInviteCode();
    const circleData = {
      id: code,
      name: cleanName,
      inviteCode: code,
      memberIds: [ownerUid],
      createdBy: ownerUid,
      createdAt: serverTimestamp(),
    };

    try {
      // Fires the `create` rule only when no circle already owns this id; a
      // collision is evaluated as a denied `update`, which we treat as a
      // retryable "code taken".
      await withTimeout(
        setDoc(doc(db, 'circles', code), circleData),
        'Creating your circle is taking longer than expected. Check your connection and try again.'
      );
      return { ...circleData, createdAt: new Date().toISOString() };
    } catch (error) {
      // ONLY a rules denial means "that invite code is already taken" and is
      // worth retrying with a fresh code. Anything else (offline, timeout,
      // unavailable backend) is not a collision, and retrying it four more
      // times just delays the error while reporting the wrong cause — the
      // previous catch-all turned every network failure into the misleading
      // "Could not create a circle with a unique invite code after 5 attempts".
      if (!isPermissionDenied(error)) {
        throw error;
      }
      lastError = error;
    }
  }

  throw new Error(
    `Could not create a circle with a unique invite code after ${CREATE_CIRCLE_MAX_ATTEMPTS} attempts` +
      (lastError ? `: ${lastError.message}` : '.')
  );
}

/**
 * Joins the circle identified by an invite code, appending the caller's uid to
 * its `memberIds`.
 *
 * The join is a rules-checked `update` against the circle whose id equals the
 * (normalized) invite code — the only path available to a not-yet-member under
 * the membership-scoped rules. A malformed code is rejected before any network
 * call; an unknown code (no such document) or a denied update surfaces as a
 * rejected promise, leaving the current view and state untouched
 * (Requirement 15.6).
 *
 * @param {string} code the invite code (case-insensitive)
 * @param {string} [uid] joiner uid; defaults to the current user
 * @returns {Promise<{ id, ...circle }>}
 */
export async function joinCircleByCode(code, uid) {
  const current = requireAuth();
  const joinerUid = uid || current.uid;

  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!INVITE_CODE_PATTERN.test(normalizedCode)) {
    throw new Error('Invalid invite code. Codes are 6 letters or numbers.');
  }

  const circleRef = doc(db, 'circles', normalizedCode);

  try {
    // `arrayUnion` appends the caller's uid, which satisfies the rules'
    // "grows by exactly the caller" constraint, and is a no-op when the caller
    // is already a member (the rules permit that no-op explicitly, so entering
    // your own invite code is now idempotent rather than a denial).
    //
    // No prior read is possible or needed — the rules validate the resulting
    // list server-side, INCLUDING the two-person capacity cap. That cap used to
    // be checked here, after the append had already committed, which meant a
    // non-browser client could simply skip the check and insert itself into any
    // circle whose code it knew. It is now enforced in `firestore.rules`.
    await withTimeout(
      updateDoc(circleRef, { memberIds: arrayUnion(joinerUid) }),
      'Joining the circle is taking longer than expected. Check your connection and try again.'
    );
  } catch (error) {
    // A denial here is most often a full circle or an unknown code; both are
    // indistinguishable from the client, so the message covers each.
    if (isPermissionDenied(error)) {
      throw new Error(
        `Could not join circle "${normalizedCode}". Check the code is correct and that the circle ` +
          `is not already full (a circle holds ${MAX_CIRCLE_MEMBERS} people).`
      );
    }
    throw new Error(`Could not join circle "${normalizedCode}": ${error.message}`);
  }

  // Now a member, we can read the circle back to return it.
  const snapshot = await getDoc(circleRef);
  const data = snapshot.exists() ? snapshot.data() : {};

  return { id: normalizedCode, ...data };
}

/**
 * Removes the signed-in user from a circle they are the only member of, leaving
 * it as an empty tombstone (`memberIds == []`).
 *
 * The rules permit exactly this shrink — `[uid] → []` by that uid — and deny
 * every other removal, so a two-member circle can never be left or split. The
 * caller joins the new circle first, so a failure here never leaves the user
 * without a circle.
 *
 * @param {string} circleId
 * @returns {Promise<void>}
 */
export async function leaveSoleMemberCircle(circleId) {
  const current = requireAuth();
  if (typeof circleId !== 'string' || !circleId) {
    throw new Error('A circle id is required to leave a circle.');
  }

  try {
    await withTimeout(
      updateDoc(doc(db, 'circles', circleId), { memberIds: arrayRemove(current.uid) }),
      'Leaving your previous circle is taking longer than expected. Check your connection and try again.'
    );
  } catch (error) {
    throw new Error(`Could not leave your previous circle: ${error.message}`);
  }
}

/**
 * Subscribes to the circles the given user belongs to, ordered by creation time
 * (earliest first) so the app can operate on the user's first circle
 * (Requirement 15.4). Backed by a Firestore `onSnapshot` listener that
 * re-subscribes after an error (Requirements 1.4, 1.6, 4.1).
 *
 * An unauthenticated call delivers no data and returns a no-op unsubscribe
 * (Requirement 1.5). Ordering is done client-side to avoid requiring a
 * composite index for the `array-contains` + `orderBy` query.
 *
 * @param {string} uid
 * @param {(circles: Array<Object>) => void} callback
 * @returns {() => void} unsubscribe
 */
export function subscribeCircles(uid, callback) {
  const current = auth.currentUser;
  if (!current || !current.uid) {
    // Reject unauthenticated reads: deliver NO circle data, but still deliver an
    // empty list so the caller's "loading" state settles.
    //
    // Previously this returned a no-op unsubscribe without ever invoking the
    // callback. `useCircle` sets `loading = true` before subscribing and clears
    // it only inside the callback, so if the listener could not attach (an auth
    // race, a revoked token) the hook stayed `loading` forever: no circle view,
    // no create-or-join prompt, just a permanent spinner with no error.
    // Delivering `[]` distinguishes "settled with nothing" from "never settled".
    if (typeof callback === 'function') {
      callback([]);
    }
    return () => {};
  }

  const memberUid = uid || current.uid;
  const circlesQuery = query(
    collection(db, 'circles'),
    where('memberIds', 'array-contains', memberUid)
  );

  return resilientSnapshot({
    subscribe: (next, fail) => onSnapshot(circlesQuery, next, fail),
    onData: (snapshot) => {
      const circles = snapshot.docs
        .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
        .sort((a, b) => createdAtToMillis(a.createdAt) - createdAtToMillis(b.createdAt));
      callback(circles);
    },
    onError: (error) => {
      // Log and retain the last delivered data (Requirement 4.8); the listener
      // re-subscribes with backoff, or at once on focus or reconnect.
      console.error('subscribeCircles listener error:', error);
    },
    isActive: () => !!auth.currentUser,
  });
}

/**
 * ----------------------------------------------------
 * SNAP READ / PUBLISH SERVICES
 * ----------------------------------------------------
 * `publishSnap`, `subscribeLatestSnap`, `subscribeSnapHistory`, and
 * `loadFullImage` build on the helpers above (`requireAuth`, the snap model,
 * and the image optimizer). Snaps are split across two documents that share an
 * id: the small hot-path `snaps/{id}` (metadata + thumbnail, listened to in
 * realtime) and the cold-path `snapImages/{id}` (full image, fetched on
 * demand). See the design's data model for why the two are separate.
 */

/** Maximum caption length after sanitization (Requirement 2.3). */
const MAX_CAPTION_LENGTH = 140;

/** Retention never keeps more than SNAP_QUOTA, so no read asks for more. */
export function clampHistoryLimit(limitN) {
  const requested = Number.isFinite(limitN) && limitN > 0 ? Math.floor(limitN) : SNAP_QUOTA;
  return Math.max(1, Math.min(requested, SNAP_QUOTA));
}

/** Time budget for an on-demand full-image load (Requirement 4.5). */
const LOAD_FULL_IMAGE_TIMEOUT_MS = 5000;

/**
 * Firestore's hard per-document limit is 1 MiB (1,048,576 bytes) including field
 * names and overhead. This budget leaves generous headroom for the sibling
 * metadata fields so the check is about catching a mis-sized image, not about
 * squeezing the last byte.
 */
const MAX_IMAGE_FIELD_BYTES = 960 * 1024;

/**
 * Asserts that a base64 data URL will fit in a Firestore document field.
 *
 * The size caps elsewhere are expressed in DECODED image bytes; this measures
 * the actual stored string length (base64 inflates by ~4/3), which is what
 * Firestore counts against the 1 MiB document limit.
 *
 * @param {string} dataUrl
 * @param {string} label human-readable tier name for the error message
 * @throws {Error} when the encoded string would not fit
 */
function assertFitsFirestoreDocument(dataUrl, label) {
  const storedBytes = typeof dataUrl === 'string' ? dataUrl.length : 0;
  if (storedBytes > MAX_IMAGE_FIELD_BYTES) {
    throw new Error(
      `${label} is too large to store: ${storedBytes} encoded bytes > allowed ` +
        `${MAX_IMAGE_FIELD_BYTES} bytes (Firestore documents are capped at 1 MiB).`
    );
  }
}

/**
 * Snapshot read options applied to every snap read.
 *
 * `serverTimestamps: 'estimate'` makes a pending `serverTimestamp()` resolve to
 * the SDK's local estimate instead of `null`. Without it, a snap that has been
 * written locally but not yet acknowledged by the server exposes
 * `createdAt: null`, which drove `resolveCreatedAt` to invent
 * `new Date()` as a fallback — so the sender saw a fabricated timestamp that
 * visibly jumped the moment the real server value arrived.
 *
 * NOTE ON ORDERING: this fixes the timestamp VALUE, not the query ORDER.
 * Firestore sorts a pending server timestamp as null, which places it last under
 * `orderBy('createdAt', 'desc')`, so for the sub-second before the server
 * acknowledges the write the sender's own snap is not yet the "latest" one.
 * Ordering by a client-generated timestamp instead would remove that delay but
 * would make snap order depend on the two devices' clocks agreeing — a
 * permanently mis-ordered history is a worse failure than a sub-second delay, so
 * the server timestamp remains authoritative for ordering.
 */
const SNAPSHOT_OPTIONS = Object.freeze({ serverTimestamps: 'estimate' });

/**
 * `onSnapshot` options for the latest-snap and history listeners. Metadata
 * changes are included so the cache -> server confirmation is observable.
 */
const LISTEN_OPTIONS = Object.freeze({ includeMetadataChanges: true });

/**
 * The listener metadata the snap callbacks pass on, as booleans.
 *
 * @param {{ metadata?: { fromCache?: boolean, hasPendingWrites?: boolean } }} snapshot
 * @returns {{ fromCache: boolean, hasPendingWrites: boolean }}
 */
function snapshotMeta(snapshot) {
  const metadata = snapshot.metadata || {};
  return {
    fromCache: Boolean(metadata.fromCache),
    hasPendingWrites: Boolean(metadata.hasPendingWrites),
  };
}

/**
 * Collapses any unrecognized filter style to `'normal'` so the stored value is
 * always one the UI can render, mirroring `normalizeSnap`.
 *
 * @param {unknown} value
 * @returns {'normal'|'warm'|'vintage'|'mono'}
 */
function normalizeFilter(value) {
  return VALID_FILTER_STYLES.includes(value) ? value : 'normal';
}

/**
 * Publishes a snap: writes exactly one `snaps/{id}` document and exactly one
 * `snapImages/{id}` document that share the same id.
 *
 * The flow (design `publishSnap` pseudocode):
 * 1. Fast client-side guard via `validateDataUrl` — cheap rejection before a
 *    large write. An invalid data URL rejects here.
 * 2. Two-tier compression via `makeSnapPayload`, which itself rejects when an
 *    image cannot be brought within the 64 KB thumb / 300 KB full caps after
 *    maximum compression (Requirement 2.4). The caps are asserted again here as
 *    a defensive post-condition.
 * 3. Write the metadata + thumb doc. The rules verify `senderId == auth.uid`,
 *    so a client cannot forge a sender (Requirement 2.2).
 * 4. Write the cold full-size doc. `circleId` is duplicated onto it so the rule
 *    can check membership without a cross-document `get()`.
 *
 * The caption is sanitized and THEN truncated to 140 characters — the
 * truncation is measured after sanitization (Requirement 2.3) — and is the
 * empty string when the input is null/empty.
 *
 * Failure handling (Requirements 2.5, 2.8): any failure surfaces as a rejected
 * promise with NO fabricated success object. The two writes are not atomic; if
 * the `snaps` write succeeds but the `snapImages` write fails, the orphaned
 * `snaps` doc is deleted before the failure is re-thrown, so a snap is never
 * left without its image document.
 *
 * @param {{ circleId: string, caption?: string, filterStyle?: string, imageDataUrl: string }} input
 * @param {{ uid: string, name?: string }} user the authenticated publisher
 * @returns {Promise<import('./snapModel').Snap>} the published snap
 */
export async function publishSnap(input, user) {
  const current = requireAuth();
  const publisher = user && user.uid ? user : current;
  const circleId = input && typeof input.circleId === 'string' ? input.circleId : '';

  if (!circleId) {
    throw new Error('A circleId is required to publish a snap.');
  }

  // 1. Client-side guard. Rejects an invalid/oversized/wrong-MIME data URL
  //    before any network write (Requirement 2.7).
  const validation = validateDataUrl(input.imageDataUrl);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  // 2. Two-tier compression. `makeSnapPayload` rejects (never resolves) when an
  //    image exceeds its cap after maximum compression (Requirement 2.4), so an
  //    oversized payload never reaches Firestore.
  const payload = await makeSnapPayload(input.imageDataUrl);

  // `estimateBase64Bytes` reports DECODED image bytes, which is what the caps
  // are expressed in. The string actually stored in Firestore is the base64
  // text, roughly 4/3 of that plus the `data:image/jpeg;base64,` prefix — so a
  // 300 KB cap becomes a ~400 KB field. Both tiers stay far below the 1 MiB
  // per-document ceiling, but the stored length is asserted explicitly below so
  // a future cap change cannot silently push a document over the limit.
  const thumbBytes = estimateBase64Bytes(payload.thumb);
  const fullBytes = estimateBase64Bytes(payload.full);
  if (thumbBytes > THUMB_MAX_BYTES) {
    throw new Error(
      `Thumbnail exceeds size cap: ${thumbBytes} bytes > allowed ${THUMB_MAX_BYTES} bytes`
    );
  }
  if (fullBytes > FULL_MAX_BYTES) {
    throw new Error(
      `Full image exceeds size cap: ${fullBytes} bytes > allowed ${FULL_MAX_BYTES} bytes`
    );
  }
  assertFitsFirestoreDocument(payload.thumb, 'Thumbnail');
  assertFitsFirestoreDocument(payload.full, 'Full image');

  // Sanitize the caption, THEN truncate — the 140-char limit is measured after
  // sanitization (Requirement 2.3). `sanitizeInput` returns '' for null/empty.
  const caption = sanitizeInput(input.caption).slice(0, MAX_CAPTION_LENGTH);
  const filterStyle = normalizeFilter(input.filterStyle);
  const senderName = sanitizeInput(publisher.name) || (publisher.email ? publisher.email.split('@')[0] : 'User');

  // Generate a single id shared by both documents.
  const snapRef = doc(collection(db, 'snaps'));
  const snapId = snapRef.id;

  // 3. Metadata + thumb. Rules verify senderId == auth.uid on this write.
  await withTimeout(
    setDoc(snapRef, {
      id: snapId,
      circleId,
      senderId: publisher.uid,
      senderName,
      thumbData: payload.thumb,
      caption,
      filterStyle,
      createdAt: serverTimestamp(),
    }),
    'Sending is taking longer than expected. Check your connection — the snap will finish sending once you are back online.'
  );

  // 4. Cold full-size doc. If this fails, roll back the orphaned snap doc so a
  //    snap is never left without its image document (Requirement 2.8).
  try {
    await withTimeout(
      setDoc(doc(db, 'snapImages', snapId), {
        snapId,
        circleId,
        fullData: payload.full,
      }),
      'Sending the full-size image is taking longer than expected. Check your connection and try again.'
    );
  } catch (imageError) {
    try {
      await deleteDoc(snapRef);
    } catch (cleanupError) {
      // The image write failed AND the rollback failed; surface the original
      // failure but note the orphan could not be removed.
      console.error('Failed to roll back orphaned snap document:', cleanupError);
    }
    throw imageError;
  }

  // Both writes succeeded, so the publish is DONE from the user's perspective.
  //
  // Pruning is a background housekeeping task (Requirement 14.1) and is
  // deliberately NOT awaited. It previously ran inline before this function
  // resolved, which meant every send paid for the prune's query round-trip
  // before the spinner stopped — the user waited on work that has nothing to do
  // with their snap. A prune failure must not fail the publish either
  // (Requirement 14.2): the just-published snap stays intact and any excess
  // self-heals on the next publish, so the rejection is logged and swallowed.
  void pruneCircle(circleId).catch((pruneError) => {
    console.warn(`Snap published, but pruning circle "${circleId}" failed:`, pruneError);
  });
  // Ask the notification relay to push to the partner's devices. The snap is already
  // durably saved, so a relay failure NEVER turns the publish into a rejection —
  // `notifyPartner` always resolves. Unlike pruning, though, this is awaited so the UI
  // can tell the sender whether a device was actually targeted. The previous
  // fire-and-forget call discarded the only evidence of "no registered devices" or an
  // FCM failure and showed the same success toast in every case.
  const notification = await notifyPartner(snapId);

  // Return the canonical Snap plus delivery status. Existing consumers read only the
  // canonical fields; `App.handleSnapSent` reads `notification` to give honest feedback.
  // `serverTimestamp()` is a sentinel that has not resolved yet, so `normalizeSnap`
  // falls back to the local publish time — a valid ISO-8601 string — which the realtime
  // listener soon replaces.
  return {
    ...normalizeSnap(snapId, {
      id: snapId,
      circleId,
      senderId: publisher.uid,
      senderName,
      thumbData: payload.thumb,
      caption,
      filterStyle,
      createdAt: new Date().toISOString(),
    }),
    notification,
  };
}

/**
 * Subscribes to the single most recent snap in a circle, backed by a Firestore
 * `onSnapshot` listener. A newly created snap is delivered to `callback` within
 * a few seconds (Requirement 4.2). After a listener error it re-subscribes with
 * backoff, or at once on focus or reconnect, and resumes delivery
 * (Requirements 1.6, 4.7).
 *
 * The listener is registered with `includeMetadataChanges: true`, so it also
 * fires when only the snapshot metadata changes — in particular when the server
 * confirms data first served from the local cache. Without it a warm reopen
 * delivers the cached snapshot and then stays silent, so `fromServer` never
 * turns true. Metadata changes are not billed reads.
 *
 * The callback is invoked as `(snap, error, meta)`:
 * - On data: `(Snap|null, null, { fromServer, fromCache, hasPendingWrites })` —
 *   `null` when the circle has no snaps yet. `fromCache` is true when the
 *   snapshot was served from the local cache, `fromServer` is its negation, and
 *   `hasPendingWrites` is true while a local write in the result is unconfirmed.
 *   A metadata-only change re-delivers an equal snap; callers dedupe it.
 * - On listener error: `(lastSnap, error)` — the last delivered snap is
 *   retained and re-passed alongside the error, never clobbered with `null`
 *   (Requirement 4.8).
 *
 * Membership is enforced server-side by the security rules, so a user never
 * receives snaps from a circle they do not belong to (Requirement 4.7). An
 * unauthenticated call delivers no data and returns a no-op unsubscribe
 * (Requirement 1.5). Once the returned unsubscribe runs, `callback` is never
 * invoked again (Requirement 4.3).
 *
 * @param {string} circleId
 * @param {(snap: (import('./snapModel').Snap|null), error: (Error|null), meta?: { fromServer: boolean, fromCache: boolean, hasPendingWrites: boolean }) => void} callback
 * @returns {() => void} unsubscribe
 */
export function subscribeLatestSnap(circleId, callback, options = {}) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    if (typeof callback === 'function') {
      callback(null, null);
    }
    return () => {};
  }

  const fromSenderId =
    typeof options.fromSenderId === 'string' && options.fromSenderId !== ''
      ? options.fromSenderId
      : null;

  // When `fromSenderId` is given, watch only that person's snaps.
  //
  // This is what makes the widget show your PARTNER's photo rather than your own:
  // your own snap is not news to you, and having your last selfie sitting on your
  // own home screen is not the point of the app.
  //
  // Deliberately an EQUALITY filter on the partner's uid rather than
  // `where('senderId', '!=', myUid)`. Firestore requires an inequality field to be
  // the FIRST `orderBy`, so a `!=` filter would force `orderBy(senderId)` ahead of
  // `orderBy(createdAt)` and stop returning the most recent snap. A circle holds
  // exactly two people, so "not me" and "is my partner" are the same set — and the
  // equality form keeps `orderBy(createdAt, 'desc')` with `limit(1)`, which is one
  // document read.
  const latestQuery = fromSenderId
    ? query(
        collection(db, 'snaps'),
        where('circleId', '==', circleId),
        where('senderId', '==', fromSenderId),
        orderBy('createdAt', 'desc'),
        limit(1)
      )
    : query(
        collection(db, 'snaps'),
        where('circleId', '==', circleId),
        orderBy('createdAt', 'desc'),
        limit(1)
      );

  let lastSnap = null;

  return resilientSnapshot({
    subscribe: (next, fail) => onSnapshot(latestQuery, LISTEN_OPTIONS, next, fail),
    onData: (snapshot) => {
      const docSnap = snapshot.docs[0];
      lastSnap = docSnap ? fromFirestoreSnap(docSnap.id, docSnap.data(SNAPSHOT_OPTIONS)) : null;
      const meta = snapshotMeta(snapshot);
      callback(lastSnap, null, {
        fromServer: Boolean(snapshot.metadata) && !meta.fromCache,
        ...meta,
      });
    },
    onError: (error) => {
      // Indicate the error but retain the last delivered snap (Requirement 4.8).
      console.error('subscribeLatestSnap listener error:', error);
      callback(lastSnap, error);
    },
    isActive: () => !!auth.currentUser,
  });
}

/**
 * Subscribes to a circle's recent snap history — metadata plus thumbnails only,
 * never the full-size image data (Requirement 4.4). Ordered newest-first and
 * capped at the 50 most recent snaps regardless of the requested `limitN`.
 *
 * The listener is registered with `includeMetadataChanges: true` (see
 * `subscribeLatestSnap`). The callback is invoked as `(snaps, error, meta)`:
 * - On data: `(Snap[], null, { fromCache, hasPendingWrites })`. For a
 *   metadata-only snapshot after the listener's first delivery
 *   (`docChanges()` empty) the previously delivered array is re-passed as the
 *   same reference, so a consumer storing it in state does not re-render.
 * - On listener error: `(lastSnaps, error)` — the last delivered list is
 *   retained and re-passed alongside the error (Requirement 4.8).
 *
 * Full image data lives in `snapImages/{id}` and is fetched on demand via
 * `loadFullImage`; the `Snap.imageUrl` here is the thumbnail. An unauthenticated
 * call delivers no data and returns a no-op unsubscribe (Requirement 1.5).
 *
 * @param {string} circleId
 * @param {number} limitN requested history size; clamped to [1, SNAP_QUOTA]
 * @param {(snaps: import('./snapModel').Snap[], error: (Error|null), meta?: { fromCache: boolean, hasPendingWrites: boolean }) => void} callback
 * @returns {() => void} unsubscribe
 */
export function subscribeSnapHistory(circleId, limitN, callback) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    // Deliver an empty list so the caller's "loading" state settles. Returning a
    // no-op unsubscribe WITHOUT invoking the callback (as this used to) left
    // `SnapGallery` — which clears `loading` only inside the callback — spinning
    // forever whenever the listener could not attach. Same defect as the one
    // fixed in `subscribeCircles`.
    if (typeof callback === 'function') {
      callback([], null);
    }
    return () => {};
  }

  const effectiveLimit = clampHistoryLimit(limitN);

  const historyQuery = query(
    collection(db, 'snaps'),
    where('circleId', '==', circleId),
    orderBy('createdAt', 'desc'),
    limit(effectiveLimit)
  );

  let lastSnaps = [];
  // Whether the CURRENT listener has delivered. Reset on every (re-)subscribe:
  // the first snapshot of a new listener is always mapped, even when its
  // `docChanges()` is empty, so a stale list from before an error is never kept.
  let delivered = false;

  return resilientSnapshot({
    subscribe: (next, fail) => {
      delivered = false;
      return onSnapshot(historyQuery, LISTEN_OPTIONS, next, fail);
    },
    onData: (snapshot) => {
      // `docChanges()` excludes metadata-only changes by default, so an empty
      // list after the first delivery means nothing in the result changed.
      // Re-deliver the SAME array so the Gallery's state setters bail out.
      const metadataOnly =
        delivered && typeof snapshot.docChanges === 'function' && snapshot.docChanges().length === 0;
      if (!metadataOnly) {
        lastSnaps = snapshot.docs.map((docSnap) =>
          fromFirestoreSnap(docSnap.id, docSnap.data(SNAPSHOT_OPTIONS))
        );
      }
      delivered = true;
      callback(lastSnaps, null, snapshotMeta(snapshot));
    },
    onError: (error) => {
      console.error('subscribeSnapHistory listener error:', error);
      callback(lastSnaps, error);
    },
    isActive: () => !!auth.currentUser,
  });
}

/**
 * Reads a circle's recent snaps ONCE, rather than subscribing.
 *
 * WHY THIS EXISTS ALONGSIDE `subscribeSnapHistory`. The surprise experience picks its
 * content once per app open and then shows one thing; it has no use for realtime
 * updates, and a listener would be strictly worse — an open stream for the life of
 * the session, plus the risk of a late snapshot arriving mid-reveal and changing the
 * pool underneath a surprise that has already been chosen.
 *
 * Same shape, ordering, cap, and index as the subscription, so the two cannot drift:
 * newest first, thumbnails only, clamped by `clampHistoryLimit`.
 *
 * Reads the local cache first and only goes to the server when the cache is empty
 * or unavailable.
 *
 * Resolves to `[]` rather than rejecting when unauthenticated or when there is no
 * circle, matching the subscription's "settle the caller's loading state" contract.
 *
 * @param {string} circleId
 * @param {number} [limitN] requested size; clamped to [1, SNAP_QUOTA]
 * @returns {Promise<import('./snapModel').Snap[]>}
 */
export async function fetchRecentSnaps(circleId, limitN) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    return [];
  }

  const effectiveLimit = clampHistoryLimit(limitN);

  const q = query(
    collection(db, 'snaps'),
    where('circleId', '==', circleId),
    orderBy('createdAt', 'desc'),
    limit(effectiveLimit)
  );

  // Cache first: `getDocs` bills every returned document even when the local cache
  // already holds them, and the history listener keeps that cache warm. An empty or
  // failed cache read falls through to the server.
  let cached = null;
  try {
    cached = await getDocsFromCache(q);
  } catch {
    cached = null;
  }

  const snapshot =
    cached && !cached.empty
      ? cached
      : await withTimeout(getDocs(q), 'Loading your memories is taking longer than expected.');

  return snapshot.docs.map((docSnap) =>
    fromFirestoreSnap(docSnap.id, docSnap.data(SNAPSHOT_OPTIONS))
  );
}

/**
 * Deletes a snap and everything attached to it: the metadata document, the
 * full-size image, and any reactions. All three share the snap's id.
 *
 * The metadata document is deleted LAST. It is the one the realtime listeners and
 * the archive query read, so removing it last means a snap is never visible in a
 * state where its image or reactions have already gone.
 *
 * AUTHORIZATION NOTE: the security rules permit any circle MEMBER to delete,
 * because retention pruning runs on the publisher's device and has to remove old
 * snaps regardless of who sent them. "Only the sender may delete" is therefore
 * enforced in the UI, which shows the control only on your own snaps — it is an
 * affordance, not a security boundary. Once image bytes move to Cloudflare R2 and
 * pruning is retired (design decisions D6/D7), the delete rule can be tightened to
 * `resource.data.senderId == request.auth.uid` and the two will agree.
 *
 * @param {string} snapId
 * @returns {Promise<void>}
 */
export async function deleteSnap(snapId) {
  requireAuth();

  if (!snapId || typeof snapId !== 'string') {
    throw new Error('A snapId is required to delete a snap.');
  }

  // Reactions and the image are best-effort: a snap with no reactions has no
  // reactions document at all, and a missing document deletes as a permitted
  // no-op. Neither should block removing the snap itself.
  await Promise.all([
    deleteDoc(doc(db, 'snapReactions', snapId)).catch((error) => {
      console.warn(`Could not delete snapReactions/${snapId}:`, error);
    }),
    deleteDoc(doc(db, 'snapImages', snapId)).catch((error) => {
      console.warn(`Could not delete snapImages/${snapId}:`, error);
    }),
  ]);

  await withTimeout(
    deleteDoc(doc(db, 'snaps', snapId)),
    'Deleting the photo is taking longer than expected. Check your connection and try again.'
  );
}

/**
 * ----------------------------------------------------
 * SNAP REACTIONS
 * ----------------------------------------------------
 *
 * A reaction is an emoji one partner leaves on the other's snap. Reactions live in
 * `snapReactions/{snapId}` — a document sharing the snap's id, holding a
 * `reactions` map of `uid -> emoji`.
 *
 * WHY A SEPARATE DOCUMENT: `snaps` is immutable by security rule
 * (`allow update: if false`), which is what guarantees a published snap cannot be
 * altered after the fact. Reactions arrive later and from the other person, so
 * they cannot be a field on the snap.
 *
 * WHY A MAP KEYED BY UID: each person has exactly one reaction per snap, so
 * reacting again replaces rather than appends, and the security rules can enforce
 * "you may only touch your own key" with a single map diff.
 */

/** The emoji a reaction may be. Anything else is rejected before any write. */
export const REACTION_EMOJIS = Object.freeze(['❤️', '🔥', '😍', '😂', '😮', '👍']);

/**
 * Sets (or replaces) the caller's reaction on a snap.
 *
 * Uses `setDoc` with `merge: true`, which creates the document on the first
 * reaction and deep-merges the `reactions` map thereafter — so the partner's
 * reaction is never clobbered. `snapId`/`circleId` are re-sent unchanged, which
 * the rules' `diff()` correctly reports as unaffected.
 *
 * @param {string} snapId
 * @param {string} circleId the snap's circle, needed for the membership check
 * @param {string} emoji one of `REACTION_EMOJIS`
 * @returns {Promise<void>}
 */
export async function setSnapReaction(snapId, circleId, emoji) {
  const current = requireAuth();

  if (!snapId || typeof snapId !== 'string') {
    throw new Error('A snapId is required to react to a snap.');
  }
  if (!circleId || typeof circleId !== 'string') {
    throw new Error('A circleId is required to react to a snap.');
  }
  if (!REACTION_EMOJIS.includes(emoji)) {
    throw new Error(`Unsupported reaction: ${String(emoji)}`);
  }

  await withTimeout(
    setDoc(
      doc(db, 'snapReactions', snapId),
      { snapId, circleId, reactions: { [current.uid]: emoji } },
      { merge: true }
    ),
    'Saving your reaction is taking longer than expected. Check your connection.'
  );
}

/**
 * Removes the caller's reaction from a snap, leaving the partner's intact.
 *
 * @param {string} snapId
 * @returns {Promise<void>}
 */
export async function clearSnapReaction(snapId) {
  const current = requireAuth();

  if (!snapId || typeof snapId !== 'string') {
    throw new Error('A snapId is required to remove a reaction.');
  }

  await withTimeout(
    updateDoc(doc(db, 'snapReactions', snapId), {
      [`reactions.${current.uid}`]: deleteField(),
    }),
    'Removing your reaction is taking longer than expected. Check your connection.'
  );
}

/**
 * Subscribes to the reactions on a snap, in realtime.
 *
 * The callback receives a plain `{ uid: emoji }` map — `{}` when the snap has no
 * reactions yet, which is also what an unauthenticated or unattachable listener
 * delivers so a consumer's loading state always settles.
 *
 * Registered with `includeMetadataChanges` so a write acknowledged by the server
 * re-delivers with `meta.hasPendingWrites` false; `meta.fromCache` and
 * `meta.hasPendingWrites` together tell a caller when a value is server-confirmed.
 *
 * @param {string} snapId
 * @param {(reactions: Record<string, string>, error: (Error|null), meta?: { fromCache: boolean, hasPendingWrites: boolean }) => void} callback
 * @returns {() => void} unsubscribe
 */
export function subscribeSnapReactions(snapId, callback) {
  const current = auth.currentUser;
  if (!current || !current.uid || !snapId) {
    if (typeof callback === 'function') {
      callback({}, null);
    }
    return () => {};
  }

  let lastReactions = {};

  return onSnapshot(
    doc(db, 'snapReactions', snapId),
    { includeMetadataChanges: true },
    (docSnap) => {
      const data = docSnap.exists() ? docSnap.data() : null;
      const reactions =
        data && data.reactions && typeof data.reactions === 'object' ? data.reactions : {};
      lastReactions = reactions;
      callback(reactions, null, snapshotMeta(docSnap));
    },
    (error) => {
      // Retain the last delivered set alongside the error, as the snap listeners do.
      console.error('subscribeSnapReactions listener error:', error);
      callback(lastReactions, error);
    }
  );
}

/**
 * Subscribes to the reactions on EVERY snap in a circle, in realtime.
 *
 * The callback receives a `{ snapId: { uid: emoji } }` map — `{}` when nothing in
 * the circle has been reacted to, which is also what an unauthenticated or
 * unattachable listener delivers so a consumer's loading state always settles.
 *
 * WHY THIS EXISTS ALONGSIDE `subscribeSnapReactions`: the archive grid shows up to
 * 50 snaps and wants a reaction badge on each. Reusing the single-snap subscription
 * would mean 50 concurrent document listeners, each a separate stream and each
 * paying its own security-rule `get()` on the circle document. This is one query
 * instead. `snapReactions` documents carry `circleId` precisely so they can be
 * filtered this way, and a lone equality filter needs no composite index.
 *
 * Documents with an empty `reactions` map are omitted, so a consumer can treat
 * "absent from the map" and "nobody reacted" as the same thing. That matters
 * because `clearSnapReaction` deletes the caller's key rather than the document, so
 * an un-reacted snap can still have a `snapReactions` document lying around.
 *
 * @param {string} circleId
 * @param {(bySnapId: Record<string, Record<string, string>>, error: (Error|null)) => void} callback
 * @returns {() => void} unsubscribe
 */
export function subscribeCircleReactions(circleId, callback) {
  const current = auth.currentUser;
  if (!current || !current.uid || !circleId) {
    if (typeof callback === 'function') {
      callback({}, null);
    }
    return () => {};
  }

  let lastBySnapId = {};

  return onSnapshot(
    query(collection(db, 'snapReactions'), where('circleId', '==', circleId)),
    (querySnap) => {
      const bySnapId = {};
      querySnap.forEach((docSnap) => {
        const data = docSnap.data();
        const reactions =
          data && data.reactions && typeof data.reactions === 'object' ? data.reactions : {};
        // Drop the emptied-out documents left behind by `clearSnapReaction`.
        const present = Object.entries(reactions).filter(
          ([, emoji]) => typeof emoji === 'string' && emoji !== ''
        );
        if (present.length > 0) {
          bySnapId[docSnap.id] = Object.fromEntries(present);
        }
      });
      lastBySnapId = bySnapId;
      callback(bySnapId, null);
    },
    (error) => {
      // Retain the last delivered set alongside the error, as the snap listeners do.
      console.error('subscribeCircleReactions listener error:', error);
      callback(lastBySnapId, error);
    }
  );
}

/**
 * Loads a snap's full-size image on demand, resolving or rejecting within 5
 * seconds (Requirement 4.5).
 *
 * Reads `snapImages/{snapId}.fullData`. IF that document is missing (e.g. a
 * crash between the two `publishSnap` writes left a snap without its image),
 * falls back to the thumbnail from `snaps/{snapId}.thumbData` and completes
 * without raising an error (Requirement 4.6). Returns `''` only when neither the
 * full image nor a thumbnail exists.
 *
 * @param {string} snapId
 * @returns {Promise<string>} a base64 data URL (full image, or thumb fallback)
 */
export async function loadFullImage(snapId) {
  requireAuth();
  if (!snapId || typeof snapId !== 'string') {
    throw new Error('A snapId is required to load a full image.');
  }

  const read = async () => {
    // The full-image read is best-effort: a missing document is the documented
    // fallback case (Requirement 4.6), and a *denied* read is treated the same
    // way rather than aborting. Defense in depth — the security rules permit
    // reading a non-existent document precisely so this path returns an empty
    // snapshot, but if that ever regresses the thumbnail fallback still works
    // instead of the detail view failing outright.
    let imageSnapshot = null;
    try {
      imageSnapshot = await getDoc(doc(db, 'snapImages', snapId));
    } catch (error) {
      console.warn(`Could not read snapImages/${snapId}; falling back to the thumbnail:`, error);
    }

    if (imageSnapshot && imageSnapshot.exists()) {
      const fullData = imageSnapshot.data().fullData;
      if (typeof fullData === 'string' && fullData !== '') {
        return fullData;
      }
    }

    // Fall back to the thumbnail when the full-image doc is missing/empty.
    const snapSnapshot = await getDoc(doc(db, 'snaps', snapId));
    if (snapSnapshot.exists()) {
      const thumbData = snapSnapshot.data().thumbData;
      if (typeof thumbData === 'string') {
        return thumbData;
      }
    }

    return '';
  };

  // Bound the read so a stalled network settles the promise within 5 seconds.
  let timeoutId;
  const timeout = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error('Timed out loading full image after 5 seconds.')),
      LOAD_FULL_IMAGE_TIMEOUT_MS
    );
  });

  try {
    return await Promise.race([read(), timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}
