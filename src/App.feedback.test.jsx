import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, within } from '@testing-library/react';
import App from './App';

/**
 * BottomNav press feedback (Requirement 10.8) and the offline / reconnecting
 * banner (Requirement 13.3). `useLatestSnap` is backed by a small store so a
 * test can change `fromCache` and have App re-render. ToastRegion and
 * TabSkeleton also render `role="status"`, so the banner is found by its text.
 */

vi.mock('./utils/onIdle', () => ({ onIdle: () => () => {} }));
vi.mock('./lazyImports', () => {
  const never = () => new Promise(() => {});
  return {
    importAuthModal: never,
    importSurpriseOverlay: never,
    importProfileMenuPanel: never,
  };
});
vi.mock('./utils/widgetCache', () => ({
  getNotificationStatus: () => Promise.resolve(null),
  openNotificationSettings: () => Promise.resolve(),
}));
vi.mock('./utils/firebaseService', () => ({ signOutUser: vi.fn(), REACTION_EMOJIS: [] }));

const AUTH = vi.hoisted(() => ({
  user: { uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' },
  loading: false,
}));
const CIRCLE_STATE = vi.hoisted(() => ({
  circle: { id: 'c1', name: 'Us', inviteCode: 'ABC123' },
  partnerUid: 'p1',
  loading: false,
  needsCircle: false,
}));
/** Latest-snap state the mock hook reads; `set` notifies subscribed renders. */
const SNAP_STORE = vi.hoisted(() => {
  const listeners = new Set();
  const initial = { snap: null, error: null, fromServer: false, fromCache: false };
  const store = {
    state: initial,
    reset() {
      store.state = initial;
    },
    get: () => store.state,
    set(patch) {
      store.state = { ...store.state, ...patch };
      listeners.forEach((l) => l());
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return store;
});
const REACTION_STATE = vi.hoisted(() => ({
  reactions: {},
  myReaction: null,
  partnerReactions: [],
  react: () => {},
  pending: false,
}));
const SURPRISE_STATE = vi.hoisted(() => ({
  surprise: null,
  dismissSurprise: () => {},
}));
const TOAST_STATE = vi.hoisted(() => ({ toast: null, showToast: () => {} }));

vi.mock('./hooks/useAuth', () => ({ useAuth: () => AUTH }));
vi.mock('./hooks/useCircle', () => ({ useCircle: () => CIRCLE_STATE }));
vi.mock('./hooks/useLatestSnap', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useLatestSnap: () => useSyncExternalStore(SNAP_STORE.subscribe, SNAP_STORE.get) };
});
vi.mock('./hooks/useSnapReactions', () => ({ useSnapReactions: () => REACTION_STATE }));
vi.mock('./hooks/useSurprise', () => ({ useSurprise: () => SURPRISE_STATE }));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));
vi.mock('./hooks/useToast', () => ({ useToast: () => TOAST_STATE }));

vi.mock('./components/CameraSnap', () => ({ default: () => <section aria-label="Camera screen" /> }));
vi.mock('./components/HomeScreenWidget', () => ({ default: () => null }));
vi.mock('./components/SnapGallery', () => ({ default: () => null }));
vi.mock('./components/CircleManager', () => ({ default: () => null }));
vi.mock('./components/LoveComposer', () => ({ default: () => null }));

const OFFLINE_TEXT = 'Offline — showing saved photos';
const RECONNECTING_TEXT = 'Reconnecting — showing saved photos';

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

async function renderApp() {
  render(<App />);
  await settle();
}

async function fire(type) {
  await act(async () => {
    window.dispatchEvent(new Event(type));
  });
}

/** The banner element: the `role="status"` region holding the banner text. */
const banner = (text) => screen.queryByText(text)?.closest('[role="status"]') ?? null;

beforeEach(() => {
  SNAP_STORE.reset();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('BottomNav press feedback', () => {
  it('puts .pressable on every tab button', async () => {
    await renderApp();
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    const tabs = within(nav).getAllByRole('button');
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) expect(tab).toHaveClass('pressable');
  });
});

describe('Connection banner', () => {
  it('is absent while online with server data', async () => {
    await renderApp();
    expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(RECONNECTING_TEXT)).not.toBeInTheDocument();
  });

  it('shows the offline status on an offline event and hides on online', async () => {
    await renderApp();
    await fire('offline');
    expect(banner(OFFLINE_TEXT)).toBeInTheDocument();
    expect(banner(OFFLINE_TEXT)).toHaveAttribute('role', 'status');
    expect(screen.queryByText(RECONNECTING_TEXT)).not.toBeInTheDocument();
    await fire('online');
    expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument();
  });

  it('shows the offline status at start when navigator.onLine is false', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await renderApp();
    expect(banner(OFFLINE_TEXT)).toHaveAttribute('role', 'status');
  });

  it('shows reconnecting after 5 s of cache-only data and hides on a server delivery', async () => {
    vi.useFakeTimers();
    SNAP_STORE.set({ fromCache: true });
    await renderApp();
    await act(async () => {
      vi.advanceTimersByTime(4900);
    });
    expect(screen.queryByText(RECONNECTING_TEXT)).not.toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(banner(RECONNECTING_TEXT)).toHaveAttribute('role', 'status');
    await act(async () => {
      SNAP_STORE.set({ fromCache: false, fromServer: true });
    });
    expect(screen.queryByText(RECONNECTING_TEXT)).not.toBeInTheDocument();
  });
});
