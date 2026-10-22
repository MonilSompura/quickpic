/**
 * One size scale for every control primitive. Heights are minimums so labels
 * can wrap at 200 % font. Class strings are literal so Tailwind's content
 * scanner picks them up.
 *
 * - `button`: height, min width, padding, gap, and text size for `Button`.
 * - `square`: square target for `IconButton`.
 * - `icon`: glyph size in px.
 */
export const CONTROL_SIZES = {
  sm: { button: 'min-h-11 min-w-11 px-4 gap-2 text-sm', square: 'min-h-11 min-w-11', icon: 18 },
  md: { button: 'min-h-12 min-w-12 px-5 gap-2 text-sm', square: 'min-h-12 min-w-12', icon: 20 },
  lg: { button: 'min-h-14 min-w-14 px-6 gap-2.5 text-base', square: 'min-h-14 min-w-14', icon: 24 },
};

export const DEFAULT_SIZE = 'md';

/** Web camera shutter: 72 px square, 28 px glyph. */
export const SHUTTER = { box: 'size-[4.5rem]', icon: 28 };

/** Pixel values behind the classes. */
export const CONTROL_MIN_PX = { sm: 44, md: 48, lg: 56, shutter: 72 };

/** Returns the `CONTROL_SIZES` row for `size`, falling back to `md`. */
export function controlSize(size) {
  return Object.prototype.hasOwnProperty.call(CONTROL_SIZES, size) ? CONTROL_SIZES[size] : CONTROL_SIZES[DEFAULT_SIZE];
}
