import React from 'react';

/** Where the privacy policy is published. Play requires the app to link to it. */
export const PRIVACY_POLICY_URL = 'https://github.com/MonilSompura/quickpic/blob/main/PRIVACY.md';

/**
 * Opens the policy outside the app.
 *
 * `window.open` rather than letting the anchor navigate: in the Android WebView an
 * off-origin load is intercepted by Capacitor's `Bridge.launchIntent` and handed to
 * the system browser, so the WebView never leaves the app. In a browser it opens a
 * new tab. `noopener` keeps the opened page from reaching back into this one.
 *
 * @param {React.MouseEvent<HTMLAnchorElement>} event
 */
function openPolicy(event) {
  event.preventDefault();
  window.open(PRIVACY_POLICY_URL, '_blank', 'noopener');
}

/**
 * PrivacyPolicyLink — a small text link to the privacy policy.
 *
 * A real `<a href>` so it reads as a link to assistive tech and can still be
 * long-pressed or copied; the click is routed through `openPolicy`. `min-h-11`
 * gives the 44 px touch target the rest of the controls use.
 *
 * @param {object} props
 * @param {string} [props.className]
 */
export default function PrivacyPolicyLink({ className = '' }) {
  return (
    <a
      href={PRIVACY_POLICY_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={openPolicy}
      className={[
        'inline-flex items-center justify-center min-h-11 min-w-11 px-2 text-xs',
        'text-ink-400 underline underline-offset-2 hover:text-ink-200',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      Privacy policy
    </a>
  );
}
