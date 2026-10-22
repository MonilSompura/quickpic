import React, { useEffect, useRef, useState } from 'react';
import { Heart, Lock, LockOpen, X } from 'lucide-react';
import { SURPRISE_TYPES } from '../utils/surpriseTypes';
import { SWEET_CATEGORIES } from '../utils/sweetMessages';
import { Button, Modal } from './ui';

/**
 * SurpriseOverlay
 *
 * The reveal. One overlay, a treatment per kind, and a hard rule that it can always
 * be closed.
 *
 * ---------------------------------------------------------------------------
 * ONE POPUP
 * ---------------------------------------------------------------------------
 *
 * The overlay opens straight on the content card: no hint screen first, so an app
 * open shows one popup, not a teaser followed by a second card. The card pops in once
 * (`animate-pop-in`, off under reduced motion), and the dismiss controls are there
 * from the first frame.
 *
 * The on-open surprise shows only a new romantic note or a sweet line, never a
 * photo. The secret, locked, memory and quiz cards below are reached from the
 * Lovebox inbox; memory and quiz cards are the only ones with a photo.
 *
 * ---------------------------------------------------------------------------
 * NEVER A BROKEN FRAME
 * ---------------------------------------------------------------------------
 *
 * The engine only selects photos whose data URL is well-formed, but well-formed is
 * not the same as decodable — a truncated or corrupt payload passes the string check
 * and then fails in the browser. So every image and video here carries an `onError`
 * that switches the card to its text-only form. A surprise degrades to something
 * smaller; it never degrades to a broken icon.
 *
 * ---------------------------------------------------------------------------
 * STYLING
 * ---------------------------------------------------------------------------
 *
 * Renders in the shared `Modal` (centred, top layer, default scrim), with the
 * ink/brand/blush palette and `animate-pop-in` — a
 * keyframe that has existed in `tailwind.config.js` since the start with no consumer
 * until now. Every animation carries `motion-reduce:animate-none`, so a user who has
 * asked their OS for less motion gets the content without the movement.
 *
 * @param {Object} props
 * @param {Object|null} props.surprise from `useSurprise`
 * @param {() => void} props.onClose
 * @param {string|null} [props.partnerName] names a partner-written line's author
 *   when the surprise does not carry `authorName`
 * @param {number} [props.remaining] unseen items waiting behind this one
 * @param {() => void} [props.onNext] shows the next waiting item; with
 *   `remaining > 0` a "Next (n more)" button appears beside Close
 */

/**
 * Per-type framing: the small label above the content, and its accent. The memory,
 * quiz, secret and locked frames are for items opened from the inbox.
 */
const TYPE_FRAMES = Object.freeze({
  [SURPRISE_TYPES.ROMANTIC_MESSAGE]: { badge: '💌 A note for you', tone: 'text-brand-300' },
  [SURPRISE_TYPES.MEMORY]: { badge: '🕰️ Remember this?', tone: 'text-violet-300' },
  [SURPRISE_TYPES.QUIZ]: { badge: '🧠 How much do you remember?', tone: 'text-emerald-300' },
  [SURPRISE_TYPES.SECRET]: { badge: '🔐 Someone left you a secret', tone: 'text-fuchsia-300' },
  [SURPRISE_TYPES.LOCKED]: { badge: '🔒 Something is waiting', tone: 'text-amber-300' },
  [SURPRISE_TYPES.SWEET_MESSAGE]: { badge: '💕 Just because', tone: 'text-brand-300' },
});

/**
 * Sweet-message framing by category. A category not listed here uses the
 * `SWEET_MESSAGE` entry above.
 */
const SWEET_CATEGORY_FRAMES = Object.freeze({
  [SWEET_CATEGORIES.CUTE]: { badge: '💕 Just because', tone: 'text-brand-300' },
  [SWEET_CATEGORIES.MOTIVATIONAL]: {
    badge: '💪 A little boost for today',
    tone: 'text-emerald-300',
  },
});

