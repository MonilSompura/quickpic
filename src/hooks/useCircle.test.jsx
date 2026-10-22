import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import fc from 'fast-check';

/**
 * Unit and property-based tests for `useCircle` (task 11.2).
 *
 * The hook is exercised through a tiny probe component that renders its result
 * into `data-*` attributes; every test asserts against those. The service layer
 * is mocked so the tests exercise only the hook's own control flow:
 *  - `subscribeCircles(uid, cb)` — we capture `cb` and drive snapshots by hand,
 *    and return a spy unsubscribe so cleanup can be asserted.
 *  - `createCircle` / `joinCircleByCode` — resolve or reject on demand.
 *
 * Covered behaviour:
 *  - Requirement 15.4: `circle` is the earliest-created circle the user belongs
 *    to, selected by sorting `createdAt` ascending across Timestamp/ISO/number
 *    shapes.
 *  - Requirement 15.5: `needsCircle` prompts create-or-join while the user
 *    belongs to no circle.
 *  - Requirement 15.6: a failed create/join surfaces an error while circle
 *    state is preserved.
 *  - Requirement 10.6: subscription is torn down on unmount / user change.
 */

const subscribeCircles = vi.fn();
const createCircleService = vi.fn();
const joinCircleByCodeService = vi.fn();

vi.mock('../utils/firebaseService', () => ({
  subscribeCircles: (...args) => subscribeCircles(...args),
  createCircle: (...args) => createCircleService(...args),
  joinCircleByCode: (...args) => joinCircleByCodeService(...args),
}));

// Imported after the mock is registered.
const { useCircle } = await import('./useCircle');

/**
 * Probe component: renders the hook result into inspectable attributes and
 * exposes the create/join handlers via a ref-like callback bag.
 */
function Probe({ user, onReady }) {
  const result = useCircle(user);
  if (onReady) {
    onReady(result);
  }
  return (
    <div
      data-testid="probe"
      data-circle-id={result.circle ? result.circle.id : ''}
      data-circles-count={String(result.circles.length)}
      data-loading={String(result.loading)}
      data-needs-circle={String(result.needsCircle)}
      data-creating={String(result.creating)}
      data-joining={String(result.joining)}
      data-error={result.error ? result.error.message : ''}
    />
  );
}

/** Captures the latest hook result across renders. */
function renderHookProbe(user) {
  const ref = { current: null };
  const utils = render(<Probe user={user} onReady={(r) => (ref.current = r)} />);
  const rerenderWith = (nextUser) =>
    utils.rerender(<Probe user={nextUser} onReady={(r) => (ref.current = r)} />);
  return { ...utils, ref, rerenderWith };
}

beforeEach(() => {
  subscribeCircles.mockReset();
  createCircleService.mockReset();
  joinCircleByCodeService.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useCircle — subscription lifecycle', () => {
  it('does not subscribe and settles when there is no user', () => {
    subscribeCircles.mockReturnValue(() => {});
    const { getByTestId } = renderHookProbe(null);

    expect(subscribeCircles).not.toHaveBeenCalled();
    const probe = getByTestId('probe');
    expect(probe.getAttribute('data-loading')).toBe('false');
    // No user means no prompt — the auth layer handles the signed-out view.
    expect(probe.getAttribute('data-needs-circle')).toBe('false');
  });

  it('subscribes with the user uid and starts in the loading state', () => {
    subscribeCircles.mockReturnValue(() => {});
    const { getByTestId } = renderHookProbe({ uid: 'user-1' });

    expect(subscribeCircles).toHaveBeenCalledTimes(1);
    expect(subscribeCircles.mock.calls[0][0]).toBe('user-1');
    expect(getByTestId('probe').getAttribute('data-loading')).toBe('true');
  });

  it('unsubscribes on unmount (Req 10.6)', () => {
    const unsubscribe = vi.fn();
    subscribeCircles.mockReturnValue(unsubscribe);

    const { unmount } = renderHookProbe({ uid: 'user-1' });
    expect(unsubscribe).not.toHaveBeenCalled();

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes and resubscribes when the user changes (Req 10.6)', () => {
    const unsubA = vi.fn();
    const unsubB = vi.fn();
    subscribeCircles.mockReturnValueOnce(unsubA).mockReturnValueOnce(unsubB);

    const { rerenderWith } = renderHookProbe({ uid: 'user-1' });
    expect(subscribeCircles).toHaveBeenCalledTimes(1);

    rerenderWith({ uid: 'user-2' });
    expect(unsubA).toHaveBeenCalledTimes(1);
    expect(subscribeCircles).toHaveBeenCalledTimes(2);
    expect(subscribeCircles.mock.calls[1][0]).toBe('user-2');
    expect(unsubB).not.toHaveBeenCalled();
  });

  it('does not update state after unmount', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });

    const { unmount } = renderHookProbe({ uid: 'user-1' });
    unmount();

    // Delivering a snapshot after unmount must not throw (guarded setState).
    expect(() => act(() => deliver([{ id: 'c1', createdAt: 1 }]))).not.toThrow();
  });
});

