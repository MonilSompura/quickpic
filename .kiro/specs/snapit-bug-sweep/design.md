# SnapIt Bug Sweep Bugfix Design

## Overview

This design fixes the 15 defects in `bugfix.md`: the privacy leaks H1 and H2, the medium defects M1–M7, the low defects L1–L5, and the optimization O1. Each fix is the smallest change that makes its clause 2.x true without moving any clause 3.x. Outside these defects, behavior is ported exactly.

The fixes fall into five areas:

- **Sign-out and session (H1, H2, M5, L2).** Sign-out removes this device's FCM token, clears the widget cache and repaints the widget, and invalidates any native token exchange or push commit that is still in flight. The native push path does nothing for a device that holds no credential. Auth-state delivery throws away stale profile reads, and it re-delivers the user once the sign-up profile writes finish.
- **Widget cache (H2, M3, M4, L1).** The native store rejects older snaps, can clear itself, and reports what it holds, so the JS side checks native state instead of trusting its own marker. The thumbnail fetch runs under one overall deadline and disconnects on timeout. A different snap alerts again.
- **Realtime listeners (M2, L5).** One shared helper re-subscribes the latest-snap, snap-history and circles listeners with capped backoff, and also on focus or reconnect. Circle loading is derived from whether the first snapshot for the current uid has arrived.
- **Firestore data and rules (M6, M7, L3, O1).** Notes and memories are queried server-side with ordering and a limit, backed by composite indexes. The composer gets its own author-only notes query, caches per session, and loads snaps lazily. The rules let a sole member leave their circle and require reaction and image docs to match their snap's circle.
- **Platform and relay (M1, L4).** Backup and device transfer are turned off. The Worker stops treating `INVALID_ARGUMENT` as a dead token.

## Glossary

- **Bug_Condition (C)**: The union of the 15 per-defect conditions, `C_H1 … C_O1`, formalized in `isBugCondition` below. An input is buggy when any one of them holds.
- **Property (P)**: The correct outcome for a buggy input, given per defect in `expectedBehavior` and in Properties 1–15.
- **Preservation**: Behavior for inputs where `C` is false. It must be identical before and after the fix (clauses 3.1–3.17, Properties 16–22).
- **F / F'**: The current code and the fixed code.
- **Credential**: A non-empty `firebase_id_token` or `firebase_refresh_token` in the widget prefs store `snapit_widget_prefs`.
- **Auth generation**: A new `long` in the widget prefs (`auth_generation`). It goes up by one on every `clearAuthToken`. In-flight native work captures it at the start and abandons its result if the value has changed.
- **Persisted snap**: The snap described by `last_snap_id`, `created_at_ms`, `reactions`, … in `snapit_widget_prefs`, together with `files/widget_snap.jpg`.
- **Server-confirmed**: A Firestore snapshot whose `metadata.fromCache === false`.
- **Sole-member circle**: A circle whose `memberIds == [uid]`.
- **Tombstone circle**: A circle whose `memberIds == []`, left behind when its sole member leaves. Nobody can read it, join it or re-create it.
- `handleSnapPayload`: Push entry point in `SnapMessagingService.java`.
- `commitSnap`: The single cache writer in `WidgetCacheStore.java`.
- `syncWidgetCache`: The JS foreground backstop in `src/utils/widgetCache.js`.
- `subscribeAuthState` / `signUp` / `signOutUser`: Auth functions in `src/utils/firebaseService.js`.
- `resilientSnapshot`: A new helper in `src/utils/resilientSnapshot.js` that wraps `onSnapshot` with re-subscription.

## Bug Details

### Bug Condition

All 15 defects were re-read against the current source. Each sub-condition names the exact code path that causes it.

**Formal Specification:**
```
FUNCTION isBugCondition(X)
  INPUT: X, a tagged event { kind, ... } observed by the app, native side, rules or Worker
  OUTPUT: boolean

  RETURN C_H1(X) OR C_H2(X) OR C_M1(X) OR C_M2(X) OR C_M3(X) OR C_M4(X) OR C_M5(X)
      OR C_M6(X) OR C_M7(X) OR C_L1(X) OR C_L2(X) OR C_L3(X) OR C_L4(X) OR C_L5(X) OR C_O1(X)
END FUNCTION

// H1 — signOutUser never touches users/{uid}.fcmTokens; handleSnapPayload notifies unconditionally
C_H1(X) = (X.kind = 'signOut' AND X.deviceToken IN users[X.uid].fcmTokens)
       OR (X.kind = 'push' AND X.snapId != persistedSnapId
           AND prefs.idToken = '' AND prefs.refreshToken = '')

// H2 — nothing clears the native cache; useWidgetSync only syncs a truthy snap
C_H2(X) = (X.kind = 'signOut' AND nativeCache.snapId != '')
       OR (X.kind = 'latestSnapDelivered' AND X.snap = null AND X.fromServer
           AND X.signedIn AND nativeCache.snapId != '')

// M1 — android:allowBackup="true" with no backup or data-extraction rules
C_M1(X) = X.kind IN {'autoBackup', 'deviceTransfer'}

// M2 — onSnapshot ends on error and is never re-created
C_M2(X) = X.kind = 'listenerError' AND X.listener IN {'latestSnap', 'snapHistory', 'circles'}

// M3 — commitSnap has no age check; syncWidgetCache skips on lastSyncedKey alone
C_M3(X) = (X.kind = 'cacheCommit' AND X.snapId != persisted.snapId
           AND X.createdAtMs > 0 AND persisted.createdAtMs > 0
           AND X.createdAtMs < persisted.createdAtMs AND NOT X.replaceNewer)
       OR (X.kind = 'foregroundSync' AND jsMarker = key(X.snap, X.reactions)
           AND (nativeCache.snapId, nativeCache.reactions) != (X.snap.id, X.reactions))

// M4 — per-attempt 10 s timeout x3 plus backoff; future.cancel does not stop a blocked socket
C_M4(X) = X.kind = 'push' AND X.fetchStallsMs > PUSH_FETCH_DEADLINE_MS

// M5 — onAuthStateChanged fires before updateProfile/setDoc; no staleness guard after await
C_M5(X) = (X.kind = 'signUp')
       OR (X.kind = 'authCallback' AND X.profileReadResolvesAfter(newerAuthEvent))

// M6 — getDocs(where circleId ==) with no orderBy/limit, then slice(0, 60) in doc-id order
C_M6(X) = X.kind IN {'fetchLoveNotes', 'fetchMemories'} AND count(X.circleId) > 0

// M7 — CircleManager hides join when circle != null; rules forbid shrinking memberIds or delete
C_M7(X) = X.kind = 'joinByCode' AND currentCircle(X.uid).memberIds = [X.uid]
          AND X.code != currentCircle(X.uid).id AND target(X.code).memberIds.size() = 1

// L1 — fixed id 1001 + setOnlyAlertOnce(true) for every post
C_L1(X) = X.kind = 'push' AND notificationShowingFor(S) AND X.snapId != S

// L2 — exchangeRefreshToken persists tokens after the response with no recheck
C_L2(X) = X.kind = 'tokenExchangeCompletes' AND clearAuthToken ran after the exchange started

// L3 — create rules check membership of request circleId only
C_L3(X) = X.kind = 'create' AND X.collection IN {'snapReactions', 'snapImages'}
          AND isCircleMember(X.circleId) AND X.circleId != snaps[X.sid].circleId

// L4 — UNREGISTERED_ERRORS contains INVALID_ARGUMENT
C_L4(X) = X.kind = 'fcmSendFailed' AND X.status = 400 AND X.errorCode = 'INVALID_ARGUMENT'

// L5 — useState(Boolean(user)) is false at cold start; setLoading(true) lands one render late
C_L5(X) = X.kind = 'render' AND X.uid != null AND NOT firstCirclesSnapshotArrivedFor(X.uid)

// O1 — reload() always runs three reads, including fetchRecentSnaps(circleId, 24)
C_O1(X) = X.kind = 'composerMount'
       OR (X.kind = 'composerLoadNotes' AND exists partner-authored note in X.circleId)
```

