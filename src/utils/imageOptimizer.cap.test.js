import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { compressImage, estimateBase64Bytes } from './imageOptimizer.js';

/**
 * Property-based tests for the compression cap contract of the Image_Optimizer.
 *
 * Feature: snapit-optimization, Property 6: Compression respects its declared cap
 * Validates: Requirements 13.3, 13.5
 *
 * For any image and any target byte size, `compressImage` either RESOLVES with a
 * payload whose estimated encoded size is at or below the target (Requirement
 * 13.3), or it REJECTS naming the measured size versus the target (Requirement
 * 13.5). It NEVER resolves with a payload above its own declared cap.
 *
 * jsdom has no `canvas`, so `compressImage` cannot be exercised end-to-end
 * against a real browser encoder. Per the design's testing strategy, the pure
 * sizing gate (`estimateBase64Bytes`) is what actually enforces the cap, so we
 * drive the real `compressImage` control flow through a substitute encoder seam:
 * a fake `Image` (supplies source dimensions) and a fake `<canvas>` whose
 * `toDataURL` emits a genuine base64 data URL whose decoded size is a
 * deterministic, monotone function of the canvas size and JPEG quality — exactly
 * the shape a real encoder produces. `compressImage`'s own cap logic
 * (`estimateBase64Bytes(encoded) <= targetBytes`) then decides resolve vs.
 * reject, and every assertion re-measures the returned payload independently.
 */

// The source dimensions the next `new Image()` will report. Set inside each
// property run just before invoking `compressImage`, since `compressImage`
// constructs the Image synchronously at the start of its work.
let currentImageSize = { width: 4000, height: 3000 };

// Models a JPEG encoder: bigger canvases and higher quality cost more bytes.
// The tuned constant keeps achievable sizes straddling realistic byte caps so
// both the resolve and reject paths are exercised across the generated inputs.
const BYTES_PER_PIXEL = 0.08;
// A real JPEG always carries header/marker overhead, so even a 1x1 encode has a
// non-trivial floor. Modeling this makes a sub-floor target genuinely
// unreachable for ANY image size (a tiny image cannot round down to 0 bytes).
const MIN_ENCODE_BYTES = 1024;

function modelEncodedBytes(width, height, quality) {
  return MIN_ENCODE_BYTES + Math.round(width * height * quality * BYTES_PER_PIXEL);
}

/**
 * Builds a base64 body (no padding) whose decoded size, as measured by
 * `estimateBase64Bytes`, is `round(bytes / 3) * 3`. Producing the payload the
 * encoder "would have" emitted lets the real cap gate measure real bytes.
 */
function dataUrlOfBytes(bytes, mime = 'image/jpeg') {
  const decoded = Math.max(0, Math.round(bytes / 3) * 3);
  const bodyLength = (decoded / 3) * 4;
  return `data:${mime};base64,${'A'.repeat(bodyLength)}`;
}

class FakeImage {
  constructor() {
    this.width = currentImageSize.width;
    this.height = currentImageSize.height;
    this.onload = null;
    this.onerror = null;
    this._src = '';
  }

  set src(value) {
    this._src = value;
    // Decode asynchronously, like a real HTMLImageElement.
    Promise.resolve().then(() => {
      if (this.onload) this.onload();
    });
  }

  get src() {
    return this._src;
  }
}

// MIME types the fake encoder can produce. Anything else falls back to PNG,
// as a real browser does for an unsupported `toDataURL` type.
const ENCODABLE_MIMES = new Set(['image/jpeg', 'image/webp']);

function makeFakeCanvas() {
  const ctx = {
    clearRect() {},
    drawImage() {},
  };
  return {
    width: 0,
    height: 0,
    getContext() {
      return ctx;
    },
    toDataURL(mime = 'image/png', quality = 0.92) {
      const actual = ENCODABLE_MIMES.has(mime) ? mime : 'image/png';
      return dataUrlOfBytes(modelEncodedBytes(this.width, this.height, quality), actual);
    },
  };
}

