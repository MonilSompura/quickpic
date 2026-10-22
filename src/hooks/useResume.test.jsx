import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useResume } from './useResume';

describe('useResume', () => {
  let state = 'visible';
  const cycle = (ms) => {
    state = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(new Date(Date.now() + ms));
    state = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    state = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 1));
  });
  afterEach(() => {
    vi.useRealTimers();
    delete document.visibilityState;
  });

  it('calls back with the hidden time only after at least the minimum away', () => {
    const onResume = vi.fn();
    const { unmount } = renderHook(() => useResume(onResume, 60_000));
    cycle(59_999);
    expect(onResume).not.toHaveBeenCalled();
    cycle(60_000);
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onResume).toHaveBeenCalledWith(60_000);
    unmount();
    cycle(120_000);
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('ignores a visible event with no hidden one before it, and calls the latest callback', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(({ cb }) => useResume(cb, 1000), {
      initialProps: { cb: first },
    });
    document.dispatchEvent(new Event('visibilitychange'));
    rerender({ cb: second });
    cycle(5000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    unmount();
  });
});
