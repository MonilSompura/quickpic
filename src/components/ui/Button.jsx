import { cloneElement, forwardRef, isValidElement } from 'react';
import { Loader2 } from 'lucide-react';
import { DEFAULT_SIZE, controlSize } from './sizes';

const VARIANTS = {
  primary: 'bg-gradient-to-r from-brand-500 to-blush-600 text-white shadow-glow',
  secondary: 'bg-white/10 border border-white/15 text-ink-100 hover:bg-white/15',
  ghost: 'bg-transparent text-ink-100 hover:bg-white/5',
  danger: 'bg-red-500 text-white hover:bg-red-600',
};

const WIDTHS = {
  false: '',
  true: 'w-full',
  mobile: 'w-full sm:w-auto',
};

const BASE =
  'inline-flex items-center justify-center rounded-pill font-bold transition ' +
  'active:brightness-90 motion-safe:active:scale-[0.97] ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:brightness-100 disabled:active:scale-100 ' +
  'aria-disabled:opacity-60 aria-disabled:cursor-not-allowed';

/**
 * Shared text button.
 *
 * `loading` keeps the button focusable (no native `disabled`) but marks it
 * `aria-busy` / `aria-disabled` and ignores clicks.
 *
 * @param {Object} props
 * @param {'primary'|'secondary'|'ghost'|'danger'} [props.variant='primary']
 * @param {'sm'|'md'|'lg'} [props.size='md']
 * @param {boolean|'mobile'} [props.fullWidth=false]
 * @param {boolean} [props.loading=false]
 * @param {boolean} [props.disabled=false]
 * @param {React.ReactNode} [props.icon] Rendered before the label, sized to `size`.
 * @param {'button'|'submit'|'reset'} [props.type='button']
 * @param {(event: React.MouseEvent) => void} [props.onClick]
 * @param {string} [props.className]
 * @param {React.ReactNode} [props.children]
 */
export const Button = forwardRef(function Button(
  {
    variant = 'primary',
    size = DEFAULT_SIZE,
    fullWidth = false,
    loading = false,
    disabled = false,
    icon,
    type = 'button',
    onClick,
    className = '',
    children,
    ...rest
  },
  ref,
) {
  const row = controlSize(size);
  const variantClass = VARIANTS[variant] ?? VARIANTS.primary;
  const widthClass = WIDTHS[String(fullWidth)] ?? '';

  const handleClick = (event) => {
    if (loading) {
      // Also stops a submit button from submitting its form.
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  let glyph = null;
  if (loading) {
    glyph = <Loader2 size={row.icon} aria-hidden="true" className="motion-safe:animate-spin" />;
  } else if (isValidElement(icon)) {
    glyph = cloneElement(icon, { size: row.icon, 'aria-hidden': true });
  }

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
      className={[BASE, row.button, variantClass, widthClass, className].filter(Boolean).join(' ')}
      {...rest}
    >
      {glyph}
      {children}
    </button>
  );
});