function installEncoderSeam() {
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(document, 'createElement').mockImplementation((tag) => {
    if (tag === 'canvas') {
      return makeFakeCanvas();
    }
    throw new Error(`unexpected createElement(${tag}) in test`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Source extents spanning tiny through large photos.
const extent = () => fc.integer({ min: 64, max: 4000 });
// Longest-edge budget.
const maxDimension = () => fc.integer({ min: 64, max: 1280 });
// Target byte cap spanning below-, within-, and above-achievable ranges so both
// the resolve and reject branches are hit.
const targetBytes = () => fc.integer({ min: 500, max: 200000 });

describe('compressImage — Property 6: Compression respects its declared cap', () => {
  it('never resolves with a payload above the target; otherwise rejects (Requirements 13.3, 13.5)', async () => {
    await fc.assert(
      fc.asyncProperty(
        extent(),
        extent(),
        maxDimension(),
        targetBytes(),
        async (width, height, max, target) => {
          installEncoderSeam();
          currentImageSize = { width, height };

          let result;
          try {
            result = await compressImage('data:image/jpeg;base64,SEED', {
              maxDimension: max,
              targetBytes: target,
            });
          } catch {
            // Rejection is a valid outcome (Requirement 13.5): the cap could not
            // be met. The key guarantee is that it did NOT resolve oversized.
            return;
          }

          // Resolved: the declared cap MUST hold, both on the reported byte
          // count and on an independent re-measurement of the payload.
          expect(result.bytes).toBeLessThanOrEqual(target);
          expect(estimateBase64Bytes(result.dataUrl)).toBeLessThanOrEqual(target);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('rejects (never resolves) when the target is below the minimum achievable size, naming measured vs. target (Requirement 13.5)', async () => {
    await fc.assert(
      fc.asyncProperty(extent(), extent(), maxDimension(), async (width, height, max) => {
        installEncoderSeam();
        currentImageSize = { width, height };

        // A 1-byte cap is unreachable for any non-empty encode, forcing the
        // post-quality-floor / post-scale-floor rejection branch.
        await expect(
          compressImage('data:image/jpeg;base64,SEED', {
            maxDimension: max,
            targetBytes: 1,
          }),
        ).rejects.toThrow(/exceeds size cap after maximum compression/);
      }),
      { numRuns: 100 },
    );
  });
});

/**
 * Example-based coverage of the two contract branches, complementing the
 * property tests above.
 * Validates: Requirements 13.3, 13.5
 */
describe('compressImage — cap contract examples (Requirements 13.3, 13.5)', () => {
  it('resolves at or below the target when the cap is comfortably achievable', async () => {
    installEncoderSeam();
    currentImageSize = { width: 4000, height: 3000 };

    const result = await compressImage('data:image/jpeg;base64,SEED', {
      maxDimension: 1280,
      targetBytes: 300 * 1024,
    });

    expect(result.bytes).toBeLessThanOrEqual(300 * 1024);
    expect(estimateBase64Bytes(result.dataUrl)).toBeLessThanOrEqual(300 * 1024);
    expect(result.dimensions.width).toBeGreaterThanOrEqual(1);
    expect(result.dimensions.height).toBeGreaterThanOrEqual(1);
  });

  it('reports the MIME the encoder actually produced', async () => {
    installEncoderSeam();
    currentImageSize = { width: 4000, height: 3000 };
    const webp = await compressImage('data:image/jpeg;base64,SEED', {
      maxDimension: 1280,
      targetBytes: 300 * 1024,
      mime: 'image/webp',
    });
    expect(webp.dataUrl.startsWith('data:image/webp')).toBe(true);
    expect(webp.mime).toBe('image/webp');

    // Unsupported type: the encoder silently returns PNG, which is still capped.
    const fallback = await compressImage('data:image/jpeg;base64,SEED', {
      maxDimension: 1280,
      targetBytes: 300 * 1024,
      mime: 'image/avif',
    });
    expect(fallback.mime).toBe('image/png');
    expect(fallback.bytes).toBeLessThanOrEqual(300 * 1024);
  });

  it('rejects with the measured size versus the target when the cap is impossible', async () => {
    installEncoderSeam();
    currentImageSize = { width: 4000, height: 3000 };

    await expect(
      compressImage('data:image/jpeg;base64,SEED', {
        maxDimension: 1280,
        targetBytes: 1,
      }),
    ).rejects.toThrow(/\d+ bytes > allowed 1 bytes/);
  });
});
