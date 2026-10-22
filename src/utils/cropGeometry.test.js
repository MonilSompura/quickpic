import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { computeCenterCropRect } from './cropGeometry.js';

/**
 * Tests for the pure centre-crop geometry behind the camera's shape selector.
 *
 * This is the only part of the crop feature that is observable under jsdom: the
 * actual pixel result of `drawImage` needs a real `canvas`, which jsdom does not
 * provide. So the geometry is tested directly and exhaustively here, and the
 * component tests cover the wiring (which shape is selected, what the preview box
 * does) rather than the pixels.
 *
 * The concrete examples matter as much as the properties: an off-by-one in the
 * `sx`/`sy` centring, or the two branches being swapped, would still satisfy every
 * invariant below while cropping the wrong part of the photo.
 */

/** Positive, finite integer pixel extents spanning small through large frames. */
const extent = () => fc.integer({ min: 8, max: 8000 });

/**
 * Aspect ratios spanning portrait, square, and landscape. Bounded away from 0 and
 * from extreme values so that the rounding tolerance below stays meaningful; the
 * degenerate and out-of-range cases are covered explicitly at the end.
 */
const ratio = () => fc.double({ min: 0.2, max: 5, noNaN: true, noDefaultInfinity: true });

describe('computeCenterCropRect — invariants', () => {
  it('returns integer dimensions of at least 1 on each axis', () => {
    fc.assert(
      fc.property(extent(), extent(), ratio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const { sx, sy, sWidth, sHeight } = computeCenterCropRect(
          sourceWidth,
          sourceHeight,
          aspectRatio
        );

        expect(Number.isInteger(sx)).toBe(true);
        expect(Number.isInteger(sy)).toBe(true);
        expect(Number.isInteger(sWidth)).toBe(true);
        expect(Number.isInteger(sHeight)).toBe(true);

        expect(sWidth).toBeGreaterThanOrEqual(1);
        expect(sHeight).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 300 }
    );
  });

  // A source rect that spills outside the image is silently clipped by some canvas
  // implementations and mis-scaled by others, so staying in bounds is the property
  // that keeps `drawImage` behaving identically everywhere.
  it('never produces a rect that leaves the source frame', () => {
    fc.assert(
      fc.property(extent(), extent(), ratio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const { sx, sy, sWidth, sHeight } = computeCenterCropRect(
          sourceWidth,
          sourceHeight,
          aspectRatio
        );

        expect(sx).toBeGreaterThanOrEqual(0);
        expect(sy).toBeGreaterThanOrEqual(0);
        expect(sx + sWidth).toBeLessThanOrEqual(sourceWidth);
        expect(sy + sHeight).toBeLessThanOrEqual(sourceHeight);
      }),
      { numRuns: 300 }
    );
  });

  // Maximality is what makes this a crop rather than an arbitrary window: the
  // largest rect of the requested shape always uses one axis in full.
  it('uses at least one axis of the source in full', () => {
    fc.assert(
      fc.property(extent(), extent(), ratio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const { sWidth, sHeight } = computeCenterCropRect(
          sourceWidth,
          sourceHeight,
          aspectRatio
        );

        expect(sWidth === sourceWidth || sHeight === sourceHeight).toBe(true);
      }),
      { numRuns: 300 }
    );
  });

  it('centres the rect, splitting the discarded margin to within a pixel', () => {
    fc.assert(
      fc.property(extent(), extent(), ratio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const { sx, sy, sWidth, sHeight } = computeCenterCropRect(
          sourceWidth,
          sourceHeight,
          aspectRatio
        );

        const rightMargin = sourceWidth - sWidth - sx;
        const bottomMargin = sourceHeight - sHeight - sy;

        // Integer margins cannot always be split exactly evenly, so one pixel of
        // asymmetry is the best achievable.
        expect(Math.abs(sx - rightMargin)).toBeLessThanOrEqual(1);
        expect(Math.abs(sy - bottomMargin)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 300 }
    );
  });

  it('produces the requested shape to within integer rounding', () => {
    fc.assert(
      fc.property(extent(), extent(), ratio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const { sWidth, sHeight } = computeCenterCropRect(
          sourceWidth,
          sourceHeight,
          aspectRatio
        );

        // Expressed as a RELATIVE error. An absolute tolerance is not scale-free:
        // for a wide ratio the crop height is small, so a half-pixel rounding of
        // that height moves the width/height quotient by a lot in absolute terms
        // while barely changing the shape.
        const actual = sWidth / sHeight;
        const relativeError = Math.abs(actual - aspectRatio) / aspectRatio;

        expect(relativeError).toBeLessThanOrEqual(2 / Math.min(sWidth, sHeight));
      }),
      { numRuns: 300 }
    );
  });

  it('is the whole frame when the source already has the requested shape', () => {
    fc.assert(
      fc.property(fc.integer({ min: 8, max: 2000 }), fc.integer({ min: 8, max: 2000 }), (w, h) => {
        // Ask for exactly the shape the source already has.
        const result = computeCenterCropRect(w, h, w / h);
        expect(result).toEqual({ sx: 0, sy: 0, sWidth: w, sHeight: h });
      }),
      { numRuns: 300 }
    );
  });

  /**
   * Re-cropping an already-cropped rect to the same shape barely moves it.
   *
   * It is NOT exactly idempotent, and cannot be. The first crop rounds to integers,
   * so the rect it returns matches the requested ratio only approximately; feeding
   * those rounded dimensions back in can land on the other side of the branch
   * condition and trim a little more. The size of that extra trim is not a fixed
   * pixel count either — it scales as `0.5 / aspectRatio`, because a half-pixel of
   * width rounding becomes a `1 / aspectRatio` correction once the height is
   * re-derived from it. At an extreme ratio of 0.2 on a 1087x5432 frame that is a
   * 2px height shift, not a 1px one.
   *
   * Exact idempotence would require snapping any near-match to the whole frame,
   * trading a precise shape for a property nothing depends on: re-cropping in the
   * camera always goes back to the retained UNCROPPED frame, never to the previous
   * crop, so these shifts cannot accumulate.
   *
   * Scoped deliberately to real photo dimensions and the four shapes the app
   * actually offers, rather than to arbitrary synthetic input. At an 8px extent with
   * a 1:5 ratio the rounding is a large fraction of the frame, which says nothing
   * about the behaviour of a camera frame. What this still catches is the thing
   * worth catching: an inverted branch, or a crop that keeps eating the image on
   * every pass.
   */
  it('barely moves when re-cropped to the same shape', () => {
    const photoExtent = () => fc.integer({ min: 200, max: 8000 });
    const appRatio = () => fc.constantFrom(3 / 4, 1, 4 / 5, 9 / 16);

    fc.assert(
      fc.property(photoExtent(), photoExtent(), appRatio(), (sourceWidth, sourceHeight, aspectRatio) => {
        const first = computeCenterCropRect(sourceWidth, sourceHeight, aspectRatio);
        const second = computeCenterCropRect(first.sWidth, first.sHeight, aspectRatio);

        // Never grows: a crop cannot invent pixels.
        expect(second.sWidth).toBeLessThanOrEqual(first.sWidth);
        expect(second.sHeight).toBeLessThanOrEqual(first.sHeight);

        // And gives up at most two pixels on either axis, which against a >=200px
        // frame is under 1% and invisible.
        expect(first.sWidth - second.sWidth).toBeLessThanOrEqual(2);
        expect(first.sHeight - second.sHeight).toBeLessThanOrEqual(2);
      }),
      { numRuns: 400 }
    );
  });
});