### Examples

- **H1:** Partner A signs out on phone P1. Partner B sends a snap. The Worker still sends to P1's token, and P1 shows "B sent you a photo — <caption>". Expected: P1's token is gone from `fcmTokens`, and if a push still lands, P1 posts nothing.
- **H2:** Partner A signs out. The home-screen widget keeps showing B's last photo and caption. Expected: the widget shows its empty state. In a second case, B deletes their only snap. Today A's widget keeps the deleted photo. Expected: it is cleared.
- **M1:** A user moves to a new phone with device transfer. `snapit_widget_prefs.xml`, which holds the refresh token, and `widget_snap.jpg` are copied over. Expected: neither is copied, and neither is the WebView auth store.
- **M2:** The latest-snap listener gets `resource-exhausted`. The feed freezes until a cold start, and the banner says "this will reconnect on its own". Expected: it re-subscribes after 1 s, 2 s, 4 s … up to 60 s, or right away on focus or `online`, and the banner text describes the retry.
- **M3:** The native cache holds snap S2 (created 10:05). A late push for S1 (created 10:00) arrives and replaces S2. Expected: the commit is rejected. In a second case, JS synced S2, then a push replaced it with S3, then S3 was rolled back. JS skips the repair because `lastSyncedKey` still equals S2. Expected: JS asks native what it holds and writes S2.
- **M4:** The Firestore socket stalls. `onMessageReceived` blocks for about 31.5 s, and the worker thread stays parked on `read()`. Expected: it returns within `PUSH_FETCH_DEADLINE_MS` and the connection is disconnected.
- **M5:** A user signs up as "Ana". The header shows "ana.smith" and a default avatar, and snaps carry `senderName: "ana.smith"`. Expected: the header shows "Ana" and the chosen avatar. In a second case, the user signs out while `readUserProfile` is pending. Today the app shows signed-out, then signed-in again. Expected: it stays signed out.
- **M6:** A circle has 80 notes. Today an arbitrary 60 are returned by doc id, so the newest note may be missing. Expected: the newest 60 by `createdAt`.
- **M7:** A creates circle X and B creates circle Y. Neither can join the other: the join form is hidden and the rules deny shrinking or deleting a circle. Expected: A can enter Y's code. A joins Y, then leaves X, and X becomes a tombstone.
- **L1:** A notification for S1 is showing and S2 arrives. Today the notification text updates with no sound or heads-up. Expected: it alerts again and still replaces S1's notification.
- **L2:** Sign-out clears tokens while an exchange is in flight. The exchange then writes a new ID token and refresh token. Expected: nothing is written.
- **L3:** A member of circles X and Y creates `snapReactions/{sid}` with `circleId: Y` for a snap in X. Today the write is accepted. Expected: it is denied.
- **L4:** A payload regression makes FCM return 400 `INVALID_ARGUMENT` for every token, and all tokens get pruned. Expected: the tokens are kept.
- **L5:** On cold start with a restored session, one render shows the create-or-join prompt and loads the CircleManager chunk. Expected: a loading state until the first circles snapshot arrives.
- **O1:** Each time the Circle tab mounts, it re-reads every note body (including the partner's), every memory, and 24 thumbnails (about 2 MB). Expected: own notes only, cached for the session, and no snap reads until the Memory tab opens.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- **Push path:** A signed-in device with a credential posts the notification before the fetch, then fetches, commits atomically and repaints (3.1). A re-delivered or retried snapId makes no write and updates in place without alerting (3.2). Atomic commit, backup rollback, snapId idempotence and reactions-only updates are unchanged (3.5). A foreground sync of the snap and reactions native already holds rewrites no image and never throws (3.6). No credential, HTTP 401/403, and refresh-token minting all behave as today (3.8). The channel, its importance, replace-not-stack and open-existing-task are unchanged (3.16).
- **Session:** Token registration is idempotent on sign-in, sign-up and restore. Other devices' tokens are untouched (3.3). Sign-out still clears native tokens and ends the session when the bridge is absent, slow or failing. Every bridge call is still a no-op in a browser (3.4). Sign-in repairs a missing profile, delivers the canonical user shape, and honors the sign-up avatar seed (3.9).
- **Listeners:** The last data is re-passed on error. Nothing is delivered after unsubscribe. An unauthenticated call delivers an empty result or null (3.7). Circle loading settles to false when signed out or when the first snapshot is empty. The earliest-created circle is selected (3.14).
- **Rules:** Circle create stays creator-only, with the two-person cap, idempotent re-join and caller-only append. A two-member circle can never shrink and can never be deleted (3.11). Every other rule is unchanged (3.12).
- **Worker:** Data-only, high-priority sends. Tokens are kept on transient and network errors. Tokens are pruned on 404, `UNREGISTERED`, `NOT_FOUND` and `SENDER_ID_MISMATCH`. No token appears in diagnostics (3.13).
- **Love content:** `useSurprise` still gets the partner's notes and memories, attaches bodies only where readable, never requests a locked body early, and sorts newest first (3.10). The composer still lists and cancels own notes, lists and deletes memories, offers snaps once the picker opens, and shows updated lists after a write (3.15).
- **App lifecycle:** Install, update, launch, sign-in, widget sync and push all work as before. Only the backup contents change (3.17).

**Scope:**
All inputs where `isBugCondition` is false must be unaffected. That includes:
- Pushes on a signed-in device for a newer snap, or a snap with unknown `createdAtMs`
- Foreground syncs where native already holds the same snap and reactions
- Listeners that never error, and the reaction listeners (`subscribeSnapReactions`, `subscribeCircleReactions`), which are out of scope
- Sign-in, restore and Google sign-in flows (only sign-up gets the refresh)
- Circle create and join when the caller has no circle, plus all two-member circle operations
- Snaps, reactions (other than the create circle-match), notes, bodies and memories rules
- FCM 404, `UNREGISTERED`, `NOT_FOUND`, `SENDER_ID_MISMATCH`, 5xx and network errors

## Hypothesized Root Cause

Every cause below was confirmed by reading the current source. The tests in the exploratory phase are there to pin each one down before the fix.

1. **H1:** `signOutUser` (`firebaseService.js`) calls only `clearNativeAuthToken` and `firebaseSignOut`. Nothing ever runs `arrayRemove` on the token. `handleSnapPayload` calls `SnapNotifier.notifyNewSnap` straight after the idempotence check, without looking at prefs.
2. **H2:** No code path deletes `widget_snap.jpg` or the snap keys, and `WidgetCachePlugin` has no clear method. `useWidgetSync` runs `if (snap && …)`, and `syncWidgetCache(null)` returns `'no-snap'` and does nothing.
3. **M1:** `AndroidManifest.xml` has `android:allowBackup="true"` and no `fullBackupContent` or `dataExtractionRules`. With targetSdk 36, device transfer copies all app data, including the WebView's IndexedDB, which holds the Firebase JS session.
4. **M2:** `subscribeLatestSnap`, `subscribeSnapHistory` and `subscribeCircles` each pass their error handler straight to `onSnapshot`. A Firestore listener is terminated after it reports an error. The SDK reconnects only *transient* stream drops, not terminal errors. `subscribeCircles` only logs. The `App.jsx` banner text is hard-coded.
5. **M3:** In `WidgetCacheStore.commitSnap`, any different snapId goes to `writeAtomically`, with no comparison against `created_at_ms`. In `syncWidgetCache`, `cacheKeyFor(entry) === lastSyncedKey` returns `'unchanged'` before it ever reaches the bridge.
6. **M4:** `fetchWithRetries` runs 3 attempts × `FETCH_TIMEOUT_MS` (10 s), plus 0.5 s and 1 s of backoff. `fetchOnce` cancels the `Future` and shuts the executor down, which only interrupts. `HttpURLConnection` I/O ignores interrupts, so the thread stays blocked until the socket's own 10 s timeout.
7. **M5:** `createUserWithEmailAndPassword` triggers `onAuthStateChanged` before `updateProfile`/`setDoc`. `subscribeAuthState` reads `{}`, falls back to the email local-part, and never re-delivers. The callback has no sequence or uid check after `await readUserProfile`.
8. **M6:** `fetchLoveNotes` and `fetchMemories` use `getDocs(query(collection, where('circleId','==',id)))` with no `orderBy` or `limit`, then `slice(0, FETCH_LIMIT)`. The only composite indexes are on `snaps`.
9. **M7:** `CircleManager` renders the join form only when `circle` is null. The rules allow `update` only for a no-op or for "append the caller", and `delete: if false`. So a sole member can neither leave nor join elsewhere through the UI.
10. **L1:** `SnapNotifier` always posts with `NOTIFICATION_ID = 1001` and `setOnlyAlertOnce(true)`. Android suppresses the alert whenever that id is already showing, whatever the snap.
11. **L2:** `exchangeRefreshToken` writes `KEY_ID_TOKEN` and `KEY_REFRESH_TOKEN` after the network round trip, with no check that a clear happened in between. In the same way, a push that is mid-fetch can commit a snap after the sign-out clear.
12. **L3:** The `snapReactions` and `snapImages` create rules check only `isCircleMember(request.resource.data.circleId)`.
13. **L4:** `UNREGISTERED_ERRORS` in `worker/src/fcm.js` includes `'INVALID_ARGUMENT'`, which FCM also returns for malformed payloads.
14. **L5:** `useCircle` uses `useState(Boolean(user))`. At cold start `user` is null, so `loading` is false. When the user arrives, `setLoading(true)` runs inside an effect, so the first render with a uid has `loading=false` and `circles=[]`, which makes `needsCircle` true.
15. **O1:** `LoveComposer.reload` runs `fetchLoveNotes` (all notes plus readable bodies, including the partner's), `fetchMemories` and `fetchRecentSnaps(circleId, 24)` in a `useEffect` on every mount. It then filters out the partner's notes on the client. Nothing is cached.

## Correctness Properties

Property 1: Bug Condition - Signed-out devices stop receiving pushes (H1)

_For any_ sign-out where this device's registered token T is in `users/{uid}.fcmTokens`, the fixed `signOutUser` SHALL remove exactly T, and no other token, before `firebaseSignOut` runs. A remove that fails or times out SHALL NOT delay sign-out past `SIGN_OUT_CLEANUP_MS`. _For any_ push for a non-persisted snap on a device with an empty ID token and an empty refresh token, the fixed `handleSnapPayload` SHALL post no notification, call the fetcher zero times, and leave the cache byte-for-byte unchanged.

**Validates: Requirements 2.1, 2.2**

Property 2: Bug Condition - Widget is cleared on sign-out and on a null partner snap (H2)

_For any_ sign-out, the fixed system SHALL delete `widget_snap.jpg` (plus any `.tmp`/`.bak`), remove the snap keys from `snapit_widget_prefs`, reset the JS sync marker, and repaint every widget in its empty state. _For any_ server-confirmed latest-snap delivery of `null` for a signed-in user, the fixed `useWidgetSync` SHALL do the same clear. It SHALL NOT clear on a cache-sourced `null` or before the first delivery.

**Validates: Requirements 2.3, 2.4**

Property 3: Bug Condition - Credentials and widget image are not backed up (M1)

_For any_ Auto Backup or device-to-device transfer, the fixed manifest SHALL exclude every app data domain, including `snapit_widget_prefs.xml`, `files/widget_snap.jpg` and the WebView storage.

**Validates: Requirements 2.5**

Property 4: Bug Condition - Realtime listeners recover (M2)

_For any_ sequence of data and error events on the latest-snap, snap-history or circles listener, the fixed `resilientSnapshot` SHALL re-subscribe after each error with a delay of `min(BASE·2^(n-1), MAX)`, which resets to `BASE` after a successful delivery. It SHALL re-subscribe at once on `focus` or `online` while errored, and SHALL re-pass the last delivered data with every error. The latest-snap banner text SHALL describe a retry and SHALL clear on the next data delivery.

**Validates: Requirements 2.6, 2.7**

Property 5: Bug Condition - Older snaps never replace newer ones, and JS repairs from native truth (M3)

_For any_ commit of a different snapId with `0 < createdAtMs < persisted.createdAtMs` and `replaceNewer = false`, the fixed `commitSnap` SHALL return false and leave the cache unchanged. _For any_ foreground sync, the fixed `syncWidgetCache` SHALL decide whether to write from the native state (`readState`), never from `lastSyncedKey`. It SHALL write whenever native does not hold `(snap.id, reactions)`.

**Validates: Requirements 2.8, 2.9**

Property 6: Bug Condition - The push fetch is bounded (M4)

_For any_ fetcher behavior, including one that blocks indefinitely, the fixed `fetchWithRetries` SHALL return within `PUSH_FETCH_DEADLINE_MS + ε`. On any attempt timeout or deadline expiry, it SHALL call the fetcher's `abort()`, which disconnects the active `HttpURLConnection`.

**Validates: Requirements 2.10**

Property 7: Bug Condition - Sign-up delivers the chosen profile, and stale reads are dropped (M5)

_For any_ sign-up with name N and seed S, the last user the auth subscription delivers for that session SHALL have `name = sanitize(N)` and `avatar = avatarDataUrl(S)`. _For any_ interleaving of auth callbacks and profile-read resolutions, the subscription SHALL never deliver a result for a callback that was superseded by a newer auth event (sign-out or a different uid).

**Validates: Requirements 2.11, 2.12**

Property 8: Bug Condition - Notes and memories are the newest 60 (M6)

_For any_ circle with K notes (or memories), the fixed `fetchLoveNotes` (or `fetchMemories`) SHALL return exactly the `min(K, 60)` documents with the greatest `createdAt`, newest first, using a server-side `orderBy('createdAt','desc')` and `limit(60)` backed by declared composite indexes.

**Validates: Requirements 2.13**

Property 9: Bug Condition - A sole member can move to another circle (M7)

_For any_ user U who is the sole member of circle X and enters the valid code of another circle Y with one member, the fixed flow SHALL leave U in Y and remove U from X, so `X.memberIds == []`. The rules SHALL permit only the change `[U] → []` by U. A tombstone circle SHALL be unreadable, unjoinable and impossible to re-create.

**Validates: Requirements 2.14**

Property 10: Bug Condition - A different snap alerts again (L1)

_For any_ push whose snapId differs from the last notified snapId, the fixed `SnapNotifier` SHALL post with `setOnlyAlertOnce(false)` under the same notification id. For the same snapId, it SHALL post with `setOnlyAlertOnce(true)`.

**Validates: Requirements 2.15**

Property 11: Bug Condition - Sign-out cannot be undone by in-flight native work (L2)

_For any_ token exchange or push commit that starts at auth generation g and finishes when the generation is not g, the fixed code SHALL persist no tokens and commit no snap.

**Validates: Requirements 2.16**

Property 12: Bug Condition - Reactions and images match their snap's circle (L3)

_For any_ `snapReactions/{sid}` or `snapImages/{sid}` create, the fixed rules SHALL deny it unless `request.resource.data.circleId == snaps/{sid}.circleId`, in addition to the existing checks.

**Validates: Requirements 2.17**

Property 13: Bug Condition - Only true token deaths prune (L4)

_For any_ `(status, body)`, the fixed `isTokenPermanentlyDead` SHALL return true exactly when status is 404, or when status is 400 or 403 and the body carries `UNREGISTERED`, `NOT_FOUND` or `SENDER_ID_MISMATCH`. It SHALL return false for `INVALID_ARGUMENT` and everything else.

**Validates: Requirements 2.18**

Property 14: Bug Condition - Circle loading is honest (L5)

_For any_ render where `uid != null` and the first circles snapshot for that uid has not arrived, the fixed `useCircle` SHALL return `loading = true` and `needsCircle = false`.

**Validates: Requirements 2.19**

Property 15: Bug Condition - The composer reads only what it shows, once (O1)

_For any_ composer mount, the fixed `LoveComposer` SHALL request only the current user's own notes (an `authorId == uid` query) and fetch no partner note bodies. It SHALL reuse the session cache for `(uid, circleId)` when present, and SHALL refetch notes and memories only after the user's own create, cancel or delete. It SHALL make zero `fetchRecentSnaps` calls until the Memory tab is first opened.

**Validates: Requirements 2.20, 2.21**

Property 16: Preservation - Push and widget cache behavior

_For any_ push or cache commit where none of `C_H1`, `C_M3`, `C_M4`, `C_L1` or `C_L2` holds (a credentialed device, newer or unknown age, a fetch within deadline, same-or-first snap, no clear in flight), the fixed native code SHALL produce the same notifications, fetch attempts, commit results and persisted state as F. That covers posting before the fetch, idempotence, reactions-only updates, rollback, and the 401/403 and refresh-mint paths.

**Validates: Requirements 3.1, 3.2, 3.5, 3.6, 3.8, 3.16**

Property 17: Preservation - Session lifecycle

_For any_ sign-in, Google sign-in, restore, or sign-out where the bridge is absent, slow or failing, the fixed code SHALL register tokens idempotently, leave other devices' tokens alone, clear native tokens, end the session, repair missing profiles, and deliver the same canonical user as F.

**Validates: Requirements 3.3, 3.4, 3.9**

Property 18: Preservation - Listener and circle-selection contracts

_For any_ listener event sequence with no error, and for any unauthenticated subscribe, the fixed subscriptions SHALL deliver the same callbacks as F, and nothing after unsubscribe. _For any_ settled circles snapshot, `useCircle` SHALL select the same circle and produce the same `needsCircle` as F.

**Validates: Requirements 3.7, 3.14**

Property 19: Preservation - Security rules outside L3 and M7

_For any_ request that is not a sole-member leave, a join into a tombstone, or a reaction or image create with a mismatched circleId, the fixed rules SHALL allow or deny exactly as F. That includes every two-member circle mutation and every circle delete.

**Validates: Requirements 3.11, 3.12**

Property 20: Preservation - Worker sending

_For any_ FCM response other than 400 `INVALID_ARGUMENT`, the fixed Worker SHALL classify, prune, count and report exactly as F, with data-only high-priority messages and no tokens in diagnostics.

**Validates: Requirements 3.13**

Property 21: Preservation - Surprise pools and composer features

_For any_ circle whose notes and memories number 60 or fewer, `useSurprise` SHALL receive the same notes (same bodies, readability gating and order) and the same memories as F. The composer SHALL offer the same list, cancel, delete, picker and post-write refresh features.

**Validates: Requirements 3.10, 3.15**

Property 22: Preservation - App runs exactly as before apart from backup

_For any_ install, update or launch, the fixed APK SHALL start, sign in, sync the widget and receive pushes as F does. The only difference is what Android backs up or transfers.

**Validates: Requirements 3.17**

## Fix Implementation

### Changes Required

Assuming the root cause analysis holds, the changes are grouped by file. Constants: `SIGN_OUT_CLEANUP_MS = 3000`, `PUSH_FETCH_DEADLINE_MS = 9000`, `RESUBSCRIBE_BASE_MS = 1000`, `RESUBSCRIBE_MAX_MS = 60000`.

**File**: `src/utils/firebaseService.js`

**Functions**: `captureAndRegisterFcmToken`, `signOutUser`, `signUp`, `subscribeAuthState`, `subscribeLatestSnap`, `subscribeSnapHistory`, `subscribeCircles`, new `leaveSoleMemberCircle`

**Specific Changes**:
1. **H1 token removal:** Record the token in a module-level `registeredFcmToken` when `captureAndRegisterFcmToken` succeeds. Add `unregisterThisDeviceFcmToken(uid)`: token = `registeredFcmToken || await getNativeFcmToken()`, then `updateDoc(users/{uid}, { fcmTokens: arrayRemove(token) })`. Import `arrayRemove`.
2. **H1/H2 sign-out order:** `signOutUser` runs `withTimeout(unregisterThisDeviceFcmToken(uid), …, SIGN_OUT_CLEANUP_MS).catch(warn)`, then `void clearNativeAuthToken()` and `void clearWidgetCache()`, then `await firebaseSignOut(auth)`, then clears `registeredFcmToken`. The two bridge calls stay fire-and-forget, as today (3.4). A remove queued while offline is applied by the SDK later. Until then, Property 1's native gate covers the gap.
3. **M5 stale guard:** In `subscribeAuthState`, keep a per-subscription `sequence`. Each callback takes `const mine = ++sequence`. After `await readUserProfile`, deliver only if `mine === sequence && auth.currentUser?.uid === user.uid`. A `null` callback also bumps `sequence`.
4. **M5 sign-up refresh:** Add a module-level `Set` of active subscription deliverers. Once `updateProfile` and `setDoc` resolve, `signUp` calls `notifyProfileRefreshed(user, { name, email, avatar })`. Each active subscription bumps its `sequence` and delivers `normalizeUser(user, profile)` if `auth.currentUser?.uid === user.uid`. Each subscription's unsubscribe removes it from the set. The return value of `signUp` is unchanged.
5. **M2 listeners:** Replace the bare `onSnapshot(...)` in the three subscriptions with `resilientSnapshot({ subscribe: (next, fail) => onSnapshot(q, next, fail), onData, onError, isActive: () => !!auth.currentUser })`. Callback contracts are unchanged (3.7). `subscribeCircles` still only logs on error, now with retry. `subscribeLatestSnap` passes a third callback argument `{ fromServer: !snapshot.metadata.fromCache }`, which existing callers ignore.
6. **M7 leave:** Add `leaveSoleMemberCircle(circleId)`, which runs `updateDoc(circles/{id}, { memberIds: arrayRemove(uid) })` under `withTimeout`.

**File**: `src/utils/resilientSnapshot.js` (new)

**Function**: `resilientSnapshot({ subscribe, onData, onError, isActive, base, max, target = window })`

**Specific Changes**:
1. Subscribe once. On data, reset `attempt = 0` and forward the snapshot. On error, forward it, tear down the dead listener, and schedule a re-subscribe in `min(base·2^attempt, max)` while `isActive()`.
2. While errored, `focus` and `online` events cancel the timer and re-subscribe at once. Listeners are added only once `typeof target.addEventListener === 'function'`.
3. Unsubscribe sets `closed`, clears the timer, removes the event listeners and tears down the inner listener. Every callback checks `closed` first, so nothing is delivered after unsubscribe.

**File**: `src/utils/widgetCache.js`

**Functions**: `syncWidgetCache`, new `clearWidgetCache`, `resetWidgetCacheSyncState`

**Specific Changes**:
1. **M3 native truth:** If `plugin.readState` exists, call it first. When it returns `{ snapId, reactions }` equal to the entry, return `{ synced:false, reason:'unchanged', snapId }` without sending the image. Otherwise, or when `readState` is missing (raw interface or an older APK), call `write`. Native `commitSnap` stays idempotent, so 3.6 still holds.
2. Demote `lastSyncedKey` to `inFlightKey`. It only coalesces an identical write that is already crossing the bridge (focus and `visibilitychange` fire together), and it clears when that write settles. It is never treated as proof of native state.
3. **M3 replaceNewer:** `syncWidgetCache(snap, reactions, { replaceNewer })` forwards `replaceNewer` to `write`. Only a server-confirmed delivery sets it (see `useWidgetSync`). The raw `@JavascriptInterface` shape is unchanged.
4. **H2 clear:** `clearWidgetCache()` resets the marker, then calls `plugin.clearCache()` or `window.SnapWidgetCache.clear()` if present. It is total and resolves to `{ cleared: boolean, reason? }`.

**File**: `src/hooks/useLatestSnap.js`

**Function**: `useLatestSnap`

**Specific Changes**:
1. Track `fromServer` from the service's third callback argument. Reset it to false whenever the circle or sender changes. Return `{ snap, error, fromServer }`. Error handling is unchanged.

**File**: `src/hooks/useWidgetSync.js`

**Function**: `useWidgetSync(snap, reactionSummary, { fromServer })`

**Specific Changes**:
1. The sync effect passes `{ replaceNewer: fromServer }`. When the partner deletes their newest snap, the server-confirmed older snap must replace it. Without this flag, the M3 age guard would freeze the deleted photo on the widget.
2. **H2 null clear:** Add an effect that calls `clearWidgetCache()` when `snap === null && fromServer`. Clearing is a privacy action, so it is not gated on foreground. Cache-sourced or initial nulls never clear.

**File**: `src/App.jsx`

**Specific Changes**:
1. Pass `fromServer` from `useLatestSnap` to `useWidgetSync`.
2. **M2 banner:** Change the text to "Live updates interrupted. Showing the last snap received while we retry." It already clears when `snapError` resets on data.

**File**: `src/hooks/useCircle.js`

**Function**: `useCircle`

**Specific Changes**:
1. **L5:** Replace the `loading` state with `snapshotUid` state, set inside the subscription callback. Derive `loading = uid ? snapshotUid !== uid : false`. Remove the `setLoading` calls. Selection and `needsCircle` keep their formulas (3.14).

**File**: `src/components/CircleManager.jsx`

**Function**: `CircleManager`, `handleJoinCircle`

**Specific Changes**:
1. **M7:** When `circle` is present and `circle.memberIds` is `[uid]`, also render the existing join form under the invite code, with copy like "Joining another circle leaves this one."
2. In that state, `handleJoinCircle` runs `joinCircleByCode(code, uid)` first. Then, only if `code !== circle.id`, it runs `leaveSoleMemberCircle(circle.id)`. Join goes first so a bad code leaves the user where they were (15.6). If the leave fails, an error is shown. The form stays visible because X is still sole-member, and retrying is safe: re-joining Y is the permitted no-op, and the leave runs again.
3. The create-or-join view for `circle == null` is unchanged.

**File**: `src/utils/loveService.js`

**Functions**: `fetchLoveNotes`, `fetchMemories`, new `fetchMyLoveNotes`

**Specific Changes**:
1. **M6:** Add `orderBy('createdAt','desc'), limit(FETCH_LIMIT)` to both queries and drop `slice`. Keep the client sort in `fetchLoveNotes` as a stable tiebreak (3.10).
2. **O1:** Add `fetchMyLoveNotes(circleId, authorUid)`: `where circleId ==, where authorId == authorUid, orderBy createdAt desc, limit 60`, with bodies fetched for each note (the author can always read them). It shares the body-loading helper with `fetchLoveNotes`, which `useSurprise` keeps using unchanged.

**File**: `src/components/LoveComposer.jsx`

**Function**: `LoveComposer`, `reload`

**Specific Changes**:
1. **O1 cache:** Add a module-level `sessionCache: Map<"uid|circleId", { notes, memories }>`. On mount, drop entries for other uids and use the cached entry if there is one. Otherwise fetch `fetchMyLoveNotes` and `fetchMemories`. The `authorId` filter is removed because the query already scopes it.
2. `reload(force)` refetches notes and memories and updates the cache. It is called only after submit, `cancelLoveNote` and `deleteMemory`, as today.
3. **O1 lazy snaps:** `fetchRecentSnaps(circleId, 24)` runs the first time `tab === 'memory'` in a mount. The result is held in component state.

**File**: `firestore.indexes.json`

**Specific Changes**:
1. Add `loveNotes (circleId ASC, createdAt DESC)`, `memories (circleId ASC, createdAt DESC)` and `loveNotes (circleId ASC, authorId ASC, createdAt DESC)`.

**File**: `firestore.rules`

**Specific Changes**:
1. **M7 leave:** Add a third `update` shape for circles: `resource.data.memberIds == [request.auth.uid] && request.resource.data.memberIds == []`, under the existing `affectedKeys().hasOnly(['memberIds'])`.
2. **M7 tombstone:** Add `resource.data.memberIds.size() > 0` to the append shape, so nobody can join an emptied circle and read its old snaps. Re-creating it is already impossible, because the document exists. `delete` stays `false`. Before this change no empty circle could exist, so existing data is unaffected.
3. **L3:** Add a helper `snapCircleId(sid) = get(/…/snaps/$(sid)).data.circleId`, and `&& request.resource.data.circleId == snapCircleId(sid)` on both creates. `isNotOwnSnap` reads the same document, and rules count repeated `get()`s of one document as a single access.

**File**: `worker/src/fcm.js`

**Specific Changes**:
1. **L4:** Remove `'INVALID_ARGUMENT'` from `UNREGISTERED_ERRORS`. `NOT_FOUND` stays in the set. 404 handling is unchanged.

**File**: `android/app/src/main/AndroidManifest.xml` and `res/xml/data_extraction_rules.xml` (new)

**Specific Changes**:
1. **M1:** Set `android:allowBackup="false"` (this covers API ≤ 30 and cloud backup) and `android:dataExtractionRules="@xml/data_extraction_rules"`. The rules file excludes `root`, `file`, `database`, `sharedpref` and `external` (`path="."`) under both `<cloud-backup>` and `<device-transfer>`. Turning backup off entirely, rather than excluding two files, is deliberate: the WebView's IndexedDB under `root` holds the Firebase session refresh token too. Every piece of user data lives in Firestore.

**File**: `android/app/src/main/java/com/snapit/widget/WidgetCacheStore.java`

**Functions**: `commitSnap`, new `clearSnap`, new `readState`

**Specific Changes**:
1. **M3 age guard:** Add an overload `commitSnap(…, reactions, replaceNewer)`. Under `CACHE_LOCK`, for a different snapId: if `!replaceNewer && createdAtMs > 0 && persisted > 0 && createdAtMs < persisted`, log and return false. Existing overloads pass `replaceNewer = false`.
2. **H2 clear:** `clearSnap(context)` runs under `CACHE_LOCK`. It removes `last_snap_id`, `sender_name`, `caption`, `created_at_ms`, `image_path` and `reactions` in one `commit()`, then deletes the image, `.tmp` and `.bak`. Prefs go first so the widget never points at a missing file with a stale caption. It returns the commit result.
3. `readState(context)` returns `{ snapId, reactions, createdAtMs }`.

**File**: `android/app/src/main/java/com/snapit/widget/WidgetCachePlugin.java`

**Functions**: `write`, `clearAuthToken`, new `clearCache`, new `readState`

**Specific Changes**:
1. `write` reads the optional `replaceNewer` boolean (default false) and passes it through.
2. `clearCache` calls `WidgetCacheStore.clearSnap`, then always calls `SnapWidgetProvider.updateAllWidgets`, then resolves `{ cleared }`.
3. `readState` resolves `{ snapId, reactions }`.
4. **L2:** `clearAuthToken`, inside `synchronized (SnapMessagingService.AUTH_LOCK)`, removes the three token keys and writes `auth_generation + 1` in the same editor.

**File**: `android/app/src/main/java/com/snapit/widget/SnapMessagingService.java`

**Functions**: `handleSnapPayload`, `fetchWithRetries`, `fetchOnce`, `ThumbFetcher`, `FirestoreThumbFetcher.fetch`, `exchangeRefreshToken`

**Specific Changes**:
1. **H1 gate:** After the idempotence check and before `notifyNewSnap`, return false if both `KEY_ID_TOKEN` and `KEY_REFRESH_TOKEN` are empty. A stored but expired ID token still counts as present, so the 3.8 paths stay as they are.
2. **L2/H2 generation:** Capture `generation = prefs.getLong(KEY_AUTH_GENERATION, 0)` at entry. Wrap the commit in `synchronized (WidgetCacheStore.CACHE_LOCK) { if (generation changed) return false; commitSnap(…) }`. In `exchangeRefreshToken`, capture the generation before the request, and persist only under `AUTH_LOCK` when it has not changed. The minted token is still returned for this one in-flight read, but its commit is rejected by the check above. Add `KEY_AUTH_GENERATION` and `AUTH_LOCK`.
3. **M4 deadline:** Track `deadline = now + PUSH_FETCH_DEADLINE_MS` across attempts. Each attempt waits `min(FETCH_TIMEOUT_MS, remaining)`. Backoff is skipped when it would pass the deadline. The loop stops when `remaining <= 0`. `MAX_FETCH_ATTEMPTS` and the backoff schedule are unchanged.
4. **M4 abort:** Add `default void abort() {}` to `ThumbFetcher`. `FirestoreThumbFetcher` keeps an `AtomicReference<HttpURLConnection> active`, set by both the Firestore GET and the token exchange, and `abort()` disconnects it. `fetchOnce` calls `fetcher.abort()` on `TimeoutException` and in `finally` when the future is not done.
5. **L1:** Call `SnapNotifier.notifyNewSnap(context, snapId, senderName, caption)`.
6. The expedited WorkManager handoff (the SHOULD in 2.10) is deferred. The deadline alone makes the receiver bounded, and moving the fetch into a job would change the commit path that the harness pins. It is a separate follow-up.

**File**: `android/app/src/main/java/com/snapit/widget/SnapNotifier.java`

**Function**: `notifyNewSnap(context, snapId, senderName, caption)`

**Specific Changes**:
1. **L1:** Read `last_notified_snap_id` from the widget prefs. Use `setOnlyAlertOnce(snapId.equals(last))`, post with the same `NOTIFICATION_ID`, then store `snapId`. The decision is extracted as a pure `static boolean onlyAlertOnce(String last, String snapId)` so it can be unit-tested. The channel, importance and intent are unchanged (3.16).

**File**: `android/widget-cache-test/fakes/com/snapit/widget/SnapNotifier.java`

**Specific Changes**:
1. Match the new 4-argument signature and record calls (count and last snapId), so the harness can assert H1's "no notification".

## Testing Strategy

### Validation Approach

There are two phases. First, write the tests for each `C_*` against the unfixed code and watch them fail, which confirms the root causes above. Then apply the fixes and run the same tests plus the preservation suites. Several existing tests encode the defective behavior and are updated as part of the fix, not treated as regressions:
- `worker/src/fcm.test.js`: `INVALID_ARGUMENT` is dead
- `src/utils/widgetCache.test.js`: idempotence through the JS marker
- The harness oracle: no credential seeded, no age guard

Tooling: `npm test` (vitest + fast-check, including `worker/src`), `npm run test:rules`, `npm run test:integration`, `npm run test:widget-cache`, and `./gradlew test` for `android/app/src/test`.

### Exploratory Bug Condition Checking

**Goal**: Show each defect with a counterexample before the fix, and confirm or refute its root cause. A refuted cause gets a new hypothesis.

**Test Plan**: For each defect, write the smallest test against F at the cheapest layer that can observe it.

**Test Cases**:
1. **H1 sign-out (vitest):** Mock Firestore and assert `signOutUser` issues `arrayRemove(token)`. This fails on F because no call is made.
2. **H1 gate (harness):** With empty token prefs, deliver a new snapId and assert the fake notifier is called 0 times. This fails on F.
3. **H2 clear (vitest):** Render `useWidgetSync(null, '', { fromServer: true })` and assert the bridge clear is called. On F no clear exists and `syncWidgetCache(null)` returns `'no-snap'`, so this fails.
4. **M2 (vitest):** Have a fake `onSnapshot` emit an error, advance fake timers by 60 s, and assert a second subscribe. This fails on F because there is only one subscribe.
5. **M3 age (harness):** Persist S2 at t=10:05, then push S1 at t=10:00. On F the commit succeeds, so the test fails.
6. **M3 marker (vitest):** Sync S2, then make the fake `readState` report S3, then sync S2 again. On F this returns `'unchanged'` and writes 0 times, so it fails.
7. **M4 (harness):** Give the fetcher a call that blocks until `abort()`. Assert it returns within 9 s plus slack and that `abort` was invoked. On F it takes about 31.5 s and never aborts.
8. **M5 (vitest):** Make `onAuthStateChanged` fire before `updateProfile` resolves, and assert the last delivered name is the chosen name. On F the email local-part sticks. Second case: resolve `readUserProfile` after a `null` callback, and assert the last delivery is `null`. On F the stale user comes back.
9. **M6 (integration):** Seed 70 notes whose doc ids sort opposite to `createdAt`, and assert the newest 60 come back. This fails on F.
10. **M7 (rules):** A sole member updates `[A] → []`. On F this is denied, so the test fails.
11. **L1 (JUnit):** `onlyAlertOnce("s1", "s2")` returns false. On F the method does not exist and the behavior is always true.
12. **L2 (harness):** The token exchange stub bumps the generation mid-flight. Assert no token keys are written. This fails on F.
13. **L3 (rules):** A member of X and Y creates `snapReactions/{sid in X}` with `circleId: Y`. This succeeds on F, so the test fails.
14. **L4 (vitest):** `isTokenPermanentlyDead(400, INVALID_ARGUMENT)` should be false. On F it is true.
15. **L5 (vitest):** Render `useCircle(null)`, rerender with a user, and assert the first render with a uid has `loading=true`. This fails on F.
16. **O1 (vitest):** Mount, unmount and remount the composer. Assert one notes query, filtered on `authorId`, and zero `fetchRecentSnaps` calls. This fails on F.

**Expected Counterexamples**:
- Missing calls (arrayRemove, clear, re-subscribe, abort), extra calls (notify, fetchRecentSnaps, a repeated notes read), stale deliveries (an older snap, a stale user), and permissive rules (a cross-circle reaction create).
- Possible causes, if a test passes unexpectedly: the defect was already fixed by `snapit-optimization`, the test does not reach the real path, or a fake hides the behavior. Any of these needs re-investigation before changing code.

### Fix Checking

**Goal**: Verify that for every input where the bug condition holds, the fixed code produces the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := F'(X)
  ASSERT expectedBehavior(X, result)
END FOR

FUNCTION expectedBehavior(X, r)
  CASE defectOf(X) OF
    H1: r.fcmTokens = before.fcmTokens \ {X.deviceToken} AND r.signOutMs <= SIGN_OUT_CLEANUP_MS + ε
        OR (X.kind = 'push' AND r.notified = false AND r.fetchCalls = 0 AND r.cache = before.cache)
    H2: r.nativeCache.snapId = '' AND NOT exists(widget_snap.jpg) AND r.widget = EMPTY AND jsMarker = null
    M1: backupSet(r) ∩ {sharedpref, file, root, database, external} = ∅
    M2: r.resubscribedWithin(min(BASE·2^n, MAX)) AND r.errorCallbacks carry lastData
        AND r.bannerClearedOnNextData
    M3: (X.kind = 'cacheCommit' AND r.committed = false AND r.cache = before.cache)
        OR (X.kind = 'foregroundSync' AND r.nativeCache = (X.snap.id, X.reactions))
    M4: r.elapsedMs <= PUSH_FETCH_DEADLINE_MS + ε AND r.abortCalled AND r.connectionDisconnected
    M5: last(r.deliveries).name = chosenName AND NOT r.deliveredStaleAfterNewerEvent
    M6: r.items = top60ByCreatedAtDesc(X.circleId) AND r.queryHas(orderBy, limit 60)
    M7: X.uid IN target.memberIds AND oldCircle.memberIds = [] AND rulesDenyAnyOtherShrink
    L1: r.onlyAlertOnce = false AND r.notificationId = 1001
    L2: r.persistedTokens = none AND r.committedSnap = none
    L3: r.allowed = false
    L4: r.dead = false AND token ∈ r.keptTokens
    L5: r.loading = true AND r.needsCircle = false
    O1: r.notesQuery.filters ∋ (authorId == uid) AND r.partnerBodyReads = 0
        AND r.recentSnapsCalls = 0 until memory tab opened AND r.remountReads = 0
  END CASE
END FUNCTION
```

### Preservation Checking

**Goal**: Verify that for every input where the bug condition does not hold, the fixed code produces the same result as the original.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT F(X) = F'(X)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many test cases automatically across the input domain
- It catches edge cases that manual unit tests might miss
- It gives strong guarantees that behavior is unchanged for all non-buggy inputs

**Test Plan**: Run each preservation suite against F first and record the outputs. Where F and F' can't run side by side, the recorded output is the oracle. Then run the same suite against F'.

**Test Cases**:
1. **Push path (3.1, 3.2, 3.5, 3.8):** The harness random sequences with a credential seeded and `createdAt` non-decreasing or unknown. Expect the same commit results, attempt counts, persisted snapshots and rollback debris checks as the current oracle.
2. **Foreground no-op (3.6):** When `readState` matches, there is no `write` and the call resolves without throwing. With a fake that has no `readState`, the call goes through to `write` and native reports `written:false`.
3. **Listener contracts (3.7):** A fast-check sequence of `data | unsubscribe` events (no errors) yields an identical callback trace from F and F'. Unauthenticated calls still deliver `[]` or `null` synchronously.
4. **Sign-in and restore (3.3, 3.9):** The existing `useAuth`, `firebaseService.fcm` and `AuthModal` tests pass unchanged. Sign-out with the bridge absent, rejecting or never resolving still reaches `firebaseSignOut` within `SIGN_OUT_CLEANUP_MS + ε`.
5. **Circle selection (3.14):** Existing `useCircle.test.jsx` selection and prompt tests pass. Signed-out still settles to false.
6. **Rules (3.11, 3.12):** The existing `tests/rules.test.js` suites (Properties 10–12, capacity, re-join, reactions, non-existent reads) pass unchanged. A two-member circle's shrink to `[A]`, `[B]` or `[]`, and every delete, stay denied.
7. **Worker (3.13):** Existing `fcm.test.js` and `index` tests pass, except for the one `INVALID_ARGUMENT` case.
8. **Surprise pools (3.10):** For circles with 60 or fewer items, `useSurprise` gets the same note ids, bodies and order as F. Locked bodies are never requested.
9. **Composer (3.15):** List, cancel, delete, the picker after opening Memory, and the post-write refresh all work.
10. **Notification (3.16):** `onlyAlertOnce("s1", "s1")` is true. The channel id, importance and `PendingIntent` flags are unchanged.

### Unit Tests

- `resilientSnapshot.test.js` (new): backoff schedule with fake timers, reset after data, focus and `online` re-subscribe, no delivery after unsubscribe, no retry when `isActive()` is false.
- `widgetCache.test.js`: `readState`-driven unchanged and write decisions, `replaceNewer` forwarding, `clearWidgetCache` on plugin, raw and absent bridges, and in-flight coalescing. Replace the marker-as-proof idempotence test.
- `useWidgetSync.test.jsx`: clear only on server-confirmed null, no clear on initial or cache null, and `replaceNewer` follows `fromServer`.
- `useLatestSnap.test.jsx`: `fromServer` tracking and reset on circle change.
- `firebaseService` tests: the sign-out order (remove token, then the bridge clears, then `firebaseSignOut`), timeout tolerance, the sign-up refresh, the stale-read discard, and `leaveSoleMemberCircle`.
- `useCircle.test.jsx`: L5 derivation across `null → user`, user switch, and an error before the first snapshot (stays loading).
- `CircleManager.test.jsx`: join form visible for a sole member, join-then-leave order, no leave on own code, error and retry after a leave failure.
- `LoveComposer` test (new): cache reuse across remount, author-only query, lazy snaps, refetch after write, cancel and delete.
- `loveService` test (new): query shape includes `orderBy` and `limit`, and `fetchMyLoveNotes` filters on author.
- `worker/src/fcm.test.js`: `INVALID_ARGUMENT` kept, the other codes unchanged.
- `android/app/src/test` (JUnit): `SnapNotifier.onlyAlertOnce` truth table, plus a manifest/XML check that `allowBackup="false"` and the extraction rules exclude every domain.

### Property-Based Tests

- **M2 (fast-check):** Random sequences of `data | error | focus | online | tick(ms) | unsubscribe`. Assert the delay never exceeds `MAX`, there is at most one live inner listener, every error re-passes the last data, and nothing is delivered after unsubscribe.
- **M3 (fast-check):** Random native states × entries. The `syncWidgetCache` write decision equals `nativeState ≠ (id, reactions)`, and the marker never affects it.
- **M5 (fast-check):** Random interleavings of auth events (user A, user B, null) and profile-read resolutions. The delivered sequence never contains a result older than a later-delivered event, and the last delivery matches the last event.
- **L4 (fast-check):** Random `(status, codes[])`. The result equals the specified predicate, and outside the `INVALID_ARGUMENT` case it agrees with F.
- **L5 (fast-check):** Random sequences of uid changes and snapshot arrivals. `loading` equals `uid != null && !arrived(uid)` after every render.
- **M6/O1 (integration, seeded random):** Random `createdAt` and doc-id orders for K in [0, 120]. The result is the top `min(K, 60)` by `createdAt`, and the author-only query contains no partner notes.
- **Widget harness (random sequences, existing style):** Extend `WidgetCacheAtomicityTest` with modes `NO_CREDENTIAL` (H1), `OLDER_SNAP` (M3), `CLEAR` (H2), `GENERATION_BUMP` (L2) and `STALLS_UNTIL_ABORT` (M4). Extend the oracle and coverage counters (`staleRejections`, `clears`, `credentialSkips`, `generationRejections`, `abortedStalls`). Every sequence still asserts atomicity, idempotence and no `.tmp`/`.bak` debris.

### Integration Tests

- **`npm run test:rules`:**
  - Sole-member leave `[A] → []` is allowed, and only by A.
  - A two-member shrink to `[A]`, `[B]` or `[]` is denied. Delete is denied.
  - A join into a tombstone is denied. Reading a tombstone is denied. `setDoc` on a tombstone id is denied.
  - Reaction and image creates with a mismatched circleId are denied, and matched ones are allowed.
  - Every existing suite stays green.
- **`npm run test:integration` (auth + Firestore emulators):**
  - Sign-up delivers the chosen name and avatar through `subscribeAuthState`.
  - Sign-out removes only this device's token from a two-token array.
  - Note and memory queries run against the declared indexes and return the newest 60.
  - The full M7 flow: A creates X, B creates Y, A joins Y with Y's code, then X is a tombstone and both partners share Y.
  - The `useSurprise` pools still contain the partner's readable notes.
- **`npm run test:widget-cache`:** The extended harness above.
- **Manual device check (cannot be automated here):**
  - Sign out and confirm the widget empties and a partner snap produces no notification.
  - Two snaps in a row each give a heads-up.
  - Airplane-mode stall: the receiver returns in under about 9 s.
  - `adb shell bmgr backupnow com.snapit.widget` reports nothing backed up.
