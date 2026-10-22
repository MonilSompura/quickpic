import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import Avatar from './Avatar.jsx';

/**
 * Tests for the avatar fallback.
 *
 * These exist because of a real regression. Adding Google sign-in changed
 * `user.avatar` from a locally generated identicon data URL — which cannot fail — into
 * a remote `lh3.googleusercontent.com` URL, which can. The two `<img>` tags rendering
 * it had no error handling, so a blocked or rate-limited Google avatar rendered as
 * nothing at all and the profile photo simply vanished for Google accounts.
 *
 * So the assertions below are about the failure path, not the happy one.
 */

afterEach(cleanup);

const GOOGLE_USER = {
  uid: 'u1',
  name: 'Anisha',
  avatar: 'https://lh3.googleusercontent.com/a/whatever',
};

describe('Avatar', () => {
  it('shows the provider photo when it loads', () => {
    render(<Avatar user={GOOGLE_USER} />);
    expect(screen.getByRole('presentation', { hidden: true })).toHaveAttribute(
      'src',
      GOOGLE_USER.avatar
    );
  });

  it('falls back to a generated identicon when the remote photo fails', () => {
    render(<Avatar user={GOOGLE_USER} />);
    const image = screen.getByRole('presentation', { hidden: true });

    fireEvent.error(image);

    // Still an image, and now a local data URL rather than empty space.
    const after = screen.getByRole('presentation', { hidden: true });
    expect(after.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
  });

  it('sends no referrer, which is what Google\'s avatar CDN requires', () => {
    // A WebView serves this app from https://localhost, and that referrer earns a 403
    // from Google's CDN. This attribute is the fix, so it is worth pinning.
    render(<Avatar user={GOOGLE_USER} />);
    expect(screen.getByRole('presentation', { hidden: true })).toHaveAttribute(
      'referrerpolicy',
      'no-referrer'
    );
  });

  it('uses the identicon immediately when there is no provider photo', () => {
    render(<Avatar user={{ uid: 'u2', name: 'Someone', avatar: '' }} />);
    expect(screen.getByRole('presentation', { hidden: true }).getAttribute('src')).toMatch(
      /^data:image\/svg\+xml/
    );
  });

  it('renders something even for a missing user, rather than an empty src', () => {
    render(<Avatar user={null} />);
    const image = screen.getByRole('presentation', { hidden: true });
    expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
  });

  it('retries the remote photo when the person changes', () => {
    const { rerender } = render(<Avatar user={GOOGLE_USER} />);
    fireEvent.error(screen.getByRole('presentation', { hidden: true }));
    expect(screen.getByRole('presentation', { hidden: true }).getAttribute('src')).toMatch(
      /^data:/
    );

    // A different account's avatar must not inherit the previous one's failure.
    rerender(
      <Avatar user={{ uid: 'u9', name: 'Other', avatar: 'https://example.invalid/b.jpg' }} />
    );
    expect(screen.getByRole('presentation', { hidden: true })).toHaveAttribute(
      'src',
      'https://example.invalid/b.jpg'
    );
  });

  it('is decorative, so it is not announced twice alongside the name', () => {
    render(<Avatar user={GOOGLE_USER} />);
    expect(screen.getByRole('presentation', { hidden: true })).toHaveAttribute('alt', '');
  });
});
