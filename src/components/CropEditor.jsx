import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, X, RotateCcw, ZoomIn } from 'lucide-react';
import {
  clampPan,
  computeCoverScale,
  deriveCropRect,
  mirrorRectX,
} from '../utils/cropGeometry';
import { Button } from './ui';
import { CAMERA_BOX_HEIGHT_CSS } from './camera/layout';

/**
 * CropEditor
 *
 * An interactive crop: the user drags to choose WHICH part of the photo to send and
 * pinches (or scrolls, or drags the slider) to choose HOW MUCH of it. The region
 * inside the frame when they commit is the region that gets published — nothing
 * wider, and nothing re-centred on their behalf.
 *
 * WHY THIS REPLACED THE PRESET CROPS. The old control offered five ratios and
 * applied each as a CENTRE crop. That is a decision about shape masquerading as a
 * decision about content: if the subject was not already in the middle of the frame,
 * every ratio was wrong, and the only recourse was to send the whole photo. Choosing
 * 1:1 could not mean "this square", only "the middle square".
 *
 * The ratio buttons survive, but their job has changed. They now set the SHAPE OF
 * THE WINDOW the user is dragging the photo behind, not the crop itself.
 *
 * -------------------------------------------------------------------------------
 * WHY THE GESTURE IS CSS AND THE RESULT IS CANVAS
 * -------------------------------------------------------------------------------
 *
 * Nothing is re-encoded while the user is dragging. The photo is moved with a CSS
 * transform, which the compositor handles off the main thread, and the pixels are
 * produced exactly once — in the parent, on commit — from the source rect this
 * component hands back. Re-cropping per pointer move would mean a `toDataURL` per
 * frame and the gesture would stutter badly enough to be unusable.
 *
 * So this component owns a VIEW (`zoom`, `offset`) and reports a RECT. It never
 * touches image data itself, which also keeps it renderable under jsdom.
 *
 * -------------------------------------------------------------------------------
 * COORDINATE SPACE, AND THE MIRROR
 * -------------------------------------------------------------------------------
 *
 * All offsets are in CSS pixels of the frame, so a drag of N screen pixels changes
 * the offset by N. No conversion in the event handler, which is where a factor-of-
 * devicePixelRatio bug would be hardest to see.
 *
 * When `mirrored` is set the photo is displayed flipped, and the user's rect is
 * therefore in MIRRORED coordinates. `mirrorRectX` converts it back to the stored
 * image's coordinates on the way out. Without that step a crop would be taken from
 * the wrong side of the photo — invisibly so for a centred selection, which is
 * precisely why the conversion lives in a named, tested function.
 *
 * @param {Object} props
 * @param {string} props.imageSrc the UNCROPPED source photo, as a data URL
 * @param {boolean} props.mirrored whether the photo is displayed flipped
 * @param {(rect: {sx:number,sy:number,sWidth:number,sHeight:number}) => void} props.onApply
 *   receives the chosen region, in the STORED image's coordinates
 * @param {() => void} props.onCancel
 */

/**
 * Window shapes offered for the crop frame.
 *
 * `ratio: null` means "the photo's own shape", which at the default zoom selects the
 * whole photo — the way back to an uncropped image, and the default for that reason.
 */
const FRAME_SHAPES = [
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '3:4', label: '3:4', ratio: 3 / 4 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
];

/**
 * Zoom ceiling, as a multiple of the cover scale.
 *
 * 5x of a frame-filling image is already well past the point where a phone photo
 * turns to mush; the cap exists so the slider has a defined range and a runaway
 * pinch cannot drive the source rect down to a handful of pixels.
 */
const MAX_ZOOM = 5;

/** Wheel sensitivity. Small, because trackpads deliver many events per gesture. */
const WHEEL_ZOOM_STEP = 0.0015;

/** Widest the crop window gets. */
const MAX_FRAME_WIDTH_REM = 22;

/**
 * The editor's layout. Its frame is sized with the camera box's own clamp; the
 * controls taken from that height are this editor's rows (`--crop-controls-h`,
 * measured), not the camera controls it replaces. In short landscape the rows sit
 * in a column beside the frame, so they take nothing from its height.
 */
