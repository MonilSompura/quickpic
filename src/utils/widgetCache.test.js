// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  snapToCacheEntry,
  syncWidgetCache,
  resetWidgetCacheSyncState,
  clearWidgetCache,
  getNativeFcmToken,
  publishAuthTokenToNative,
  clearNativeAuthToken,
} from './widgetCache';

/**
 * Unit tests for the widget-cache foreground backstop bridge (task 25.1,
 * Requirement 16.6).
 */

function makeSnap(overrides = {}) {
  return {
    id: 'snap-1',
    circleId: 'circle-1',
    senderId: 'user-1',
    senderName: 'Alex',
    imageUrl: 'data:image/jpeg;base64,AAAA',
    caption: 'hello',
    filterStyle: 'normal',
    createdAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  resetWidgetCacheSyncState();
  delete window.Capacitor;
  delete window.SnapWidgetCache;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete window.Capacitor;
  delete window.SnapWidgetCache;
});

describe('snapToCacheEntry', () => {
  it('maps a canonical snap onto the native cache contract', () => {
    const entry = snapToCacheEntry(makeSnap());
    expect(entry).toEqual({
      snapId: 'snap-1',
      senderName: 'Alex',
      caption: 'hello',
      createdAtMs: Date.parse('2024-01-01T00:00:00.000Z'),
      imageDataUrl: 'data:image/jpeg;base64,AAAA',
      reactions: '',
      filterStyle: 'normal',
    });
  });

  it('carries the filter style through, collapsing unknown styles to "normal"', () => {
    expect(snapToCacheEntry(makeSnap({ filterStyle: 'vintage' })).filterStyle).toBe('vintage');
    expect(snapToCacheEntry(makeSnap({ filterStyle: 'none' })).filterStyle).toBe('normal');
    expect(snapToCacheEntry(makeSnap({ filterStyle: undefined })).filterStyle).toBe('normal');
  });

  it('carries a reaction summary through to the widget', () => {
    // The widget renders these in its top-left corner, so they have to reach the
    // native cache alongside the image.
    expect(snapToCacheEntry(makeSnap(), '❤️🔥').reactions).toBe('❤️🔥');
    expect(snapToCacheEntry(makeSnap(), undefined).reactions).toBe('');
    expect(snapToCacheEntry(makeSnap(), 123).reactions).toBe('');
  });

  it('treats a reaction change as a NEW cache entry, not a duplicate', async () => {
    // Comparing on snapId alone would silently drop a reaction that arrives on a
    // snap native already holds.
    const native = { snapId: '', reactions: '' };
    const write = vi.fn(async (entry) => {
      native.snapId = entry.snapId;
      native.reactions = entry.reactions;
      return { written: true };
    });
    const readState = vi.fn(async () => ({ ...native }));
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };

    await expect(syncWidgetCache(makeSnap(), '')).resolves.toMatchObject({ synced: true });
    await expect(syncWidgetCache(makeSnap(), '')).resolves.toMatchObject({
      synced: false,
      reason: 'unchanged',
    });
    await expect(syncWidgetCache(makeSnap(), '❤️')).resolves.toMatchObject({ synced: true });

    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0].reactions).toBe('❤️');
  });

  it('returns null for null/undefined/non-object input', () => {
    expect(snapToCacheEntry(null)).toBeNull();
    expect(snapToCacheEntry(undefined)).toBeNull();
    expect(snapToCacheEntry('nope')).toBeNull();
  });

  it('returns null when there is no id or no image to render', () => {
    expect(snapToCacheEntry(makeSnap({ id: '' }))).toBeNull();
    expect(snapToCacheEntry(makeSnap({ imageUrl: '' }))).toBeNull();
  });

  it('falls back to 0 millis for a missing or unparseable timestamp', () => {
    expect(snapToCacheEntry(makeSnap({ createdAt: 'not-a-date' })).createdAtMs).toBe(0);
    expect(snapToCacheEntry(makeSnap({ createdAt: undefined })).createdAtMs).toBe(0);
  });

  it('defaults missing string fields to empty strings', () => {
    const entry = snapToCacheEntry(makeSnap({ senderName: undefined, caption: undefined }));
    expect(entry.senderName).toBe('');
    expect(entry.caption).toBe('');
  });
});

