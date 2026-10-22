import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import App from './App';
import { AUDIENCE_KEY } from './utils/greetings';

/**
 * The Circle tab without the connected-circle card, and the greeting audience
 * App records for the next loading screen.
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

const ctl = vi.hoisted(() => ({
  auth: { user: { uid: 'u1', name: 'Her', email: 'her@example.com', avatar: '' }, loading: false },
  circle: {
    circle: { id: 'c1', name: 'Us', inviteCode: 'ABC123', memberIds: ['u1', 'p1'] },
    partnerUid: 'p1',
    loading: false,
    needsCircle: false,
  },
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

vi.mock('./hooks/useAuth', () => ({ useAuth: () => ctl.auth }));
vi.mock('./hooks/useCircle', () => ({ useCircle: () => ctl.circle }));
vi.mock('./hooks/useLatestSnap', () => ({ useLatestSnap: () => SNAP_STATE }));
vi.mock('./hooks/useSnapReactions', () => ({ useSnapReactions: () => REACTION_STATE }));
vi.mock('./hooks/useSurprise', () => ({ useSurprise: () => SURPRISE_STATE }));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));
vi.mock('./hooks/useToast', () => ({ useToast: () => TOAST_STATE }));

vi.mock('./components/CameraSnap', () => ({ default: () => null }));
vi.mock('./components/HomeScreenWidget', () => ({ default: () => null }));
vi.mock('./components/SnapGallery', () => ({ default: () => null }));
vi.mock('./components/CircleManager', () => ({
  default: () => <section aria-label="Circle card" />,
}));
vi.mock('./components/LoveComposer', () => ({
  default: () => <section aria-label="Love composer" />,
}));
vi.mock('./components/SweetMessagesManager', () => ({ default: () => null }));

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

async function openCircleTab() {
  render(<App />);
  await settle();
  const nav = screen.getByRole('navigation', { name: 'Primary' });
  fireEvent.click(within(nav).getByRole('button', { name: 'Our Nest' }));
  await settle();
}

beforeEach(() => {
  vi.spyOn(history, 'pushState').mockImplementation(() => {});
  vi.spyOn(history, 'replaceState').mockImplementation(() => {});
  vi.spyOn(history, 'back').mockImplementation(() => {});
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Circle tab', () => {
  it('renders no circle card and no divider above LoveComposer in a full circle', async () => {
    ctl.circle = {
      circle: { id: 'c1', name: 'Us', inviteCode: 'ABC123', memberIds: ['u1', 'p1'] },
      partnerUid: 'p1',
      loading: false,
      needsCircle: false,
    };
    await openCircleTab();

    expect(screen.queryByRole('region', { name: 'Circle card' })).not.toBeInTheDocument();
    const composer = (await screen.findByRole('region', { name: 'Love composer' })).parentElement;
    expect(composer.previousElementSibling).toBeNull();
    expect(composer.className).not.toMatch(/border-t/);
    expect(composer.className).not.toMatch(/pt-5/);
  });

  it('keeps the join card and the divider for a sole member', async () => {
    ctl.circle = {
      circle: { id: 'c1', name: 'Us', inviteCode: 'ABC123', memberIds: ['u1'] },
      partnerUid: null,
      loading: false,
      needsCircle: false,
    };
    await openCircleTab();

    expect(await screen.findByRole('region', { name: 'Circle card' })).toBeInTheDocument();
    const composer = screen.getByRole('region', { name: 'Love composer' }).parentElement;
    expect(composer.className).toMatch(/border-t/);
  });
});

describe('greeting audience', () => {
  it.each([
    ['the partner', { uid: 'u1', name: 'Her', email: 'her@example.com' }, 'partner'],
    ['Monil by name', { uid: 'u1', name: 'Monil', email: 'x@example.com' }, 'monil'],
    ['Monil by email', { uid: 'u1', name: 'Me', email: 'monil@example.com' }, 'monil'],
  ])('records %s once auth resolves', async (_label, user, expected) => {
    ctl.auth = { user, loading: false };
    render(<App />);
    await settle();
    expect(localStorage.getItem(AUDIENCE_KEY)).toBe(expected);
  });

  it('clears the flag when signed out and leaves it alone while auth loads', async () => {
    localStorage.setItem(AUDIENCE_KEY, 'partner');
    ctl.auth = { user: null, loading: true };
    const { rerender } = render(<App />);
    await settle();
    expect(localStorage.getItem(AUDIENCE_KEY)).toBe('partner');

    ctl.auth = { user: null, loading: false };
    rerender(<App />);
    await settle();
    expect(localStorage.getItem(AUDIENCE_KEY)).toBeNull();
  });
});
