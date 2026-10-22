# Implementation Plan: SnapIt Optimization

## Overview

This plan converts the SnapIt Optimization design into incremental coding steps. Work is sequenced strictly by phase: **P0** (security and correctness), then **P1** (optimization and dead-code removal), then **P2** (native Android widget, FCM push, and signed release).

Within P0 the canonical Snap model, build-time Firebase config, and the pure utility modules are established first, because the publish path, the realtime read path, and every render site depend on them. Property-based tests (`fast-check`, ≥100 runs) sit alongside or immediately after the modules they cover, and each references its design property with the tag `Feature: snapit-optimization, Property {number}: {property_text}`. Firestore rules are validated against the emulator with `@firebase/rules-unit-testing`.

Tasks marked with `*` are optional test tasks and may be skipped for a faster MVP. All other tasks are core implementation.

## Tasks

- [x] 1. Set up test and lint tooling
  - [x] 1.1 Configure Vitest, jsdom, ESLint flat config, and test dependencies
    - Create `vitest.config.js` with a jsdom environment and a setup file (`@testing-library/jest-dom`)
    - Create `eslint.config.js` as a flat config with `eslint-plugin-react` and `eslint-plugin-react-hooks`
    - Add dev dependencies: `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `fast-check`, `eslint` + plugins, `@firebase/rules-unit-testing`, `firebase-tools`
    - Add `test`, `test:rules`, and working `lint` scripts to `package.json` that reflect pass/fail via process exit status
    - _Requirements: 18.1, 18.2, 18.3, 18.5_

- [x] 2. Remove dead Express/WebSocket/SQLite backend
  - [x] 2.1 Delete the server backend, throwaway script, and its dependencies
    - Delete the `server/` directory (including `server/data/` and `server/uploads/`) and `test_server.js`
    - Remove `express`, `ws`, `sqlite3`, `multer`, `cors`, and `uuid` from `package.json`
    - Remove the now-dead `/api` and `/uploads` dev proxies from `vite.config.js`
    - _Requirements: 1.2, 1.3, 9.1, 18.6_

- [x] 3. Build-time Firebase configuration
  - [x] 3.1 Create the build-time config module and example env file
    - Create `src/config/env.js` exposing `firebaseEnv` and `assertFirebaseEnv()` that reads only `import.meta.env` `VITE_FIREBASE_*` variables and throws naming every missing/blank variable, so a misconfigured production build fails at module load rather than emitting a bundle
    - Create `.env.example` listing every required `VITE_FIREBASE_*` variable
    - _Requirements: 8.1, 8.2, 8.3, 8.6_
  - [x] 3.2 Write unit test for `assertFirebaseEnv`
    - Assert it throws and names every missing key (not just the first) on a blank/whitespace value
    - _Requirements: 8.2_
  - [x] 3.3 Rewrite `src/firebase.js` for env-based init
    - Initialize from `assertFirebaseEnv()`/`firebaseEnv`; remove the `localStorage` config path, the demo-mode branch, `saveFirebaseConfig`/`clearFirebaseConfig`/`isLiveFirebaseConfigured`, and the `firebase/storage` import
    - _Requirements: 1.1, 8.4, 8.5, 10.5_

- [x] 4. Canonical Snap model
  - [x] 4.1 Create `src/utils/snapModel.js`
    - Implement `normalizeSnap`, `toFirestoreSnap`, and `fromFirestoreSnap` producing the single canonical `Snap` shape; `normalizeSnap` is total (never throws), fills every field with a typed default, resolves `imageUrl` from `thumbData`/`imageData`/`image_url`, produces a valid ISO-8601 `createdAt`, and collapses unknown `filterStyle` to `normal`
    - _Requirements: 3.1, 3.2, 3.3, 3.6_
  - [x] 4.2 Write property test for snap normalization totality
    - `Feature: snapit-optimization, Property 1: Snap normalization is total`
    - _Requirements: 3.2, 3.3_
  - [x] 4.3 Write property test for snap serialization round-trip
    - `Feature: snapit-optimization, Property 2: Snap serialization round-trips`
    - _Requirements: 3.4_
  - [x] 4.4 Write unit tests for `normalizeSnap` on malformed documents
    - Cover null/undefined/non-object inputs and missing timestamps
    - _Requirements: 3.2, 3.6_

- [x] 5. Elapsed-time formatting
  - [x] 5.1 Implement pure, total `getTimeAgo` formatting
    - Format elapsed time relative to an optional reference `now`, defaulting to current time; always return a non-empty string
    - _Requirements: 3.5_
  - [x] 5.2 Write property test for elapsed-time formatting
    - `Feature: snapit-optimization, Property 9: Elapsed-time formatting is monotone and total`
    - _Requirements: 3.5_

- [x] 6. Image sizing and two-tier compression
  - [x] 6.1 Refactor `src/utils/imageOptimizer.js`
    - Extract pure `computeTargetDimensions` and `estimateBase64Bytes`; add `makeSnapPayload` producing a ≤64 KB thumb and ≤300 KB full image; make `compressImage` reject (never resolve oversized) when it cannot meet the target after the quality/scale floors
    - _Requirements: 2.4, 13.1, 13.2, 13.3, 13.4, 13.5_
  - [x] 6.2 Write property test for dimension math
    - `Feature: snapit-optimization, Property 5: Dimension scaling bounds and preserves shape`
    - _Requirements: 13.2_
  - [x] 6.3 Write property test for compression cap enforcement
    - `Feature: snapit-optimization, Property 6: Compression respects its declared cap`
    - _Requirements: 13.3, 13.5_

- [x] 7. Input sanitization and data-URL validation
  - [x] 7.1 Update `src/utils/securityValidator.js` as a UX guard
    - Keep `sanitizeInput` removing raw `<`, `>`, `"`, `'`, `/`; ensure `validateDataUrl` reports valid exactly when decoded size ≤ 5 MB and MIME ∈ {JPEG, PNG, WebP}; document that `sanitizeInput` is not idempotent and stop applying it to emails
    - _Requirements: 2.6, 2.7, 5.4_
  - [x] 7.2 Write property test for sanitization
    - `Feature: snapit-optimization, Property 7: Sanitization eliminates markup`
    - _Requirements: 2.6_
  - [x] 7.3 Write property test for MIME/size validation
    - `Feature: snapit-optimization, Property 8: Payload validation agrees with the size limit`
    - _Requirements: 2.7_

