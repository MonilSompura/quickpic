# QuickPic

A private photo-sharing app for two people. Snap a photo and it lands on your
partner's Android home-screen widget, along with notes, reactions and small surprises.

## Stack

- **App:** React 18, Vite, Tailwind CSS, wrapped as an Android app with Capacitor 8
- **Widget:** native Android (Java) home-screen widget and FCM messaging service
- **Backend:** Firebase Auth and Cloud Firestore on the free Spark plan, guarded by
  `firestore.rules`
- **Push relay:** a Cloudflare Worker (`worker/`) that verifies the sender and sends
  data-only FCM messages, in place of a Blaze-only Cloud Function
- **Tests:** Vitest, Testing Library, fast-check, and the Firebase emulators

## What you supply

Nothing private is in this repository. To run your own copy you need:

- **A Firebase project.** Copy `.env.example` to `.env` and fill in the `VITE_FIREBASE_*`
  values, and add your own `android/app/google-services.json`. Point `.firebaserc`,
  `public/firebase-messaging-sw.js` and `worker/wrangler.toml` at your project.
- **A release keystore.** Copy `android/keystore.properties.example` to
  `android/keystore.properties` and point it at your `.jks`. Both stay untracked.
- **`ALLOWED_EMAILS`** (optional). A Cloudflare secret listing the accounts allowed to
  use the push relay. Unset allows every signed-in account.
- **`SERVICE_ACCOUNT_JSON`.** A Firebase service account key, stored only as a
  Cloudflare secret.

## Quick setup

```bash
npm install
cp .env.example .env        # then fill it in
npm run dev                 # web app on localhost
```

- Firebase, security rules and the signed APK: see
  [`FIREBASE_AND_APK_GUIDE.md`](FIREBASE_AND_APK_GUIDE.md).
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
| `npm run build:apk` | Build the web app, sync Capacitor and assemble the release APK |
