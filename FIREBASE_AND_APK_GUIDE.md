# Firebase Setup & APK Build Guide — SnapIt Widget

End-to-end setup for the Firebase backend and the signed Android release build.

> This guide was rewritten after the optimization work. If you remember a
> "🔥 Firebase Settings" button, a Cloud Storage bucket, an Express server, or a
> debug APK, all four are gone — see [What changed](#what-changed) at the end.

---

## Table of Contents

1. [Firebase project setup](#1-firebase-project-setup)
2. [Enable Email/Password authentication](#2-enable-emailpassword-authentication)
3. [Create the Firestore database](#3-create-the-firestore-database)
4. [Configure the app (`.env`)](#4-configure-the-app-env)
5. [Deploy security rules and indexes](#5-deploy-security-rules-and-indexes)
6. [Optional: FCM push for the home screen widget](#6-optional-fcm-push-for-the-home-screen-widget)
7. [Build a signed release APK](#7-build-a-signed-release-apk)
8. [Verifying your work](#8-verifying-your-work)
9. [Troubleshooting](#9-troubleshooting)
10. [What changed](#what-changed)

---

## 1. Firebase project setup

1. Go to the [Firebase Console](https://console.firebase.google.com/) and create a project.
2. Open **Project Settings** (gear icon) → **Your apps** → **Web** (`</>`).
3. Register the app and copy the `firebaseConfig` values. You need all six:
   `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`.

Then point the Firebase CLI at the project:

```bash
npx firebase login
npx firebase use --add        # select your project, alias it "default"
```

This writes `.firebaserc`. The committed one points at a project id of
`snapit-optimization` — replace it with yours.

> **Cloud Storage is NOT used.** Images are stored as base64 inside Firestore
> documents, which keeps the app on the Spark (free) plan. `storageBucket` is still
> required because the Firebase Web SDK expects it in the config object, but no
> bucket is ever read or written.

---

## 2. Enable Email/Password authentication

1. **Build** → **Authentication** → **Get started**.
2. **Sign-in method** tab → enable **Email/Password** → **Save**.

No other provider is wired up. `AuthModal` uses
`createUserWithEmailAndPassword` / `signInWithEmailAndPassword`, and email
addresses are passed through to Firebase Auth exactly as typed.

---

## 3. Create the Firestore database

1. **Build** → **Firestore Database** → **Create database**.
2. Pick a region close to your users.
3. Choose **Production mode**. Do not start in test mode — you are deploying real
   rules in step 5, and test mode would leave the database world-readable in the
   meantime.

### Data model

Images are split across two documents that share an id, so the realtime listener
stays small and the full-size image is fetched only when someone opens it.

| Collection | Fields |
|---|---|
| `users/{uid}` | `uid`, `name`, `email`, `avatar`, `createdAt`, `fcmTokens[]` |
| `circles/{inviteCode}` | `id`, `name`, `inviteCode`, `memberIds[]`, `createdBy`, `createdAt` |
| `snaps/{snapId}` | `id`, `circleId`, `senderId`, `senderName`, `thumbData`, `caption`, `filterStyle`, `createdAt` |
| `snapImages/{snapId}` | `snapId`, `circleId`, `fullData` |

Notes worth knowing:

- **The invite code IS the circle document id.** That is what makes joining
  possible under membership-scoped rules: a non-member cannot query `circles`, but
  they can issue a rules-checked update to a circle whose id they were told.
- `thumbData` is a base64 JPEG data URL capped at 64 KB decoded (~87 KB stored);
  `fullData` is capped at 300 KB decoded (~400 KB stored). Both stay well under
  Firestore's 1 MiB per-document limit.
- A circle holds **at most two members**, enforced by the security rules.
- Each circle retains its **30 most recent snaps**; older ones are pruned in the
  background after a publish.

---

## 4. Configure the app (`.env`)

Configuration is **build-time only** — there is no settings screen and no
`localStorage` fallback.

```bash
cp .env.example .env
# then fill in every VITE_FIREBASE_* value from step 1
```

All six `VITE_FIREBASE_*` variables are required. `assertFirebaseEnv()` throws at
module load naming every missing variable, so a misconfigured build fails loudly
rather than silently shipping something that cannot connect.

`VITE_FIREBASE_VAPID_KEY` is optional and only affects push in a desktop browser;
the Android build gets its FCM token from the native bridge instead.

> `.env` is gitignored. Never commit it.

---

## 5. Deploy security rules and indexes

The rules and indexes live in the repo and are the authoritative copies — edit
them here, not in the console.

```bash
npx firebase deploy --only firestore:rules,firestore:indexes
```

- `firestore.rules` — membership-scoped authorization. Reads and writes require
  auth; snaps are readable only by members of their circle; a snap's `senderId`
  cannot be forged; a join may only append the caller's own uid and only while the
  circle has room for a second member.
- `firestore.indexes.json` — the two composite indexes on
  `snaps(circleId, createdAt)`, descending for the newest-first listeners and
  ascending for the oldest-first prune query.

Verify the rules locally before deploying:

```bash
npm run test:rules
```

---

## 6. Optional: FCM push for the home screen widget

The widget shows the latest snap from a local cache. **Two things write that
cache:**

1. **App foreground sync** — works on the free Spark plan, no extra setup. When
   you open the app it pushes the latest snap to the widget through the native
   `WidgetCache` plugin.
2. **FCM data push** — updates the widget without opening the app. Needs the Blaze
   plan, because it requires a Cloud Function.

A third component, `WidgetRefreshWorker`, runs every 15 minutes but only
**re-renders** from the cache (it keeps the "2m ago" label honest). It does not
fetch, so it is not a substitute for either writer above.

**If you skip this section the app works fine** — the widget just updates when you
open the app rather than on delivery.

### 6a. Add `google-services.json`

1. **Project Settings** → **Your apps** → **Add app** → **Android**.
2. Package name: `com.snapit.widget`.
3. Download `google-services.json` → place it at `android/app/google-services.json`.

Without this file the google-services Gradle plugin is skipped and FCM is inert.

### 6b. Upgrade to Blaze and set a budget alert

1. Console → **Usage and billing** → **Details & settings** → **Modify plan** → Blaze.
2. Set a **budget alert** immediately. Blaze is pay-as-you-go; the alert is your
   guardrail.

### 6c. Deploy the fan-out function

```bash
cd functions && npm install && cd ..
npx firebase deploy --only functions
```

`onSnapCreated` fires on `snaps/{id}` create and sends a data-only, high-priority
message carrying `snapId` to every circle member except the sender. The thumbnail
is *not* in the payload (FCM caps data at ~4 KB); the native
`SnapMessagingService` fetches it by id.

### How the native side authenticates

Worth understanding, because it bounds what push can do:

The authenticated session lives in the WebView's Firebase JS SDK, so the native
process has no Firebase Auth user. The web layer publishes its Firebase **ID
token** (plus that token's expiry) to the native side via the `WidgetCache`
plugin, and the push handler forwards it as a bearer token on the Firestore REST
read.

ID tokens last one hour and only the WebView can refresh them. So if the app has
been closed for over an hour, the stored token is stale: the push handler detects
this from the recorded expiry, abandons the update without touching the cache, and
the foreground sync repairs the widget next time you open the app. Push is a
latency optimization on top of the foreground sync, not a replacement for it.

---

## 7. Build a signed release APK

`npm run build:apk` assembles a **release** build. There is no debug APK target;
the build fails fast rather than ever producing an unsigned release artifact.

### 7a. Prerequisites

- JDK 17+
- Android SDK, either via [Android Studio](https://developer.android.com/studio)
  or the command-line tools

```bash
# Add to ~/.zshrc:
export ANDROID_HOME=$HOME/Library/Android/sdk
export PATH=$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin
```

### 7b. Generate a release keystore

Do this once, and keep the result safe — losing it means you cannot ship an update
that Android will accept as the same app.

```bash
keytool -genkey -v \
  -keystore ~/snapit-release.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias snapit
```

Then point the build at it:

```bash
cp android/keystore.properties.example android/keystore.properties
# edit android/keystore.properties with your storeFile path, passwords, and alias
```

`android/keystore.properties` and `*.jks` are gitignored. Only
`keystore.properties.example` is tracked.

### 7c. Build

```bash
npm run build:apk
```

That runs `npm run build` → `npx cap sync android` → `./gradlew assembleRelease`.
Output:

```
android/app/build/outputs/apk/release/app-release.apk
```

Install it:

```bash
adb install android/app/build/outputs/apk/release/app-release.apk
```

### 7d. Add the widget

Long-press the home screen → **Widgets** → **SnapIt Widget** → drag it into place.
It shows an empty state until the first snap reaches the cache; open the app once
to populate it.

---

## 8. Verifying your work

```bash
npm run test:all          # everything below, in order
```

Or individually:

```bash
npm run lint              # ESLint
npm test                  # unit + property tests (jsdom)
npm run test:rules        # security rules against the Firestore emulator
npm run test:integration  # end-to-end journey against the Auth + Firestore emulators
npm run test:widget-cache # widget cache atomicity/idempotence on a plain JVM
npm run build             # production bundle
```

**None of these need a real Firebase project.** `test:rules` and
`test:integration` boot the local emulators themselves (Firebase CLI required),
and `test:widget-cache` needs only a JDK. Nothing needs the Android SDK.

`test:integration` is the one that exercises the client, the security rules, and
the composite indexes *together*: it signs two accounts up, pairs them with an
invite code, confirms a third person is refused, publishes a snap, receives it on
the partner's account through the realtime listener, loads the full image, and
prunes a circle past its retention quota. Unit tests mock Firestore and the rules
tests run without the client, so this suite is the only place a disagreement
between the three shows up.

### Running the whole app on the emulators

You can also click through the real UI with no Firebase project at all:

```bash
npx firebase emulators:start --only auth,firestore
# in another shell, with VITE_FIREBASE_EMULATOR_HOST set in .env:
npm run dev
```

See `.env.example` for the emulator variables. Placeholder values are fine for the
six `VITE_FIREBASE_*` settings, since the emulators accept any project id and
never validate the API key.

---

## 9. Troubleshooting

**"Missing required Firebase environment variable(s): …"**
`.env` is absent or incomplete. Copy `.env.example` and fill in all six values.
The error names every variable it could not find.

**"ANDROID_HOME not set" / "SDK location not found"**
Export `ANDROID_HOME` as in 7a, or create `android/local.properties` containing
`sdk.dir=/Users/you/Library/Android/sdk`.

**"Invalid signing configuration: android/keystore.properties not found"**
Working as intended — the release build refuses to produce an unsigned artifact.
Complete step 7b.

**Sign-in fails with `auth/…`**
`auth/email-already-in-use` → sign in instead. `auth/weak-password` → six
characters minimum. `auth/invalid-email` → check the address. `auth/api-key-not-valid`
→ `VITE_FIREBASE_API_KEY` is wrong.

**"Could not join circle …"**
The code is wrong, or that circle already has two members. Codes are six
characters, case-insensitive. Re-entering a circle you are already in is a
no-op and succeeds.

**A query fails with "The query requires an index"**
You have not deployed `firestore.indexes.json`. See step 5.

**Sending hangs, then reports a timeout**
Writes are bounded at 12 seconds. The message means the write did not complete in
time, not that it failed — Firestore keeps it queued and delivers it when
connectivity returns.

**The widget never leaves its empty state**
Open the app at least once; the foreground sync is what populates the cache. If
you set up push and it still only updates on foreground, check that
`android/app/google-services.json` exists, that the function deployed, and that
`users/{uid}.fcmTokens` contains a token.

---

## What changed

Removed since the previous version of this guide:

- **The "🔥 Firebase Settings" modal.** Configuration is build-time `.env` only.
  The runtime config modal and its `localStorage` path are gone, along with the
  demo mode that let you use the app without real Firebase.
- **Cloud Storage.** Images live in Firestore as base64. No bucket, no Storage
  rules, no `firebase/storage` import.
- **The Express / WebSocket / SQLite backend** and `npm run server`. Firestore is
  the only backend; `onSnapshot` provides realtime.
- **The debug APK.** `build:apk` assembles a signed release.

Also worth noting: the Firestore rules in the old guide were permissive
(`allow read: if request.auth != null` let any signed-in user read every snap).
Do not paste them into the console. Deploy `firestore.rules` from the repo.

---

## NPM scripts

| Command | Description |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` | Production bundle into `dist/` |
| `npm run lint` | ESLint |
| `npm test` | Unit and property tests |
| `npm run test:rules` | Security rules against the Firestore emulator |
| `npm run test:integration` | End-to-end journey against the Auth + Firestore emulators |
| `npm run test:widget-cache` | Widget cache atomicity/idempotence (JVM) |
| `npm run test:all` | Lint, all test suites, and the production build |
| `npm run sync:android` | Sync web assets into the Android project |
| `npm run build:android` | Build + sync |
| `npm run build:apk` | Build + sync + signed release APK |
| `npm run open:android` | Open the Android project in Android Studio |
