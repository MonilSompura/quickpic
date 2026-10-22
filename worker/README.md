# SnapIt notification relay

A Cloudflare Worker that pushes a notification to your partner's phone when you send a
snap, and wakes their home screen widget so it refreshes without the app being opened.

## Why this exists

Firebase's own answer to this is a Firestore-triggered Cloud Function, and there is one
already written in `functions/index.js`. It cannot be used, because
[Cloud Functions requires the Blaze plan](https://firebase.google.com/docs/functions/quotas)
and this project is on the free Spark plan.

Without *something* sending an FCM message, the only code path that can update the
native widget is the app-foreground sync — so the widget would only ever refresh when
you open the app, which defeats the point of a home screen widget.

This Worker does the same job on Cloudflare's free plan: 100,000 requests/day, no card
required. Two people sharing photos will use a few dozen a day.

## How it works

```
app publishes snap  ──►  Firestore
        │
        └─► POST /  { snapId }  +  Authorization: Bearer <firebase id token>
                     │
                  Worker:
                     1. verify the ID token against Google's public keys
                     2. re-read the snap from Firestore as the service account
                     3. check the caller IS the snap's sender and is in the circle
                     4. look up the other member's FCM tokens
                     5. send a data-only FCM message
                     │
                     └─► partner's phone: SnapMessagingService fetches the
                         thumbnail, updates the widget, posts the notification
```

Two design points worth knowing:

- **The request carries only a snap id.** Everything that appears in the notification is
  re-read server-side, so a tampered client cannot choose what text lands in your
  partner's notification tray.
- **The message carries no image.** FCM data payloads cap out around 4 KB and a
  thumbnail is much larger, so the device fetches the picture itself by id.

## Setup

You need the Cloudflare account you just created, and about ten minutes.

### 1. Get a Firebase service account key

This is what lets the Worker act as your project.

1. Open the [Firebase console](https://console.firebase.google.com/) and pick your
   project.
2. Gear icon (top left) → **Project settings** → **Service accounts** tab.
3. Click **Generate new private key**, then **Generate key**. A `.json` file downloads.

Keep that file out of this repository. It grants the holder full read/write access to
your database and the ability to send push notifications to every device in the project.
It goes into Cloudflare as an encrypted secret in step 3 and nowhere else.

### 2. Log in to Cloudflare from the terminal

```bash
cd worker
npm install
npx wrangler login
```

That opens a browser to authorise Wrangler against your new account.

### 3. Store the secret

From the same `worker/` directory:

```bash
npx wrangler secret put SERVICE_ACCOUNT_JSON
# paste the ENTIRE contents of the .json file from step 1, then press Enter
```

Open the downloaded JSON in a text editor, select all, copy, and paste it as a single
line. Wrangler encrypts it; it is never written to disk here and never appears in
`wrangler.toml`. The project id is not a secret and lives in `[vars]` in
`wrangler.toml` as `FIREBASE_PROJECT_ID`.

Optionally, restrict the relay to your two accounts (see
[Setting `ALLOWED_EMAILS`](#setting-allowed_emails)):

```bash
npx wrangler secret put ALLOWED_EMAILS
# paste a comma-separated list, e.g. you@example.com,partner@example.com
```

### 4. Deploy

```bash
npx wrangler deploy
```

Wrangler prints the URL it deployed to, something like:

```
https://snapit-notify.<your-subdomain>.workers.dev
```

Copy that.

### 5. Point the app at it

Add the URL to `.env` in the project root:

```
VITE_NOTIFY_RELAY_URL=https://snapit-notify.<your-subdomain>.workers.dev
```

Then rebuild so the value is compiled in:

```bash
cd ..
npm run build:apk
```

Until this variable is set the app simply does not call the relay — nothing breaks, you
just keep the old open-the-app-to-refresh behaviour.

### 6. The piece Cloudflare cannot provide

Push notifications also need **`google-services.json`** in `android/app/`. Without it the
Google Services Gradle plugin is not applied, Firebase never initialises natively, and
the phone has no FCM registration token for the Worker to send to.

1. Firebase console → **Project settings** → **Your apps**.
2. If there is no Android app listed, add one with the package name
   `com.snapit.widget`.
3. Download `google-services.json` and save it to `android/app/google-services.json`.
4. Rebuild the APK.

The Worker will report `no registered devices` until this is done.

## Checking it works

Tail the live logs while you send a snap from the other phone:

```bash
cd worker && npx wrangler tail
```

A successful send logs a `200` with `{"ok":true,"sent":1}`. The interesting failures:

| What you see | What it means |
| --- | --- |
| `401 Unauthorized` | The ID token was missing, expired, or issued for a different Firebase project. Check `FIREBASE_PROJECT_ID` matches the app's project exactly. |
| `403 Forbidden` | The caller is not the snap's sender, or is not in the circle. Expected if you replay an old request; otherwise check both accounts really are in the same circle. |
| `{"ok":true,"sent":0,"reason":"no registered devices"}` | The relay worked. The recipient has no FCM token — almost always the missing `google-services.json` from step 6. |
| `{"ok":true,"sent":0,"reason":"no other members"}` | Your circle still has one member. Share the invite code. |
| `403 Forbidden` before any Firestore read (log: `not in ALLOWED_EMAILS`) | The account's email is not in `ALLOWED_EMAILS`. |
| `429 Too many requests` | That account sent more than 30 requests in a minute. |
| `{"ok":true,"sent":0,"reason":"duplicate"}` | The same event was already delivered for this account in the last 60 seconds. |
| `500 ... misconfigured` | `SERVICE_ACCOUNT_JSON` is missing. Re-run step 3. |

## Abuse and quota protection

Sign-up is open, so any Firebase account can present a valid ID token. Every request
that reaches Firestore costs reads from the Spark plan's daily quota, so three gates
run first, in this order, without touching Firestore:

1. **Allowlist.** The `ALLOWED_EMAILS` secret is a comma-separated list of account
   emails, compared case-insensitively with the token's `email` claim (verification
   not required). Anyone else gets `403`. Unset or empty allows every account.
2. **Rate limit.** 30 requests per minute per account, via the `NOTIFY_RATE_LIMITER`
   binding (`[[ratelimits]]`). Without the binding, a per-isolate in-memory limiter of
   the same size applies.
3. **Dedupe.** The same `(account, type, id)` within 60 seconds of a successful
   delivery returns `{"ok":true,"sent":0,"reason":"duplicate"}` without re-sending. It
   is recorded in the edge cache and in isolate memory; a failed delivery is not
   recorded, so the client can retry it.

### Setting `ALLOWED_EMAILS`

It is a secret so that account emails stay out of `wrangler.toml`. From `worker/`:

```bash
npx wrangler secret put ALLOWED_EMAILS
# paste a comma-separated list, e.g. you@example.com,partner@example.com
npx wrangler deploy
```

The Worker reads it as `env.ALLOWED_EMAILS` exactly as it would a var. A var and a
secret cannot share a name, so `ALLOWED_EMAILS` must not also appear under `[vars]`
in `wrangler.toml`. To allow every account again, `npx wrangler secret delete
ALLOWED_EMAILS`.

## Cost

Free, in practice permanently. The free plan allows 100,000 requests/day and this uses
one per snap sent. There is no card on file and no way for it to start charging without
you explicitly upgrading.

## Local development

```bash
npx wrangler dev
```

Serves the Worker on `http://localhost:8787` using the same secrets. Point
`VITE_NOTIFY_RELAY_URL` at that while iterating.
