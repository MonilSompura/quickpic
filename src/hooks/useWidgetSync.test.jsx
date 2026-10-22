import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useWidgetSync } from './useWidgetSync';

/**
 * Unit tests for the foreground widget-cache backstop (Requirement 16.6).
 *
 * These moved here from `useLatestSnap.test.jsx` along with the behaviour itself.
 * The widget cache needs the snap AND its reactions, and the reactions can only be
 * fetched once the snap's id is known — so keeping the sync inside `useLatestSnap`
 * made the hook that produces the snap depend on data derived from it. Splitting it
 * out made the flow linear:
 *
 *   useLatestSnap -> snap -> useSnapReactions -> reactions -> useWidgetSync
 *
 * `syncWidgetCache` is mocked, so these assert only that the hook drives it on the
 * right events with the right arguments.
 */
vi.mock('../utils/widgetCache', () => ({
  syncWidgetCache: vi.fn().mockResolvedValue({ synced: true }),
  clearWidgetCache: vi.fn().mockResolvedValue({ cleared: true }),
}));
import { clearWidgetCache, syncWidgetCache } from '../utils/widgetCache';

const NOT_SERVER = { replaceNewer: false };

const SNAP = { id: 'snap-1', circleId: 'circle-1', imageUrl: 'thumb' };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('useWidgetSync', () => {
  it('syncs on mount with the snap and its reactions', () => {
    renderHook(() => useWidgetSync(SNAP, '❤️'));
    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '❤️', NOT_SERVER);
  });

  it('defaults the reaction summary to an empty string', () => {
    renderHook(() => useWidgetSync(SNAP));
    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '', NOT_SERVER);
  });

  it('re-syncs when the snap changes', () => {
    const { rerender } = renderHook(({ snap }) => useWidgetSync(snap, ''), {
      initialProps: { snap: SNAP },
    });
    syncWidgetCache.mockClear();

    const next = { ...SNAP, id: 'snap-2' };
    rerender({ snap: next });

    expect(syncWidgetCache).toHaveBeenCalledWith(next, '', NOT_SERVER);
  });

  it('re-syncs when only the reactions change', () => {
    // The point of threading reactions through: a reaction on an already-synced
    // snap still has to reach the widget.
    const { rerender } = renderHook(({ reactions }) => useWidgetSync(SNAP, reactions), {
      initialProps: { reactions: '' },
    });
    syncWidgetCache.mockClear();

    rerender({ reactions: '🔥' });

    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '🔥', NOT_SERVER);
  });

  it('syncs the current snap when the app returns to the foreground', () => {
    renderHook(() => useWidgetSync(SNAP, '❤️'));
    syncWidgetCache.mockClear();

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '❤️', NOT_SERVER);
  });

  it('syncs on window focus', () => {
    renderHook(() => useWidgetSync(SNAP, '❤️'));
    syncWidgetCache.mockClear();

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '❤️', NOT_SERVER);
  });

  it('reads the CURRENT snap on a foreground event, not the one from mount', () => {
    const { rerender } = renderHook(({ snap }) => useWidgetSync(snap, ''), {
      initialProps: { snap: SNAP },
    });

    const next = { ...SNAP, id: 'snap-2' };
    rerender({ snap: next });
    syncWidgetCache.mockClear();

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(syncWidgetCache).toHaveBeenCalledWith(next, '', NOT_SERVER);
  });

  it('does not sync when there is no snap', () => {
    renderHook(() => useWidgetSync(null, ''));
    // The mount foreground pass still fires, but with a null snap — which
    // `syncWidgetCache` reports as 'no-snap' rather than writing anything.
    expect(syncWidgetCache).toHaveBeenCalledWith(null, '', NOT_SERVER);
  });

  it('stops syncing on foreground events after unmount', () => {
    const { unmount } = renderHook(() => useWidgetSync(SNAP, ''));
    unmount();
    syncWidgetCache.mockClear();

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });

    expect(syncWidgetCache).not.toHaveBeenCalled();
  });
});