describe('useCircle — needsCircle prompt (Req 15.5)', () => {
  it('prompts create-or-join once the load settles with no circles', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });

    const { getByTestId } = renderHookProbe({ uid: 'user-1' });
    // Before the first snapshot: still loading, no prompt yet.
    expect(getByTestId('probe').getAttribute('data-needs-circle')).toBe('false');

    act(() => deliver([]));

    await waitFor(() => {
      const probe = getByTestId('probe');
      expect(probe.getAttribute('data-loading')).toBe('false');
      expect(probe.getAttribute('data-needs-circle')).toBe('true');
    });
  });

  it('does not prompt when the user belongs to a circle', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });

    const { getByTestId } = renderHookProbe({ uid: 'user-1' });
    act(() => deliver([{ id: 'c1', createdAt: 1000 }]));

    await waitFor(() => {
      const probe = getByTestId('probe');
      expect(probe.getAttribute('data-needs-circle')).toBe('false');
      expect(probe.getAttribute('data-circle-id')).toBe('c1');
    });
  });
});

describe('useCircle — earliest-created selection (Req 15.4)', () => {
  it('selects the earliest circle across mixed createdAt shapes', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });

    const { getByTestId } = renderHookProbe({ uid: 'user-1' });
    act(() =>
      deliver([
        { id: 'iso', createdAt: '2023-05-01T00:00:00.000Z' }, // ~1682899200000
        { id: 'ts', createdAt: { toMillis: () => 1000 } }, // earliest
        { id: 'num', createdAt: 1682899200001 },
      ])
    );

    await waitFor(() => {
      expect(getByTestId('probe').getAttribute('data-circle-id')).toBe('ts');
    });
  });
});

describe('useCircle — create/join error handling (Req 15.6)', () => {
  it('captures a create failure and preserves existing circle state', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });
    createCircleService.mockRejectedValue(new Error('code collision'));

    const { getByTestId, ref } = renderHookProbe({ uid: 'user-1' });
    act(() => deliver([{ id: 'existing', createdAt: 1 }]));
    await waitFor(() => expect(getByTestId('probe').getAttribute('data-circle-id')).toBe('existing'));

    let returned;
    await act(async () => {
      returned = await ref.current.createCircle('Our Circle');
    });

    expect(returned).toBeNull();
    const probe = getByTestId('probe');
    expect(probe.getAttribute('data-error')).toBe('code collision');
    expect(probe.getAttribute('data-creating')).toBe('false');
    // State preserved: the existing circle is untouched.
    expect(probe.getAttribute('data-circle-id')).toBe('existing');
  });

  it('captures a join failure and clears it on the next attempt', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });
    joinCircleByCodeService
      .mockRejectedValueOnce(new Error('Invalid invite code.'))
      .mockResolvedValueOnce({ id: 'ABC123' });

    const { getByTestId, ref } = renderHookProbe({ uid: 'user-1' });
    act(() => deliver([]));

    await act(async () => {
      await ref.current.joinCircle('bad');
    });
    expect(getByTestId('probe').getAttribute('data-error')).toBe('Invalid invite code.');

    await act(async () => {
      await ref.current.joinCircle('ABC123');
    });
    // A fresh attempt resets the error before running.
    expect(getByTestId('probe').getAttribute('data-error')).toBe('');
  });

  it('clearError resets the surfaced error', async () => {
    subscribeCircles.mockImplementation((_uid, cb) => {
      cb([]);
      return () => {};
    });
    createCircleService.mockRejectedValue(new Error('boom'));

    const { getByTestId, ref } = renderHookProbe({ uid: 'user-1' });
    await act(async () => {
      await ref.current.createCircle('x');
    });
    expect(getByTestId('probe').getAttribute('data-error')).toBe('boom');

    act(() => ref.current.clearError());
    expect(getByTestId('probe').getAttribute('data-error')).toBe('');
  });

  it('create/join are no-ops without a user', async () => {
    subscribeCircles.mockReturnValue(() => {});
    const { ref } = renderHookProbe(null);

    let createResult;
    let joinResult;
    await act(async () => {
      createResult = await ref.current.createCircle('x');
      joinResult = await ref.current.joinCircle('ABC123');
    });

    expect(createResult).toBeNull();
    expect(joinResult).toBeNull();
    expect(createCircleService).not.toHaveBeenCalled();
    expect(joinCircleByCodeService).not.toHaveBeenCalled();
  });
});

