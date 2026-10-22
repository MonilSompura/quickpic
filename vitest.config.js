import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.js'],
    // The rules and integration suites run against the Firebase emulators via
    // the `test:rules` / `test:integration` scripts (each with its own config and
    // a node environment), so keep them out of the default jsdom unit-test run.
    exclude: [
      'tests/rules.test.js',
      'tests/integration.test.js',
      // `**/` matters: a bare `node_modules/**` only matches the root one, so once
      // `worker/` gained its own dependencies vitest started collecting the `.test.js`
      // files that wrangler's transitive deps ship, and reporting them as failures
      // because they cannot even be transformed.
      '**/node_modules/**',
      'dist/**',
      'android/**',
    ],
  },
});