describe('useWidgetSync server-confirmed snaps', () => {
  it('forwards fromServer as replaceNewer on change and on foreground', () => {
    renderHook(() => useWidgetSync(SNAP, '', { fromServer: true }));
    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '', { replaceNewer: true });

    syncWidgetCache.mockClear();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '', { replaceNewer: true });
  });

  it('re-syncs with replaceNewer when the same snap becomes server-confirmed', () => {
    const { rerender } = renderHook(({ opts }) => useWidgetSync(SNAP, '', opts), {
      initialProps: { opts: { fromServer: false } },
    });
    syncWidgetCache.mockClear();

    rerender({ opts: { fromServer: true } });

    expect(syncWidgetCache).toHaveBeenCalledTimes(1);
    expect(syncWidgetCache).toHaveBeenCalledWith(SNAP, '', { replaceNewer: true });
  });

  it('does not re-sync when rerendered with the identical snap object', () => {
    const { rerender } = renderHook(({ snap, opts }) => useWidgetSync(snap, '❤️', opts), {
      initialProps: { snap: SNAP, opts: { fromServer: true } },
    });
    syncWidgetCache.mockClear();

    // A fresh options object with the same value must not count as a change.
    rerender({ snap: SNAP, opts: { fromServer: true } });
    rerender({ snap: SNAP, opts: { fromServer: true } });

    expect(syncWidgetCache).not.toHaveBeenCalled();
  });

  it('clears once on a server-confirmed null, and again after a later snap goes null', () => {
    const { rerender } = renderHook(({ snap }) => useWidgetSync(snap, '', { fromServer: true }), {
      initialProps: { snap: SNAP },
    });
    expect(clearWidgetCache).not.toHaveBeenCalled();

    rerender({ snap: null });
    rerender({ snap: null });
    expect(clearWidgetCache).toHaveBeenCalledTimes(1);

    rerender({ snap: { ...SNAP, id: 'snap-2' } });
    rerender({ snap: null });
    expect(clearWidgetCache).toHaveBeenCalledTimes(2);
  });

  it('clears even when the app is in the background', () => {
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      renderHook(() => useWidgetSync(null, '', { fromServer: true }));
      expect(clearWidgetCache).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('never clears on an initial or cache-sourced null', () => {
    const { rerender } = renderHook(({ snap, opts }) => useWidgetSync(snap, '', opts), {
      initialProps: { snap: null, opts: undefined },
    });
    rerender({ snap: SNAP, opts: { fromServer: false } });
    rerender({ snap: null, opts: { fromServer: false } });
    rerender({ snap: undefined, opts: { fromServer: true } });

    expect(clearWidgetCache).not.toHaveBeenCalled();
  });
});

/**
 * Feature: snapit-bug-sweep, Property 2: Bug Condition - Widget is cleared on a null partner snap
 *
 * **Validates: Requirements 2.4**
 *
 * Uses the REAL widgetCache module (the file-level mock is lifted for this block)
 * over a fake Capacitor plugin exposing `write` and `clearCache`. A server-confirmed
 * null latest snap must call `clearCache` once and reset the JS marker, so a later
 * sync of the previous snap reaches `write` again.
 */
describe('Property 2 (H2): server-confirmed null snap clears the widget', () => {
  let realHook;
  let realCache;
  let plugin;

  beforeEach(async () => {
    vi.resetModules();
    vi.doUnmock('../utils/widgetCache');
    realCache = await import('../utils/widgetCache');
    realHook = (await import('./useWidgetSync')).useWidgetSync;
    realCache.resetWidgetCacheSyncState();
    plugin = {
      write: vi.fn().mockResolvedValue({ written: true }),
      clearCache: vi.fn().mockResolvedValue({ cleared: true }),
    };
    window.Capacitor = { Plugins: { WidgetCache: plugin } };
  });

  afterEach(() => {
    delete window.Capacitor;
  });

  const flush = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('calls clearCache once and resets the marker', async () => {
    const PREV = { id: 'snap-prev', circleId: 'circle-1', imageUrl: 'data:image/jpeg;base64,AA' };
    const { rerender } = renderHook(
      ({ snap, opts }) => realHook(snap, '', opts),
      { initialProps: { snap: PREV, opts: { fromServer: true } } }
    );
    await flush();
    expect(plugin.write).toHaveBeenCalled();

    // The partner's latest snap is gone, confirmed by the server.
    rerender({ snap: null, opts: { fromServer: true } });
    await flush();
    const clearCalls = plugin.clearCache.mock.calls.length;

    // A later sync of the previous snap must reach the bridge again.
    const writesBefore = plugin.write.mock.calls.length;
    const later = await realCache.syncWidgetCache(PREV, '');
    const writesAfter = plugin.write.mock.calls.length;

    expect(
      { clearCalls, laterSync: later, wroteAgain: writesAfter > writesBefore },
      'server-confirmed null snap'
    ).toEqual({
      clearCalls: 1,
      laterSync: expect.objectContaining({ synced: true }),
      wroteAgain: true,
    });
  });
});
