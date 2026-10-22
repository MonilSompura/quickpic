import { useLayoutEffect, useRef, useState } from 'react';

/** CSS custom property on `:root` holding the bottom nav's own height. */
export const NAV_H_VAR = '--nav-h';
/** Marks the elements whose fit decides the icon-only fallback. */
export const NAV_LABEL_ATTR = 'data-nav-label';
const SR_ONLY = 'sr-only';

/**
 * Whether a nav label fails to fit its tab: wider than its box, or wrapped onto
 * more than one line.
 *
 * @param {HTMLElement} el
 * @returns {boolean}
 */
export function labelOverflows(el) {
  if (el.scrollWidth > el.clientWidth) return true;
  const style = getComputedStyle(el);
  let line = parseFloat(style.lineHeight);
  if (!Number.isFinite(line)) line = parseFloat(style.fontSize) * 1.2;
  return Number.isFinite(line) && line > 0 && el.scrollHeight > line * 1.5;
}

/**
 * Measures the bottom nav.
 *
 * Sets `--nav-h` on `:root` to the bar's height without its safe-area padding
 * (the CSS that consumes it adds the inset itself), and reports whether any
 * label does not fit, in which case the nav renders icon-only. Labels are
 * measured visible even while compact, so the nav leaves compact mode once the
 * text fits again.
 *
 * Does nothing where `ResizeObserver` is missing (jsdom); the CSS fallbacks
 * then apply.
 *
 * @returns {{ navRef: { current: HTMLElement|null }, compact: boolean }}
 */
export function useNavMetrics() {
  const navRef = useRef(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return undefined;
    const root = document.documentElement;

    const measure = () => {
      const labels = Array.from(nav.querySelectorAll(`[${NAV_LABEL_ATTR}]`));
      const hidden = labels.filter((el) => el.classList.contains(SR_ONLY));
      hidden.forEach((el) => el.classList.remove(SR_ONLY));
      const overflows = labels.some(labelOverflows);
      hidden.forEach((el) => el.classList.add(SR_ONLY));

      const inset = parseFloat(getComputedStyle(nav).paddingBottom) || 0;
      const height = nav.getBoundingClientRect().height - inset;
      if (height > 0) root.style.setProperty(NAV_H_VAR, `${height}px`);
      setCompact(overflows);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => {
      observer.disconnect();
      root.style.removeProperty(NAV_H_VAR);
    };
  }, []);

  return { navRef, compact };
}
