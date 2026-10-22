import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

/**
 * The partner push for reactions, driven through the real hook: one push per burst
 * of taps on a snap, for the final emoji, only after the writes succeeded and the snap
 * has been quiet for ~3 s — and none when the burst ends cleared.
 */

vi.mock('../firebase', () => ({ auth: { currentUser: { uid: 'me' } } }));

// A minimal Firestore stand-in: writes land immediately and the listener echoes them,
// so toggling sees the value it just wrote.
vi.mock('../utils/firebaseService', () => {
  const listeners = new Map();
  const state = new Map();
  const emit = (snapId) => {
    const value = state.get(snapId);
    listeners.get(snapId)?.(value ? { me: value } : {}, null);
  };
  return {
    subscribeSnapReactions: vi.fn((snapId, cb) => {
      listeners.set(snapId, cb);
      emit(snapId);
      return () => listeners.delete(snapId);
    }),
    setSnapReaction: vi.fn(async (snapId, _circleId, emoji) => {
      state.set(snapId, emoji);
      emit(snapId);
    }),
    clearSnapReaction: vi.fn(async (snapId) => {
      state.delete(snapId);
      emit(snapId);
    }),
  };
});

vi.mock('../utils/notifyPartner', () => ({ notifyEvent: vi.fn(async () => ({ notified: true })) }));

import { setSnapReaction, clearSnapReaction } from '../utils/firebaseService';
import { notifyEvent } from '../utils/notifyPartner';
import { useSnapReactions } from './useSnapReactions';
import { REACTION_QUIET_MS, resetReactionNotifyForTests } from '../utils/reactionNotify';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetReactionNotifyForTests();
});

afterEach(() => {
  cleanup();
  resetReactionNotifyForTests();
  vi.useRealTimers();
});

/** Taps `emoji` and lets the (immediately resolving) write settle. */
async function tap(result, emoji) {
  await act(async () => {
    await result.current.react(emoji);
  });
}

async function advance(ms) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

describe('useSnapReactions partner push', () => {
  it('sends one push, for the final emoji, after rapid toggling goes quiet', async () => {
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1'));

    await tap(result, '❤️');
    await advance(500);
    await tap(result, '🔥');
    await advance(500);
    await tap(result, '😂');

    await advance(REACTION_QUIET_MS - 1);
    expect(notifyEvent).not.toHaveBeenCalled();

    await advance(1);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
    expect(notifyEvent).toHaveBeenCalledWith('reaction', 'snap-1');
    expect(setSnapReaction).toHaveBeenLastCalledWith('snap-1', 'circle-1', '😂');
  });

  it('sends nothing when the burst ends cleared', async () => {
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1'));

    await tap(result, '❤️');
    await advance(1000);
    await tap(result, '❤️'); // toggles off

    expect(clearSnapReaction).toHaveBeenCalledWith('snap-1');
    await advance(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('sends nothing when the write fails', async () => {
    setSnapReaction.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1', { onToast: vi.fn() }));

    await tap(result, '❤️');
    await advance(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('sends a separate push per snap', async () => {
    const { result, rerender } = renderHook(({ id }) => useSnapReactions(id, 'circle-1'), {
      initialProps: { id: 'snap-1' },
    });
    await tap(result, '❤️');
    rerender({ id: 'snap-2' });
    await tap(result, '🔥');

    await advance(REACTION_QUIET_MS);
    expect(notifyEvent.mock.calls).toEqual([
      ['reaction', 'snap-1'],
      ['reaction', 'snap-2'],
    ]);
  });

  it('keeps react stable across renders', async () => {
    const { result, rerender } = renderHook(() => useSnapReactions('snap-1', 'circle-1'));
    const first = result.current.react;
    await tap(result, '❤️');
    rerender();
    expect(result.current.react).toBe(first);
  });
});