- [x] 8. Firestore security rules and indexes
  - [x] 8.1 Author `firestore.rules`, indexes, and emulator config
    - Write membership-scoped rules for `users`/`circles`/`snaps`/`snapImages`; deny reads/writes without auth; deny `snaps`/`snapImages` updates; permit deletes to members only; write `firestore.indexes.json` with the composite `snaps(circleId ASC, createdAt DESC)` index; add `firebase.json` and `.firebaserc` for the emulator
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9_
  - [x] 8.2 Write rules emulator test for membership-scoped reads
    - `Feature: snapit-optimization, Property 10: Non-members cannot read a circle's snaps`
    - _Requirements: 6.1, 6.2, 6.8, 18.4_
  - [x] 8.3 Write rules emulator test for sender-id forgery
    - `Feature: snapit-optimization, Property 11: A snap's sender cannot be forged`
    - _Requirements: 6.3_
  - [x] 8.4 Write rules emulator test for `memberIds` join constraint
    - `Feature: snapit-optimization, Property 12: Joining a circle cannot remove or add other members`
    - _Requirements: 6.6_

- [x] 9. Firestore-only service layer
  - [x] 9.1 Rewrite auth and circle operations in `src/utils/firebaseService.js`
    - Implement `signUp`/`signIn`/`signOutUser`/`subscribeAuthState`, `createCircle`/`joinCircleByCode`/`subscribeCircles`; remove all Express fallbacks (A1) and the dead `subscribeToCircleSnaps`/`subscribeToAuthState` (A3); pass emails to Firebase Auth unmodified (A7); reject unauthenticated reads/writes; use `onSnapshot` for realtime with SDK auto-reconnect
    - _Requirements: 1.1, 1.4, 1.5, 1.6, 4.1, 5.1, 5.4, 15.1, 15.2, 15.3, 15.6_
  - [x] 9.2 Implement the publish and realtime read paths
    - Implement `publishSnap` (one `snaps/{id}` + one `snapImages/{id}` sharing an id, `senderId == auth.uid`, sanitized caption truncated to 140, reject oversized image, surface failures as rejected promises with no fabricated success, no orphaned snap doc); implement `subscribeLatestSnap`, `subscribeSnapHistory` (≤50 metadata+thumb), and `loadFullImage` (on-demand, thumb fallback)
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.8, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_
  - [x] 9.3 Write unit tests for service error paths
    - Assert rejected promise on write failure with no fabricated object; assert `loadFullImage` falls back to thumb on missing image doc
    - _Requirements: 2.5, 4.6_

