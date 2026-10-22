# Requirements Document

## Introduction

SnapIt is a private live-photo widget app for two people: one person snaps a photo and it appears on the other person's Android home screen. The current repository carries two parallel backends (an unauthenticated Express + WebSocket + SQLite server and a partially wired Firebase path), a large amount of browser-demo scaffolding, and several defects that make the app broken or unsafe on a real device.

These requirements are derived from the approved design document and encode its accepted decisions and confirmed defect fixes. The decisions are fixed, not open questions:

- **D1 — Firebase only.** Standardize on Firebase; delete the Express/WebSocket/SQLite server backend.
- **D2 — Delete demo scaffolding.** Remove the demo simulators (DualDeviceSimulator, FCMPushSimulator), the demo user-switcher, and the demo auth bypass.
- **D3 — Keep circles, single-circle UI.** Keep the circle data model for pairing the two users, but drop the multi-circle switching UI.
- **D4 — Instant push via Blaze + Cloud Function.** Use Firebase Blaze plus one Cloud Function for instant FCM push, with a WorkManager polling fallback documented.
- **D5 — Real native widget.** Build a real native Android home screen widget (P2), Java in the repo.

The work is sequenced into three phases: **P0** (security and correctness — the app is unsafe or broken without these), **P1** (optimization and dead-code removal), and **P2** (the real home screen widget and push). Each requirement below is tagged with its phase.

## Glossary

- **SnapIt_App**: The React application running inside the Capacitor Android WebView.
- **Firebase_Service**: The Firestore-only service layer (`src/utils/firebaseService.js`) that owns authentication, circles, and snap read/write operations.
- **Snap_Model**: The module (`src/utils/snapModel.js`) that normalizes and serializes snaps to a single canonical shape.
- **Snap**: The canonical in-app snap object with fields `id`, `circleId`, `senderId`, `senderName`, `imageUrl`, `caption`, `filterStyle`, and `createdAt`.
- **Security_Rules**: The Firestore security rules (`firestore.rules`) enforced server-side by Firebase.
- **Auth_Module**: The authentication surface (`src/firebase.js` init and `AuthModal.jsx`) for email/password sign-in and sign-up.
- **Camera_Component**: The camera capture component (`src/components/CameraSnap.jsx`).
- **Toast_Manager**: The timer-safe toast hook (`src/hooks/useToast.js`).
- **Image_Optimizer**: The image sizing and compression module (`src/utils/imageOptimizer.js`).
- **Prune_Module**: The snap retention module (`src/utils/prune.js`).
- **Config_Module**: The build-time Firebase configuration module (`src/config/env.js`).
- **Build_System**: The Vite build configuration (`vite.config.js`) and produced bundles.
- **Widget_Provider**: The native Android home screen widget provider (`SnapWidgetProvider.java`) and its `RemoteViews` layout.
- **Messaging_Service**: The native Android FCM receiver (`SnapMessagingService.java`).
- **FCM_Function**: The Cloud Function (`functions/index.js`) that fans out FCM messages when a snap is created.
- **Test_Suite**: The Vitest / fast-check / rules-emulator test configuration and test files.
- **Circle**: A Firestore document pairing users via a `memberIds` array and a 6-character invite code.
- **Quota (SNAP_QUOTA)**: The maximum number of snaps retained per circle (default 30).

## Requirements

### Requirement 1: Single Firebase Backend (P0)

**User Story:** As a maintainer, I want exactly one backend, so that there is a single code path to reason about and no unauthenticated server on the network.

**Rationale:** D1. Deleting the Express/WebSocket/SQLite backend resolves the unauthenticated API (issue 1), the unreachable-on-device socket (issue 3), the missing reconnect (issue 4), the synchronous base64 disk write (issue 5), and the broken publish route and missing index (defects A1, A6).

#### Acceptance Criteria

