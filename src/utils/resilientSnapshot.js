/**
 * resilientSnapshot — a realtime listener that comes back after an error.
 *
 * A Firestore `onSnapshot` listener is terminated once it reports an error; the
 * SDK only reconnects transient stream drops on its own. This helper wraps any
 * `subscribe(next, fail)` function and re-creates the inner listener after each
 * error with capped exponential backoff, or immediately when the window regains
 * focus or the network comes back while the listener is errored.
 *
 * Contract:
 * - Data is forwarded to `onData` and resets the backoff.
 * - Every error is forwarded to `onError(error, lastData)`, where `lastData` is
 *   the most recent value delivered to `onData` (or `undefined` if none yet).
 * - After an error the dead inner listener is torn down and a re-subscribe is
 *   scheduled in `min(base * 2^attempt, max)` ms, but only while `isActive()`.
 * - Callbacks from a torn-down inner listener are ignored.
 * - Nothing is delivered after the returned unsubscribe runs.
 */

export const RESUBSCRIBE_BASE_MS = 1000;
export const RESUBSCRIBE_MAX_MS = 60000;

const RESUME_EVENTS = ['focus', 'online'];

function defaultTarget() {
  return typeof window !== 'undefined' ? window : undefined;
}

/**
 * @param {object} options
 * @param {(next: Function, fail: Function) => (Function|void)} options.subscribe
 *   Starts an inner listener and returns its teardown.
 * @param {(data: any) => void} options.onData
 * @param {(error: any, lastData: any) => void} [options.onError]
 * @param {() => boolean} [options.isActive] Re-subscribe only while this is true.
 * @param {number} [options.base]
 * @param {number} [options.max]
 * @param {{ addEventListener?: Function, removeEventListener?: Function }} [options.target]
 * @returns {() => void} Unsubscribe.
 */
export function resilientSnapshot({
  subscribe,
  onData,
  onError,
  isActive = () => true,
  base = RESUBSCRIBE_BASE_MS,
  max = RESUBSCRIBE_MAX_MS,
  target = defaultTarget(),
}) {
  let closed = false;
  let errored = false;
  let attempt = 0;
  let timer = null;
  let teardown = null;
  let token = 0;
  let lastData;

  const canListen = !!target && typeof target.addEventListener === 'function';

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function stopInner() {
    // Invalidate handlers of the current inner listener before tearing it down.
    token += 1;
    const fn = teardown;
    teardown = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch (err) {
        console.warn('resilientSnapshot: teardown failed', err);
      }
    }
  }

  function start() {
    if (closed) return;
    stopInner();
    const mine = token;
    const next = (data) => {
      if (closed || mine !== token) return;
      errored = false;
      attempt = 0;
      lastData = data;
      onData(data);
    };
    const fail = (error) => {
      if (closed || mine !== token) return;
      handleError(error);
    };
    try {
      const result = subscribe(next, fail);
      // A synchronous error from `fail` may already have replaced this listener.
      if (mine === token) {
        teardown = result;
      } else if (typeof result === 'function') {
        result();
      }
    } catch (error) {
      if (mine === token) handleError(error);
    }
  }

  function handleError(error) {
    errored = true;
    stopInner();
    clearTimer();
    if (onError) onError(error, lastData);
    if (closed || !isActive()) return;
    const delay = Math.min(base * 2 ** attempt, max);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      if (closed || !isActive()) return;
      start();
    }, delay);
  }

  function onResume() {
    if (closed || !errored || !isActive()) return;
    clearTimer();
    start();
  }

  if (canListen) {
    for (const name of RESUME_EVENTS) target.addEventListener(name, onResume);
  }

  start();

  return function unsubscribe() {
    if (closed) return;
    closed = true;
    clearTimer();
    if (canListen && typeof target.removeEventListener === 'function') {
      for (const name of RESUME_EVENTS) target.removeEventListener(name, onResume);
    }
    stopInner();
  };
}
