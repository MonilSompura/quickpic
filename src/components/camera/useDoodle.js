import { useState, useRef, useEffect, useCallback } from 'react';

/**
 * Doodle stroke appearance, in canvas pixels.
 *
 * This is `brand-500`, so a doodle matches the app's accent — but it is a literal
 * rather than a theme reference on purpose: the stroke is drawn over arbitrary
 * photos, so its real requirement is staying visible against unknown pixels, not
 * matching the UI. If a future palette moves somewhere that disappears into typical
 * photos, change this independently.
 */
const DOODLE_STROKE_COLOR = '#FF2E8F';
const DOODLE_STROKE_WIDTH = 10;

/** Converts client coordinates to canvas pixel coordinates. */
const canvasPointFrom = (clientX, clientY, canvas) => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (clientX - rect.left) * (canvas.width / rect.width),
    y: (clientY - rect.top) * (canvas.height / rect.height),
  };
};

/** Applies the stroke style. Re-applied per stroke because a canvas resize resets it. */
const applyStrokeStyle = (ctx) => {
  ctx.strokeStyle = DOODLE_STROKE_COLOR;
  ctx.lineWidth = DOODLE_STROKE_WIDTH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
};

/**
 * Doodle overlay canvas.
 *
 * Drawing is driven by TWO separate input paths, split by device:
 *
 *  - Mouse and stylus go through React's pointer events (`startDrawing`, `draw`,
 *    `stopDrawing`).
 *  - FINGERS go through real `touchstart`/`touchmove` listeners attached in an
 *    effect with `{ passive: false }`.
 *
 * The split exists because of a concrete failure. Pointer events alone worked in a
 * desktop browser but not in the Android WebView: a vertical drag on the photo is
 * ambiguous, and the WebView resolves it as a page scroll, firing `pointercancel`
 * and killing the stroke a few pixels in. The fix for that is `preventDefault()` on
 * `touchmove` — and React attaches `touchstart`/`touchmove` as PASSIVE listeners, so
 * calling `preventDefault()` inside an `onTouchMove` prop does nothing at all
 * (the browser only warns). Attaching them manually is the only way to get a
 * cancelable listener, which is why the effect below exists rather than more JSX
 * props.
 *
 * Pointer handlers ignore `pointerType === 'touch'` so a finger is never handled
 * twice, and the two paths share one stroke core so they cannot drift apart.
 *
 * `setPointerCapture` keeps a mouse stroke tracking the cursor outside the canvas.
 * `pointerleave` is deliberately NOT wired up: with capture in play it can fire
 * mid-gesture and end a stroke that is still in progress.
 *
 * The overlay's size is not owned here: the caller sizes the canvas to the captured
 * photo's pixels (`doodleSize` in `useCapture`), and every stroke maps client
 * coordinates through the canvas's own `width`/`height`.
 */
export function useDoodle() {
  const [drawingMode, setDrawingMode] = useState(false);

  // Whether the user has drawn anything on the overlay. Gates the (non-trivial)
  // compositing work in `composeCapturedImage` so an undrawn snap is published
  // byte-for-byte as captured.
  const [hasDoodle, setHasDoodle] = useState(false);

  const drawingCanvasRef = useRef(null);
  const isDrawing = useRef(false);

  const beginStrokeAt = useCallback((clientX, clientY) => {
    const canvas = drawingCanvasRef.current;
    if (!canvas) {
      return;
    }
    isDrawing.current = true;
    setHasDoodle(true);

    const { x, y } = canvasPointFrom(clientX, clientY, canvas);
    const ctx = canvas.getContext('2d');
    applyStrokeStyle(ctx);
    ctx.beginPath();
    ctx.moveTo(x, y);
    // Draw a dot immediately, so a tap leaves a mark rather than nothing.
    ctx.lineTo(x, y);
    ctx.stroke();
  }, []);

  const extendStrokeTo = useCallback((clientX, clientY) => {
    const canvas = drawingCanvasRef.current;
    if (!isDrawing.current || !canvas) {
      return;
    }
    const { x, y } = canvasPointFrom(clientX, clientY, canvas);
    const ctx = canvas.getContext('2d');
    applyStrokeStyle(ctx);
    ctx.lineTo(x, y);
    ctx.stroke();
  }, []);

  const endStroke = useCallback(() => {
    isDrawing.current = false;
  }, []);

  // --- Mouse / stylus, via React pointer events -----------------------------

  const startDrawing = (e) => {
    // Fingers are handled by the touch listeners in the effect below.
    if (!drawingMode || e.pointerType === 'touch' || !drawingCanvasRef.current) return;
    const canvas = drawingCanvasRef.current;

    // Keep receiving moves even if the cursor leaves the canvas bounds.
    if (typeof canvas.setPointerCapture === 'function' && e.pointerId !== undefined) {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Capture is a nicety; drawing still works without it.
      }
    }
    beginStrokeAt(e.clientX, e.clientY);
  };

  const draw = (e) => {
    if (!drawingMode || e.pointerType === 'touch') return;
    extendStrokeTo(e.clientX, e.clientY);
  };

  const stopDrawing = (e) => {
    if (e && e.pointerType === 'touch') return;
    endStroke();
    const canvas = drawingCanvasRef.current;
    if (
      canvas &&
      typeof canvas.releasePointerCapture === 'function' &&
      e &&
      e.pointerId !== undefined
    ) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Already released, or capture was never taken.
      }
    }
  };

  // --- Fingers, via non-passive native touch listeners ----------------------

  useEffect(() => {
    const canvas = drawingCanvasRef.current;
    if (!drawingMode || !canvas) {
      return undefined;
    }

    const onTouchStart = (event) => {
      if (event.touches.length !== 1) {
        // Two fingers is a pinch/zoom, not a stroke. Leave it to the browser.
        return;
      }
      // Stops the WebView claiming the gesture as a scroll, which is what was
      // cancelling strokes on Android.
      event.preventDefault();
      const touch = event.touches[0];
      beginStrokeAt(touch.clientX, touch.clientY);
    };

    const onTouchMove = (event) => {
      if (!isDrawing.current || event.touches.length !== 1) {
        return;
      }
      event.preventDefault();
      const touch = event.touches[0];
      extendStrokeTo(touch.clientX, touch.clientY);
    };

    const onTouchEnd = (event) => {
      if (isDrawing.current) {
        event.preventDefault();
      }
      endStroke();
    };

    // `passive: false` is the entire point — without it `preventDefault()` is ignored.
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: false });

    return () => {
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [drawingMode, beginStrokeAt, extendStrokeTo, endStroke]);

  const clearDrawing = useCallback(() => {
    if (drawingCanvasRef.current) {
      const ctx = drawingCanvasRef.current.getContext('2d');
      ctx.clearRect(0, 0, drawingCanvasRef.current.width, drawingCanvasRef.current.height);
    }
    setHasDoodle(false);
  }, []);

  /**
   * Turns drawing off and discards the strokes, for when the photo they were drawn
   * on is going away (retake, or after a successful send).
   */
  const resetDoodle = useCallback(() => {
    setDrawingMode(false);
    clearDrawing();
  }, [clearDrawing]);

  return {
    drawingMode,
    setDrawingMode,
    hasDoodle,
    drawingCanvasRef,
    beginStrokeAt,
    extendStrokeTo,
    endStroke,
    startDrawing,
    draw,
    stopDrawing,
    clearDrawing,
    resetDoodle,
  };
}
