import React, { useState, useEffect, useCallback, useRef, useId } from 'react';
import {
  Image as ImageIcon,
  X,
  AlertTriangle,
  Download,
  Check,
  Trash2,
  Camera,
  Loader2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { subscribeSnapHistory, loadFullImage, deleteSnap } from '../utils/firebaseService';
import { saveImageToDevice, snapFileName } from '../utils/downloadImage';
import { useSnapReactions } from '../hooks/useSnapReactions';
import { useCircleReactions } from '../hooks/useCircleReactions';
import ReactionBar from './ReactionBar';
import { SNAP_QUOTA } from '../utils/prune';
import { snapAltText, compactTimeAgo } from '../utils/snapModel';
import { Button, IconButton, Card, Skeleton, EmptyState, Modal } from './ui';

/** Minimum horizontal travel, in px, for a pointer gesture on the photo to count as a swipe. */
const SWIPE_MIN_PX = 50;


/** True when the key event comes from a control that consumes arrow keys for text editing. */
function isTextEntryTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Short sender label for a grid tile: "You" on your own photos, otherwise the
 * first word of the sender's name, or "Partner" when there is none.
 */
export function tileSenderLabel(snap, currentUid) {
  if (currentUid && snap.senderId === currentUid) return 'You';
  const first = typeof snap.senderName === 'string' ? snap.senderName.trim().split(/\s+/)[0] : '';
  return first || 'Partner';
}

function formatDate(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * GalleryTile — one thumbnail in the archive grid.
 *
 * Memoized so a gallery re-render (modal open, save/delete state) does not
 * re-render every tile. `onOpen` and `onThumbRatio` must be stable callbacks.
 *
 * @param {object} props
 * @param {object} props.snap
 * @param {string} props.senderLabel short sender name for the corner chip
 * @param {Record<string, string>|undefined} props.reactions emoji by uid
 * @param {(snap: object) => void} props.onOpen
 * @param {(snapId: string, ratio: number) => void} props.onThumbRatio records
 *   the decoded thumbnail's width / height so the detail view can size to it
 */
const GalleryTile = React.memo(function GalleryTile({ snap, senderLabel, reactions, onOpen, onThumbRatio }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(snap)}
      className="group relative block w-full text-left aspect-[3/4] rounded-2xl overflow-hidden bg-ink-900 border border-white/10 cursor-pointer pressable transition-[opacity,transform,border-color,box-shadow] hover:border-brand-500/50 hover:shadow-xl hover:shadow-brand-500/20"
    >
      <img
        src={snap.imageUrl}
        alt={snapAltText(snap)}
        loading="lazy"
        decoding="async"
        width={360}
        height={480}
        onLoad={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) {
            onThumbRatio(snap.id, naturalWidth / naturalHeight);
          }
        }}
        className={`w-full h-full object-cover filter-${snap.filterStyle || 'normal'}`}
      />

      {/* Gradient Overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-80 group-hover:opacity-90 transition-opacity" />

      {/* Sender chip, top-left at every width. Hidden from assistive tech: the
          image alt already names the sender. */}
      <span
        className="absolute top-1.5 left-1.5 z-20 max-w-[60%] truncate px-1.5 py-0.5 rounded-full bg-black/55 border border-white/15 text-xs leading-none text-white"
        aria-hidden="true"
      >
        {senderLabel}
      </span>

      {/* Reaction badge, top-right over the photo, in the same translucent-dark
          pill as the sender chip. Rendered only when somebody has actually
          reacted, so an un-reacted tile carries no empty chrome. */}
      {reactions && (
        <div
          className="absolute top-1.5 right-1.5 z-20 flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-black/55 border border-white/15"
          title="Reactions on this photo"
        >
          {Object.entries(reactions).map(([uid, emoji]) => (
            <span key={uid} className="text-xs leading-none">
              {emoji}
            </span>
          ))}
        </div>
      )}

      {/* Footer info — hidden from assistive tech; the image alt already names
          the sender and time, so reading both would announce the tile twice. */}
      <div className="hidden sm:block absolute bottom-2 left-2 right-2 z-20" aria-hidden="true">
        <span className="block text-xs font-bold text-white truncate">{snap.senderName}</span>
        {snap.caption && (
          <span className="block text-xs text-ink-200 line-clamp-1 italic">{snap.caption}</span>
        )}
        <span className="text-xs text-ink-400 block mt-0.5">{formatDate(snap.createdAt)}</span>
      </div>

      {/* Below `sm` a tile is too narrow for the footer, so it shows only a
          compact age chip. Hidden from assistive tech for the same reason. */}
      <span
        className="sm:hidden absolute bottom-1.5 right-1.5 z-20 px-1.5 py-0.5 rounded-full bg-black/55 border border-white/15 text-xs leading-none text-white"
        aria-hidden="true"
      >
        {compactTimeAgo(snap.createdAt)}
      </span>
    </button>
  );
});

