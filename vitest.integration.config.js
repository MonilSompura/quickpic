import { defineConfig } from 'vitest/config';

/**
 * Config for the end-to-end integration dry run.
 *
 * These tests drive the REAL service layer (`src/utils/firebaseService.js`,
 * `src/utils/prune.js`) against the Auth and Firestore emulators, with the REAL
 * `firestore.rules` loaded. That combination is what the unit tests cannot cover:
 * unit tests mock Firestore, and the rules tests exercise rules without the client
 * code. Here the client, the rules, and the composite indexes all have to agree.
 *
 * Booted by `npm run test:integration`, which starts the emulators first.
 *
 * The `VITE_FIREBASE_*` values below are dummies: the emulators accept any
 * project id and never validate an API key. `VITE_FIREBASE_EMULATOR_HOST` is what
 * makes `src/firebase.js` connect locally instead of reaching out to Google.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/integration.test.js'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 60000,
    env: {
      VITE_FIREBASE_API_KEY: 'emulator-api-key',
      VITE_FIREBASE_AUTH_DOMAIN: 'snapit-integration.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'snapit-integration',
      VITE_FIREBASE_STORAGE_BUCKET: 'snapit-integration.appspot.com',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
      VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef',
      VITE_FIREBASE_EMULATOR_HOST: '127.0.0.1',
      VITE_FIREBASE_AUTH_EMULATOR_PORT: '9099',
      VITE_FIREBASE_FIRESTORE_EMULATOR_PORT: '8080',
    },
  },
});
