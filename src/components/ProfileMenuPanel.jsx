import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Copy,
  Check,
  LogOut,
  Mail,
  UserCircle,
  Users,
  Hash,
  X,
} from 'lucide-react';
import Avatar from './Avatar';
import PrivacyPolicyLink from './PrivacyPolicyLink';
import { Button, IconButton, Sheet } from './ui';
import {
  getNotificationStatus,
  openNotificationSettings,
} from '../utils/widgetCache';

/**
 * ProfileMenuPanel — the dropdown body behind the header avatar: who you are
 * signed in as, your circle and invite code, notification status, the privacy
 * policy link, and sign-out.
 *
 * Loaded on demand by `ProfileMenu` and mounted only while the menu is open.
 * Renders a `Sheet anchor="top-end"` dropdown under `anchorRef`.
 *
 * @param {object} props
 * @param {{ uid: string, name: string, email: string, avatar: string }} props.user
 * @param {Object|null} props.circle the user's circle, if any
 * @param {string|null} props.partnerUid the other member's uid, or null if alone
 * @param {{ current: HTMLElement|null }} [props.anchorRef] the menu trigger
 * @param {() => void} props.onClose closes the menu
 * @param {() => void} props.onSignOut
 */
export default function ProfileMenuPanel({
  user,
  circle,
  partnerUid,
  anchorRef,
  onClose,
  onSignOut,
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(null);
  const [notificationStatus, setNotificationStatus] = useState(null);
  const [notificationStatusLoading, setNotificationStatusLoading] = useState(true);
  const copiedTimerRef = useRef(null);

  // Clear any pending "Copied!" reset on unmount so it cannot update state after
  // the panel has gone.
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    []
  );

  // Read the REAL platform status on mount; the panel mounts each time the menu
  // opens. The native bridge checks the Android runtime permission, app-level
  // toggle, and SnapIt channel separately; the browser reports its site permission. This makes the most common silent push
  // failure visible without adb or devtools.
  useEffect(() => {
    let active = true;
    void getNotificationStatus().then((status) => {
      if (active) {
        setNotificationStatus(status);
        setNotificationStatusLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const openNotifications = useCallback(async () => {
    await openNotificationSettings();
    // The Android settings screen is outside the app; status is re-read the next time
    // the menu opens. On web, requesting a still-default permission resolves here.
    const status = await getNotificationStatus();
    setNotificationStatus(status);
  }, []);

  const copyInviteCode = useCallback(async () => {
    const code = circle && circle.inviteCode ? circle.inviteCode : '';
    if (!code) return;
    setCopyError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(code);
    } catch {
      // Report honestly rather than showing a false "Copied!".
      setCopyError(`Copy failed — your code is ${code}`);
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 2000);
  }, [circle]);

  const notificationsOn = Boolean(notificationStatus && notificationStatus.enabled);

  return (
    // Solid surface (from `Sheet`), not `glass-panel`: this dropdown sits over the
    // photo preview, and the invite code must be readable character by character.
    <Sheet open onClose={onClose} label="Your profile" anchor="top-end" anchorRef={anchorRef}>
      <div className="space-y-4">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-3 min-w-0">
            <Avatar
              user={user}
              size={48}
              className="w-12 h-12 rounded-full border-2 border-brand-400/40 bg-ink-900 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-sm font-bold text-ink-100 truncate">{user.name}</p>
              <p className="text-xs text-ink-400 truncate flex items-center space-x-1">
                <Mail size={11} className="shrink-0" />
                <span className="truncate">{user.email || 'No email on file'}</span>
              </p>
            </div>
          </div>
          <IconButton
            onClick={onClose}
            aria-label="Close profile"
            size="sm"
            className="-mt-2 -mr-2 text-ink-400 hover:text-ink-200"
            icon={<X />}
          />
        </div>

        <div className="space-y-2 pt-1 border-t border-white/10">
          <p className="text-xs font-semibold text-ink-400 uppercase tracking-wider pt-2">
            Your circle
          </p>
          {circle ? (
            <>
              <div className="flex items-center space-x-2 text-xs text-ink-200">
                <Users size={12} className="text-brand-400 shrink-0" />
                <span className="truncate">{circle.name}</span>
                <span className="text-xs text-ink-400 shrink-0">
                  {partnerUid ? '2 of 2' : '1 of 2'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center space-x-2 min-w-0">
                  <Hash size={12} className="text-ink-400 shrink-0" />
                  <span className="text-xs font-mono tracking-widest text-ink-200">
                    {circle.inviteCode}
                  </span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={copyInviteCode}
                  icon={copied ? <Check className="text-emerald-400" /> : <Copy />}
                  className="shrink-0"
                >
                  {copied ? <span className="text-emerald-400">Copied</span> : 'Copy'}
                </Button>
              </div>
              {copyError && <p className="text-xs text-amber-300">{copyError}</p>}
              {!partnerUid && (
                <p className="text-xs text-ink-400">
                  Share this code so your partner can join.
                </p>
              )}
            </>
          ) : (
            <p className="text-xs text-ink-400 flex items-center space-x-1.5">
              <UserCircle size={12} className="shrink-0" />
              <span>You&apos;re not in a circle yet.</span>
            </p>
          )}
        </div>

        <div className="pt-1 border-t border-white/10">
          <Button
            variant="secondary"
            fullWidth
            onClick={openNotifications}
            disabled={notificationStatusLoading}
            icon={notificationsOn ? <Bell /> : <BellOff />}
            // `!` swaps the secondary tone for the status tone and left-aligns the two lines.
            className={`!justify-start !rounded-xl py-2 text-left font-normal ${
              notificationsOn
                ? '!bg-emerald-500/10 !border-emerald-500/20 !text-emerald-200'
                : '!bg-amber-500/10 !border-amber-500/25 !text-amber-200 hover:!bg-amber-500/15'
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold">
                {notificationStatusLoading
                  ? 'Checking notifications...'
                  : notificationsOn
                    ? 'Notifications are on'
                    : 'Notifications are off'}
              </span>
              <span className="block text-xs opacity-75">
                {notificationsOn
                  ? 'New snaps can alert this device.'
                  : notificationStatus && notificationStatus.platform === 'web' &&
                      typeof Notification !== 'undefined' &&
                      Notification.permission === 'denied'
                    ? 'Allow QuickPic in your browser site settings.'
                    : 'Tap to enable or open settings.'}
              </span>
            </span>
          </Button>
        </div>

        <div className="flex justify-center">
          <PrivacyPolicyLink />
        </div>

        <Button
          variant="danger"
          fullWidth
          icon={<LogOut />}
          onClick={() => {
            onClose();
            onSignOut();
          }}
        >
          Sign out
        </Button>
      </div>
    </Sheet>
  );
}
