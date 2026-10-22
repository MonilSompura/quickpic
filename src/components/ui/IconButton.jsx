import { cloneElement, forwardRef, isValidElement, useEffect } from 'react';
import { DEFAULT_SIZE, controlSize } from './sizes';

/**
 * Each variant owns its background, text colour, and radius. Classes are joined
 * without merging, so a caller's `bg-*` or `rounded-*` does not reliably beat
 * the variant's: the stylesheet order decides. Pick a variant instead.
 */
const VARIANTS = {
  ghost: 'rounded-control bg-transparent text-ink-100 hover:bg-white/5',
  solid: 'rounded-control bg-white/10 border border-white/15 text-ink-100 hover:bg-white/15',
  /** Dark chip legible over any photo. */
  overlay:
    'rounded-full bg-black/60 border border-white/20 text-white shadow-md shadow-black/40 hover:bg-black/75',
};

const BASE =
  'inline-flex items-center justify-center shrink-0 transition ' +
  'active:brightness-90 motion-safe:active:scale-[0.97] ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:brightness-100 disabled:active:scale-100';

/**
 * Icon-only button. `aria-label` is required; a dev-only `console.error`
 * fires when it is missing.
 *
 * @param {Object} props
 * @param {string} props['aria-label']
 * @param {React.ReactNode} props.icon Sized to `size` and hidden from assistive tech.
 * @param {'ghost'|'solid'|'overlay'} [props.variant='ghost']
 * @param {'sm'|'md'|'lg'} [props.size='md']
 * @param {boolean} [props.pressed] Maps to `aria-pressed` (toggle buttons only).
 * @param {'button'|'submit'|'reset'} [props.type='button']
 * @param {(event: React.MouseEvent) => void} [props.onClick]
 * @param {string} [props.className]
 */
export const IconButton = forwardRef(function IconButton(
  {
    'aria-label': ariaLabel,
    icon,
    variant = 'ghost',
    size = DEFAULT_SIZE,
    pressed,
    type = 'button',
    className = '',
    ...rest
  },
  ref,
) {
  const missingLabel = typeof ariaLabel !== 'string' || ariaLabel.trim() === '';
  useEffect(() => {
    if (import.meta.env.DEV && missingLabel) {
      console.error('IconButton: `aria-label` is required so the button has an accessible name.');
    }
  }, [missingLabel]);

  const row = controlSize(size);
  const variantClass = VARIANTS[variant] ?? VARIANTS.ghost;
  const glyph = isValidElement(icon) ? cloneElement(icon, { size: row.icon, 'aria-hidden': true }) : null;

  return (
    <button
      ref={ref}
      type={type}
      aria-label={ariaLabel}
      aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}
      className={[BASE, row.square, variantClass, className].filter(Boolean).join(' ')}
      {...rest}
    >
      {glyph}
    </button>
  );
});
