import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import App from './App';

/**
 * Tab history (Requirement 13.1): leaving Camera pushes one entry, moves
 * between other tabs replace it, returning to Camera consumes it, and a back
 * press closes the top dialog before it changes the tab.
 *
 * `history.back` is mocked so jsdom's async traversal cannot fire a `popstate`
 * into a later test; each test dispatches the `popstate` it needs.
 */

// Nothing idle-scheduled runs, so no prefetch settles mid-test.
vi.mock('./utils/onIdle', () => ({ onIdle: () => () => {} }));
vi.mock('./lazyImports', () => {
  const never = () => new Promise(() => {});
  return {
    importAuthModal: never,
    importSurpriseOverlay: never,
    importProfileMenuPanel: () => import('./components/ProfileMenuPanel'),
  };
});
vi.mock('./utils/widgetCache', () => ({
  getNotificationStatus: () => Promise.resolve(null),
  openNotificationSettings: () => Promise.resolve(),
}));
vi.mock('./utils/firebaseService', () => ({ signOutUser: vi.fn(), REACTION_EMOJIS: [] }));

const USER = vi.hoisted(() => ({ uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' }));
const AUTH = vi.hoisted(() => ({ user: USER, loading: false }));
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

vi.mock('./components/CameraSnap', () => ({
  default: () => <section aria-label="Camera screen" />,
}));
vi.mock('./components/HomeScreenWidget', () => ({
  default: () => <section aria-label="Latest screen" />,
}));
vi.mock('./components/SnapGallery', () => ({
  default: () => <section aria-label="Archive screen" />,
}));
vi.mock('./components/CircleManager', () => ({
  default: () => <section aria-label="Circle screen" />,
}));
vi.mock('./components/LoveComposer', () => ({ default: () => null }));

/** Lets lazy imports and the React updates they trigger settle. */
async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

async function renderApp() {
  render(<App />);
  await settle();
}

const nav = () => screen.getByRole('navigation', { name: 'Primary' });
const tab = (name) => within(nav()).getByRole('button', { name });
const currentTab = () =>
  within(nav())
    .getAllByRole('button')
    .find((b) => b.getAttribute('aria-current') === 'page')?.textContent;

async function selectTab(name) {
  fireEvent.click(tab(name));
  await settle();
}

async function pressBack() {
  await act(async () => {
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await settle();
}

let pushState;
let replaceState;
let back;

beforeEach(() => {
  pushState = vi.spyOn(history, 'pushState');
  replaceState = vi.spyOn(history, 'replaceState');
  back = vi.spyOn(history, 'back').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('App tab history', () => {
  it('pushes one entry when leaving Snap for Memory Jar', async () => {
    await renderApp();
    expect(currentTab()).toBe('Snap');

    await selectTab('Memory Jar');

    expect(currentTab()).toBe('Memory Jar');
    expect(screen.getByRole('region', { name: 'Archive screen' })).toBeInTheDocument();
    expect(pushState).toHaveBeenCalledTimes(1);
    expect(pushState).toHaveBeenCalledWith({ snapitTab: 'gallery' }, '');
    expect(replaceState).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it('replaces the entry when moving from Memory Jar to Lovebox', async () => {
    await renderApp();
    await selectTab('Memory Jar');
    pushState.mockClear();

    await selectTab('Lovebox');

    expect(currentTab()).toBe('Lovebox');
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith({ snapitTab: 'home' }, '');
    expect(pushState).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it('returns to Snap on a popstate with no dialog open', async () => {
    await renderApp();
    await selectTab('Our Nest');
    expect(currentTab()).toBe('Our Nest');

    await pressBack();

    expect(currentTab()).toBe('Snap');
    expect(screen.getByRole('region', { name: 'Camera screen' })).toBeInTheDocument();
  });

  it('calls history.back() once when Snap is selected from another tab', async () => {
    await renderApp();
    await selectTab('Memory Jar');
    await selectTab('Lovebox');

    await selectTab('Snap');

    expect(currentTab()).toBe('Snap');
    expect(back).toHaveBeenCalledTimes(1);
    expect(pushState).toHaveBeenCalledTimes(1);

    // The popstate that back() would cause lands on Camera already set.
    await pressBack();
    expect(currentTab()).toBe('Snap');
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('closes the open dialog on popstate and leaves the tab unchanged', async () => {
    await renderApp();
    await selectTab('Memory Jar');

    fireEvent.click(screen.getByRole('button', { name: 'Your profile' }));
    expect(await screen.findByRole('dialog', { name: 'Your profile' })).toBeInTheDocument();
    // The dialog owns its own history entry on top of the tab's.
    expect(pushState).toHaveBeenCalledTimes(2);

    await pressBack();

    expect(screen.queryByRole('dialog', { name: 'Your profile' })).not.toBeInTheDocument();
    expect(currentTab()).toBe('Memory Jar');
    // Closed by the back press, so the dialog does not consume another entry.
    expect(back).not.toHaveBeenCalled();
  });

  it('keeps the dialog stack balanced after a UI close', async () => {
    await renderApp();
    await selectTab('Memory Jar');

    fireEvent.click(screen.getByRole('button', { name: 'Your profile' }));
    await screen.findByRole('dialog', { name: 'Your profile' });
    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    await settle();

    expect(screen.queryByRole('dialog', { name: 'Your profile' })).not.toBeInTheDocument();
    expect(back).toHaveBeenCalledTimes(1);

    // The popstate from that back() is expected and changes nothing.
    await pressBack();
    expect(currentTab()).toBe('Memory Jar');

    // The next back press is a real one again: it returns to Camera.
    await pressBack();
    expect(currentTab()).toBe('Snap');
  });
});

describe('App tab history — fast taps during a pending back()', () => {
  it('Snap → Lovebox → Snap → Lovebox with a late popstate ends on Lovebox with one entry', async () => {
    // A session history whose back() only lands when `deliver()` runs.
    const fake = { entries: [{ base: true }], index: 0, traversals: 0 };
    pushState.mockImplementation((state) => {
      fake.entries = fake.entries.slice(0, fake.index + 1);
      fake.entries.push(state);
      fake.index += 1;
    });
    replaceState.mockImplementation((state) => {
      fake.entries[fake.index] = state;
    });
    back.mockImplementation(() => {
      fake.traversals += 1;
    });
    const deliver = async () => {
      await act(async () => {
        while (fake.traversals > 0) {
          fake.traversals -= 1;
          if (fake.index > 0) fake.index -= 1;
          window.dispatchEvent(new PopStateEvent('popstate', { state: fake.entries[fake.index] }));
        }
      });
      await settle();
    };

    await renderApp();
    await selectTab('Lovebox');
    await selectTab('Snap');
    await selectTab('Lovebox');
    await deliver();

    expect(currentTab()).toBe('Lovebox');
    const live = fake.entries.slice(0, fake.index + 1);
    expect(live).toEqual([{ base: true }, { snapitTab: 'home' }]);
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('App notification taps (quickpic:open)', () => {
  const open = async (detail) => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent('quickpic:open', { detail }));
    });
    await settle();
  };

  it('opens Lovebox for a snap and Memory Jar for a reaction', async () => {
    await renderApp();
    await open({ type: 'snap', snapId: 's1' });
    expect(currentTab()).toBe('Lovebox');

    await open({ type: 'reaction', eventId: 's1', snapId: 's1' });
    expect(currentTab()).toBe('Memory Jar');
    expect(screen.getByRole('region', { name: 'Archive screen' })).toBeInTheDocument();
  });

  it('opens Lovebox at "Little things" and refreshes the love reads for a note', async () => {
    const freshness = await import('./utils/loveFreshness');
    const invalidated = vi.fn();
    const stop = freshness.subscribeLoveReadsInvalidated(invalidated);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      await renderApp();
      await open({ type: 'note', eventId: 'n1' });

      expect(currentTab()).toBe('Lovebox');
      expect(invalidated).toHaveBeenCalledWith('c1');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0].id).toBe('little-things');
    } finally {
      stop();
      delete Element.prototype.scrollIntoView;
    }
  });
});
