# Implementation Plan

Tasks 1–15 are exploration tests. Each one encodes the expected behavior for one defect and MUST FAIL on the unfixed code. Do not fix the test or the code when it fails. Record the counterexample instead. Tasks 16–22 are preservation tests. They follow the observation-first method and MUST PASS on the unfixed code. Fixes follow in tasks 24–29, grouped by area, with checkpoints at 23, 26 and 30.

Shared conventions:
- New native harness suites live in `android/widget-cache-test/src/com/snapit/widget/` and run through `run.sh`. Any check against an API that does not exist yet on F (for example `clearSnap`, `readState`, `onlyAlertOnce`) looks it up by reflection, so a missing member is reported as a failure and does not break compilation of the other suites.
- Native tests seed a stored credential unless the case is about having none, so the H1 gate does not mask other defects.
- The expedited WorkManager handoff for M4 (the SHOULD in 2.10) is deferred and is not part of this plan.

- [x] 1. Write bug condition exploration test for H1
  - **Property 1: Bug Condition** - Signed-out devices stop receiving pushes
  - **CRITICAL**: This test MUST FAIL on unfixed code. Failure confirms the bug exists. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_H1`: a sign-out where this device's token T is in `users/{uid}.fcmTokens`, and a push for a non-persisted snapId with empty `firebase_id_token` and `firebase_refresh_token`
  - JS, new `src/utils/firebaseService.signOut.test.js`: mock `firebase/firestore`, `firebase/auth` and the native bridge. Register T through `captureAndRegisterFcmToken` with another device's token U also in the array. Call `signOutUser`. Assert `updateDoc(users/{uid}, { fcmTokens: arrayRemove(T) })` runs exactly once, before `firebaseSignOut`, and never names U
  - Native: make the harness `fakes/com/snapit/widget/SnapNotifier.java` record calls (count and last arguments), keeping its current signature. Add a new main `WidgetCacheBugConditionTest.java`. Extend `run.sh` so it runs every suite by default, or only the class named in `WIDGETCACHE_SUITE`, and exits non-zero if any suite fails
  - Native case: empty ID and refresh tokens, push a new snapId. Assert 0 notifier calls, 0 fetcher calls, and prefs plus files byte-identical to before
  - Run on UNFIXED code. **EXPECTED OUTCOME**: Both FAIL (no `arrayRemove` is issued; the notifier is called once and a fetch is attempted)
  - Document the counterexamples
  - _Requirements: 1.1, 1.2, 2.1, 2.2_

- [x] 2. Write bug condition exploration test for H2
  - **Property 2: Bug Condition** - Widget is cleared on sign-out and on a null partner snap
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_H2`: sign-out with a non-empty native cache, and a server-confirmed `null` latest snap for a signed-in user
  - `src/hooks/useWidgetSync.test.jsx`: with a fake plugin exposing `write` and `clearCache`, render `useWidgetSync(null, '', { fromServer: true })`. Assert `clearCache` is called once and the JS marker is reset (a later sync of the previous snap reaches `write`)
  - `src/utils/firebaseService.signOut.test.js`: assert `signOutUser` calls the bridge clear
  - `WidgetCacheBugConditionTest`: persist a snap, then call `WidgetCacheStore.clearSnap` by reflection. Assert the snap keys are gone and `widget_snap.jpg`, `.tmp` and `.bak` do not exist
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (no clear exists anywhere; `syncWidgetCache(null)` returns `'no-snap'`)
  - Document the counterexamples
  - _Requirements: 1.3, 1.4, 2.3, 2.4_

- [x] 3. Write bug condition exploration test for M1
  - **Property 3: Bug Condition** - Credentials and widget image are not backed up
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M1`: every Auto Backup and device-transfer run, checked through the manifest and extraction rules that drive them
  - New JUnit `android/app/src/test/java/com/snapit/widget/BackupRulesTest.java`: parse `src/main/AndroidManifest.xml` and assert `android:allowBackup="false"` and `android:dataExtractionRules="@xml/data_extraction_rules"`
  - Parse `src/main/res/xml/data_extraction_rules.xml` and assert that both `<cloud-backup>` and `<device-transfer>` exclude `root`, `file`, `database`, `sharedpref` and `external` with `path="."`
  - Run on UNFIXED code (`./gradlew test` from `android/`). **EXPECTED OUTCOME**: FAILS (`allowBackup="true"`, no rules file)
  - Document the counterexample
  - _Requirements: 1.5, 2.5_

- [x] 4. Write bug condition exploration test for M2
  - **Property 4: Bug Condition** - Realtime listeners recover
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M2`: an error on `latestSnap`, `snapHistory` or `circles`. Use fast-check over listener × error code (`resource-exhausted`, `permission-denied`, `unavailable`, `internal`)
  - New `src/utils/firebaseService.listeners.test.js`: mock `onSnapshot` with a fake that captures `(next, fail)` and counts subscribes. For each subscription, deliver data, then an error. Advance fake timers by 60 s and assert a second subscribe
  - While errored, dispatch `focus` and `online` and assert an immediate re-subscribe
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (exactly one subscribe per listener)
  - Document the counterexamples
  - _Requirements: 1.6, 2.6_

