import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The set of required `VITE_FIREBASE_*` variables and a valid sample value for
 * each. `assertFirebaseEnv()` reads `firebaseEnv`, which is resolved from
 * `import.meta.env` at module load, so each test stubs the environment and then
 * dynamically imports a fresh copy of the module.
 */
const REQUIRED_ENV_VARS = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
];

/**
 * Stubs every required variable with the provided values, then imports a fresh
 * copy of the config module so `firebaseEnv` is recomputed from the stubs.
 *
 * @param {Record<string, string>} values
 */
async function loadModuleWithEnv(values) {
  for (const name of REQUIRED_ENV_VARS) {
    vi.stubEnv(name, values[name] ?? '');
  }
  vi.resetModules();
  return import('./env.js');
}

describe('assertFirebaseEnv', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('returns the resolved config when every variable is present', async () => {
    const values = Object.fromEntries(
      REQUIRED_ENV_VARS.map((name) => [name, `value-for-${name}`])
    );
    const { assertFirebaseEnv, firebaseEnv } = await loadModuleWithEnv(values);

    expect(() => assertFirebaseEnv()).not.toThrow();
    expect(assertFirebaseEnv()).toBe(firebaseEnv);
  });

  it('throws and names every missing key when all variables are empty strings', async () => {
    const values = Object.fromEntries(
      REQUIRED_ENV_VARS.map((name) => [name, ''])
    );
    const { assertFirebaseEnv } = await loadModuleWithEnv(values);

    let error;
    try {
      assertFirebaseEnv();
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    // Every missing key must be named, not just the first.
    for (const name of REQUIRED_ENV_VARS) {
      expect(error.message).toContain(name);
    }
  });

  it('throws and names every missing key when all variables are whitespace-only', async () => {
    const values = Object.fromEntries(
      REQUIRED_ENV_VARS.map((name) => [name, '   '])
    );
    const { assertFirebaseEnv } = await loadModuleWithEnv(values);

    expect(() => assertFirebaseEnv()).toThrow(Error);

    let error;
    try {
      assertFirebaseEnv();
    } catch (caught) {
      error = caught;
    }

    for (const name of REQUIRED_ENV_VARS) {
      expect(error.message).toContain(name);
    }
  });

  it('names every blank/whitespace key but omits the keys that are valid', async () => {
    // Mix: two keys are blank/whitespace, the rest are valid. The error must
    // name BOTH offending keys and none of the valid ones.
    const blankKeys = ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_PROJECT_ID'];
    const values = Object.fromEntries(
      REQUIRED_ENV_VARS.map((name) => [
        name,
        blankKeys.includes(name) ? '   ' : `value-for-${name}`,
      ])
    );
    const { assertFirebaseEnv } = await loadModuleWithEnv(values);

    let error;
    try {
      assertFirebaseEnv();
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    for (const name of blankKeys) {
      expect(error.message).toContain(name);
    }
    for (const name of REQUIRED_ENV_VARS.filter((n) => !blankKeys.includes(n))) {
      expect(error.message).not.toContain(name);
    }
  });
});