describe('syncWidgetCache', () => {
  it('no-ops with reason "no-snap" when there is nothing to write', async () => {
    const result = await syncWidgetCache(null);
    expect(result).toEqual({ synced: false, reason: 'no-snap' });
  });

  it('no-ops with reason "no-bridge" when no native bridge is present', async () => {
    const result = await syncWidgetCache(makeSnap());
    expect(result).toEqual({ synced: false, reason: 'no-bridge' });
  });

  it('writes through a Capacitor WidgetCache plugin', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    const result = await syncWidgetCache(makeSnap());

    expect(result).toEqual({ synced: true, snapId: 'snap-1' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({
      snapId: 'snap-1',
      senderName: 'Alex',
      caption: 'hello',
      createdAtMs: Date.parse('2024-01-01T00:00:00.000Z'),
      imageDataUrl: 'data:image/jpeg;base64,AAAA',
      reactions: '',
      filterStyle: 'normal',
    });
  });

  it("passes the snap's filterStyle to the plugin", async () => {
    const write = vi.fn().mockResolvedValue({ written: true });
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    await syncWidgetCache(makeSnap({ filterStyle: 'warm' }));

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ snapId: 'snap-1', filterStyle: 'warm' });
  });

  it('writes when native holds the snap with a different filter style', async () => {
    // A snap cached before the style was stored reads back as "normal" and must
    // pick up its real style on the next sync.
    const write = vi.fn().mockResolvedValue({ written: true });
    const readState = vi
      .fn()
      .mockResolvedValue({ snapId: 'snap-1', reactions: '', filterStyle: 'normal' });
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };

    await expect(syncWidgetCache(makeSnap({ filterStyle: 'mono' }), '')).resolves.toEqual({
      synced: true,
      snapId: 'snap-1',
    });
    expect(write.mock.calls[0][0].filterStyle).toBe('mono');

    write.mockClear();
    readState.mockResolvedValue({ snapId: 'snap-1', reactions: '', filterStyle: 'mono' });
    await expect(syncWidgetCache(makeSnap({ filterStyle: 'mono' }), '')).resolves.toMatchObject({
      reason: 'unchanged',
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('ignores a raw window.SnapWidgetCache interface; only the plugin is a bridge', async () => {
    const rawWrite = vi.fn();
    window.SnapWidgetCache = { write: rawWrite };

    await expect(syncWidgetCache(makeSnap())).resolves.toEqual({
      synced: false,
      reason: 'no-bridge',
    });
    expect(rawWrite).not.toHaveBeenCalled();
  });

  it('skips the write when readState reports native already holds the snap and reactions', async () => {
    const write = vi.fn().mockResolvedValue({ written: true });
    const readState = vi.fn().mockResolvedValue({ snapId: 'snap-1', reactions: '❤️' });
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };

    const result = await syncWidgetCache(makeSnap(), '❤️');

    expect(result).toEqual({ synced: false, reason: 'unchanged', snapId: 'snap-1' });
    expect(readState).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it('writes when readState reports a different snap or different reactions', async () => {
    const write = vi.fn().mockResolvedValue({ written: true });
    const readState = vi
      .fn()
      .mockResolvedValueOnce({ snapId: 'snap-0', reactions: '' })
      .mockResolvedValueOnce({ snapId: 'snap-1', reactions: '' });
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };

    await expect(syncWidgetCache(makeSnap(), '')).resolves.toEqual({
      synced: true,
      snapId: 'snap-1',
    });
    await expect(syncWidgetCache(makeSnap(), '🔥')).resolves.toEqual({
      synced: true,
      snapId: 'snap-1',
    });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('writes when readState rejects, without throwing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const write = vi.fn().mockResolvedValue({ written: true });
    const readState = vi.fn().mockRejectedValue(new Error('boom'));
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };

    await expect(syncWidgetCache(makeSnap())).resolves.toEqual({ synced: true, snapId: 'snap-1' });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('without readState, goes to write and reports unchanged when native says written: false', async () => {
    const write = vi.fn().mockResolvedValue({ written: false });
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    const first = await syncWidgetCache(makeSnap());
    const second = await syncWidgetCache(makeSnap());

    expect(first).toEqual({ synced: false, reason: 'unchanged', snapId: 'snap-1' });
    expect(second).toEqual({ synced: false, reason: 'unchanged', snapId: 'snap-1' });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('forwards replaceNewer to the plugin write only when set', async () => {
    const write = vi.fn().mockResolvedValue({ written: true });
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    await syncWidgetCache(makeSnap(), '', { replaceNewer: true });
    await syncWidgetCache(makeSnap({ id: 'snap-2' }), '');
    await syncWidgetCache(makeSnap({ id: 'snap-3' }), '', { replaceNewer: false });

    expect(write.mock.calls[0][0]).toMatchObject({ snapId: 'snap-1', replaceNewer: true });
    expect(write.mock.calls[1][0]).not.toHaveProperty('replaceNewer');
    expect(write.mock.calls[2][0]).not.toHaveProperty('replaceNewer');
  });

  it('coalesces an identical sync while the first write is in flight, then clears', async () => {
    let release;
    const write = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ written: true });
        })
    );
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    const a = syncWidgetCache(makeSnap());
    const b = syncWidgetCache(makeSnap());
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    release();
    await expect(a).resolves.toEqual({ synced: true, snapId: 'snap-1' });
    await expect(b).resolves.toEqual({ synced: true, snapId: 'snap-1' });
    expect(write).toHaveBeenCalledTimes(1);

    // Once settled, the marker is gone and the same snap reaches the bridge again.
    write.mockResolvedValueOnce({ written: false });
    await syncWidgetCache(makeSnap());
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('writes again once a different snap arrives', async () => {
    const write = vi.fn();
    window.Capacitor = { Plugins: { WidgetCache: { write } } };

    await syncWidgetCache(makeSnap());
    const result = await syncWidgetCache(makeSnap({ id: 'snap-2' }));

    expect(result).toEqual({ synced: true, snapId: 'snap-2' });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('swallows a bridge error and reports reason "error" without throwing', async () => {
    const error = new Error('bridge boom');
    const write = vi.fn(() => {
      throw error;
    });
    window.Capacitor = { Plugins: { WidgetCache: { write } } };
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await syncWidgetCache(makeSnap());

    expect(result).toEqual({ synced: false, reason: 'error', error });
  });

  it('does not mark a failed write as synced, so a retry can succeed', async () => {
    const error = new Error('bridge boom');
    const write = vi
      .fn()
      .mockImplementationOnce(() => {
        throw error;
      })
      .mockImplementationOnce(() => undefined);
    window.Capacitor = { Plugins: { WidgetCache: { write } } };
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const failed = await syncWidgetCache(makeSnap());
    const retried = await syncWidgetCache(makeSnap());

    expect(failed.synced).toBe(false);
    expect(retried).toEqual({ synced: true, snapId: 'snap-1' });
    expect(write).toHaveBeenCalledTimes(2);
  });
});

describe('clearWidgetCache', () => {
  it('clears through the plugin and reports its result', async () => {
    const clearCache = vi.fn().mockResolvedValue({ cleared: true });
    window.Capacitor = { Plugins: { WidgetCache: { clearCache } } };

    await expect(clearWidgetCache()).resolves.toEqual({ cleared: true });
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it('passes through a plugin that reports cleared: false', async () => {
    window.Capacitor = {
      Plugins: { WidgetCache: { clearCache: vi.fn().mockResolvedValue({ cleared: false }) } },
    };
    await expect(clearWidgetCache()).resolves.toEqual({ cleared: false });
  });

  it('reports no-bridge when nothing can clear, ignoring a raw interface', async () => {
    await expect(clearWidgetCache()).resolves.toEqual({ cleared: false, reason: 'no-bridge' });
    const clear = vi.fn();
    window.SnapWidgetCache = { write: vi.fn(), clear };
    await expect(clearWidgetCache()).resolves.toEqual({ cleared: false, reason: 'no-bridge' });
    expect(clear).not.toHaveBeenCalled();
  });

  it('swallows a bridge failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('boom');
    window.Capacitor = { Plugins: { WidgetCache: { clearCache: vi.fn().mockRejectedValue(error) } } };

    await expect(clearWidgetCache()).resolves.toEqual({ cleared: false, reason: 'error', error });
  });

  it('resets the in-flight marker so a pending identical sync is not reused', async () => {
    const releases = [];
    const write = vi.fn(
      () =>
        new Promise((resolve) => {
          releases.push(resolve);
        })
    );
    const release = (value) => releases.forEach((resolve) => resolve(value));
    const clearCache = vi.fn().mockResolvedValue({ cleared: true });
    window.Capacitor = { Plugins: { WidgetCache: { write, clearCache } } };

    const pending = syncWidgetCache(makeSnap());
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await clearWidgetCache();
    const after = syncWidgetCache(makeSnap());
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    release({ written: true });
    await Promise.all([pending, after]);
  });
});

/**
 * Tests for the native auth / push-token bridge.
 *
 * These cover the half of the widget path that did not exist before: nothing
 * published a Firebase ID token to the native side (so every push-triggered
 * thumbnail read was unauthenticated and rejected by the security rules), and the
 * FCM token that was registered came from the Web SDK — a web-push token a native
 * `FirebaseMessagingService` can never receive.
 */
describe('getNativeFcmToken', () => {
  it('returns null when no native bridge is present (plain browser)', async () => {
    await expect(getNativeFcmToken()).resolves.toBeNull();
  });

  it('returns the token reported by the native plugin', async () => {
    const getFcmToken = vi.fn().mockResolvedValue({ token: 'native-token-abc' });
    window.Capacitor = { Plugins: { WidgetCache: { getFcmToken } } };

    await expect(getNativeFcmToken()).resolves.toBe('native-token-abc');
    expect(getFcmToken).toHaveBeenCalledTimes(1);
  });

  it('returns null when the plugin reports no token', async () => {
    window.Capacitor = {
      Plugins: { WidgetCache: { getFcmToken: vi.fn().mockResolvedValue({ token: null }) } },
    };
    await expect(getNativeFcmToken()).resolves.toBeNull();
  });

  it('returns null and does not throw when the plugin rejects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    window.Capacitor = {
      Plugins: {
        WidgetCache: { getFcmToken: vi.fn().mockRejectedValue(new Error('no play services')) },
      },
    };
    await expect(getNativeFcmToken()).resolves.toBeNull();
  });
});

describe('publishAuthTokenToNative', () => {
  it('returns false when no native bridge is present', async () => {
    await expect(publishAuthTokenToNative('token', 123)).resolves.toBe(false);
  });

  it('forwards the token and its expiry to the plugin', async () => {
    const setAuthToken = vi.fn().mockResolvedValue(undefined);
    window.Capacitor = { Plugins: { WidgetCache: { setAuthToken } } };

    await expect(publishAuthTokenToNative('id-token-xyz', 1700000000000)).resolves.toBe(true);
    expect(setAuthToken).toHaveBeenCalledWith({
      idToken: 'id-token-xyz',
      expiresAtMs: 1700000000000,
    });
  });

  it('normalizes a non-finite expiry to 0 so native treats it as unknown', async () => {
    const setAuthToken = vi.fn().mockResolvedValue(undefined);
    window.Capacitor = { Plugins: { WidgetCache: { setAuthToken } } };

    await publishAuthTokenToNative('id-token-xyz', Number.NaN);
    expect(setAuthToken).toHaveBeenCalledWith({ idToken: 'id-token-xyz', expiresAtMs: 0 });
  });

  it('refuses an empty token without calling the plugin', async () => {
    const setAuthToken = vi.fn();
    window.Capacitor = { Plugins: { WidgetCache: { setAuthToken } } };

    await expect(publishAuthTokenToNative('', 1)).resolves.toBe(false);
    expect(setAuthToken).not.toHaveBeenCalled();
  });

  it('returns false and does not throw when the plugin rejects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    window.Capacitor = {
      Plugins: { WidgetCache: { setAuthToken: vi.fn().mockRejectedValue(new Error('boom')) } },
    };
    await expect(publishAuthTokenToNative('t', 1)).resolves.toBe(false);
  });
});

describe('clearNativeAuthToken', () => {
  it('returns false when no native bridge is present', async () => {
    await expect(clearNativeAuthToken()).resolves.toBe(false);
  });

  it('asks the plugin to drop the stored token', async () => {
    const clearAuthToken = vi.fn().mockResolvedValue(undefined);
    window.Capacitor = { Plugins: { WidgetCache: { clearAuthToken } } };

    await expect(clearNativeAuthToken()).resolves.toBe(true);
    expect(clearAuthToken).toHaveBeenCalledTimes(1);
  });

  it('returns false and does not throw when the plugin rejects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    window.Capacitor = {
      Plugins: { WidgetCache: { clearAuthToken: vi.fn().mockRejectedValue(new Error('boom')) } },
    };
    await expect(clearNativeAuthToken()).resolves.toBe(false);
  });
});

