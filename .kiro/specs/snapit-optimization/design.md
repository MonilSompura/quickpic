# Design Document: SnapIt Optimization

## Overview

SnapIt is a private live-photo widget app for two people: one person snaps a photo, it appears on the other person's Android home screen. Today the repo carries two complete, parallel backends (an unauthenticated Express + WebSocket + SQLite server, and a partially-wired Firebase path), a large amount of demo scaffolding built for a browser demo rather than a phone, and several defects that make the app non-functional on an actual device.

This design does three things. It picks **one** backend and deletes the other, so there is a single code path to reason about. It fixes the correctness and security defects that make the current build unsafe and broken on a real phone. And it adds the feature that the whole app is named after but does not actually have: a real Android home screen widget.

The guiding constraint is that this is a two-person personal app. Every decision below favours less code, less infrastructure, and zero recurring cost over generality. Where a change adds complexity, it is because it removes a defect or unlocks the headline feature, and it is called out as such.

**Storage is hybrid (confirmed).** Firebase remains the backbone — Firebase Auth for sign-in, Firestore for snap *metadata*, circles, and realtime (`onSnapshot`). The actual image bytes now live in **Cloudflare R2** (S3-compatible object storage), not in Firestore. A minimal Cloudflare Worker sits in front of R2 to authorize uploads and reads. This replaces the earlier base64-in-Firestore model (the `snapImages/{id}` collection is gone) and is what makes two further confirmed decisions viable: **every photo is kept forever** (no retention pruning; R2 is cheap and roomy) and the in-app gallery **shows the full history, paginated**. See "[Image Storage: Cloudflare R2](#image-storage-cloudflare-r2)" for the full model. The native home-screen widget is unchanged: it still shows the single most-recent photo.

---

## Verification of Reported Issues

Each item was checked against source before being carried into this design. Corrections are marked.

| # | Reported | Verified | Notes |
|---|---|---|---|
| 1 | All Express endpoints unauthenticated | **Confirmed** | `server/index.js` has zero auth middleware on all 8 routes. Any caller on the LAN can enumerate users, join any circle by code, read every snap. |
| 2 | Dual-backend duplication | **Confirmed, and worse** | The two backends are not just duplicated, they are *inconsistently* wired. See "Additional defects" A1–A3. |
| 3 | WS URL hardcoded to `window.location.hostname:5050` | **Confirmed** | `capacitor.config.json` sets `androidScheme: "https"`, so on device `window.location.hostname` is `localhost`. The socket dials `wss://localhost:5050` on the phone itself. Never connects. |
| 4 | No WS reconnect/backoff | **Confirmed** | `socket.onclose` only calls `setWsConnected(false)`. |
| 5 | Base64 JSON upload + `fs.writeFileSync` | **Confirmed** | `express.json({limit:'20mb'})`, synchronous write in the request handler. Also: a `multer` disk-storage instance is configured and **never used** — dead code. |
| 6 | No cleanup; `storagePruner.js` exists | **Confirmed, with correction** | `storagePruner.js` is **not imported anywhere**, and it is a **no-op stub** — it fetches history, counts the excess, logs, and returns fabricated byte totals. It deletes nothing. **This is now moot:** the confirmed decision is to keep every photo, so there is no automatic cleanup to build. See D3b and "Keep Every Photo". |
| 7 | `App.jsx` holds all state, ships all tabs | **Confirmed** | 12 `useState` in one component, all 5 tab components statically imported. |
| 8 | Toast `setTimeout` never cleared | **Confirmed** | Three separate `setTimeout(() => setToastNotification(null), …)` call sites, no ref, no cleanup. |
| 9 | Bundle size | **Confirmed** | Built `dist/assets/index-*.js` is **928 KB** uncompressed in a **single chunk**. `vite.config.js` has no `build.rollupOptions`. Firebase is statically imported from `src/firebase.js` so it ships even when unconfigured. Icon and Firebase imports are already granular/named, so tree-shaking is not the problem — the absence of chunking and the unconditional Firebase import are. |
| 10 | Demo scaffolding is dead weight | **Confirmed, and it is an auth hole** | The header `<select>` switches `activeUser` to any seeded user with no credential check. Separately, `loginWithFirebase`/`signUpWithFirebase` have a demo-mode branch that returns `{success:true}` for **any** email/password when Firebase is unconfigured — an unconditional auth bypass. |
| 11 | Google Fonts over network | **Confirmed** | `index.html` has two `preconnect`s and a blocking stylesheet link for Plus Jakarta Sans. Fails offline; render-blocking on cellular. |
| 12 | Push is simulated only; no widget provider | **Confirmed** | `android/app/src/main/java/com/snapit/widget/` contains only `MainActivity.java`. No `AppWidgetProvider`, no `FirebaseMessagingService`, no widget layout or `appwidget-provider` XML. `capacitor.plugins.json` is `[]` — no Capacitor plugins installed at all. `FCMPushSimulator.jsx` only pretty-prints a JSON payload and toggles a banner. |
| 13 | No test framework; `lint` script with no config | **Confirmed** | No `eslint.config.js` or `.eslintrc*` anywhere, so `npm run lint` fails. No test runner, no test files. `test_server.js` at repo root is a throwaway script that `console.log`s two endpoint hits. |
| 14 | Only debug APK | **Confirmed** | `build:apk` runs `assembleDebug`. `android/app/build.gradle` has no `signingConfigs`, and `release { minifyEnabled false }`. Capacitor's debug manifest enables cleartext traffic. |

**Correction to item 6's premise:** `imageOptimizer.js` and `securityValidator.js` *are* genuinely used — `compressImage` in `CameraSnap.jsx`, and `validateDataUrl`/`validateImageFile`/`sanitizeInput`/`sanitizeFileName` across `CameraSnap.jsx`, `AuthModal.jsx`, and `firebaseService.js`. Only `storagePruner.js` is orphaned.

### Additional defects found during verification

These were not in the original list and are more severe than several items that were.

- **A1 — The snap write path is broken in both modes.** `saveSnapToFirestore`'s non-Firebase fallback POSTs to `/api/snaps`. The server only defines `/api/snaps/upload`. It also sends camelCase (`circleId`, `senderId`, `imageUrl`) while the server expects `sender_id`, `circle_id`, `image_data`. The 404 is swallowed by `catch`, and the function returns a **fabricated local object** (`{id: 'snap_'+Date.now()}`). The UI shows success, nothing persists, nothing broadcasts. `/api/snaps/upload` and `/api/users/create` are never called from anywhere in `src/`.
- **A2 — Field-shape mismatch between the two backends.** `HomeScreenWidget.jsx`, `SnapGallery.jsx`, and `DualDeviceSimulator.jsx` all read snake_case Express columns (`snap.image_url`, `snap.sender_name`, `snap.created_at`, `snap.filter_style`, `snap.drawing_data`). The Firestore path writes `imageData`, `senderName`, `timestamp`, `filterStyle`. In Firebase mode every widget and gallery tile renders blank.
- **A3 — Firebase mode has no realtime receive path.** `subscribeToCircleSnaps` and `firebaseService`'s `subscribeToAuthState` are exported and **never imported**. `App.jsx` uses the different `subscribeAuthState` from `firebase.js`. Circles and gallery are Express-only with no Firestore equivalent. So "Firebase Live" mode can authenticate and write a snap, and can never read one back.
- **A4 — Two simultaneous camera streams.** `DualDeviceSimulator` renders two `CameraSnap` instances, each calling `getUserMedia` in a mount effect. This is the default tab. On a phone the second request contends with the first.
- **A5 — Camera stream leak.** `CameraSnap`'s cleanup effect closes over `stream` from the initial render (empty dep array), so it is always `null` at cleanup time. Tracks are never stopped.
- **A6 — No index for the hot query.** `snaps` is queried by `circle_id ORDER BY created_at DESC` with no supporting index in `initDb()`.
- **A7 — `sanitizeInput` is applied to email addresses.** `signUpWithFirebase`/`loginWithFirebase` HTML-escape the email before passing it to Firebase Auth. Any email containing `&`, `'`, `/` etc. is silently corrupted, and sign-in for such an address can never match sign-up.
- **A8 — Unused Android permissions.** `WRITE_EXTERNAL_STORAGE` and `READ_EXTERNAL_STORAGE` are declared but nothing uses them; the app reads images via a webview `<input type="file">`.
- **A9 — `sanitizeInput` is not idempotent.** `&` → `&amp;`, so double application yields `&amp;amp;`. Currently harmless because it is applied once, but it is a latent corruption if a sanitized caption is ever re-sanitized on edit.

---

## Decision Points

D1–D5 are the original backend/scaffolding choices; the design assumes the recommended answer for each. **D6–D8 are confirmed architecture decisions** (hybrid R2 storage, keep-every-photo, paginated gallery) — they are folded into the design as accepted, not open questions. The one sub-choice still worth surfacing is the R2 *read-access* mechanism inside D6, presented below with a recommendation.

### D1 — Which backend do we keep? (Decision: Firebase, with R2 for image bytes)

