import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { act, renderHook, cleanup } from '@testing-library/react';
import { useToast } from './useToast.js';

/**
 * Property-based and unit tests for the Toast_Manager.
 *
 * Feature: snapit-optimization, Property 13: Toasts keep at most one live timer
 * Validates: Requirements 12.1, 12.2, 12.3, 12.4
 *
 * These tests drive sequences of showToast calls against fake timers and
 * assert the timer-safety invariants: at most one pending timer per instance,
 * only the latest message survives a burst, the message clears exactly once
 * when the display window elapses, and unmounting leaves no pending timer and
 * causes no post-unmount state update.
 */

const DEFAULT_DURATION_MS = 3000;

/** Count the timers vitest's fake clock currently has pending. */
function pendingTimerCount() {
  return vi.getTimerCount();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('useToast — Property 13: at most one live timer', () => {
  it('keeps at most one pending timer across an arbitrary burst of showToast calls', () => {
    fc.assert(
      fc.property(
        // A non-empty burst of messages, each with an arbitrary custom
        // duration, exercising rapid back-to-back showToast calls.
        fc.array(
          fc.record({
            message: fc.string(),
            ms: fc.integer({ min: 1, max: 10_000 }),
          }),
          { minLength: 1, maxLength: 25 }
        ),
        (calls) => {
          vi.clearAllTimers();
          const { result, unmount } = renderHook(() => useToast());

          try {
            for (const { message, ms } of calls) {
              act(() => {
                result.current.showToast(message, ms);
              });
              // Invariant 12.1: never more than one pending timer.
              expect(pendingTimerCount()).toBe(1);
              // Invariant 12.2: the latest message is the one displayed.
              expect(result.current.toast).toBe(message);
            }

            // Advancing past the longest possible window clears the message
            // exactly once and leaves no dangling timer (12.3).
            act(() => {
              vi.advanceTimersByTime(10_000);
            });
            expect(result.current.toast).toBeNull();
            expect(pendingTimerCount()).toBe(0);
          } finally {
            unmount();
          }
        }
      ),
      { numRuns: 200 }
    );
  });

  it('displays only the latest message after rapid calls (12.2)', () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.showToast('first');
      result.current.showToast('second');
      result.current.showToast('third');
    });

    expect(result.current.toast).toBe('third');
    expect(pendingTimerCount()).toBe(1);
  });

  it('clears the message exactly once after 3000 ms and leaves no timer (12.1, 12.2, 12.3)', () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.showToast('hello');
      result.current.showToast('world');
    });

    expect(result.current.toast).toBe('world');
    expect(pendingTimerCount()).toBe(1);

    // Just before the window elapses the message is still shown.
    act(() => {
      vi.advanceTimersByTime(DEFAULT_DURATION_MS - 1);
    });
    expect(result.current.toast).toBe('world');

    // At the boundary it clears and no timer remains.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.toast).toBeNull();
    expect(pendingTimerCount()).toBe(0);

    // Advancing further does nothing — the message clears exactly once.
    act(() => {
      vi.advanceTimersByTime(DEFAULT_DURATION_MS * 5);
    });
    expect(result.current.toast).toBeNull();
    expect(pendingTimerCount()).toBe(0);
  });

  it('clears the pending timer on unmount and performs no state update afterward (12.4)', () => {
    const { result, unmount } = renderHook(() => useToast());

    act(() => {
      result.current.showToast('lingering');
    });
    expect(pendingTimerCount()).toBe(1);

    unmount();

    // Unmount cleanup clears the pending timer (12.4).
    expect(pendingTimerCount()).toBe(0);

    // A React state update after unmount would surface as an act() warning /
    // error. Firing any timers that might have survived must be a no-op.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      vi.advanceTimersByTime(DEFAULT_DURATION_MS * 2);
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('never leaves a dangling timer when unmounted mid-burst (12.1, 12.4)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 1, maxLength: 20 }),
        (messages) => {
          vi.clearAllTimers();
          const { result, unmount } = renderHook(() => useToast());

          act(() => {
            for (const message of messages) {
              result.current.showToast(message);
            }
          });
          expect(pendingTimerCount()).toBe(1);

          unmount();
          // After unmount there is no pending timer for this instance (12.4).
          expect(pendingTimerCount()).toBe(0);
        }
      ),
      { numRuns: 200 }
    );
  });
});
