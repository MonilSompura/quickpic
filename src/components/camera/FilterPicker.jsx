import { useCallback, useEffect, useRef, useState } from 'react';
import { FILTER_PRESETS } from './filterPresets';
import { CONTROL_SIZES } from '../ui';

/** Edge fade, applied only while the row overflows (`data-overflow`). */
const FADE =
  'data-[overflow]:[mask-image:linear-gradient(to_right,transparent,black_1rem,black_calc(100%-1rem),transparent)]';

const NEXT_KEYS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Tracks whether the element's content is wider than its box. */
function useOverflow(ref) {
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setOverflowing(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return overflowing;
}

/**
 * The filter chip row: a radio group in one horizontally scrolling row. Arrow
 * keys move and select, wrapping at the ends; only the checked chip is tabbable.
 */
export default function FilterPicker({ selectedFilter, onSelect }) {
  const rowRef = useRef(null);
  const overflowing = useOverflow(rowRef);
  const checkedIndex = Math.max(0, FILTER_PRESETS.findIndex(f => f.id === selectedFilter));

  const handleKeyDown = useCallback(
    event => {
      const step = NEXT_KEYS[event.key];
      if (!step) return;
      event.preventDefault();
      const count = FILTER_PRESETS.length;
      const next = (checkedIndex + step + count) % count;
      onSelect(FILTER_PRESETS[next].id);
      rowRef.current?.querySelectorAll('[role="radio"]')[next]?.focus();
    },
    [checkedIndex, onSelect]
  );

  return (
    <div
      ref={rowRef}
      role="radiogroup"
      aria-label="Filter"
      data-overflow={overflowing ? '' : undefined}
      onKeyDown={handleKeyDown}
      className={`flex gap-2 overflow-x-auto overscroll-x-contain snap-x snap-mandatory [scrollbar-width:none] my-2 ${FADE}`}
    >
      {FILTER_PRESETS.map((filter, index) => {
        const checked = index === checkedIndex;
        return (
          <button
            key={filter.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onSelect(filter.id)}
            className={`shrink-0 snap-start first:ms-auto last:me-auto ${CONTROL_SIZES.sm.square} px-4 py-1 rounded-full text-xs font-semibold transition-all ${
              checked
                ? 'bg-brand-500 text-white shadow-md'
                : 'bg-white/5 text-ink-300 hover:bg-white/10'
            }`}
          >
            {filter.name}
          </button>
        );
      })}
    </div>
  );
}
