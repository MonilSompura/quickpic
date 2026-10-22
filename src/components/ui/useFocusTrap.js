import { useEffect } from 'react';

const TABBABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),' +
  'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// Active traps in activation order; only the last one handles keys, so an
// outer trap stays idle while a nested one is open.
const activeTraps = [];

/**
 * Traps keyboard focus inside `containerRef` while `active`.
 * Focuses `initialFocusRef`, else the first tabbable, else the container.
 * Tab/Shift+Tab wrap within the container, and move to the first/last tabbable
 * when focus is on a non-tabbable element or outside it; Escape calls `onEscape`.
 * When traps nest, only the most recently activated one handles Tab and Escape.
 * On deactivate, focus returns to the element that had it on activate, if still in the DOM.
 */
export function useFocusTrap(containerRef, { active, onEscape, initialFocusRef } = {}) {
  useEffect(() => {
    if (!active || !containerRef.current) return undefined;
    const container = containerRef.current;
    const opener = document.activeElement;
    const trap = {};
    activeTraps.push(trap);
    // Re-queried per keypress because dialog content can change while open.
    const tabbables = () => [...container.querySelectorAll(TABBABLE)]
      .filter((el) => !el.closest('[inert],[aria-hidden="true"]'));

    (initialFocusRef?.current || tabbables()[0] || container).focus();

    const onKeyDown = (e) => {
      if (activeTraps[activeTraps.length - 1] !== trap) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onEscape?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = tabbables();
      if (items.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      const onTabbable = items.includes(current);
      if (e.shiftKey && (current === first || !onTabbable)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !onTabbable)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      activeTraps.splice(activeTraps.indexOf(trap), 1);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [active, containerRef, onEscape, initialFocusRef]);
}
