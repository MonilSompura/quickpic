import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  estimateBase64Bytes,
  makeSnapPayload,
  outputMimeFor,
  resetWebpProbe,
  supportsWebpEncode,
  THUMB_FORMAT,
  FULL_MAX_BYTES,
  FULL_MAX_DIMENSION,
  THUMB_MAX_BYTES,
  THUMB_MAX_DIMENSION,
} from './imageOptimizer.js';

/**
 * WebP / tier-cap properties of the Image_Optimizer.
 *
 * jsdom has no canvas, so the real `makeSnapPayload` → `encodeToTarget` flow is
 * driven through a substitute encoder seam: a fake `Image` (source dimensions)
 * and a fake `<canvas>` whose `toDataURL` emits a genuine base64 data URL whose
 * decoded size is a generated non-increasing function of quality and scale.
 * Every returned URL is unique, so each payload can be traced back to the canvas
 * dimensions it was encoded at.
 */

/** Per-run encoder configuration, set before each `makeSnapPayload` call. */
let encoder = {
  width: 4000,
  height: 3000,
  webp: true, // canvas really encodes WebP (and the probe sees it)
  lying: false, // probe says WebP, but real-size encodes come back as JPEG
  floor: 1024, // header/marker overhead
  bytesPerPixel: { 'image/webp': 0.05, 'image/jpeg': 0.08 },
  qualityExponent: 1,
};

/** url -> { width, height } of the canvas that produced it. */
let produced = new Map();
let counter = 0;

/**
 * Every `toDataURL` call on a canvas that has been drawn to (i.e. tier encodes,
 * never the 1×1 probe canvas), in call order.
 * @type {{ requested: string, url: string }[]}
 */
let encodeCalls = [];

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** A base64 data URL of `bytes` decoded size (rounded to a multiple of 3), unique per call. */
function uniqueDataUrl(bytes, mime) {
  const decoded = Math.max(3, Math.round(bytes / 3) * 3);
  const bodyLength = (decoded / 3) * 4;
  let n = counter++;
  let tag = '';
  for (let i = 0; i < 4; i += 1) {
    tag += B64[n % 64];
    n = Math.floor(n / 64);
  }
  const body = (tag + 'A'.repeat(bodyLength)).slice(0, bodyLength);
  return `data:${mime};base64,${body}`;
}

class FakeImage {
  constructor() {
    this.width = encoder.width;
    this.height = encoder.height;
    this.onload = null;
    this.onerror = null;
    this._src = '';
  }

  set src(value) {
    this._src = value;
    Promise.resolve().then(() => this.onload && this.onload());
  }

  get src() {
    return this._src;
  }
}

/** Which MIME the fake browser actually produces for a request. */
function actualMime(requested, width, height) {
  if (requested === 'image/jpeg') return 'image/jpeg';
  if (requested === 'image/webp') {
    if (!encoder.webp) return 'image/png';
    const isProbe = width === 1 && height === 1;
    return encoder.lying && !isProbe ? 'image/jpeg' : 'image/webp';
  }
  return 'image/png';
}

function makeFakeCanvas() {
  let drawn = false;
  const ctx = {
    clearRect() {},
    drawImage() {
      drawn = true;
    },
  };
  return {
    width: 0,
    height: 0,
    getContext() {
      return ctx;
    },
    toDataURL(mime = 'image/png', quality = 0.92) {
      const actual = actualMime(mime, this.width, this.height);
      const bpp = encoder.bytesPerPixel[actual] ?? 0.3; // PNG is the fattest
      const bytes =
        encoder.floor +
        Math.round(this.width * this.height * Math.pow(quality, encoder.qualityExponent) * bpp);
      const url = uniqueDataUrl(bytes, actual);
      produced.set(url, { width: this.width, height: this.height });
      if (drawn) encodeCalls.push({ requested: mime, url });
      return url;
    },
  };
}

function installEncoderSeam() {
  produced = new Map();
  encodeCalls = [];
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(document, 'createElement').mockImplementation((tag) => {
    if (tag === 'canvas') return makeFakeCanvas();
    throw new Error(`unexpected createElement(${tag}) in test`);
  });
}

