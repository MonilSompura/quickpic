/**
 * Runs `cb` once the browser is idle, using `requestIdleCallback` when present
 * and a timer otherwise. Returns a function that cancels the pending call.
 *
 * @param {() => void} cb
 * @param {{ timeout?: number, fallbackMs?: number }} [options]
 * @returns {() => void}
 */
export function onIdle(cb, { timeout = 2000, fallbackMs = 1500 } = {}) {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(cb, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(cb, fallbackMs);
  return () => clearTimeout(id);
}