- [x] 5. Write bug condition exploration test for M3
  - **Property 5: Bug Condition** - Older snaps never replace newer ones, and JS repairs from native truth
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M3`: a commit of a different snap with `0 < createdAtMs < persisted.createdAtMs` and no `replaceNewer`, and a foreground sync where the JS marker matches but native holds something else
  - `WidgetCacheBugConditionTest`: persist S2 (created 10:05), then push S1 (created 10:00). Assert `handleSnapPayload` returns false and the cache is unchanged. Also call `commitSnap` directly with the older snap and assert false
  - `src/utils/widgetCache.test.js`, new describe block: with a fake plugin exposing `write` and `readState`, sync S2, make `readState` report S3, then sync S2 again. Assert `write` is called a second time
  - fast-check: random native states × entries. Assert the write decision equals `nativeState ≠ (snap.id, reactions)` and never depends on the marker
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (the older commit succeeds; the second sync returns `'unchanged'` with no write)
  - Document the counterexamples
  - _Requirements: 1.8, 1.9, 2.8, 2.9_

- [x] 6. Write bug condition exploration test for M4
  - **Property 6: Bug Condition** - The push fetch is bounded
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M4`: a fetcher that stalls longer than `PUSH_FETCH_DEADLINE_MS` (9000 ms)
  - `WidgetCacheBugConditionTest`: a `ThumbFetcher` whose `fetch` blocks on a latch until its own `public void abort()` is called, with a 40 s safety release. Call `fetchWithRetries`. Assert it returns within 9000 ms plus 1000 ms slack and that `abort` ran at least once. Release the latch in `finally` so no thread leaks
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (about 31.5 s elapsed; `abort` is never called)
  - Document the elapsed time and the attempt count
  - _Requirements: 1.10, 2.10_

- [x] 7. Write bug condition exploration test for M5
  - **Property 7: Bug Condition** - Sign-up delivers the chosen profile, and stale reads are dropped
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M5`: a sign-up, and an auth callback whose profile read resolves after a newer auth event
  - New `src/utils/firebaseService.auth.test.js`: mock `firebase/auth` so `createUserWithEmailAndPassword` fires the `onAuthStateChanged` listener before `updateProfile` and `setDoc` resolve, and the first `readUserProfile` returns `{}`. Sign up with name N and seed S. Assert the last delivered user has `name = sanitize(N)` and `avatar = avatarDataUrl(S)`
  - Stale case: fire the callback for user A with the profile read pending, then fire `null`, then resolve the read. Assert the last delivery is `null` and A is never delivered after it
  - fast-check: random interleavings of auth events (A, B, `null`) and read resolutions. Assert no delivered result was superseded by a later event, and the last delivery matches the last event
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (the email local-part sticks; the stale user returns after `null`)
  - Document the counterexamples
  - _Requirements: 1.11, 1.12, 2.11, 2.12_

- [x] 8. Write bug condition exploration test for M6
  - **Property 8: Bug Condition** - Notes and memories are the newest 60
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M6`: a circle with more than 60 notes or memories whose doc ids sort opposite to `createdAt`
  - `tests/integration.test.js`: seed 70 notes and 70 memories with doc ids that sort opposite to `createdAt`. As a circle member, call `fetchLoveNotes` and `fetchMemories`. Assert exactly the 60 newest come back, newest first. Add a seeded-random variant for K in [0, 120]
  - New `src/utils/loveService.test.js`: with mocked Firestore, assert both queries are built with `orderBy('createdAt', 'desc')` and `limit(60)`
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (an arbitrary 60 by doc id; no `orderBy` or `limit`)
  - Document the counterexamples
  - _Requirements: 1.13, 2.13_

- [x] 9. Write bug condition exploration test for M7
  - **Property 9: Bug Condition** - A sole member can move to another circle
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_M7`: user A is the sole member of X and enters the code of Y, which has one member
  - `tests/rules.test.js`: A updates `circles/X.memberIds` from `[A]` to `[]`. Assert it is allowed
  - `src/components/CircleManager.test.jsx`: render with `circle.memberIds = [uid]`. Assert the join form is visible
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (the rules deny the shrink; the join form is hidden)
  - Document the counterexamples
  - _Requirements: 1.14, 2.14_

- [x] 10. Write bug condition exploration test for L1
  - **Property 10: Bug Condition** - A different snap alerts again
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_L1`: a push for a snapId that differs from the one currently notified
  - New JUnit `android/app/src/test/java/com/snapit/widget/SnapNotifierTest.java`: look up `static boolean onlyAlertOnce(String, String)` by reflection. Assert `("s1", "s2")` and `(null, "s1")` both return false
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (the method is missing; F always posts with `setOnlyAlertOnce(true)` under id 1001)
  - Document the counterexample
  - _Requirements: 1.15, 2.15_

- [x] 11. Write bug condition exploration test for L2
  - **Property 11: Bug Condition** - Sign-out cannot be undone by in-flight native work
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_L2`: a token exchange or push commit during which a clear runs (the stored tokens are removed and `auth_generation` goes up)
  - Add a behavior-neutral seam: a package-private `FirestoreThumbFetcher` constructor that takes a connection opener, with the default opening the URL as today. This is the only production change in the exploration phase
  - `WidgetCacheBugConditionTest`, exchange case: seed an expired ID token and a refresh token. The stubbed token endpoint clears the tokens and bumps `auth_generation` while it responds. Assert no ID token or refresh token is persisted afterwards
  - Commit case: a scripted fetcher clears the tokens and bumps `auth_generation` mid-fetch. Assert no snap is committed
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (the minted tokens are written back; the snap is committed)
  - Document the counterexamples
  - _Requirements: 1.16, 2.16_

- [x] 12. Write bug condition exploration test for L3
  - **Property 12: Bug Condition** - Reactions and images match their snap's circle
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_L3`: a member of X and Y creating a doc for a snap in X with `circleId: Y`
  - `tests/rules.test.js`: create `snapReactions/{sid}` and `snapImages/{sid}` with the mismatched `circleId`. Assert both are denied
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (both writes are accepted)
  - Document the counterexamples
  - _Requirements: 1.17, 2.17_

