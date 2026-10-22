import React from 'react';
import { REACTION_EMOJIS } from '../utils/firebaseService';

/**
 * ReactionBar — the emoji reaction control, shared by the home preview and the
 * archive detail view.
 *
 * Presentational only: it receives the current reactions and a handler, so both
 * surfaces render identically and neither owns any reaction logic.
 *
 * Two distinct things are shown, which matters for a two-person app:
 *
 *  - **What your partner left**, as static emoji. Read-only — the security rules
 *    only let you write your own key, and the UI reflects that rather than
 *    offering a control that would be rejected.
 *  - **What you can leave**, as tappable buttons, with your current choice
 *    highlighted. Tapping it again removes it.
 *
 * An earlier version of this app had a reaction bar that animated an emoji locally
 * and wrote nothing anywhere, so the partner never saw it. Everything here goes
 * through Firestore.
 *
 * @param {object} props
 * @param {string|null} props.myReaction the caller's current emoji, or null
 * @param {string[]} props.partnerReactions emoji left by the other member
 * @param {(emoji: string) => void} props.onReact
 * @param {boolean} [props.disabled] true while a write is in flight
 * @param {'compact'|'full'} [props.size] compact for the widget preview
 * @param {boolean} [props.canReact] false on your OWN photo — reactions are
 *   feedback from the recipient, so the buttons are hidden and only what your
 *   partner left is shown. The security rules enforce the same thing.
 */
function ReactionBar({
  myReaction,
  partnerReactions = [],
  onReact,
  disabled = false,
  size = 'full',
  canReact = true,
}) {
  const compact = size === 'compact';

  // Your own photo: show their reaction, offer no buttons. Rendering controls that
  // the rules would reject is worse than not rendering them.
  if (!canReact) {
    if (partnerReactions.length === 0) {
      return null;
    }
    return (
      <div
        className={`flex items-center gap-0.5 rounded-full bg-white/10 border border-white/15 ${
          compact ? 'px-1.5 py-0.5' : 'px-2 py-1'
        }`}
        title="Your partner reacted"
      >
        {partnerReactions.map((emoji, index) => (
          <span key={`${emoji}-${index}`} className={compact ? 'text-xs' : 'text-sm'}>
            {emoji}
          </span>
        ))}
      </div>
    );
  }

  return (
    // Compact uses gap-0.5 so six 44 px targets (274 px) fit the 280 px row at 320 px.
    <div className={`flex items-center ${compact ? 'gap-0.5' : 'gap-1.5'} flex-wrap`}>
      {/* What the partner left — read-only. */}
      {partnerReactions.length > 0 && (
        <div
          className={`flex items-center gap-0.5 rounded-full bg-white/10 border border-white/15 ${
            compact ? 'px-1.5 py-0.5' : 'px-2 py-1'
          }`}
          title="Your partner reacted"
        >
          {partnerReactions.map((emoji, index) => (
            <span key={`${emoji}-${index}`} className={compact ? 'text-xs' : 'text-sm'}>
              {emoji}
            </span>
          ))}
        </div>
      )}

      {/* What you can leave. */}
      {REACTION_EMOJIS.map((emoji) => {
        const active = myReaction === emoji;
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => onReact(emoji)}
            disabled={disabled}
            aria-label={active ? `Remove ${emoji} reaction` : `React with ${emoji}`}
            aria-pressed={active}
            title={active ? 'Tap again to remove' : `React with ${emoji}`}
            className={`inline-flex items-center justify-center min-h-11 min-w-11 rounded-full pressable transition-[opacity,transform,background-color,border-color] disabled:opacity-40 ${
              compact ? 'px-1.5 py-0.5 text-xs' : 'px-2 py-1 text-sm'
            } ${
              active
                ? 'bg-brand-500/30 border border-brand-400/50 scale-110'
                : 'bg-black/30 border border-white/10 hover:bg-white/15'
            }`}
          >
            {emoji}
          </button>
        );
      })}
    </div>
  );
}

export default React.memo(ReactionBar);
