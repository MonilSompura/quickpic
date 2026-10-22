import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, cleanup, within } from '@testing-library/react';
import App from './App';
import { LazyTab } from './components/lazy';
import { AUDIENCE_KEY, GREETINGS, PARTNER_GREETING } from './utils/greetings';

/**
 * Empty states and loading skeletons in the shell (Requirements 8.2, 8.4).
 *
 * The gallery's empty state (8.3, 8.5) and detail-view thumbnail (8.6) are
 * covered in src/components/SnapGallery.test.jsx.
 */

const ctl = vi.hoisted(() => ({
  auth: { user: null, loading: false },
  circle: { circle: null, partnerUid: null, loading: false, needsCircle: false },
  showToast: null,
}));

vi.mock('./lazyImports', () => ({
  importAuthModal: () => new Promise(() => {}),
  importSurpriseOverlay: () => new Promise(() => {}),
  importProfileMenuPanel: () => new Promise(() => {}),
}));
vi.mock('./utils/onIdle', () => ({ onIdle: () => () => {} }));
vi.mock('./hooks/useAuth', () => ({ useAuth: () => ctl.auth }));
vi.mock('./hooks/useCircle', () => ({ useCircle: () => ctl.circle }));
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
vi.mock('./hooks/useToast', () => ({
  useToast: () => ({ toast: null, showToast: ctl.showToast }),
}));
vi.mock('./hooks/useSurprise', () => ({
  useSurprise: () => ({
    surprise: null,
    dismissSurprise: () => {},
  }),
}));
vi.mock('./components/CameraSnap', () => ({
  default: () => <section aria-label="Camera screen" />,
}));
vi.mock('./components/HomeScreenWidget', () => ({
  default: () => <section aria-label="Home screen widget" />,
}));
vi.mock('./utils/firebaseService', () => ({ signOutUser: vi.fn(), REACTION_EMOJIS: [] }));

const SIGNED_IN = { uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' };
const CODE = 'ABC123';

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

async function renderNoPartner() {
  ctl.auth = { user: SIGNED_IN, loading: false };
  ctl.circle = {
    circle: { id: 'c1', name: 'Us', inviteCode: CODE },
    partnerUid: null,
    loading: false,
    needsCircle: false,
  };
  render(<App />);
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Lovebox' }));
  await settle();
}

/** The no-partner EmptyState: the element wrapping its title. */
function noPartnerState() {
  return screen.getByRole('heading', { name: 'Waiting for your partner' }).closest('div').parentElement;
}

/** Elements carrying a spinning animation. */
const spinners = (root) => root.querySelectorAll('[class*="animate-spin"]');
/** Skeleton placeholders (aria-hidden pulse blocks). */
const skeletons = (root) => root.querySelectorAll('[aria-hidden="true"][class*="animate-pulse"]');

function setNavigator(key, value) {
  Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
}

beforeEach(() => {
  ctl.showToast = vi.fn();
});

afterEach(() => {
  cleanup();
  delete navigator.share;
  delete navigator.clipboard;
  vi.restoreAllMocks();
});

describe('No-partner state (Requirement 8.4)', () => {
  it('shows the code with a single Share action that calls navigator.share', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator('share', share);
    await renderNoPartner();

    const state = noPartnerState();
    expect(within(state).getByText(CODE)).toBeInTheDocument();
    const buttons = within(state).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Share invite code');
    expect(screen.queryByRole('button', { name: 'Copy invite code' })).not.toBeInTheDocument();

    fireEvent.click(buttons[0]);
    await settle();
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0].text).toBe(`Join me on QuickPic with invite code ${CODE}`);
  });

  it('offers Copy invite code without navigator.share and copies the code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setNavigator('clipboard', { writeText });
    await renderNoPartner();

    const state = noPartnerState();
    expect(within(state).getByText(CODE)).toBeInTheDocument();
    const buttons = within(state).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Copy invite code');
    expect(screen.queryByRole('button', { name: 'Share invite code' })).not.toBeInTheDocument();

    fireEvent.click(buttons[0]);
    await settle();
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(ctl.showToast).toHaveBeenCalledWith('Invite code copied');
  });

  it('renders no old invite paragraph and no widget', async () => {
    await renderNoPartner();
    expect(screen.queryByText(/share your invite code so your partner can join/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Home screen widget' })).not.toBeInTheDocument();
  });
});