- [x] 10. Enforced authentication UI
  - [x] 10.1 Update `src/components/AuthModal.jsx`
    - Remove the demo-mode success branch; reject empty/whitespace email or password without calling Firebase Auth while retaining entered values; surface real Firebase rejection reasons and stay on the sign-in view; establish a session only on Firebase success
    - _Requirements: 5.2, 5.3, 5.5, 5.6, 5.7_

- [x] 11. React hooks for auth, circle, and latest snap
  - [x] 11.1 Create `src/hooks/useAuth.js`
    - Expose `{ user, loading }` backed by `subscribeAuthState`
    - _Requirements: 5.6, 10.6_
  - [x] 11.2 Create `src/hooks/useCircle.js`
    - Bootstrap the user's first (earliest-created) circle; expose create/join state and prompt when the user belongs to no circle
    - _Requirements: 10.6, 15.4, 15.5_
  - [x] 11.3 Create `src/hooks/useLatestSnap.js`
    - Attach `subscribeLatestSnap` with cleanup on unsubscribe; retain last data and expose error on listener failure; auto-resume via the SDK on disconnect
    - _Requirements: 1.6, 4.2, 4.3, 4.7, 4.8, 10.6_

- [x] 12. Camera stream lifecycle and publish wiring
  - [x] 12.1 Fix `src/components/CameraSnap.jsx`
    - Hold the stream in a ref and stop all tracks on unmount and before acquiring a new stream (single instance, single active stream); on `getUserMedia` rejection or a 10s acquisition timeout, show an error, a gallery-picker fallback, and a retry control while preserving any captured snap; emit thumb+full via `makeSnapPayload` and publish through `publishSnap`
    - _Requirements: 2.1, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 13.1_

- [x] 13. Render snaps through the canonical model
  - [x] 13.1 Update `src/components/HomeScreenWidget.jsx`
    - Read the canonical `Snap` only; wrap in `React.memo`; keep it as an in-app preview with no simulation controls
    - _Requirements: 3.1, 9.5_
  - [x] 13.2 Update `src/components/SnapGallery.jsx`
    - Use `subscribeSnapHistory` and `loadFullImage` (on tile tap) with canonical fields; remove `/api/...` reads
    - _Requirements: 3.1, 4.4, 4.5_
  - [x] 13.3 Update `src/components/CircleManager.jsx`
    - Use `createCircle`/`joinCircleByCode`, display the 6-char `inviteCode`, operate single-circle with no switching UI, and surface join errors while preserving state
    - _Requirements: 3.1, 15.1, 15.2, 15.4, 15.5, 15.6_

- [x] 14. App shell wiring (P0)
  - [x] 14.1 Rewrite `src/App.jsx` shell and remove dead paths
    - Delete the WebSocket effect and the header user-switcher and Firebase-config button; wire `useAuth`/`useCircle`/`useLatestSnap`; render the single-circle home/gallery/circle views and the create-or-join prompt
    - _Requirements: 1.2, 1.6, 5.3, 15.5_

- [x] 15. Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Remove demo scaffolding and dead utilities (P1)
  - [x] 16.1 Delete simulators, config modal, pruner stub, and seeded profiles
    - Delete `DualDeviceSimulator.jsx`, `FCMPushSimulator.jsx`, `FirebaseConfigModal.jsx`, and `src/utils/storagePruner.js`; remove seeded demo user profiles; confirm the build resolves no references to removed modules
    - _Requirements: 9.2, 9.3, 9.4, 9.6_

