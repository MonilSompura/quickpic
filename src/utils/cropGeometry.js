/**
 * Crop Geometry
 *
 * Pure geometry for cropping a camera frame (or a decoded photo) to a chosen
 * aspect ratio. No DOM, no canvas — so it is fully unit-testable under jsdom,
 * where `canvas` does not exist and the actual pixel output of `drawImage` is not
 * observable.
 *
 * WHY A CENTRE CROP SPECIFICALLY
 *
 * The camera preview is a `<video className="object-cover">` inside a box whose
 * aspect ratio is fixed to R by a Tailwind `aspect-*` utility. `object-cover`
 * scales the frame to fill that box and clips the overflow evenly on both sides —
 * which is precisely a centre crop to ratio R.
 *
 * So as long as capture applies the SAME centre crop to ratio R, the pixels that
 * get sent are exactly the pixels that were framed. Before this, capture drew the
 * whole video frame while the preview showed a cover-cropped view of it, so the
 * recipient got a wider photo than the sender had composed — visible whenever the
 * camera's real frame ratio differed from the preview box, which is most of the
 * time, since a camera may hand back 4:3 or 16:9 regardless of what
 * `getUserMedia` was asked for.
 *
 * That last point is what makes this robust: the crop is computed from the frame's
 * ACTUAL dimensions, so the preview and the capture agree no matter what the
 * hardware decides to deliver.
 */

/**
 * Computes the largest centred rectangle inside a `sourceWidth x sourceHeight`
 * frame that has the aspect ratio `aspectRatio` (expressed as width / height).
 *
 * Pure. Pre-conditions: all three arguments finite and `> 0`.
 *
 * Post-conditions:
 * - The rect is inside the source: `sx >= 0`, `sy >= 0`,
 *   `sx + sWidth <= sourceWidth`, `sy + sHeight <= sourceHeight`.
 * - It is maximal: at least one axis is used in full, so either
 *   `sWidth === sourceWidth` or `sHeight === sourceHeight` (before integer
 *   rounding).
 * - It is centred: the discarded margin is split evenly, to within one pixel of
 *   rounding.
 * - All four values are integers, and `sWidth >= 1`, `sHeight >= 1`.
 * - `sWidth / sHeight` equals `aspectRatio` to within integer rounding.
 * - Identity-ish: when the source already has the requested ratio, the rect is
 *   the whole frame at `(0, 0)`.
 *
 * @param {number} sourceWidth intrinsic width of the frame, in pixels
 * @param {number} sourceHeight intrinsic height of the frame, in pixels
 * @param {number} aspectRatio desired width / height (e.g. `3 / 4`, `1`)
 * @returns {{ sx: number, sy: number, sWidth: number, sHeight: number }}
 *   a source rectangle suitable for the 9-argument form of `drawImage`
 */
export function computeCenterCropRect(sourceWidth, sourceHeight, aspectRatio) {
  // Degenerate input: fall back to the whole frame rather than producing a rect
  // with a zero or negative dimension that would make `drawImage` throw.
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    !Number.isFinite(aspectRatio) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    aspectRatio <= 0
  ) {
    const safeWidth = Number.isFinite(sourceWidth) && sourceWidth > 0 ? Math.round(sourceWidth) : 1;
    const safeHeight =
      Number.isFinite(sourceHeight) && sourceHeight > 0 ? Math.round(sourceHeight) : 1;
    return { sx: 0, sy: 0, sWidth: safeWidth, sHeight: safeHeight };
  }

  const sourceRatio = sourceWidth / sourceHeight;

  let sWidth;
  let sHeight;

  if (sourceRatio > aspectRatio) {
    // Source is wider than the target: keep the full height, trim the sides.
    sHeight = sourceHeight;
    sWidth = sourceHeight * aspectRatio;
  } else {
    // Source is taller than (or equal to) the target: keep the full width, trim
    // the top and bottom.
    sWidth = sourceWidth;
    sHeight = sourceWidth / aspectRatio;
  }

  // Round inward and clamp, so the rect can never spill outside the frame — a
  // source rect that exceeds the image is silently clipped by some canvas
  // implementations and mis-scaled by others.
  const width = Math.max(1, Math.min(Math.round(sWidth), Math.floor(sourceWidth)));
  const height = Math.max(1, Math.min(Math.round(sHeight), Math.floor(sourceHeight)));

  return {
    sx: Math.max(0, Math.floor((sourceWidth - width) / 2)),
    sy: Math.max(0, Math.floor((sourceHeight - height) / 2)),
    sWidth: width,
    sHeight: height,
  };
}

