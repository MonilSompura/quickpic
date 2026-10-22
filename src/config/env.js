/**
 * Build-time Firebase configuration (Config_Module).
 *
 * Firebase configuration is supplied exclusively through Vite's `import.meta.env`
 * using `VITE_FIREBASE_*` variables (see `.env.example`). There is no runtime
 * config source: no modal, no `localStorage`. When any required variable is
 * missing or blank, `assertFirebaseEnv()` throws an error naming every offending
 * variable so a misconfigured build fails loudly instead of shipping a
 * bypassable demo mode.
 *
 * @typedef {Object} FirebaseEnv
 * @property {string} apiKey
 * @property {string} authDomain
 * @property {string} projectId
 * @property {string} storageBucket
 * @property {string} messagingSenderId
 * @property {string} appId
 */

/**
 * Maps each Firebase web config key to the `VITE_FIREBASE_*` variable it is
 * read from. The set of values here is the required set enumerated in
 * `.env.example`.
 */
const ENV_VAR_BY_CONFIG_KEY = Object.freeze({
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  storageBucket: 'VITE_FIREBASE_STORAGE_BUCKET',
  messagingSenderId: 'VITE_FIREBASE_MESSAGING_SENDER_ID',
  appId: 'VITE_FIREBASE_APP_ID',
});

/**
 * The Firebase configuration resolved from `import.meta.env`. Values may be
 * empty strings when a variable is unset; use `assertFirebaseEnv()` to
 * validate before initializing Firebase.
 *
 * @type {FirebaseEnv}
 */
export const firebaseEnv = Object.freeze(
  Object.fromEntries(
    Object.entries(ENV_VAR_BY_CONFIG_KEY).map(([configKey, envVar]) => [
      configKey,
      import.meta.env[envVar] ?? '',
    ])
  )
);

/**
 * Returns true when a value is absent, an empty string, or whitespace-only.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

/**
 * Optional local-emulator wiring.
 *
 * When `VITE_FIREBASE_EMULATOR_HOST` is set, `src/firebase.js` points Auth and
 * Firestore at the local Firebase emulators instead of the real project. This is
 * OFF unless that variable is present, so a production build is unaffected.
 *
 * Two things this enables:
 *  - Running the app end to end (sign up, pair, publish, prune) against
 *    `firebase emulators:start`, with no real project and no billing.
 *  - The integration dry-run suite (`npm run test:integration`), which exercises
 *    the real service layer and the real security rules together.
 *
 * @returns {{ host: string, authPort: number, firestorePort: number }|null}
 */
export function firebaseEmulatorConfig() {
  const host = import.meta.env.VITE_FIREBASE_EMULATOR_HOST;
  if (isBlank(host)) {
    return null;
  }

  const toPort = (value, fallback) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    host: host.trim(),
    authPort: toPort(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_PORT, 9099),
    firestorePort: toPort(import.meta.env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT, 8080),
  };
}

/**
 * Validates that every required `VITE_FIREBASE_*` variable is present and
 * non-blank, then returns the resolved configuration.
 *
 * @returns {FirebaseEnv} the validated Firebase configuration
 * @throws {Error} naming EVERY missing/blank variable (not only the first)
 */
export function assertFirebaseEnv() {
  const missing = Object.entries(ENV_VAR_BY_CONFIG_KEY)
    .filter(([configKey]) => isBlank(firebaseEnv[configKey]))
    .map(([, envVar]) => envVar);

  if (missing.length > 0) {
    throw new Error(
      `Missing required Firebase environment variable(s): ${missing.join(', ')}. ` +
        'Set them in a .env file (see .env.example) before building.'
    );
  }

  return firebaseEnv;
}
