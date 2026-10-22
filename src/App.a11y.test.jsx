import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, within } from '@testing-library/react';
import App from './App';

/**
 * Bottom nav accessibility (Requirements 9.4, 9.5): 44 px tabs, and the
 * icon-only fallback when a label does not fit. jsdom has no layout, so
 * `ResizeObserver` is stubbed and label overflow is faked through
 * `scrollWidth`/`clientWidth` on `[data-nav-label]` elements.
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
const SNAP_STATE = vi.hoisted(() => ({ snap: null, error: null, fromServer: false, fromCache: false }));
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
vi.mock('./hooks/useLatestSnap', () => ({ useLatestSnap: () => SNAP_STATE }));
vi.mock('./hooks/useSnapReactions', () => ({ useSnapReactions: () => REACTION_STATE }));
vi.mock('./hooks/useSurprise', () => ({ useSurprise: () => SURPRISE_STATE }));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));
vi.mock('./hooks/useToast', () => ({ useToast: () => TOAST_STATE }));

vi.mock('./components/CameraSnap', () => ({ default: () => <section aria-label="Camera screen" /> }));
vi.mock('./components/HomeScreenWidget', () => ({ default: () => null }));
vi.mock('./components/SnapGallery', () => ({ default: () => null }));
vi.mock('./components/CircleManager', () => ({ default: () => null }));
vi.mock('./components/LoveComposer', () => ({ default: () => null }));

const TABS = ['Snap', 'Lovebox', 'Memory Jar', 'Our Nest'];

/** Whether `[data-nav-label]` elements report more content than fits. */
let labelsOverflow = false;
const originalResizeObserver = globalThis.ResizeObserver;

/** Reports width only for nav labels; everything else keeps jsdom's 0. */
function fakeWidth(prop, overflowValue) {
  Object.defineProperty(HTMLElement.prototype, prop, {
    configurable: true,
    get() {
      return labelsOverflow && this.hasAttribute('data-nav-label') ? overflowValue : 0;
    },
  });
}

beforeEach(() => {
  vi.spyOn(history, 'back').mockImplementation(() => {});
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  fakeWidth('scrollWidth', 120);
  fakeWidth('clientWidth', 60);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  labelsOverflow = false;
  // The overrides sit on HTMLElement.prototype; jsdom's originals on Element.prototype.
  delete HTMLElement.prototype.scrollWidth;
  delete HTMLElement.prototype.clientWidth;
  if (originalResizeObserver) globalThis.ResizeObserver = originalResizeObserver;
  else delete globalThis.ResizeObserver;
});

async function renderApp() {
  render(<App />);
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
  return screen.getByRole('navigation', { name: 'Primary' });
}

const labels = (nav) => Array.from(nav.querySelectorAll('[data-nav-label]'));

describe('BottomNav accessibility', () => {
  it('gives every tab a 44 px minimum target', async () => {
    const nav = await renderApp();
    for (const name of TABS) {
      expect(within(nav).getByRole('button', { name })).toHaveClass('min-h-12', 'min-w-11');
    }
  });

  it('keeps labels visible while they fit', async () => {
    const nav = await renderApp();
    expect(nav).not.toHaveAttribute('data-compact');
    expect(labels(nav)).toHaveLength(TABS.length);
    for (const label of labels(nav)) expect(label).not.toHaveClass('sr-only');
  });

  it('goes icon-only when a label overflows, keeping the tab names', async () => {
    labelsOverflow = true;
    const nav = await renderApp();
    expect(nav).toHaveAttribute('data-compact');
    expect(labels(nav)).toHaveLength(TABS.length);
    for (const label of labels(nav)) expect(label).toHaveClass('sr-only');
    for (const name of TABS) {
      expect(within(nav).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Memory Jar' })).toBeInTheDocument();
  });
});
