import { defineConfig } from 'vitest/config';

// Dedicated config for the Firestore security-rules tests. These run against
// the Firestore emulator (booted by the `test:rules` script) rather than in
// jsdom, and are kept out of the default `npm test` run by the main
// `vitest.config.js` exclude. Property-based rules tests perform emulator I/O,
// so timeouts are generous and files run serially against the shared emulator.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/rules.test.js'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