describe('useCircle — property: earliest-created is always selected (Req 15.4)', () => {
  it('selects the circle with the minimum createdAt for any membership list', async () => {
    // A generator over createdAt values in the three supported shapes, paired
    // with the epoch-ms they represent so the test can compute the expected min.
    const createdAtArb = fc
      .integer({ min: 0, max: 4_000_000_000_000 })
      .chain((ms) =>
        fc.constantFrom('ts', 'seconds', 'number', 'iso').map((shape) => {
          switch (shape) {
            case 'ts':
              return { millis: ms, createdAt: { toMillis: () => ms } };
            case 'seconds':
              // Whole-second precision: fold to match createdAtToMillis.
              return { millis: Math.floor(ms / 1000) * 1000, createdAt: { seconds: Math.floor(ms / 1000) } };
            case 'iso': {
              const iso = new Date(ms).toISOString();
              return { millis: Date.parse(iso), createdAt: iso };
            }
            default:
              return { millis: ms, createdAt: ms };
          }
        })
      );

    await fc.assert(
      fc.asyncProperty(
        fc.array(createdAtArb, { minLength: 1, maxLength: 8 }),
        async (entries) => {
          let deliver;
          subscribeCircles.mockImplementation((_uid, cb) => {
            deliver = cb;
            return () => {};
          });

          const circles = entries.map((e, i) => ({ id: `c${i}`, createdAt: e.createdAt }));
          // Expected winner: minimum millis, ties broken by first occurrence
          // (Array.prototype.sort is stable in modern engines, matching the hook).
          let bestIndex = 0;
          for (let i = 1; i < entries.length; i += 1) {
            if (entries[i].millis < entries[bestIndex].millis) {
              bestIndex = i;
            }
          }

          const { getByTestId, unmount } = renderHookProbe({ uid: 'user-1' });
          act(() => deliver(circles));

          await waitFor(() => {
            expect(getByTestId('probe').getAttribute('data-circle-id')).toBe(`c${bestIndex}`);
          });

          unmount();
          subscribeCircles.mockReset();
        }
      ),
      { numRuns: 50 }
    );
  });
});

/**
 * Property 14 (L5) — Bug Condition: circle loading is honest.
 *
 * For any render where `uid != null` and the first circles snapshot for the
 * current subscription of that uid has not arrived, `useCircle` must report
 * `loading = true` and `needsCircle = false`. Every render is recorded, so a
 * transient render between the uid change and the effect is not missed.
 *
 * **Validates: Requirements 1.19, 2.19**
 */