1. THE SnapIt_App SHALL use Firebase (Firebase Auth and Firestore) as its only backend for authentication, circles, and snaps.
2. THE SnapIt_App SHALL contain no Express server, WebSocket client, or SQLite code.
3. THE SnapIt_App SHALL declare no dependency on `express`, `ws`, `sqlite3`, `multer`, `cors`, or `uuid`.
4. WHERE realtime updates are required, THE Firebase_Service SHALL use Firestore `onSnapshot` listeners rather than a hand-rolled WebSocket connection.
5. IF a request to read or write circles or snaps is made without an authenticated Firebase Auth session, THEN THE Firebase_Service SHALL reject the request, return no circle or snap data, and leave stored data unchanged.
6. IF an active Firestore `onSnapshot` listener loses its connection, THEN THE Firebase_Service SHALL automatically re-establish the listener and resume delivering updates without requiring the user to restart the app or manually reconnect.

### Requirement 2: Working Snap Publish Path (P0)

**User Story:** As a user, I want a snap I send to actually persist and be delivered, so that the other person receives the photo instead of a false success message.

**Rationale:** Fixes defect A1 (broken publish route, camelCase/snake_case mismatch, swallowed 404, fabricated local object) and issue 5. Relates to Property 6 and Property 8.

#### Acceptance Criteria

1. WHEN a user publishes a snap, THE Firebase_Service SHALL write exactly one `snaps/{id}` document and exactly one `snapImages/{id}` document that share the same `id`.
2. WHEN a user publishes a snap, THE Firebase_Service SHALL set `senderId` on the snap document to the authenticated user's uid.
3. WHEN a user publishes a snap, THE Firebase_Service SHALL store the caption as the sanitized caption truncated to 140 characters, with the truncation measured after sanitization, and SHALL store an empty string when the caption is empty or null.
4. IF a snap image exceeds the 300 KB full-image cap after maximum compression, THEN THE Image_Optimizer SHALL reject the publish with an error indicating both the measured size and the allowed cap rather than returning an oversized payload.
5. IF a snap write is rejected by Firebase, THEN THE Firebase_Service SHALL surface the failure to the caller as a rejected promise and SHALL return no fabricated success object.
6. WHEN a user submits a caption, THE Firebase_Service SHALL remove raw `<`, `>`, `"`, `'`, and `/` characters from the stored caption. **(Property 7)**
7. WHEN an image data URL is submitted for publishing, THE Image_Optimizer SHALL report the image as valid exactly when its decoded size is at or below the 5 MB cap and its MIME type is one of the allowed types JPEG, PNG, or WebP, and SHALL report invalid for any disallowed MIME type regardless of size. **(Property 8)**
8. IF the `snaps/{id}` write succeeds but the `snapImages/{id}` write fails, THEN THE Firebase_Service SHALL surface the failure and SHALL not leave a snap document without its corresponding image document.

### Requirement 3: Canonical Snap Data Model (P0)

**User Story:** As a user, I want every snap to render with its image, sender, and time, so that widgets and gallery tiles are never blank.

**Rationale:** Fixes defect A2 (field-shape mismatch between backends). Relates to Property 1, Property 2, and Property 9.

#### Acceptance Criteria

1. THE SnapIt_App SHALL read snap data only through the canonical `Snap` shape produced by the Snap_Model and SHALL not read raw Firestore fields directly.
2. WHEN the Snap_Model normalizes a Firestore document, THE Snap_Model SHALL return a `Snap` in which every declared field is present and of its declared type, without throwing, for any input including null, undefined, or non-object values, using an empty-string default for any missing or wrongly-typed string field. **(Property 1)**
3. WHEN the Snap_Model normalizes a document, THE Snap_Model SHALL set `id` equal to the provided document id or an empty string when no source value is present, SHALL set `imageUrl` from the first available of `thumbData`, `imageData`, or `image_url` or an empty string when none is present, SHALL set `createdAt` to a valid ISO-8601 string, and SHALL collapse any unrecognized `filterStyle` value to `normal`. **(Property 1)**
4. WHEN a canonical `Snap` is serialized with `toFirestoreSnap` and read back with `fromFirestoreSnap`, THE Snap_Model SHALL produce a `Snap` equal to the original on every field except `imageUrl`, which SHALL equal the thumb. **(Property 2)**
5. WHEN elapsed time is formatted for two timestamps at or before a given reference time, or the current time when no reference time is provided, THE SnapIt_App SHALL format the older timestamp with a time unit no smaller than that of the more recent timestamp, and SHALL produce a non-empty string for every input. **(Property 9)**
6. IF the source timestamp is missing, null, or unparseable, THEN THE Snap_Model SHALL set `createdAt` to the normalization time as a valid ISO-8601 string.