/**
 * Feature: snapit-bug-sweep, Property 5: Bug Condition (M3) — the foreground sync
 * decides from native truth, not from its own marker.
 *
 * **Validates: Requirements 1.9, 2.9**
 */
describe('syncWidgetCache decides from native state (M3 exploration)', () => {
  /** A fake plugin whose `readState` reports, and whose `write` updates, `native`. */
  function installFakeNative(initial = { snapId: '', reactions: '' }) {
    const native = { ...initial };
    const write = vi.fn(async (entry) => {
      native.snapId = entry.snapId;
      native.reactions = entry.reactions;
      return { written: true };
    });
    const readState = vi.fn(async () => ({ ...native }));
    window.Capacitor = { Plugins: { WidgetCache: { write, readState } } };
    return { native, write, readState };
  }

  it('repairs native when it no longer holds the snap JS last synced', async () => {
    const fake = installFakeNative();

    await syncWidgetCache(makeSnap({ id: 'S2' }), '');
    // A native push replaced S2 with S3 behind JS's back.
    fake.native.snapId = 'S3';
    fake.native.reactions = '';
    const second = await syncWidgetCache(makeSnap({ id: 'S2' }), '');

    expect(second).toMatchObject({ synced: true, snapId: 'S2' });
    expect(fake.write).toHaveBeenCalledTimes(2);
  });

  it('writes exactly when native state differs from (snap.id, reactions), whatever the marker', async () => {
    const fc = await import('fast-check');
    const snapIdArb = fc.constantFrom('', 'S1', 'S2', 'S3');
    const reactionsArb = fc.constantFrom('', '❤️', '🔥');
    const entryArb = fc.record({
      id: fc.constantFrom('S1', 'S2', 'S3'),
      reactions: reactionsArb,
    });

    await fc.assert(
      fc.asyncProperty(
        fc.record({ snapId: snapIdArb, reactions: reactionsArb }),
        entryArb,
        fc.option(entryArb, { nil: null }),
        async (nativeState, entry, markerEntry) => {
          resetWidgetCacheSyncState();
          const fake = installFakeNative();
          if (markerEntry) {
            // Leaves the JS marker pointing at markerEntry.
            await syncWidgetCache(makeSnap({ id: markerEntry.id }), markerEntry.reactions);
          }
          fake.native.snapId = nativeState.snapId;
          fake.native.reactions = nativeState.reactions;
          fake.write.mockClear();

          await syncWidgetCache(makeSnap({ id: entry.id }), entry.reactions);

          const differs =
            nativeState.snapId !== entry.id || nativeState.reactions !== entry.reactions;
          expect(fake.write.mock.calls.length > 0).toBe(differs);
        }
      ),
      { numRuns: 200 }
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 16: Preservation — a foreground sync of the
 * snap and reactions native already holds rewrites no image and never throws.
 *
 * **Validates: Requirements 3.6**
 */
describe('syncWidgetCache preserves the no-rewrite foreground path (Property 16)', () => {
  /**
   * A fake plugin that already holds `held`. `write` is idempotent like the native
   * commit: for the held entry it reports `{ written: false }` and changes nothing.
   * `readState` is optional so both newer and older native builds are covered.
   */
  function installHoldingNative(held, { withReadState }) {
    const native = { ...held };
    let imageRewrites = 0;
    const write = vi.fn(async (entry) => {
      if (entry.snapId === native.snapId && entry.reactions === native.reactions) {
        return { written: false };
      }
      if (entry.snapId !== native.snapId) {
        imageRewrites += 1;
      }
      native.snapId = entry.snapId;
      native.reactions = entry.reactions;
      return { written: true };
    });
    const plugin = { write };
    if (withReadState) {
      plugin.readState = vi.fn(async () => ({ ...native }));
    }
    window.Capacitor = { Plugins: { WidgetCache: plugin } };
    return { write, imageRewrites: () => imageRewrites };
  }

  it('never rewrites the image for a snap native already holds', async () => {
    const fc = await import('fast-check');
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('S1', 'S2', 'snap-xyz'),
        fc.constantFrom('', '❤️', '🔥', '❤️🔥'),
        fc.boolean(),
        fc.integer({ min: 1, max: 3 }),
        async (snapId, reactions, withReadState, syncs) => {
          resetWidgetCacheSyncState();
          const fake = installHoldingNative({ snapId, reactions }, { withReadState });

          for (let i = 0; i < syncs; i += 1) {
            const result = await syncWidgetCache(makeSnap({ id: snapId }), reactions);
            expect(result.reason).not.toBe('error');
            expect(result.snapId).toBe(snapId);
          }

          expect(fake.imageRewrites()).toBe(0);
          for (const call of fake.write.mock.results) {
            await expect(call.value).resolves.toEqual({ written: false });
          }
        }
      ),
      { numRuns: 150 }
    );
  });
});