export default function SnapGallery({ circleId, currentUid, onOpenCamera, onToast, openRequest = null }) {
  const detailTitleId = useId();
  const [snaps, setSnaps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState(null);
  const [selectedSnap, setSelectedSnap] = useState(null);

  // Full-size image state for the detail modal. The grid renders thumbnails
  // (canonical `imageUrl`); the full image is fetched on demand on tile tap.
  const [fullImage, setFullImage] = useState('');
  const [fullImageLoading, setFullImageLoading] = useState(false);
  const [fullImageError, setFullImageError] = useState(null);

  /**
   * Monotonic id for the in-flight full-image request.
   *
   * Guards against out-of-order resolution: tapping tile A then quickly tile B
   * fires two `loadFullImage` calls, and if A's promise settles second it would
   * overwrite B's image — showing the wrong photo in B's modal. Only a response
   * whose id still matches the latest request is applied.
   */
  const fullImageRequestRef = useRef(0);

  /**
   * Id of the snap open in the detail view, readable from async callbacks. A save
   * that settles after the user has stepped to another photo checks it so the
   * result is not shown on the wrong photo.
   */
  const openSnapIdRef = useRef(null);

  /**
   * Shape of the open photo (width / height), used to size the detail box so it
   * hugs the image instead of letterboxing it in a fixed-height frame. Taken from
   * the grid thumbnail's measured ratio when it has decoded (same frame as the full
   * image), and `3/4` — the capture default — until then.
   */
  const [detailRatio, setDetailRatio] = useState(3 / 4);

  /** Measured `naturalWidth / naturalHeight` of each grid thumbnail, by snap id. */
  const thumbRatiosRef = useRef({});

  /** Download control state: 'idle' | 'saving' | 'saved' | 'failed'. */
  const [saveState, setSaveState] = useState('idle');

  /** Delete control state: 'idle' | 'confirm' | 'deleting' | 'failed'. */
  const [deleteState, setDeleteState] = useState('idle');

  // Reactions for whichever snap is open in the detail view. Keyed on the selected
  // snap, so opening a different photo re-subscribes.
  const {
    myReaction,
    partnerReactions,
    react,
  } = useSnapReactions(selectedSnap?.id, selectedSnap?.circleId || circleId, { onToast });

  // Reactions for every snap in the circle, so each grid tile can show a badge
  // in its top-right corner. One query for the whole
  // grid — see `useCircleReactions` for why this is not `useSnapReactions` per tile.
  const { reactionsBySnapId } = useCircleReactions(circleId);

  // Subscribe to snap history (metadata + thumbnails only, capped at 50).
  // The Firestore listener delivers updates in realtime and reconnects on its
  // own; tear it down on unmount or when the circle changes (Requirement 4.4).
  useEffect(() => {
    if (!circleId) {
      setSnaps([]);
      setLoading(false);
      return undefined;
    }

    setLoading(true);
    setHistoryError(null);
    const unsubscribe = subscribeSnapHistory(circleId, SNAP_QUOTA, (history, error) => {
      setLoading(false);
      if (error) {
        // Surface the failure instead of only logging it. The service retains and
        // re-passes the last delivered list (Requirement 4.8), so the grid keeps
        // showing what it had — but silently, the user could not tell that the
        // archive had stopped updating.
        console.error('Failed to load snap history:', error);
        setHistoryError('Live updates interrupted. Showing the most recent snaps loaded.');
        return;
      }
      setHistoryError(null);
      setSnaps(history);
    });

    return unsubscribe;
  }, [circleId]);

  // On tile tap, open the detail view and load the full-size image on demand
  // (Requirement 4.5). `loadFullImage` resolves or fails within 5 seconds and
  // falls back to the thumbnail when the full image is missing.
  const openSnap = useCallback(async (snap) => {
    // Claim this request. Anything that resolves for an earlier id is stale and
    // must be discarded rather than rendered over the current selection.
    fullImageRequestRef.current += 1;
    const requestId = fullImageRequestRef.current;

    openSnapIdRef.current = snap.id;
    setSelectedSnap(snap);
    setDetailRatio(thumbRatiosRef.current[snap.id] || 3 / 4);
    setFullImage('');
    setFullImageError(null);
    setFullImageLoading(true);

    try {
      const image = await loadFullImage(snap.id);
      if (fullImageRequestRef.current !== requestId) {
        return;
      }
      setFullImage(image);
    } catch (err) {
      if (fullImageRequestRef.current !== requestId) {
        return;
      }
      console.error('Failed to load full image:', err);
      setFullImageError('Could not load the full-size image.');
    } finally {
      if (fullImageRequestRef.current === requestId) {
        setFullImageLoading(false);
      }
    }
  }, []);

  // A notification tap for a reaction opens that snap's detail, once the list has
  // loaded, when the snap is in it. Each request is handled once.
  const handledOpenRef = useRef(null);
  useEffect(() => {
    if (!openRequest || loading || handledOpenRef.current === openRequest) return;
    handledOpenRef.current = openRequest;
    const snap = snaps.find((s) => s.id === openRequest.snapId);
    if (snap) openSnap(snap);
  }, [openRequest, loading, snaps, openSnap]);

  const closeSnap = useCallback(() => {
    // Invalidate any in-flight request so a late response cannot repopulate the
    // modal after it has been dismissed.
    fullImageRequestRef.current += 1;
    openSnapIdRef.current = null;
    setSelectedSnap(null);
    setFullImage('');
    setFullImageError(null);
    setFullImageLoading(false);
    setSaveState('idle');
    setDeleteState('idle');
  }, []);

  /**
   * Saves the open snap to the device — the gallery on Android, a file download in
   * a browser. Saves the FULL-size image, falling back to the thumbnail only if the
   * full one could not be loaded, so the user gets the best copy available.
   */
  /**
   * Deletes the open snap, after a confirm step.
   *
   * Only offered on your OWN photos. Deletion is permanent and removes the photo
   * for your partner too, so the control asks once before acting rather than
   * deleting on a single tap in a grid you might be scrolling.
   */
  const confirmDeleteSnap = useCallback(async () => {
    if (!selectedSnap) {
      return;
    }
    setDeleteState('deleting');
    try {
      await deleteSnap(selectedSnap.id);
      // The realtime listener removes it from the grid; just close the modal.
      closeSnap();
      setDeleteState('idle');
    } catch (err) {
      console.error('Failed to delete snap:', err);
      setDeleteState('failed');
      setTimeout(() => setDeleteState('idle'), 3000);
    }
  }, [selectedSnap, closeSnap]);

  const downloadSnap = useCallback(async () => {
    if (!selectedSnap) {
      return;
    }
    const snapId = selectedSnap.id;
    setSaveState('saving');
    const result = await saveImageToDevice(
      fullImage || selectedSnap.imageUrl,
      snapFileName(selectedSnap, fullImage || selectedSnap.imageUrl)
    );
    // The user stepped to another photo (or closed) while saving: that photo's
    // controls were already reset, so do not report this result on it.
    if (openSnapIdRef.current !== snapId) {
      return;
    }
    setSaveState(result.saved ? 'saved' : 'failed');
    // Return the control to its resting state so it can be used again.
    setTimeout(() => setSaveState('idle'), 2500);
  }, [selectedSnap, fullImage]);

  // Stable so memoized tiles do not re-render when the gallery does.
  const recordThumbRatio = useCallback((snapId, ratio) => {
    thumbRatiosRef.current[snapId] = ratio;
  }, []);

  // Position of the open photo in the grid, derived from its id so it stays right
  // when the live list changes underneath the open modal (a delete, a new arrival).
  const selectedId = selectedSnap?.id;
  const selectedIndex = selectedId ? snaps.findIndex((snap) => snap.id === selectedId) : -1;
  const hasPrevious = selectedIndex > 0;
  const hasNext = selectedIndex !== -1 && selectedIndex < snaps.length - 1;

  // The open photo left the list (deleted here or by the partner): close the view.
  useEffect(() => {
    if (selectedId && selectedIndex === -1) {
      closeSnap();
    }
  }, [selectedId, selectedIndex, closeSnap]);

  /**
   * Steps the detail view by `offset` in grid order (+1 is older). No wrap-around.
   * Held while a delete is in flight, since its completion closes the modal.
   */
  const stepSnap = useCallback((offset) => {
    if (selectedIndex === -1 || deleteState === 'deleting') {
      return false;
    }
    const target = snaps[selectedIndex + offset];
    if (!target) {
      return false;
    }
    setSaveState('idle');
    setDeleteState('idle');
    openSnap(target);
    return true;
  }, [snaps, selectedIndex, deleteState, openSnap]);

  const previousButtonRef = useRef(null);
  const nextButtonRef = useRef(null);
  const photoBoxRef = useRef(null);

  /**
   * Set when a nav button steps onto an end photo, where that button is hidden and
   * disabled. Focus moves to the other button so it is not dropped onto `<body>`.
   */
  const pendingNavFocusRef = useRef(null);

  const onNavButton = useCallback((offset) => {
    const landsOnEnd = offset < 0 ? selectedIndex + offset === 0 : selectedIndex + offset === snaps.length - 1;
    if (stepSnap(offset) && landsOnEnd) {
      pendingNavFocusRef.current = offset < 0 ? nextButtonRef : previousButtonRef;
    }
  }, [stepSnap, selectedIndex, snaps.length]);

  useEffect(() => {
    const ref = pendingNavFocusRef.current;
    pendingNavFocusRef.current = null;
    ref?.current?.focus();
  }, [selectedId]);

  // ArrowLeft / ArrowRight step while the detail view is the top-most dialog.
  // Escape and Tab stay with the focus trap.
  useEffect(() => {
    if (!selectedId) {
      return undefined;
    }
    const onKeyDown = (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (isTextEntryTarget(event.target)) return;
      // Only when focus is inside this dialog, so a dialog stacked on top keeps its keys.
      const dialog = photoBoxRef.current?.closest('[role="dialog"]');
      if (!dialog || !(event.target === document.body || dialog.contains(event.target))) return;
      if (stepSnap(event.key === 'ArrowRight' ? 1 : -1)) {
        event.preventDefault();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedId, stepSnap]);

  // Horizontal swipe on the photo. The photo box is not the backdrop, so the
  // dialog's backdrop-close check never sees these as a backdrop tap.
  // `touch-action: pan-y` on the box keeps vertical panel scroll with the browser.
  const swipeStartRef = useRef(null);

  const onPhotoPointerDown = useCallback((event) => {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    // Presses on a control are clicks, not swipes.
    if (event.target instanceof Element && event.target.closest('button')) return;
    swipeStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  }, []);

  const onPhotoPointerUp = useCallback((event) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    // Finger moving left reveals the next (older) photo, as in any photo viewer.
    stepSnap(dx < 0 ? 1 : -1);
  }, [stepSnap]);

  const onPhotoPointerCancel = useCallback(() => {
    swipeStartRef.current = null;
  }, []);

  // Warm the neighbours' thumbnails so stepping shows a frame at once. These are
  // the grid's own thumbnail URLs, normally already cached; full images are not fetched.
  const previousThumb = hasPrevious ? snaps[selectedIndex - 1].imageUrl : '';
  const nextThumb = hasNext ? snaps[selectedIndex + 1].imageUrl : '';
  useEffect(() => {
    [previousThumb, nextThumb].forEach((src) => {
      if (src) {
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
      }
    });
  }, [previousThumb, nextThumb]);

  return (
    <Card padding={null} className="w-full max-w-4xl mx-auto p-2 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-white/10">
        <div className="flex items-center space-x-2">
          <ImageIcon className="text-brand-500" size={20} />
          <div>
            <h3 className="text-base font-bold text-ink-100">Memory Jar</h3>
            <p className="text-xs text-ink-400">Every snap we&apos;ve shared, kept safe</p>
          </div>
        </div>
      </div>

      {/* Realtime interruption notice — the grid below keeps the last data. */}
      {historyError && (
        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center space-x-2">
          <AlertTriangle size={14} className="shrink-0" />
          <span>{historyError}</span>
        </div>
      )}

      {/* Grid Content */}
      {loading ? (
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2 sm:gap-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} shape="rect" className="w-full aspect-[3/4] rounded-card" />
          ))}
        </div>
      ) : snaps.length === 0 ? (
        <EmptyState
          icon={ImageIcon}
          title="No snaps yet"
          message="Photos you and your partner send will be kept here."
          action={{ label: 'Take a snap', onClick: () => onOpenCamera?.(), icon: <Camera /> }}
        />
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2 sm:gap-3">
          {snaps.map(snap => (
            <GalleryTile
              key={snap.id}
              snap={snap}
              senderLabel={tileSenderLabel(snap, currentUid)}
              reactions={reactionsBySnapId[snap.id]}
              onOpen={openSnap}
              onThumbRatio={recordThumbRatio}
            />
          ))}
        </div>
      )}

      {/* Detail view for the selected snap. The Modal bounds the panel to the
          viewport and scrolls it internally, so the reaction bar and the delete
          control stay reachable on a small screen or with a long caption. */}
      <Modal
        open={Boolean(selectedSnap)}
        onClose={closeSnap}
        labelledBy={detailTitleId}
        size="lg"
        placement="center"
        scrim="photo"
        panelClassName="p-5 space-y-4"
      >
        {selectedSnap && (
          <>
            <IconButton
              aria-label="Close"
              icon={<X />}
              variant="solid"
              size="sm"
              onClick={closeSnap}
              className="absolute top-3 right-3 z-10"
            />

            {/* The detail view shows the WHOLE photo: `object-contain` inside a box
                shaped by the photo's own ratio `r`, so nothing is centre-cropped and
                there is no fixed-height letterbox. (The grid tiles keep
                `object-cover` — they are deliberately uniform thumbnails.)

                The height cap is `45dvh`: `dvh` rather than `vh` because on a phone
                browser `100vh` measures the viewport with the address bar hidden, and
                45 leaves room for the sender row, caption, reaction bar, and delete
                control beneath it. The width is capped at `45dvh * r` so the height
                cap and the ratio agree, and the space is reserved before decode.

                The thumbnail renders from the first frame and is swapped for the
                full image when it arrives; a small pill reports progress without
                covering the photo. */}
            <div
              ref={photoBoxRef}
              className="relative mx-auto rounded-2xl overflow-hidden bg-black border border-white/10 flex items-center justify-center max-h-[45dvh] touch-pan-y select-none"
              style={{
                aspectRatio: String(detailRatio),
                width: `min(100%, calc(45dvh * ${detailRatio}))`,
              }}
              onPointerDown={onPhotoPointerDown}
              onPointerUp={onPhotoPointerUp}
              onPointerCancel={onPhotoPointerCancel}
            >
              <img
                src={fullImage || selectedSnap.imageUrl}
                alt={snapAltText(selectedSnap)}
                loading="eager"
                decoding="async"
                draggable={false}
                className={`w-full h-full object-contain filter-${selectedSnap.filterStyle || 'normal'}`}
              />

              {/* One live region for the open photo: the visible pill reports the
                  full-image load, and the position is spoken (not shown) when
                  stepping, so a screen reader hears where it landed. */}
              <div role="status" className="absolute bottom-2 right-2">
                {snaps.length > 1 && selectedIndex !== -1 && (
                  <span className="sr-only">{`Photo ${selectedIndex + 1} of ${snaps.length}`}</span>
                )}
                {(fullImageLoading || fullImageError) && (
                  <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/55 border border-white/15 text-xs text-white">
                    {fullImageLoading ? (
                      <>
                        <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" />
                        <span>Loading full quality</span>
                      </>
                    ) : (
                      <span>Full quality unavailable</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Step through the archive in grid order without closing, from a row
                below the photo so the controls never cover it. At an end the
                button keeps its space (`invisible`, disabled, hidden from
                assistive tech) so the row does not shift; there is no wrap. */}
            {snaps.length > 1 && selectedIndex !== -1 && (
              <div className="flex items-center justify-between">
                <IconButton
                  ref={previousButtonRef}
                  aria-label="Previous photo"
                  icon={<ChevronLeft />}
                  variant="solid"
                  size="sm"
                  onClick={() => onNavButton(-1)}
                  disabled={!hasPrevious}
                  aria-hidden={hasPrevious ? undefined : true}
                  className={hasPrevious ? '' : 'invisible'}
                />
                {/* Visible position; the status region above speaks it. */}
                <span className="text-xs text-ink-400" aria-hidden="true">
                  {`${selectedIndex + 1} of ${snaps.length}`}
                </span>
                <IconButton
                  ref={nextButtonRef}
                  aria-label="Next photo"
                  icon={<ChevronRight />}
                  variant="solid"
                  size="sm"
                  onClick={() => onNavButton(1)}
                  disabled={!hasNext}
                  aria-hidden={hasNext ? undefined : true}
                  className={hasNext ? '' : 'invisible'}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h4 id={detailTitleId} className="text-sm font-bold text-ink-100 truncate">{selectedSnap.senderName}</h4>
                <p className="text-xs text-ink-400">{formatDate(selectedSnap.createdAt)}</p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {selectedSnap.filterStyle && selectedSnap.filterStyle !== 'normal' && (
                  <span className="px-2.5 py-1 rounded-full bg-brand-500/20 text-brand-300 text-xs font-semibold border border-brand-500/30 uppercase">
                    {selectedSnap.filterStyle}
                  </span>
                )}

                <Button
                  variant="secondary"
                  size="md"
                  onClick={downloadSnap}
                  disabled={saveState === 'saving' || fullImageLoading}
                  title="Save this photo to your device"
                  icon={saveState === 'saved' ? <Check /> : <Download />}
                >
                  {saveState === 'saved'
                    ? 'Saved'
                    : saveState === 'saving'
                    ? 'Saving...'
                    : saveState === 'failed'
                    ? 'Failed'
                    : 'Save'}
                </Button>
              </div>
            </div>

            {selectedSnap.caption && (
              <div className="p-3 rounded-xl bg-white/5 border border-white/10">
                <p className="text-xs text-ink-200 font-medium">&ldquo;{selectedSnap.caption}&rdquo;</p>
              </div>
            )}

            {/* Reactions on this snap, live for both people. */}
            <div className="pt-1">
              <ReactionBar
                myReaction={myReaction}
                partnerReactions={partnerReactions}
                onReact={react}
                canReact={Boolean(currentUid) && selectedSnap.senderId !== currentUid}
              />
            </div>

            {/* Delete — only on your OWN photos. */}
            {currentUid && selectedSnap.senderId === currentUid && (
              <div className="pt-1 border-t border-white/10">
                {deleteState === 'confirm' ? (
                  <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-red-300">
                      Delete this photo for both of you? This cannot be undone.
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end sm:shrink-0">
                      <Button variant="ghost" size="md" fullWidth="mobile" onClick={() => setDeleteState('idle')}>
                        Cancel
                      </Button>
                      <Button variant="danger" size="md" fullWidth="mobile" onClick={confirmDeleteSnap}>
                        Delete
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteState('confirm')}
                    disabled={deleteState === 'deleting'}
                    icon={<Trash2 />}
                    className="mt-2 !text-red-400"
                  >
                    {deleteState === 'deleting'
                      ? 'Deleting...'
                      : deleteState === 'failed'
                      ? 'Could not delete — try again'
                      : 'Delete this photo'}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </Modal>
    </Card>
  );
}