### Requirement 4: Firebase Realtime Read Path (P0)

**User Story:** As a user, I want the latest snap and the gallery to update live, so that a photo the other person sends appears without me refreshing.

**Rationale:** Fixes defect A3 (Firebase mode had no realtime receive path; `subscribeToCircleSnaps` was never imported).

#### Acceptance Criteria

1. THE Firebase_Service SHALL expose `subscribeLatestSnap`, `subscribeSnapHistory`, and `subscribeCircles` functions backed by Firestore listeners.
2. WHEN a snap is created in a circle the user belongs to, THE Firebase_Service SHALL deliver the new snap to the subscribed `subscribeLatestSnap` callback within 3 seconds.
3. WHEN a component unsubscribes from snaps using the returned unsubscribe function, THE Firebase_Service SHALL make no further invocations of that callback.
4. WHEN the gallery loads snap history, THE Firebase_Service SHALL provide snap metadata and thumbnails for at most the 50 most recent snaps without loading full-size image data.
5. WHEN a user opens a snap for detail viewing, THE Firebase_Service SHALL load the full-size image on demand via `loadFullImage`, resolving or failing within 5 seconds.
6. IF a snap's full-size image document is missing, THEN THE Firebase_Service SHALL fall back to the thumbnail and complete the read without raising an error.
7. WHEN a snap is created in a circle the user does not belong to, THE Firebase_Service SHALL exclude that snap from the user's `subscribeLatestSnap` callback.
8. IF a listener attach or read fails, THEN THE Firebase_Service SHALL indicate the error and retain the last delivered data.

### Requirement 5: Enforced Authentication Without Demo Bypass (P0)

**User Story:** As a user, I want sign-in to require real credentials, so that no one can enter the app or impersonate a user without authenticating.

**Rationale:** Fixes issue 10 (demo user-switcher and unconditional demo-mode auth bypass) and defect A7 (emails corrupted by HTML escaping).

#### Acceptance Criteria

1. THE Auth_Module SHALL authenticate users only through Firebase Auth email/password.
2. THE Auth_Module SHALL contain no demo-mode branch that returns success for arbitrary credentials.
3. THE SnapIt_App SHALL contain no header user-switcher that changes the active user without authentication.
4. WHEN a user signs up or signs in, THE Auth_Module SHALL pass the email address to Firebase Auth exactly as entered, with the raw `<`, `>`, `"`, `'`, `&`, and `/` characters unmodified and not replaced by HTML entities.
5. IF the submitted email field or password field is empty or contains only whitespace, THEN THE Auth_Module SHALL reject the submission with an error message indicating which required field is missing, SHALL NOT call Firebase Auth, and SHALL retain any entered values in the form.
6. WHEN Firebase Auth accepts a sign-in or sign-up, THE Auth_Module SHALL establish an authenticated session for the returned uid and grant access to the app.
7. IF Firebase Auth rejects a sign-in or sign-up, THEN THE Auth_Module SHALL display an error message describing the Firebase rejection reason, SHALL NOT establish an authenticated session, and SHALL retain the user on the sign-in view.

### Requirement 6: Membership-Scoped Security Rules (P0)

**User Story:** As a user, I want only my paired partner and me to read and write our snaps, so that no other account can access our photos.

**Rationale:** The structural fix for issue 1. Relates to Property 10, Property 11, and Property 12.

#### Acceptance Criteria

