# Bugfix Requirements Document

## Introduction

This spec fixes 15 verified defects in SnapIt: two high-severity privacy leaks (H1, H2), seven medium defects (M1–M7), five low defects (L1–L5) and one optimization (O1). Each one was re-confirmed against the current source before being written up. The effects are: a signed-out or handed-over phone keeps showing the partner's notifications and photo, the refresh token gets backed up off the device, realtime feeds stop for good after an error, older pushes overwrite newer widget content, a slow fetch can hang the FCM receiver, the sign-up profile is wrong, note and memory queries are unordered and unbounded, two partners can lock each other out of joining, and the Circle tab re-reads about 2 MB on every mount.

Out of scope, because other specs already cover them: publish timeout/retry/rollback, orphaned `snapImages`, Worker replay, FCM token accumulation, widget bridge concurrency and archive listener cost (`free-tier-usage-audit`), plus everything delivered by `snapit-optimization`. Clause tags such as (H1) map each clause back to the defect list.

## Bug Analysis

### Current Behavior (Defect)

1.1 (H1) WHEN a user signs out on a device THEN the system leaves that device's FCM registration token in `users/{uid}.fcmTokens`, so the device keeps receiving that account's snap pushes

1.2 (H1) WHEN a snap push arrives on a device that has no stored ID token and no stored refresh token (signed out, or handed to another person) THEN the system still posts a notification that shows the sender's name and the caption

1.3 (H2) WHEN a user signs out THEN the system leaves the cached widget image file, the cached sender, caption, reactions and snap id, and the JS foreground-sync marker in place, so the home-screen widget keeps showing the partner's last photo

1.4 (H2) WHEN the latest partner snap becomes null (for example, the snap was deleted) THEN the system leaves the widget cache and widget display unchanged, so the deleted photo stays on the home screen

1.5 (M1) WHEN Android Auto Backup or device-to-device transfer runs THEN the system includes the widget preference store (which holds the Firebase refresh token and ID token) and the cached widget image, because backup is enabled and no backup or data-extraction rules exclude them

1.6 (M2) WHEN the latest-snap, snap-history or circles realtime listener receives a terminal error (for example `resource-exhausted` or `permission-denied`) THEN the system ends that listener permanently and never re-subscribes, so the feed stays frozen until the app is restarted, and circles errors are only logged

1.7 (M2) WHEN the latest-snap listener has errored THEN the system shows a banner saying the feed "will reconnect on its own", which is false

1.8 (M3) WHEN a widget cache commit arrives for a different snap whose `createdAtMs` is older than the persisted snap's (for example, a late push for an earlier snap) THEN the system overwrites the newer cached snap with the older one

1.9 (M3) WHEN the native widget cache no longer holds the snap that the JS layer last synced (because a native push replaced it, or it was overwritten or cleared) THEN the system skips the foreground repair, because the JS marker alone is treated as proof that the native cache is current

1.10 (M4) WHEN the thumbnail fetch inside the FCM receiver is slow or stalls THEN the system can block `onMessageReceived` for about 31.5 seconds (three 10-second attempts plus backoff), and a timed-out attempt leaves its blocking HTTP connection and thread running because cancelling the future does not stop it

1.11 (M5) WHEN a user signs up with email and password THEN the system delivers an auth-state user built before the display name, avatar and `users/{uid}` profile are written, so for the rest of that session the user shows the email local-part and a default avatar, and snaps they send carry the wrong `senderName`

1.12 (M5) WHEN the user signs out (or the auth user changes) while the profile read for an earlier auth callback is still pending THEN the system delivers `null` and then the stale earlier user, which puts a signed-out session back into a signed-in state

1.13 (M6) WHEN love notes or memories are loaded for a circle THEN the system reads every matching document with no server-side ordering or limit, then keeps an arbitrary 60 in document-id order, so the newest items can be dropped and read cost grows with the collection

1.14 (M7) WHEN both partners have each created their own circle and each is its only member THEN the system hides the join form and the rules refuse to remove a member or delete a circle, so neither partner can ever join the other

1.15 (L1) WHEN a second, different snap arrives while the notification for an earlier snap is still showing THEN the system updates the existing notification silently, with no sound, vibration or heads-up

1.16 (L2) WHEN sign-out clears the native auth tokens while a native refresh-token exchange is in flight THEN the system persists the newly minted ID token and rotated refresh token after the clear, bringing a signed-out credential back

1.17 (L3) WHEN a circle member creates a `snapReactions` or `snapImages` document whose `circleId` is a circle they belong to, but not the circle of the referenced snap THEN the system accepts the write

