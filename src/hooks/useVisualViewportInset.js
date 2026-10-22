import { useEffect } from 'react';

/** CSS custom property on `:root` holding the px the keyboard covers. */
export const KB_INSET_VAR = '--kb-inset';
/** Attribute on `<html>` present while the soft keyboard is open over a field. */
export const KB_OPEN_ATTR = 'data-kb-open';

/**
 * Pure: px the keyboard covers when the layout viewport did not resize.
 *
 * @param {{ innerHeight: number, vvHeight: number, vvOffsetTop: number }} m
 * @returns {number}
 */
export function keyboardInset({ innerHeight, vvHeight, vvOffsetTop }) {
  return Math.max(0, Math.round(innerHeight - vvHeight - vvOffsetTop));
}

/**
 * Tracks the soft keyboard through `visualViewport` and publishes it on `<html>`:
 * `--kb-inset` is the covered height when the WebView does not resize, and
 * `data-kb-open` is set while a focused field has the keyboard up (either the
 * viewport is covered or the window shrank against its tallest height at this
 * width). A focused field left under the keyboard is scrolled into view.
 *
 * Writes to the DOM directly and holds no state, so it never re-renders the
 * caller. Without `visualViewport`, `--kb-inset` is `0px` and nothing else runs.
 */
export function useVisualViewportInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    if (!vv) {
      root.style.setProperty(KB_INSET_VAR, '0px');
      return () => root.style.removeProperty(KB_INSET_VAR);
    }
    let baseline = window.innerHeight; // tallest innerHeight at the current width
    let width = window.innerWidth;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (window.innerWidth !== width) {
          width = window.innerWidth;
          baseline = window.innerHeight;
        }
        baseline = Math.max(baseline, window.innerHeight);
        const inset = keyboardInset({
          innerHeight: window.innerHeight,
          vvHeight: vv.height,
          vvOffsetTop: vv.offsetTop,
        });
        const el = document.activeElement;
        const typing = el instanceof HTMLElement && el.matches('input, textarea, [contenteditable="true"]');
        const open = typing && (inset > 80 || baseline - window.innerHeight > 150);
        root.style.setProperty(KB_INSET_VAR, `${inset}px`);
        root.toggleAttribute(KB_OPEN_ATTR, open);
        if (open && el.getBoundingClientRect().bottom > vv.offsetTop + vv.height - 8) {
          el.scrollIntoView({ block: 'center' });
        }
      });
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
      root.style.removeProperty(KB_INSET_VAR);
      root.removeAttribute(KB_OPEN_ATTR);
    };
  }, []);
}
