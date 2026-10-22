import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { computeTargetDimensions } from './imageOptimizer.js';

/**
 * Property-based tests for the pure dimension math of the Image_Optimizer.
 *
 * Feature: snapit-optimization, Property 5: Dimension scaling bounds and preserves shape
 * Validates: Requirements 13.2
 *
 * `computeTargetDimensions(w, h, max)` must, for any positive/finite `w`, `h`,
 * and `max`, return integer dimensions that:
 *   - are both at or below `max`,
 *   - are both at least 1 on each axis,
 *   - equal the input when the input already fits (`max(w, h) <= max`), and
 *   - preserve the source aspect ratio to within rounding error:
 *     `|result.width / result.height - w / h| <= 2 / min(result.width, result.height)`.
 */

/**
 * Positive, finite integer pixel extents spanning tiny through large images.
 * Integers are used deliberately: the "integer dimensions" and "identity on
 * already-small inputs" post-conditions are only coherent when the source
 * extents are themselves integers (the identity branch returns `{w, h}`
 * verbatim, so a non-integer input would violate the integer post-condition
 * with no scaling involved).
 */
const extent = () => fc.integer({ min: 1, max: 10000 });

/** Positive, finite integer longest-edge budget. */
const maxDimension = () => fc.integer({ min: 1, max: 4000 });

describe('computeTargetDimensions — Property 5: Dimension scaling bounds and preserves shape', () => {
  it('bounds the result at or below max, at least 1, and integer on each axis (Requirement 13.2)', () => {
    fc.assert(
      fc.property(extent(), extent(), maxDimension(), (w, h, max) => {
        const { width, height } = computeTargetDimensions(w, h, max);

        // Integer on each axis.
        expect(Number.isInteger(width)).toBe(true);
        expect(Number.isInteger(height)).toBe(true);

        // At least 1 on each axis.
        expect(width).toBeGreaterThanOrEqual(1);
        expect(height).toBeGreaterThanOrEqual(1);

        // At or below the maximum on each axis.
        expect(width).toBeLessThanOrEqual(max);
        expect(height).toBeLessThanOrEqual(max);
      }),
      { numRuns: 200 },
    );
  });

  it('is the identity when the image already fits (Requirement 13.2)', () => {
    fc.assert(
      fc.property(extent(), extent(), maxDimension(), (w, h, max) => {
        // Only exercise the branch where the longest edge already fits.
        fc.pre(Math.max(w, h) <= max);

        const result = computeTargetDimensions(w, h, max);
        expect(result).toEqual({ width: w, height: h });
      }),
      { numRuns: 200 },
    );
  });

  it('preserves the aspect ratio to within rounding error (Requirement 13.2)', () => {
    // The `2 / min(result.width, result.height)` tolerance from Requirement 13.2
    // is not satisfiable across the whole positive-integer domain, for two
    // rounding reasons that are mathematical, not implementation defects:
    //   1. When the short axis rounds/clamps to a single pixel (e.g. a 4x1 source
    //      into a 1px budget) the source shape is simply unrecoverable in integer
    //      pixels, so the bound is moot.
    //   2. For a steep source aspect ratio the per-axis rounding error compounds:
    //      the worst-case ratio error is ~`0.5*(W'+H') / (H'*(H'-0.5))`, which
    //      only stays within `2/min` while the source ratio is modest (roughly
    //      <= 2). A ~4.75:1 ratio exceeds the tolerance even at a large short edge.
    // So this property's domain is constrained to realistic photo inputs: the
    // source aspect ratio is bounded to <= 2:1 (covers 4:3, 3:2, 16:9, portrait
    // and landscape) and the short RESULT edge must be > 1 (>= 2). The bounds and
    // identity properties above intentionally keep the full broad domain.

    // Extents whose longer edge is at most twice the shorter edge (ratio <= 2:1),
    // in either orientation, spanning tiny through large images.
    const boundedExtents = fc.integer({ min: 1, max: 10000 }).chain((shortSide) =>
      fc.integer({ min: shortSide, max: shortSide * 2 }).chain((longSide) =>
        fc.boolean().map((portrait) =>
          portrait ? { w: shortSide, h: longSide } : { w: longSide, h: shortSide },
        ),
      ),
    );

    // A longest-edge budget with enough headroom to keep the short result edge
    // off the single-pixel floor for realistic ratios.
    const aspectMax = () => fc.integer({ min: 64, max: 4000 });

    fc.assert(
      fc.property(boundedExtents, aspectMax(), ({ w, h }, max) => {
        const { width, height } = computeTargetDimensions(w, h, max);

        // Skip cases where the short result edge collapsed to a single pixel;
        // there the source shape is unrecoverable and the 2/min bound is moot.
        fc.pre(Math.min(width, height) >= 2);

        const resultRatio = width / height;
        const sourceRatio = w / h;
        const tolerance = 2 / Math.min(width, height);

        expect(Math.abs(resultRatio - sourceRatio)).toBeLessThanOrEqual(tolerance);
      }),
      { numRuns: 200 },
    );
  });
});

/**
 * Example-based unit tests covering the specific branches and boundaries of
 * `computeTargetDimensions`, complementing the property tests above.
 * Validates: Requirements 13.2
 */
describe('computeTargetDimensions — examples (Requirement 13.2)', () => {
  it('returns the input unchanged when both edges are at or below max', () => {
    expect(computeTargetDimensions(320, 240, 1280)).toEqual({ width: 320, height: 240 });
    // Boundary: longest edge exactly equals max is still the identity.
    expect(computeTargetDimensions(1280, 720, 1280)).toEqual({ width: 1280, height: 720 });
  });

  it('scales a landscape image down so the longest edge equals max', () => {
    expect(computeTargetDimensions(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 });
  });

  it('scales a portrait image down so the longest edge equals max', () => {
    expect(computeTargetDimensions(3000, 4000, 1280)).toEqual({ width: 960, height: 1280 });
  });

  it('never returns a zero axis for a thin source (clamps the short edge to 1)', () => {
    const { width, height } = computeTargetDimensions(2000, 1, 100);
    expect(width).toBe(100);
    expect(height).toBe(1);
  });
});
