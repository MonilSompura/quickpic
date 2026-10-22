import { useLayoutEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { TOAST_REGION_CLASS } from './DialogFrame';
import { subscribe, topDialog } from './dialogStack';

const noDialog = () => null;

/**
 * The app's toast live region.
 *
 * With no dialog open, the message renders in a persistent body-level region,
 * portalled to `document.body` after `#root` so it sits above every in-app
 * overlay by z-index and DOM order. With a dialog open, `aria-modal` hides
 * everything outside it, so the message is written into the top-most dialog's
 * own region instead and the body region stays empty. Dialogs portalled after
 * this region therefore never compete with it: while one is open, it hosts the
 * toast itself.
 *
 * @param {Object} props
 * @param {string|null} props.message
 */
export function ToastRegion({ message }) {
  const top = useSyncExternalStore(subscribe, topDialog, noDialog);
  const dialogRegion = top?.regionRef?.current ?? null;
  const text = message || '';

  // The dialog's region is not React-owned: write its text directly and clear
  // it when the message clears or the host changes.
  useLayoutEffect(() => {
    if (!dialogRegion) return undefined;
    dialogRegion.textContent = text;
    return () => {
      dialogRegion.textContent = '';
    };
  }, [dialogRegion, text]);

  return createPortal(
    <div role="status" aria-live="polite" aria-atomic="true" className={TOAST_REGION_CLASS}>
      {dialogRegion || !text ? null : text}
    </div>,
    document.body,
  );
}