| | Firebase only | Express + SQLite only |
|---|---|---|
| Infrastructure to run | None (managed) | A host reachable from both phones, 24/7 |
| Works off home Wi-Fi | Yes | Only with a VPS, port forwarding, or Tailscale |
| Realtime | `onSnapshot`, reconnects itself | Hand-rolled WebSocket (currently broken, no reconnect) |
| Auth | Firebase Auth + declarative security rules | Would have to be written from scratch |
| Push for the home screen widget | FCM, already part of the project | Would need an FCM sender service anyway |
| Recurring cost at 2 users | $0 on the Spark plan | VPS ~$5/mo, or electricity + a static IP |
| Code to maintain | ~0 lines of server code | ~330 lines + SQLite schema + auth + TLS |

The deciding factor is that the target is an Android APK on two phones. There is no server in that picture unless you volunteer to host one. Firebase also brings FCM, which the widget needs regardless. Keeping Express means writing an auth layer, a reconnecting socket, a TLS story, and an FCM sender — all to replicate what Firebase already does for free.

**Decision: Firebase for auth, metadata, and realtime.** Delete `server/`, `test_server.js`, and the `express`/`ws`/`sqlite3`/`multer`/`cors`/`uuid` dependencies. This resolves issues 1, 3, 4, 5 and defects A1, A6 by deletion rather than by fixing code. Image **bytes** do not go in Firestore — they go in Cloudflare R2 (D6).

### D2 — Do the demo simulators stay? (Recommendation: delete)

`DualDeviceSimulator`, `FCMPushSimulator`, the header user-switcher, and the seeded Alex/Sam profiles exist to demo the concept in a browser. On two real phones each person is themselves, on their own device. The switcher is also an auth bypass (D1 removes the other one, in `firebaseService`). `DualDeviceSimulator` is additionally the cause of A4.

**Recommendation: delete all four.** Keep `HomeScreenWidget.jsx`, repurposed as an in-app preview of what the real Android widget will render.

### D3 — Do we keep the "circles" concept? (Recommendation: keep, but single-circle UI)

The data model supports many users in many circles. For two people there is exactly one circle, forever.

**Recommendation: keep circles in the data model and rules, but drop the multi-circle switching UI.** Pairing stays a one-time invite-code exchange; the app always operates on the user's first circle. Circle membership also drives R2 authorization (D6): the Worker only mints upload/download URLs for a caller who is a member of the snap's circle.

### D4 — How does the widget get woken up? (Recommendation: Blaze + one Cloud Function)

A home screen widget cannot hold a Firestore listener open — Android will kill it. It needs to be pushed to, or it has to poll.

- **(a) FCM data message from a Cloud Function.** Instant. Requires the **Blaze plan** (a card on file). Actual cost at two users is $0. Set a $1 budget alert.
- **(b) WorkManager polling.** No card, no function. Android's minimum periodic work interval is 15 minutes, so worst-case latency is ~15 minutes.

**Recommendation: (a).** The FCM data message carries `snapId`, `circleId`, and `thumbKey` (never image bytes); the native service uses those to fetch the thumbnail from R2 (D6).

### D5 — Native Android widget work: in scope? (Recommendation: yes, as P2)

The widget is the point of the app and it does not exist. Building it means Java in `android/app/src/main/java/com/snapit/widget/`: an `AppWidgetProvider`, a `RemoteViews` layout, a `FirebaseMessagingService`, and manifest registration.

**Recommendation: yes, but sequenced last (P2), behind the P0 fixes and the R2 migration.** The widget still shows only the single most-recent photo — "show all" is an in-app-gallery feature, not a widget one.

### D6 — Where do image bytes live? (Confirmed: Cloudflare R2, fronted by a Worker)

**Confirmed.** Image bytes live in **Cloudflare R2** (S3-compatible object storage: 10 GB storage, 1M Class A / 10M Class B ops per month free, **no egress fees**). Firestore keeps snap *metadata* and drives realtime delivery, but holds no image bytes; the earlier `snapImages/{id}` base64 collection is removed. Each `snaps/{id}` document stores R2 object keys (`thumbKey`, `fullKey`) instead of base64 data.

R2 objects are written and read via a minimal **Cloudflare Worker**. The bucket is **not** world-writable; the Worker verifies the caller's Firebase ID token and circle membership before minting short-lived presigned URLs. See "[Image Storage: Cloudflare R2](#image-storage-cloudflare-r2)".

**Read-access sub-choice (recommendation below).** These are private photos for two people, so reads must be access-controlled — a public-read bucket is off the table. Three viable mechanisms:

| Option | How it works | Pros | Cons |
|---|---|---|---|
| **Presigned GET (recommended)** | The Worker mints a short-lived (~10 min) signed GET URL per object; the browser/WebView loads bytes **directly from R2** | Worker stays off the byte path (lowest Worker cost/latency); R2 egress is free; access-controlled; simple `<img src>` | URLs expire, so a long-open gallery must re-mint on demand |
| Worker-proxied reads | The client requests `WORKER/img/{key}`; the Worker checks the token, streams the object | Stable URLs that never expire; tightest control (per-request check) | Every image byte flows through the Worker — more Worker invocations and CPU, higher latency |
| Public-read bucket | Objects are world-readable by URL | Simplest, no signing | **Rejected** — anyone with a key (or who guesses one) can read private photos |

**Recommendation: presigned GET.** Bytes go straight from R2 to the client (free egress, no Worker on the hot path), access stays controlled, and expiry is a non-issue for a small gallery that re-mints per page. Worker-proxied reads remain a drop-in alternative if a stable, non-expiring URL is ever needed (e.g. embedding).

### D7 — Retention: prune old photos or keep everything? (Confirmed: keep every photo)

**Confirmed.** Photos are **never auto-deleted**. R2 gives ample cheap storage, so the quota-of-30 retention pruning is removed entirely (`prune.js`, `pruneCircle`, `selectSnapsToPrune`, and the orphaned `storagePruner.js` stub all go away, along with the best-effort prune call in `publishSnap`).

The only deletion is **manual**: a user may explicitly delete a photo **they sent**, which removes the Firestore metadata doc and both R2 objects (thumb + full). Deleting one photo never affects any other photo.

### D8 — Gallery: capped history or full history? (Confirmed: full history, paginated)

**Confirmed.** The 50-snap history cap is removed. The in-app gallery pages through the **full** history newest-first (`orderBy(createdAt, 'desc')` + Firestore cursor pagination / infinite scroll), so it stays performant with hundreds of photos. The grid renders thumbnails; the full-size image loads on tap. The widget is unaffected — it shows only the latest photo.

---

## Architecture

### Target Architecture

```mermaid
graph TD
    subgraph PhoneA["Phone A (Android)"]
        WVA["Capacitor WebView<br/>React app"]
        WPA["SnapWidgetProvider<br/>(home screen)"]
        FMA["SnapMessagingService<br/>(FCM receiver)"]
        SPA[("SharedPreferences<br/>+ files dir")]
        WVA -->|"writes cache on foreground sync"| SPA
        FMA -->|"writes cache"| SPA
        SPA -->|"RemoteViews"| WPA
    end

    subgraph FB["Firebase (Spark, + Blaze only for D4a)"]
        AUTH["Auth<br/>email/password"]
        FS[("Firestore<br/>users / circles / snaps (metadata + R2 keys)")]
        RULES["Security Rules<br/>membership-scoped"]
        CF["Cloud Function<br/>onSnapCreated -> FCM"]
        FCM["FCM"]
    end

    subgraph CF_EDGE["Cloudflare"]
        WK["Media Worker<br/>verify ID token + membership<br/>mint presigned PUT/GET"]
        R2[("R2 bucket<br/>thumb + full image bytes")]
        WK -->|"presign / delete"| R2
    end

    subgraph PhoneB["Phone B (Android)"]
        WVB["Capacitor WebView<br/>React app"]
        WPB["SnapWidgetProvider"]
        FMB["SnapMessagingService"]
        SPB[("SharedPreferences<br/>+ files dir")]
        FMB --> SPB
        SPB --> WPB
        WVB --> SPB
    end

    WVA -->|"signIn"| AUTH
    WVB -->|"signIn"| AUTH
    WVA -->|"1. presign upload"| WK
    WVA -->|"2. PUT bytes"| R2
    WVA -->|"3. addDoc snap (keys)"| FS
    WVB -->|"onSnapshot latest/history"| FS
    WVB -->|"presign GET"| WK
    WVB -->|"load bytes"| R2
    RULES -.->|"enforces"| FS
    FS -->|"trigger"| CF
    CF --> FCM
    FCM --> FMB
    FCM --> FMA
    FMB -->|"presign GET thumb"| WK
    FMB -->|"fetch thumb bytes"| R2
```

Everything the current `server/` directory did is replaced by Firestore plus security rules; the WebSocket is replaced by `onSnapshot`, which reconnects on its own. Image bytes are the one thing Firestore does **not** carry — they move through the Cloudflare Worker to and from R2.

### Runtime Topology

