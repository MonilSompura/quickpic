import React, { useState, useEffect } from 'react';
import { Sparkles, Maximize2 } from 'lucide-react';
import { getTimeAgo, snapAltText } from '../utils/snapModel';
import { LATEST_BOX_HEIGHT_CSS } from './camera/layout';

/** How often the elapsed-time label re-computes, in milliseconds. */
const TIME_AGO_TICK_MS = 30000;

/**
 * HomeScreenWidget — the in-app preview of the partner's home screen widget.
 *
 * Read-only by design. It renders the canonical `Snap` and nothing else; there
 * are no simulation controls (Requirement 9.5).
 *
 * The quick-reaction bar (heart / fire / sparkles / wow) was removed. It appeared
 * to send a reaction to your partner but wrote nothing anywhere — the emoji
 * floated up locally and vanished, so it promised a feature that did not exist.
 * It also leaked a `setTimeout` per tap with no cleanup, updating state after
 * unmount. On top of that, this surface is explicitly YOUR preview of what shows
 * on your PARTNER'S widget, so reacting to it never had a coherent meaning.
 * Delivering reactions for real needs its own data model (a collection, security
 * rules, a listener, and retention), which is a feature rather than a fix.
 *
 * The `onRefresh` prop was also removed: nothing ever passed it, so the
 * "Check update" button it gated could never render. The snap arrives through the
 * realtime listener, which needs no manual refresh.
 *
 * Reactions ARE now real, but they are passed in as the rendered `reactionBar`
 * node rather than fetched here. That keeps this component presentational and
 * memoizable: the shell owns the `useSnapReactions` subscription and this just
 * places the control: below the photo at `large`, over it otherwise.
 */
