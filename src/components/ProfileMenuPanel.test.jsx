import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../utils/widgetCache', () => ({
  getNotificationStatus: vi.fn(() => Promise.resolve({ enabled: true, platform: 'web' })),
  openNotificationSettings: vi.fn(() => Promise.resolve()),
}));

import ProfileMenuPanel from './ProfileMenuPanel.jsx';
import { PRIVACY_POLICY_URL } from './PrivacyPolicyLink.jsx';

/**
 * The privacy policy link is a Google Play requirement, so its target, its safe
 * opening, and its place in the menu are pinned here.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const USER = { uid: 'u1', name: 'Anisha', email: 'a@example.com', avatar: '' };

function renderPanel(overrides = {}) {
  const props = {
    user: USER,
    circle: null,
    partnerUid: null,
    onClose: vi.fn(),
    onSignOut: vi.fn(),
    ...overrides,
  };
  render(<ProfileMenuPanel {...props} />);
  return props;
}

describe('ProfileMenuPanel privacy policy link', () => {
  it('points at the published policy with a safe rel', async () => {
    renderPanel();
    const link = await screen.findByRole('link', { name: 'Privacy policy' });

    expect(PRIVACY_POLICY_URL).toBe(
      'https://github.com/MonilSompura/quickpic/blob/main/PRIVACY.md'
    );
    expect(link).toHaveAttribute('href', PRIVACY_POLICY_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // 44 px touch target, matching the shared control sizes.
    expect(link).toHaveClass('min-h-11', 'min-w-11');
  });

  it('opens the policy externally without navigating the app away', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const props = renderPanel();
    const link = await screen.findByRole('link', { name: 'Privacy policy' });

    // `fireEvent.click` returns false when the default action was prevented.
    const notPrevented = fireEvent.click(link);

    expect(notPrevented).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(PRIVACY_POLICY_URL, '_blank', 'noopener');
    expect(props.onSignOut).not.toHaveBeenCalled();
  });

  it('comes before Sign out', async () => {
    renderPanel();
    const dialog = await screen.findByRole('dialog');
    const link = within(dialog).getByRole('link', { name: 'Privacy policy' });
    const signOut = within(dialog).getByRole('button', { name: 'Sign out' });

    expect(
      link.compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
