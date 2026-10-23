import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

/**
 * A reaction tap, end to end on the client: the real hook, the real debounce in
 * `reactionNotify` and the real `notifyPartner`, down to the relay `fetch`. Only
 * Firestore, auth and the network are stubbed.
 */

const RELAY = 'https://relay.example.test';

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'reactor', getIdToken: vi.fn(async () => 'id-token') } },
}));

// Firestore as the SDK behaves online: the write resolves once the server acks it,
// and the listener sees a local echo first, then the server-confirmed value.
vi.mock('../utils/firebaseService', () => {
  const listeners = new Map();
  const state = new Map();
  const emit = (snapId, meta) => {
    const value = state.get(snapId);
    listeners.get(snapId)?.(value ? { reactor: value } : {}, null, meta);
  };
  return {
    resetFakeFirestore: () => state.clear(),
    REACTION_EMOJIS: ['❤️', '🔥', '😍', '😂', '😮', '👍'],
    subscribeSnapReactions: vi.fn((snapId, cb) => {
      listeners.set(snapId, cb);
      emit(snapId, { fromCache: false, hasPendingWrites: false });
      return () => listeners.delete(snapId);
    }),
    setSnapReaction: vi.fn(async (snapId, _circleId, emoji) => {
      state.set(snapId, emoji);
      emit(snapId, { fromCache: false, hasPendingWrites: true });
      await Promise.resolve();
      emit(snapId, { fromCache: false, hasPendingWrites: false });
    }),
    clearSnapReaction: vi.fn(async (snapId) => {
      state.delete(snapId);
      emit(snapId, { fromCache: false, hasPendingWrites: false });
    }),
  };
});

import { resetFakeFirestore } from '../utils/firebaseService';

let useSnapReactions;
let REACTION_QUIET_MS;
let resetReactionNotifyForTests;
const fetchMock = vi.fn();

beforeAll(async () => {
  // `notifyPartner` reads the relay URL when it is first imported.
  vi.stubEnv('VITE_NOTIFY_RELAY_URL', RELAY);
  ({ useSnapReactions } = await import('./useSnapReactions'));
  ({ REACTION_QUIET_MS, resetReactionNotifyForTests } = await import('../utils/reactionNotify'));
});

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ ok: true, sent: 1, failed: 0 }), { status: 200 })
  );
  vi.stubGlobal('fetch', fetchMock);
  resetFakeFirestore();
  resetReactionNotifyForTests();
});

afterEach(() => {
  cleanup();
  resetReactionNotifyForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function relayCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === RELAY);
}

describe('reaction tap reaches the relay', () => {
  it('posts { type: reaction, id: snapId } with a bearer ID token after the quiet period', async () => {
    const { result } = renderHook(() => useSnapReactions('v4eh00Np', 'IPROOG'));

    await act(async () => {
      await result.current.react('❤️');
    });
    expect(relayCalls()).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REACTION_QUIET_MS);
    });

    const calls = relayCalls();
    expect(calls).toHaveLength(1);
    const [, init] = calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer id-token');
    expect(JSON.parse(init.body)).toEqual({ type: 'reaction', id: 'v4eh00Np' });
  });

  it('sends at once with keepalive when the page is hidden during the quiet period', async () => {
    const { result } = renderHook(() => useSnapReactions('v4eh00Np', 'IPROOG'));
    await act(async () => {
      await result.current.react('❤️');
    });

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      // Well short of the quiet period: only the ID-token and fetch promises run.
      await vi.advanceTimersByTimeAsync(10);
    });

    const calls = relayCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][1].keepalive).toBe(true);
    expect(JSON.parse(calls[0][1].body)).toEqual({ type: 'reaction', id: 'v4eh00Np' });

    // Already sent: the quiet timer does not send it a second time.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REACTION_QUIET_MS * 2);
    });
    expect(relayCalls()).toHaveLength(1);
  });
});