- [x] 17. Timer-safe toasts (P1)
  - [x] 17.1 Create `src/hooks/useToast.js`
    - Keep at most one pending timer per instance; on `showToast`, clear any pending timer, replace the message, and start a single 3000 ms timer; clear on elapse and on unmount with no post-unmount state update
    - _Requirements: 12.1, 12.2, 12.3, 12.4_
  - [x] 17.2 Write unit test for toast timer behavior
    - `Feature: snapit-optimization, Property 13: Toasts keep at most one live timer`
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

- [x] 18. Snap retention pruning (P1)
  - [x] 18.1 Create `src/utils/prune.js`
    - Implement pure `selectSnapsToPrune` (deterministic newest-kept partition) and `pruneCircle` deleting both `snaps/{id}` and `snapImages/{id}` down to the quota (default 30)
    - _Requirements: 14.1, 14.3, 14.4, 14.5_
  - [x] 18.2 Wire `pruneCircle` into `publishSnap`
    - Call prune best-effort after a successful publish; on prune failure, log, keep the just-published snap, and complete the publish successfully
    - _Requirements: 14.1, 14.2_
  - [x] 18.3 Write property test for prune partition
    - `Feature: snapit-optimization, Property 3: Pruning is a partition that keeps the newest`
    - _Requirements: 14.3_
  - [x] 18.4 Write property test for prune idempotence
    - `Feature: snapit-optimization, Property 4: Pruning is idempotent`
    - _Requirements: 14.5_

- [x] 19. Code splitting, bundle size, and state migration (P1)
  - [x] 19.1 Configure `manualChunks` and bundle limits in `vite.config.js`
    - Split `react`/`react-dom` and `firebase/*` into vendor chunks; set `chunkSizeWarningLimit`; keep initial-route JS ≤250 KB gzip and total JS ≤600 KB gzip with no `firebase/storage` import
    - _Requirements: 10.1, 10.3, 10.4, 10.5_
  - [x] 19.2 Lazy-load cold tabs and finish state migration in `src/App.jsx`
    - `React.lazy` + `Suspense` for `SnapGallery` and `CircleManager` with a loading indicator and a 10s load-failure error/retry that retains the current view; remove the simulator tabs; use `useToast`; hold no local auth/circle/snap/toast state
    - _Requirements: 9.2, 10.2, 10.6, 10.7, 10.8_

- [x] 20. Offline-safe fonts (P1)
  - [x] 20.1 Switch to a system font stack
    - Remove the `preconnect`/`preload`/blocking font stylesheet links from `index.html`; set `fontFamily.sans` to a system stack in `tailwind.config.js` so no font files are downloaded
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

- [x] 21. Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

- [x] 22. Enable FCM messaging and token registration (P2 — native)
  - [x] 22.1 Add FCM messaging dependency and register device tokens
    - Add `firebase-messaging` (via `firebase-bom`) to `android/app/build.gradle` and apply the google-services plugin; record the device FCM token onto `users/{uid}.fcmTokens` at sign-in in the service layer
    - _Requirements: 16.2_

- [x] 23. Native home screen widget provider (P2 — native, high-risk)
  - [x] 23.1 Implement `SnapWidgetProvider` and its resources
    - Create `android/app/src/main/java/com/snapit/widget/SnapWidgetProvider.java`, the `RemoteViews` layout `res/layout/widget_snap.xml`, and the `appwidget-provider` metadata `res/xml/snap_widget_info.xml`; render sender, caption, time, and image read from the private files dir/SharedPreferences
    - _Requirements: 16.1_

- [x] 24. Native FCM receiver service (P2 — native, high-risk)
  - [x] 24.1 Implement `SnapMessagingService`
    - Create `android/app/src/main/java/com/snapit/widget/SnapMessagingService.java` that on a data message fetches the thumbnail by `snapId`, atomically writes the image file, publishes metadata to SharedPreferences, and updates the widget as one committed unit; no-op when `snapId` matches the persisted snap; retry the fetch up to 3 times with a 10s timeout and leave state unchanged on final failure
    - _Requirements: 16.3, 16.4, 16.5, 16.8_
  - [x] 24.2 Write test for widget-cache atomicity and idempotence
    - `Feature: snapit-optimization, Property 14: Widget cache updates are atomic and idempotent`
    - _Requirements: 16.4, 16.5_