- [x] 13. Write bug condition exploration test for L4
  - **Property 13: Bug Condition** - Only true token deaths prune
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_L4`: status 400 (and 403) with error code `INVALID_ARGUMENT`
  - `worker/src/fcm.test.js`, new describe block: assert `isTokenPermanentlyDead(400, <INVALID_ARGUMENT body>)` is false, with fast-check over body shapes. Leave the existing `it.each` case alone here; task 29.2 updates it
  - Run on UNFIXED code (`npm test`). **EXPECTED OUTCOME**: FAILS (returns true)
  - Document the counterexample
  - _Requirements: 1.18, 2.18_

- [x] 14. Write bug condition exploration test for L5
  - **Property 14: Bug Condition** - Circle loading is honest
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_L5`: a render with a uid before the first circles snapshot for that uid
  - `src/hooks/useCircle.test.jsx`: record every render's output. Render with `null`, then rerender with a user. Assert the first render with a uid has `loading = true` and `needsCircle = false`
  - fast-check: random sequences of uid changes and snapshot arrivals. Assert `loading === (uid != null && !arrived(uid))` after every render
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (one render with `loading = false` and `needsCircle = true`)
  - Document the counterexample
  - _Requirements: 1.19, 2.19_

- [x] 15. Write bug condition exploration test for O1
  - **Property 15: Bug Condition** - The composer reads only what it shows, once
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - **Scoped PBT Approach**: Scope to `C_O1`: a composer mount, a remount, and a circle that contains partner-authored notes
  - New `src/components/LoveComposer.test.jsx`: mock `loveService` (including a `fetchMyLoveNotes` stub) and `fetchRecentSnaps`. Mount, unmount and remount. Assert one own-notes read in total, scoped to `authorId == uid`, zero `fetchLoveNotes` calls, zero partner body reads, and zero `fetchRecentSnaps` calls until the Memory tab is opened, then exactly one
  - Run on UNFIXED code. **EXPECTED OUTCOME**: FAILS (`fetchLoveNotes` runs on every mount; `fetchRecentSnaps(circleId, 24)` runs on mount)
  - Document the counterexamples
  - _Requirements: 1.20, 1.21, 2.20, 2.21_