function HomeScreenWidget({ 
  snap, 
  size = 'medium', 
  circleName = 'Partner Circle',
  onExpand,
  reactionBar = null
}) {
  const [isNewAnimation, setIsNewAnimation] = useState(false);

  // Trigger the "new snap" animation whenever the snap id changes. Keyed on the
  // id (not the snap object) so re-renders with the same snap don't re-fire it.
  const snapId = snap?.id;
  useEffect(() => {
    if (snapId) {
      setIsNewAnimation(true);
      const timer = setTimeout(() => setIsNewAnimation(false), 2000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [snapId]);

  // Re-render periodically so the elapsed-time label stays truthful. Without
  // this, `getTimeAgo` was evaluated once at render and the widget would read
  // "2m ago" indefinitely — the label only advanced if something unrelated
  // happened to re-render the component.
  const [, setTimeAgoTick] = useState(0);
  const createdAt = snap?.createdAt;
  useEffect(() => {
    if (!createdAt) {
      return undefined;
    }
    const interval = setInterval(() => setTimeAgoTick((n) => n + 1), TIME_AGO_TICK_MS);
    return () => clearInterval(interval);
  }, [createdAt]);

  /**
   * Real aspect ratio of the snap on display, once the image has decoded.
   *
   * The box used to be a fixed square (`w-72 h-72`, or `max-w-sm h-96` at `large`)
   * with `object-cover` inside it, so every photo was centre-cropped to fit — a
   * portrait shot lost its top and bottom, and a square box made everything look
   * square. Now that the camera can produce 3:4, 4:5, 9:16 or the sensor's own shape,
   * a fixed box is guaranteed to be wrong. Measuring the image and shaping the box to
   * match shows the whole photo at whatever shape it really is.
   */
  const [imageRatio, setImageRatio] = useState(null);

  // Forget the measurement when the photo changes, so a new snap is never briefly
  // displayed in the previous one's shape.
  useEffect(() => {
    setImageRatio(null);
  }, [snapId]);

  // Width ceiling per size variant. Height is derived from the photo's own ratio
  // rather than fixed, which is the whole point of the change above.
  const widthClass = {
    small: 'w-40 rounded-3xl',
    medium: 'w-72 rounded-[32px]',
    large: 'rounded-[36px]',
  }[size] || 'w-72 rounded-[32px]';

  // Until the image reports its size — and in the empty state, which has no image at
  // all — fall back to portrait 3:4 rather than a square, since that is the shape a
  // phone camera produces by default.
  const boxRatio = imageRatio || 3 / 4;

  // At `large` the box is also height-bounded, so the reaction bar below it stays
  // on screen in landscape; the bar renders after the box instead of over it.
  const isLarge = size === 'large';
  const boxStyle = isLarge
    ? {
        aspectRatio: String(boxRatio),
        width: `min(100%, 24rem, calc(${LATEST_BOX_HEIGHT_CSS} * ${boxRatio}))`,
      }
    : { aspectRatio: String(boxRatio) };
  const overlayBar = isLarge ? null : reactionBar;

  const box = (
    <div
      className={`relative group overflow-hidden border border-white/20 shadow-2xl transition-all duration-500 bg-ink-900 ${widthClass} ${isNewAnimation ? 'ring-4 ring-brand-500 scale-[1.02] shadow-brand-500/50' : ''}`}
      style={boxStyle}
    >
      {/* Snap Image or Placeholder */}
      {snap ? (
        <div className="relative w-full h-full">
          <img
            src={snap.imageUrl}
            alt={snapAltText(snap)}
            // Above the fold, so eager. The width/height pair is only a ratio hint;
            // the box's own `aspect-ratio` style is what holds the layout steady.
            loading="eager"
            decoding="async"
            width={480}
            height={640}
            // Report the photo's real shape so the box above can match it. Once they
            // agree, `object-cover` has nothing left to trim and the whole photo is
            // visible — the class stays because it is still what correctly fills the
            // box during the frame before the measurement lands.
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) {
                setImageRatio(naturalWidth / naturalHeight);
              }
            }}
            className={`w-full h-full object-cover filter-${snap.filterStyle}`}
          />

          {/* Ambient Gradient Overlay */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-black/30 pointer-events-none" />

          {/* Top Status Badge */}
          <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-20">
            <div className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full glass-pill text-xs font-semibold text-white/90 shadow-lg">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="truncate max-w-[110px]">{snap.senderName || 'Partner'}</span>
            </div>

            <div className="flex items-center space-x-1">
              <span className="px-2 py-0.5 rounded-full bg-black/55 text-xs text-ink-300 font-medium border border-white/15">
                {getTimeAgo(snap.createdAt)}
              </span>
              {onExpand && (
                // 44 px hit area around a 22 px visible chip; the negative margin
                // keeps the badge row's layout as if only the chip were there.
                <button
                  type="button"
                  onClick={onExpand}
                  aria-label="Expand preview"
                  title="Expand preview"
                  className="group -m-[11px] min-h-11 min-w-11 flex items-center justify-center rounded-full pressable"
                >
                  <span className="p-1 rounded-full bg-black/55 border border-white/15 group-hover:bg-black/60 text-white/80 transition-colors">
                    <Maximize2 size={12} aria-hidden="true" />
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Bottom Caption Overlay */}
          {snap.caption && (
            <div className={`absolute left-3 right-3 z-20 ${overlayBar ? 'bottom-14' : 'bottom-3'}`}>
              <p className="inline-block px-3 py-1.5 rounded-2xl glass-pill text-xs font-medium text-white shadow-xl max-w-full break-words">
                {snap.caption}
              </p>
            </div>
          )}

          {/* Reaction bar, when the shell supplies one. Rendered here rather than
              owned by this component so the widget preview stays presentational. */}
          {overlayBar && (
            <div className="absolute bottom-2 left-3 right-3 z-20 flex justify-center">
              {overlayBar}
            </div>
          )}
        </div>
      ) : (
        /* Empty / Waiting for Snap State */
        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-gradient-to-br from-ink-900 via-brand-950/40 to-ink-900">
          <div className="w-12 h-12 rounded-full bg-brand-500/10 border border-brand-500/30 flex items-center justify-center text-brand-400 mb-3 animate-pulse">
            <Sparkles size={24} />
          </div>
          <h4 className="text-sm font-bold text-ink-200">{circleName}</h4>
          <p className="text-xs text-ink-400 mt-1 max-w-[180px]">
            Waiting for partner to snap a live photo...
          </p>
        </div>
      )}
    </div>
  );

  if (!isLarge) {
    return box;
  }

  return (
    <div className="w-full flex flex-col items-center gap-3">
      {box}
      {snap && reactionBar}
    </div>
  );
}

export default React.memo(HomeScreenWidget);