- [x] 25. Foreground widget-cache sync backstop (P2)
  - [x] 25.1 Refresh the widget cache on app foreground
    - In `useLatestSnap.js` (or an app-foreground effect), write the latest snap to the widget cache when the app returns to the foreground, as the backstop for a missed push
    - _Requirements: 16.6_

- [x] 26. WorkManager polling fallback (P2 — native)
  - [x] 26.1 Implement the periodic widget-refresh worker
    - Add a WorkManager periodic worker (interval ≥15 minutes) that refreshes the widget as the documented no-Blaze fallback
    - _Requirements: 16.7_

- [x] 27. FCM fan-out Cloud Function (P2 — high-risk)
  - [x] 27.1 Implement `onSnapCreated` fan-out
    - Create `functions/index.js` and `functions/package.json`; on `snaps/{id}` create, send a data-only, high-priority FCM message carrying `snapId` (fetch-by-id variant) to every circle member except the sender
    - _Requirements: 16.2_

- [x] 28. Signed release build and hardened manifest (P2 — high-risk)
  - [x] 28.1 Configure signing, minification, and manifest hardening
    - Add `signingConfigs.release` sourced from `keystore.properties` with `minifyEnabled true` and `shrinkResources true` in `android/app/build.gradle`; switch `build:apk` to `assembleRelease` in `package.json`; in `AndroidManifest.xml` disable cleartext for release, drop `WRITE_EXTERNAL_STORAGE`/`READ_EXTERNAL_STORAGE`, add `POST_NOTIFICATIONS`, and register the widget `receiver` and messaging `service`; add `android/keystore.properties.example` (real keystore untracked); fail the release build with an error when signing config is missing/invalid
    - _Requirements: 16.1, 16.3, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7_

- [x] 29. Final checkpoint
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test tasks and can be skipped for a faster MVP.
- Phases are strictly ordered P0 → P1 → P2. P2 tasks (22–28) are the largest and riskiest: native Java (widget provider, messaging service, WorkManager), a Cloud Function, and the signed release/manifest hardening.
- Property tests use `fast-check` with ≥100 runs; rules tests use `@firebase/rules-unit-testing` against the Firestore emulator. Each references its design property with the `Feature: snapit-optimization, Property {number}: {property_text}` tag (Requirement 18.5).
- `publishSnap` is complete and functional in P0; P1 task 18.2 adds the best-effort prune call, so no orphaned code is left between phases.
- Bundle budgets (Requirements 10.3/10.4) are measured as gzipped transfer size, per the design's Performance Considerations.
- Manual, non-coding steps are intentionally out of scope as tasks: obtaining `google-services.json` from the Firebase console, enabling the Blaze plan, deploying rules/indexes/functions, generating the release keystore, and setting a budget alert. Perform these outside this plan.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "3.1", "4.1", "5.1", "6.1", "7.1", "8.1"] },
    { "id": 1, "tasks": ["2.1", "3.2", "3.3", "4.2", "4.3", "4.4", "5.2", "6.2", "6.3", "7.2", "7.3", "8.2", "8.3", "8.4"] },
    { "id": 2, "tasks": ["9.1"] },
    { "id": 3, "tasks": ["9.2"] },
    { "id": 4, "tasks": ["9.3", "10.1", "11.1", "11.2", "11.3", "12.1", "13.1", "13.2", "13.3"] },
    { "id": 5, "tasks": ["14.1"] },
    { "id": 6, "tasks": ["16.1", "17.1", "18.1", "19.1", "20.1"] },
    { "id": 7, "tasks": ["17.2", "18.2", "18.3", "18.4", "19.2"] },
    { "id": 8, "tasks": ["22.1", "23.1", "27.1"] },
    { "id": 9, "tasks": ["24.1", "25.1", "26.1"] },
    { "id": 10, "tasks": ["24.2", "28.1"] }
  ]
}
```