1. THE Security_Rules SHALL allow a read of a `circles`, `snaps`, or `snapImages` document only when the requesting uid is a member of the associated circle, where a uid is a member exactly when it is present in the `memberIds` array of the circle whose id equals the document's `circleId` (for `snaps` and `snapImages`) or the `memberIds` array of the circle document itself (for `circles`). **(Property 10)**
2. IF a uid that is not a member of a circle, per the membership definition in criterion 1, attempts to read that circle's `circles`, `snaps`, or `snapImages` documents, THEN THE Security_Rules SHALL deny the read. **(Property 10)**
3. WHEN a snap is created, THE Security_Rules SHALL require the document's `senderId` to equal the authenticated uid and SHALL deny any create where `senderId` differs, regardless of circle membership. **(Property 11)**
4. WHEN a snap is created, THE Security_Rules SHALL require the authenticated uid to be a member of the target circle.
5. THE Security_Rules SHALL deny all updates to `snaps` and `snapImages` documents.
6. WHEN a user updates a circle's `memberIds`, THE Security_Rules SHALL accept the update only if the resulting list equals the original list plus the caller's own uid, and SHALL deny every other resulting list. **(Property 12)**
7. THE SnapIt_App SHALL include a `firestore.indexes.json` declaring a composite index on `snaps(circleId ASC, createdAt DESC)`.
8. IF a request has no authenticated uid, THEN THE Security_Rules SHALL deny all reads and writes.
9. THE Security_Rules SHALL permit deletes of `snaps` and `snapImages` documents only by circle members, supporting the pruning in Requirement 14.

### Requirement 7: Correct Camera Stream Lifecycle (P0)

**User Story:** As a user, I want the camera to release itself when I leave the screen, so that a single working camera stream is used and nothing leaks.

**Rationale:** Fixes defect A4 (two simultaneous camera streams via DualDeviceSimulator) and defect A5 (stream never stopped on unmount).

#### Acceptance Criteria

1. THE SnapIt_App SHALL render at most one Camera_Component instance at any time.
2. THE SnapIt_App SHALL hold at most one active camera media stream at any time.
3. WHEN the Camera_Component unmounts, THE Camera_Component SHALL stop every media stream track it acquired such that each track's `readyState` becomes `ended`.
4. WHEN the Camera_Component acquires a media stream, THE Camera_Component SHALL retain the stream in a reference accessible to its cleanup path, and SHALL stop all tracks of any previously acquired stream before retaining the new one.
5. IF `getUserMedia` is rejected, THEN THE Camera_Component SHALL display an error indication describing the failure, SHALL present a gallery-picker fallback control and a retry control, and SHALL preserve any snap already captured, rather than rendering a non-functional camera preview.
6. WHEN the Camera_Component requests a media stream, IF the stream has not been acquired within 10 seconds, THEN THE Camera_Component SHALL treat the request as failed and present the gallery-picker fallback control and a retry control.

### Requirement 8: Build-Time Firebase Configuration (P0)

**User Story:** As a maintainer, I want Firebase configuration supplied at build time, so that the app cannot ship in a bypassable demo mode and fails loudly when misconfigured.

**Rationale:** Removes the runtime config modal and the demo-mode branch; supports issue 10.

#### Acceptance Criteria

1. THE Config_Module SHALL read Firebase configuration exclusively from `import.meta.env`, using the `VITE_FIREBASE_*` variables, and SHALL treat the required set as the `VITE_FIREBASE_*` variables enumerated in `.env.example`.
2. IF, at module load, any required `VITE_FIREBASE_*` variable is absent, an empty string, or whitespace-only, THEN THE Config_Module SHALL throw an error that names every such missing variable rather than only the first, and SHALL leave the Firebase configuration uninitialized.
3. WHEN the error in criterion 2 is thrown during a production build, THE Build_System SHALL terminate the build with a non-successful outcome rather than producing a bundle.
4. THE SnapIt_App SHALL contain no runtime Firebase-config modal.
5. THE SnapIt_App SHALL not read Firebase configuration from `localStorage` or any other runtime source.
6. THE SnapIt_App SHALL provide a `.env.example` file that lists every required `VITE_FIREBASE_*` variable named in criterion 1.

### Requirement 9: Removal of Dead Backend and Demo Scaffolding (P1)

**User Story:** As a maintainer, I want the dead server, throwaway scripts, and demo components removed, so that the codebase reflects only what ships to two phones.

**Rationale:** D1 and D2.

#### Acceptance Criteria

