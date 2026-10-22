import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onIdle } from './onIdle';

describe('onIdle', () => {
  const originalRic = window.requestIdleCallback;
  const originalCic = window.cancelIdleCallback;

  afterEach(() => {
    window.requestIdleCallback = originalRic;
    window.cancelIdleCallback = originalCic;
    vi.useRealTimers();
  });

  describe('with requestIdleCallback', () => {
    beforeEach(() => {
      window.requestIdleCallback = vi.fn(() => 42);
      window.cancelIdleCallback = vi.fn();
    });

    it('schedules the callback with a 2000 ms timeout', () => {
      const cb = vi.fn();
      onIdle(cb);
      expect(window.requestIdleCallback).toHaveBeenCalledWith(cb, { timeout: 2000 });
      expect(cb).not.toHaveBeenCalled();
    });

    it('cancels through cancelIdleCallback', () => {
      const cancel = onIdle(vi.fn());
      cancel();
      expect(window.cancelIdleCallback).toHaveBeenCalledWith(42);
    });
  });

  describe('without requestIdleCallback', () => {
    beforeEach(() => {
      window.requestIdleCallback = undefined;
      window.cancelIdleCallback = undefined;
      vi.useFakeTimers();
    });

    it('falls back to a 1500 ms timer', () => {
      const cb = vi.fn();
      onIdle(cb);
      vi.advanceTimersByTime(1499);
      expect(cb).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('cancel stops the timer', () => {
      const cb = vi.fn();
      const cancel = onIdle(cb);
      cancel();
      vi.advanceTimersByTime(5000);
      expect(cb).not.toHaveBeenCalled();
    });
  });
});
