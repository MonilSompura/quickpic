import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
// `prune.js` imports the Firebase app singletons for its `pruneCircle` I/O path,
// and `../firebase` asserts the build-time `VITE_FIREBASE_*` env at module load.
// This suite exercises only the pure helpers, so stub the singletons to let the
// module import without real config (mirrors the other prune suites).
vi.mock('../firebase', () => ({
  auth: { currentUser: null },
  db: { __db: true },
}));
import { countSnapsToPrune, selectSnapsToPrune, SNAP_QUOTA } from './prune.js';

/**
 * Tests for `countSnapsToPrune`, the count-based half of the retention policy.
 *
 * `pruneCircle` used to read `quota + 10` full snap documents on EVERY publish to
 * work out whether anything needed deleting. Each of those documents carries its
 * base64 thumbnail inline (~87 KB), so a send cost ~40 billed reads and ~3 MB of
 * egress just to discover, almost always, that the circle was within quota.
 *
 * It now asks Firestore for a `count()` (one billed read, no document bodies) and
 * derives the excess from that number. This file pins down that the count-based
 * derivation agrees with the list-based `selectSnapsToPrune` partition, so the two
 * expressions of the same policy cannot drift apart.
 */
describe('countSnapsToPrune', () => {
  it('returns zero while the total is within quota', () => {
    expect(countSnapsToPrune(0, 30)).toBe(0);
    expect(countSnapsToPrune(1, 30)).toBe(0);
    expect(countSnapsToPrune(29, 30)).toBe(0);
    expect(countSnapsToPrune(30, 30)).toBe(0);
  });

  it('returns the overflow once the total exceeds quota', () => {
    expect(countSnapsToPrune(31, 30)).toBe(1);
    expect(countSnapsToPrune(45, 30)).toBe(15);
    expect(countSnapsToPrune(100, 30)).toBe(70);
  });

  it('treats a missing or nonsensical total or quota as zero', () => {
    expect(countSnapsToPrune(undefined, 30)).toBe(0);
    expect(countSnapsToPrune(Number.NaN, 30)).toBe(0);
    expect(countSnapsToPrune(-5, 30)).toBe(0);
    // A non-positive quota means "keep nothing", so everything is excess.
    expect(countSnapsToPrune(10, 0)).toBe(10);
    expect(countSnapsToPrune(10, Number.NaN)).toBe(10);
  });

  it('agrees with the list-based partition for any total and quota', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 1, max: 60 }),
        (total, quota) => {
          const snaps = Array.from({ length: total }, (_unused, index) => ({
            id: `snap-${index}`,
            createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
          }));

          expect(countSnapsToPrune(total, quota)).toBe(
            selectSnapsToPrune(snaps, quota).length,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('agrees with the list-based partition at the default quota', () => {
    const total = SNAP_QUOTA + 7;
    const snaps = Array.from({ length: total }, (_unused, index) => ({
      id: `snap-${index}`,
      createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    }));

    expect(countSnapsToPrune(total, SNAP_QUOTA)).toBe(
      selectSnapsToPrune(snaps, SNAP_QUOTA).length,
    );
    expect(countSnapsToPrune(total, SNAP_QUOTA)).toBe(7);
  });
});
