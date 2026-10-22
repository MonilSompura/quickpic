import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { LazyTab } from './lazy';
import { onIdle } from '../utils/onIdle';
import { useCameraStream } from './camera/useCameraStream';
import { useCapture } from './camera/useCapture';
import { useDoodle } from './camera/useDoodle';
import { useSendSnap } from './camera/useSendSnap';
import CameraFrame from './camera/CameraFrame';
import EditToolbar from './camera/EditToolbar';
import FilterPicker from './camera/FilterPicker';
import CaptionField from './camera/CaptionField';
import CaptureControls from './camera/CaptureControls';
import SendBar from './camera/SendBar';
import { filterClassFor } from './camera/filterPresets';
import { MAX_BOX_WIDTH_REM, CAMERA_BOX_HEIGHT_CSS } from './camera/layout';
import { Button, Card } from './ui';

/**
 * Whether the "edits clear your doodle" toast has been shown this app session.
 * Module-level so it survives CameraSnap remounts.
 */
let doodleClearToastShown = false;

/**
 * Loads the crop editor chunk. Module-level so the lazy component is stable across
 * renders, and exported so the chunk can be prefetched before the editor opens.
 */
export const importCropEditor = () => import('./CropEditor');

/**
 * CameraSnap (Camera_Component)
 *
 * Captures a photo from the camera, optionally annotates it, and publishes it into
 * the user's single circle. The behaviour lives in hooks under `./camera/`:
 *
 * - `useCameraStream`: the web live preview and its single-stream lifecycle.
 * - `useCapture`: the captured photo, crop, and flip.
 * - `useDoodle`: the doodle overlay and its pointer/touch input.
 * - `useSendSnap`: caption, filter, and publish.
 *
 * This component wires them together and composes the presentational pieces in
 * the same folder: `CameraFrame`, `EditToolbar`, `FilterPicker`, `CaptionField`,
 * `CaptureControls`, and `SendBar`.
 */
/**
 * True when running inside the packaged Android app rather than a browser.
 *
 * On native, capture is handed to the PHONE'S OWN CAMERA APP through
 * `@capacitor/camera` — which is what the custom shutter and flip controls were only
 * ever a poor imitation of. The system camera brings autofocus, exposure, flash,
 * zoom, HDR and night mode, and it is the UI the user already knows.
 *
 * The browser keeps the `getUserMedia` preview, and that is not laziness. With
 * `source: CameraSource.Camera` the plugin's web path looks for the
 * `pwa-camera-modal` custom element and, when it is absent, silently falls back to a
 * FILE PICKER — quietly reintroducing the gallery upload this app removed on
 * purpose, since snaps have to be live photos. Adding `@capacitor/pwa-elements`
 * would avoid the picker, but its modal is itself a custom in-browser camera, so it
 * would not deliver "use the phone's camera" on the web either.
 *
 * The seam is narrow: both paths produce a data URL, and everything downstream —
 * crop, doodle, filter, caption, publish — is shared.
 */
const isNativeApp = Capacitor.isNativePlatform();

/**
 * The camera Card. It sets the inputs to `CAMERA_BOX_HEIGHT_CSS`: `--camera-pad`
 * (main `pt-4` + tab wrapper `py-3` + this Card's padding), the floor
 * `--camera-box-min` (`CAMERA_BOX_MIN_CSS` in portrait), and
 * `--camera-controls-h` (the measured controls under the box).
 *
 * Under `max-height: 499px` (short landscape) the box and the controls sit side
 * by side, so the controls take no height from the box and the floor drops to
 * `CAMERA_BOX_MIN_REM`. Banners wrap onto their own row above.
 */
const CARD_CLASS = [
  'w-full max-w-md mx-auto p-3 sm:p-5 relative',
  '[--camera-pad:4rem] sm:[--camera-pad:5rem] [--camera-box-min:min(45dvh,30rem)] [--camera-controls-h:var(--controls-h,0px)]',
  '[@media(max-height:499px)]:flex [@media(max-height:499px)]:flex-row [@media(max-height:499px)]:flex-wrap',
  '[@media(max-height:499px)]:items-start [@media(max-height:499px)]:gap-4 [@media(max-height:499px)]:max-w-2xl [@media(max-height:499px)]:p-3',
  '[@media(max-height:499px)]:[--camera-pad:3rem] [@media(max-height:499px)]:[--camera-box-min:10rem] [@media(max-height:499px)]:[--camera-controls-h:0px]',
].join(' ');

