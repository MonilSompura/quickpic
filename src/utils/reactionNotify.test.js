import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./notifyPartner', () => ({ notifyEvent: vi.fn(async () => ({ notified: true })) }));

import { notifyEvent } from './notifyPartner';
import {
  REACTION_QUIET_MS,
  holdReactionNotify,
  recordReactionWrite,
  releaseReactionNotify,
  resetReactionNotifyForTests,
  awaitReactionFromServer,
  confirmReactionFromServer,
} from './reactionNotify';

/** The debounce on its own, including the hold/release paths the hook relies on. */

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetReactionNotifyForTests();
});

afterEach(() => {
  resetReactionNotifyForTests();
  vi.useRealTimers();
});

describe('reactionNotify', () => {
  it('sends the final emoji once after the quiet period', () => {
    recordReactionWrite('s1', '❤️', true);
    vi.advanceTimersByTime(1000);
    recordReactionWrite('s1', '🔥', true);
    vi.advanceTimersByTime(REACTION_QUIET_MS - 1);
    expect(notifyEvent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
    expect(notifyEvent).toHaveBeenCalledWith('reaction', 's1');
  });

  it('sends nothing when the final state is cleared', () => {
    recordReactionWrite('s1', '❤️', true);
    recordReactionWrite('s1', null, true);
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('a tap holds the push until the write settles', () => {
    recordReactionWrite('s1', '❤️', true);
    vi.advanceTimersByTime(REACTION_QUIET_MS - 10);
    holdReactionNotify('s1');
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
    recordReactionWrite('s1', '🔥', true);
    vi.advanceTimersByTime(REACTION_QUIET_MS);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });

  it('does not arm while a queued write is still to come', () => {
    recordReactionWrite('s1', '❤️', false);
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('release re-arms the last success after a failed follow-up', () => {
    recordReactionWrite('s1', '❤️', true);
    holdReactionNotify('s1');
    releaseReactionNotify('s1');
    vi.advanceTimersByTime(REACTION_QUIET_MS);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });

  it('release with no recorded success sends nothing', () => {
    releaseReactionNotify('s1');
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();
  });
});

describe('reactionNotify — page hidden', () => {
  const setVisibility = (state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  };
  afterEach(() => {
    delete document.visibilityState;
  });

  it('flushes an armed push with keepalive when the page goes hidden', () => {
    recordReactionWrite('s1', '❤', true);
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(notifyEvent).toHaveBeenCalledTimes(1);
    expect(notifyEvent).toHaveBeenCalledWith('reaction', 's1', { keepalive: true });
    // Sent once: the debounce timer is gone.
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });

  it('flushes on pagehide', () => {
    recordReactionWrite('s1', '🔥', true);
    window.dispatchEvent(new Event('pagehide'));
    expect(notifyEvent).toHaveBeenCalledWith('reaction', 's1', { keepalive: true });
  });

  it('does not flush when visible, held, cleared, or awaiting the server', () => {
    recordReactionWrite('s1', '❤', true);
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(notifyEvent).not.toHaveBeenCalled();

    holdReactionNotify('s1');
    recordReactionWrite('s2', null, true);
    awaitReactionFromServer('s3', '😂');
    window.dispatchEvent(new Event('pagehide'));
    expect(notifyEvent).not.toHaveBeenCalled();
  });
});

describe('reactionNotify — awaiting the server', () => {
  it('arms once the server confirms the awaited value', () => {
    awaitReactionFromServer('s1', '❤');
    releaseReactionNotify('s1');
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();

    confirmReactionFromServer('s1', '😂');
    vi.advanceTimersByTime(REACTION_QUIET_MS * 2);
    expect(notifyEvent).not.toHaveBeenCalled();

    confirmReactionFromServer('s1', '❤');
    vi.advanceTimersByTime(REACTION_QUIET_MS);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });

  it('a later successful write replaces the awaited one', () => {
    awaitReactionFromServer('s1', '❤');
    recordReactionWrite('s1', '🔥', true);
    confirmReactionFromServer('s1', '❤');
    vi.advanceTimersByTime(REACTION_QUIET_MS);
    expect(notifyEvent).toHaveBeenCalledTimes(1);
  });
});
