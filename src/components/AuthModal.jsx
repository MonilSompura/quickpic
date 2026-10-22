import React, { useId, useState } from 'react';
import { signUp, signIn, signInWithGoogle } from '../utils/firebaseService';
import { validatePassword } from '../utils/securityValidator';
import { isIndexedDbError } from '../utils/storageErrors';
import { avatarDataUrl, randomAvatarSeed } from '../utils/avatar';
import { ShieldCheck, UserPlus, LogIn, Lock, Mail, User, X, Sparkles, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { Button, IconButton, Modal } from './ui';

/**
 * Human-readable copy for the Firebase Auth error codes users actually hit.
 *
 * Firebase rejections carry messages like
 * `Firebase: Error (auth/invalid-credential).`, which was surfaced verbatim.
 * Requirement 5.7 asks for the real reason to be shown, and it still is — this
 * only translates the code into something a person can act on, falling back to
 * the raw message for anything unmapped so no failure is ever swallowed.
 */
const AUTH_ERROR_MESSAGES = {
  'auth/invalid-email': 'That email address does not look right. Check it and try again.',
  'auth/missing-email': 'Enter your email address.',
  'auth/email-already-in-use':
    'An account already exists for that email. Switch to Log In instead.',
  'auth/weak-password': 'Passwords need to be at least 6 characters.',
  'auth/invalid-credential': 'That email and password do not match. Check both and try again.',
  'auth/wrong-password': 'That password is not correct.',
  'auth/user-not-found': 'No account exists for that email. Sign up to create one.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/network-request-failed':
    'Could not reach Firebase. Check your connection and try again.',
  'auth/operation-not-allowed':
    'Email and password sign-in is not enabled for this Firebase project.',
  'auth/api-key-not-valid':
    'This build is misconfigured: the Firebase API key is not valid.',
  'auth/popup-closed-by-user': 'Google sign-in was closed before it finished.',
  'auth/cancelled-popup-request': 'Google sign-in was closed before it finished.',
  'auth/popup-blocked':
    'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.',
  'auth/unauthorized-domain':
    'This domain is not authorized for Google sign-in. Add it under Firebase Authentication → Settings → Authorized domains.',
};

/** Shown when the browser's IndexedDB storage failed under the auth call. */
const STORAGE_ERROR_MESSAGE =
  'Your browser blocked local storage for a moment. Please try again — if it keeps happening, reload the page.';

/**
 * Maps a Firebase Auth rejection onto user-facing copy.
 *
 * @param {unknown} error
 * @returns {string}
 */
function describeAuthError(error) {
  // Covers raw IndexedDB errors and an `auth/internal-error` that wraps one.
  if (isIndexedDbError(error)) {
    return STORAGE_ERROR_MESSAGE;
  }
  const code = error && typeof error === 'object' ? error.code : undefined;
  if (code && AUTH_ERROR_MESSAGES[code]) {
    return AUTH_ERROR_MESSAGES[code];
  }
  // Some codes arrive only inside the message text; match on that as a fallback.
  const message = error && error.message ? String(error.message) : '';
  const matched = Object.keys(AUTH_ERROR_MESSAGES).find((key) => message.includes(key));
  if (matched) {
    return AUTH_ERROR_MESSAGES[matched];
  }
  return message || 'Authentication failed. Please check your credentials.';
}

export default function AuthModal({ isOpen, onClose, onAuthSuccess }) {
  const [mode, setMode] = useState('signup'); // 'signup' | 'login'
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  // Tracked separately from `loading` so the Google button and the email submit button
  // each show their own progress, and so one being busy disables the other without
  // either claiming to be the thing that is running.
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState(null);
  const [avatarSeed, setAvatarSeed] = useState(() => randomAvatarSeed());
  const titleId = useId();

  const pwdValidation = validatePassword(password);

  /**
   * Signs in with Google.
   *
   * There is no sign-up/sign-in distinction to make here: Google returns an
   * authenticated user either way, and `signInWithGoogle` creates the profile document
   * when it is the first time. So this ignores `mode` entirely rather than branching on
   * a choice the provider has already made.
   *
   * A cancelled account chooser rejects, which lands in the same error path as a real
   * failure — `describeAuthError` keeps that readable rather than leaking a raw code.
   */
  const handleGoogle = async () => {
    setError(null);
    setGoogleLoading(true);

    try {
      const user = await signInWithGoogle();
      setGoogleLoading(false);
      onAuthSuccess(user);
      onClose();
    } catch (err) {
      setGoogleLoading(false);
      setError(describeAuthError(err));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    // Sign-up requires a display name before we go any further.
    if (mode === 'signup' && !name.trim()) {
      setError('Please enter your full name');
      return;
    }

    // Reject empty or whitespace-only required fields BEFORE calling Firebase
    // Auth, naming the missing field, and leave the entered values in the form
    // so the user can correct them (Requirement 5.5).
    if (!email.trim()) {
      setError('Email is required');
      return;
    }
    if (!password.trim()) {
      setError('Password is required');
      return;
    }

    // Sign-up also enforces the password strength policy.
    if (mode === 'signup' && !pwdValidation.valid) {
      setError(pwdValidation.message);
      return;
    }

    setLoading(true);

    try {
      // Establish a session only on a real Firebase success. The email is
      // passed through exactly as entered — the service never HTML-escapes it
      // (Requirement 5.4). There is no demo-mode branch (Requirement 5.2).
      const user =
        mode === 'signup'
          ? // Pass the seed the picker is actually previewing, so the avatar the
            // user chose (and possibly randomized) is the avatar they get.
            await signUp(email, password, name, avatarSeed)
          : await signIn(email, password);

      setLoading(false);
      onAuthSuccess(user);
      onClose();
      // Reset the form only after a confirmed sign-in.
      setName('');
      setEmail('');
      setPassword('');
    } catch (err) {
      // Surface the real Firebase rejection reason and stay on the current
      // (sign-in) view without establishing a session (Requirement 5.7). The
      // entered values are retained.
      setLoading(false);
      setError(describeAuthError(err));
    }
  };

  return (
    <Modal open={Boolean(isOpen)} onClose={onClose} labelledBy={titleId} panelClassName="p-6 space-y-5">
        {/* Header with Close */}
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center space-x-2">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-tr from-brand-400 via-brand-500 to-blush-600 flex items-center justify-center shadow-lg shadow-brand-500/30">
              <ShieldCheck size={20} className="text-white fill-white/20" />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-bold text-ink-100">
                {mode === 'signup' ? 'Create Account' : 'Welcome Back'}
              </h3>
              <p className="text-xs text-ink-400">
                Private and encrypted
              </p>
            </div>
          </div>

          <IconButton aria-label="Close" icon={<X />} size="sm" onClick={onClose} />
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-2 gap-2 p-1 bg-black/40 rounded-pill border border-white/10">
          <Button
            size="md"
            variant={mode === 'signup' ? 'primary' : 'ghost'}
            aria-pressed={mode === 'signup'}
            icon={<UserPlus />}
            onClick={() => { setMode('signup'); setError(null); }}
          >
            Sign Up
          </Button>

          <Button
            size="md"
            variant={mode === 'login' ? 'primary' : 'ghost'}
            aria-pressed={mode === 'login'}
            icon={<LogIn />}
            onClick={() => { setMode('login'); setError(null); }}
          >
            Log In
          </Button>
        </div>

        {/* Error Alert */}
        {error && (
          <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-start space-x-2">
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Auth Form */}
        {/* Google — the primary way in.

            It sits ABOVE the email form and outside it deliberately: a button inside a
            `<form>` defaults to `type="submit"`, so a mis-typed one here would submit
            empty credentials instead of opening the account chooser.

            Shown on every platform: the packaged app runs the NATIVE Google flow and
            browsers run Firebase's popup flow. */}
        <Button
          variant="secondary"
          size="lg"
          fullWidth="mobile"
          onClick={handleGoogle}
          disabled={loading}
          loading={googleLoading}
          icon={
            // Google's mark, inline rather than a remote asset so it renders offline and
            // sends nothing to a third party just to draw a button.
            <svg width="16" height="16" viewBox="0 0 18 18">
              <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92a8.78 8.78 0 0 0 2.68-6.62z" />
              <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26A5.4 5.4 0 0 1 9 14.42a5.42 5.42 0 0 1-5.09-3.75H.96v2.34A9 9 0 0 0 9 18z" />
              <path fill="#FBBC05" d="M3.91 10.67a5.41 5.41 0 0 1 0-3.34V4.99H.96a9 9 0 0 0 0 8.02l2.95-2.34z" />
              <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.99l2.95 2.34A5.42 5.42 0 0 1 9 3.58z" />
            </svg>
          }
        >
          {googleLoading ? 'Opening Google…' : 'Continue with Google'}
        </Button>

        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-white/10" />
          <span className="text-xs text-ink-400 font-semibold">or use email</span>
          <span className="h-px flex-1 bg-white/10" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          
          {/* Avatar Selection on Sign Up */}
          {mode === 'signup' && (
            <div className="flex items-center space-x-3 bg-white/5 p-3 rounded-2xl border border-white/10">
              <img
                src={avatarDataUrl(avatarSeed)}
                alt="Avatar Preview"
                className="w-12 h-12 rounded-full border-2 border-brand-400/50 bg-ink-900 object-cover"
              />
              <div className="flex-1">
                <p className="text-xs font-semibold text-ink-200">Your Avatar</p>
                <p className="text-xs text-ink-400">Generated on this device</p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setAvatarSeed(randomAvatarSeed())}>
                Randomize
              </Button>
            </div>
          )}

          {/* Full Name field (Sign Up only) */}
          {mode === 'signup' && (
            <div className="space-y-1">
              <label className="text-xs font-semibold text-ink-300 flex items-center space-x-1">
                <User size={12} className="text-brand-400" />
                <span>Full Name</span>
              </label>
              <input
                type="text"
                placeholder="Alex Morgan"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
                required={mode === 'signup'}
              />
            </div>
          )}

          {/* Email Address */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-ink-300 flex items-center space-x-1">
              <Mail size={12} className="text-brand-400" />
              <span>Email Address</span>
            </label>
            <input
              type="email"
              placeholder="alex@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400 font-mono"
              required
            />
          </div>

          {/* Password */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-ink-300 flex items-center space-x-1 justify-between">
              <span className="flex items-center space-x-1">
                <Lock size={12} className="text-brand-400" />
                <span>Password</span>
              </span>
              {mode === 'signup' && password && (
                <span className={`text-xs ${
                  pwdValidation.score >= 3 ? 'text-emerald-400' : pwdValidation.score === 2 ? 'text-amber-400' : 'text-red-400'
                }`}>
                  {pwdValidation.message}
                </span>
              )}
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full min-h-11 bg-black/40 border border-white/10 rounded-xl px-3 py-2 pr-12 text-xs text-white placeholder-ink-400 font-mono"
                required
              />
              <IconButton
                aria-label="Show password"
                pressed={showPassword}
                size="sm"
                icon={showPassword ? <EyeOff /> : <Eye />}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-0 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-200"
              />
            </div>
          </div>

          {/* Password meter for signup */}
          {mode === 'signup' && password.length > 0 && (
            <div className="space-y-1">
              <div className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden flex">
                <div
                  className={`h-full transition-all duration-300 ${
                    pwdValidation.score >= 4
                      ? 'w-full bg-emerald-500'
                      : pwdValidation.score === 3
                      ? 'w-3/4 bg-emerald-400'
                      : pwdValidation.score === 2
                      ? 'w-1/2 bg-amber-400'
                      : 'w-1/4 bg-red-500'
                  }`}
                />
              </div>
            </div>
          )}

          {/* What the app can actually assert. The previous badge claimed
              "Input Sanitized & Encrypted" and "TLS 1.3 / AES-256" — specific
              cryptographic guarantees this client neither chooses nor can verify.
              Stating what is true is more useful than a security-theatre label. */}
          <div className="p-2.5 rounded-xl bg-brand-500/10 border border-brand-500/20 text-xs text-brand-300 flex items-center space-x-1">
            <ShieldCheck size={13} className="text-brand-400 shrink-0" />
            <span>Your password is never stored by QuickPic, and only your circle can see your photos.</span>
          </div>

          {/* Submit Button */}
          <Button type="submit" size="lg" fullWidth="mobile" loading={loading} icon={<Sparkles />}>
            {loading ? 'Processing...' : mode === 'signup' ? 'Complete Security Sign Up' : 'Secure Log In'}
          </Button>
        </form>
    </Modal>
  );
}