afterEach(() => {
  resetWebpProbe();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Asserts a tier payload is within its byte cap and longest-edge limit. */
function expectWithinTier(url, maxBytes, maxDimension) {
  expect(estimateBase64Bytes(url)).toBeLessThanOrEqual(maxBytes);
  const dims = produced.get(url);
  expect(dims).toBeDefined();
  expect(Math.max(dims.width, dims.height)).toBeLessThanOrEqual(maxDimension);
}

describe('makeSnapPayload — Property 1: Encoder never exceeds its cap', () => {
  // Feature: snapit-perf-ux-polish, Property 1: Encoder never exceeds its cap
  // **Validates: Requirements 2.7, 2.8**
  it('resolves with both tiers within their caps, or rejects; never resolves oversized', async () => {
    const mode = fc.constantFrom('webp', 'jpeg-only', 'lying-webp');

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 8000 }),
        fc.integer({ min: 1, max: 8000 }),
        mode,
        fc.integer({ min: 64, max: 60000 }),
        fc.double({ min: 0.005, max: 1.5, noNaN: true }),
        fc.double({ min: 0.005, max: 1.5, noNaN: true }),
        fc.double({ min: 0, max: 3, noNaN: true }),
        async (width, height, m, floor, webpBpp, jpegBpp, qualityExponent) => {
          resetWebpProbe();
          installEncoderSeam();
          encoder = {
            width,
            height,
            webp: m !== 'jpeg-only',
            lying: m === 'lying-webp',
            floor,
            bytesPerPixel: { 'image/webp': webpBpp, 'image/jpeg': jpegBpp },
            qualityExponent,
          };

          let payload;
          try {
            payload = await makeSnapPayload('data:image/jpeg;base64,SEED');
          } catch (err) {
            // Rejection is the only allowed alternative, and it must be the cap error.
            expect(String(err.message)).toMatch(/exceeds size cap after maximum compression/);
            return;
          }

          expectWithinTier(payload.full, FULL_MAX_BYTES, FULL_MAX_DIMENSION);
          expectWithinTier(payload.thumb, THUMB_MAX_BYTES, THUMB_MAX_DIMENSION);
        },
      ),
      { numRuns: 200 },
    );
  });
});

/** The MIME Property 2 expects for a tier, given the probe result. */
function expectedMime(tier, webp) {
  if (tier === 'thumb' && THUMB_FORMAT === 'jpeg') return 'image/jpeg';
  return webp ? 'image/webp' : 'image/jpeg';
}