/** The badge and accent for a surprise. */
function frameFor(surprise, partnerName) {
  if (surprise.type === SURPRISE_TYPES.SWEET_MESSAGE && surprise.custom === true) {
    const name = surprise.authorName || partnerName || 'your partner';
    return { badge: `💌 From ${name}`, tone: 'text-brand-300' };
  }
  if (surprise.type === SURPRISE_TYPES.SWEET_MESSAGE) {
    const byCategory = SWEET_CATEGORY_FRAMES[surprise.category];
    if (byCategory) {
      return byCategory;
    }
  }
  return TYPE_FRAMES[surprise.type] || TYPE_FRAMES[SURPRISE_TYPES.SWEET_MESSAGE];
}

/** Photo presentation shared by every photo-bearing card. */
function SurprisePhoto({ snap, onError }) {
  return (
    // The fixed 3:4 wrapper reserves the photo's space before it decodes, so the card
    // does not jump when it lands; the height cap keeps it inside the viewport.
    <div className="relative w-full aspect-[3/4] max-h-[45dvh] overflow-hidden rounded-2xl bg-black/40 border border-white/10">
      <img
        src={snap.imageUrl}
        alt={snap.caption || 'A shared memory'}
        loading="lazy"
        decoding="async"
        onError={onError}
        className={`w-full h-full object-contain filter-${snap.filterStyle}`}
      />
    </div>
  );
}

/**
 * A date line.
 *
 * Renders nothing without a `dateLabel`, which the engine sets only from a stored
 * timestamp. That is the mechanism behind "never invent dates": there is no code path
 * here that can produce a date the content did not carry.
 */
function DateLine({ label }) {
  if (!label) {
    return null;
  }
  return <p className="text-xs text-ink-400 text-center tabular-nums">{label}</p>;
}

