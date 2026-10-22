import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  clampPan,
  computeCenterCropRect,
  computeCoverScale,
  deriveCropRect,
  mirrorRectX,
} from './cropGeometry.js';

/**
 * Tests for the interactive crop geometry — the pan/zoom view the crop editor
 * presents, and the source rectangle it is converted into.
 *
 * WHY THIS IS TESTED HERE AND NOT IN THE COMPONENT. jsdom performs no layout, so
 * `getBoundingClientRect` reports zeroes and the editor's frame has no measurable
 * size; a rendered drag therefore exercises none of this arithmetic. These functions
 * are where a mistake would actually send the wrong pixels, so they are tested
 * directly, and the component tests cover the wiring instead.
 *
 * The properties matter, but so do the worked examples. A sign error in the pan, or a
 * mirror conversion applied in the wrong direction, satisfies every invariant below
 * while cropping the opposite side of the photo.
 */

/** Positive, finite integer pixel extents, small through large. */
const extent = () => fc.integer({ min: 8, max: 8000 });

/** Frame extents, bounded to plausible on-screen CSS pixel sizes. */
const frameExtent = () => fc.integer({ min: 16, max: 1200 });

/** Zoom multipliers over the cover scale, matching the editor's 1..5 range. */
const zoom = () => fc.double({ min: 1, max: 5, noNaN: true, noDefaultInfinity: true });

/** Pan offsets, deliberately generated well beyond the legal range so clamping is hit. */
const pan = () => fc.integer({ min: -5000, max: 5000 });

describe('computeCoverScale', () => {
  it('always produces a scale at which the image covers the frame', () => {
    fc.assert(
      fc.property(extent(), extent(), frameExtent(), frameExtent(), (iw, ih, fw, fh) => {
        const scale = computeCoverScale(iw, ih, fw, fh);

        expect(scale).toBeGreaterThan(0);
        // Floating point: allow a hair under, since the fitting axis lands exactly.
        expect(iw * scale).toBeGreaterThanOrEqual(fw - 1e-9);
        expect(ih * scale).toBeGreaterThanOrEqual(fh - 1e-9);
      }),
      { numRuns: 300 }
    );
  });

  it('is minimal: one axis fits the frame exactly, with no slack to spare', () => {
    fc.assert(
      fc.property(extent(), extent(), frameExtent(), frameExtent(), (iw, ih, fw, fh) => {
        const scale = computeCoverScale(iw, ih, fw, fh);
        const widthSlack = iw * scale - fw;
        const heightSlack = ih * scale - fh;

        // Cover means the tighter axis is exact; a larger scale would be needless zoom
        // and a smaller one would leave a gap inside the frame.
        expect(Math.min(Math.abs(widthSlack), Math.abs(heightSlack))).toBeLessThan(1e-6);
      }),
      { numRuns: 300 }
    );
  });

  it('fills a landscape frame from a portrait photo by matching the width', () => {
    // 1000x2000 photo into a 400x200 frame: width is the binding axis (0.4 vs 0.1).
    expect(computeCoverScale(1000, 2000, 400, 200)).toBeCloseTo(0.4, 10);
  });

  it('falls back to 1 rather than 0 or Infinity on degenerate input', () => {
    expect(computeCoverScale(0, 100, 50, 50)).toBe(1);
    expect(computeCoverScale(100, 100, 0, 50)).toBe(1);
    expect(computeCoverScale(NaN, 100, 50, 50)).toBe(1);
    expect(computeCoverScale(100, 100, 50, Infinity)).toBe(1);
  });
});

