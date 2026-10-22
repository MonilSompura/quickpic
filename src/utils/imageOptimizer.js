/**
 * Image Optimizer (Image_Optimizer)
 *
 * Two-tier image compression for the Firestore base64 storage model. Because
 * images live inside Firestore documents (no Cloud Storage on the Spark plan),
 * every snap is split into a small realtime thumbnail and a bounded full image,
 * each with an enforced size cap.
 *
 * The sizing math (`computeTargetDimensions`, `estimateBase64Bytes`) is pure and
 * has no dependency on the DOM, so it is unit-testable under jsdom where no
 * `canvas` exists. The canvas-dependent re-encode lives in `compressImage` /
 * `makeSnapPayload`.
 *
 * Cap enforcement is a hard post-condition: `compressImage` NEVER resolves with
 * a payload whose estimated encoded size exceeds its target. When it cannot
 * reach the target after the quality and scale floors, it rejects with the
 * measured size versus the target rather than returning something oversized.
 */

/**
 * ---------------------------------------------------------------------------
 * SIZE BUDGETS — and the hard ceiling they are derived from
 * ---------------------------------------------------------------------------
 *
 * Images live base64-inline inside Firestore documents, and a Firestore document
 * is capped at 1 MiB (1,048,576 bytes) INCLUDING field names and overhead.
 * Base64 inflates binary by 4/3, so the theoretical maximum image payload per
 * document is about 780 KB of actual pixels.
 *
 * The budgets below are set by egress, not by that ceiling:
 *
 *   full:  400 KB decoded -> 546,136 base64 chars -> ~546 KB stored
 *   thumb:  48 KB decoded ->  65,536 base64 chars ->  ~66 KB stored
 *
 * COST NOTE: the thumbnail is what `subscribeSnapHistory` loads, clamped to the
 * 30-snap retention quota, so a cold archive load is at most 30 x 48 KB
 * ~= 1.4 MB decoded (~1.9 MB of base64 egress).
 *
 * Both tiers encode as WebP when this runtime's canvas supports it (smaller at
 * the same visual quality), and as JPEG otherwise. `THUMB_FORMAT` can force
 * JPEG thumbnails if a widget path cannot decode WebP.
 */

/** Longest-edge budget for the realtime thumbnail. */
export const THUMB_MAX_DIMENSION = 480;
/** Longest-edge budget for the on-demand full image. */
export const FULL_MAX_DIMENSION = 1920;

/** Estimated decoded-size cap for the thumbnail: 48 KB. */
export const THUMB_MAX_BYTES = 48 * 1024; // 49,152
/** Estimated decoded-size cap for the full image: 400 KB. */
export const FULL_MAX_BYTES = 400 * 1024; // 409,600

/**
 * Starting quality for the re-encode loop.
 * Ladder: 0.85, 0.78, 0.71, 0.64, 0.57, 0.50.
 */
const INITIAL_QUALITY = 0.85;
/**
 * Lowest quality the re-encode loop will accept. The loop prefers scaling down
 * over degrading quality past this point.
 */
const QUALITY_FLOOR = 0.5;
/** Quality decrement per iteration of the re-encode loop. */
const QUALITY_STEP = 0.07;
/** Lowest additional scale factor applied on top of the target dimensions. */
const SCALE_FLOOR = 0.65;

/** MIME used when a caller does not choose one. */
const DEFAULT_MIME = 'image/jpeg';

/**
 * Thumbnail format switch. `'auto'` = WebP when the canvas can encode it;
 * `'jpeg'` = always encode thumbnails as JPEG (full image may stay WebP).
 */
export const THUMB_FORMAT = 'auto';

/** @type {boolean | undefined} undefined until probed */
let webpEncodeSupported;

/**
 * True iff this runtime's canvas really encodes WebP. Probed once, then cached.
 * A probe that throws counts as unsupported.
 *
 * @param {() => HTMLCanvasElement} [createCanvas]
 * @returns {boolean}
 */
export function supportsWebpEncode(createCanvas = () => document.createElement('canvas')) {
  if (webpEncodeSupported === undefined) {
    try {
      const c = createCanvas();
      c.width = 1;
      c.height = 1;
      const url = c.toDataURL('image/webp');
      webpEncodeSupported = typeof url === 'string' && url.startsWith('data:image/webp');
    } catch {
      webpEncodeSupported = false;
    }
  }
  return webpEncodeSupported;
}

/** Clears the cached WebP probe result. Test seam only. */
export function resetWebpProbe() {
  webpEncodeSupported = undefined;
}

/**
 * Pure: which MIME to request for a tier.
 *
 * @param {'thumb' | 'full'} tier
 * @param {boolean} [webp] whether the canvas can encode WebP
 * @returns {'image/webp' | 'image/jpeg'}
 */
