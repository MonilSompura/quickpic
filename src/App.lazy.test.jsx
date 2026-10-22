import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import App from './App';

/**
 * Lazy overlay loading in the shell (Requirements 3.1, 3.2, 3.3, 3.7).
 *
 * The overlay import factories are spies, so each test sees exactly when a
 * chunk is requested and decides how that request settles.
 */

const ctl = vi.hoisted(() => ({
  idle: [],
  auth: { user: null, loading: false },
  setSurprise: null,
}));

const factories = vi.hoisted(() => ({
  importAuthModal: vi.fn(),
  importSurpriseOverlay: vi.fn(),
  importProfileMenuPanel: vi.fn(),
}));
vi.mock('./lazyImports', () => factories);

// Idle prefetch: hold callbacks until a test flushes them.
vi.mock('./utils/onIdle', () => ({
  onIdle: (cb) => {
    ctl.idle.push(cb);
    return () => {
      ctl.idle = ctl.idle.filter((c) => c !== cb);
    };
  },
}));

vi.mock('./hooks/useAuth', () => ({ useAuth: () => ctl.auth }));
vi.mock('./hooks/useCircle', () => ({
  useCircle: () => ({
    circle: { id: 'c1', name: 'Us' },
    partnerUid: 'p1',
    loading: false,
    needsCircle: false,
  }),
}));
vi.mock('./hooks/useLatestSnap', () => ({
  useLatestSnap: () => ({ snap: null, error: null, fromServer: false, fromCache: false }),
}));
vi.mock('./hooks/useSnapReactions', () => ({
  useSnapReactions: () => ({
    reactions: {},
    myReaction: null,
    partnerReactions: [],
    react: () => {},
    pending: false,
  }),
}));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));
vi.mock('./hooks/useToast', () => ({ useToast: () => ({ toast: null, showToast: () => {} }) }));
vi.mock('./hooks/useSurprise', async () => {
  const { useState } = await import('react');
  return {
    useSurprise: () => {
      const [surprise, setSurprise] = useState(null);
      ctl.setSurprise = setSurprise;
      return {
        surprise,
        dismissSurprise: () => setSurprise(null),
      };
    },
  };
});
vi.mock('./components/CameraSnap', () => ({
  default: () => <section aria-label="Camera screen" />,
}));
vi.mock('./components/HomeScreenWidget', () => ({ default: () => null }));
vi.mock('./utils/firebaseService', () => ({ signOutUser: vi.fn(), REACTION_EMOJIS: [] }));

