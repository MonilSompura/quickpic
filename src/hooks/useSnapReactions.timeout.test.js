import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

/**
 * A reaction write that times out is still held by the SDK and syncs later. Its
 * partner push waits until the listener shows the chosen value confirmed by the
 * server, then goes out once.
 */

vi.mock('../firebase', () => ({ auth: { currentUser: { uid: 'me' } } }));

const fs = vi.hoisted(() => ({ listener: null }));

vi.mock('../utils/firebaseService', () => ({
  subscribeSnapReactions: vi.fn((_snapId, cb) => {
    fs.listener = cb;
    cb({}, null, { fromCache: false, hasPendingWrites: false });
    return () => {
      fs.listener = null;
    };
  }),
  setSnapReaction: vi.fn(),
  clearSnapReaction: vi.fn(async () => {}),
}));

vi.mock('../utils/notifyPartner', () => ({ notifyEvent: vi.fn(async () => ({ notified: true })) }));

import { setSnapReaction } from '../utils/firebaseService';
import { notifyEvent } from '../utils/notifyPartner';
import { useSnapReactions } from './useSnapReactions';
import { REACTION_QUIET_MS, resetReactionNotifyForTests } from '../utils/reactionNotify';

const timedOut = () => new Error('Saving your reaction timed out.');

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

async function emit(reactions, meta) {
  await act(async () => {
    fs.listener?.(reactions, null, meta);
  });
}

async function advance(ms) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

describe('useSnapReactions — timed-out writes', () => {
  it('pushes once the server confirms the chosen value', async () => {
    setSnapReaction.mockRejectedValueOnce(timedOut());
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1', { onToast: vi.fn() }));

    await act(async () => {
      await result.current.react('❤️');
    });
    // Local echo only: not yet confirmed.
    await emit({ me: '❤️' }, { fromCache: true, hasPendingWrites: true });
    await advance(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();

    // The SDK syncs the held write.
    await emit({ me: '❤️' }, { fromCache: false, hasPendingWrites: false });
    await advance(REACTION_QUIET_MS);

    expect(notifyEvent).toHaveBeenCalledTimes(1);
    expect(notifyEvent).toHaveBeenCalledWith('reaction', 'snap-1');
  });

  it('sends nothing when the server never shows the chosen value', async () => {
    setSnapReaction.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' }));
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1', { onToast: vi.fn() }));

    await act(async () => {
      await result.current.react('🔥');
    });
    await emit({ me: '😂' }, { fromCache: false, hasPendingWrites: false });
    await advance(REACTION_QUIET_MS * 2);

    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('pushes when confirmation arrived before the timeout rejected', async () => {
    let reject;
    setSnapReaction.mockImplementationOnce(
      () =>
        new Promise((_resolve, r) => {
          reject = r;
        })
    );
    const { result } = renderHook(() => useSnapReactions('snap-1', 'circle-1', { onToast: vi.fn() }));

    let tap;
    await act(async () => {
      tap = result.current.react('❤️');
    });
    await emit({ me: '❤️' }, { fromCache: false, hasPendingWrites: false });
    await act(async () => {
      reject(timedOut());
      await tap;
    });
    await advance(REACTION_QUIET_MS);

    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });
});