export function outputMimeFor(tier, webp = supportsWebpEncode()) {
  if (tier === 'thumb' && THUMB_FORMAT === 'jpeg') return 'image/jpeg';
  return webp ? 'image/webp' : 'image/jpeg';
}

/**
 * Reads the MIME type from a data URL prefix (`data:<mime>;...` or
 * `data:<mime>,...`). Returns '' when there is no recognisable prefix.
 *
 * @param {string} dataUrl
 * @returns {string}
 */
function mimeOfDataUrl(dataUrl) {
  const match = /^data:([^;,]+)[;,]/.exec(dataUrl);
  return match ? match[1] : '';
}

/**
 * Computes integer target dimensions that fit within `max` on the longest edge
 * while preserving the source aspect ratio.
 *
 * Pure. Pre-conditions: `w > 0`, `h > 0`, `max > 0`, all finite.
 *
 * Post-conditions:
 * - `result.width <= max` and `result.height <= max`.
 * - Both are integers `>= 1`.
 * - If `max(w, h) <= max`, returns `{ width: w, height: h }` (identity on
 *   already-small inputs).
 * - Aspect ratio is preserved within rounding:
 *   `|result.width / result.height - w / h| <= 2 / min(result.width, result.height)`.
 *
 * @param {number} w source width in pixels
 * @param {number} h source height in pixels
 * @param {number} max maximum allowed size on either axis
 * @returns {{ width: number, height: number }}
 */
export function computeTargetDimensions(w, h, max) {
  const longest = Math.max(w, h);

  // Identity: the image already fits, so leave it untouched.
  if (longest <= max) {
    return { width: w, height: h };
  }

  const scale = max / longest;
  const width = Math.min(max, Math.max(1, Math.round(w * scale)));
  const height = Math.min(max, Math.max(1, Math.round(h * scale)));

  return { width, height };
}

/**
 * Estimates the encoded byte size that a base64 data URL represents.
 *
 * Pure. Strips an optional `data:...;base64,` prefix, then derives the decoded
 * byte count from the base64 payload length, accounting for `=` padding. Valid
 * base64 encodes 3 bytes per 4 characters.
 *
 * @param {unknown} dataUrl a base64 data URL (or bare base64 string)
 * @returns {number} the estimated encoded size in bytes (0 for empty/non-string)
 */
export function estimateBase64Bytes(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0) {
    return 0;
  }

  const commaIndex = dataUrl.indexOf(',');
  const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
  const length = base64.length;
  if (length === 0) {
    return 0;
  }

  let padding = 0;
  if (base64.endsWith('==')) {
    padding = 2;
  } else if (base64.endsWith('=')) {
    padding = 1;
  }

  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}

/**
 * The descending ladder of encoder qualities the re-encode loop walks, from
 * `INITIAL_QUALITY` down to `QUALITY_FLOOR` inclusive.
 *
 * Computed once at module load rather than rebuilt on every encode: the values
 * are constants, and each snap now runs the ladder for two tiers.
 *
 * @type {readonly number[]}
 */
const QUALITY_LADDER = Object.freeze(
  (() => {
    const qualities = [];
    for (let q = INITIAL_QUALITY; q >= QUALITY_FLOOR - 1e-9; q -= QUALITY_STEP) {
      // Guard against floating-point drift below the floor.
      qualities.push(Math.max(QUALITY_FLOOR, Math.round(q * 100) / 100));
    }
    return qualities;
  })()
);

/**
 * Loads a data URL into an `HTMLImageElement`, resolving once decoded.
 *
 * @param {string} dataUrl
 * @returns {Promise<HTMLImageElement>}
 */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image data URL'));
    img.src = dataUrl;
  });
}

/**
 * Compresses an image data URL to at or below a target encoded size, resizing
 * to fit `maxDimension` on the longest edge and progressively lowering encoder
 * quality (then scale) until the target is met.
 *
 * Cap is a hard post-condition: this NEVER resolves with a payload whose
 * `estimateBase64Bytes` exceeds `targetBytes`. If the target cannot be met after
 * the quality floor (0.5) and the scale floor (0.65x) are both reached, it
 * rejects with an error stating the measured encoded size versus the target.
 *
 * Requires a DOM `canvas`; the pure sizing math is factored out so it can be
 * tested without one.
 *
 * @param {string} dataUrl a decodable image data URL
 * @param {{ maxDimension?: number, targetBytes?: number, mime?: string }} [opts]
 * @returns {Promise<{ dataUrl: string, bytes: number, mime: string, dimensions: { width: number, height: number } }>}
 */