describe('Property 14 (L5) — circle loading is honest', () => {
  /** Records `{ uid, loading, needsCircle }` on every render. */
  function RecordingProbe({ user, renders }) {
    const result = useCircle(user);
    renders.push({
      uid: user ? user.uid : null,
      loading: result.loading,
      needsCircle: result.needsCircle,
    });
    return null;
  }

  /** Captures each subscription's callback and tracks its unsubscribe. */
  function installSubscriptionController() {
    const subs = [];
    subscribeCircles.mockImplementation((uid, cb) => {
      const sub = { uid, cb, active: true };
      subs.push(sub);
      return () => {
        sub.active = false;
      };
    });
    return {
      current: () => {
        const active = subs.filter((s) => s.active);
        return active.length > 0 ? active[active.length - 1] : null;
      },
    };
  }

  it('the first render with a uid reports loading=true and needsCircle=false', () => {
    installSubscriptionController();
    const renders = [];
    const { rerender } = render(<RecordingProbe user={null} renders={renders} />);
    rerender(<RecordingProbe user={{ uid: 'user-1' }} renders={renders} />);
    const firstWithUid = renders.find((r) => r.uid !== null);
    expect(firstWithUid).toEqual({ uid: 'user-1', loading: true, needsCircle: false });
    // No render with a uid may report loading=false before the first snapshot.
    for (const r of renders.filter((x) => x.uid !== null)) {
      expect(r).toEqual({ uid: 'user-1', loading: true, needsCircle: false });
    }
  });

  it('loading === (uid != null && !arrived(uid)) after every render', () => {
    const actionArb = fc.oneof(
      fc.record({ type: fc.constant('setUid'), uid: fc.constantFrom(null, 'a', 'b') }),
      fc.record({ type: fc.constant('deliver'), empty: fc.boolean() })
    );
    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 1, maxLength: 12 }), (actions) => {
        subscribeCircles.mockReset();
        const controller = installSubscriptionController();
        const renders = [];
        let uid = null;
        let arrived = false;
        const { rerender, unmount } = render(<RecordingProbe user={null} renders={renders} />);
        try {
          const check = (fromIndex) => {
            for (const r of renders.slice(fromIndex)) {
              const expectedLoading = r.uid !== null && !arrived;
              expect(r.loading).toBe(expectedLoading);
              if (expectedLoading) {
                expect(r.needsCircle).toBe(false);
              }
            }
          };
          check(0);
          for (const action of actions) {
            const before = renders.length;
            if (action.type === 'setUid') {
              if (action.uid !== uid) {
                uid = action.uid;
                arrived = false; // a uid change starts a fresh subscription
              }
              rerender(<RecordingProbe user={uid ? { uid } : null} renders={renders} />);
            } else {
              const sub = controller.current();
              if (!sub || uid === null) {
                continue;
              }
              arrived = true;
              act(() => sub.cb(action.empty ? [] : [{ id: 'c1', createdAt: 1, memberIds: [uid] }]));
            }
            check(before);
          }
        } finally {
          unmount();
        }
      }),
      { numRuns: 100 }
    );
  });
});

/**
 * Property 18 (preservation) — circle-selection contract.
 *
 * Observed on the unfixed code, asserted only on settled state: once a circles
 * snapshot is delivered, `loading` is false, `circle` is the earliest-created
 * circle (ties keep delivery order) and `needsCircle` is true exactly when the
 * list is empty. Signed out settles to `loading = false`, `needsCircle = false`.
 *
 * **Validates: Requirements 3.14**
 */
describe('Property 18 (preservation) — circle selection and settling', () => {
  it('a settled list selects the earliest-created circle and needsCircle equals "no circles"', async () => {
    const listArb = fc.array(fc.integer({ min: 0, max: 1000 }), { maxLength: 6 });
    await fc.assert(
      fc.asyncProperty(listArb, async (createdAts) => {
        subscribeCircles.mockReset();
        let deliver;
        subscribeCircles.mockImplementation((_uid, cb) => {
          deliver = cb;
          return () => {};
        });
        const circles = createdAts.map((createdAt, i) => ({ id: `c${i}`, createdAt, memberIds: ['user-1'] }));
        let best = -1;
        createdAts.forEach((ms, i) => {
          if (best === -1 || ms < createdAts[best]) {
            best = i;
          }
        });

        const { getByTestId, unmount } = renderHookProbe({ uid: 'user-1' });
        try {
          act(() => deliver(circles));
          await waitFor(() => {
            const probe = getByTestId('probe');
            expect(probe.getAttribute('data-loading')).toBe('false');
            expect(probe.getAttribute('data-circle-id')).toBe(best === -1 ? '' : `c${best}`);
            expect(probe.getAttribute('data-circles-count')).toBe(String(circles.length));
            expect(probe.getAttribute('data-needs-circle')).toBe(String(circles.length === 0));
          });
        } finally {
          unmount();
        }
      }),
      { numRuns: 50 }
    );
  });

  it('signed out settles loading to false with no prompt, including after a sign-out', async () => {
    let deliver;
    subscribeCircles.mockImplementation((_uid, cb) => {
      deliver = cb;
      return () => {};
    });
    const { getByTestId, rerenderWith } = renderHookProbe({ uid: 'user-1' });
    act(() => deliver([{ id: 'c1', createdAt: 1, memberIds: ['user-1'] }]));
    rerenderWith(null);
    await waitFor(() => {
      const probe = getByTestId('probe');
      expect(probe.getAttribute('data-loading')).toBe('false');
      expect(probe.getAttribute('data-needs-circle')).toBe('false');
      expect(probe.getAttribute('data-circle-id')).toBe('');
    });
  });
});