/**
 * ----------------------------------------------------------------------------
 * INTERACTIVE CROP GEOMETRY
 * ----------------------------------------------------------------------------
 *
 * The centre crop above answers "what is the biggest rect of ratio R in this
 * frame". It cannot answer "which part of the photo did the user choose", because
 * the answer is not derivable from the ratio — it is whatever they dragged and
 * zoomed to. These helpers describe that second thing.
 *
 * THE MODEL. The user sees a fixed frame (the crop window) with the photo behind
 * it, scaled by `scale` and panned by `(offsetX, offsetY)` from centre. All three
 * are in CSS pixels of the frame, so a drag of N screen pixels is a change of N in
 * the offset — no unit conversion in the event handler, which is where an error
 * would be least visible.
 *
 * WHY THE VIEW IS THE SOURCE OF TRUTH DURING A DRAG. Re-encoding the photo on
 * every pointer move would mean a `toDataURL` per frame — tens of milliseconds
 * each, on the main thread, and the gesture would stutter to a halt. So the view is
 * a CSS transform while the gesture is live, and `deriveCropRect` converts it into
 * source pixels exactly once, when the user commits.
 *
 * COVER IS AN INVARIANT, NOT A PREFERENCE. The photo is never allowed to be
 * smaller than the frame, and never allowed to pan far enough to expose an edge.
 * Otherwise a crop could include a strip of nothing, and there is no sensible pixel
 * to send for that strip. `computeCoverScale` establishes the floor and `clampPan`
 * maintains it.
 */

/**
 * Clamps `value` into `[min, max]`.
 *
 * Returns `min` when the range is inverted (`max < min`), which happens naturally
 * when an image is exactly frame-sized and both bounds collapse to zero.
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return normalizeZero(min);
  }
  if (max < min) {
    return normalizeZero(min);
  }
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

/**
 * Collapses negative zero to positive zero.
 *
 * `Math.max(-0, -80)` is `-0`, so clamping a negative offset against an axis with no
 * freedom used to yield `-0`. It compares equal to `0` and behaves identically in
 * arithmetic, so nothing computed from it was wrong — but it is observable: it
 * stringifies into a CSS transform as `-0px`, and it makes an `Object.is` or
 * deep-equality check against `0` fail for no reason a reader would guess. Cheaper to
 * not emit it than to explain it at every call site.
 *
 * @param {number} value
 * @returns {number}
 */
function normalizeZero(value) {
  return value === 0 ? 0 : value;
}

/**
 * The smallest scale at which an `imageWidth x imageHeight` image completely covers
 * a `frameWidth x frameHeight` frame.
 *
 * This is the zoom floor. At exactly this scale one axis fits the frame precisely
 * and the other overflows, so the frame is full and the pan is free on one axis
 * only — which is the same geometry CSS `object-fit: cover` produces, and therefore
 * matches what the user is used to seeing.
 *
 * Pure. Returns 1 for degenerate input rather than 0 or Infinity, so a caller can
 * never derive a zero-sized crop from it.
 *
 * @param {number} imageWidth
 * @param {number} imageHeight
 * @param {number} frameWidth
 * @param {number} frameHeight
 * @returns {number} scale factor, strictly `> 0`
 */
export function computeCoverScale(imageWidth, imageHeight, frameWidth, frameHeight) {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return 1;
  }
  return Math.max(frameWidth / imageWidth, frameHeight / imageHeight);
}

/**
 * Constrains a pan offset so the scaled image still covers the frame on both axes.
 *
 * The image is centred at offset `(0, 0)`. It may travel at most half of its
 * overflow in each direction before its edge reaches the frame edge, so the bound
 * on each axis is `(displayed - frame) / 2`. When the displayed size does not
 * exceed the frame on an axis, that axis has no freedom at all and is pinned to 0.
 *
 * Pure.
 *
 * @param {number} offsetX proposed horizontal offset from centre, in frame pixels
 * @param {number} offsetY proposed vertical offset from centre, in frame pixels
 * @param {number} displayWidth image width after scaling
 * @param {number} displayHeight image height after scaling
 * @param {number} frameWidth
 * @param {number} frameHeight
 * @returns {{ x: number, y: number }} the offset, clamped
 */
export function clampPan(
  offsetX,
  offsetY,
  displayWidth,
  displayHeight,
  frameWidth,
  frameHeight
) {
  const maxX = Math.max(0, (displayWidth - frameWidth) / 2);
  const maxY = Math.max(0, (displayHeight - frameHeight) / 2);
  return {
    x: clamp(offsetX, -maxX, maxX),
    y: clamp(offsetY, -maxY, maxY),
  };
}

