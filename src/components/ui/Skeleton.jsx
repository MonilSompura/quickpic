import { forwardRef } from 'react';

const SHAPES = {
  rect: 'rounded-control',
  circle: 'rounded-full',
  text: 'h-3 rounded-pill',
};
const DEFAULT_SHAPE = 'rect';

const BASE = 'block bg-white/5 motion-safe:animate-pulse';

/** Numbers are pixels; strings pass through as CSS lengths. */
const toLength = (value) => (typeof value === 'number' ? `${value}px` : value);

/**
 * Loading placeholder, hidden from assistive technology.
 *
 * `shape="text"` with `lines > 1` renders a stack of lines, the last one
 * shorter, inside a wrapper; `width` applies to the wrapper and `height`
 * to each line. A `circle` with only `width` stays square.
 *
 * @param {Object} props
 * @param {'rect'|'circle'|'text'} [props.shape='rect']
 * @param {string|number} [props.width]
 * @param {string|number} [props.height]
 * @param {number} [props.lines=1] Text shape only.
 * @param {string} [props.className]
 * @param {React.CSSProperties} [props.style]
 */
export const Skeleton = forwardRef(function Skeleton(
  { shape = DEFAULT_SHAPE, width, height, lines = 1, className = '', style, ...rest },
  ref,
) {
  const shapeKey = SHAPES[shape] ? shape : DEFAULT_SHAPE;
  const w = toLength(width);
  const h = toLength(height ?? (shapeKey === 'circle' ? width : undefined));
  const lineCount = Math.max(1, Math.floor(Number(lines) || 1));

  if (shapeKey === 'text' && lineCount > 1) {
    return (
      <span
        ref={ref}
        aria-hidden="true"
        className={['flex flex-col gap-2', className].filter(Boolean).join(' ')}
        style={{ width: w, ...style }}
        {...rest}
      >
        {Array.from({ length: lineCount }, (_, i) => (
          <span
            key={i}
            className={[BASE, SHAPES.text, i === lineCount - 1 ? 'w-3/5' : 'w-full'].join(' ')}
            style={{ height: h }}
          />
        ))}
      </span>
    );
  }

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={[BASE, SHAPES[shapeKey], className].filter(Boolean).join(' ')}
      style={{ width: w, height: h, ...style }}
      {...rest}
    />
  );
});