const SIGNED_IN = { uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' };

const AuthModalStub = ({ isOpen }) => (isOpen ? <div role="dialog" aria-label="Auth modal" /> : null);
const SurpriseStub = () => <div role="dialog" aria-label="Surprise overlay" />;
const PanelStub = () => <div role="dialog" aria-label="Profile panel" />;

const loaded = (Component) => () => Promise.resolve({ default: Component });
const never = () => new Promise(() => {});
const failed = () => Promise.reject(new Error('chunk failed'));

function callCounts() {
  return {
    AuthModal: factories.importAuthModal.mock.calls.length,
    SurpriseOverlay: factories.importSurpriseOverlay.mock.calls.length,
    ProfileMenuPanel: factories.importProfileMenuPanel.mock.calls.length,
  };
}

/** Lets pending imports and the React updates they trigger settle. */
async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

async function renderApp({ user = null } = {}) {
  ctl.auth = { user, loading: false };
  render(<App />);
  await settle();
}

async function flushIdle() {
  const callbacks = ctl.idle;
  ctl.idle = [];
  act(() => callbacks.forEach((cb) => cb()));
  await settle();
}

const openSignIn = () =>
  fireEvent.click(screen.getAllByRole('button', { name: /sign up \/ login/i })[0]);
const signInScreen = () => screen.getByRole('heading', { name: /sign in to quickpic/i });

beforeEach(() => {
  ctl.idle = [];
  ctl.setSurprise = null;
  factories.importAuthModal.mockReset().mockImplementation(loaded(AuthModalStub));
  factories.importSurpriseOverlay.mockReset().mockImplementation(loaded(SurpriseStub));
  factories.importProfileMenuPanel.mockReset().mockImplementation(loaded(PanelStub));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('App lazy overlays', () => {
  it('requests no overlay chunk on first render when signed out', async () => {
    await renderApp();
    expect(signInScreen()).toBeInTheDocument();
    expect(callCounts()).toEqual({ AuthModal: 0, SurpriseOverlay: 0, ProfileMenuPanel: 0 });
  });

  it('requests no overlay chunk on first render when signed in', async () => {
    await renderApp({ user: SIGNED_IN });
    expect(screen.getByRole('region', { name: 'Camera screen' })).toBeInTheDocument();
    expect(callCounts()).toEqual({ AuthModal: 0, SurpriseOverlay: 0, ProfileMenuPanel: 0 });
  });

  it('requests AuthModal only when sign-in is opened', async () => {
    await renderApp();
    openSignIn();
    expect(await screen.findByRole('dialog', { name: 'Auth modal' })).toBeInTheDocument();
    expect(callCounts()).toEqual({ AuthModal: 1, SurpriseOverlay: 0, ProfileMenuPanel: 0 });
  });

  it('requests ProfileMenuPanel when the menu opens and SurpriseOverlay when a surprise exists', async () => {
    await renderApp({ user: SIGNED_IN });

    fireEvent.click(screen.getByRole('button', { name: 'Your profile' }));
    expect(await screen.findByRole('dialog', { name: 'Profile panel' })).toBeInTheDocument();
    expect(callCounts()).toEqual({ AuthModal: 0, SurpriseOverlay: 0, ProfileMenuPanel: 1 });

    act(() => ctl.setSurprise({ id: 's1' }));
    expect(await screen.findByRole('dialog', { name: 'Surprise overlay' })).toBeInTheDocument();
    expect(callCounts()).toEqual({ AuthModal: 0, SurpriseOverlay: 1, ProfileMenuPanel: 1 });
  });

  it('prefetches ProfileMenuPanel and, signed out, AuthModal once idle', async () => {
    await renderApp();
    await flushIdle();
    expect(callCounts()).toEqual({ AuthModal: 1, SurpriseOverlay: 0, ProfileMenuPanel: 1 });
  });

  it('does not prefetch AuthModal when signed in', async () => {
    await renderApp({ user: SIGNED_IN });
    await flushIdle();
    expect(callCounts()).toEqual({ AuthModal: 0, SurpriseOverlay: 0, ProfileMenuPanel: 1 });
  });

  it('keeps a rejected prefetch silent', async () => {
    factories.importAuthModal.mockImplementation(failed);
    factories.importProfileMenuPanel.mockImplementation(failed);
    await renderApp();

    // An unhandled rejection here would fail the run.
    await flushIdle();
    expect(callCounts()).toEqual({ AuthModal: 1, SurpriseOverlay: 0, ProfileMenuPanel: 1 });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(signInScreen()).toBeInTheDocument();
  });

  it('keeps the screen while an overlay loads, shows a retry pill after 10 s, and retries', async () => {
    // Only the timeout's timers are faked; React's scheduler keeps running.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'error').mockImplementation(() => {}); // boundary-caught timeout
    factories.importAuthModal.mockImplementation(never);
    await renderApp();

    openSignIn();
    await settle();
    expect(callCounts().AuthModal).toBe(1);
    expect(screen.queryByText(/loading sign in/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(signInScreen()).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(9999);
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open sign in");
    expect(signInScreen()).toBeInTheDocument();

    factories.importAuthModal.mockImplementation(loaded(AuthModalStub));
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await settle();
    expect(callCounts().AuthModal).toBe(2);
    expect(screen.getByRole('dialog', { name: 'Auth modal' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(signInScreen()).toBeInTheDocument();
  });

  it('keeps the screen when an overlay chunk fails, and retry loads it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // boundary-caught failure
    factories.importProfileMenuPanel.mockImplementation(failed);
    await renderApp({ user: SIGNED_IN });

    fireEvent.click(screen.getByRole('button', { name: 'Your profile' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open your profile");
    expect(screen.getByRole('region', { name: 'Camera screen' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();

    factories.importProfileMenuPanel.mockImplementation(loaded(PanelStub));
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('dialog', { name: 'Profile panel' })).toBeInTheDocument();
    expect(callCounts().ProfileMenuPanel).toBe(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
