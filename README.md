# QuickPic

A private photo-sharing app for two people. Snap a photo and it lands on your
partner's Android home-screen widget, along with notes, reactions and small surprises.

## What it does

- **Sign in** with email and password or with Google (native sign-in on Android, a popup
  in the browser).
- **Pair up.** One of you creates a circle and the other joins with its six-character
  invite code. A circle holds at most two people.
- **Snap** a live photo with the phone's camera app on Android, or an in-page camera in
  the browser (there is no gallery upload). Crop, mirror, doodle, pick a filter (None,
  Warm, Vintage, B&W), add a caption and send.
- **Home-screen widget** (Android) with the latest photo, its sender, caption and time.
  It refreshes when the app opens, and on delivery once the push relay is set up.
- **Lovebox** tab: the latest photo with emoji reactions, and an inbox of the notes and
  memories your partner left you.
- **Our Nest** tab: write notes (a love note, a secret behind a tap, or one locked until
  a date), memories about a photo with an optional quiz, and short lines for your partner.
- **Surprise on open:** opening the app pops up a new love note from your partner, or a
  short line (theirs, or a built-in cute or motivational one).
- **Memory Jar** tab: the circle's photo history. Open a photo full size, save it to the
  device or delete it.
- **Notifications** (optional, through the push relay) for new photos, reactions, notes,
  memories and locked notes as they open, on Android and in browsers with web push.

## Stack

- **App:** React 18, Vite, Tailwind CSS, wrapped as an Android app with Capacitor 8
- **Widget:** native Android (Java) home-screen widget and FCM messaging service
- **Backend:** Firebase Auth and Cloud Firestore on the free Spark plan, guarded by
  `firestore.rules`
- **Push relay:** a Cloudflare Worker (`worker/`) that verifies the sender and sends
  data-only FCM messages, in place of a Blaze-only Cloud Function
- **Tests:** Vitest, Testing Library, fast-check, and the Firebase emulators

## What you supply

No service-account keys, keystores or `.env` files are committed. To run your own copy
you need:

- **A Firebase project.** Copy `.env.example` to `.env` and fill in the `VITE_FIREBASE_*`
  values, and replace the committed `android/app/google-services.json` with your own.
  Point `.firebaserc`, `public/firebase-messaging-sw.js` and `worker/wrangler.toml`
  (`FIREBASE_PROJECT_ID`) at your project. Enable the Email/Password and Google sign-in
  providers; native Google sign-in also needs your signing key's SHA-1 on the Firebase
  Android app.
- **A release keystore.** Copy `android/keystore.properties.example` to
  `android/keystore.properties` and point it at your `.jks`. Both stay untracked.
- **`ALLOWED_EMAILS`** (optional). A Cloudflare secret listing the accounts allowed to
  use the push relay. Unset allows every signed-in account.
- **`SERVICE_ACCOUNT_JSON`.** A Firebase service account key, stored only as a
  Cloudflare secret.

Everything in `.env` is compiled into the app bundle, so never put a secret there:

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | Yes | Firebase web config. `npm run dev` and `npm run build` stop if any is missing. |
| `VITE_NOTIFY_RELAY_URL` | No | URL of your deployed Worker. Blank turns push off. |
| `VITE_FIREBASE_VAPID_KEY` | No | Web push in a browser only. |
| `VITE_FIREBASE_EMULATOR_HOST`, `VITE_FIREBASE_AUTH_EMULATOR_PORT`, `VITE_FIREBASE_FIRESTORE_EMULATOR_PORT` | No | Use the local Firebase emulators instead of a real project. |

## Quick setup

Needs Node.js 22+ (Capacitor CLI 8 and Wrangler require it). The APK build also needs
JDK 21 and the Android SDK; the emulator tests and `test:widget-cache` need a JDK too.

```bash
npm install
cp .env.example .env        # then fill it in
npm run dev                 # web app on localhost
```

- **No Firebase project yet?** Start `npx firebase emulators:start --only auth,firestore`,
  set `VITE_FIREBASE_EMULATOR_HOST=127.0.0.1` in `.env` (placeholder `VITE_FIREBASE_*`
  values are fine) and run `npm run dev`.
- **Android:** `npm run build:apk` writes the signed
  `android/app/build/outputs/apk/release/app-release.apk`, and `npm run open:android`
  opens the project in Android Studio. Install the APK, open the app once, then add the
  QuickPic widget to your home screen.
- Firebase, security rules and the signed APK: see
  [`FIREBASE_AND_APK_GUIDE.md`](FIREBASE_AND_APK_GUIDE.md). Parts of it predate Google
  sign-in, the Worker relay and the Java 21 build.
- The push relay, including `wrangler secret put SERVICE_ACCOUNT_JSON` and
  `ALLOWED_EMAILS`: see [`worker/README.md`](worker/README.md).
- What the app collects and how to request deletion: see the
  [privacy policy](PRIVACY.md).

## Useful scripts

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint |
| `npm test` | Unit tests |
| `npm run test:rules` | Firestore rules tests on the emulator |
| `npm run test:integration` | End-to-end flow on the Auth and Firestore emulators |
| `npm run test:widget-cache` | Widget-cache tests on a plain JVM |
| `npm run test:all` | Lint, every test suite, the build and the bundle-size check |
| `npm run build:apk` | Build the web app, sync Capacitor and assemble the release APK |

## Project structure

```
src/                        React app: App.jsx shell, components/, hooks/, utils/
public/                     icons and the web-push service worker
android/                    Capacitor Android project; widget, FCM service and
                            notifications in app/src/main/java/com/snapit/widget/
android/widget-cache-test/  plain-JVM tests for the widget cache
worker/                     Cloudflare Worker push relay, plus a 15-minute cron that
                            announces unlocked notes
functions/                  snap fan-out as a Cloud Function (needs Blaze, so unused)
tests/                      Firestore rules and emulator integration tests
scripts/                    bundle-size budget check (npm run size)
assets/                     app icon and splash source images
firestore.rules             security rules (indexes in firestore.indexes.json)
.kiro/specs/                design specs and task lists
```

Unit tests sit beside the code they test. The code and older docs still use the earlier
name SnapIt (package `com.snapit.widget`, Worker `snapit-notify`).

## Status and limitations

- Personal project with no license file. Android is the only native target: there is no
  iOS project, and the browser build has no widget.
- The app uses one circle per user. Circles cannot be deleted, and only a sole member
  can leave.
- Photos live in Firestore as compressed data URLs (WebP or JPEG; thumbnail up to 48 KB,
  full image up to 400 KB), not in Cloud Storage. Each circle keeps its 30 most recent
  snaps; older ones are pruned.
- Without the Worker and `google-services.json`, the widget refreshes only when the app
  is opened.
- Sign-up is open to any account; `ALLOWED_EMAILS` only limits the push relay. Account
  deletion is by request (see the privacy policy); there is no in-app option.
- Who sees the surprise on open, and which pronouns the UI uses for the partner, depend
  on a hard-coded name fragment (`SURPRISE_EXCLUDED_TOKEN` in
  `src/utils/surpriseAudience.js`). Change it for your own pair.