describe('clampPan', () => {
  it('never allows the image to expose a gap inside the frame', () => {
    fc.assert(
      fc.property(
        pan(),
        pan(),
        extent(),
        extent(),
        frameExtent(),
        frameExtent(),
        (ox, oy, dw, dh, fw, fh) => {
          const { x, y } = clampPan(ox, oy, dw, dh, fw, fh);

          // The image's leading edge may reach the frame's edge but never pass it.
          expect(Math.abs(x)).toBeLessThanOrEqual(Math.max(0, (dw - fw) / 2) + 1e-9);
          expect(Math.abs(y)).toBeLessThanOrEqual(Math.max(0, (dh - fh) / 2) + 1e-9);
        }
      ),
      { numRuns: 300 }
    );
  });

  it('pins an axis with no overflow to dead centre', () => {
    // Displayed image smaller than the frame on both axes: no freedom to pan at all.
    expect(clampPan(120, -80, 100, 100, 400, 400)).toEqual({ x: 0, y: 0 });
    // Overflow on one axis only: that axis moves, the other stays pinned.
    const { x, y } = clampPan(500, 500, 800, 100, 400, 400);
    expect(x).toBe(200);
    expect(y).toBe(0);
  });

  it('is idempotent, so re-clamping a clamped offset changes nothing', () => {
    fc.assert(
      fc.property(
        pan(),
        pan(),
        extent(),
        extent(),
        frameExtent(),
        frameExtent(),
        (ox, oy, dw, dh, fw, fh) => {
          const once = clampPan(ox, oy, dw, dh, fw, fh);
          const twice = clampPan(once.x, once.y, dw, dh, fw, fh);
          expect(twice).toEqual(once);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('leaves an already-legal offset untouched', () => {
    expect(clampPan(50, -25, 1000, 800, 400, 400)).toEqual({ x: 50, y: -25 });
  });
});

describe('deriveCropRect — invariants', () => {
  it('returns an integer rect that always lies inside the image', () => {
    fc.assert(
      fc.property(
        extent(),
        extent(),
        frameExtent(),
        frameExtent(),
        zoom(),
        pan(),
        pan(),
        (iw, ih, fw, fh, z, ox, oy) => {
          const scale = computeCoverScale(iw, ih, fw, fh) * z;
          const { sx, sy, sWidth, sHeight } = deriveCropRect({
            imageWidth: iw,
            imageHeight: ih,
            frameWidth: fw,
            frameHeight: fh,
            scale,
            offsetX: ox,
            offsetY: oy,
          });

          expect(Number.isInteger(sx)).toBe(true);
          expect(Number.isInteger(sy)).toBe(true);
          expect(Number.isInteger(sWidth)).toBe(true);
          expect(Number.isInteger(sHeight)).toBe(true);

          expect(sWidth).toBeGreaterThanOrEqual(1);
          expect(sHeight).toBeGreaterThanOrEqual(1);

          // The guarantee `drawImage` depends on: no overhang in any direction.
          expect(sx).toBeGreaterThanOrEqual(0);
          expect(sy).toBeGreaterThanOrEqual(0);
          expect(sx + sWidth).toBeLessThanOrEqual(iw);
          expect(sy + sHeight).toBeLessThanOrEqual(ih);
        }
      ),
      { numRuns: 400 }
    );
  });

  /**
   * The compatibility property, and the most valuable test here.
   *
   * The editor opens at cover scale with no pan, which is visually identical to what
   * the old preset control produced. So the rect derived from that opening view must
   * equal the centre crop for the frame's ratio — meaning a user who opens the editor
   * and immediately applies gets exactly the old behaviour, and the interactive path
   * is a strict superset rather than a replacement with different defaults.
   */
  it('reduces to a centre crop at the opening view (cover scale, no pan)', () => {
    fc.assert(
      fc.property(extent(), extent(), frameExtent(), frameExtent(), (iw, ih, fw, fh) => {
        const scale = computeCoverScale(iw, ih, fw, fh);
        const derived = deriveCropRect({
          imageWidth: iw,
          imageHeight: ih,
          frameWidth: fw,
          frameHeight: fh,
          scale,
          offsetX: 0,
          offsetY: 0,
        });
        const centred = computeCenterCropRect(iw, ih, fw / fh);

        // Within a pixel on each axis: the two round at different points, and the
        // difference is never visible.
        expect(Math.abs(derived.sWidth - centred.sWidth)).toBeLessThanOrEqual(1);
        expect(Math.abs(derived.sHeight - centred.sHeight)).toBeLessThanOrEqual(1);
        expect(Math.abs(derived.sx - centred.sx)).toBeLessThanOrEqual(1);
        expect(Math.abs(derived.sy - centred.sy)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 300 }
    );
  });

  it('zooming in selects strictly less of the photo', () => {
    const base = {
      imageWidth: 1000,
      imageHeight: 1000,
      frameWidth: 400,
      frameHeight: 400,
      offsetX: 0,
      offsetY: 0,
    };
    const cover = computeCoverScale(1000, 1000, 400, 400);

    const atCover = deriveCropRect({ ...base, scale: cover });
    const zoomedIn = deriveCropRect({ ...base, scale: cover * 2 });

    expect(zoomedIn.sWidth).toBeLessThan(atCover.sWidth);
    expect(zoomedIn.sHeight).toBeLessThan(atCover.sHeight);
  });

  /**
   * Direction, which no invariant above pins down. Dragging the photo to the RIGHT
   * reveals what was off to the left, so the selected region must move LEFT — a sign
   * error here is the difference between a crop that tracks your finger and one that
   * runs away from it.
   */
  it('moves the selection opposite to the drag', () => {
    const base = {
      imageWidth: 2000,
      imageHeight: 1000,
      frameWidth: 400,
      frameHeight: 400,
      offsetY: 0,
    };
    const scale = computeCoverScale(2000, 1000, 400, 400);

    const centre = deriveCropRect({ ...base, scale, offsetX: 0 });
    const draggedRight = deriveCropRect({ ...base, scale, offsetX: 120 });
    const draggedLeft = deriveCropRect({ ...base, scale, offsetX: -120 });

    expect(draggedRight.sx).toBeLessThan(centre.sx);
    expect(draggedLeft.sx).toBeGreaterThan(centre.sx);
  });

  it('falls back to the whole image on degenerate input', () => {
    const whole = deriveCropRect({
      imageWidth: 640,
      imageHeight: 480,
      frameWidth: 0,
      frameHeight: 100,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(whole).toEqual({ sx: 0, sy: 0, sWidth: 640, sHeight: 480 });

    const nanScale = deriveCropRect({
      imageWidth: 640,
      imageHeight: 480,
      frameWidth: 100,
      frameHeight: 100,
      scale: NaN,
      offsetX: 0,
      offsetY: 0,
    });
    expect(nanScale).toEqual({ sx: 0, sy: 0, sWidth: 640, sHeight: 480 });
  });
});

describe('mirrorRectX', () => {
  it('is an involution that preserves size and stays in bounds', () => {
    fc.assert(
      fc.property(extent(), fc.integer({ min: 0, max: 4000 }), extent(), (iw, sx, w) => {
        // Keep the rect inside the image, which is this function's contract.
        const sWidth = Math.max(1, Math.min(w, iw));
        const left = Math.min(sx, iw - sWidth);
        const rect = { sx: left, sy: 7, sWidth, sHeight: 11 };

        const once = mirrorRectX(rect, iw);

        expect(once.sWidth).toBe(rect.sWidth);
        expect(once.sHeight).toBe(rect.sHeight);
        expect(once.sy).toBe(rect.sy);
        expect(once.sx).toBeGreaterThanOrEqual(0);
        expect(once.sx + once.sWidth).toBeLessThanOrEqual(iw);

        expect(mirrorRectX(once, iw)).toEqual(rect);
      }),
      { numRuns: 300 }
    );
  });

  it('reflects an off-centre rect to the opposite side', () => {
    // A 100-wide strip 50px from the left of a 1000-wide photo becomes a strip 850px
    // from the left — i.e. 50px from the right.
    expect(mirrorRectX({ sx: 50, sy: 0, sWidth: 100, sHeight: 200 }, 1000)).toEqual({
      sx: 850,
      sy: 0,
      sWidth: 100,
      sHeight: 200,
    });
  });

  /**
   * Why the missing conversion was invisible before crops became arbitrary.
   *
   * A centred rect is its own mirror, so every preset crop produced identical pixels
   * with or without this step. The bug class only became reachable once the user could
   * choose an off-centre region — which is exactly why the conversion is a named,
   * tested function rather than an inline subtraction.
   */
  it('is the identity on a centred rect, which is why omitting it used to be safe', () => {
    const centred = computeCenterCropRect(1000, 800, 1);
    expect(mirrorRectX(centred, 1000)).toEqual(centred);
  });
});
