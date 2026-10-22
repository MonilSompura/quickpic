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
 * Property-based test for the Prune_Module partition.
 *
 * Feature: snapit-optimization, Property 3: Pruning is a partition that keeps the newest
 * Validates: Requirements 14.3
 *
 * For an arbitrary list of snaps and a quota `q ≥ 0`, `selectSnapsToPrune`
 * splits the input into a pruned set and a retained set (input minus pruned)
 * such that:
 *   - the two sets are disjoint and their union is exactly the input (multiset),
 *   - the retained set has size `min(list size, q)`, and
 *   - every retained snap is at least as new as every pruned snap under the
 *     total order (`createdAt` descending, ties broken by `id` ascending).
 * The input is never mutated (purity).
 */

/**
 * Parses a `createdAt` value to epoch millis the same way the module does:
 * non-strings and unparseable strings sort as epoch 0. Mirrored here so the
 * test's ordering oracle matches the implementation exactly.
 */
function createdAtMillis(createdAt) {
  if (typeof createdAt !== 'string') {
    return 0;
  }
  const parsed = Date.parse(createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * The total order the module sorts by: `createdAt` descending, ties broken by
 * `id` ascending. `cmp(a, b) <= 0` means `a` is at least as new as `b` (comes
 * no later than `b` in the newest-first order).
 */
function cmp(a, b) {
  const byTime = createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt);
  if (byTime !== 0) {
    return byTime;
  }
  const idA = typeof a.id === 'string' ? a.id : '';
  const idB = typeof b.id === 'string' ? b.id : '';
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

/**
 * A small pool of timestamps (a few hours apart) so that generated lists
 * frequently contain `createdAt` ties — exercising the `id`-ascending
 * tie-break rather than only the time comparison.
 */
const arbitraryCreatedAt = () =>
  fc.integer({ min: 0, max: 10 }).map((h) => new Date(h * 3_600_000).toISOString());

/**
 * A Snap-like object with varied `createdAt` ISO strings and ids. Ids are drawn
 * from a small alphabet with short lengths so id ties (including empty ids)
 * also occur, stressing the deterministic tie-break.
 */
const arbitrarySnap = () =>
  fc.record({
    id: fc.stringOf(fc.constantFrom('a', 'b', 'c', 'd'), { maxLength: 3 }),
    circleId: fc.constant('circle-1'),
    senderId: fc.string({ maxLength: 4 }),
    senderName: fc.string({ maxLength: 4 }),
    imageUrl: fc.string({ maxLength: 4 }),
    caption: fc.string({ maxLength: 8 }),
    filterStyle: fc.constantFrom('normal', 'warm', 'vintage', 'mono'),
    createdAt: arbitraryCreatedAt(),
  });

describe('selectSnapsToPrune — Property 3: Pruning is a partition that keeps the newest', () => {
  it('partitions into disjoint pruned/retained sets whose union is the input, retaining min(size, q) newest (Requirement 14.3)', () => {
    fc.assert(
      fc.property(
        fc.array(arbitrarySnap(), { maxLength: 40 }),
        fc.integer({ min: 0, max: 50 }),
        (snaps, quota) => {
          // fast-check generates fresh objects, so every element is a distinct
          // reference — reference identity is a sound basis for multiset ops.
          const before = JSON.stringify(snaps);

          const pruned = selectSnapsToPrune(snaps, quota);

          // Retained is the input minus the pruned references.
          const prunedRefs = new Set(pruned);
          const retained = snaps.filter((s) => !prunedRefs.has(s));

          // Purity: the input array is neither reordered nor mutated.
          expect(JSON.stringify(snaps)).toBe(before);

          // Retained size is exactly min(list size, quota).
          const expectedRetained = Math.min(snaps.length, quota);
          expect(retained.length).toBe(expectedRetained);
          expect(pruned.length).toBe(snaps.length - expectedRetained);

          // Disjoint + union == input (multiset): with all-distinct references,
          // the combined set covers every input element exactly once.
          const union = new Set([...pruned, ...retained]);
          expect(union.size).toBe(snaps.length);
          for (const s of snaps) {
            expect(union.has(s)).toBe(true);
          }
          // Disjointness: no pruned element is also retained.
          for (const p of pruned) {
            expect(prunedRefs.has(p)).toBe(true);
            expect(retained.includes(p)).toBe(false);
          }

          // Every retained snap is at least as new as every pruned snap under
          // the ordering (createdAt desc, ties by id asc).
          for (const kept of retained) {
            for (const dropped of pruned) {
              expect(cmp(kept, dropped)).toBeLessThanOrEqual(0);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
