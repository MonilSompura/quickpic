import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { avatarDataUrl, randomAvatarSeed } from './avatar.js';

/**
 * Tests for local avatar generation.
 *
 * Avatars used to be `https://api.dicebear.com/7.x/avataaars/svg?seed=<uid>`,
 * which sent the user's Firebase uid to a third party on every render and left the
 * avatar broken with no network. These pin down the properties the local
 * replacement has to hold: it is total, deterministic, self-contained (no network
 * reference), and seed-sensitive.
 */

const DATA_URL_PREFIX = 'data:image/svg+xml,';

describe('avatarDataUrl', () => {
  it('produces an inline SVG data URL', () => {
    const url = avatarDataUrl('uid-abc');
    expect(url.startsWith(DATA_URL_PREFIX)).toBe(true);
    expect(decodeURIComponent(url.slice(DATA_URL_PREFIX.length))).toContain('<svg');
  });

  it('never references a remote origin', () => {
    // The whole point of this module: nothing leaves the device.
    for (const seed of ['uid-abc', 'uid-xyz', '', 'a'.repeat(200)]) {
      const url = avatarDataUrl(seed);
      expect(url).not.toContain('http://');
      expect(url).not.toContain('https://www.');
      expect(url).not.toContain('dicebear');
    }
  });

  it('is deterministic for a given seed', () => {
    fc.assert(
      fc.property(fc.string(), (seed) => {
        expect(avatarDataUrl(seed)).toBe(avatarDataUrl(seed));
      }),
      { numRuns: 200 },
    );
  });

  it('is total: any input yields a valid data URL', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.constant(null),
          fc.constant(undefined),
          fc.integer(),
          fc.boolean(),
          fc.constant({}),
          fc.constant([]),
        ),
        (seed) => {
          const url = avatarDataUrl(seed);
          expect(typeof url).toBe('string');
          expect(url.startsWith(DATA_URL_PREFIX)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('falls back to a single placeholder for empty-ish seeds', () => {
    const fallback = avatarDataUrl(null);
    expect(avatarDataUrl(undefined)).toBe(fallback);
    expect(avatarDataUrl('')).toBe(fallback);
    expect(avatarDataUrl('   ')).toBe(fallback);
  });

  it('produces different avatars for different seeds', () => {
    // Not a universal guarantee (a 32-bit hash can collide), but distinct seeds
    // should overwhelmingly differ. Assert over a decent sample.
    const seeds = Array.from({ length: 200 }, (_unused, i) => `uid-${i}`);
    const unique = new Set(seeds.map((seed) => avatarDataUrl(seed)));
    expect(unique.size).toBeGreaterThan(190);
  });

  it('stays small enough to inline everywhere it is rendered', () => {
    fc.assert(
      fc.property(fc.string(), (seed) => {
        expect(avatarDataUrl(seed).length).toBeLessThan(4096);
      }),
      { numRuns: 100 },
    );
  });
});

describe('randomAvatarSeed', () => {
  it('returns a non-empty string', () => {
    expect(typeof randomAvatarSeed()).toBe('string');
    expect(randomAvatarSeed().length).toBeGreaterThan(0);
  });

  it('yields distinct seeds across calls', () => {
    const seeds = new Set(Array.from({ length: 50 }, () => randomAvatarSeed()));
    expect(seeds.size).toBeGreaterThan(45);
  });
});
