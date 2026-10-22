import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useConnectionBanner, RECONNECT_GRACE_MS } from './useConnectionBanner';

/** Banner state (Requirement 13.3): offline at once, reconnecting after 5 s of cache-only. */

const ONLINE_STALE = { online: true, listening: true, fromCache: true };

function renderBanner(initial) {
  return renderHook((props) => useConnectionBanner(props), { initialProps: initial });
}

function advance(ms) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useConnectionBanner', () => {
  it('uses a 5 s grace period', () => {
    expect(RECONNECT_GRACE_MS).toBe(5000);
  });

  it("returns 'offline' while offline, whatever the listener reports", () => {
    const { result, rerender } = renderBanner({ online: false, listening: true, fromCache: true });
    expect(result.current).toBe('offline');
    rerender({ online: false, listening: false, fromCache: false });
    expect(result.current).toBe('offline');
  });

  it("returns 'reconnecting' only after 5 s of continuous cache deliveries", () => {
    const { result } = renderBanner(ONLINE_STALE);
    expect(result.current).toBeNull();
    advance(4900);
    expect(result.current).toBeNull();
    advance(100);
    expect(result.current).toBe('reconnecting');
  });

  it('does not restart the timer on repeated cache deliveries', () => {
    const { result, rerender } = renderBanner(ONLINE_STALE);
    advance(3000);
    rerender({ ...ONLINE_STALE });
    advance(1900);
    rerender({ ...ONLINE_STALE });
    expect(result.current).toBeNull();
    advance(100);
    expect(result.current).toBe('reconnecting');
  });

  it('returns null at once on a server delivery and resets the grace period', () => {
    const { result, rerender } = renderBanner(ONLINE_STALE);
    advance(RECONNECT_GRACE_MS);
    expect(result.current).toBe('reconnecting');
    rerender({ ...ONLINE_STALE, fromCache: false });
    expect(result.current).toBeNull();
    // A later cache stretch waits the full grace period again.
    rerender(ONLINE_STALE);
    expect(result.current).toBeNull();
    advance(4900);
    expect(result.current).toBeNull();
    advance(100);
    expect(result.current).toBe('reconnecting');
  });

  it('returns null while not listening, even if fromCache stays true', () => {
    const { result, rerender } = renderBanner({ ...ONLINE_STALE, listening: false });
    advance(RECONNECT_GRACE_MS * 2);
    expect(result.current).toBeNull();
    rerender(ONLINE_STALE);
    advance(RECONNECT_GRACE_MS);
    expect(result.current).toBe('reconnecting');
    rerender({ ...ONLINE_STALE, listening: false });
    expect(result.current).toBeNull();
  });

  it('cancels a pending grace timer when a server delivery arrives first', () => {
    const { result, rerender } = renderBanner(ONLINE_STALE);
    advance(4000);
    rerender({ ...ONLINE_STALE, fromCache: false });
    advance(RECONNECT_GRACE_MS * 2);
    expect(result.current).toBeNull();
  });
});