- [x] 16. Write preservation property tests for the push path and widget cache (BEFORE implementing fix)
  - **Property 16: Preservation** - Push and widget cache behavior
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: run the existing `WidgetCacheAtomicityTest` and record its coverage counters. Record what `handleSnapPayload` does for a credentialed device: the notification is posted before the fetch, re-delivery makes no write, reactions-only updates, rollback, no retry on 401/403, and the refresh-token mint
  - New `WidgetCachePreservationTest.java`: random sequences restricted to ¬C (a credential is seeded, `createdAtMs` is non-decreasing or 0, every fetch finishes within the deadline, `auth_generation` never changes). Assert the same commit results, attempt counts, persisted state and notifier call order as the observed oracle
  - `src/utils/widgetCache.test.js`: fast-check over snaps and reactions that native already holds. Assert no image rewrite (no `write`, or native reports `written: false`) and the call resolves without throwing
  - Run on UNFIXED code (`WIDGETCACHE_SUITE=WidgetCachePreservationTest npm run test:widget-cache`, `npm test`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.1, 3.2, 3.5, 3.6, 3.8, 3.16_

- [x] 17. Write preservation property tests for the session lifecycle (BEFORE implementing fix)
  - **Property 17: Preservation** - Session lifecycle
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: `useAuth.test.js`, `firebaseService.fcm.test.js` and `AuthModal.test.jsx` pass. Record the users delivered for sign-in, Google sign-in and restore with complete and missing profiles
  - `src/utils/firebaseService.signOut.test.js`: fast-check over bridge behavior (absent, resolves, rejects, never resolves). Assert sign-out clears native tokens when a bridge exists, reaches `firebaseSignOut` within 3000 ms plus slack, never removes another device's token, and does not throw in a plain browser
  - `src/utils/firebaseService.auth.test.js`: fast-check over profile docs for sign-in and restore (no sign-up, no stale interleaving). Assert the repaired profile and the delivered canonical user equal the recorded F output, including the sign-up avatar seed
  - Run on UNFIXED code (`npm test`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.3, 3.4, 3.9_

- [x] 18. Write preservation property tests for listeners and circle selection (BEFORE implementing fix)
  - **Property 18: Preservation** - Listener and circle-selection contracts
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: record the callback traces of `subscribeLatestSnap`, `subscribeSnapHistory` and `subscribeCircles` for error-free sequences, the re-passed last data on error, and the synchronous `[]` or `null` when unauthenticated
  - `src/utils/firebaseService.listeners.test.js`: fast-check over `data | unsubscribe` sequences. Assert the trace matches the observed one and nothing is delivered after unsubscribe. Assert one error re-passes the last data
  - `src/hooks/useCircle.test.jsx`: fast-check over settled circle lists. Assert the earliest-created circle is selected and `needsCircle` equals "no circles". Signed out settles `loading` to false
  - Run on UNFIXED code (`npm test`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.7, 3.14_

- [x] 19. Write preservation property tests for security rules (BEFORE implementing fix)
  - **Property 19: Preservation** - Security rules outside L3 and M7
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: the existing `tests/rules.test.js` suites pass
  - Add: for a two-member circle, a shrink to `[A]`, `[B]` or `[]` by either member is denied and every delete is denied. Create stays creator-only, the two-person cap holds, re-join is an allowed no-op, and adding anyone other than the caller is denied. Reaction and image creates with a matching `circleId` are allowed
  - fast-check over (actor, operation) pairs, excluding the sole-member leave, joins into an emptied circle, and mismatched-`circleId` creates. Assert the observed allow or deny
  - Run on UNFIXED code (`npm run test:rules`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.11, 3.12_

- [x] 20. Write preservation property tests for Worker sending (BEFORE implementing fix)
  - **Property 20: Preservation** - Worker sending
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: record the classification for statuses 200, 400, 401, 403, 404, 429, 500, 503 and network errors, with error codes drawn from `UNREGISTERED`, `NOT_FOUND`, `SENDER_ID_MISMATCH`, `QUOTA_EXCEEDED`, `UNAVAILABLE` and `INTERNAL`
  - `worker/src/fcm.test.js`: fast-check over those `(status, codes)` pairs with `INVALID_ARGUMENT` excluded. Assert the recorded classification, prune and count results, data-only high-priority messages, and no token strings in diagnostics
  - Run on UNFIXED code (`npm test`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.13_

- [x] 21. Write preservation property tests for surprise pools and the composer (BEFORE implementing fix)
  - **Property 21: Preservation** - Surprise pools and composer features
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: for circles with K in [0, 60] notes and memories (seeded random), record the note ids, which bodies are attached, the note order, and the memory set returned to `useSurprise`. Memories are compared as a set because F returns them in doc-id order
  - `tests/integration.test.js`: assert the recorded note ids, bodies and newest-first order, the memory set, and that no locked body is requested early
  - `src/components/LoveComposer.test.jsx`: assert own notes are listed and can be cancelled, memories are listed and can be deleted, the Memory picker shows recent snaps once opened, and the lists refresh after submit, cancel and delete
  - Run on UNFIXED code (`npm run test:integration`, `npm test`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.10, 3.15_

- [x] 22. Write preservation tests for the app manifest (BEFORE implementing fix)
  - **Property 22: Preservation** - App runs exactly as before apart from backup
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on F: record from `AndroidManifest.xml` the application id, permissions, components with their `exported` flags, intent filters and metadata, as a fixture in `android/app/src/test/resources/`
  - New JUnit `ManifestPreservationTest.java`: assert the manifest matches the fixture, ignoring only `allowBackup`, `fullBackupContent` and `dataExtractionRules`
  - Run on UNFIXED code (`./gradlew test` from `android/`). **EXPECTED OUTCOME**: PASSES
  - _Requirements: 3.17_

- [x] 23. Checkpoint - Baseline on unfixed code
  - Run `npm test`, `npm run test:rules`, `npm run test:integration`, `npm run test:widget-cache` and `./gradlew test` from `android/`
  - Confirm tasks 1–15 fail with the documented counterexamples, and tasks 16–22 plus every existing test pass
  - If an exploration test passes unexpectedly, stop. The defect may already be fixed, the test may miss the real path, or a fake may hide it. Re-investigate and ask the user before changing any code

- [x] 24. Fix the widget cache (H2, M3, M4, L1)

  - [x] 24.1 Add the age guard, clear and state read to `WidgetCacheStore`
    - Add `commitSnap(…, reactions, replaceNewer)`. Under `CACHE_LOCK`, for a different snapId, return false when `!replaceNewer && createdAtMs > 0 && persisted > 0 && createdAtMs < persisted`. Existing overloads pass `replaceNewer = false`
    - Add `clearSnap(context)` under `CACHE_LOCK`: remove `last_snap_id`, `sender_name`, `caption`, `created_at_ms`, `image_path` and `reactions` in one `commit()`, then delete the image, `.tmp` and `.bak`. Return the commit result
    - Add `readState(context)` returning `{ snapId, reactions, createdAtMs }`
    - Update the existing `WidgetCacheAtomicityTest` oracle in this task for the age check: a different snap that is older now expects rejection and an unchanged cache. Add `OLDER_SNAP` and `CLEAR` modes with `staleRejections` and `clears` counters. Atomicity, idempotence and no-debris checks stay in every sequence
    - _Bug_Condition: C_M3 (cacheCommit) and C_H2 from design_
    - _Expected_Behavior: expectedBehavior M3 (committed = false, cache unchanged) and H2 (snapId = '', no image)_
    - _Preservation: Property 16, atomic commit, rollback, idempotence, reactions-only path_
    - _Requirements: 2.3, 2.8, 3.5_

  - [x] 24.2 Expose clear, state and `replaceNewer` through `WidgetCachePlugin`
    - `write` reads an optional `replaceNewer` boolean (default false) and passes it through
    - Add `clearCache`: call `WidgetCacheStore.clearSnap`, always call `SnapWidgetProvider.updateAllWidgets`, resolve `{ cleared }`
    - Add `readState`, resolving `{ snapId, reactions }`
    - The harness does not compile the plugin, so verify by building the app (`./gradlew assembleDebug` from `android/`)
    - _Bug_Condition: C_H2, C_M3 (foregroundSync)_
    - _Expected_Behavior: widget repainted empty; JS can read native truth_
    - _Preservation: the raw `@JavascriptInterface` shape is unchanged_
    - _Requirements: 2.3, 2.4, 2.9_

  - [x] 24.3 Bound the push fetch with one deadline and an abort
    - Add `PUSH_FETCH_DEADLINE_MS = 9000`. Track the deadline across attempts, wait `min(FETCH_TIMEOUT_MS, remaining)` per attempt, skip backoff that would pass the deadline, and stop when `remaining <= 0`. `MAX_FETCH_ATTEMPTS` and the backoff schedule are unchanged
    - Add `default void abort() {}` to `ThumbFetcher`. `FirestoreThumbFetcher` keeps an `AtomicReference<HttpURLConnection>` set by both the Firestore GET and the token exchange, and `abort()` disconnects it. `fetchOnce` calls `fetcher.abort()` on `TimeoutException` and in `finally` when the future is not done
    - Add a `STALLS_UNTIL_ABORT` harness mode with an `abortedStalls` counter
    - _Bug_Condition: C_M4 (fetchStallsMs > PUSH_FETCH_DEADLINE_MS)_
    - _Expected_Behavior: elapsedMs <= PUSH_FETCH_DEADLINE_MS + ε, abort called, connection disconnected_
    - _Preservation: Property 16, the 401/403 and refresh-mint paths, attempt counts within the deadline_
    - _Requirements: 2.10, 3.1, 3.8_

  - [x] 24.4 Alert again for a different snap
    - Change `SnapNotifier.notifyNewSnap` to `(context, snapId, senderName, caption)`. Read `last_notified_snap_id`, post with `setOnlyAlertOnce(onlyAlertOnce(last, snapId))` under the same `NOTIFICATION_ID`, then store `snapId`
    - Add `static boolean onlyAlertOnce(String last, String snapId)`, true only when they are equal. Update the call site in `handleSnapPayload`
    - Update the harness `SnapNotifier` fake to the 4-argument signature, recording the count and the last snapId
    - Add the same-snap case to `SnapNotifierTest`: `onlyAlertOnce("s1", "s1")` is true. The channel, importance and intent are unchanged
    - _Bug_Condition: C_L1 (notification showing for S, push for a different snapId)_
    - _Expected_Behavior: onlyAlertOnce = false, notificationId = 1001_
    - _Preservation: same-snap updates stay silent; channel and replace-not-stack unchanged_
    - _Requirements: 2.15, 3.2, 3.16_

  - [x] 24.5 Decide JS widget sync from native state, and add the JS clear
    - In `src/utils/widgetCache.js`, call `plugin.readState` first when it exists. Return `{ synced: false, reason: 'unchanged', snapId }` only when it matches `(snap.id, reactions)`. Otherwise, or when `readState` is missing, call `write`
    - Demote `lastSyncedKey` to `inFlightKey`, which only coalesces an identical write already crossing the bridge and clears when it settles
    - `syncWidgetCache(snap, reactions, { replaceNewer })` forwards `replaceNewer` to `write`
    - Add `clearWidgetCache()`: reset the marker, call `plugin.clearCache()` or `window.SnapWidgetCache.clear()` when present, and resolve `{ cleared, reason? }` without throwing
    - Replace the existing marker idempotence test in `widgetCache.test.js` ("is idempotent: the same snapId is not written twice") in this task: `readState`-driven unchanged and write decisions, no `readState` going to `write` with native reporting `written: false`, `replaceNewer` forwarding, in-flight coalescing, and `clearWidgetCache` on plugin, raw and absent bridges
    - _Bug_Condition: C_M3 (foregroundSync), C_H2_
    - _Expected_Behavior: nativeCache = (snap.id, reactions) after sync; jsMarker = null after clear_
    - _Preservation: Property 16 (3.6 no image rewrite, never throws); browser no-op (3.4)_
    - _Requirements: 2.3, 2.4, 2.9, 3.4, 3.6_

  - [x] 24.6 Clear the widget on a server-confirmed null snap
    - `subscribeLatestSnap` passes a third callback argument `{ fromServer: !snapshot.metadata.fromCache }`, which existing callers ignore
    - `useLatestSnap` tracks `fromServer`, resets it when the circle or sender changes, and returns `{ snap, error, fromServer }`
    - `useWidgetSync(snap, reactionSummary, { fromServer })` passes `{ replaceNewer: fromServer }` to sync, and calls `clearWidgetCache()` when `snap === null && fromServer`, not gated on foreground
    - `App.jsx` passes `fromServer` from `useLatestSnap` to `useWidgetSync`
    - Tests: `useLatestSnap.test.jsx` (tracking and reset), `useWidgetSync.test.jsx` (clear only on a server-confirmed null, never on an initial or cache null; `replaceNewer` follows `fromServer`)
    - _Bug_Condition: C_H2 (latestSnapDelivered, snap = null, fromServer, signedIn)_
    - _Expected_Behavior: widget cleared and repainted empty_
    - _Preservation: Property 16, Property 18_
    - _Requirements: 2.4, 2.9_

  - [x] 24.7 Verify the M3 exploration test now passes
    - **Property 5: Expected Behavior** - Older snaps never replace newer ones, and JS repairs from native truth
    - **IMPORTANT**: Re-run the SAME test from task 5. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.8, 2.9_

  - [x] 24.8 Verify the M4 exploration test now passes
    - **Property 6: Expected Behavior** - The push fetch is bounded
    - **IMPORTANT**: Re-run the SAME test from task 6. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.10_

  - [x] 24.9 Verify the L1 exploration test now passes
    - **Property 10: Expected Behavior** - A different snap alerts again
    - **IMPORTANT**: Re-run the SAME test from task 10. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.15_

  - [x] 24.10 Verify the push path and widget cache preservation tests still pass
    - **Property 16: Preservation** - Push and widget cache behavior
    - **IMPORTANT**: Re-run the SAME tests from task 16. Do not write new tests
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 3.1, 3.2, 3.5, 3.6, 3.8, 3.16_

- [x] 25. Fix sign-out and session (H1, H2 sign-out, L2, M5)

  - [x] 25.1 Gate the native push path on a stored credential
    - In `handleSnapPayload`, after the idempotence check and before `notifyNewSnap`, return false when both `KEY_ID_TOKEN` and `KEY_REFRESH_TOKEN` are empty. An expired but stored ID token still counts as present
    - Update the existing `WidgetCacheAtomicityTest` in this task so every sequence seeds a stored credential, since its checks now need one to exercise the push path. Add a `NO_CREDENTIAL` mode with a `credentialSkips` counter asserting no notification, no fetch and an unchanged cache
    - _Bug_Condition: C_H1 (push, idToken = '' and refreshToken = '')_
    - _Expected_Behavior: notified = false, fetchCalls = 0, cache unchanged_
    - _Preservation: Property 16 (3.1 credentialed pushes, 3.8 credential paths)_
    - _Requirements: 2.2, 3.1, 3.8_

  - [x] 25.2 Add the auth generation so in-flight native work cannot undo a clear
    - Add `KEY_AUTH_GENERATION` (`auth_generation`) and `AUTH_LOCK` to `SnapMessagingService`
    - `WidgetCachePlugin.clearAuthToken`, inside `synchronized (AUTH_LOCK)`, removes the three token keys and writes `auth_generation + 1` in the same editor
    - `handleSnapPayload` captures the generation at entry and commits under `synchronized (WidgetCacheStore.CACHE_LOCK)` only if it is unchanged
    - `exchangeRefreshToken` captures the generation before the request and persists under `AUTH_LOCK` only if it is unchanged. The minted token is still returned for the in-flight read, whose commit the check above rejects
    - Add a `GENERATION_BUMP` harness mode with a `generationRejections` counter
    - _Bug_Condition: C_L2 (clearAuthToken ran after the exchange or fetch started)_
    - _Expected_Behavior: persistedTokens = none, committedSnap = none_
    - _Preservation: Property 16, Property 17 (3.4 sign-out clears tokens; 3.8 refresh mint)_
    - _Requirements: 2.16, 3.4, 3.8_

  - [x] 25.3 Remove this device's token and clear the widget on sign-out
    - In `firebaseService.js`, record `registeredFcmToken` when `captureAndRegisterFcmToken` succeeds. Add `unregisterThisDeviceFcmToken(uid)`, which uses `registeredFcmToken || await getNativeFcmToken()` and runs `updateDoc(users/{uid}, { fcmTokens: arrayRemove(token) })`. Import `arrayRemove`
    - Add `SIGN_OUT_CLEANUP_MS = 3000`. `signOutUser` runs `withTimeout(unregisterThisDeviceFcmToken(uid), …, SIGN_OUT_CLEANUP_MS).catch(warn)`, then `void clearNativeAuthToken()` and `void clearWidgetCache()`, then `await firebaseSignOut(auth)`, then clears `registeredFcmToken`
    - `tests/integration.test.js`: sign-out removes only this device's token from a two-token array
    - _Bug_Condition: C_H1 (signOut, deviceToken in fcmTokens), C_H2 (signOut, nativeCache.snapId != '')_
    - _Expected_Behavior: fcmTokens = before \ {deviceToken}, signOutMs <= SIGN_OUT_CLEANUP_MS + ε, widget cleared_
    - _Preservation: Property 17 (3.3 other devices' tokens untouched, 3.4 bridge absent, slow or failing)_
    - _Requirements: 2.1, 2.3, 3.3, 3.4_

  - [x] 25.4 Refresh the user after sign-up and drop stale profile reads
    - In `subscribeAuthState`, keep a per-subscription `sequence`. Each callback takes `const mine = ++sequence`, including `null`. After `await readUserProfile`, deliver only if `mine === sequence && auth.currentUser?.uid === user.uid`
    - Add a module-level `Set` of active deliverers, removed on unsubscribe. After `updateProfile` and `setDoc` resolve, `signUp` calls `notifyProfileRefreshed(user, { name, email, avatar })`. Each deliverer bumps its sequence and delivers `normalizeUser(user, profile)` when `auth.currentUser?.uid === user.uid`. The return value of `signUp` is unchanged
    - `tests/integration.test.js`: sign-up delivers the chosen name and avatar through `subscribeAuthState`
    - _Bug_Condition: C_M5 (signUp; authCallback whose read resolves after a newer event)_
    - _Expected_Behavior: last delivery has the chosen name and avatar; no stale delivery_
    - _Preservation: Property 17 (3.9 sign-in, Google, restore and profile repair)_
    - _Requirements: 2.11, 2.12, 3.9_

  - [x] 25.5 Verify the H1 exploration test now passes
    - **Property 1: Expected Behavior** - Signed-out devices stop receiving pushes
    - **IMPORTANT**: Re-run the SAME test from task 1. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.1, 2.2_

  - [x] 25.6 Verify the H2 exploration test now passes
    - **Property 2: Expected Behavior** - Widget is cleared on sign-out and on a null partner snap
    - **IMPORTANT**: Re-run the SAME test from task 2. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.3, 2.4_

  - [x] 25.7 Verify the M5 exploration test now passes
    - **Property 7: Expected Behavior** - Sign-up delivers the chosen profile, and stale reads are dropped
    - **IMPORTANT**: Re-run the SAME test from task 7. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.11, 2.12_

  - [x] 25.8 Verify the L2 exploration test now passes
    - **Property 11: Expected Behavior** - Sign-out cannot be undone by in-flight native work
    - **IMPORTANT**: Re-run the SAME test from task 11. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.16_

  - [x] 25.9 Verify the push path and session preservation tests still pass
    - **Property 16: Preservation** - Push and widget cache behavior
    - **Property 17: Preservation** - Session lifecycle
    - **IMPORTANT**: Re-run the SAME tests from tasks 16 and 17. Do not write new tests
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8, 3.9, 3.16_

- [x] 26. Checkpoint - Widget cache and session
  - Run `npm test`, `npm run test:integration`, `npm run test:widget-cache` (all suites) and `./gradlew test` from `android/`
  - Confirm Properties 1, 2, 5, 6, 7, 10 and 11 pass, Properties 16 and 17 still pass, and the extended `WidgetCacheAtomicityTest` reports non-zero counts for every new mode. Ask the user if questions arise

- [x] 27. Fix realtime listeners (M2, L5)

  - [x] 27.1 Add `resilientSnapshot`
    - New `src/utils/resilientSnapshot.js`: `resilientSnapshot({ subscribe, onData, onError, isActive, base, max, target = window })` with `RESUBSCRIBE_BASE_MS = 1000` and `RESUBSCRIBE_MAX_MS = 60000`
    - On data, reset the attempt count and forward. On error, forward, tear down the dead listener, and schedule a re-subscribe in `min(base·2^attempt, max)` while `isActive()`
    - While errored, `focus` and `online` cancel the timer and re-subscribe at once. Listeners are added only when `target.addEventListener` is a function
    - Unsubscribe sets `closed`, clears the timer, removes the event listeners and tears down the inner listener. Every callback checks `closed` first
    - New `src/utils/resilientSnapshot.test.js`: backoff schedule with fake timers, reset after data, focus and `online` re-subscribe, nothing after unsubscribe, no retry when `isActive()` is false. fast-check over `data | error | focus | online | tick(ms) | unsubscribe`: delay never exceeds max, at most one live inner listener, every error re-passes the last data
    - _Bug_Condition: C_M2 (listenerError on latestSnap, snapHistory or circles)_
    - _Expected_Behavior: resubscribedWithin(min(BASE·2^n, MAX)); errors carry lastData_
    - _Preservation: Property 18 (3.7)_
    - _Requirements: 2.6, 3.7_

  - [x] 27.2 Wrap the three listeners and fix the banner
    - Replace the bare `onSnapshot` in `subscribeLatestSnap`, `subscribeSnapHistory` and `subscribeCircles` with `resilientSnapshot({ subscribe: (next, fail) => onSnapshot(q, next, fail), onData, onError, isActive: () => !!auth.currentUser })`. Callback contracts and the `fromServer` argument from 24.6 are unchanged. `subscribeCircles` still only logs on error
    - In `App.jsx`, change the latest-snap banner to "Live updates interrupted. Showing the last snap received while we retry." It still clears when `snapError` resets on data
    - _Bug_Condition: C_M2_
    - _Expected_Behavior: re-subscribe with backoff and on focus or online; banner describes the retry and clears on data_
    - _Preservation: Property 18 (3.7)_
    - _Requirements: 1.7, 2.6, 2.7, 3.7_

  - [x] 27.3 Derive circle loading from the first snapshot
    - In `useCircle`, replace the `loading` state with `snapshotUid`, set inside the subscription callback. Derive `loading = uid ? snapshotUid !== uid : false` and remove the `setLoading` calls. Selection and `needsCircle` keep their formulas
    - `useCircle.test.jsx`: `null → user`, a user switch, and an error before the first snapshot (stays loading)
    - _Bug_Condition: C_L5 (uid != null and no first snapshot for uid)_
    - _Expected_Behavior: loading = true, needsCircle = false_
    - _Preservation: Property 18 (3.14 settles false when signed out or empty; earliest-created circle selected)_
    - _Requirements: 2.19, 3.14_

  - [x] 27.4 Verify the M2 exploration test now passes
    - **Property 4: Expected Behavior** - Realtime listeners recover
    - **IMPORTANT**: Re-run the SAME test from task 4. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.6, 2.7_

  - [x] 27.5 Verify the L5 exploration test now passes
    - **Property 14: Expected Behavior** - Circle loading is honest
    - **IMPORTANT**: Re-run the SAME test from task 14. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.19_

  - [x] 27.6 Verify the listener preservation tests still pass
    - **Property 18: Preservation** - Listener and circle-selection contracts
    - **IMPORTANT**: Re-run the SAME tests from task 18. Do not write new tests
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 3.7, 3.14_

- [x] 28. Fix Firestore data, rules and the circle flow (M6, M7, L3, O1)

  - [x] 28.1 Declare the composite indexes
    - Add `loveNotes (circleId ASC, createdAt DESC)`, `memories (circleId ASC, createdAt DESC)` and `loveNotes (circleId ASC, authorId ASC, createdAt DESC)` to `firestore.indexes.json`
    - _Bug_Condition: C_M6, C_O1_
    - _Expected_Behavior: ordered, limited queries are backed by declared indexes_
    - _Preservation: existing `snaps` indexes unchanged_
    - _Requirements: 2.13, 2.20_

  - [x] 28.2 Order and limit the love queries, and add the own-notes query
    - In `src/utils/loveService.js`, add `orderBy('createdAt', 'desc'), limit(FETCH_LIMIT)` to `fetchLoveNotes` and `fetchMemories` and drop `slice`. Keep the client sort in `fetchLoveNotes` as a stable tiebreak
    - Add `fetchMyLoveNotes(circleId, authorUid)`: `where circleId ==`, `where authorId == authorUid`, `orderBy createdAt desc`, `limit 60`, with bodies loaded through the helper shared with `fetchLoveNotes`. `useSurprise` keeps using `fetchLoveNotes`
    - `loveService.test.js`: the query shape includes `orderBy` and `limit`, and `fetchMyLoveNotes` filters on the author
    - _Bug_Condition: C_M6 (fetchLoveNotes or fetchMemories with count > 0)_
    - _Expected_Behavior: top min(K, 60) by createdAt, newest first_
    - _Preservation: Property 21 (3.10 readability gating, no early locked-body reads, newest first)_
    - _Requirements: 2.13, 2.20, 3.10_

  - [x] 28.3 Cache the composer per session and load snaps lazily
    - In `LoveComposer.jsx`, add a module-level `sessionCache: Map<"uid|circleId", { notes, memories }>`. On mount, drop entries for other uids and reuse the cached entry if present. Otherwise fetch `fetchMyLoveNotes` and `fetchMemories`. Remove the client `authorId` filter
    - `reload(force)` refetches notes and memories and updates the cache. It runs only after submit, `cancelLoveNote` and `deleteMemory`
    - `fetchRecentSnaps(circleId, 24)` runs the first time `tab === 'memory'` in a mount, and the result is held in component state
    - _Bug_Condition: C_O1 (composerMount; composerLoadNotes with partner-authored notes)_
    - _Expected_Behavior: author-only query, no partner body reads, no remount reads, no recent-snaps read until Memory opens_
    - _Preservation: Property 21 (3.15 list, cancel, delete, picker, post-write refresh)_
    - _Requirements: 2.20, 2.21, 3.15_

  - [x] 28.4 Update the security rules for the sole-member leave, tombstones and circle match
    - Add a third circle `update` shape under `affectedKeys().hasOnly(['memberIds'])`: `resource.data.memberIds == [request.auth.uid] && request.resource.data.memberIds == []`
    - Add `resource.data.memberIds.size() > 0` to the append shape so nobody can join an emptied circle. `delete` stays `false`
    - Add the helper `snapCircleId(sid)` and `&& request.resource.data.circleId == snapCircleId(sid)` on the `snapReactions` and `snapImages` creates
    - `tests/rules.test.js`: the leave is allowed only for A. A join into, read of, or `setDoc` on a tombstone is denied. Matched reaction and image creates are allowed
    - _Bug_Condition: C_M7 (rules half), C_L3_
    - _Expected_Behavior: only [U] → [] by U is a new allowed shrink; mismatched creates denied_
    - _Preservation: Property 19 (3.11 two-member circles never shrink or delete; 3.12 every other rule)_
    - _Requirements: 2.14, 2.17, 3.11, 3.12_

  - [x] 28.5 Let a sole member join another circle
    - Add `leaveSoleMemberCircle(circleId)` to `firebaseService.js`: `updateDoc(circles/{id}, { memberIds: arrayRemove(uid) })` under `withTimeout`, with a unit test
    - In `CircleManager.jsx`, when `circle.memberIds` is `[uid]`, also render the join form under the invite code with "Joining another circle leaves this one."
    - In that state, `handleJoinCircle` runs `joinCircleByCode(code, uid)` first, then `leaveSoleMemberCircle(circle.id)` only when `code !== circle.id`. A failed leave shows an error and the form stays visible for a safe retry. The `circle == null` view is unchanged
    - `CircleManager.test.jsx`: join form visible for a sole member, join before leave, no leave on own code, error and retry after a failed leave
    - `tests/integration.test.js`: A creates X, B creates Y, A joins Y with Y's code, then X is a tombstone and both share Y
    - _Bug_Condition: C_M7 (joinByCode, current circle [uid], other code, target has one member)_
    - _Expected_Behavior: uid in target.memberIds, oldCircle.memberIds = []_
    - _Preservation: Property 19 (3.11 create and join when the caller has no circle)_
    - _Requirements: 2.14, 3.11_

  - [x] 28.6 Verify the M6 exploration test now passes
    - **Property 8: Expected Behavior** - Notes and memories are the newest 60
    - **IMPORTANT**: Re-run the SAME test from task 8. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.13_

  - [x] 28.7 Verify the M7 exploration test now passes
    - **Property 9: Expected Behavior** - A sole member can move to another circle
    - **IMPORTANT**: Re-run the SAME test from task 9. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.14_

  - [x] 28.8 Verify the L3 exploration test now passes
    - **Property 12: Expected Behavior** - Reactions and images match their snap's circle
    - **IMPORTANT**: Re-run the SAME test from task 12. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.17_

  - [x] 28.9 Verify the O1 exploration test now passes
    - **Property 15: Expected Behavior** - The composer reads only what it shows, once
    - **IMPORTANT**: Re-run the SAME test from task 15. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.20, 2.21_

  - [x] 28.10 Verify the rules and love-content preservation tests still pass
    - **Property 19: Preservation** - Security rules outside L3 and M7
    - **Property 21: Preservation** - Surprise pools and composer features
    - **IMPORTANT**: Re-run the SAME tests from tasks 19 and 21. Do not write new tests
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 3.10, 3.11, 3.12, 3.15_

- [x] 29. Fix the platform and relay (M1, L4)

  - [x] 29.1 Turn off backup and device transfer
    - In `AndroidManifest.xml`, set `android:allowBackup="false"` and `android:dataExtractionRules="@xml/data_extraction_rules"`
    - New `res/xml/data_extraction_rules.xml` excluding `root`, `file`, `database`, `sharedpref` and `external` (`path="."`) under both `<cloud-backup>` and `<device-transfer>`
    - _Bug_Condition: C_M1 (autoBackup, deviceTransfer)_
    - _Expected_Behavior: backupSet ∩ {sharedpref, file, root, database, external} = ∅_
    - _Preservation: Property 22 (3.17 every other manifest entry unchanged)_
    - _Requirements: 2.5, 3.17_

  - [x] 29.2 Keep tokens on `INVALID_ARGUMENT`
    - Remove `'INVALID_ARGUMENT'` from `UNREGISTERED_ERRORS` in `worker/src/fcm.js`. `NOT_FOUND` stays and 404 handling is unchanged
    - Update the existing `it.each` case in `worker/src/fcm.test.js` in this task: drop `'INVALID_ARGUMENT'` from the dead-code list and assert it is kept
    - _Bug_Condition: C_L4 (status 400, errorCode INVALID_ARGUMENT)_
    - _Expected_Behavior: dead = false, token kept_
    - _Preservation: Property 20 (3.13)_
    - _Requirements: 2.18, 3.13_

  - [x] 29.3 Verify the M1 exploration test now passes
    - **Property 3: Expected Behavior** - Credentials and widget image are not backed up
    - **IMPORTANT**: Re-run the SAME test from task 3. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.5_

  - [x] 29.4 Verify the L4 exploration test now passes
    - **Property 13: Expected Behavior** - Only true token deaths prune
    - **IMPORTANT**: Re-run the SAME test from task 13. Do not write a new test
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 2.18_

  - [x] 29.5 Verify the Worker and manifest preservation tests still pass
    - **Property 20: Preservation** - Worker sending
    - **Property 22: Preservation** - App runs exactly as before apart from backup
    - **IMPORTANT**: Re-run the SAME tests from tasks 20 and 22. Do not write new tests
    - **EXPECTED OUTCOME**: PASSES
    - _Requirements: 3.13, 3.17_

- [x] 30. Final checkpoint - Ensure all tests pass
  - Run `npm test`, `npm run test:rules`, `npm run test:integration`, `npm run test:widget-cache` and `./gradlew test` from `android/`. All 22 properties and every existing test must pass
  - Hand the manual device checks to the user, since they cannot be automated here: after sign-out the widget empties and a partner snap posts nothing; two snaps in a row each give a heads-up; an airplane-mode stall returns in under about 9 s; `adb shell bmgr backupnow com.snapit.widget` backs up nothing
  - Ask the user if questions arise