1. THE SnapIt_App SHALL not contain the `server/` directory or `test_server.js`.
2. THE SnapIt_App SHALL not contain `DualDeviceSimulator.jsx`, `FCMPushSimulator.jsx`, or `FirebaseConfigModal.jsx`.
3. THE SnapIt_App SHALL not contain the orphaned `utils/storagePruner.js` stub.
4. THE SnapIt_App SHALL contain no seeded demo user profile records and no UI control that switches the active user without Firebase Auth.
5. THE SnapIt_App SHALL retain `HomeScreenWidget.jsx` as an in-app preview that renders the current latest `Snap` via the canonical Snap_Model and contains no simulation or demo-mode controls.
6. WHEN a build runs after the removals, THE Build_System SHALL resolve no references to the removed modules and SHALL complete without unresolved-reference errors.

### Requirement 10: Code Splitting and Bundle Size (P1)

**User Story:** As a user on a phone, I want the app to load a small initial bundle, so that startup is fast and works on cellular.

**Rationale:** Fixes issue 7 (all state and tabs statically loaded) and issue 9 (928 KB single chunk).

#### Acceptance Criteria

1. THE Build_System SHALL split `react`/`react-dom` and `firebase/*` into separate vendor chunks via `manualChunks`.
2. THE SnapIt_App SHALL lazy-load the `SnapGallery` and `CircleManager` tabs via `React.lazy` such that neither tab's code is present in the initial route bundle.
3. THE Build_System SHALL produce an initial-route JavaScript payload, measured as the total gzipped transfer size of all JavaScript chunks loaded for the initial route, of at most 250 KB.
4. THE Build_System SHALL produce a total JavaScript payload, measured as the sum of the gzipped transfer sizes of all emitted JavaScript chunks, of at most 600 KB.
5. THE Build_System SHALL not import `firebase/storage`.
6. THE SnapIt_App SHALL manage the state currently held in `App.jsx` exclusively through dedicated hooks (`useAuth`, `useCircle`, `useLatestSnap`, `useToast`), such that `App.jsx` holds no local state for authentication, circle, latest snap, or toast concerns.
7. WHEN a user selects the `SnapGallery` or `CircleManager` tab and its lazy-loaded chunk has not yet finished loading, THE SnapIt_App SHALL display a loading indicator until the chunk finishes loading.
8. IF a lazy-loaded tab chunk fails to load within 10 seconds, THEN THE SnapIt_App SHALL display an error message indicating the tab could not be loaded and provide a retry action, while retaining the currently displayed view.

### Requirement 11: Offline-Safe Fonts (P1)

**User Story:** As a user, I want text to render instantly and offline, so that the app does not block on a network font request.

**Rationale:** Fixes issue 11 (render-blocking Google Fonts request).

#### Acceptance Criteria

1. THE SnapIt_App SHALL render all text using a system font stack composed only of fonts already installed on the host operating system, requiring zero downloaded font files.
2. THE SnapIt_App SHALL issue zero network requests for font resources at any time during and after page load, such that first paint does not wait on any font request.
3. THE `index.html` SHALL contain no `preconnect` link, no `preload` link, and no blocking stylesheet `link` referencing a font-hosting origin, including Google Fonts (`fonts.googleapis.com` and `fonts.gstatic.com`).
4. WHILE the device has no network connectivity, THE SnapIt_App SHALL render all text using the system font stack with no font-load-induced layout shift and no unresolved or fallback-to-blank text.

### Requirement 12: Timer-Safe Toasts (P1)

**User Story:** As a user, I want toast messages to display fully and never cause errors, so that rapid snaps do not truncate messages or update unmounted components.

**Rationale:** Fixes issue 8 (toast `setTimeout` never cleared). Relates to Property 13.

#### Acceptance Criteria

1. THE Toast_Manager SHALL keep at most one pending timer per hook instance at any moment. **(Property 13)**
2. WHEN a new toast message is shown, THE Toast_Manager SHALL clear any pending timer, replace any in-flight message, and start a single 3000 ms display timer. **(Property 13)**
3. WHEN a toast's 3000 ms display timer elapses, THE Toast_Manager SHALL clear the message and leave no pending timer. **(Property 13)**
4. WHEN the component using the Toast_Manager unmounts, THE Toast_Manager SHALL clear any pending timer and SHALL trigger no state update after unmount. **(Property 13)**

### Requirement 13: Two-Tier Image Compression With Enforced Caps (P1)

