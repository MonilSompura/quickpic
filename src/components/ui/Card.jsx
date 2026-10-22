import { forwardRef } from 'react';

/** Inner padding per `padding` value. Callers needing a responsive mix pass `padding={null}` and their own classes. */
const PADDINGS = {
  md: 'p-4',
  lg: 'p-6',
};
const DEFAULT_PADDING = 'md';

const BASE = 'bg-ink-900 border border-white/10 rounded-card shadow-card';

/**
 * Shared surface: ink background, hairline border, card radius and shadow.
 *
 * @param {Object} props
 * @param {React.ElementType} [props.as='div'] Element or component to render.
 * @param {'md'|'lg'|null} [props.padding='md'] `null` applies no padding.
 * @param {string} [props.className]
 * @param {React.ReactNode} [props.children]
 */
export const Card = forwardRef(function Card(
  { as: Component = 'div', padding = DEFAULT_PADDING, className = '', children, ...rest },
  ref,
) {
  const paddingClass = padding === null ? '' : (PADDINGS[padding] ?? PADDINGS[DEFAULT_PADDING]);
  return (
    <Component ref={ref} className={[BASE, paddingClass, className].filter(Boolean).join(' ')} {...rest}>
      {children}
    </Component>
  );
});