describe('computeCenterCropRect — the app\u2019s four shapes', () => {
  // A 3:4 portrait frame, which is what the camera is asked for.
  const PORTRAIT = { width: 1080, height: 1440 };

  it('leaves a 3:4 frame untouched at 3:4', () => {
    expect(computeCenterCropRect(PORTRAIT.width, PORTRAIT.height, 3 / 4)).toEqual({
      sx: 0,
      sy: 0,
      sWidth: 1080,
      sHeight: 1440,
    });
  });

  it('trims the top and bottom of a 3:4 frame at 1:1', () => {
    // Source is taller than square, so the full width is kept and 360px of height
    // is discarded, 180 from each end.
    expect(computeCenterCropRect(PORTRAIT.width, PORTRAIT.height, 1)).toEqual({
      sx: 0,
      sy: 180,
      sWidth: 1080,
      sHeight: 1080,
    });
  });

  it('trims the top and bottom of a 3:4 frame at 4:5', () => {
    // 4:5 (0.8) is wider than 3:4 (0.75), so height is trimmed: 1080 / 0.8 = 1350.
    expect(computeCenterCropRect(PORTRAIT.width, PORTRAIT.height, 4 / 5)).toEqual({
      sx: 0,
      sy: 45,
      sWidth: 1080,
      sHeight: 1350,
    });
  });

  it('trims the sides of a 3:4 frame at 9:16', () => {
    // 9:16 (0.5625) is narrower than 3:4, so width is trimmed: 1440 * 0.5625 = 810.
    expect(computeCenterCropRect(PORTRAIT.width, PORTRAIT.height, 9 / 16)).toEqual({
      sx: 135,
      sy: 0,
      sWidth: 810,
      sHeight: 1440,
    });
  });

  // The case that matters most in practice: `getUserMedia` is asked for portrait
  // but a camera may hand back a landscape frame regardless. The crop is computed
  // from the frame's REAL dimensions, so the result still matches the preview box.
  it('crops a landscape 16:9 frame down to 3:4', () => {
    expect(computeCenterCropRect(1920, 1080, 3 / 4)).toEqual({
      sx: 555,
      sy: 0,
      sWidth: 810,
      sHeight: 1080,
    });
  });

  it('crops a landscape 4:3 frame down to 1:1', () => {
    expect(computeCenterCropRect(640, 480, 1)).toEqual({
      sx: 80,
      sy: 0,
      sWidth: 480,
      sHeight: 480,
    });
  });
});

describe('computeCenterCropRect — degenerate input', () => {
  // These would otherwise yield a rect with a zero or negative dimension, which
  // makes `drawImage` throw and would take down the shutter.
  it.each([
    ['zero width', 0, 100, 1],
    ['zero height', 100, 0, 1],
    ['negative width', -100, 100, 1],
    ['negative height', 100, -100, 1],
    ['zero ratio', 100, 100, 0],
    ['negative ratio', 100, 100, -1],
    ['NaN width', Number.NaN, 100, 1],
    ['NaN ratio', 100, 100, Number.NaN],
    ['infinite height', 100, Number.POSITIVE_INFINITY, 1],
    ['infinite ratio', 100, 100, Number.POSITIVE_INFINITY],
  ])('falls back to a usable rect for %s', (_label, w, h, r) => {
    const { sx, sy, sWidth, sHeight } = computeCenterCropRect(w, h, r);

    expect(sx).toBe(0);
    expect(sy).toBe(0);
    expect(sWidth).toBeGreaterThanOrEqual(1);
    expect(sHeight).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(sWidth)).toBe(true);
    expect(Number.isInteger(sHeight)).toBe(true);
  });
});