/** The interactive quiz. Playful, never competitive — a wrong answer is a joke. */
function QuizCard({ surprise, photoFailed, onPhotoError }) {
  const [picked, setPicked] = useState(null);
  const { quiz, memory, snap } = surprise;
  const answered = picked !== null;
  const correct = answered && picked === quiz.answerIndex;

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-ink-100 text-center leading-snug">
        {quiz.question}
      </p>

      {snap && !photoFailed && <SurprisePhoto snap={snap} onError={onPhotoError} />}

      <div role="group" aria-label="Answers" className="space-y-2">
        {quiz.options.map((option, index) => {
          // After answering, mark the right answer and the (wrong) choice. Before
          // answering, every option looks identical — no accidental tell.
          const isAnswer = index === quiz.answerIndex;
          const isPicked = index === picked;
          let className =
            'w-full text-left px-3 py-2.5 rounded-xl text-xs font-semibold border transition-colors ';
          if (!answered) {
            className += 'bg-white/5 border-white/10 text-ink-200 hover:bg-white/10';
          } else if (isAnswer) {
            className += 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200';
          } else if (isPicked) {
            className += 'bg-red-500/10 border-red-500/30 text-red-200';
          } else {
            className += 'bg-white/5 border-white/10 text-ink-400';
          }

          return (
            <button
              key={`${option}-${index}`}
              type="button"
              onClick={() => !answered && setPicked(index)}
              disabled={answered}
              aria-pressed={isPicked}
              className={className}
            >
              {option}
            </button>
          );
        })}
      </div>

      {answered && (
        <div className="space-y-2 animate-pop-in motion-reduce:animate-none">
          <p
            className={`text-sm font-bold text-center ${
              correct ? 'text-emerald-300' : 'text-brand-300'
            }`}
          >
            {correct ? 'Correct ❤️' : 'Nope 😂'}
          </p>
          {!correct && (
            <p className="text-xs text-ink-400 text-center">
              But I&apos;m impressed by the confidence.
            </p>
          )}
          {/* The story is the payoff, revealed only after answering. */}
          {memory && typeof memory.story === 'string' && memory.story.trim() !== '' && (
            <p className="text-xs text-ink-200 text-center leading-relaxed pt-1">
              {memory.story}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** A secret: hidden behind one deliberate tap. */
function SecretCard({ surprise }) {
  const [revealed, setRevealed] = useState(false);

  if (!revealed) {
    return (
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="text-4xl" aria-hidden="true">
          🔐
        </span>
        <p className="text-xs text-ink-400 text-center max-w-[16rem]">
          This one is just for you.
        </p>
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="px-5 py-2.5 rounded-2xl bg-gradient-to-r from-brand-500 to-blush-600 text-white text-xs font-bold shadow-lg shadow-brand-500/25"
        >
          Reveal
        </button>
      </div>
    );
  }

  return (
    <p className="text-base text-ink-50 text-center leading-relaxed py-3 animate-pop-in motion-reduce:animate-none">
      {surprise.text}
    </p>
  );
}

/**
 * A locked or newly-unlocked surprise.
 *
 * The locked branch has no access to the words — the engine never received them,
 * because the security rules would not release the body document. So this component
 * cannot leak them even by mistake; there is nothing in `surprise` to leak.
 */
function LockedCard({ surprise }) {
  const [revealed, setRevealed] = useState(false);

  if (!surprise.unlocked) {
    return (
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-300">
          <Lock size={26} />
        </span>
        <p className="text-sm font-semibold text-ink-100 text-center">
          {surprise.note && surprise.note.label
            ? surprise.note.label
            : 'Something is waiting for you...'}
        </p>
        {surprise.dateLabel && (
          <p className="text-xs text-amber-300 text-center">
            Opens on {surprise.dateLabel} ❤️
          </p>
        )}
        <p className="text-xs text-ink-400 text-center max-w-[16rem]">
          No peeking. It will open on its own.
        </p>
      </div>
    );
  }

  if (!revealed) {
    return (
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="w-14 h-14 rounded-2xl bg-brand-500/15 border border-brand-500/30 flex items-center justify-center text-brand-300 animate-pulse motion-reduce:animate-none">
          <LockOpen size={26} />
        </span>
        <p className="text-sm font-semibold text-ink-100 text-center">
          💌 You can open this now.
        </p>
        {surprise.note && surprise.note.label && (
          <p className="text-xs text-ink-400 text-center">{surprise.note.label}</p>
        )}
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="px-5 py-2.5 rounded-2xl bg-gradient-to-r from-brand-500 to-blush-600 text-white text-xs font-bold shadow-lg shadow-brand-500/25"
        >
          Open it
        </button>
      </div>
    );
  }

  return (
    <p className="text-base text-ink-50 text-center leading-relaxed py-3 animate-pop-in motion-reduce:animate-none">
      {surprise.text}
    </p>
  );
}

/** Message-shaped surprises: typography, nothing else competing with it. */
function MessageCard({ text }) {
  return (
    <p className="text-lg text-ink-50 text-center leading-relaxed py-4 font-medium">
      {text}
    </p>
  );
}

export default function SurpriseOverlay({
  surprise,
  onClose,
  partnerName = null,
  remaining = 0,
  onNext,
}) {
  const [photoFailed, setPhotoFailed] = useState(false);

  const closeRef = useRef(null);
  const waiting = typeof onNext === 'function' && remaining > 0 ? remaining : 0;

  // Reset per surprise, so the next one does not inherit a failed-media state.
  useEffect(() => {
    setPhotoFailed(false);
  }, [surprise]);

  if (!surprise) {
    return null;
  }

  const frame = frameFor(surprise, partnerName);

  /**
   * The body for this surprise's type.
   *
   * `photoFailed` is checked at each photo site rather than centrally: a memory or
   * quiz whose image fails still has its words, so it falls back to text.
   */
  const renderBody = () => {
    const photo = surprise.snap && !photoFailed ? surprise.snap : null;
    const onPhotoError = () => setPhotoFailed(true);

    switch (surprise.type) {
      case SURPRISE_TYPES.QUIZ:
        return (
          <QuizCard
            surprise={surprise}
            photoFailed={photoFailed}
            onPhotoError={onPhotoError}
          />
        );

      case SURPRISE_TYPES.SECRET:
        return <SecretCard surprise={surprise} />;

      case SURPRISE_TYPES.LOCKED:
        return <LockedCard surprise={surprise} />;

      case SURPRISE_TYPES.MEMORY:
        return (
          <div className="space-y-3">
            {photo && <SurprisePhoto snap={photo} onError={onPhotoError} />}
            {/* The story is the emotional focus, so it is the largest text here —
                not a caption under a picture. */}
            {surprise.memory && surprise.memory.story ? (
              <p className="text-base text-ink-50 text-center leading-relaxed">
                {surprise.memory.story}
              </p>
            ) : (
              !photo && <MessageCard text="Thinking about this one. 💕" />
            )}
            <DateLine label={surprise.dateLabel} />
          </div>
        );

      // Romantic notes and sweet lines: words only.
      case SURPRISE_TYPES.ROMANTIC_MESSAGE:
      case SURPRISE_TYPES.SWEET_MESSAGE:
      default:
        return <MessageCard text={surprise.text} />;
    }
  };

  const badge = frame.badge;

  return (
    // `layer="top"` (z-[60]) keeps this above every other overlay rather than depending
    // on DOM order to win. Modal owns Escape, backdrop close, the focus trap and focus
    // return; focus starts on the dismiss button so a keyboard or screen-reader user
    // can leave immediately.
    <Modal
      open
      onClose={onClose}
      label="A surprise for you"
      initialFocusRef={closeRef}
      size="sm"
      placement="center"
      layer="top"
      panelClassName="animate-pop-in motion-reduce:animate-none"
    >
      <div className="p-5">
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          // Distinct from the footer button's "Close" on purpose: two controls sharing
          // one accessible name reads as a duplicate to a screen reader, which has to
          // announce both without being able to tell them apart.
          aria-label="Dismiss surprise"
          // A 44 px target inset equally (8 px) from the top and right, so its
          // centre sits on the centre of the panel's 28 px corner radius. The
          // visible 32 px chip inside it is what reads as the button.
          className="group absolute top-2 right-2 z-10 size-11 inline-flex items-center justify-center rounded-full text-ink-300 hover:text-ink-100 transition-colors"
        >
          <span className="size-8 inline-flex items-center justify-center rounded-full bg-white/10 group-hover:bg-white/20 transition-colors">
            <X size={16} aria-hidden="true" />
          </span>
        </button>

        {/* The panel carries the one pop-in, so the content is not animated again. */}
        <div className="space-y-3.5">
          {/* Side padding keeps the centred header lines clear of the corner X. */}
          <div className="px-7 space-y-3.5">
            {surprise.isNew === true && (
              <p className="flex justify-center">
                <span className="px-2.5 py-0.5 rounded-full bg-brand-500/15 border border-brand-500/30 text-brand-200 text-xs font-bold">
                  💌 New from {surprise.authorName || partnerName || 'your partner'}
                </span>
              </p>
            )}
            <p
              className={`text-xs font-bold tracking-wide text-center ${frame.tone}`}
            >
              {badge}
            </p>
          </div>

          {/* Keyed per surprise so a secret or locked card stepped to with Next
              starts hidden again rather than inheriting the last one's reveal. */}
          <div key={surprise.key}>{renderBody()}</div>

          {/* One warm sign-off, and the exit. A surprise the user cannot leave is
              the failure mode the brief warns about most directly. */}
          {/* `pt-1.5` plus the 14 px stack gap puts 20 px above the footer, the
              same as the card padding. The heart is Close's own icon, centred
              with its label. With Next, both share one row at equal height and
              stack on the narrowest phones. */}
          <div className="pt-1.5 flex flex-col gap-2 min-[360px]:flex-row">
            <Button
              variant="secondary"
              fullWidth
              icon={<Heart className="text-brand-400" />}
              onClick={onClose}
              className="min-[360px]:flex-1"
            >
              Close
            </Button>
            {waiting > 0 && (
              <Button variant="primary" fullWidth onClick={onNext} className="min-[360px]:flex-1">
                Next ({waiting} more)
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