describe('outputMimeFor / makeSnapPayload — Property 2: Output MIME is WebP exactly when the probe is true', () => {
  // Feature: snapit-perf-ux-polish, Property 2: Output MIME is WebP exactly when the probe is true
  // **Validates: Requirements 2.6, 2.10**
  it('outputMimeFor(tier, webp) is image/webp iff webp (and THUMB_FORMAT allows it for thumbs)', () => {
    fc.assert(
      fc.property(fc.constantFrom('thumb', 'full'), fc.boolean(), (tier, webp) => {
        resetWebpProbe();
        const mime = outputMimeFor(tier, webp);
        expect(mime).toBe(expectedMime(tier, webp));
        expect(mime === 'image/webp').toBe(webp && (tier === 'full' || THUMB_FORMAT !== 'jpeg'));
      }),
      { numRuns: 100 },
    );
  });

  it('makeSnapPayload requests the probe-selected MIME for every encode of both tiers', async () => {
    // 'webp': probe true; 'jpeg-only': probe false; 'lying-webp': probe true but
    // real-size encodes come back JPEG — the request must still follow the probe.
    const mode = fc.constantFrom('webp', 'jpeg-only', 'lying-webp');

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 8000 }),
        fc.integer({ min: 1, max: 8000 }),
        mode,
        async (width, height, m) => {
          resetWebpProbe();
          installEncoderSeam();
          // Bytes-per-pixel low enough that both tiers always fit their caps.
          encoder = {
            width,
            height,
            webp: m !== 'jpeg-only',
            lying: m === 'lying-webp',
            floor: 1024,
            bytesPerPixel: { 'image/webp': 0.005, 'image/jpeg': 0.005 },
            qualityExponent: 1,
          };
          const probe = m !== 'jpeg-only';

          const payload = await makeSnapPayload('data:image/jpeg;base64,SEED');

          // Full is encoded first and returns at its first in-cap URL; every
          // encode after that belongs to the thumbnail.
          const fullEnd = encodeCalls.findIndex((c) => c.url === payload.full);
          const thumbEnd = encodeCalls.findIndex((c) => c.url === payload.thumb);
          expect(fullEnd).toBeGreaterThanOrEqual(0);
          expect(thumbEnd).toBeGreaterThan(fullEnd);

          const fullCalls = encodeCalls.slice(0, fullEnd + 1);
          const thumbCalls = encodeCalls.slice(fullEnd + 1, thumbEnd + 1);
          expect(thumbCalls.length).toBeGreaterThan(0);

          for (const c of fullCalls) expect(c.requested).toBe(expectedMime('full', probe));
          for (const c of thumbCalls) expect(c.requested).toBe(expectedMime('thumb', probe));
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('supportsWebpEncode — Property 3: The WebP probe runs at most once', () => {
  // Feature: snapit-perf-ux-polish, Property 3: The WebP probe runs at most once
  // **Validates: Requirements 2.6**

  /** What the probe sees: real WebP, a PNG fallback, or a probe that throws. */
  const probeMode = fc.constantFrom('webp', 'png', 'factory-throws', 'toDataURL-throws');
  /** Interleaved calls that may consult the probe. */
  const op = fc.oneof(
    fc.constant({ kind: 'probe' }),
    fc.record({ kind: fc.constant('mime'), tier: fc.constantFrom('thumb', 'full') }),
    fc.constant({ kind: 'payload' }),
  );

  /** A 1×1 `image/webp` toDataURL is the probe; tier encodes are never 1×1 here. */
  const isProbeCall = (canvas, mime) =>
    canvas.width === 1 && canvas.height === 1 && mime === 'image/webp';

  /**
   * Wraps a fake canvas so probe calls are counted and, in a throwing mode,
   * throw instead of encoding.
   */
  function instrument(canvas, mode, counts) {
    const real = canvas.toDataURL.bind(canvas);
    canvas.toDataURL = (mime, quality) => {
      if (isProbeCall(canvas, mime)) {
        counts.probeEncodes += 1;
        if (mode === 'toDataURL-throws' || mode === 'factory-throws') {
          throw new Error('probe encode failed');
        }
      }
      return real(mime, quality);
    };
    return canvas;
  }

  it('invokes the probe factory / 1×1 WebP encode at most once and every call agrees', async () => {
    await fc.assert(
      fc.asyncProperty(probeMode, fc.array(op, { minLength: 1, maxLength: 12 }), async (mode, ops) => {
        resetWebpProbe();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        produced = new Map();
        encodeCalls = [];
        encoder = {
          width: 800,
          height: 600,
          webp: mode === 'webp',
          lying: false,
          floor: 1024,
          bytesPerPixel: { 'image/webp': 0.005, 'image/jpeg': 0.005 },
          qualityExponent: 1,
        };
        const counts = { factory: 0, probeEncodes: 0 };

        // Default factory path (outputMimeFor / makeSnapPayload): document.createElement.
        vi.stubGlobal('Image', FakeImage);
        vi.spyOn(document, 'createElement').mockImplementation((tag) => {
          if (tag === 'canvas') return instrument(makeFakeCanvas(), mode, counts);
          throw new Error(`unexpected createElement(${tag}) in test`);
        });

        // Explicit factory path: supportsWebpEncode(createCanvas).
        const createCanvas = () => {
          counts.factory += 1;
          if (mode === 'factory-throws') throw new Error('no canvas');
          return instrument(makeFakeCanvas(), mode, counts);
        };

        const expected = mode === 'webp';
        const results = [];
        for (const o of ops) {
          if (o.kind === 'probe') {
            results.push(supportsWebpEncode(createCanvas));
          } else if (o.kind === 'mime') {
            const mime = outputMimeFor(o.tier);
            expect(mime).toBe(expectedMime(o.tier, expected));
          } else {
            const payload = await makeSnapPayload('data:image/jpeg;base64,SEED');
            expect(typeof payload.full).toBe('string');
            expect(typeof payload.thumb).toBe('string');
          }
        }
        // A final explicit call must still hit the cache.
        results.push(supportsWebpEncode(createCanvas));

        // The probe ran exactly once across both factory paths: either the
        // explicit factory was invoked (and may have thrown before encoding),
        // or the default path performed the single 1×1 encode.
        const explicitProbes = counts.factory;
        const defaultPathProbes = counts.probeEncodes - (explicitProbes > 0 && mode !== 'factory-throws' ? 1 : 0);
        expect(explicitProbes).toBeLessThanOrEqual(1);
        expect(counts.probeEncodes).toBeLessThanOrEqual(1);
        expect(explicitProbes + defaultPathProbes).toBe(1);

        // Stable result; a throwing probe is cached as false.
        for (const r of results) expect(r).toBe(expected);
      }),
      { numRuns: 150 },
    );
  });
});
