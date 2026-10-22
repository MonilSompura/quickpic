import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { getTimeAgo } from './snapModel.js';

/**
 * Property-based tests for elapsed-time formatting.
 *
 * Feature: snapit-optimization, Property 9: Elapsed-time formatting is monotone and total
 * Validates: Requirements 3.5
 *
 * `getTimeAgo(timestamp, now)` formats elapsed time relative to an optional
 * reference `now` (defaulting to the current time). Requirement 3.5 states two
 * things that must hold for every input:
 *
 *   - Totality: it always produces a non-empty string, even for null,
 *     undefined, NaN, or otherwise malformed input.
 *   - Monotonicity: for two timestamps both at or before the reference time,
 *     the older timestamp is formatted with a time unit no smaller than that of
 *     the more recent timestamp.
 */

/**
 * Maps a formatted "time ago" label to the rank of its time unit, smallest
 * first: seconds (0) < minutes (1) < hours (2) < days (3) < weeks (4) <
 * months (5) < years (6). `'Just now'` is the seconds bucket. The regexes are
 * anchored so `'5mo ago'` (months) never matches the minutes pattern.
 */
function unitRank(label) {
  if (label === 'Just now') return 0;
  if (/^\d+m ago$/.test(label)) return 1;
  if (/^\d+h ago$/.test(label)) return 2;
  if (/^\d+d ago$/.test(label)) return 3;
  if (/^\d+w ago$/.test(label)) return 4;
  if (/^\d+mo ago$/.test(label)) return 5;
  if (/^\d+y ago$/.test(label)) return 6;
  throw new Error(`Unrecognized time-ago label: ${JSON.stringify(label)}`);
}

/** Reference epoch millis between 2000-01-01 and 2100-01-01. */
const referenceMillis = () => fc.integer({ min: 946684800000, max: 4102444800000 });

/**
 * Elapsed seconds spanning every bucket boundary: from 0 (sub-minute) up to
 * ~20 years, so the generator regularly lands in the minutes, hours, days,
 * weeks, months, and years buckets.
 */
const elapsedSeconds = () => fc.integer({ min: 0, max: 20 * 365 * 24 * 3600 });

/**
 * Every JavaScript flavor a timestamp/reference argument might arrive as,
 * including the malformed shapes a total function must survive: null,
 * undefined, NaN, non-finite numbers, strings, objects, arrays, and
 * Firestore-Timestamp-like shapes.
 */
const anyTimeInput = () =>
  fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.constant(NaN),
    fc.constant(Infinity),
    fc.constant(-Infinity),
    fc.integer(),
    fc.double(),
    fc.string(),
    fc.boolean(),
    fc.date(),
    fc.object(),
    fc.array(fc.anything()),
    fc.record({ seconds: fc.integer() }),
    fc.record({ toDate: fc.constant(() => new Date()) }),
  );

describe('getTimeAgo — Property 9: Elapsed-time formatting is monotone and total', () => {
  it('is total: returns a non-empty string for any timestamp and reference (Requirement 3.5)', () => {
    fc.assert(
      fc.property(anyTimeInput(), anyTimeInput(), (timestamp, now) => {
        const label = getTimeAgo(timestamp, now);
        expect(label).toBeTypeOf('string');
        expect(label.length).toBeGreaterThan(0);
      }),
      { numRuns: 200 },
    );
  });

  it('is total with the default (current-time) reference (Requirement 3.5)', () => {
    fc.assert(
      fc.property(anyTimeInput(), (timestamp) => {
        const label = getTimeAgo(timestamp);
        expect(label).toBeTypeOf('string');
        expect(label.length).toBeGreaterThan(0);
      }),
      { numRuns: 200 },
    );
  });

  it('is monotone: the older of two timestamps uses a unit no smaller than the newer, for an explicit reference (Requirement 3.5)', () => {
    fc.assert(
      fc.property(
        referenceMillis(),
        elapsedSeconds(),
        elapsedSeconds(),
        (nowMs, elapsedA, elapsedB) => {
          const now = new Date(nowMs);
          // Both timestamps are at or before `now` (non-negative elapsed).
          const olderElapsed = Math.max(elapsedA, elapsedB);
          const newerElapsed = Math.min(elapsedA, elapsedB);
          const olderTs = nowMs - olderElapsed * 1000;
          const newerTs = nowMs - newerElapsed * 1000;

          const olderRank = unitRank(getTimeAgo(olderTs, now));
          const newerRank = unitRank(getTimeAgo(newerTs, now));

          // The older (farther-past) timestamp gets the coarser-or-equal unit.
          expect(olderRank).toBeGreaterThanOrEqual(newerRank);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is monotone with the default (current-time) reference (Requirement 3.5)', () => {
    fc.assert(
      fc.property(elapsedSeconds(), elapsedSeconds(), (elapsedA, elapsedB) => {
        // Separate the two timestamps by >= 2s so millisecond drift between the
        // two internal `new Date()` reads can never flip their relative order.
        const olderElapsed = Math.max(elapsedA, elapsedB) + 2;
        const newerElapsed = Math.min(elapsedA, elapsedB);
        const nowMs = Date.now();
        const olderTs = nowMs - olderElapsed * 1000;
        const newerTs = nowMs - newerElapsed * 1000;

        const olderRank = unitRank(getTimeAgo(olderTs));
        const newerRank = unitRank(getTimeAgo(newerTs));

        expect(olderRank).toBeGreaterThanOrEqual(newerRank);
      }),
      { numRuns: 200 },
    );
  });
});
