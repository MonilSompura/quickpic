/**
 * History stack shared by every open `Modal` and `Sheet`.
 *
 * Each open dialog owns one browser history entry, so the Android back button
 * (delivered to the WebView as `popstate`) closes the top-most dialog. Closes
 * that start in the UI (Escape, backdrop, a close control, or the parent) call
 * `history.back()` once to consume the dialog's own entry; the `popstate` that
 * follows is expected and closes nothing.
 *
 * `history.back()` is asynchronous, so a `pushState`/`replaceState` issued before
 * its `popstate` would land on the entry that is about to be left. While a
 * self-caused back is pending, history writes go through `whenHistorySettled` and
 * are queued, then run in order once the expected `popstate` arrives (or after
 * `SETTLE_TIMEOUT_MS` if it never does).
 *
 * This module owns the app's only `popstate` listener. With no dialog open, the
 * event goes to the handler registered with `setFallbackPopHandler`.
 */

/** How long to wait for an expected `popstate` before running queued writes anyway. */
export const SETTLE_TIMEOUT_MS = 500;

/** Open dialogs, bottom → top: `{ id, close, regionRef }`. */
const stack = [];
/** `popstate` events caused by our own `history.back()`. */
let expectedPops = 0;
/** History work waiting for the pending back()s to land, oldest first. */
const pending = [];
let settleTimer = null;
/** Handler for a back press with no dialog open (tab history). */
let fallbackPop = null;
/** Called whenever the stack changes, so the toast host can follow the top dialog. */
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

/** Runs queued work until it is empty or a queued step starts another back(). */
function drain() {
  while (expectedPops === 0 && pending.length > 0) {
    pending.shift()();
  }
}

function clearSettleTimer() {
  if (settleTimer !== null) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
}

/**
 * Runs `fn` now when no self-caused back() is in flight, otherwise once it has
 * landed. Use it for anything that writes history or depends on the current entry.
 * @param {() => void} fn
 */
export function whenHistorySettled(fn) {
  if (expectedPops === 0 && pending.length === 0) {
    fn();
    return;
  }
  pending.push(fn);
}

/**
 * A self-caused `history.back()`: its `popstate` is expected and closes nothing.
 * Writes issued before it lands are queued by `whenHistorySettled`.
 */
export function historyBack() {
  expectedPops += 1;
  clearSettleTimer();
  // A back() at the start of history never fires popstate; don't wait forever.
  settleTimer = setTimeout(() => {
    settleTimer = null;
    expectedPops = 0;
    drain();
  }, SETTLE_TIMEOUT_MS);
  history.back();
}

/**
 * Subscribes to stack changes (open or close). Returns the unsubscribe.
 * @param {() => void} fn
 * @returns {() => void}
 */
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Registers an opened dialog and pushes its history entry (once history settles).
 * @param {{ id: string, close: () => void, regionRef: { current: HTMLElement|null } }} entry
 */
export function pushDialog(entry) {
  stack.push(entry);
  whenHistorySettled(() => history.pushState({ snapitDialog: entry.id }, ''));
  notify();
}

/**
 * UI-initiated close: removes the dialog and consumes its history entry exactly
 * once. A no-op when the dialog is no longer on the stack (already closed by
 * a back press, or already consumed).
 * @param {string} id
 */
export function popDialogFromUi(id) {
  const i = stack.findIndex((d) => d.id === id);
  if (i === -1) return;
  stack.splice(i, 1);
  whenHistorySettled(historyBack);
  notify();
}

/** @param {((event: PopStateEvent) => void) | null} fn */
export function setFallbackPopHandler(fn) {
  fallbackPop = fn;
}

/** The top-most open dialog, or `null`. Also the toast host lookup. */
export const topDialog = () => stack[stack.length - 1] ?? null;

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    if (expectedPops > 0) {
      expectedPops -= 1; // our own back(): close nothing
      if (expectedPops === 0) clearSettleTimer();
      drain();
      return;
    }
    const top = stack.pop();
    if (top) {
      notify();
      top.close(); // back button: top-most dialog only
      return;
    }
    fallbackPop?.(event); // no dialog: tab history
  });
}
