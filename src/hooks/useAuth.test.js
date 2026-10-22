import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useAuth } from './useAuth';

// useAuth is a thin binding over the service layer's subscribeAuthState. Mock
// it so we control exactly when the auth callback fires and can assert the
// subscribe/unsubscribe lifecycle without a live Firebase project.
vi.mock('../utils/firebaseService', () => ({
  subscribeAuthState: vi.fn(),
}));

import { subscribeAuthState } from '../utils/firebaseService';

/**
 * Wires the mock so the test can drive the auth callback manually and inspect
 * whether the returned unsubscribe was invoked.
 */
function primeSubscription() {
  const unsubscribe = vi.fn();
  let emit;
  subscribeAuthState.mockImplementation((callback) => {
    emit = callback;
    return unsubscribe;
  });
  return {
    unsubscribe,
    emit: (user) => act(() => emit(user)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('useAuth', () => {
  it('starts loading with no user', () => {
    primeSubscription();
    const { result } = renderHook(() => useAuth());

    expect(result.current.loading).toBe(true);
    expect(result.current.user).toBeNull();
  });

  it('subscribes via subscribeAuthState on mount', () => {
    primeSubscription();
    renderHook(() => useAuth());

    expect(subscribeAuthState).toHaveBeenCalledTimes(1);
    expect(typeof subscribeAuthState.mock.calls[0][0]).toBe('function');
  });

  it('sets user and clears loading on the first auth callback', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useAuth());

    const user = { uid: 'abc123', id: 'abc123', name: 'Ada', email: 'ada@example.com', avatar: 'x' };
    sub.emit(user);

    expect(result.current.user).toEqual(user);
    expect(result.current.loading).toBe(false);
  });

  it('clears loading and keeps a null user when signed out', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useAuth());

    sub.emit(null);

    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('reflects a later sign-out after a sign-in', () => {
    const sub = primeSubscription();
    const { result } = renderHook(() => useAuth());

    sub.emit({ uid: 'abc123' });
    expect(result.current.user).toEqual({ uid: 'abc123' });

    sub.emit(null);
    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('calls the returned unsubscribe on unmount', () => {
    const sub = primeSubscription();
    const { unmount } = renderHook(() => useAuth());

    expect(sub.unsubscribe).not.toHaveBeenCalled();
    unmount();
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('does not update state after unmount', () => {
    const sub = primeSubscription();
    const { result, unmount } = renderHook(() => useAuth());

    unmount();
    // A late callback after unmount must be ignored (no post-unmount setState).
    sub.emit({ uid: 'late' });

    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(true);
  });
});