/**
 * Converts a live pan/zoom view into the source-pixel rectangle it is showing.
 *
 * This is the whole point of the interactive crop: the rect it returns is exactly
 * what the user framed, and therefore exactly what gets published. Everything else
 * in the editor is presentation.
 *
 * THE DERIVATION. The image is drawn centred in the frame and then displaced by the
 * offset, so in frame coordinates its left edge sits at
 * `frameWidth / 2 + offsetX - displayWidth / 2`. The frame's own left edge is 0, so
 * the distance from the image's left edge to the frame's left edge is the negation
 * of that, and dividing by `scale` converts it from displayed pixels back to source
 * pixels. The width follows the same way: the frame is `frameWidth` displayed
 * pixels across, which is `frameWidth / scale` source pixels.
 *
 * Post-conditions (the same guarantees `computeCenterCropRect` gives, because the
 * two feed the same `drawImage` call):
 * - Integer values, inside the source, with `sWidth >= 1` and `sHeight >= 1`.
 * - Never larger than the image, so a `drawImage` source rect can never overhang.
 *
 * Rounding is applied AFTER clamping, and the width is re-clamped afterwards, so
 * rounding cannot push the rect back over the edge it was just pulled inside.
 *
 * @param {Object} view
 * @param {number} view.imageWidth intrinsic width of the source image
 * @param {number} view.imageHeight intrinsic height of the source image
 * @param {number} view.frameWidth crop window width, in CSS pixels
 * @param {number} view.frameHeight crop window height, in CSS pixels
 * @param {number} view.scale current scale, as applied to the source
 * @param {number} view.offsetX horizontal pan from centre, in CSS pixels
 * @param {number} view.offsetY vertical pan from centre, in CSS pixels
 * @returns {{ sx: number, sy: number, sWidth: number, sHeight: number }}
 */
export function deriveCropRect({
  imageWidth,
  imageHeight,
  frameWidth,
  frameHeight,
  scale,
  offsetX,
  offsetY,
}) {
  // Degenerate input falls back to the whole image, matching
  // `computeCenterCropRect`'s refusal to ever return an unusable rect.
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    !Number.isFinite(scale) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0 ||
    scale <= 0
  ) {
    const safeWidth = Number.isFinite(imageWidth) && imageWidth > 0 ? Math.floor(imageWidth) : 1;
    const safeHeight =
      Number.isFinite(imageHeight) && imageHeight > 0 ? Math.floor(imageHeight) : 1;
    return { sx: 0, sy: 0, sWidth: Math.max(1, safeWidth), sHeight: Math.max(1, safeHeight) };
  }

  const displayWidth = imageWidth * scale;
  const displayHeight = imageHeight * scale;
  const pan = clampPan(offsetX, offsetY, displayWidth, displayHeight, frameWidth, frameHeight);

  // The frame, expressed in source pixels. Capped at the image itself for the case
  // where the frame is larger than the scaled image on an axis (which `clampPan`
  // pins to centre rather than rejecting).
  const rawWidth = Math.min(imageWidth, frameWidth / scale);
  const rawHeight = Math.min(imageHeight, frameHeight / scale);

  const rawX = (displayWidth / 2 - frameWidth / 2 - pan.x) / scale;
  const rawY = (displayHeight / 2 - frameHeight / 2 - pan.y) / scale;

  const sWidth = Math.max(1, Math.min(Math.round(rawWidth), Math.floor(imageWidth)));
  const sHeight = Math.max(1, Math.min(Math.round(rawHeight), Math.floor(imageHeight)));

  return {
    sx: clamp(Math.round(rawX), 0, Math.floor(imageWidth) - sWidth),
    sy: clamp(Math.round(rawY), 0, Math.floor(imageHeight) - sHeight),
    sWidth,
    sHeight,
  };
}

/**
 * Reflects a source rect horizontally within an `imageWidth`-wide image.
 *
 * WHY THIS EXISTS. When the photo is flipped, the editor shows the MIRRORED image
 * and the user picks their rect on that. The pixels themselves are not mirrored —
 * only the presentation is — so a rect chosen at `sx` on screen actually lives at
 * `imageWidth - sx - sWidth` in the stored image. Cropping without this conversion
 * takes the region from the wrong side of the photo, and the error is invisible on
 * a centred crop (where the two coincide) which is exactly what makes it worth
 * naming rather than inlining.
 *
 * An involution: applying it twice returns the original rect.
 *
 * @param {{ sx: number, sy: number, sWidth: number, sHeight: number }} rect
 * @param {number} imageWidth
 * @returns {{ sx: number, sy: number, sWidth: number, sHeight: number }}
 */
export function mirrorRectX(rect, imageWidth) {
  if (!rect || !Number.isFinite(imageWidth)) {
    return rect;
  }
  return {
    ...rect,
    sx: Math.max(0, Math.round(imageWidth - rect.sx - rect.sWidth)),
  };
}