| Concern | Before | After |
|---|---|---|
| Web assets | Vite `dist/`, bundled into APK assets | Same, code-split |
| App shell | Capacitor WebView, `androidScheme: https` | Same |
| API | `http://<hostname>:5050` (unreachable on device) | Firebase SDK over HTTPS + Cloudflare Worker over HTTPS, no host config |
| Realtime | `ws://<hostname>:5050`, never connects | Firestore `onSnapshot` |
| Auth | None on Express; bypassable in "demo mode" | Firebase Auth, enforced by rules server-side; the Worker verifies the same ID token |
| Image bytes | Base64 in JSON → `fs.writeFileSync` on disk | Cloudflare R2 objects (thumb + full), presigned via the Worker |
| Image references | — | `thumbKey` / `fullKey` on the `snaps/{id}` metadata doc |
| Config | Pasted into a modal at runtime, stored in `localStorage` | `VITE_FIREBASE_*` + `VITE_R2_WORKER_URL` at build time; R2 secrets server-side in the Worker only |
| Widget | React mock inside the app | Native `AppWidgetProvider` on the home screen (latest photo only) |
| Retention | None (planned prune, never worked) | None by design — every photo kept; manual delete only |
| Gallery | Capped, single-latest / 50 | Full history, cursor-paginated, newest-first |

---

## Image Storage: Cloudflare R2

> **Rework flag.** This section replaces the earlier base64-in-Firestore model. Code already written against it — the `snapImages` collection and `thumbData`/`fullData` fields in `firebaseService.js` and `snapModel.js`, the `snapImages` rules block in `firestore.rules`, `prune.js`, and the Firestore-REST thumbnail fetch in the native `SnapMessagingService` — **needs rework**. Each affected requirement number is called out inline for the requirements phase; the requirements document has **not** yet been updated.

### Why R2

