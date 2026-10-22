import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import AuthModal from './AuthModal';

// The auth surface must talk to Firebase Auth only through the Firestore-only
// service layer. Mock it so the tests exercise AuthModal's own logic (guards,
// session establishment, error surfacing) without a live Firebase project.
vi.mock('../utils/firebaseService', () => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

// Browser by default; the Google button cases set the platform per test.
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn(() => false) },
}));

import { signUp, signIn, signInWithGoogle } from '../utils/firebaseService';
import { Capacitor } from '@capacitor/core';

function renderModal(overrides = {}) {
  const props = {
    isOpen: true,
    onClose: vi.fn(),
    onAuthSuccess: vi.fn(),
    ...overrides,
  };
  render(<AuthModal {...props} />);
  return props;
}

function switchToLogIn() {
  fireEvent.click(screen.getByRole('button', { name: /^log in$/i }));
}

// The modal portals to document.body, so the form is found on the document.
// Submit the form directly so the test exercises handleSubmit's own field
// guards rather than the browser's native `required`/`type=email` constraint
// validation (which jsdom applies on a button click).
function submitForm() {
  fireEvent.submit(document.querySelector('form'));
}

function setEmail(value) {
  fireEvent.change(screen.getByPlaceholderText('alex@example.com'), { target: { value } });
}

function setPassword(value) {
  fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value } });
}

