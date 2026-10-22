import { useLayoutEffect, useState } from 'react';
import { DialogFrame } from './DialogFrame';

const SURFACE = 'bg-ink-900 border border-white/10 shadow-overlay';

/** Panel height cap and scroll, kept above the on-screen keyboard. */
const SCROLL = 'max-h-[calc(100dvh-var(--kb-inset,0px)-1rem)] overflow-y-auto overscroll-contain';

const ANCHORS = {
  bottom: {
    // Full-width bottom sheet below `sm`; centred dialog from `sm`.
    backdrop:
      'flex items-end justify-center pb-[var(--kb-inset,0px)] ' +
      'sm:items-center sm:p-4 sm:pb-[calc(1rem+var(--kb-inset,0px))] bg-black/70 z-50',
    panel:
      `relative w-full sm:max-w-md ${SCROLL} ${SURFACE} rounded-t-sheet sm:rounded-sheet ` +
      'pt-4 safe-bottom safe-x [--safe-x-base:1rem]',
  },
  'top-end': {
    // Transparent full-screen backdrop: a tap outside the dropdown still closes it.
    backdrop: 'bg-transparent z-50 pb-[var(--kb-inset,0px)]',
    // Opens ~4rem below the top, so its cap keeps the old 5rem allowance instead of 1rem.
    panel:
      'absolute w-[min(20rem,calc(100vw-2rem))] max-h-[calc(100dvh-var(--kb-inset,0px)-5rem)] ' +
      `overflow-y-auto overscroll-contain ${SURFACE} rounded-sheet p-4`,
  },
};

/** Used when the trigger cannot be measured: under the header's top-right corner. */
const FALLBACK_TOP_END = { top: 'calc(4rem + env(safe-area-inset-top, 0px))', right: '1rem' };
const TRIGGER_GAP_PX = 8;

/**
 * Positions the `top-end` dropdown under its trigger: `anchorRef` if given,
 * else the element focused when the sheet opened.
 */
function useTopEndPosition(open, enabled, anchorRef) {
  const [style, setStyle] = useState(FALLBACK_TOP_END);
  useLayoutEffect(() => {
    if (!open || !enabled) return;
    const trigger = anchorRef?.current ?? document.activeElement;
    if (!(trigger instanceof HTMLElement) || trigger === document.body) {
      setStyle(FALLBACK_TOP_END);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setStyle(FALLBACK_TOP_END);
      return;
    }
    setStyle({
      top: `${rect.bottom + TRIGGER_GAP_PX}px`,
      right: `${Math.max(document.documentElement.clientWidth - rect.right, 0)}px`,
    });
  }, [open, enabled, anchorRef]);
  return style;
}

/**
 * Sheet dialog: a bottom sheet (`anchor="bottom"`) or a dropdown under its
 * trigger (`anchor="top-end"`). Same contract as `Modal`: Escape, backdrop
 * tap, and the Android back button close it; focus returns to the opener.
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {string} props.label Accessible name.
 * @param {'bottom'|'top-end'} [props.anchor='bottom']
 * @param {{ current: HTMLElement|null }} [props.anchorRef] Trigger for `top-end`; defaults to the focused element at open.
 * @param {React.ReactNode} props.children
 */
export function Sheet({ open, onClose, label, anchor = 'bottom', anchorRef, children }) {
  const config = ANCHORS[anchor] ?? ANCHORS.bottom;
  const isTopEnd = config === ANCHORS['top-end'];
  const topEndStyle = useTopEndPosition(open, isTopEnd, anchorRef);

  return (
    <DialogFrame
      open={open}
      onClose={onClose}
      label={label}
      backdropClassName={config.backdrop}
      panelClassName={config.panel}
      panelStyle={isTopEnd ? topEndStyle : undefined}
    >
      {children}
    </DialogFrame>
  );
}