1.18 (L4) WHEN an FCM send fails with HTTP 400 `INVALID_ARGUMENT` (for example, because of a payload regression) THEN the system classifies the token as permanently dead and prunes it, so one bad payload can wipe every registered token

1.19 (L5) WHEN the app cold-starts and restores an existing session for a user who is already in a circle THEN the system briefly reports circle loading as false with no circles, which flashes the create-or-join prompt and loads the CircleManager chunk unnecessarily

1.20 (O1) WHEN the Circle tab's love composer mounts THEN the system re-runs the notes and memories reads on every mount, reads note bodies (including the partner's) only to filter those notes out afterwards, and caches nothing for the session

1.21 (O1) WHEN the Circle tab's love composer mounts THEN the system fetches 24 recent snaps with thumbnails (about 2 MB) even if the user never opens the memory snap picker

### Expected Behavior (Correct)

2.1 (H1) WHEN a user signs out on a device THEN the system SHALL remove that device's FCM registration token from `users/{uid}.fcmTokens` before ending the Firebase session, best-effort and without blocking sign-out on failure

2.2 (H1) WHEN a snap push arrives on a device that has no stored ID token and no stored refresh token THEN the system SHALL skip posting the notification and SHALL leave the widget cache unchanged

2.3 (H2) WHEN a user signs out THEN the system SHALL delete the cached widget image file, clear the cached snap metadata from the widget preference store, reset the JS foreground-sync marker, and repaint every widget instance in its empty state

2.4 (H2) WHEN the latest partner snap becomes null for a signed-in user THEN the system SHALL clear the widget cache (image, metadata and JS marker) and repaint the widget in its empty state

2.5 (M1) WHEN Android Auto Backup or device-to-device transfer runs THEN the system SHALL exclude the widget preference store and the cached widget image from the backup, either through backup and data-extraction rules or by disabling backup

2.6 (M2) WHEN the latest-snap, snap-history or circles realtime listener receives an error THEN the system SHALL re-subscribe with bounded backoff, and also on window focus or network reconnect, while keeping the last delivered data on screen until fresh data arrives

2.7 (M2) WHEN a realtime listener has errored THEN the system SHALL show banner text that describes the actual recovery behavior, and SHALL clear the banner once the re-subscribed listener delivers data

2.8 (M3) WHEN a widget cache commit arrives for a different snap whose `createdAtMs` is older than the persisted snap's `createdAtMs` THEN the system SHALL reject the commit and leave the persisted cache unchanged

2.9 (M3) WHEN the JS layer runs a foreground sync THEN the system SHALL NOT use its own last-synced marker as proof of native cache state, and SHALL repair the native cache whenever the native side does not already hold that snap and its reactions

2.10 (M4) WHEN the FCM receiver fetches a thumbnail THEN the system SHALL enforce one overall deadline across all attempts, disconnect the HTTP connection when that deadline or an attempt timeout is hit so no thread is left blocked, and SHOULD move the fetch out of `onMessageReceived` into an expedited WorkManager job

2.11 (M5) WHEN a user signs up with email and password THEN the system SHALL refresh the delivered user once the display name, avatar and `users/{uid}` writes finish, so the session and every snap sent in it carry the chosen name and avatar

2.12 (M5) WHEN an auth callback's profile read finishes after a newer auth state (sign-out or a different uid) has arrived THEN the system SHALL discard the stale result and SHALL NOT deliver it

2.13 (M6) WHEN love notes or memories are loaded for a circle THEN the system SHALL query server-side ordered by `createdAt` descending with a limit of 60, backed by matching composite indexes in `firestore.indexes.json`

2.14 (M7) WHEN a user is the only member of their circle THEN the system SHALL let them join another circle by invite code (or leave or delete their sole-member circle), with security rules that allow exactly that and nothing wider

2.15 (L1) WHEN a snap with a different snapId arrives while an earlier snap's notification is showing THEN the system SHALL alert again (sound, vibration or heads-up, per channel settings) while still replacing the earlier notification rather than stacking

2.16 (L2) WHEN a native refresh-token exchange completes after sign-out cleared the native auth tokens THEN the system SHALL detect the clear (through a generation check or a lock) and SHALL NOT persist the minted or rotated tokens

2.17 (L3) WHEN a `snapReactions` or `snapImages` document is created THEN the system SHALL require its `circleId` to equal the `circleId` of `snaps/{sid}`, in addition to the existing membership checks

2.18 (L4) WHEN an FCM send fails THEN the system SHALL treat the token as permanently dead only for HTTP 404 (including `NOT_FOUND`), `UNREGISTERED` or `SENDER_ID_MISMATCH`, and SHALL keep the token for `INVALID_ARGUMENT` and every other error

