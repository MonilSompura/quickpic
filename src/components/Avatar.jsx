import React, { useEffect, useState } from 'react';
import { avatarDataUrl } from '../utils/avatar';

/**
 * Avatar
 *
 * A profile picture that cannot fail to render.
 *
 * WHY THIS EXISTS. Until Google sign-in arrived, `user.avatar` was always a locally
 * generated identicon data URL — it could not fail, so a bare `<img>` was perfectly
 * safe and two of them were written that way. Google changed that: `photoURL` is a
 * remote `lh3.googleusercontent.com` URL, and a remote URL has failure modes a data
 * URL does not.
 *
 * The one that actually bites is the REFERRER. Google's avatar CDN rejects requests
 * whose referrer it does not like, and a Capacitor WebView serves the app from
 * `https://localhost`, which is exactly the kind of origin that earns a 403. The
 * result was an `<img>` that resolved to nothing, with no fallback behind it — a
 * profile photo that silently vanished for Google accounts while working fine for
 * email ones.
 *
 * So this component does two things a bare `<img>` did not:
 *
 *   1. `referrerPolicy="no-referrer"` — sends no referrer at all, which is what
 *      Google's CDN wants and is also the more private choice.
 *   2. Falls back to the generated identicon on any load error, so a blocked,
 *      rate-limited, or offline avatar degrades to the same picture the app used
 *      before rather than to empty space.
 *
 * The fallback is derived from the uid, so it is stable — the same person always gets
 * the same identicon, and it never needs the network.
 *
 * @param {Object} props
 * @param {{ uid?: string, avatar?: string, name?: string }} props.user
 * @param {string} [props.className]
 * @param {number} [props.size] pixel size, used for the intrinsic attributes
 */
export default function Avatar({ user, className = '', size = 24 }) {
  const [failed, setFailed] = useState(false);

  const remote = user && typeof user.avatar === 'string' ? user.avatar : '';
  const uid = user && typeof user.uid === 'string' ? user.uid : '';

  // Reset when the person changes, so one user's failed avatar does not suppress the
  // next user's perfectly good one after a sign-out and sign-in.
  useEffect(() => {
    setFailed(false);
  }, [remote, uid]);

  const src = !failed && remote !== '' ? remote : avatarDataUrl(uid);

  return (
    <img
      src={src}
      // Decorative: every site that renders an avatar also renders the person's name
      // next to it, so announcing it again would just be noise.
      alt=""
      width={size}
      height={size}
      // See the header — this is the fix for Google's CDN refusing WebView referrers.
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