describe('Loading states (Requirement 8.2)', () => {
  it.each([
    ['auth', { user: null, loading: true }, false],
    ['circle', { user: SIGNED_IN, loading: false }, true],
  ])('shows the logo, not a spinner, while %s is loading', async (_name, auth, circleLoading) => {
    ctl.auth = auth;
    ctl.circle = { circle: null, partnerUid: null, loading: circleLoading, needsCircle: false };
    render(<App />);
    await settle();

    const status = within(screen.getByRole('main')).getByRole('status', { name: 'Loading QuickPic' });
    expect(status.querySelector('img[src="/logo.webp"][alt=""]')).not.toBeNull();
    expect(spinners(document.body)).toHaveLength(0);
  });

  it('shows an aria-hidden greeting from the list below the logo while loading', async () => {
    // Unknown audience (earlier tests signed in): normal greetings only.
    localStorage.removeItem(AUDIENCE_KEY);
    ctl.auth = { user: null, loading: true };
    ctl.circle = { circle: null, partnerUid: null, loading: false, needsCircle: false };
    render(<App />);
    await settle();

    const status = within(screen.getByRole('main')).getByRole('status', { name: 'Loading QuickPic' });
    const greeting = status.querySelector('p[aria-hidden="true"]');
    expect(greeting).not.toBeNull();
    expect(GREETINGS).toContain(greeting.textContent);
    expect(status.querySelector('img[src="/logo.webp"]').nextElementSibling).toBe(greeting);
  });

  it('shows the partner greeting on a low draw when the partner signed in last', async () => {
    localStorage.setItem(AUDIENCE_KEY, 'partner');
    vi.spyOn(Math, 'random').mockReturnValue(0.2);
    ctl.auth = { user: null, loading: true };
    ctl.circle = { circle: null, partnerUid: null, loading: false, needsCircle: false };
    render(<App />);
    await settle();

    const status = within(screen.getByRole('main')).getByRole('status', { name: 'Loading QuickPic' });
    expect(status.querySelector('p[aria-hidden="true"]').textContent).toBe(PARTNER_GREETING);
    Math.random.mockRestore();
    localStorage.removeItem(AUDIENCE_KEY);
  });

  it('renders no Sign in control and no footer while auth is loading', async () => {
    ctl.auth = { user: null, loading: true };
    ctl.circle = { circle: null, partnerUid: null, loading: false, needsCircle: false };
    render(<App />);
    await settle();

    expect(screen.queryByRole('button', { name: /sign up \/ login/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/sign in/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
  });

  it('renders the logo image in the header', async () => {
    ctl.auth = { user: null, loading: false };
    ctl.circle = { circle: null, partnerUid: null, loading: false, needsCircle: false };
    render(<App />);
    await settle();

    const logo = screen.getByRole('banner').querySelector('img[src="/logo.webp"]');
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute('alt', '');
    expect(logo).toHaveClass('w-10', 'h-10', 'shrink-0');
  });

  it('names the app QuickPic in the header, sign-in prompt and footer', async () => {
    ctl.auth = { user: null, loading: false };
    ctl.circle = { circle: null, partnerUid: null, loading: false, needsCircle: false };
    render(<App />);
    await settle();

    expect(
      within(screen.getByRole('banner')).getByRole('heading', { level: 1, name: 'QuickPic' })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in to QuickPic' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/^QuickPic • /);
    expect(within(screen.getByRole('banner')).getByText('Little snaps, big love 💕')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Private live home screen photo sharing');
    expect(document.body).not.toHaveTextContent(/snap\s?it/i);
  });

  it('shows a skeleton card, not a spinner, while a lazy tab loads', async () => {
    render(
      <LazyTab loader={() => new Promise(() => {})} label="Memory Jar">
        {(Tab) => <Tab />}
      </LazyTab>
    );
    await settle();

    const status = screen.getByRole('status', { name: 'Loading Memory Jar' });
    expect(skeletons(status).length).toBeGreaterThan(0);
    expect(spinners(document.body)).toHaveLength(0);
  });
});
