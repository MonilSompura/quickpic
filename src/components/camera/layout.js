/**
 * Camera box sizing, shared by `CameraSnap` and `CropEditor`.
 *
 * The box is sized against the viewport from measured chrome: `--header-h` and
 * `--nav-h` on `:root`, the bottom safe-area inset (which `--nav-h` excludes),
 * `--camera-controls-h` (the controls under the box, or 0 when they sit beside
 * it), and `--camera-pad` (the fixed vertical padding), all set on or above the
 * camera Card. The result is clamped between a floor
 * (`--camera-box-min`) and `MAX_BOX_HEIGHT_REM`.
 */

/** Widest the photo box gets on a large screen. */
export const MAX_BOX_WIDTH_REM = 24;
/** Tallest the photo box gets before width is traded away to respect it. */
export const MAX_BOX_HEIGHT_REM = 30;
/** 160 px: the short-landscape floor. */
export const CAMERA_BOX_MIN_REM = 10;
/** Portrait floor = min(45dvh, MAX_BOX_HEIGHT_REM). */
export const PORTRAIT_FLOOR_DVH = 45;
/** Below this viewport height the short-landscape layout applies. */
export const SHORT_VIEWPORT_PX = 500;

/** CSS for `--camera-box-min`, set on the camera Card (the 10rem variant is a Tailwind class). */
export const CAMERA_BOX_MIN_CSS = `min(${PORTRAIT_FLOOR_DVH}dvh, ${MAX_BOX_HEIGHT_REM}rem)`;

/**
 * CSS height of the box. The bottom safe-area inset is subtracted separately
 * because `--nav-h` does not include it. `--camera-controls-h` is 0 when the
 * controls sit beside the box; `--camera-box-frozen` is set only while the
 * caption input is focused.
 */
export const CAMERA_BOX_HEIGHT_CSS =
  `var(--camera-box-frozen, clamp(var(--camera-box-min), calc(100dvh - var(--header-h) - var(--nav-h)` +
  ` - env(safe-area-inset-bottom, 0px) - var(--camera-controls-h) - var(--camera-pad)), ${MAX_BOX_HEIGHT_REM}rem))`;

/**
 * Pure px mirror of the floor.
 *
 * @param {{ viewportH: number, remPx?: number }} args
 * @returns {number}
 */
export function cameraBoxMin({ viewportH, remPx = 16 }) {
  return viewportH < SHORT_VIEWPORT_PX
    ? CAMERA_BOX_MIN_REM * remPx
    : Math.min((PORTRAIT_FLOOR_DVH / 100) * viewportH, MAX_BOX_HEIGHT_REM * remPx);
}

/**
 * Pure px mirror of `CAMERA_BOX_HEIGHT_CSS` without the freeze. `insetBottom`
 * is the bottom safe-area inset, defaulting to 0.
 *
 * @param {{ viewportH: number, headerH: number, navH: number, insetBottom?: number,
 *   controlsH: number, padH: number, minH: number, maxH: number }} args
 * @returns {number}
 */
export function cameraBoxHeight({
  viewportH, headerH, navH, insetBottom = 0, controlsH, padH, minH, maxH,
}) {
  return Math.min(
    maxH,
    Math.max(minH, viewportH - headerH - navH - insetBottom - controlsH - padH),
  );
}

/** Tallest the Latest photo gets: `MAX_BOX_WIDTH_REM` (24rem) at 3:4. */
export const LATEST_BOX_MAX_REM = 32;

/**
 * CSS height bound of the Latest photo box, the camera box's clamp shape.
 * `--latest-below-h` is the reaction row under the photo and `--latest-pad`
 * the fixed vertical padding, both set on the Latest wrapper.
 */
export const LATEST_BOX_HEIGHT_CSS =
  `clamp(${CAMERA_BOX_MIN_REM}rem, calc(100dvh - var(--header-h) - var(--nav-h)` +
  ` - env(safe-area-inset-bottom, 0px) - var(--latest-below-h) - var(--latest-pad)), ${LATEST_BOX_MAX_REM}rem)`;