**User Story:** As a user, I want images compressed to a small thumbnail and a bounded full image, so that realtime updates are cheap and writes stay within quota.

**Rationale:** Fixes issue 9 payload concerns and supports the Firestore base64 storage model. Relates to Property 5 and Property 6.

#### Acceptance Criteria

1. WHEN an image is captured, THE Image_Optimizer SHALL produce via `makeSnapPayload` a thumbnail whose estimated encoded size is at or below 64 KB (65,536 bytes) and a full image whose estimated encoded size is at or below 300 KB (307,200 bytes).
2. WHEN target dimensions are computed for a positive width, height, and maximum, THE Image_Optimizer SHALL return integer dimensions at or below the maximum, at least 1 on each axis, equal to the input when the input already fits, and with the aspect ratio preserved such that `|result.width / result.height − w / h| ≤ 2 / min(result.width, result.height)`. **(Property 5)**
3. WHEN `compressImage` is given an image and a target byte size, THE Image_Optimizer SHALL return a payload whose estimated encoded size is at or below the target byte size, and SHALL never resolve with a payload whose estimated encoded size exceeds the target byte size. **(Property 6)**
4. IF `makeSnapPayload` cannot produce a thumbnail at or below 64 KB (65,536 bytes) or a full image at or below 300 KB (307,200 bytes) after maximum compression, THEN THE Image_Optimizer SHALL reject with an error indicating the measured encoded size versus the allowed size and SHALL not resolve with any payload.
5. IF `compressImage` cannot reduce a payload's estimated encoded size to at or below the target byte size after maximum compression, THEN THE Image_Optimizer SHALL reject with an error indicating the measured encoded size versus the target size rather than resolving with a payload. **(Property 6)**

### Requirement 14: Snap Retention Pruning (P1)

**User Story:** As a maintainer, I want old snaps and their images pruned automatically, so that a circle's Firestore storage stays bounded.

**Rationale:** Fixes issue 6 (orphaned no-op `storagePruner.js`). Relates to Property 3 and Property 4.

#### Acceptance Criteria

1. WHEN a snap is published successfully, THE Prune_Module SHALL prune the circle to at most the configured Quota (default 30).
2. IF pruning fails during a publish, THEN THE Firebase_Service SHALL log the failure, leave the just-published snap intact, and complete the publish successfully.
3. WHEN pruning selects snaps to delete for a list of snaps and a quota `q ≥ 0`, THE Prune_Module SHALL produce a pruned set and a retained set that are disjoint, whose union is the input, where the retained set has size `min(list size, q)` and every retained snap is at least as new as every pruned snap. **(Property 3)**
4. WHEN a snap is pruned, THE Prune_Module SHALL delete both the `snaps/{id}` document and its corresponding `snapImages/{id}` document.
5. WHEN pruning is applied to a list and then applied again to the result with the same quota, THE Prune_Module SHALL remove nothing on the second pass. **(Property 4)**

### Requirement 15: Single-Circle Pairing UI (P1)

**User Story:** As one of two users, I want a one-time invite-code pairing and no circle switching, so that pairing is simple and the app always operates on our shared circle.

**Rationale:** D3.

#### Acceptance Criteria

1. THE Firebase_Service SHALL expose `createCircle` and `joinCircleByCode` functions.
2. WHEN a user creates a circle, THE Firebase_Service SHALL generate an invite code of 6 uppercase alphanumeric characters that is unique among existing circles and SHALL display it.
3. WHEN a user joins with a valid invite code, where a valid invite code is one matching an existing circle, THE Firebase_Service SHALL append the user's uid to that circle's `memberIds` and SHALL cap the circle at 2 members.
4. THE SnapIt_App SHALL operate on the user's first circle, defined as the earliest-created circle the user belongs to, and SHALL not present a multi-circle switching UI.
5. WHILE the user belongs to no circle, THE SnapIt_App SHALL prompt the user to create or join a circle.
6. IF an invite code is malformed, unknown, or the target circle is already full, THEN THE Firebase_Service SHALL surface an error and preserve the current view and state.

### Requirement 16: Native Android Widget and Push Wake-Up (P2)

