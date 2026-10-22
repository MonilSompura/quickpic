import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compressImage,
  estimateBase64Bytes,
  FULL_MAX_BYTES,
  makeSnapPayload,
  resetWebpProbe,
  THUMB_MAX_BYTES,
} from './imageOptimizer.js';

/**
 * Example tests for the encoder ladder, the tier caps, and the
 * JPEG-for-WebP fallback.
 *
 * jsdom has no canvas, so the encode flow is driven through a fake `Image`
 * (source dimensions) and a fake `<canvas>` whose `toDataURL` returns a real
 * base64 data URL of a size chosen by the test.
 */

const LADDER = [0.85, 0.78, 0.71, 0.64, 0.57, 0.5];

/** Per-test encoder configuration. */
let encoder;
/** Every `toDataURL` call on a drawn canvas (tier encodes, never the probe). */
let encodeCalls;

/** A base64 data URL whose decoded size is `bytes` (rounded to a multiple of 3). */
function dataUrlOfSize(bytes, mime) {
  const decoded = Math.max(3, Math.round(bytes / 3) * 3);
  return `data:${mime};base64,${'A'.repeat((decoded / 3) * 4)}`;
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

/** Which MIME the fake browser actually returns for a request. */
function actualMime(requested, isProbe) {
  if (requested === 'image/jpeg') return 'image/jpeg';
  if (requested === 'image/webp') {
    if (!encoder.webp) return 'image/png';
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
      const isProbe = this.width === 1 && this.height === 1 && !drawn;
      const actual = actualMime(mime, isProbe);
      const bytes = isProbe ? 30 : encoder.sizeFor({ width: this.width, height: this.height, quality, actual });
      const url = dataUrlOfSize(bytes, actual);
      if (drawn) encodeCalls.push({ requested: mime, quality, url, width: this.width, height: this.height });
      return url;
    },
  };
}

beforeEach(() => {
  resetWebpProbe();
  encodeCalls = [];
  encoder = {
    width: 4000,
    height: 3000,
    webp: true,
    lying: false,
    sizeFor: () => 1024,
  };
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(document, 'createElement').mockImplementation((tag) => {
    if (tag === 'canvas') return makeFakeCanvas();
    throw new Error(`unexpected createElement(${tag}) in test`);
  });
});

afterEach(() => {
  resetWebpProbe();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('imageOptimizer — encoder examples', () => {
  // **Validates: Requirements 2.6, 2.7**

  it('caps are 48 KB for the thumbnail and 400 KB for the full image', () => {
    expect(THUMB_MAX_BYTES).toBe(49152);
    expect(FULL_MAX_BYTES).toBe(409600);
  });

  it('the first encode of a snap uses quality 0.85', async () => {
    await makeSnapPayload('data:image/jpeg;base64,SEED');

    expect(encodeCalls.length).toBeGreaterThan(0);
    expect(encodeCalls[0].quality).toBe(0.85);
  });

  it('walks the ladder 0.85, 0.78, 0.71, 0.64, 0.57, 0.50 at each scale before rejecting', async () => {
    encoder.sizeFor = () => FULL_MAX_BYTES + 3000; // never fits

    await expect(
      compressImage('data:image/jpeg;base64,SEED', { targetBytes: FULL_MAX_BYTES, mime: 'image/webp' }),
    ).rejects.toThrow(/exceeds size cap after maximum compression/);

    expect(encodeCalls.map((c) => c.quality)).toEqual([...LADDER, ...LADDER]);
  });

  it('stops at the first ladder step that fits the cap', async () => {
    // Fits only once quality reaches 0.64.
    encoder.sizeFor = ({ quality }) => (quality > 0.64 ? FULL_MAX_BYTES + 3000 : FULL_MAX_BYTES - 3000);

    const result = await compressImage('data:image/jpeg;base64,SEED', {
      targetBytes: FULL_MAX_BYTES,
      mime: 'image/webp',
    });

    expect(encodeCalls.map((c) => c.quality)).toEqual([0.85, 0.78, 0.71, 0.64]);
    expect(result.bytes).toBeLessThanOrEqual(FULL_MAX_BYTES);
  });

  it('accepts a JPEG returned for a WebP request when it is within the cap', async () => {
    encoder.lying = true; // probe sees WebP, real encodes come back JPEG
    encoder.sizeFor = ({ width, height }) =>
      Math.max(width, height) <= 480 ? THUMB_MAX_BYTES - 3000 : FULL_MAX_BYTES - 3000;

    const payload = await makeSnapPayload('data:image/jpeg;base64,SEED');

    expect(encodeCalls.every((c) => c.requested === 'image/webp')).toBe(true);
    expect(payload.full.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(payload.thumb.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(estimateBase64Bytes(payload.full)).toBeLessThanOrEqual(FULL_MAX_BYTES);
    expect(estimateBase64Bytes(payload.thumb)).toBeLessThanOrEqual(THUMB_MAX_BYTES);
  });

  it('still enforces the cap on a JPEG returned for a WebP request', async () => {
    encoder.lying = true;
    encoder.sizeFor = () => FULL_MAX_BYTES + 3000; // the JPEG never fits

    await expect(makeSnapPayload('data:image/jpeg;base64,SEED')).rejects.toThrow(
      /Full image .*exceeds size cap/,
    );
  });
});