Firebase projects created after October 2024 require the Blaze plan to enable Firebase Cloud Storage, and stuffing base64 into Firestore documents is slow (the realtime listener drags whole images down), size-limited (Firestore's 1 MiB document cap forced a tight 300 KB full-image budget), and read-expensive. Cloudflare R2 is S3-compatible object storage with a free tier of 10 GB storage, 1M Class A operations/month (writes, lists), 10M Class B operations/month (reads), and **no egress fees**. For a two-person app trading a handful of photos a day this is effectively free and effectively unbounded — which is exactly what makes "keep every photo" (D7) practical.

### Object layout

One bucket holds two objects per snap, keyed by circle and snap id so authorization and cleanup are straightforward:

```
{bucket}/circles/{circleId}/snaps/{snapId}/thumb.jpg   <- ~320px longest edge, small
{bucket}/circles/{circleId}/snaps/{snapId}/full.jpg    <- up to ~2048px, the on-tap image
```

The Firestore `snaps/{snapId}` document stores these as `thumbKey` and `fullKey` (see Data Models). Embedding `circleId` in the key path lets the Worker authorize a request by parsing the key, and lets a manual delete target exactly the two objects for one snap.

### The Media Worker

A single Cloudflare Worker (`worker/`) is the only thing with write access to the bucket. It never ships to the client and holds the R2 credentials as Worker secrets. Its whole job is: **authenticate the caller, authorize against circle membership, and mint short-lived presigned URLs** (or delete objects). It has three endpoints, all requiring an `Authorization: Bearer <Firebase ID token>` header:

| Endpoint | Purpose | Request | Response |
|---|---|---|---|
| `POST /uploads` | Presign a snap's two PUT URLs | `{ circleId, snapId }` | `{ thumb: { key, url }, full: { key, url } }` — presigned PUT, ~5 min TTL |
| `POST /downloads` | Presign GET URLs for viewing | `{ keys: string[] }` | `{ urls: { [key]: string } }` — presigned GET, ~10 min TTL |
| `POST /deletes` | Delete a snap's objects (manual delete) | `{ keys: string[] }` | `{ deleted: string[] }` |

**Token verification.** The Worker verifies the Firebase ID token's signature and audience against the project's public keys (cached at the edge), yielding a trusted `uid`. An invalid or expired token is rejected with `401`.

**Membership authorization.** For every request the Worker confirms `uid` is a member of the `circleId` the keys belong to. The simplest implementation reuses the existing security rules: the Worker reads `circles/{circleId}` from the **Firestore REST API using the caller's own bearer token** — a non-member's read is denied by the rules, so the Worker denies the request too. This keeps membership logic in one place (the rules) and needs no service-account key in the Worker. `POST /uploads` additionally requires that the key path's `circleId` matches the request; `/deletes` additionally requires the snap's `senderId == uid` (only the sender may delete their own photo), read from the snap metadata doc.

**Presigning.** Presigned URLs are generated against R2's S3-compatible endpoint using the bucket's access key id / secret (Worker secrets). TTLs are deliberately short: an upload URL only has to survive the two `PUT`s that follow it, and a download URL only has to survive rendering a page of the gallery.

### Upload / download flow (summary)

1. **Publish.** Client compresses to thumb + full → asks the Worker to presign the two PUT URLs → `PUT`s both objects to R2 → writes the `snaps/{id}` metadata doc with `thumbKey`/`fullKey`. R2 first, Firestore last, with rollback (see the `publishSnap` pseudocode) so there is never a metadata doc without its objects, nor orphaned objects without metadata.
2. **View (gallery/latest).** Client reads metadata from Firestore (realtime), collects the `thumbKey`s for the visible page, asks the Worker to presign their GET URLs, and sets them as `<img src>`. On tap it presigns and loads the `fullKey`.
3. **Widget (native).** `SnapMessagingService` receives `{ snapId, circleId, thumbKey }` via FCM, asks the Worker to presign the thumb GET, downloads the bytes, and caches them for the widget.

### CORS

Because the browser/WebView `PUT`s and `GET`s bytes **directly** to R2 (presigned URLs), the **R2 bucket** needs a CORS policy, not just the Worker. It must allow the app's origins:

- `https://localhost` (Capacitor Android WebView, `androidScheme: https`)
- `http://localhost:5173` (Vite dev server)

with methods `PUT`, `GET`, allowed headers `content-type`, and a modest `MaxAgeSeconds`. The Worker's own responses also set `Access-Control-Allow-Origin` for the same origins so the presign/delete `fetch` calls succeed. Missing or wrong CORS is the most likely first-run failure and is called out in Error Handling.

### Configuration and secrets

| Where | Value | Notes |
|---|---|---|
| Worker secret | `R2_ACCESS_KEY_ID` | S3 access key for presigning — **never** in the client bundle |
| Worker secret | `R2_SECRET_ACCESS_KEY` | S3 secret — **never** in the client bundle |
| Worker binding | `R2_BUCKET` (bucket binding) + `R2_ACCOUNT_ID` / endpoint | Bound in `wrangler.toml` |
| Worker var | `FIREBASE_PROJECT_ID` | To verify ID-token audience |
| Client build var | `VITE_R2_WORKER_URL` | The Worker's base URL; safe to ship (it authorizes every call) |
| Client build var | `VITE_FIREBASE_*` | Unchanged. `VITE_FIREBASE_STORAGE_BUCKET` stays in the Firebase config object even though Firebase Storage is unused |

The R2 credentials live only in the Worker. The client only ever learns the Worker URL and receives short-lived presigned URLs — it never holds a bucket credential, satisfying the "no secrets in the client bundle" constraint.

---

## Components and Interfaces

### Component Breakdown

| Component | Change | Why |
|---|---|---|
| `server/` (whole dir) | **Delete** | D1. Removes issues 1, 3, 4, 5, defects A1, A6 |
| `test_server.js` | **Delete** | Throwaway script against the deleted server |
| `DualDeviceSimulator.jsx` | **Delete** | D2. Also fixes A4 |
| `FCMPushSimulator.jsx` | **Delete** | D2. Superseded by real FCM in P2 |
| `FirebaseConfigModal.jsx` | **Delete** | Config moves to build-time env |
| `utils/storagePruner.js` | **Delete** | No-op stub. D7 keeps every photo, so there is nothing to replace it with |
| `utils/prune.js` | **Delete (rework)** | Was the retention-pruning module; D7 removes automatic pruning entirely |
| `App.jsx` | Rewrite: shell + routing only | Issue 7. State moves to hooks |
| `firebase.js` | Rewrite: env-based init, no dual mode | Removes the whole demo-mode branch |
| `utils/firebaseService.js` | Rewrite: Firestore-only; snap writes store R2 keys; add `deleteSnap`; paginate history | Fixes A1, A3; D6/D7/D8 |
| `utils/r2Client.js` | **New** | Talks to the Media Worker: presign upload/download, PUT/GET bytes, request delete |
| `worker/` (Cloudflare Worker) | **New** | Verifies ID token + membership, mints presigned R2 URLs (D6) |
| `utils/snapModel.js` | Rework: `thumbKey`/`fullKey` instead of base64 | Single canonical `Snap` shape (A2), now key-based (D6) |
| `hooks/useToast.js` | **New** | Timer-safe toasts. Issue 8 |
| `hooks/useLatestSnap.js` | **New** | Firestore listener + widget cache bridge |
| `hooks/useCircle.js` | **New** | Auth + circle bootstrap |
| `hooks/useSnapHistory.js` | **New** | Cursor-paginated history for the gallery (D8) |
| `CameraSnap.jsx` | Fix stream lifecycle, emit thumb + full | A5, and the two-tier payload |
| `HomeScreenWidget.jsx` | Normalized fields, `React.memo`, resolve thumb via presigned GET | A2, issue 7 |
| `SnapGallery.jsx` | Firestore metadata + presigned GET + pagination + per-snap delete | A3, issue 7, D6/D8, manual delete |
| `CircleManager.jsx` | Point at Firestore, lazy-loaded | A3, issue 7 |
| `AuthModal.jsx` | Drop the demo-mode bypass, stop escaping emails | Issue 10, A7 |
| `utils/imageOptimizer.js` | Two-tier output; relax the full cap (R2, not Firestore) | Testability + payload; D6 |
| `firestore.rules` | **New**; drop `snapImages`, allow member deletes of `snaps` | Issue 1; D6/D7 |
| `functions/index.js` | **New** (P2, D4a): fan out `snapId`+`circleId`+`thumbKey` | Widget push, R2-based thumbnail |
| `android/.../SnapWidgetProvider.java` + layouts | **New** (P2, D5) | Issue 12; unchanged single-latest behavior |
| `android/.../SnapMessagingService.java` | **New** (P2, D5): fetch thumb from R2 via presigned GET | Issue 12; D6 |
| `eslint.config.js`, `vitest.config.js` | **New** | Issue 13 |
| `index.html`, `tailwind.config.js` | System font stack | Issue 11 |
| `vite.config.js` | `manualChunks`, drop dev proxy | Issue 9 |
| `android/app/build.gradle`, `AndroidManifest.xml` | Signing, minify, permission trim | Issue 14, A8 |

---

## Data Models

Firestore, **three** collections (the `snapImages` base64 collection is gone — D6). A snap document is now small and cheap: metadata plus two R2 object keys. The realtime listener never drags image bytes over cellular, and the full-size image is fetched from R2 on demand.

```javascript
// users/{uid}
{
  uid: string,          // == auth.uid
  name: string,
  email: string,
  avatar: string,       // URL
  fcmTokens: string[],  // device tokens for widget push (P2); arrayUnion-appended
  createdAt: Timestamp
}

// circles/{circleId}
{
  id: string,           // == the 6-char invite code
  name: string,
  inviteCode: string,   // uppercase, 6 chars, unique
  memberIds: string[],  // uids; drives every security rule AND R2 authorization
  createdBy: string,    // uid
  createdAt: Timestamp
}

// snaps/{snapId}          <-- metadata only: listened to in realtime, small
{
  id: string,
  circleId: string,
  senderId: string,     // must == auth.uid on create; only the sender may delete
  senderName: string,
  thumbKey: string,     // R2 object key: circles/{circleId}/snaps/{snapId}/thumb.jpg
  fullKey: string,      // R2 object key: circles/{circleId}/snaps/{snapId}/full.jpg
  caption: string,      // sanitized, <= 140 chars
  filterStyle: 'normal'|'warm'|'vintage'|'mono',
  createdAt: Timestamp  // serverTimestamp()
}
```

Image bytes are **not** in Firestore. They are R2 objects at `thumbKey` / `fullKey`, read via a presigned GET from the Media Worker (D6).

Indexes: one composite index on `snaps(circleId ASC, createdAt DESC)` — declared in `firestore.indexes.json`. It backs both the latest-snap query and the cursor-paginated full-history query (D8), and is what A6 was missing on the SQLite side.

**Canonical in-app shape.** Every component reads this and only this, which is the fix for A2:

```javascript
// Snap — the single shape the UI knows about
{
  id: string,
  circleId: string,
  senderId: string,
  senderName: string,
  thumbKey: string,     // R2 key for the thumbnail
  fullKey: string,      // R2 key for the full image
  imageUrl: string,     // RESOLVED presigned GET URL for the thumb; '' until resolved
  caption: string,
  filterStyle: string,
  createdAt: string     // ISO 8601, always present
}
```

`imageUrl` is a *resolved* value, not a stored one: the service layer presigns the thumb's `thumbKey` and populates `imageUrl` before handing snaps to the UI (the grid binds `imageUrl` directly). The full image is fetched separately on tap via `fullKey`. `normalizeSnap` still fills `imageUrl` from legacy aliases when present, but for R2-era documents it is populated by the presign step, not read from the doc.

---

## Security Considerations

Two enforcement boundaries, both server-side and neither bypassable by a modified client:

**1. Firestore security rules** — the authoritative boundary for metadata (the structural fix for issue 1). The `snapImages` block is removed (D6); the snap `delete` rule is tightened so only the **sender** may delete their own snap (D7 manual delete):

```
users/{uid}          read, write   : auth.uid == uid
circles/{cid}        read          : auth.uid in resource.data.memberIds
                     create        : auth.uid in request.resource.data.memberIds
                     update        : auth.uid in resource.data.memberIds
                                     && only memberIds changed
                                     && memberIds grows by exactly the caller
snaps/{sid}          read          : auth.uid in circleOf(resource.data.circleId).memberIds
                     create        : request.resource.data.senderId == auth.uid
                                     && auth.uid in circleOf(request.resource.data.circleId).memberIds
                     update        : never
                     delete        : auth.uid in circleOf(resource.data.circleId).memberIds
                                     && resource.data.senderId == auth.uid   // sender-only (D7)
```

Joining by invite code needs a lookup on a collection the caller cannot yet read. Rather than opening `circles` up for querying, the join is a rules-checked `update` that appends only the caller's own uid, and the invite code is exchanged out of band.

**2. The Media Worker** — the authorization boundary for R2 bytes (D6). The bucket is private and not world-writable. Every `/uploads`, `/downloads`, and `/deletes` call must carry a valid Firebase ID token; the Worker verifies its signature and audience, resolves the `uid`, and confirms membership of the target circle by reading `circles/{circleId}` through the Firestore REST API **with the caller's own token** — so the same membership rules that protect Firestore also gate R2. Uploads are constrained to the caller's circle's key path; deletes require `senderId == uid`. Presigned URLs are short-lived so a leaked URL expires quickly.

Client-side, `securityValidator.js` stays as a UX guard — fail fast before an upload — but is no longer the security boundary it is currently pretending to be. The R2 credentials never leave the Worker; the client only ever holds `VITE_R2_WORKER_URL` and short-lived presigned URLs.

---

## Error Handling

| Scenario | Detection | Response | Recovery |
|---|---|---|---|
| Firebase env vars missing at build | `assertFirebaseEnv()` at module load | Throw with the list of missing keys | Build fails loudly instead of shipping a demo-mode APK |
| `VITE_R2_WORKER_URL` missing at build | Config assertion at module load | Throw naming the missing var | Build fails; the app cannot store/read images without the Worker |
| Presign request fails (Worker down / non-2xx) | `r2Client` checks the Worker response | Reject the publish (or the view) with the Worker status; no snap doc written | User retries; nothing partially persisted |
| Firebase ID token expired when calling the Worker | Worker returns `401` | `r2Client` refreshes the token (`getIdToken(true)`) and retries once; then surfaces the failure | Automatic on the retry; else user re-triggers |
| R2 upload (`PUT`) fails after presign | `PUT` response non-2xx / network error | Abort **before** writing Firestore; delete any object already uploaded | No metadata doc without objects; user retries |
| Firestore metadata write fails after R2 upload | `setDoc` rejects | Roll back by deleting the just-uploaded R2 objects via the Worker, then reject | No orphaned R2 objects without metadata (Property 3) |
| CORS misconfigured on the bucket | Browser blocks the direct `PUT`/`GET` | Surface a clear "storage not reachable" error | Fix bucket CORS (documented in Deployment); one-time setup |
| Image over size cap after max compression | `compressImage` post-condition | Reject with measured vs allowed size | User retakes or picks a smaller image |
| Offline when sending | Presign/`PUT` reject; `addDoc` queues | Toast "Couldn't send, check your connection"; Firestore offline persistence retries the metadata write once objects exist | User retries the upload on reconnect |
| Listener drops | Firestore SDK internal | SDK reconnects with its own backoff | Automatic. No hand-rolled retry |
| Rules deny a write | `permission-denied` | Toast "Not a member of this circle" | User re-joins with a valid code |
| Manual delete: R2 delete fails after metadata delete | Worker `/deletes` non-2xx | Metadata already gone (snap leaves the gallery); log the orphaned objects | Best-effort sweep can re-delete; orphan only costs storage |
| Camera unavailable | `getUserMedia` rejects | Show gallery-picker fallback, no dead preview | Retry button |
| FCM push not delivered (P2) | None (fire and forget) | Widget also refreshes when the app is foregrounded | App foreground sync is the backstop |
| Widget thumb fetch from R2 fails (P2) | `SnapMessagingService` fetch non-2xx / timeout | Retry up to 3× with timeout; leave the widget cache unchanged on final failure | Foreground sync / next push |

## Performance and Cost

| Metric | Now | After |
|---|---|---|
| Initial JS chunk | 928 KB, 1 chunk | ≤ 250 KB gzip for the initial route |
| Total JS | 928 KB | ≤ 600 KB gzip across chunks |
| Blocking network requests before first paint | 3 (2 preconnect + 1 font CSS) | 0 |
| Snap realtime payload | full image (up to 800 KB base64) | metadata + two short keys (~1 KB) — bytes never ride the listener |
| Thumbnail bytes | (inline) | fetched from R2 on demand, ≤ 64 KB, direct from edge (free egress) |
| Full image bytes | up to 800 KB, in Firestore | R2 object up to a few MB, fetched on tap only |
| Concurrent camera streams | 2 | 1 |
| History retained per circle | unbounded (never cleaned) | unbounded **by design** — every photo kept (D7) |
| Gallery load | all at once | cursor-paginated pages, newest-first (D8) |

**R2 free-tier headroom (per month):** 10 GB storage, 1,000,000 Class A operations (writes/lists), 10,000,000 Class B operations (reads), and **no egress fees**. At two users and a handful of snaps a day — two `PUT`s per snap, a few `GET`s per view — usage is a rounding error against these limits, and storage grows by a few MB per snap. This headroom is precisely why keeping every photo (D7) is viable: there is no storage pressure forcing a prune.

**Firebase headroom:** Firestore now stores only tiny metadata docs, so read/write byte volume and cost drop sharply versus the base64 model. Spark-plan quotas (20k writes/day, 50k reads/day) are not close at two users.

Where the bundle savings come from is unchanged: `manualChunks` vendor splitting, `React.lazy` on the two cold tabs, deleting the simulators, and the system font stack. Firebase v12 modular imports are already granular; dropping the `firebase/storage` import (unused) is part of the win.

## Testing Strategy

Deliberately minimal — Vitest, jsdom, `@testing-library/react`, `fast-check`, plus `@firebase/rules-unit-testing` against the emulator for the rules. No E2E harness, no CI pipeline; this is a two-person app.

- **Unit tests** for concrete examples and error paths: `validatePassword` boundaries, `getTimeAgo` bucket edges, `assertFirebaseEnv` on a missing key, `normalizeSnap` on a malformed document, `r2Client` token-refresh-and-retry on a `401`.
- **Property tests** (`fast-check`, ≥100 runs) for the pure logic the app's correctness hinges on: snap normalization (Property 1), serialization round-trip (Property 2), dimension math (Property 5), compression cap (Property 6), sanitization (Property 7), payload validation (Property 8), elapsed-time formatting (Property 9).
- **Rules tests** against the Firestore emulator, driven by generated membership sets: non-member reads denied (Property 10), sender forgery denied (Property 11), the `memberIds` join constraint (Property 12), and the sender-only snap delete (D7).
- **Publish atomicity and manual delete** (Properties 3, 4, 15) are exercised with the R2 client and Worker mocked: the ordering/rollback logic is unit-tested (upload-fails-before-Firestore, Firestore-fails-triggers-object-cleanup, delete-removes-exactly-two-keys). The live R2 round-trip is one integration check, not a property test.
- **No property tests** for: the Android widget and `RemoteViews` rendering (native UI), the Cloud Function's FCM send (external service, one integration test), Firestore SDK behaviour, or `compressImage` end-to-end (jsdom has no canvas — the pure sizing math is extracted and tested instead).

## Dependencies

**Remove:** `express`, `ws`, `sqlite3`, `multer`, `cors`, `uuid`.

**Add (dev):** `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `fast-check`, `eslint`, `eslint-plugin-react`, `eslint-plugin-react-hooks`, `@firebase/rules-unit-testing`, `firebase-tools`, `wrangler` (Cloudflare Worker dev/deploy).

**Add (Worker):** `aws4fetch` (or equivalent) for S3-style presigning against the R2 endpoint, inside `worker/`. The Worker runs on Cloudflare's runtime, isolated from the app bundle.

**Add (P2, D4a only):** `firebase-functions`, `firebase-admin` inside `functions/`.

**Add (P2, D5 only, native):** `firebase-bom` / `firebase-messaging` in `android/app/build.gradle`, plus `google-services.json`.

**Keep:** `react`, `react-dom`, `firebase`, `lucide-react`, `@capacitor/*`, `vite`, `tailwindcss`.

---

## Low-Level Design

Language: JavaScript / JSX for the app (matching the existing codebase), JavaScript for the Cloudflare Worker, Java for the Android widget, and the Firestore rules DSL for the security layer.

### Core Interfaces and Types

```javascript
// src/utils/snapModel.js — the A2 fix, now key-based (D6)
/** @typedef {{id,circleId,senderId,senderName,thumbKey,fullKey,imageUrl,caption,filterStyle,createdAt}} Snap */

export function normalizeSnap(docId: string, data: object): Snap
export function toFirestoreSnap(snap: Snap): { snapDoc: object }   // one doc now — no imageDoc
export function fromFirestoreSnap(docId: string, snapDoc: object): Snap

// src/utils/imageOptimizer.js — pure math extracted for testability
export const THUMB_MAX_BYTES: number          // 64 KB
export const FULL_MAX_BYTES: number            // relaxed: a few MB (R2, not Firestore)
export function computeTargetDimensions(w: number, h: number, max: number): {width, height}
export function estimateBase64Bytes(dataUrl: string): number
export async function compressImage(dataUrl: string, opts?: {maxDimension, targetBytes}): Promise<{dataUrl, bytes, dimensions}>
export async function makeSnapPayload(dataUrl: string): Promise<{thumb: string, full: string}>  // data URLs

// src/utils/r2Client.js — NEW: the browser side of the Media Worker (D6)
export async function presignUpload(circleId, snapId): Promise<{thumb:{key,url}, full:{key,url}}>
export async function uploadObject(putUrl: string, blob: Blob): Promise<void>
export async function presignDownload(keys: string[]): Promise<Record<string,string>>  // key -> GET url
export async function resolveThumbUrls(snaps: Snap[]): Promise<Snap[]>                  // fills imageUrl
export async function deleteObjects(keys: string[]): Promise<void>

// src/utils/firebaseService.js — Firestore metadata + R2 orchestration
export async function signUp(email, password, displayName): Promise<User>
export async function signIn(email, password): Promise<User>
export async function signOutUser(): Promise<void>
export function subscribeAuthState(cb: (User|null) => void): Unsubscribe
export async function createCircle(name, uid): Promise<Circle>
export async function joinCircleByCode(code, uid): Promise<Circle>
export function subscribeCircles(uid, cb: (Circle[]) => void): Unsubscribe
export function subscribeLatestSnap(circleId, cb: (Snap|null, Error|null) => void): Unsubscribe
export async function fetchSnapHistoryPage(circleId, pageSize, cursor?): Promise<{snaps: Snap[], cursor}>  // D8
export async function publishSnap(input: {circleId, caption, filterStyle, imageDataUrl}, user: User): Promise<Snap>
export async function deleteSnap(snap: Snap, user: User): Promise<void>   // manual delete (D7)
export async function loadFullImage(snap: Snap): Promise<string>          // presigned GET of fullKey

// src/hooks/*
export function useToast(): { toast: string|null, showToast: (msg, ms?) => void }
export function useAuth(): { user: User|null, loading: boolean }
export function useCircle(user): { circle: Circle|null, circles: Circle[], loading: boolean }
export function useLatestSnap(circleId): { snap: Snap|null, error: Error|null }
export function useSnapHistory(circleId): { snaps: Snap[], loadMore: () => void, hasMore: boolean, loading: boolean }
```

### Key Functions with Formal Specifications

#### `normalizeSnap(docId, data)`

**Pre-conditions:** `docId` is a non-empty string. `data` is an object; any individual field may be missing, `null`, or of an unexpected type.

**Post-conditions:**
- Returns a `Snap` in which **every** field is present and of the declared type — total, never throws.
- `result.id === docId` (or the source `id`, or `''`).
- `result.thumbKey`/`result.fullKey` are the stored keys (or `''`).
- `result.imageUrl` is `data.image_url ?? ''` for legacy documents; for R2-era documents it is `''` here and populated later by `resolveThumbUrls` (the presign step). It is never read as base64 image data.
- `result.createdAt` is a valid ISO-8601 string: `data.createdAt` if it is a Firestore `Timestamp`, else `data.createdAtISO`, else `data.created_at`, else the normalization time.
- `result.filterStyle ∈ {'normal','warm','vintage','mono'}`; anything else collapses to `'normal'`.
- No side effects.

**Loop invariants:** none.

#### `computeTargetDimensions(w, h, max)`

**Pre-conditions:** `w > 0`, `h > 0`, `max > 0`, all finite.

**Post-conditions:**
- `result.width ≤ max` and `result.height ≤ max`; both integers `≥ 1`.
- If `max(w,h) ≤ max` then `result === {width: w, height: h}` (identity on already-small inputs).
- Aspect ratio preserved within rounding: `|result.width/result.height − w/h| ≤ 2/min(result.width, result.height)`.
- Pure.

#### `compressImage(dataUrl, opts)`

**Pre-conditions:** `dataUrl` is a decodable image data URL. A DOM `canvas` is available.

**Post-conditions:**
- On success, `estimateBase64Bytes(result.dataUrl) ≤ opts.targetBytes`, **or** the quality floor (0.35) and scale floor (0.5×) were both reached — in which case it rejects rather than returning something oversized.
- The thumb target is `THUMB_MAX_BYTES` (64 KB, ~320px). The full target is `FULL_MAX_BYTES`, now relaxed to a few MB (R2 stores real blobs, so the tight 300 KB Firestore budget no longer applies) with a longest edge up to ~2048px. The thumbnail stays small for grid/widget performance.
- Output MIME is `image/jpeg`. Does not mutate the input.

**Loop invariants:** in the quality-reduction loop — `quality` strictly decreases each iteration, `bytes` is monotonically non-increasing; terminates at the fixed floor.

#### `publishSnap(input, user)`

**Pre-conditions:** `user` is authenticated and a member of `input.circleId`. `input.imageDataUrl` passes `validateDataUrl`. `input.caption.length ≤ 140` after sanitization.

**Post-conditions:**
- On success: both R2 objects (`thumbKey`, `fullKey`) exist **and** exactly one `snaps/{id}` document exists referencing them, with `senderId === user.uid`, `caption === sanitizeInput(input.caption).slice(0,140)`, and a valid `createdAt`.
- **Cross-store atomicity (Property 3):** objects are uploaded to R2 first; the Firestore metadata doc is written last. If any `PUT` fails, no Firestore doc is written and any already-uploaded object is deleted — so there is never metadata without objects, nor objects without metadata. If the Firestore write fails after uploads succeed, both R2 objects are deleted (rollback) before the rejection.
- **No overwrite (Property 4):** the snap id is freshly generated, so publishing a new snap never overwrites or removes any existing snap; every successfully published snap remains readable in history until its sender manually deletes it.
- No retention pruning runs (D7 — removed).
- On failure: caller sees a rejected promise; no fabricated success object.
- Idempotence: not idempotent — each call creates a distinct snap by design.

#### `deleteSnap(snap, user)` — manual delete (D7)

**Pre-conditions:** `user` is authenticated. `snap.senderId === user.uid` (only the sender may delete their own photo; the rules enforce this server-side). `snap.id`, `snap.thumbKey`, `snap.fullKey` identify one snap.

**Post-conditions:**
- On success: the `snaps/{snap.id}` metadata doc is deleted **and** both R2 objects (`thumbKey`, `fullKey`) are deleted — exactly those two keys, nothing else (Property 15).
- **Isolation (Property 15):** no other snap's metadata doc or R2 objects are touched. Deleting one photo never affects any other photo.
- Order: the metadata doc is deleted first (the snap immediately leaves the gallery/latest), then the R2 objects via the Worker's `/deletes`. If the metadata delete fails, nothing is deleted and the call rejects. If the R2 delete fails after the metadata delete, the orphaned objects are logged for a best-effort sweep (they only cost storage) and the call still surfaces the partial failure.
- Not idempotent against a missing snap: deleting an already-deleted snap is a no-op that resolves.

#### `useToast()`

**Pre-conditions:** called inside a React component.

**Post-conditions:**
- At most one pending timer per hook instance at any moment.
- `showToast(m)` replaces any in-flight message and **restarts** the full duration.
- On unmount, any pending timer is cleared; no `setState` after unmount. (Issue 8 fix.)

### Algorithmic Pseudocode

#### Publish a snap (presign → upload → publish)

```pascal
ALGORITHM publishSnap(input, user)
INPUT:  input (circleId, caption, filterStyle, imageDataUrl), user
OUTPUT: snap of type Snap

BEGIN
  ASSERT user <> NULL AND user.uid <> NULL AND input.circleId <> ""

  // 1. Client-side guard. Cheap rejection before any compression or upload.
  validation <- validateDataUrl(input.imageDataUrl)
  IF NOT validation.valid THEN RAISE Error(validation.error) END IF

  // 2. Two-tier compression. Thumb is small for grid/widget; full is a bounded
  //    blob (a few MB) now that R2 — not Firestore — stores the bytes.
  payload <- makeSnapPayload(input.imageDataUrl)      // { thumb, full } data URLs
  thumbBlob <- dataUrlToBlob(payload.thumb)
  fullBlob  <- dataUrlToBlob(payload.full)

  snapId <- newDocId(collection: "snaps")

  // 3. Ask the Worker to presign the two PUT URLs. The Worker verifies our
  //    Firebase ID token and that we are a member of input.circleId, and keys
  //    the objects under circles/{circleId}/snaps/{snapId}/.
  { thumb, full } <- r2Client.presignUpload(input.circleId, snapId)

  // 4. Upload BYTES to R2 first (objects before metadata). If either PUT fails,
  //    delete whatever was uploaded and abort — no metadata doc is written, so
  //    there are never orphaned objects and never a doc without its objects.
  TRY
    r2Client.uploadObject(thumb.url, thumbBlob)
    r2Client.uploadObject(full.url,  fullBlob)
  CATCH e
    r2Client.deleteObjects([thumb.key, full.key])     // best-effort cleanup
    RAISE e
  END TRY

  // 5. Write the metadata doc LAST, referencing the R2 keys. Rules verify
  //    senderId == auth.uid here. If this fails, roll back both R2 objects.
  TRY
    setDoc("snaps/" + snapId, {
      id:          snapId,
      circleId:    input.circleId,
      senderId:    user.uid,
      senderName:  user.name,
      thumbKey:    thumb.key,
      fullKey:     full.key,
      caption:     sanitizeInput(truncate(input.caption, 140)),
      filterStyle: normalizeFilter(input.filterStyle),
      createdAt:   serverTimestamp()
    })
  CATCH e
    r2Client.deleteObjects([thumb.key, full.key])     // rollback: no orphans
    RAISE e
  END TRY

  // No pruning (D7): every photo is kept.
  RETURN normalizeSnap(snapId, readBack)
END
```

**Pre-conditions:** authenticated member of `input.circleId`; a decodable image data URL.
**Post-conditions:** both R2 objects and one `snaps` doc referencing them exist; `senderId == user.uid`; the thumb is within its cap and the full within its (relaxed) cap; no snap is overwritten. On any failure, no partial state remains.
**Loop invariants:** none directly; delegated to `compressImage`.

#### Manual delete (D7)

```pascal
ALGORITHM deleteSnap(snap, user)
INPUT:  snap (id, circleId, senderId, thumbKey, fullKey), user
OUTPUT: none

BEGIN
  ASSERT user <> NULL AND user.uid <> NULL
  // Only the sender may delete their own photo (rules enforce this too).
  IF snap.senderId <> user.uid THEN RAISE Error("Only the sender can delete this photo") END IF

  // 1. Delete the metadata doc first: the snap immediately leaves the gallery
  //    and the latest-snap listener. A denied/failed delete aborts here with
  //    nothing removed.
  deleteDoc("snaps/" + snap.id)

  // 2. Delete exactly this snap's two R2 objects via the Worker. Targeting the
  //    two keys guarantees no other snap is affected.
  TRY
    r2Client.deleteObjects([snap.thumbKey, snap.fullKey])
  CATCH e
    // Metadata is already gone; the orphaned objects only cost storage. Log for
    // a best-effort sweep and surface the partial failure.
    log("Deleted snap metadata but R2 objects remain", snap.id, e)
    RAISE e
  END TRY
END
```

**Pre-conditions:** authenticated sender of `snap`.
**Post-conditions:** on success, `snaps/{snap.id}` and both R2 objects for that snap are gone; no other snap's metadata or objects are touched (Property 15).
**Loop invariants:** none.

#### Load the full image on tap

```pascal
ALGORITHM loadFullImage(snap)
INPUT:  snap (fullKey, thumbKey)
OUTPUT: url (a presigned GET URL for display)

BEGIN
  ASSERT signedIn()
  keyToLoad <- (snap.fullKey <> "") ? snap.fullKey : snap.thumbKey   // fall back to thumb
  IF keyToLoad = "" THEN RETURN snap.imageUrl END IF                 // last resort
  urls <- r2Client.presignDownload([keyToLoad])                      // Worker checks membership
  RETURN urls[keyToLoad]
END
```

#### Widget refresh, native side (P2) — fetch thumb from R2

```pascal
ALGORITHM onFcmDataMessage(context, data)
INPUT:  data (snapId, circleId, thumbKey, senderName, caption, createdAt)
OUTPUT: none (side effect: widget redraws — latest photo only)

BEGIN
  IF data.snapId IS NULL THEN RETURN END IF

  // Idempotence guard (Property 14). FCM may redeliver the same message.
  IF prefs.getString("last_snap_id") = data.snapId THEN RETURN END IF

  // The push carries the R2 key, not bytes. Ask the Worker (with the ID token
  // the WebView published) to presign a GET for the thumb, then download it.
  getUrl <- worker.presignDownload(idTokenFromPrefs, [data.thumbKey])[data.thumbKey]
  bytes  <- httpGetWithTimeoutAndRetries(getUrl, timeout=10s, attempts=3)
  IF bytes IS NULL THEN RETURN END IF        // leave the cache unchanged (16.8)

  file <- filesDir + "/widget_snap.jpg"
  writeAtomically(file, bytes)               // temp file + rename

  prefs.edit()
    .putString("last_snap_id",  data.snapId)
    .putString("sender_name",   data.senderName)
    .putString("caption",       data.caption)
    .putLong  ("created_at_ms", data.createdAt)
    .putString("image_path",    file)
    .commit()

  // INVARIANT: prefs published only after the image file is fully written; the
  // widget never points at a partial file. Updating to the newest photo does
  // NOT delete or replace any stored photo in R2 or Firestore (widget is
  // display-only).
  AppWidgetManager.updateAppWidget(getIds(SnapWidgetProvider), buildRemoteViews(context, prefs))
END
```

**Post-conditions:** either the widget shows the new snap, or it is unchanged — never a half-written image. Idempotent on `snapId`. The widget shows only the single latest photo and never mutates stored photos (Property 14).

#### FCM fan-out Cloud Function (P2, D4a)

```pascal
ALGORITHM onSnapCreated(snapshot)
INPUT:  snapshot (the newly created snaps/{id} document)
OUTPUT: none (side effect: FCM data message)

BEGIN
  snap   <- snapshot.data()
  circle <- getDoc("circles/" + snap.circleId)
  IF circle IS NULL THEN RETURN END IF

  recipients <- circle.memberIds WHERE uid <> snap.senderId

  FOR each uid IN recipients DO
    tokens <- getDoc("users/" + uid).fcmTokens
    FOR each t IN tokens DO
      // Data-only message. Carries the R2 KEY (thumbKey) + circleId, never the
      // image bytes — the service fetches the thumb from R2 by key.
      send({
        token: t,
        data: {
          snapId:     snap.id,
          circleId:   snap.circleId,
          thumbKey:   snap.thumbKey,
          senderName: snap.senderName,
          caption:    snap.caption,
          createdAt:  toMillis(snap.createdAt)
        },
        android: { priority: "high" }
      })
    END FOR
  END FOR
END
```

**Post-conditions:** every non-sender member device with a live token receives one data message per snap, carrying the thumb's R2 key. Send failures are logged; the app's foreground sync is the backstop. Dead tokens are pruned from the user doc.

### Example Usage

```javascript
// src/App.jsx — shell only. State lives in hooks; the two heavy tabs are split.
const SnapGallery   = lazy(() => import('./components/SnapGallery'));
const CircleManager = lazy(() => import('./components/CircleManager'));

export default function App() {
  const { user, loading } = useAuth();
  const { circle }        = useCircle(user);
  const { snap }          = useLatestSnap(circle?.id);   // latest only (widget preview)
  const { toast, showToast } = useToast();
  const [tab, setTab] = useState('home');

  if (loading) return <Splash />;
  if (!user)   return <AuthScreen />;

  return (
    <Shell tab={tab} onTab={setTab} toast={toast}>
      {tab === 'home'    && <><WidgetPreview snap={snap} /><CameraSnap circle={circle} user={user} onSent={() => showToast('Sent')} /></>}
      {tab === 'gallery' && <Suspense fallback={<Spinner />}><SnapGallery circleId={circle?.id} user={user} /></Suspense>}
      {tab === 'circle'  && <Suspense fallback={<Spinner />}><CircleManager user={user} circle={circle} /></Suspense>}
    </Shell>
  );
}
```

```javascript
// Sending a snap: compress → presign → PUT to R2 → write metadata. One call.
const snap = await publishSnap(
  { circleId: circle.id, caption, filterStyle, imageDataUrl: captured },
  user
);

// Gallery: full history, paginated, thumbs resolved to presigned GET URLs.
const { snaps, loadMore, hasMore } = useSnapHistory(circle.id);
// ...render snaps (imageUrl already presigned); on scroll end -> loadMore()

// Deleting your own photo removes the metadata doc AND both R2 objects.
await deleteSnap(snap, user);
```

### File-by-File Change List

**Delete (11 files + 1 directory)**

| Path | Reason |
|---|---|
| `server/index.js`, `server/db.js`, `server/data/`, `server/uploads/` | D1 |
| `test_server.js` | Throwaway script for the deleted server |
| `src/components/DualDeviceSimulator.jsx` | D2. Also the cause of A4 |
| `src/components/FCMPushSimulator.jsx` | D2. Replaced by real FCM |
| `src/components/FirebaseConfigModal.jsx` | Config moves to build-time env |
| `src/utils/storagePruner.js` | No-op stub; D7 keeps every photo |
| `src/utils/prune.js` | **Rework:** retention pruning removed entirely (D7) |

**Add**

| Path | Contents | Phase |
|---|---|---|
| `.env.example` | `VITE_FIREBASE_*` **and `VITE_R2_WORKER_URL`** | P0 |
| `src/config/env.js` | `firebaseEnv`, `assertFirebaseEnv()`, and the Worker-URL assertion | P0 |
| `src/utils/snapModel.js` | `normalizeSnap`, `toFirestoreSnap`, `fromFirestoreSnap` (key-based) | P0 |
| `src/hooks/useToast.js` | Timer-safe toasts | P0 |
| `src/hooks/useAuth.js` | Auth state + `fcmTokens` registration | P0 |
| `src/hooks/useCircle.js` | Circle bootstrap and membership | P0 |
| `src/hooks/useLatestSnap.js` | `onSnapshot` latest + native widget cache bridge | P0 |
| `src/hooks/useSnapHistory.js` | Cursor-paginated full history (D8) | R2 / P1 |
| `src/utils/r2Client.js` | Presign upload/download, PUT/GET bytes, delete (D6) | R2 |
| `worker/src/index.js`, `worker/wrangler.toml`, `worker/package.json` | The Media Worker: verify token + membership, presign/delete (D6) | R2 |
| `firestore.rules` | Membership-scoped; no `snapImages`; sender-only snap delete | P0 |
| `firestore.indexes.json` | `snaps(circleId ASC, createdAt DESC)` — latest + pagination | P0 |
| `firebase.json`, `.firebaserc` | Emulator + deploy config | P0 |
| `eslint.config.js`, `vitest.config.js` | Tooling | P1 |
| `src/utils/*.test.js`, `src/hooks/*.test.js`, `tests/rules.test.js` | Unit + property + rules tests | P1 |
| `functions/index.js`, `functions/package.json` | `onSnapCreated` FCM fan-out (carries `thumbKey`) | P2 (D4a) |
| `android/.../SnapWidgetProvider.java`, `res/layout/widget_snap.xml`, `res/xml/snap_widget_info.xml` | Native widget (latest photo) | P2 (D5) |
| `android/.../SnapMessagingService.java` | FCM receiver; fetch thumb from R2 via presigned GET | P2 (D5) |
| `android/keystore.properties.example` | Release signing template | P1 |

**Modify**

| Path | Change | Phase |
|---|---|---|
| `src/firebase.js` | Env-based init; delete `localStorage` config, demo-mode branch, `firebase/storage` import | P0 |
| `src/utils/firebaseService.js` | Firestore-only; **snap writes store `thumbKey`/`fullKey` and upload bytes to R2 via `r2Client`; add `deleteSnap`; replace 50-cap `subscribeSnapHistory` with `fetchSnapHistoryPage`; `loadFullImage` presigns `fullKey`; remove the `pruneCircle` call**. Delete Express fallbacks (A1) and dead exports (A3); stop escaping emails (A7) | P0 + R2 |
| `src/components/AuthModal.jsx` | Remove the demo-mode success path; surface real Firebase error codes | P0 |
| `src/components/CameraSnap.jsx` | Ref-held stream, stop tracks on unmount (A5); single instance; call `publishSnap`; emit thumb + full | P0 |
| `src/components/HomeScreenWidget.jsx` | Canonical `Snap` (A2); `React.memo`; thumb via presigned `imageUrl` | P0 + R2 |
| `src/components/SnapGallery.jsx` | `useSnapHistory` (paginated, D8); presigned thumbs; `loadFullImage` on tap; per-snap delete for the sender (D7) | R2 |
| `src/components/CircleManager.jsx` | `createCircle`/`joinCircleByCode`; show `inviteCode` | P0 |
| `src/App.jsx` | Delete WebSocket effect, user-switcher, config button, simulator tabs; move state to hooks; lazy-load cold tabs; `useToast` | P0/P1 |
| `src/utils/imageOptimizer.js` | Extract pure math; `makeSnapPayload`; **relax `FULL_MAX_BYTES` to a few MB and `FULL_MAX_DIMENSION` to ~2048** (R2, not Firestore); keep thumb small | P0/R2 |
| `src/utils/securityValidator.js` | UX guard; note `sanitizeInput` non-idempotence (A9); drop use on emails | P1 |
| `index.html`, `tailwind.config.js` | System font stack (issue 11) | P1 |
| `vite.config.js` | `manualChunks`; delete dead dev proxies | P1 |
| `package.json` | Drop 6 server deps; add dev deps incl. `wrangler`; `test`/`test:rules`; `build:apk` → `assembleRelease` | P1 |
| `android/app/build.gradle`, `AndroidManifest.xml` | Signing, minify, permission trim (A8); FCM service/receiver (P2) | P1/P2 |

### Phasing

**P0 — Security and correctness (Firebase backbone).** Largely already implemented; the app is unsafe or broken on a real device without these.

1. Delete `server/` and `test_server.js` (D1).
2. `firestore.rules` + indexes, emulator-tested (real authorization).
3. Remove the demo-mode auth bypass and the header user-switcher.
4. Build-time config; delete `FirebaseConfigModal`.
5. `snapModel.js` + normalize every read site (A2).
6. Firestore-only service layer: circles, latest, publish (A1, A3).
7. Delete the WebSocket effect (issues 3, 4).
8. Fix the camera stream lifecycle and the duplicate instance (A4, A5).
9. Stop escaping email addresses (A7).

**R2 — Storage migration (the confirmed architecture change).** Reworks the parts of P0 that were built against base64-in-Firestore. Sequenced right after the P0 correctness fixes and before the remaining P1 polish, because publish/read now depend on it.

10. Stand up the Media Worker (`worker/`): token verification, membership check, presign upload/download, delete. Deploy; configure R2 bucket + CORS + secrets.
11. `src/utils/r2Client.js` and the `VITE_R2_WORKER_URL` config assertion.
12. Rework `snapModel.js` to `thumbKey`/`fullKey`; drop `toFirestoreSnap`'s `imageDoc`.
13. Rework `firebaseService.publishSnap` to the presign→upload→publish flow with rollback; remove the base64 writes and the `snapImages` doc.
14. Remove retention pruning (D7): delete `prune.js`, drop the `pruneCircle` call, remove the `snapImages` rules block, tighten snap delete to sender-only.
15. Add `deleteSnap` (manual delete) and wire per-snap delete into the gallery.
16. Replace the 50-cap history with cursor pagination (`fetchSnapHistoryPage` + `useSnapHistory`); gallery renders presigned thumbs, loads full on tap (D8).
17. Relax the full-image cap in `imageOptimizer.js` (R2, not Firestore).

**P1 — Optimization and dead-code removal.**

18. Delete the simulators and demo scaffolding (D2).
19. `useToast` (issue 8).
20. `manualChunks` + `React.lazy` + memoization (issues 7, 9).
21. System font stack (issue 11).
22. ESLint flat config; Vitest + fast-check; the property tests.
23. Release signing, `minifyEnabled`, permission trim (issue 14, A8).

**P2 — The real home screen widget (gated on D4 and D5).**

24. `google-services.json`, `firebase-messaging`, FCM token registration onto `users/{uid}.fcmTokens`.
25. `SnapWidgetProvider` + `RemoteViews` layout + `appwidget-provider` metadata (latest photo only).
26. `SnapMessagingService`: presign the thumb GET against the Worker, fetch from R2, atomic file write + prefs publish + widget update.
27. `onSnapCreated` Cloud Function fan-out carrying `thumbKey`/`circleId` (D4a) — or the WorkManager poller (D4b).
28. Foreground sync as the backstop when a push is missed.

### Previously-completed pieces that now need rework

The Firebase backbone was already implemented against the base64-in-Firestore model. This architecture change reworks four specific areas:

- **Base64 image storage → R2.** The `snapImages/{id}` collection, the `thumbData`/`fullData` base64 fields, and the two-document publish in `firebaseService.js` / `snapModel.js` are replaced by R2 objects plus `thumbKey`/`fullKey` on a single metadata doc. `loadFullImage` now presigns from R2 instead of reading `snapImages`.
- **Retention pruning → removed.** `prune.js` (`selectSnapsToPrune`, `pruneCircle`) and the best-effort prune call in `publishSnap` are deleted; the `storagePruner.js` stub goes with them. Every photo is kept (D7).
- **Single-latest / 50-cap gallery → full paginated history.** `subscribeSnapHistory` (capped at 50) is replaced by cursor pagination (D8). The widget's single-latest behavior is unchanged.
- **FCM thumbnail source → R2.** The Cloud Function and `SnapMessagingService` no longer fetch the thumbnail from Firestore; the push carries the R2 `thumbKey` and the service fetches the bytes from R2 via a presigned GET.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — a formal statement about what the system should do, and the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

> **Changes from the previous version.** The old Property 3 (prune partition) and Property 4 (prune idempotence) are **removed** — retention pruning no longer exists (D7). Their slots are reused for the two new publish-integrity properties, and a new Property 15 covers manual delete. Properties 1, 2, and 5–14 keep their numbers so downstream references stay stable; Property 2 is reworded for the key-based model. Properties 3, 4, and 15 map to Requirement 14, which will be **repurposed** from "Snap Retention Pruning" to "Keep Every Photo & Manual Delete" (and Requirement 2.8 to cross-store atomicity) in the requirements phase. The requirement numbers cited below are provisional until then; the requirements document has **not** yet been updated.

### Property 1: Snap normalization is total

*For any* document id and *any* arbitrary object — including one with missing, null, or wrongly-typed fields — `normalizeSnap` returns a `Snap` in which every declared field is present and of its declared type, `id` equals the given document id, `createdAt` parses as a valid date, and `filterStyle` is one of the four known filters.

**Validates: Requirements 3.2, 3.3**

### Property 2: Snap serialization round-trips

*For any* canonical `Snap`, serializing it with `toFirestoreSnap` and reading it back with `fromFirestoreSnap` yields a `Snap` equal to the original on every field except `imageUrl` — which is a resolved presigned URL, not a stored field, and is re-derived from `thumbKey` at read time.

**Validates: Requirements 3.4**

### Property 3: Publish is atomic across R2 and Firestore

*For any* publish attempt, the system never ends in a partial state: there is never a `snaps/{id}` metadata document without both of its R2 objects, and never an orphaned R2 object without a referencing metadata document. If the R2 uploads fail no metadata is written; if the metadata write fails the uploaded objects are deleted.

**Validates: Requirements 2.8**

### Property 4: A published snap persists and is never overwritten

*For any* sequence of successful publishes to a circle, every published snap remains present and readable in the circle's history — publishing a new snap never overwrites, replaces, or removes a previously published snap — until that snap's sender manually deletes it.

**Validates: Requirements 14.1**

### Property 5: Dimension scaling bounds and preserves shape

*For any* positive width, height, and maximum, `computeTargetDimensions` returns integer dimensions both at or below the maximum, at least 1 on each axis, equal to the input when the input already fits, and with the aspect ratio preserved to within rounding error.

**Validates: Requirements 13.2**

### Property 6: Compression respects its declared cap

*For any* image and *any* target byte size, `compressImage` either returns a payload whose estimated size is at or below the target, or rejects — it never resolves with a payload above its own stated limit. (The full-image target is now the relaxed R2 cap; the thumbnail target stays 64 KB.)

**Validates: Requirements 13.3, 13.5**

### Property 7: Sanitization eliminates markup

*For any* string, the output of `sanitizeInput` contains no raw `<`, `>`, `"`, `'`, or `/` character.

**Validates: Requirements 2.6**

### Property 8: Payload validation agrees with the size limit

*For any* base64 image data URL with an allowed MIME type, `validateDataUrl` reports valid exactly when the decoded size is at or below the 5 MB cap, and reports invalid for every disallowed MIME type regardless of size.

**Validates: Requirements 2.7**

### Property 9: Elapsed-time formatting is monotone and total

*For any* two timestamps at or before a given "now", the one further in the past never formats to a smaller time unit than the more recent one, and every input produces a non-empty string.

**Validates: Requirements 3.5**

### Property 10: Non-members cannot read a circle's snaps

*For any* circle, *any* set of member uids, and *any* uid outside that set, a read of that circle's documents in `circles` or `snaps` by that uid is denied by the security rules; likewise the Media Worker refuses to presign that circle's R2 objects for a non-member.

**Validates: Requirements 6.1, 6.2**

### Property 11: A snap's sender cannot be forged

*For any* authenticated uid and *any* `senderId` different from it, a create in `snaps` carrying that `senderId` is denied, regardless of circle membership.

**Validates: Requirements 6.3**

### Property 12: Joining a circle cannot remove or add other members

*For any* circle membership list and *any* authenticated uid, an update to `memberIds` is accepted only if the resulting list equals the original plus that same uid, and is denied for every other resulting list.

**Validates: Requirements 6.6**

### Property 13: Toasts keep at most one live timer

*For any* sequence of toast messages shown at arbitrary intervals, at most one timer is pending at any moment, the most recent message is displayed for its full duration, and unmounting leaves no pending timer and triggers no state update.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4**

### Property 14: Widget cache updates are atomic and idempotent

*For any* sequence of incoming snap payloads, the widget's persisted state either fully reflects one of them or is unchanged — never partially written — and re-delivering a payload whose `snapId` matches the current state is a no-op. Updating the widget to the newest photo never deletes or replaces any stored photo.

**Validates: Requirements 16.4, 16.5**

### Property 15: Manual delete removes exactly the targeted snap

*For any* snap and *any* other snaps in the same circle, deleting that snap removes exactly its `snaps/{id}` metadata document and its two R2 objects (`thumbKey`, `fullKey`) and nothing else — no other snap's metadata or objects are affected.

**Validates: Requirements 14.2, 14.3**
