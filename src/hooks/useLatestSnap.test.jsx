import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useLatestSnap } from './useLatestSnap';

/**
 * Unit tests for `useLatestSnap` (task 11.3).
 *
 * The hook is a thin binding over the service layer's `subscribeLatestSnap`,
 * which invokes its callback as `(snap, error)` and returns an unsubscribe.
 * The service is mocked so the tests drive the callback by hand and assert the
 * subscribe/unsubscribe lifecycle without a live Firebase project.
 *
 * Covered behaviour:
 *  - Req 4.2/4.7: a delivered snap is exposed on `snap`.
 *  - Req 4.3: the returned unsubscribe runs on unmount and on circleId change,
 *    and no callback after cleanup updates state.
 *  - Req 4.8: a listener error is surfaced while the last snap is retained.
 *  - Req 1.6: the hook does no manual reconnect — it just stays subscribed.
 *  - Req 10.6: a falsy circleId means no subscription and empty state.
 */
vi.mock('../utils/firebaseService', () => ({
  subscribeLatestSnap: vi.fn(),
}));


import { subscribeLatestSnap } from '../utils/firebaseService';

/**
 * Wires the mock so a test can drive the data/error callback manually and
 * inspect whether the returned unsubscribe was invoked.
 */
function primeSubscription() {
  const unsubscribe = vi.fn();
  let emit;
  subscribeLatestSnap.mockImplementation((_circleId, callback) => {
    emit = callback;
    return unsubscribe;
  });
  return {
    unsubscribe,
    emit: (snap, error) => act(() => emit(snap, error)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('useLatestSnap', () => {
  it('starts with a null snap and no error', () => {
    primeSubscription();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    expect(result.current.snap).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('subscribes via subscribeLatestSnap with the circleId', () => {
    primeSubscription();
    renderHook(() => useLatestSnap('circle-1'));

    expect(subscribeLatestSnap).toHaveBeenCalledTimes(1);
    expect(subscribeLatestSnap.mock.calls[0][0]).toBe('circle-1');
    expect(typeof subscribeLatestSnap.mock.calls[0][1]).toBe('function');
  });

  it('does not subscribe when circleId is falsy (Req 10.6)', () => {
    primeSubscription();
    const { result } = renderHook(() => useLatestSnap(null));

    expect(subscribeLatestSnap).not.toHaveBeenCalled();
    expect(result.current.snap).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('exposes a delivered snap (Req 4.2)', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    const snap = { id: 'snap-1', circleId: 'circle-1', imageUrl: 'thumb' };
    sub.emit(snap, null);

    expect(result.current.snap).toEqual(snap);
    expect(result.current.error).toBeNull();
  });

  it('surfaces a listener error while retaining the last snap (Req 4.8)', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    const snap = { id: 'snap-1', circleId: 'circle-1' };
    sub.emit(snap, null);
    expect(result.current.snap).toEqual(snap);

    const error = new Error('permission-denied');
    sub.emit(snap, error);

    // Error is surfaced, last snap retained (not cleared).
    expect(result.current.error).toBe(error);
    expect(result.current.snap).toEqual(snap);
  });

  it('clears a prior error once a fresh snap arrives', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    sub.emit({ id: 'snap-1' }, null);
    sub.emit({ id: 'snap-1' }, new Error('boom'));
    expect(result.current.error).toBeTruthy();

    sub.emit({ id: 'snap-2' }, null);
    expect(result.current.error).toBeNull();
    expect(result.current.snap).toEqual({ id: 'snap-2' });
  });

  it('calls the returned unsubscribe on unmount (Req 4.3)', () => {
    const sub = primeSubscription();
    const { unmount } = renderHook(() => useLatestSnap('circle-1'));

    expect(sub.unsubscribe).not.toHaveBeenCalled();
    unmount();
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes and resubscribes when circleId changes (Req 4.3)', () => {
    const unsubA = vi.fn();
    const unsubB = vi.fn();
    subscribeLatestSnap.mockReturnValueOnce(unsubA).mockReturnValueOnce(unsubB);

    const { rerender } = renderHook(({ circleId }) => useLatestSnap(circleId), {
      initialProps: { circleId: 'circle-1' },
    });
    expect(subscribeLatestSnap).toHaveBeenCalledTimes(1);

    rerender({ circleId: 'circle-2' });
    expect(unsubA).toHaveBeenCalledTimes(1);
    expect(subscribeLatestSnap).toHaveBeenCalledTimes(2);
    expect(subscribeLatestSnap.mock.calls[1][0]).toBe('circle-2');
    expect(unsubB).not.toHaveBeenCalled();
  });

  it('resets snap/error when circleId changes so no stale snap is shown', () => {
    const sub = primeSubscription();
    const { result, rerender } = renderHook(({ circleId }) => useLatestSnap(circleId), {
      initialProps: { circleId: 'circle-1' },
    });

    sub.emit({ id: 'snap-1', circleId: 'circle-1' }, null);
    expect(result.current.snap).toEqual({ id: 'snap-1', circleId: 'circle-1' });

    rerender({ circleId: 'circle-2' });
    expect(result.current.snap).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('does not update state after unmount (Req 4.3)', () => {
    const sub = primeSubscription();
    const { result, unmount } = renderHook(() => useLatestSnap('circle-1'));

    unmount();
    // A late callback after unmount must be ignored (no post-unmount setState).
    sub.emit({ id: 'late' }, null);

    expect(result.current.snap).toBeNull();
  });
});


describe('useLatestSnap fromServer', () => {
  function primeWithMeta() {
    let emit;
    subscribeLatestSnap.mockImplementation((_circleId, callback) => {
      emit = callback;
      return vi.fn();
    });
    return (snap, error, meta) => act(() => emit(snap, error, meta));
  }

  it('starts false and follows each delivery', () => {
    const emit = primeWithMeta();
    const { result } = renderHook(() => useLatestSnap('circle-1', 'partner'));
    expect(result.current.fromServer).toBe(false);

    emit({ id: 'snap-1' }, null, { fromServer: false });
    expect(result.current.fromServer).toBe(false);

    emit({ id: 'snap-1' }, null, { fromServer: true });
    expect(result.current.fromServer).toBe(true);

    emit(null, null, { fromServer: true });
    expect(result.current).toMatchObject({ snap: null, fromServer: true });
  });

  it('treats a delivery without metadata as not server-confirmed', () => {
    const emit = primeWithMeta();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    emit(null, null);
    expect(result.current.fromServer).toBe(false);
  });

  it('keeps fromServer unchanged on a listener error', () => {
    const emit = primeWithMeta();
    const { result } = renderHook(() => useLatestSnap('circle-1'));

    emit({ id: 'snap-1' }, null, { fromServer: true });
    emit({ id: 'snap-1' }, new Error('boom'));
    expect(result.current.fromServer).toBe(true);
  });

  it('keeps the snap object when id and createdAt are unchanged', () => {
    const emit = primeWithMeta();
    const { result } = renderHook(() => useLatestSnap('circle-1', 'partner'));

    emit({ id: 'snap-1', createdAt: '2024-01-01T00:00:00.000Z' }, null, { fromServer: false, fromCache: true });
    const first = result.current.snap;
    emit({ id: 'snap-1', createdAt: '2024-01-01T00:00:00.000Z' }, null, { fromServer: true, fromCache: false });
    expect(result.current.snap).toBe(first);
    expect(result.current).toMatchObject({ fromServer: true, fromCache: false });

    emit({ id: 'snap-1', createdAt: '2024-01-01T00:00:01.000Z' }, null, { fromServer: true });
    expect(result.current.snap).not.toBe(first);
  });

  it('fromCache follows the latest delivery and is false before it and without a partner', () => {
    const emit = primeWithMeta();
    const { result, rerender } = renderHook(({ partner }) => useLatestSnap('circle-1', partner), {
      initialProps: { partner: 'partner' },
    });
    expect(result.current.fromCache).toBe(false);

    emit({ id: 'snap-1' }, null, { fromServer: false, fromCache: true });
    expect(result.current.fromCache).toBe(true);

    rerender({ partner: null });
    expect(result.current.fromCache).toBe(false);
  });

  it('resets to false when the circle or the sender changes', () => {
    const emit = primeWithMeta();
    const { result, rerender } = renderHook(
      ({ circleId, partner }) => useLatestSnap(circleId, partner),
      { initialProps: { circleId: 'circle-1', partner: 'partner-a' } }
    );

    emit(null, null, { fromServer: true });
    expect(result.current.fromServer).toBe(true);
    rerender({ circleId: 'circle-1', partner: 'partner-b' });
    expect(result.current.fromServer).toBe(false);

    emit(null, null, { fromServer: true });
    rerender({ circleId: 'circle-2', partner: 'partner-b' });
    expect(result.current.fromServer).toBe(false);

    emit(null, null, { fromServer: true });
    rerender({ circleId: null, partner: 'partner-b' });
    expect(result.current.fromServer).toBe(false);
  });
});

/**
 * Partner filtering.
 *
 * Your home screen widget shows your PARTNER's latest photo, never your own — a
 * selfie you just sent is not news to you. The hook passes the partner's uid down
 * as `options.fromSenderId`, and the service turns that into an equality filter.
 *
 * The `null` case matters most: until someone joins the circle there is no partner,
 * and the hook must watch NOTHING rather than falling back to the unfiltered query,
 * which would put your own snap on your own widget — exactly the bug this fixes.
 */
describe('useLatestSnap partner filtering', () => {
  it('passes the partner uid through as fromSenderId', () => {
    primeSubscription();

    renderHook(() => useLatestSnap('circle-1', 'partner-uid'));

    expect(subscribeLatestSnap).toHaveBeenCalledTimes(1);
    const [circleId, , options] = subscribeLatestSnap.mock.calls[0];
    expect(circleId).toBe('circle-1');
    expect(options).toEqual({ fromSenderId: 'partner-uid' });
  });

  it('does not subscribe at all when there is no partner yet', () => {
    primeSubscription();

    const { result } = renderHook(() => useLatestSnap('circle-1', null));

    expect(subscribeLatestSnap).not.toHaveBeenCalled();
    expect(result.current.snap).toBeNull();
  });

  it('watches the whole circle when no sender is specified', () => {
    primeSubscription();

    renderHook(() => useLatestSnap('circle-1'));

    expect(subscribeLatestSnap).toHaveBeenCalledTimes(1);
    expect(subscribeLatestSnap.mock.calls[0][2]).toBeUndefined();
  });

  it('re-subscribes when the partner changes', () => {
    const { unsubscribe } = primeSubscription();

    const { rerender } = renderHook(({ partner }) => useLatestSnap('circle-1', partner), {
      initialProps: { partner: 'partner-a' },
    });
    expect(subscribeLatestSnap).toHaveBeenCalledTimes(1);

    rerender({ partner: 'partner-b' });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribeLatestSnap).toHaveBeenCalledTimes(2);
    expect(subscribeLatestSnap.mock.calls[1][2]).toEqual({ fromSenderId: 'partner-b' });
  });
});