export async function compressImage(dataUrl, opts = {}) {
  const img = await loadImage(dataUrl);
  return encodeToTarget(img, opts);
}

/**
 * Re-encodes an ALREADY-DECODED image to at or below a target encoded size.
 *
 * This is the body of `compressImage` with the decode step lifted out, so a
 * caller that needs several tiers of the same source image can decode it once.
 * `makeSnapPayload` uses that: it previously called `compressImage` twice, which
 * decoded the same multi-megapixel photo twice — the single most expensive step
 * in the publish path, and pure waste on the second pass.
 *
 * Cap is a hard post-condition: this NEVER resolves with a payload whose
 * `estimateBase64Bytes` exceeds `targetBytes`. If the target cannot be met after
 * the quality floor (0.5) and the scale floor (0.65x) are both reached, it
 * rejects with an error stating the measured encoded size versus the target.
 *
 * @param {HTMLImageElement} img a decoded image
 * @param {{ maxDimension?: number, targetBytes?: number, canvas?: HTMLCanvasElement }} [opts]
 * @returns {Promise<{ dataUrl: string, bytes: number, dimensions: { width: number, height: number } }>}
 */
async function encodeToTarget(img, opts = {}) {
  const maxDimension = opts.maxDimension ?? FULL_MAX_DIMENSION;
  const targetBytes = opts.targetBytes ?? FULL_MAX_BYTES;
  const mime = opts.mime ?? DEFAULT_MIME;

  const base = computeTargetDimensions(img.width, img.height, maxDimension);

  // Reuse the caller's canvas when supplied, so a multi-tier encode allocates
  // one backing store instead of one per tier.
  const canvas = opts.canvas ?? document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const qualities = QUALITY_LADDER;

  /** @type {number | null} */
  let smallestBytes = null;

  // Two scale tiers: the computed target, then a single step down to the scale
  // floor. Each tier walks the full quality ladder.
  for (const scaleFactor of [1, SCALE_FLOOR]) {
    const width = Math.max(1, Math.round(base.width * scaleFactor));
    const height = Math.max(1, Math.round(base.height * scaleFactor));

    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    for (const quality of qualities) {
      const encoded = canvas.toDataURL(mime, quality);
      const bytes = estimateBase64Bytes(encoded);

      // Hard post-condition, checked per attempt whatever type came back.
      if (bytes <= targetBytes) {
        return {
          dataUrl: encoded,
          bytes,
          mime: mimeOfDataUrl(encoded),
          dimensions: { width, height },
        };
      }

      // Track the smallest size seen for an accurate rejection message.
      if (smallestBytes === null || bytes < smallestBytes) {
        smallestBytes = bytes;
      }
    }
  }

  const measured = smallestBytes ?? 0;
  throw new Error(
    `Image exceeds size cap after maximum compression: ${measured} bytes > allowed ${targetBytes} bytes`
  );
}

/**
 * Produces the two-tier snap payload: a realtime thumbnail (<= 48 KB, <= 480px
 * longest edge) and an on-demand full image (<= 400 KB, <= 1920px longest edge),
 * each encoded as the MIME `outputMimeFor` picks for its tier.
 *
 * The source image is decoded ONCE and both tiers are encoded from that single
 * decode, sharing one canvas. The previous implementation called `compressImage`
 * twice, decoding the full-resolution source image a second time for no benefit;
 * on a phone-camera photo that decode is the dominant cost of sending a snap.
 *
 * If either tier cannot be brought within its cap after maximum compression,
 * this rejects with an error naming the measured encoded size versus the allowed
 * size and resolves with no payload — the Requirement 2.4 / 13.4 guarantee that
 * an oversized image never reaches Firestore.
 *
 * The full tier is encoded first: it is the one that can realistically fail its
 * cap, so failing fast avoids doing the thumbnail work for a snap that cannot be
 * published anyway.
 *
 * @param {string} dataUrl a decodable image data URL
 * @returns {Promise<{ thumb: string, full: string }>}
 */
export async function makeSnapPayload(dataUrl) {
  const img = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');

  const full = await encodeToTarget(img, {
    maxDimension: FULL_MAX_DIMENSION,
    targetBytes: FULL_MAX_BYTES,
    canvas,
    mime: outputMimeFor('full'),
  }).catch((err) => {
    throw new Error(`Full image ${err.message}`);
  });

  const thumb = await encodeToTarget(img, {
    maxDimension: THUMB_MAX_DIMENSION,
    targetBytes: THUMB_MAX_BYTES,
    canvas,
    mime: outputMimeFor('thumb'),
  }).catch((err) => {
    throw new Error(`Thumbnail ${err.message}`);
  });

  return { thumb: thumb.dataUrl, full: full.dataUrl };
}
