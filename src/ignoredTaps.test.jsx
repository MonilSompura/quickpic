import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, act, fireEvent } from '@testing-library/react';
import fc from 'fast-check';
import { Button } from './components/ui/Button';
import { useSendSnap } from './components/camera/useSendSnap';
import { publishSnap } from './utils/firebaseService';

vi.mock('./utils/firebaseService', () => ({ publishSnap: vi.fn() }));

/** A promise whose settlement is controlled by the test. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets pending microtasks and the `await compose()` step run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

function renderSendSnap() {
  const props = {
    user: { uid: 'u1' },
    circleId: 'c1',
    onSnapSent: vi.fn(),
    onRequestAuth: vi.fn(),
    capturedImage: 'data:image/png;base64,AAAA',
    compose: vi.fn(() => Promise.resolve('data:image/png;base64,BBBB')),
    reset: vi.fn(),
    setSecurityError: vi.fn(),
  };
  return { props, ...renderHook(() => useSendSnap(props)) };
}

describe('Feature: snapit-perf-ux-polish, Property 14: A loading Button ignores every tap', () => {
  beforeEach(() => {
    publishSnap.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** **Validates: Requirements 7.1, 10.5** */
  it('a loading or disabled Button never calls onClick or submits its form', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.constantFrom('loading', 'disabled'),
        fc.constantFrom('button', 'submit'),
        (taps, flag, type) => {
          const onClick = vi.fn();
          const onSubmit = vi.fn((e) => e.preventDefault());
          const flagProps = flag === 'loading' ? { loading: true } : { disabled: true };
          const { getByRole, unmount } = render(
            <form onSubmit={onSubmit}>
              <Button type={type} onClick={onClick} {...flagProps}>
                Send
              </Button>
            </form>,
          );
          const btn = getByRole('button');
          for (let i = 0; i < taps; i += 1) fireEvent.click(btn);
          unmount();
          expect(onClick).not.toHaveBeenCalled();
          expect(onSubmit).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 7.1, 10.5** */
  it('sendSnap calls publishSnap once for any burst before the first settles, then resets', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 10 }).chain((n) =>
          fc.record({ n: fc.constant(n), early: fc.integer({ min: 1, max: n }) }),
        ),
        fc.boolean(),
        async ({ n, early }, rejects) => {
          publishSnap.mockReset();
          const first = deferred();
          publishSnap.mockReturnValueOnce(first.promise);
          const { result, props, unmount } = renderSendSnap();
          const calls = [];

          await act(async () => {
            // `early` taps share the same render's closure (a fast double tap);
            // the rest come after the re-render, while the publish is in flight.
            const send = result.current.sendSnap;
            for (let i = 0; i < early; i += 1) calls.push(send());
            await flush();
          });
          await act(async () => {
            for (let i = early; i < n; i += 1) calls.push(result.current.sendSnap());
            await flush();
          });
          expect(publishSnap).toHaveBeenCalledTimes(1);

          await act(async () => {
            if (rejects) first.reject(new Error('boom'));
            else first.resolve({ id: 's1' });
            await Promise.all(calls);
          });
          expect(publishSnap).toHaveBeenCalledTimes(1);
          if (rejects) {
            expect(props.setSecurityError).toHaveBeenLastCalledWith('boom');
            expect(props.onSnapSent).not.toHaveBeenCalled();
          } else {
            expect(props.onSnapSent).toHaveBeenCalledTimes(1);
          }
          expect(result.current.isSending).toBe(false);

          // The guard resets after the first send settles: a new tap publishes again.
          publishSnap.mockResolvedValueOnce({ id: 's2' });
          await act(async () => {
            await result.current.sendSnap();
          });
          expect(publishSnap).toHaveBeenCalledTimes(2);
          unmount();
        },
      ),
      { numRuns: 100 },
    );
  });
});
