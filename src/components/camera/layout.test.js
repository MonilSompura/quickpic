import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  MAX_BOX_HEIGHT_REM,
  SHORT_VIEWPORT_PX,
  cameraBoxMin,
  cameraBoxHeight,
} from './layout.js';

const REM = 16;
const maxH = MAX_BOX_HEIGHT_REM * REM;

// Short landscape: controls sit beside the box (0) and the pad is 3rem.
// Portrait: controls sit under the box and the pad is 4rem or 5rem.
const layoutArb = fc
  .record({
    viewportH: fc.integer({ min: 300, max: 1400 }),
    headerH: fc.integer({ min: 48, max: 120 }),
    navH: fc.integer({ min: 48, max: 120 }),
    insetBottom: fc.integer({ min: 0, max: 48 }),
    controlsH: fc.integer({ min: 80, max: 260 }),
    portraitPadRem: fc.constantFrom(4, 5),
  })
  .map(({ portraitPadRem, ...r }) => {
    const short = r.viewportH < SHORT_VIEWPORT_PX;
    return {
      ...r,
      controlsH: short ? 0 : r.controlsH,
      padH: (short ? 3 : portraitPadRem) * REM,
    };
  });

describe('camera box layout', () => {
  // Feature: snapit-perf-ux-polish, Property 16: Camera box fits the viewport
  // **Validates: Requirements 12.10, 12.11**
  it('Property 16: Camera box fits the viewport', () => {
    fc.assert(
      fc.property(layoutArb, (l) => {
        const minH = cameraBoxMin({ viewportH: l.viewportH });
        const box = cameraBoxHeight({ ...l, minH, maxH });
        const chrome = l.headerH + l.navH + l.insetBottom + l.controlsH + l.padH;

        expect(box).toBeGreaterThanOrEqual(minH);
        expect(box).toBeLessThanOrEqual(maxH);

        if (l.viewportH - chrome >= minH) {
          expect(box + chrome).toBeLessThanOrEqual(l.viewportH);
        }

        if (l.viewportH >= SHORT_VIEWPORT_PX) {
          expect(box).toBeGreaterThanOrEqual(Math.min(0.45 * l.viewportH, 480));
        }
      }),
      { numRuns: 200 },
    );
  });
});
