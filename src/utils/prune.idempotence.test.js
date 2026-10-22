import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

// `prune.js` imports the Firebase app singletons for its `pruneCircle` I/O path,
// and `../firebase` asserts the build-time `VITE_FIREBASE_*` env at module load.
// This suite exercises only the pure `selectSnapsToPrune`, so stub the singletons
// to let the module import without real config (mirrors the service tests).
vi.mock('../firebase', () => ({
  auth: { currentUser: null },
  db: { __db: true },
}));

import { selectSnapsToPrune } from './prune.js';

/**
 * Property-based test for prune idempotence.
 *
 * Feature: snapit-optimization, Property 4: Pruning is idempotent
 * Validates: Requirements 14.5
 *
 * Applying pruning to a list and then applying it again to the retained result
 * with the same quota removes nothing on the second pass. Concretely: let
 * `retained = snaps \ selectSnapsToPrune(snaps, q)`; then
 * `selectSnapsToPrune(retained, q)` is empty.
 *
 * This holds because the retained set is the newest `min(|snaps|, q)` snaps, so
 * it already has at most `q` elements — there is nothing outside the quota left
 * to prune.
 */

/**
 * Generates a Snap-like object carrying only the fields `selectSnapsToPrune`
 * actually reads: a varied `createdAt` ISO-8601 string and an `id`. The id is
 * drawn from a small pool so duplicate ids appear, exercising the deterministic
 * `id`-ascending tie-break, and `createdAt` spans 1970 through ~year 2100.
 */
const arbitrarySnap = () =>
  fc.record({
    id: fc.constantFrom('a', 'b', 'c', 'd', 'snap-1', 'snap-2', 'snap-3'),
    createdAt: fc
      .integer({ min: 0, max: 4102444800000 })
      .map((ms) => new Date(ms).toISOString()),
  });

/** A list of Snap-like objects, including the empty list. */
const arbitrarySnaps = () => fc.array(arbitrarySnap(), { minLength: 0, maxLength: 50 });

/** A non-negative quota, including 0 and values larger than the list. */
const arbitraryQuota = () => fc.integer({ min: 0, max: 60 });

/**
 * Computes the retained set: the input snaps minus those `selectSnapsToPrune`
 * chose to prune. `selectSnapsToPrune` returns the same object references it was
 * given, so identity (`Set` of references) is the exact set difference.
 */
function retainedAfterPrune(snaps, quota) {
  const pruned = new Set(selectSnapsToPrune(snaps, quota));
  return snaps.filter((snap) => !pruned.has(snap));
}

describe('selectSnapsToPrune — Property 4: Pruning is idempotent', () => {
  it('removes nothing on a second pass over the retained result (Requirement 14.5)', () => {
    fc.assert(
      fc.property(arbitrarySnaps(), arbitraryQuota(), (snaps, quota) => {
        const retained = retainedAfterPrune(snaps, quota);

        // Second pass over the already-pruned list must find nothing to prune.
        const secondPass = selectSnapsToPrune(retained, quota);
        expect(secondPass).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it('reaches a fixed point: the retained set is stable under repeated pruning (Requirement 14.5)', () => {
    fc.assert(
      fc.property(arbitrarySnaps(), arbitraryQuota(), (snaps, quota) => {
        const retainedOnce = retainedAfterPrune(snaps, quota);
        const retainedTwice = retainedAfterPrune(retainedOnce, quota);

        // Applying the whole prune step again changes nothing.
        expect(retainedTwice).toEqual(retainedOnce);
      }),
      { numRuns: 200 },
    );
  });
});
