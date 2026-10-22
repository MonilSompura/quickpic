import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

/**
 * The `VITE_FIREBASE_*` variables the app cannot run without. Kept in step with
 * `ENV_VAR_BY_CONFIG_KEY` in `src/config/env.js` and with `.env.example`.
 */
const REQUIRED_FIREBASE_ENV = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
];

/**
 * Fails the build (or `vite dev` startup) when the Firebase configuration is
 * missing, naming every absent variable.
 *
 * WHY THIS IS NEEDED, given `assertFirebaseEnv()` already exists: that assertion
 * runs at MODULE LOAD, i.e. in the browser. `src/config/env.js` reads
 * `import.meta.env[envVar]` with a computed key, which Vite cannot statically
 * replace, so `vite build` happily emitted a complete bundle against a blank
 * `.env` and reported success. The failure only surfaced later as a white screen
 * with the real error in the devtools console — a build that "passes" while
 * producing an app that cannot start is worse than no check at all.
 *
 * This closes that gap by validating at build time, so a misconfigured build
 * never produces an artifact.
 *
 * `loadEnv` reads the `.env` files for the current mode and also picks up any
 * matching variables already exported in the environment, so CI setups that
 * inject config without a file still work.
 */
function requireFirebaseEnv(mode) {
  return {
    name: 'snapit-require-firebase-env',
    // `config` runs before anything is bundled, for both `build` and `serve`.
    config() {
      const env = loadEnv(mode, process.cwd(), 'VITE_');
      const missing = REQUIRED_FIREBASE_ENV.filter(
        (key) => typeof env[key] !== 'string' || env[key].trim() === ''
      );

      if (missing.length > 0) {
        throw new Error(
          `\n\nMissing required Firebase environment variable(s):\n` +
            missing.map((key) => `  - ${key}`).join('\n') +
            `\n\nCopy .env.example to .env and fill in the values from your Firebase\n` +
            `project (Project Settings > Your apps > SDK setup and configuration, or\n` +
            `run: npx firebase apps:sdkconfig web).\n`
        );
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [requireFirebaseEnv(mode), react()],
  resolve: {
    alias: {
      // Firestore imports re2js only for Pipelines regex/like evaluation, which
      // the app never uses; see src/vendorStubs/re2js.js.
      re2js: fileURLToPath(new URL('./src/vendorStubs/re2js.js', import.meta.url)),
    },
  },
  server: {
    port: 5173,
  },
  build: {
    // Raw-size tripwire only: warn if any single chunk exceeds this size (KB).
    // Rollup measures the RAW minified size; the real budgets (<=250 KB gzip
    // initial route, <=600 KB gzip total) are enforced by `npm run size`
    // (scripts/size-check.mjs). This is set just above the current raw size of
    // `vendor-firebase` so meaningful growth still trips it.
    chunkSizeWarningLimit: 640,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }
          // React core into its own long-lived vendor chunk so it caches
          // across app updates.
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/react/index.js') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          // Firebase Cloud Messaging is only reached through a dynamic
          // `import('firebase/messaging')` in the browser-fallback branch of
          // `obtainFcmToken` — on Android the native bridge supplies the token, so
          // this code never runs there.
          //
          // It MUST be split out before the catch-all below: lumping it into
          // `vendor-firebase` (which IS eagerly imported, via src/firebase.js)
          // pulled messaging into the initial route and defeated the dynamic
          // import entirely. Keeping it separate means the initial payload no
          // longer carries a module most sessions never touch.
          //
          // `@firebase/installations` goes with it: only messaging uses it (the
          // app has no analytics or remote config), so it has no place on the
          // initial route either.
          if (
            id.includes('/node_modules/firebase/messaging') ||
            id.includes('/node_modules/@firebase/messaging') ||
            id.includes('/node_modules/@firebase/installations')
          ) {
            return 'vendor-firebase-messaging';
          }
          // The rest of the Firebase modular SDK (app, auth, firestore) into its
          // own vendor chunk. All of it is needed on the initial route.
          if (
            id.includes('/node_modules/firebase/') ||
            id.includes('/node_modules/@firebase/')
          ) {
            return 'vendor-firebase';
          }
          return undefined;
        },
      },
    },
  },
}));
