import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import fc from 'fast-check';

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
}));

vi.mock('../utils/firebaseService', () => ({
  subscribeSnapReactions: vi.fn(),
  setSnapReaction: vi.fn(),
  clearSnapReaction: vi.fn(),
}));

import {
  subscribeSnapReactions,
  setSnapReaction,
  clearSnapReaction,
} from '../utils/firebaseService';
import { useSnapReactions, isDefinitiveFailure } from './useSnapReactions';

const ME = 'me';
const PARTNER = 'partner';
const FAILED_TOAST = 'Could not save your reaction. Please try again.';
const WILL_SYNC_TOAST = "Saved — will sync when you're back online";
const DEFINITIVE_CODES = ['permission-denied', 'not-found', 'invalid-argument'];

const failure = (outcome) =>
  outcome === 'timeout'
    ? new Error('Request timed out')
    : Object.assign(new Error(outcome), { code: outcome });

/**
 * A Firestore-like fake: a committed value for the caller plus an ordered list of
 * pending local writes. The listener sees the newest pending write layered over the
 * committed value (local echo). A resolve commits that write and every earlier one;
 * a definitive reject drops that write's echo; a timeout / `unavailable` leaves it
 * pending, as the SDK does.
 */
function createFakeServer({ mine, partner }) {
  const listeners = new Map();
  let committed = mine;
  const pendingWrites = [];
  const writes = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let nextId = 0;

  const view = () =>
    pendingWrites.length ? pendingWrites[pendingWrites.length - 1].value : committed;

  const snapshot = () => {
    const map = {};
    if (partner) map[PARTNER] = partner;
    const own = view();
    if (own) map[ME] = own;
    return map;
  };

  const emit = (snapId) => listeners.get(snapId)?.(snapshot(), null);

  const startWrite = (snapId, value) => {
    const entry = { id: nextId++, snapId, value, settled: false };
    pendingWrites.push(entry);
    writes.push(entry);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    emit(snapId); // local echo before the server acknowledges
    return new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
  };

  const removePending = (entry) => {
    const i = pendingWrites.indexOf(entry);
    if (i >= 0) pendingWrites.splice(i, 1);
  };

  return {
    install() {
      subscribeSnapReactions.mockImplementation((snapId, cb) => {
        listeners.set(snapId, cb);
        cb(snapshot(), null);
        return () => {
          if (listeners.get(snapId) === cb) listeners.delete(snapId);
        };
      });
      setSnapReaction.mockImplementation((snapId, _circleId, emoji) => startWrite(snapId, emoji));
      clearSnapReaction.mockImplementation((snapId) => startWrite(snapId, null));
    },
    current: () => writes.find((w) => !w.settled),
    settle(entry, outcome) {
      entry.settled = true;
      entry.outcome = outcome;
      inFlight -= 1;
      if (outcome === 'resolve') {
        // The SDK sends its mutation queue in order, so an acknowledged write means
        // every earlier still-pending write (e.g. one whose caller timed out) has
        // already committed ahead of it.
        for (let i = pendingWrites.length - 1; i >= 0; i -= 1) {
          if (pendingWrites[i].id <= entry.id) pendingWrites.splice(i, 1);
        }
        committed = entry.value;
        emit(entry.snapId);
        entry.resolve();
      } else if (DEFINITIVE_CODES.includes(outcome)) {
        removePending(entry);
        emit(entry.snapId); // Firestore reverts its local echo
        entry.reject(failure(outcome));
      } else {
        entry.reject(failure(outcome)); // echo stays pending in the SDK
      }
    },
    view,
    writes,
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

const emojiArb = fc.constantFrom('❤️', '😂', '🔥');
const outcomeArb = fc.constantFrom('resolve', ...DEFINITIVE_CODES, 'unavailable', 'timeout');
const actionArb = fc.oneof(
  fc.record({ type: fc.constant('tap'), emoji: emojiArb }),
  fc.record({ type: fc.constant('settle'), outcome: outcomeArb })
);

describe('useSnapReactions', () => {
  it('Feature: snapit-perf-ux-polish, Property 9: Optimistic reaction settles to the server outcome', async () => {
    /** **Validates: Requirements 10.3, 10.4, 10.7** */
    await fc.assert(
      fc.asyncProperty(
        fc.option(emojiArb, { nil: null }),
        fc.option(emojiArb, { nil: null }),
        fc.array(actionArb, { minLength: 1, maxLength: 14 }),
        fc.array(outcomeArb, { minLength: 4, maxLength: 4 }),
        async (mine, partner, actions, tailOutcomes) => {
          vi.clearAllMocks();
          const server = createFakeServer({ mine, partner });
          server.install();
          const onToast = vi.fn();
          const { result, unmount } = renderHook(() =>
            useSnapReactions('snap-1', 'circle-1', { onToast })
          );

          const expectedToasts = [];
          let lastTap; // toggled value after the latest tap
          let definitiveAfterLastTap = false;

          const settle = async (outcome) => {
            const entry = server.current();
            if (!entry) return;
            if (DEFINITIVE_CODES.includes(outcome)) {
              expectedToasts.push(FAILED_TOAST);
              definitiveAfterLastTap = true;
            } else if (outcome !== 'resolve') {
              expectedToasts.push(WILL_SYNC_TOAST);
            }
            await act(async () => {
              server.settle(entry, outcome);
            });
          };

          try {
            for (const action of actions) {
              if (action.type === 'tap') {
                const before = result.current.myReaction;
                const toggled = before === action.emoji ? null : action.emoji;
                await act(async () => {
                  result.current.react(action.emoji);
                });
                expect(result.current.myReaction).toBe(toggled);
                lastTap = toggled;
                definitiveAfterLastTap = false;
              } else {
                await settle(action.outcome);
              }
              expect(server.maxInFlight).toBeLessThanOrEqual(1);
            }

            // Drain: settle whatever is in flight (and anything it dequeues).
            for (let i = 0; server.current(); i += 1) {
              await settle(tailOutcomes[i] ?? 'resolve');
              expect(server.maxInFlight).toBeLessThanOrEqual(1);
            }

            expect(result.current.pending).toBe(false);
            // The display settles to what the SDK shows: committed value plus surviving echoes.
            expect(result.current.myReaction).toBe(server.view());
            if (lastTap !== undefined && !definitiveAfterLastTap) {
              // Latest choice wins: it was the last write issued and it is displayed.
              expect(server.writes[server.writes.length - 1].value).toBe(lastTap);
              expect(result.current.myReaction).toBe(lastTap);
            }
            if (partner) {
              expect(result.current.partnerReactions).toEqual([partner]);
            }
            expect(onToast.mock.calls.map((c) => c[0])).toEqual(expectedToasts);
          } finally {
            unmount();
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('ignores a write result that arrives after the snapId changes', async () => {
    const server = createFakeServer({ mine: null, partner: null });
    server.install();
    const onToast = vi.fn();
    const { result, rerender } = renderHook(
      ({ snapId }) => useSnapReactions(snapId, 'circle-1', { onToast }),
      { initialProps: { snapId: 'snap-1' } }
    );

    await act(async () => {
      result.current.react('🔥');
    });
    const stale = server.current();
    expect(stale.snapId).toBe('snap-1');

    rerender({ snapId: 'snap-2' });
    await act(async () => {
      server.settle(stale, 'permission-denied');
    });

    expect(onToast).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.pending).toBe(false);
    expect(server.writes).toHaveLength(1);
  });

  it('ignores a write result that arrives after unmount', async () => {
    const server = createFakeServer({ mine: null, partner: null });
    server.install();
    const onToast = vi.fn();
    const { result, unmount } = renderHook(() =>
      useSnapReactions('snap-1', 'circle-1', { onToast })
    );

    await act(async () => {
      result.current.react('🔥');
    });
    const entry = server.current();
    unmount();
    await act(async () => {
      server.settle(entry, 'timeout');
    });

    expect(onToast).not.toHaveBeenCalled();
  });

  describe('isDefinitiveFailure', () => {
    it.each(DEFINITIVE_CODES)('treats %s as definitive', (code) => {
      expect(isDefinitiveFailure({ code })).toBe(true);
    });

    it.each([
      ['unavailable', { code: 'unavailable' }],
      ['deadline-exceeded', { code: 'deadline-exceeded' }],
      ['a code-less timeout', new Error('Request timed out')],
      ['null', null],
      ['undefined', undefined],
    ])('treats %s as non-definitive', (_label, err) => {
      expect(isDefinitiveFailure(err)).toBe(false);
    });
  });
});