const ROOT_CLASS = [
  'flex flex-col gap-2.5 [--camera-controls-h:var(--crop-controls-h,0px)]',
  '[@media(max-height:499px)]:grid [@media(max-height:499px)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]',
  '[@media(max-height:499px)]:grid-rows-[auto_auto_auto_1fr] [@media(max-height:499px)]:gap-x-4',
  '[@media(max-height:499px)]:[--camera-controls-h:0px]',
].join(' ');
/** The frame takes the left column across every row in short landscape. */
const FRAME_LAYOUT_CLASS =
  '[@media(max-height:499px)]:col-start-1 [@media(max-height:499px)]:row-start-1 [@media(max-height:499px)]:row-span-4 [@media(max-height:499px)]:self-start';
/** Every other row stacks in the right column in short landscape. */
const SIDE_ROW_CLASS = '[@media(max-height:499px)]:col-start-2';

export default function CropEditor({ imageSrc, mirrored = false, onApply, onCancel }) {
  const rootRef = useRef(null);
  const frameRef = useRef(null);

  // Publishes the height of everything but the frame as `--crop-controls-h`.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    if (!root || !frame || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const rest = root.getBoundingClientRect().height - frame.getBoundingClientRect().height;
      root.style.setProperty('--crop-controls-h', `${Math.max(0, rest)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  // Natural pixel dimensions of the source, measured rather than assumed — the
  // native camera decides its own output size.
  const [imageSize, setImageSize] = useState(null);
  const [loadError, setLoadError] = useState(null);

  // CSS size of the crop window. Measured, because it is driven by the container
  // width and the chosen ratio, and the derived rect is only correct if the number
  // used here is the number actually on screen.
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });

  const [shapeId, setShapeId] = useState('original');
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  // Live pointers, keyed by id, so one finger pans and two pinch. A Map in a ref
  // rather than state: it changes on every move and no render depends on it.
  const pointersRef = useRef(new Map());
  // Pinch baseline: the finger separation and zoom at the moment the second finger
  // landed. Zoom is derived from the RATIO against this baseline rather than
  // accumulated per event, so rounding cannot drift over a long gesture.
  const pinchRef = useRef(null);

  const shape = useMemo(
    () => FRAME_SHAPES.find((candidate) => candidate.id === shapeId) || FRAME_SHAPES[0],
    [shapeId]
  );

  // Decode the source once to learn its real dimensions.
  useEffect(() => {
    let cancelled = false;
    const probe = new Image();
    probe.onload = () => {
      if (cancelled) {
        return;
      }
      setImageSize({
        width: probe.naturalWidth || probe.width,
        height: probe.naturalHeight || probe.height,
      });
    };
    probe.onerror = () => {
      if (!cancelled) {
        setLoadError('Could not read the photo.');
      }
    };
    probe.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [imageSrc]);

  /**
   * The frame's ratio. `null` (the "Original" shape) resolves to the photo's own
   * ratio, so the default window matches the default photo and the initial view is
   * the whole thing.
   */
  const frameRatio =
    shape.ratio ||
    (imageSize && imageSize.height > 0 ? imageSize.width / imageSize.height : 3 / 4);

  // Measure the frame. `ResizeObserver` keeps it correct across rotation and the
  // ratio changes above; the immediate read covers first paint and environments
  // without the observer (jsdom), where it is the only measurement that happens.
  useLayoutEffect(() => {
    const node = frameRef.current;
    if (!node) {
      return undefined;
    }

    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setFrameSize({ width: rect.width, height: rect.height });
      }
    };

    measure();

    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [frameRatio]);

  const coverScale = imageSize
    ? computeCoverScale(imageSize.width, imageSize.height, frameSize.width, frameSize.height)
    : 1;
  const scale = coverScale * zoom;

  const displayWidth = imageSize ? imageSize.width * scale : 0;
  const displayHeight = imageSize ? imageSize.height * scale : 0;

  /**
   * Applies a new zoom, keeping whatever is under the centre of the frame under the
   * centre of the frame.
   *
   * The content at the frame centre sits at source offset `imageWidth / 2 -
   * offsetX / scale`, so holding it still across a scale change by factor `k`
   * requires the offset to scale by `k` too. Leaving the offset alone instead makes
   * the photo appear to slide sideways as you zoom, which reads as a bug.
   */
  const applyZoom = useCallback(
    (nextZoomRaw) => {
      const nextZoom = Math.min(MAX_ZOOM, Math.max(1, nextZoomRaw));
      setZoom((currentZoom) => {
        if (nextZoom === currentZoom) {
          return currentZoom;
        }
        const k = nextZoom / currentZoom;
        setOffset((currentOffset) => {
          if (!imageSize) {
            return currentOffset;
          }
          const nextScale = coverScale * nextZoom;
          return clampPan(
            currentOffset.x * k,
            currentOffset.y * k,
            imageSize.width * nextScale,
            imageSize.height * nextScale,
            frameSize.width,
            frameSize.height
          );
        });
        return nextZoom;
      });
    },
    [coverScale, frameSize.height, frameSize.width, imageSize]
  );

  // Re-clamp whenever the geometry underneath the offset changes. A pan that was
  // legal in a 1:1 window can expose an edge in 16:9, and an out-of-bounds offset
  // would put blank space inside the crop.
  useEffect(() => {
    if (!imageSize || frameSize.width === 0) {
      return;
    }
    setOffset((current) =>
      clampPan(
        current.x,
        current.y,
        imageSize.width * scale,
        imageSize.height * scale,
        frameSize.width,
        frameSize.height
      )
    );
  }, [imageSize, scale, frameSize.width, frameSize.height]);

  const panBy = useCallback(
    (dx, dy) => {
      if (!imageSize) {
        return;
      }
      setOffset((current) =>
        clampPan(
          current.x + dx,
          current.y + dy,
          displayWidth,
          displayHeight,
          frameSize.width,
          frameSize.height
        )
      );
    },
    [displayWidth, displayHeight, frameSize.width, frameSize.height, imageSize]
  );

  const handlePointerDown = useCallback((event) => {
    // Capture so the gesture survives the pointer leaving the frame mid-drag.
    if (event.currentTarget.setPointerCapture) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinchRef.current = null;
  }, []);

  const handlePointerMove = useCallback(
    (event) => {
      const pointers = pointersRef.current;
      const previous = pointers.get(event.pointerId);
      if (!previous) {
        return;
      }
      const current = { x: event.clientX, y: event.clientY };
      pointers.set(event.pointerId, current);

      if (pointers.size >= 2) {
        // Pinch. Take the first two live pointers and compare their separation to
        // the baseline captured when the gesture began.
        const [a, b] = Array.from(pointers.values());
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (!pinchRef.current || pinchRef.current.distance <= 0) {
          pinchRef.current = { distance, zoom };
          return;
        }
        applyZoom(pinchRef.current.zoom * (distance / pinchRef.current.distance));
        return;
      }

      // Single pointer: a pan. The delta is already in frame CSS pixels.
      panBy(current.x - previous.x, current.y - previous.y);
    },
    [applyZoom, panBy, zoom]
  );

  const endPointer = useCallback((event) => {
    pointersRef.current.delete(event.pointerId);
    // Drop the pinch baseline so lifting one finger of two does not make the
    // remaining finger jump the zoom on its next move.
    pinchRef.current = null;
  }, []);

  const handleWheel = useCallback(
    (event) => {
      event.preventDefault();
      applyZoom(zoom * (1 - event.deltaY * WHEEL_ZOOM_STEP));
    },
    [applyZoom, zoom]
  );

  const reset = useCallback(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const commit = useCallback(() => {
    if (!imageSize || frameSize.width === 0 || frameSize.height === 0) {
      return;
    }
    const rect = deriveCropRect({
      imageWidth: imageSize.width,
      imageHeight: imageSize.height,
      frameWidth: frameSize.width,
      frameHeight: frameSize.height,
      scale,
      offsetX: offset.x,
      offsetY: offset.y,
    });
    // The rect is in what the user SAW. Convert to what is STORED.
    onApply(mirrored ? mirrorRectX(rect, imageSize.width) : rect);
  }, [frameSize.height, frameSize.width, imageSize, mirrored, offset.x, offset.y, onApply, scale]);

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div ref={rootRef} className={ROOT_CLASS}>
      {/* Window shapes. These size the frame the photo moves behind — they are not
          the crop, which is wherever the user drags the photo to. */}
      <div
        role="group"
        aria-label="Crop shape"
        className={`flex items-center gap-1.5 flex-wrap justify-center ${SIDE_ROW_CLASS}`}
      >
        {FRAME_SHAPES.map((candidate) => (
          <Button
            key={candidate.id}
            variant="ghost"
            size="sm"
            onClick={() => setShapeId(candidate.id)}
            aria-pressed={shapeId === candidate.id}
            className="px-3 tabular-nums aria-pressed:bg-brand-500 aria-pressed:text-white"
          >
            {candidate.label}
          </Button>
        ))}
      </div>

      {/* The crop window. `touchAction: none` is what makes a one-finger drag reach
          the pointer handlers at all — without it the browser claims the gesture for
          scrolling and the photo never moves. */}
      <div
        ref={frameRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onWheel={handleWheel}
        onContextMenu={(event) => event.preventDefault()}
        className={`relative mx-auto ${FRAME_LAYOUT_CLASS} overflow-hidden rounded-2xl bg-black border border-white/10 flex items-center justify-center cursor-move select-none`}
        style={{
          aspectRatio: String(frameRatio),
          width: `min(100%, ${MAX_FRAME_WIDTH_REM}rem, calc(${CAMERA_BOX_HEIGHT_CSS} * ${frameRatio}))`,
          touchAction: 'none',
          WebkitUserSelect: 'none',
          userSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
      >
        {imageSize && !loadError ? (
          <img
            src={imageSrc}
            alt=""
            draggable={false}
            width={imageSize.width}
            height={imageSize.height}
            style={{
              // Laid out at natural size and centred by the flex parent, so `scale`
              // is relative to the source pixels and `translate` is in frame pixels.
              width: `${imageSize.width}px`,
              height: `${imageSize.height}px`,
              maxWidth: 'none',
              maxHeight: 'none',
              transformOrigin: 'center center',
              // Read right to left: mirror, then scale, then move. Keeping the mirror
              // innermost is what lets `offset` stay in plain screen pixels.
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) scaleX(${
                mirrored ? -1 : 1
              })`,
              willChange: 'transform',
            }}
          />
        ) : (
          <p className="text-xs text-ink-400 p-4 text-center">
            {loadError || 'Loading photo…'}
          </p>
        )}

        {/* Rule-of-thirds guides. Non-interactive, and purely to help line a subject
            up — the frame edge is the actual crop boundary. */}
        <div className="pointer-events-none absolute inset-0 z-10" aria-hidden="true">
          <div className="absolute inset-y-0 left-1/3 w-px bg-white/15" />
          <div className="absolute inset-y-0 left-2/3 w-px bg-white/15" />
          <div className="absolute inset-x-0 top-1/3 h-px bg-white/15" />
          <div className="absolute inset-x-0 top-2/3 h-px bg-white/15" />
        </div>
      </div>

      {/* Zoom slider. The pinch and the wheel are the natural gestures, but neither is
          available to a keyboard, and on a desktop browser without a trackpad the
          slider is the only way to zoom at all. */}
      <div className={`flex items-center gap-2 w-full max-w-[22rem] mx-auto ${SIDE_ROW_CLASS}`}>
        <ZoomIn size={13} className="text-ink-500 shrink-0" aria-hidden="true" />
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          onChange={(event) => applyZoom(Number(event.target.value))}
          aria-label="Zoom"
          aria-valuetext={`${zoomPercent}%`}
          className="flex-1 min-h-11 accent-brand-500"
        />
        <span className="text-xs text-ink-400 tabular-nums w-10 text-right">
          {zoomPercent}%
        </span>
      </div>

      <p className={`text-center text-xs text-ink-400 ${SIDE_ROW_CLASS}`}>
        Drag to move, pinch or scroll to zoom. Only what is inside the frame is sent.
      </p>

      <div className={`flex items-center justify-between gap-2 ${SIDE_ROW_CLASS} [@media(max-height:499px)]:self-start`}>
        <Button variant="secondary" size="sm" icon={<X />} onClick={onCancel}>
          Cancel
        </Button>

        <Button variant="ghost" size="sm" icon={<RotateCcw />} onClick={reset}>
          Reset
        </Button>

        <Button variant="primary" size="sm" icon={<Check />} onClick={commit} disabled={!imageSize || !!loadError}>
          Apply crop
        </Button>
      </div>
    </div>
  );
}