describe('AuthModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Capacitor.isNativePlatform.mockReturnValue(false);
  });

  // Google sign-in is offered on every platform, above the divider and the email form.
  it.each([
    ['web', false],
    ['native', true],
  ])('renders Google, then the divider, then the email form on %s', (_label, native) => {
    Capacitor.isNativePlatform.mockReturnValue(native);
    renderModal();

    const google = screen.getByRole('button', { name: /continue with google/i });
    const divider = screen.getByText(/or use email/i);
    const emailInput = screen.getByPlaceholderText('alex@example.com');
    expect(google.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(emailInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('calls signInWithGoogle from the web Google button and establishes the session', async () => {
    signInWithGoogle.mockResolvedValue({ uid: 'uid-g', name: 'Gee' });
    const { onAuthSuccess, onClose } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: /continue with google/i }));

    await waitFor(() => expect(onAuthSuccess).toHaveBeenCalledWith({ uid: 'uid-g', name: 'Gee' }));
    expect(signInWithGoogle).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ['auth/popup-closed-by-user', /closed before it finished/i],
    ['auth/cancelled-popup-request', /closed before it finished/i],
    ['auth/popup-blocked', /allow pop-ups/i],
    ['auth/unauthorized-domain', /authorized domains/i],
  ])('maps %s from the Google popup to readable copy', async (code, copy) => {
    const error = new Error(`Firebase: Error (${code}).`);
    error.code = code;
    signInWithGoogle.mockRejectedValue(error);
    const { onAuthSuccess } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: /continue with google/i }));

    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(screen.queryByText(code, { exact: false })).not.toBeInTheDocument();
    expect(onAuthSuccess).not.toHaveBeenCalled();
  });

  afterEach(() => {
    cleanup();
  });

  // Requirement 5.5
  it('rejects an empty email without calling Firebase Auth and retains entered values', async () => {
    renderModal();
    switchToLogIn();

    setPassword('secret123');
    submitForm();

    expect(await screen.findByText(/email is required/i)).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
    // Entered password is retained.
    expect(screen.getByPlaceholderText('••••••••')).toHaveValue('secret123');
  });

  // Requirement 5.5 — whitespace-only email is treated as missing.
  it('rejects a whitespace-only email without calling Firebase Auth', async () => {
    renderModal();
    switchToLogIn();

    setEmail('   ');
    setPassword('secret123');
    submitForm();

    expect(await screen.findByText(/email is required/i)).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  // Requirement 5.5 — whitespace-only password is treated as missing and named.
  it('rejects a whitespace-only password without calling Firebase Auth and retains the email', async () => {
    renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('   ');
    submitForm();

    expect(await screen.findByText(/password is required/i)).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('alex@example.com')).toHaveValue('alex@example.com');
  });

  // Requirement 5.4 — email is passed to Firebase Auth exactly as entered, with
  // no HTML-escaping of email-legal special characters (defect A7).
  it('passes the email to Firebase Auth exactly as entered, unescaped', async () => {
    signIn.mockResolvedValue({ uid: 'uid-1', name: 'Alex' });
    const { onAuthSuccess, onClose } = renderModal();
    switchToLogIn();

    const rawEmail = "o'brien&co/x@example.com";
    setEmail(rawEmail);
    setPassword('secret123');
    submitForm();

    await waitFor(() => expect(signIn).toHaveBeenCalledWith(rawEmail, 'secret123'));
    // Requirement 5.6 — a session is established on Firebase success.
    await waitFor(() => expect(onAuthSuccess).toHaveBeenCalledWith({ uid: 'uid-1', name: 'Alex' }));
    expect(onClose).toHaveBeenCalled();
  });

  // Requirement 5.7 — Firebase rejection is surfaced, no session, stays on view.
  //
  // A recognized Firebase code is translated into plain language rather than shown
  // as the raw SDK string (`Firebase: Error (auth/wrong-password).`). It is still
  // the real reason — just legible. The next test pins down that anything
  // unrecognized is passed through verbatim, so no failure is ever swallowed.
  it('surfaces the Firebase rejection reason and establishes no session', async () => {
    signIn.mockRejectedValue(new Error('Firebase: The password is invalid (auth/wrong-password).'));
    const { onAuthSuccess, onClose } = renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('wrongpass');
    submitForm();

    expect(await screen.findByText(/that password is not correct/i)).toBeInTheDocument();
    expect(onAuthSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // Still on the log-in view.
    expect(screen.getByRole('button', { name: /secure log in/i })).toBeInTheDocument();
  });

  it('maps a Firebase error carried on the code property', async () => {
    const error = new Error('Firebase: Error (auth/invalid-credential).');
    error.code = 'auth/invalid-credential';
    signIn.mockRejectedValue(error);
    renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('nope');
    submitForm();

    expect(
      await screen.findByText(/that email and password do not match/i)
    ).toBeInTheDocument();
  });

  it.each([
    ['the Auth SDK hidden-page error', new Error('Database is closing/hidden')],
    [
      'the raw IDBDatabase error',
      new Error(
        "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing."
      ),
    ],
    [
      'auth/internal-error wrapping IndexedDB',
      Object.assign(new Error('Firebase: IndexedDB transaction failed (auth/internal-error).'), {
        code: 'auth/internal-error',
      }),
    ],
    ['a Firebase idb code', Object.assign(new Error('Error thrown when opening storage.'), { code: 'app/idb-open' })],
  ])('maps %s to the friendly storage message', async (_label, error) => {
    signIn.mockRejectedValue(error);
    const { onAuthSuccess } = renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('secret123');
    submitForm();

    expect(
      await screen.findByText(/your browser blocked local storage for a moment/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/IDBDatabase|closing/i)).not.toBeInTheDocument();
    expect(onAuthSuccess).not.toHaveBeenCalled();
  });

  it('keeps the raw message for an auth/internal-error unrelated to storage', async () => {
    signIn.mockRejectedValue(
      Object.assign(new Error('Firebase: Error (auth/internal-error).'), { code: 'auth/internal-error' })
    );
    renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('secret123');
    submitForm();

    expect(await screen.findByText('Firebase: Error (auth/internal-error).')).toBeInTheDocument();
  });

  it('passes an unrecognized rejection through verbatim', async () => {
    signIn.mockRejectedValue(new Error('Something entirely unexpected happened'));
    renderModal();
    switchToLogIn();

    setEmail('alex@example.com');
    setPassword('secret123');
    submitForm();

    expect(
      await screen.findByText('Something entirely unexpected happened')
    ).toBeInTheDocument();
  });

  // Requirement 5.6 — successful sign-up establishes a session.
  it('establishes a session on successful sign-up', async () => {
    signUp.mockResolvedValue({ uid: 'uid-2', name: 'Sam' });
    const { onAuthSuccess } = renderModal();

    fireEvent.change(screen.getByPlaceholderText('Alex Morgan'), { target: { value: 'Sam' } });
    setEmail('sam@example.com');
    setPassword('Str0ng!pass');
    submitForm();

    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith(
        'sam@example.com',
        'Str0ng!pass',
        'Sam',
        // The avatar seed the picker is previewing is now passed through, so the
        // avatar the user was shown is the avatar they actually get.
        expect.stringMatching(/.+/)
      )
    );
    await waitFor(() => expect(onAuthSuccess).toHaveBeenCalledWith({ uid: 'uid-2', name: 'Sam' }));
  });

  it('passes the randomized avatar seed through to signUp', async () => {
    signUp.mockResolvedValue({ uid: 'uid-3', name: 'Kai' });
    renderModal();

    // Capture the seed implied by the preview, randomize, and confirm the seed
    // actually changes — the Randomize control used to have no effect at all.
    const previewBefore = screen.getByAltText('Avatar Preview').getAttribute('src');
    fireEvent.click(screen.getByRole('button', { name: /randomize/i }));
    const previewAfter = screen.getByAltText('Avatar Preview').getAttribute('src');
    expect(previewAfter).not.toBe(previewBefore);

    fireEvent.change(screen.getByPlaceholderText('Alex Morgan'), { target: { value: 'Kai' } });
    setEmail('kai@example.com');
    setPassword('Str0ng!pass');
    submitForm();

    await waitFor(() => expect(signUp).toHaveBeenCalledTimes(1));
    const seed = signUp.mock.calls[0][3];
    expect(typeof seed).toBe('string');
    expect(seed.length).toBeGreaterThan(0);
    // The seed must be the one the preview is rendering.
    const { avatarDataUrl } = await import('../utils/avatar.js');
    expect(avatarDataUrl(seed)).toBe(previewAfter);
  });

  // Requirements 7.4, 7.5 — the shared Modal provides the dialog semantics and close paths.
  it('is a labelled modal dialog that closes on Escape and on the Close button', () => {
    const { onClose } = renderModal();

    const dialog = screen.getByRole('dialog', { name: /create account/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders nothing while closed', () => {
    renderModal({ isOpen: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('toggles password visibility from the Show password button', () => {
    renderModal();
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByPlaceholderText('••••••••')).toHaveAttribute('type', 'password');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByPlaceholderText('••••••••')).toHaveAttribute('type', 'text');
  });
});
