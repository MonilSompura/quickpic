import React, { useCallback, useRef, useState } from 'react';
import Avatar from './Avatar';
import { LazyOverlay } from './lazy';
import { IconButton } from './ui';
import { importProfileMenuPanel } from '../lazyImports';

export { importProfileMenuPanel };

/**
 * ProfileMenu — the account panel behind the header avatar.
 *
 * Before this there was no way to see who you were signed in as: the header showed
 * an avatar and a display name, and the only control was a bare sign-out icon. Your
 * email, your circle, and the invite code were all invisible once you were past
 * onboarding — so if you forgot which account you used, or needed the code again to
 * pair, there was nowhere to look.
 *
 * Opens on avatar click. The panel body lives in `ProfileMenuPanel`, loaded only
 * once the menu is first opened; it renders a `Sheet anchor="top-end"` under the
 * trigger, which owns Escape, outside-tap close, the focus trap, and focus return.
 *
 * @param {object} props
 * @param {{ uid: string, name: string, email: string, avatar: string }} props.user
 * @param {Object|null} props.circle the user's circle, if any
 * @param {string|null} props.partnerUid the other member's uid, or null if alone
 * @param {() => void} props.onSignOut
 */
export default function ProfileMenu({ user, circle, partnerUid, onSignOut }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const close = useCallback(() => setOpen(false), []);

  if (!user) {
    return null;
  }

  return (
    <>
      <IconButton
        ref={triggerRef}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Your profile"
        title="Your profile"
        size="sm"
        variant="solid"
        className="!rounded-full"
        icon={<Avatar user={user} className="w-6 h-6 rounded-full" />}
      />

      {open && (
        <LazyOverlay loader={importProfileMenuPanel} label="your profile">
          {(ProfileMenuPanel) => (
            <ProfileMenuPanel
              user={user}
              circle={circle}
              partnerUid={partnerUid}
              anchorRef={triggerRef}
              onClose={close}
              onSignOut={onSignOut}
            />
          )}
        </LazyOverlay>
      )}
    </>
  );
}
