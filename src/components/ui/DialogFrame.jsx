import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from './useFocusTrap';
import { popDialogFromUi, pushDialog, topDialog } from './dialogStack';

/**
 * Toast styling shared by the dialog-hosted live region and `ToastRegion`, so
 * moving the toast between hosts is invisible. While empty, the region has no
 * box, but stays in the accessibility tree so later text is announced.
 */
export const TOAST_REGION_CLASS =
  'fixed safe-toast-bottom left-1/2 -translate-x-1/2 z-[70] pointer-events-none ' +
  'max-w-[calc(100%-2rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))] ' +
  'px-4 py-2.5 rounded-full bg-ink-900/95 border border-white/10 shadow-xl ' +
  'text-xs font-semibold text-ink-100 ' +
  'empty:p-0 empty:border-0 empty:bg-transparent empty:shadow-none';

// Body scroll lock, counted so nested dialogs restore the original value once.
let scrollLocks = 0;
let savedOverflow = '';

function lockBodyScroll() {
  if (scrollLocks === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLocks += 1;
  return () => {
    scrollLocks -= 1;
    if (scrollLocks === 0) document.body.style.overflow = savedOverflow;
  };
}

/**
 * Shared dialog behaviour for `Modal` and `Sheet`: portal to `document.body`,
 * `role="dialog" aria-modal="true"` on a full-screen container that is also
 * the backdrop, focus trap, Escape and backdrop close, body scroll lock,
 * history entry via `dialogStack`, and a persistent live region for toasts.
 *
 * Every close path ends in the same place: the parent sets `open` false (or
 * unmounts), and the cleanup calls `popDialogFromUi`, which consumes this
 * dialog's history entry once. After a back press the entry is already gone,
 * so that call is a no-op.
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {string} [props.label] `aria-label`
 * @param {string} [props.labelledBy] `aria-labelledby`
 * @param {{ current: HTMLElement|null }} [props.initialFocusRef]
 * @param {string} props.backdropClassName Layout, scrim, and z-index of the container.
 * @param {string} props.panelClassName
 * @param {React.CSSProperties} [props.panelStyle]
 * @param {React.ReactNode} props.children
 * @internal
 */
export function DialogFrame({
  open,
  onClose,
  label,
  labelledBy,
  initialFocusRef,
  backdropClassName,
  panelClassName,
  panelStyle,
  children,
}) {
  const id = useId();
  const containerRef = useRef(null);
  const regionRef = useRef(null);
  const pointerDownOnBackdrop = useRef(false);

  // Latest onClose, so the focus trap and dialog stack get stable callbacks.
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  // Escape reaches every open trap's document listener; only the top-most
  // dialog closes.
  const handleEscape = useCallback(() => {
    if (topDialog()?.id === id) onCloseRef.current?.();
  }, [id]);

  useFocusTrap(containerRef, { active: open, onEscape: handleEscape, initialFocusRef });

  useEffect(() => {
    if (!open) return undefined;
    pushDialog({ id, close: () => onCloseRef.current?.(), regionRef });
    const unlock = lockBodyScroll();
    return () => {
      unlock();
      popDialogFromUi(id);
    };
  }, [open, id]);

  if (!open) return null;

  const isBackdrop = (event) => event.target === event.currentTarget;

  return createPortal(
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      tabIndex={-1}
      className={`fixed inset-0 outline-none ${backdropClassName}`}
      onPointerDown={(event) => {
        pointerDownOnBackdrop.current = isBackdrop(event);
      }}
      onPointerUp={(event) => {
        const startedOnBackdrop = pointerDownOnBackdrop.current;
        pointerDownOnBackdrop.current = false;
        if (startedOnBackdrop && isBackdrop(event)) onCloseRef.current?.();
      }}
      onPointerCancel={() => {
        pointerDownOnBackdrop.current = false;
      }}
    >
      <div className={panelClassName} style={panelStyle}>
        {children}
      </div>
      {/* Toast host while this is the top-most dialog (ToastRegion writes into it). */}
      <div ref={regionRef} role="status" aria-live="polite" aria-atomic="true" className={TOAST_REGION_CLASS} />
    </div>,
    document.body,
  );
}