2.19 (L5) WHEN a signed-in user's circles have not yet delivered their first snapshot THEN the system SHALL report circle loading as true (derived from the uid plus whether the first snapshot for that uid has arrived), so the create-or-join prompt and the CircleManager chunk load only after the first snapshot confirms the user has no circle

2.20 (O1) WHEN the love composer loads the user's own notes THEN the system SHALL query only notes authored by the current user, SHALL read no partner note bodies, and SHALL reuse a per-session cache across tab mounts, refetching only after the user's own write or cancel

2.21 (O1) WHEN the love composer mounts THEN the system SHALL defer fetching recent snaps until the user opens the memory snap picker

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a signed-in device with a stored credential receives a push for a snap that is not yet persisted THEN the system SHALL CONTINUE TO post the new-snap notification (even if the thumbnail fetch later fails), fetch the thumbnail, commit it atomically and refresh the widget

3.2 WHEN FCM re-delivers a snap that is already persisted, or retries delivery of the same snapId THEN the system SHALL CONTINUE TO make no cache write, and SHALL CONTINUE TO update any existing notification for that same snap in place without alerting again

3.3 WHEN a user signs in, signs up or restores a session THEN the system SHALL CONTINUE TO register the device's native FCM token idempotently, and sign-out SHALL CONTINUE TO leave tokens belonging to the user's other devices untouched

3.4 WHEN a user signs out THEN the system SHALL CONTINUE TO clear the native ID and refresh tokens and end the Firebase session even when the native bridge is absent, slow or failing, and SHALL CONTINUE TO no-op every bridge call in a plain browser

3.5 WHEN a newer snap, or a reaction change on the persisted snap, is committed to the widget cache THEN the system SHALL CONTINUE TO apply it with the existing atomic file-plus-metadata commit, backup rollback, snapId idempotence and reactions-only update path

3.6 WHEN a foreground sync runs for the snap and reactions the native cache already holds THEN the system SHALL CONTINUE TO make no image rewrite and SHALL CONTINUE TO resolve without throwing

3.7 WHEN a realtime listener delivers data normally or errors THEN the system SHALL CONTINUE TO retain and re-pass the last delivered data on error, deliver nothing after unsubscribe, and deliver an empty result (or null) when unauthenticated so loading states settle

3.8 WHEN the native fetch has no usable credential, receives HTTP 401/403, or has an expired ID token with a valid refresh token THEN the system SHALL CONTINUE TO abandon non-retryably, not retry rejected credentials, and mint a fresh ID token from the refresh token respectively, discarding a refresh token the server rejects

3.9 WHEN an existing user signs in with email/password or Google, or restores a session THEN the system SHALL CONTINUE TO repair a missing `users/{uid}` profile, deliver the canonical user shape, and use the chosen sign-up avatar seed

3.10 WHEN the surprise experience loads its pools THEN the system SHALL CONTINUE TO receive the partner's notes and memories, attach note bodies only where they are readable (author, unlocked, or non-locked), never request a locked body early, and order notes newest first

3.11 WHEN circles are created or joined outside the sole-member case THEN the system SHALL CONTINUE TO create a circle containing only its creator, enforce the two-person cap, allow an idempotent re-join, refuse to add anyone other than the caller, and refuse to remove a member from, or delete, a circle that has two members

3.12 WHEN snaps, reactions, snap images, love notes and memories are read, created, updated or deleted under existing valid conditions THEN the system SHALL CONTINUE TO apply every current rule unchanged, including sender pinning on snaps, own-key-only reaction updates, the self-reaction ban, and `resource == null` read and delete branches

3.13 WHEN the Worker sends FCM messages THEN the system SHALL CONTINUE TO send data-only, high-priority messages, keep tokens on transient and network errors, prune tokens on 404/`UNREGISTERED`/`SENDER_ID_MISMATCH`, and never include tokens in diagnostics

3.14 WHEN the user is signed out, or a signed-in user's first circles snapshot is empty THEN the system SHALL CONTINUE TO settle circle loading to false, show the create-or-join prompt for a user with no circle, and select the earliest-created circle when there are several

3.15 WHEN the user uses the love composer THEN the system SHALL CONTINUE TO list and allow cancelling the user's own notes, list and delete memories, offer recent snaps in the memory picker once opened, and show updated lists after a write

3.16 WHEN a new-snap notification is posted or tapped THEN the system SHALL CONTINUE TO use the existing high-importance channel and its user settings, replace rather than stack earlier alerts, and open the existing app task

3.17 WHEN the app is installed, updated or launched after the backup change THEN the system SHALL CONTINUE TO run, sign in, sync the widget and receive pushes exactly as before, with only the backup contents changed