**User Story:** As a user, I want a real home screen widget that updates when my partner sends a photo, so that the snap appears on my home screen without opening the app.

**Rationale:** Fixes issue 12 (push simulated only, no widget provider). D4 and D5. Relates to Property 14.

#### Acceptance Criteria

1. THE Widget_Provider SHALL be a native Android `AppWidgetProvider` registered in the manifest with an `appwidget-provider` metadata definition and a `RemoteViews` layout.
2. WHEN a snap is created, THE FCM_Function SHALL send a data-only FCM message to every circle member other than the sender.
3. WHEN the Messaging_Service receives a snap FCM message, THE Messaging_Service SHALL fetch the thumbnail identified by `snapId`, and upon successful fetch SHALL atomically write the image file, publish the snap metadata to SharedPreferences, and update the widget as a single committed unit.
4. WHEN the Messaging_Service processes a sequence of incoming snap payloads, THE Messaging_Service SHALL leave the widget's persisted state either fully reflecting one payload or unchanged, never partially written. **(Property 14)**
5. IF an incoming payload's `snapId` matches the currently persisted snap, THEN THE Messaging_Service SHALL make no change. **(Property 14)**
6. WHEN the SnapIt_App is brought to the foreground, THE SnapIt_App SHALL refresh the widget cache as a backstop for any missed push.
7. WHERE the Blaze plan is unavailable, THE Widget_Provider SHALL be refreshable by a WorkManager periodic poll executing at an interval no shorter than 15 minutes as the documented fallback.
8. IF the thumbnail fetch fails or does not complete within 10 seconds, THEN THE Messaging_Service SHALL leave the widget's persisted state unchanged, retry the fetch up to 3 times, and discard the payload after the final failed attempt.

### Requirement 17: Signed Release Build and Hardened Manifest (P2)

**User Story:** As a maintainer, I want a signed, minified release APK with cleartext traffic disabled and no unused permissions, so that the shipped app is production-grade and secure.

**Rationale:** Fixes issue 14 (debug-only APK, no signing config, minify off, cleartext enabled) and defect A8 (unused storage permissions).

#### Acceptance Criteria

1. WHEN `assembleRelease` is invoked with a valid `keystore.properties`, THE Build_System SHALL produce a signed release APK using that signing configuration.
2. WHILE building the release variant, THE Build_System SHALL enable code minification.
3. WHILE building the release variant, THE Build_System SHALL enable resource shrinking.
4. THE AndroidManifest SHALL disable cleartext traffic in the release build.
5. THE AndroidManifest SHALL not declare `WRITE_EXTERNAL_STORAGE` or `READ_EXTERNAL_STORAGE` permissions.
6. THE SnapIt_App SHALL provide a `keystore.properties.example` template while keeping the real keystore file untracked.
7. IF `keystore.properties` is missing or invalid during a release build, THEN THE Build_System SHALL fail the build without producing an unsigned artifact and SHALL emit an error indicating the invalid signing configuration.

### Requirement 18: Minimal Test and Lint Setup (P1)

**User Story:** As a maintainer, I want a working lint and test setup with property tests for the core logic, so that the app's correctness has regression coverage.

**Rationale:** Fixes issue 13 (no test framework, `lint` script with no config, throwaway `test_server.js`).

#### Acceptance Criteria

1. WHEN the test command runs, THE Test_Suite SHALL execute Vitest with a jsdom environment and a setup file, and SHALL reflect pass or fail via the process exit status.
2. WHEN the `lint` script runs, THE Test_Suite SHALL run ESLint using a flat config with no missing-configuration error, and SHALL reflect the lint results via the process exit status.
3. THE Test_Suite SHALL include property-based tests, using `fast-check` with at least 100 iterations each, for snap normalization, prune selection, dimension math, and sanitization, mapping to Properties 1, 3, 5, and 7, and SHALL fail if any generated case violates its property.
4. THE Test_Suite SHALL include Firestore rules tests run against the emulator that assert access is denied for a non-member uid and allowed for a member uid. **(Property 10)**
5. EACH property test SHALL reference its corresponding design property using the tag format `Feature: snapit-optimization, Property {number}: {property_text}`.
6. THE SnapIt_App SHALL not contain `test_server.js`.