/** Banners span the Card; in short landscape they take their own row above the box. */
const BANNER_ROW_CLASS = '[@media(max-height:499px)]:basis-full';

/**
 * Everything below the box. Its height is `--controls-h`. `flow-root` keeps the
 * children's margins inside it so the measurement is the space it takes. In
 * short landscape it is the side column, bounded by the space the box has.
 */
const CONTROLS_CLASS = [
  'flow-root',
  '[@media(max-height:499px)]:flex [@media(max-height:499px)]:flex-col [@media(max-height:499px)]:flex-1 [@media(max-height:499px)]:min-w-0',
  '[@media(max-height:499px)]:max-h-[max(var(--camera-box-min),calc(100dvh_-_var(--header-h)_-_var(--nav-h)_-_var(--camera-pad)))]',
].join(' ');

/** The edit rows. They scroll in short landscape; the shutter or Send stays pinned after them. */
const EDIT_ROWS_CLASS =
  '[@media(max-height:499px)]:flex-1 [@media(max-height:499px)]:min-h-0 [@media(max-height:499px)]:overflow-y-auto [@media(max-height:499px)]:overscroll-contain';

function CameraSnap({ user, circleId, onSnapSent, onRequestAuth, onToast }) {
  // Read through a ref so the edit handlers below stay stable if `onToast` changes.
  const onToastRef = useRef(onToast);
  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  // Capture, re-crop, and send feedback. Shared by `useCapture` and `useSendSnap`,
  // so it lives here rather than in either.
  const [securityError, setSecurityError] = useState(null);

  // On native, capture goes through the system camera app, so no in-app stream is
  // requested.
  const {
    cameraStatus,
    cameraError,
    facingMode,
    isMirrored,
    previewRatio,
    setPreviewRatio,
    videoRef,
    streamRef,
    mountedRef,
    startCamera,
    flipCamera,
  } = useCameraStream({ enabled: !isNativeApp });

  const {
    drawingMode,
    setDrawingMode,
    hasDoodle,
    drawingCanvasRef,
    startDrawing,
    draw,
    stopDrawing,
    clearDrawing,
    resetDoodle,
  } = useDoodle();

  const {
    capturedImage,
    sourceFrame,
    cropRect,
    cropMode,
    setCropMode,
    isFlipped,
    isRecropping,
    doodleSize,
    flashEffect,
    canvasRef,
    takePhotoNative,
    takePhotoWeb,
    applyCrop,
    clearCrop,
    flipPhoto,
    retake,
    clearCapture,
  } = useCapture({
    videoRef,
    mountedRef,
    isMirrored,
    clearDrawing,
    resetDoodle,
    setSecurityError,
  });

  // Re-attach the stream to the <video> element whenever it (re)mounts, e.g.
  // after returning from the captured-image view back to the live preview.
  useEffect(() => {
    if (cameraStatus === 'ready' && !capturedImage && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [cameraStatus, capturedImage, videoRef, streamRef]);

  // Warm the crop editor chunk once per mount, after the first capture, so
  // opening it hits the module cache. A failed prefetch is silent; the
  // on-demand load retries the network.
  const cropPrefetchedRef = useRef(false);
  const hasCapture = capturedImage !== null;
  useEffect(() => {
    if (!hasCapture || cropPrefetchedRef.current) return undefined;
    return onIdle(() => {
      cropPrefetchedRef.current = true;
      importCropEditor().catch(() => {});
    });
  }, [hasCapture]);

  /**
   * Bakes the doodle overlay into the captured photo, returning a new data URL.
   *
   * WHY: the overlay is a separate `<canvas>` positioned on top of the photo. It
   * was never composited into anything — `sendSnap` published the untouched
   * `capturedImage`, so a doodle the user drew was rendered locally, looked
   * committed, and was then silently thrown away on send. The recipient saw a
   * clean photo.
   *
   * The overlay canvas is sized to the captured photo's own pixel dimensions, so
   * overlay coordinates and photo coordinates are the same space and the draw below
   * is 1:1 — no rescaling, and strokes land exactly where they were drawn. (The
   * overlay used to be a fixed 640x480 landscape space stretched over the box by
   * CSS, which made placement approximate for anything that was not 4:3.)
   *
   * Returns the original data URL unchanged when there is nothing to bake.
   *
   * @returns {Promise<string>} a data URL with the doodle merged in
   */
  const composeCapturedImage = useCallback(async () => {
    if (!capturedImage || !hasDoodle || !drawingCanvasRef.current) {
      return capturedImage;
    }

    const overlay = drawingCanvasRef.current;

    const base = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not read the captured photo.'));
      image.src = capturedImage;
    });

    const width = base.naturalWidth || base.width;
    const height = base.naturalHeight || base.height;

    const composite = document.createElement('canvas');
    composite.width = width;
    composite.height = height;
    const ctx = composite.getContext('2d');

    ctx.drawImage(base, 0, 0, width, height);
    // Overlay and photo share a coordinate space, so this is a direct blit. The
    // explicit source/destination rects still handle the fallback case where the
    // overlay was sized before a photo existed.
    ctx.drawImage(overlay, 0, 0, overlay.width, overlay.height, 0, 0, width, height);

    return composite.toDataURL('image/jpeg', 0.92);
  }, [capturedImage, hasDoodle, drawingCanvasRef]);

  // After a successful send: drop the photo and the doodle drawn on it.
  const resetAfterSend = useCallback(() => {
    clearCapture();
    resetDoodle();
  }, [clearCapture, resetDoodle]);

  const {
    caption,
    setCaption,
    selectedFilter,
    setSelectedFilter,
    isSending,
    sendSnap,
  } = useSendSnap({
    user,
    circleId,
    onSnapSent,
    onRequestAuth,
    capturedImage,
    compose: composeCapturedImage,
    reset: resetAfterSend,
    setSecurityError,
  });

  const openCropEditor = useCallback(() => setCropMode(true), [setCropMode]);
  const closeCropEditor = useCallback(() => setCropMode(false), [setCropMode]);
  const toggleDoodle = useCallback(() => setDrawingMode(!drawingMode), [setDrawingMode, drawingMode]);

  // Crop, remove crop and flip all wipe the doodle. Say so once per app session,
  // the first time it actually happens.
  const warnDoodleCleared = useCallback(() => {
    if (!hasDoodle || doodleClearToastShown) return;
    doodleClearToastShown = true;
    onToastRef.current?.('Cropping or flipping clears your doodle');
  }, [hasDoodle]);
  const handleApplyCrop = useCallback(
    (rect) => {
      warnDoodleCleared();
      applyCrop(rect);
    },
    [warnDoodleCleared, applyCrop]
  );
  const handleClearCrop = useCallback(() => {
    if (cropRect) warnDoodleCleared();
    clearCrop();
  }, [cropRect, warnDoodleCleared, clearCrop]);
  const handleFlipPhoto = useCallback(() => {
    warnDoodleCleared();
    flipPhoto();
  }, [warnDoodleCleared, flipPhoto]);

  const filterClass = filterClassFor(selectedFilter);
  const cameraFailed = cameraStatus === 'error';

  /**
   * Ratio the photo box should use.
   *
   * Before the shutter that is the camera's own frame ratio; after it, the shape of
   * whatever is currently on screen — which, now that crops are arbitrary, is whatever
   * the user selected. Derived from the doodle overlay's size because that is already
   * kept in step with the displayed photo's real pixel dimensions.
   *
   * Declared HERE, with the other derived render values, rather than up with the state.
   * It reads `doodleSize`, and up there `doodleSize` has not been declared yet — which
   * threw `Cannot access 'doodleSize' before initialization` and blanked the whole app.
   * The ternary hid it: with no captured photo the failing branch is never evaluated,
   * so the crash appeared only at the moment a photo was taken, and every test that
   * stopped at the live preview passed.
   */
  // After the shutter the box takes the CROPPED photo's own shape, which `doodleSize`
  // already tracks because it is set from the rendered photo's real pixels. There is
  // no separate shape to consult any more: the crop decides the ratio, so reading it
  // from the result is both simpler and impossible to disagree with.
  const boxRatio = capturedImage ? doodleSize.width / doodleSize.height : previewRatio;
  const photoBoxStyle = {
    aspectRatio: String(boxRatio),
    // Width from height, because `aspect-ratio` cannot honour both a definite
    // width and a `max-height`. The height is `CAMERA_BOX_HEIGHT_CSS`: the
    // visible viewport (`dvh`, not `vh`, which ignores the address bar) minus
    // the measured chrome, clamped between the Card's floor and the ceiling.
    width: `min(100%, ${MAX_BOX_WIDTH_REM}rem, calc(${CAMERA_BOX_HEIGHT_CSS} * ${boxRatio}))`,
  };

  const cardRef = useRef(null);
  const boxRef = useRef(null);
  const controlsRef = useRef(null);

  // Publishes the controls' height as `--controls-h` on the Card. The block is
  // absent during a crop; the crop editor measures its own controls.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const controls = controlsRef.current;
    if (!card || !controls || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      card.style.setProperty('--controls-h', `${controls.getBoundingClientRect().height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls);
    return () => observer.disconnect();
  }, [cropMode]);

  // While the caption is focused, pin the box at its current height so neither
  // the keyboard shrinking `dvh` nor the controls growing can relayout it.
  const freezeBox = useCallback(() => {
    const card = cardRef.current;
    const box = boxRef.current;
    if (!card || !box) return;
    const height = box.getBoundingClientRect().height;
    if (height > 0) card.style.setProperty('--camera-box-frozen', `${height}px`);
  }, []);
  const unfreezeBox = useCallback(() => {
    cardRef.current?.style.removeProperty('--camera-box-frozen');
  }, []);
  // The caption can unmount while focused (send, retake, crop) without a blur.
  const captionShown = capturedImage !== null && !cropMode;
  useEffect(() => {
    if (!captionShown) unfreezeBox();
  }, [captionShown, unfreezeBox]);

  return (
    <Card ref={cardRef} padding={null} className={CARD_CLASS}>
      <canvas ref={canvasRef} className="hidden" />

      {/* No "Take Photo" heading. The bottom tab bar already says Snap, and on a
          phone this screen has to fit in one viewport — a decorative title row is
          the first thing worth spending for preview height. */}

      {/* Camera error banner — persists even while a captured snap is shown (7.5).
          Web only: on native there is no in-app stream to fail, and a failure to open
          the system camera is surfaced through `securityError` below. */}
      {cameraFailed && (
        <div className={`mb-3 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-2 ${BANNER_ROW_CLASS}`}>
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={14} className="shrink-0" />
            <span className="min-w-0">{cameraError || 'Camera unavailable.'}</span>
          </div>
          <Button variant="secondary" size="sm" icon={<RefreshCw />} onClick={startCamera} className="shrink-0">
            Retry
          </Button>
        </div>
      )}

      {/* Send/validation feedback bar */}
      {securityError && (
        <div className={`mb-3 p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center space-x-2 ${BANNER_ROW_CLASS}`}>
          <AlertTriangle size={14} className="shrink-0" />
          <span>{securityError}</span>
        </div>
      )}

      {/* The crop editor REPLACES the photo box rather than sitting beside it. It needs
          the same screen space to be usable, and it owns drag gestures that would
          otherwise collide with the doodle canvas underneath. It always edits
          `sourceFrame`, the uncropped original, so a crop is always re-editable. */}
      {cropMode && sourceFrame && (
        <div className="basis-full min-w-0">
          <LazyTab
            loader={importCropEditor}
            label="the crop editor"
            // A placeholder the size of the photo box, so the layout does not jump
            // while the editor chunk loads. Send stays hidden throughout: every
            // control row below is gated on `!cropMode`, not on the editor mounting.
            fallback={<div aria-hidden="true" className="mx-auto rounded-2xl bg-white/5 motion-safe:animate-pulse" style={photoBoxStyle} />}
            // Inline rather than the floating overlay pill: crop mode hides the
            // normal controls, so the failure state has to offer the way back out.
            errorFallback={(retry) => (
              <div
                role="alert"
                className="mx-auto rounded-2xl bg-white/5 border border-amber-500/30 flex flex-col items-center justify-center gap-3 p-4 text-center"
                style={photoBoxStyle}
              >
                <AlertTriangle size={22} className="text-amber-400" aria-hidden="true" />
                <p className="text-xs text-ink-100">Couldn&apos;t open the crop editor.</p>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onClick={closeCropEditor}>
                    Cancel
                  </Button>
                  <Button variant="primary" size="sm" icon={<RefreshCw />} onClick={retry}>
                    Retry
                  </Button>
                </div>
              </div>
            )}
          >
            {(CropEditor) => (
              <CropEditor
                imageSrc={sourceFrame}
                mirrored={isFlipped}
                onApply={handleApplyCrop}
                onCancel={closeCropEditor}
              />
            )}
          </LazyTab>
        </div>
      )}

      {/* The photo box. Its shape comes from `boxRatio` — the camera's own frame
          before the shutter, and the photo's actual shape after it — so
          `object-cover` has nothing left to trim. */}
      {!cropMode && (
        <CameraFrame
          boxRef={boxRef}
          photoBoxStyle={photoBoxStyle}
          flashEffect={flashEffect}
          capturedImage={capturedImage}
          filterClass={filterClass}
          caption={caption}
          cameraStatus={cameraStatus}
          cameraError={cameraError}
          cameraFailed={cameraFailed}
          isNativeApp={isNativeApp}
          isMirrored={isMirrored}
          videoRef={videoRef}
          setPreviewRatio={setPreviewRatio}
          startCamera={startCamera}
          takePhotoNative={takePhotoNative}
          drawingCanvasRef={drawingCanvasRef}
          doodleSize={doodleSize}
          drawingMode={drawingMode}
          startDrawing={startDrawing}
          draw={draw}
          stopDrawing={stopDrawing}
        />
      )}

      {!cropMode && (
        <div ref={controlsRef} className={CONTROLS_CLASS}>
          <div className={EDIT_ROWS_CLASS}>
            {/* Edits to the photo only exist once there is a photo to edit. */}
            {capturedImage && (
              <EditToolbar
                cropRect={cropRect}
                isRecropping={isRecropping}
                isFlipped={isFlipped}
                drawingMode={drawingMode}
                onCrop={openCropEditor}
                onClearCrop={handleClearCrop}
                onFlip={handleFlipPhoto}
                onToggleDoodle={toggleDoodle}
                onClearDoodle={clearDrawing}
              />
            )}

            {/* Filters are hidden during a crop: the editor is one decision at a
                time, and a filter is not the decision being made. */}
            <FilterPicker selectedFilter={selectedFilter} onSelect={setSelectedFilter} />

            {capturedImage && (
              <CaptionField caption={caption} onChange={setCaption} onFocus={freezeBox} onBlur={unfreezeBox} />
            )}
          </div>

          {/* Main Buttons. Hidden during a crop, which brings its own Cancel and
              Apply — two competing button rows is the fastest way to get Send
              pressed by mistake. */}
          {!capturedImage ? (
            // On native there is no shutter or flip here at all: the box above IS
            // the button, and the system camera owns the viewfinder and the
            // front/rear switch. These controls only exist for the browser's live
            // preview.
            isNativeApp ? null : (
              <div className="flex items-center justify-between mt-2 shrink-0">
                <CaptureControls
                  ready={cameraStatus === 'ready'}
                  facingMode={facingMode}
                  onShutter={takePhotoWeb}
                  onFlipCamera={flipCamera}
                />
              </div>
            )
          ) : (
            <SendBar isSending={isSending} onRetake={retake} onSend={sendSnap} />
          )}
        </div>
      )}
    </Card>
  );
}

export default React.memo(CameraSnap);
