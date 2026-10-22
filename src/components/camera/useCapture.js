import { useState, useRef, useEffect, useCallback } from 'react';
import { Camera as NativeCamera, CameraResultType, CameraSource } from '@capacitor/camera';
import { validateDataUrl } from '../../utils/securityValidator';
import { computeTargetDimensions, FULL_MAX_DIMENSION } from '../../utils/imageOptimizer';

/** JPEG quality for the intermediate capture and re-crop encodes. */
const CAPTURE_QUALITY = 0.92;

/**
 * Fallback size for the doodle overlay when the captured photo's real dimensions
 * are unknown. Portrait, matching the preview box.
 *
 * The overlay is normally sized to the captured image's OWN pixel dimensions (see
 * `doodleSize`), so overlay coordinates map 1:1 onto the photo. It used to be a
 * fixed 640x480 landscape space stretched over the box by CSS, which meant strokes
 * had to be rescaled on compositing and landed only approximately.
 */
const DOODLE_FALLBACK_WIDTH = 768;
const DOODLE_FALLBACK_HEIGHT = 1024;

/**
 * The captured photo and every edit applied to it: capture (native and web), crop,
 * and horizontal flip.
 *
 * @param {object} options
 * @param {React.MutableRefObject<HTMLVideoElement|null>} options.videoRef live preview, read by the web shutter
 * @param {React.MutableRefObject<boolean>} options.mountedRef false once the camera screen has unmounted
 * @param {boolean} options.isMirrored whether the web capture is mirrored (front camera)
 * @param {() => void} options.clearDrawing discards doodle strokes when the photo is re-rendered
 * @param {() => void} options.resetDoodle turns drawing off and discards strokes on retake
 * @param {(message: string|null) => void} options.setSecurityError capture/validation feedback
 */
export function useCapture({
  videoRef,
  mountedRef,
  isMirrored,
  clearDrawing,
  resetDoodle,
  setSecurityError,
}) {
  const [capturedImage, setCapturedImage] = useState(null);
  const [flashEffect, setFlashEffect] = useState(false);

  // The region of the ORIGINAL the user chose to send, in that original's pixel
  // coordinates, or `null` for the whole photo.
  //
  // This is the crop itself, and it is deliberately a RECT rather than a ratio. A
  // ratio can only express a shape, which forced the old control to guess the
  // position and always guess "centred" — so a subject standing off to one side
  // could not be cropped to at all. A rect says both things at once.
  //
  // Held against `sourceFrame` rather than against the displayed photo so it stays
  // re-editable: reopening the editor re-crops the original, never a crop of a crop.
  const [cropRect, setCropRect] = useState(null);

  // Whether the crop editor is open, replacing the photo box with the interactive
  // frame. Cropping is a mode because it needs the whole box and its own gestures —
  // dragging to pan cannot coexist with dragging to doodle in the same surface.
  const [cropMode, setCropMode] = useState(false);

  // Whether the captured photo is mirrored left-to-right.
  //
  // WHY THIS IS A MANUAL CONTROL AND NOT AUTOMATIC: phone camera apps disagree about
  // what to write for a selfie. Some save the MIRRORED image you framed in the
  // viewfinder, some save the true sensor image, and a few offer a "save selfies as
  // previewed" setting to pick. On the native path this app hands capture to that
  // camera app and stores whatever comes back, so the incoming orientation is the
  // phone's decision, not ours.
  //
  // It cannot be corrected automatically because `getPhoto` does not report WHICH
  // LENS took the photo. Blanket-flipping every native capture would correct selfies
  // and corrupt every rear-camera shot — reversing text and turning a scene into its
  // own reflection. So the person who knows which lens they used decides, with one
  // tap, while looking at the result.
  //
  // Applied on top of the crop rather than baked into `sourceFrame`, so it stays
  // reversible and composes with a shape change in either order.
  const [isFlipped, setIsFlipped] = useState(false);

  // The full, UNCROPPED frame from the moment of capture, kept so the crop can be
  // changed after the shot without needing the camera to still be live. Cropping
  // is destructive, so re-cropping the already-cropped `capturedImage` would only
  // ever shrink it further — switching 1:1 -> 3:4 could never recover the top and
  // bottom that the square crop threw away. Cleared on retake and after sending.
  const [sourceFrame, setSourceFrame] = useState(null);

  // True while an async re-crop is in flight, to disable the shape buttons so two
  // overlapping re-crops cannot race and leave the photo and `doodleSize`
  // describing different shapes.
  const [isRecropping, setIsRecropping] = useState(false);

  // Intrinsic size of the doodle overlay, set to the captured photo's real pixel
  // dimensions when a photo is taken. Matching them means overlay coordinates ARE
  // photo coordinates, so `composeCapturedImage` needs no scaling and strokes land
  // exactly where they were drawn — including for a photo whose aspect ratio is not
  // the preview box's.
  const [doodleSize, setDoodleSize] = useState({
    width: DOODLE_FALLBACK_WIDTH,
    height: DOODLE_FALLBACK_HEIGHT,
  });

  const canvasRef = useRef(null);
  // Pending capture-flash timer, so it can be cleared on unmount.
  const flashTimerRef = useRef(null);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    },
    []
  );

  /**
   * Accepts a freshly captured photo, whichever path produced it.
   *
   * Both capture paths converge here, which is what keeps the native and web flows
   * behaving identically from this point on. It validates, measures the real pixel
   * dimensions, and resets the crop to "Original" — a shape chosen while editing the
   * previous photo must not silently apply to the next one.
   *
   * @param {string} dataUrl the captured photo
   * @returns {Promise<boolean>} whether the photo was accepted
   */
  const acceptPhoto = useCallback(async (dataUrl) => {
    const validation = validateDataUrl(dataUrl);
    if (!validation.valid) {
      setSecurityError(`Security Check Failed: ${validation.error}`);
      return false;
    }

    // Measure rather than assume: the native camera decides its own output size, and
    // the doodle overlay has to match the photo's pixels exactly for strokes to land
    // where they were drawn.
    let width = DOODLE_FALLBACK_WIDTH;
    let height = DOODLE_FALLBACK_HEIGHT;
    try {
      const image = await new Promise((resolve, reject) => {
        const probe = new Image();
        probe.onload = () => resolve(probe);
        probe.onerror = () => reject(new Error('Could not read the captured photo.'));
        probe.src = dataUrl;
      });
      width = image.naturalWidth || image.width || width;
      height = image.naturalHeight || image.height || height;
    } catch {
      // Fall back to the nominal size; the photo itself is still publishable.
    }

    if (!mountedRef.current) {
      return false;
    }

    // A new photo starts uncropped and unflipped. A region chosen inside the previous
    // photo means nothing in this one — it would silently crop to whatever happened to
    // occupy those coordinates — and the same goes for a flip.
    setCropRect(null);
    setIsFlipped(false);
    setCropMode(false);
    setDoodleSize({ width, height });
    // The uncropped original, retained so a crop can be changed or undone. Cropping
    // is destructive, so every crop is taken from THIS rather than from the photo
    // currently on screen — otherwise going 1:1 -> 3:4 could never recover the top
    // and bottom the square crop discarded.
    setSourceFrame(dataUrl);
    setCapturedImage(dataUrl);
    return true;
  }, [mountedRef, setSecurityError]);

  /**
   * Hands capture to the phone's own camera app.
   *
   * `allowEditing` is deliberately off: the system crop editor varies by device and
   * would compete with this app's own crop control. `correctOrientation` is
   * deliberately on — phone photos carry EXIF rotation, and drawing an uncorrected
   * one onto a canvas (which the crop and doodle both do) renders it sideways.
   *
   * A cancelled capture is not an error: the plugin rejects when the user backs out,
   * and that must leave any already-captured photo untouched.
   */
  const takePhotoNative = useCallback(async () => {
    setSecurityError(null);
    try {
      const photo = await NativeCamera.getPhoto({
        quality: Math.round(CAPTURE_QUALITY * 100),
        resultType: CameraResultType.DataUrl,
        source: CameraSource.Camera,
        correctOrientation: true,
        // Scale during decode rather than shipping a multi-megabyte data URL across
        // the bridge for `makeSnapPayload` to immediately shrink.
        width: FULL_MAX_DIMENSION,
        allowEditing: false,
        saveToGallery: false,
      });

      if (!mountedRef.current) {
        return;
      }
      if (!photo || !photo.dataUrl) {
        // Cancelled, or the plugin returned nothing usable.
        return;
      }
      await acceptPhoto(photo.dataUrl);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      const message = String((err && err.message) || err || '');
      // The plugin signals a user cancellation as a rejection. Treating that as a
      // failure would show an error for choosing not to take a photo.
      if (/cancel/i.test(message)) {
        return;
      }
      console.warn('Native camera failed:', message);
      setSecurityError(message || 'The camera could not be opened.');
    }
  }, [acceptPhoto, mountedRef, setSecurityError]);

  /**
   * Captures the current frame of the web live preview.
   *
   * Takes the WHOLE frame. Cropping used to happen here, against the shape selected
   * before the shutter; it is now an edit applied afterwards, so capture's only job
   * is to preserve everything the camera saw and leave the choice for later.
   */
  const takePhotoWeb = useCallback(async () => {
    setSecurityError(null);
    setFlashEffect(true);
    // Tracked in a ref and cleared on unmount so the capture flash cannot update
    // state after the component has gone.
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlashEffect(false);
    }, 200);

    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) {
      return;
    }

    // Cap the capture at the same longest edge the published full image uses.
    // Capturing at the raw sensor resolution produced a much larger data URL that
    // `makeSnapPayload` immediately scaled back down — extra encode time, extra
    // memory, and no fidelity gain.
    const sourceWidth = video.videoWidth || DOODLE_FALLBACK_WIDTH;
    const sourceHeight = video.videoHeight || DOODLE_FALLBACK_HEIGHT;
    const out = computeTargetDimensions(sourceWidth, sourceHeight, FULL_MAX_DIMENSION);

    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, out.width, out.height);

    // Mirror the CAPTURE for the front camera, matching the mirrored preview. The
    // preview is mirrored with a CSS transform, and CSS does not affect `drawImage`,
    // which reads the raw stream — so without this you would frame a mirrored shot
    // and send its reverse. Applying it here also means the stored pixels are already
    // mirrored, so the review view, the crop and the doodle overlay need no transform
    // of their own.
    if (isMirrored) {
      ctx.translate(out.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, out.width, out.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    await acceptPhoto(canvas.toDataURL('image/jpeg', CAPTURE_QUALITY));
  }, [acceptPhoto, isMirrored, videoRef, setSecurityError]);

  /**
   * Re-renders the displayed photo from the retained original at `rect`, mirrored
   * when `flipped`.
   *
   * A `null` rect with no flip restores the uncropped original. Always reads
   * `sourceFrame` rather than `capturedImage`, so switching between crops is a crop
   * of the original and never a crop of a crop.
   *
   * @param {{sx:number,sy:number,sWidth:number,sHeight:number}|null} rect region of the original, or null for the whole frame
   * @param {boolean} flipped whether to mirror the result left-to-right
   */
  const renderEdits = useCallback(
    async (rect, flipped) => {
      if (!sourceFrame) {
        return;
      }

      // The untouched original: no crop and no flip means the retained frame already
      // IS the answer, so it is handed over without a canvas round trip. That keeps
      // an uncropped photo byte-for-byte lossless rather than a re-encode of itself.
      if (rect === null && !flipped) {
        setIsRecropping(true);
        try {
          const frame = await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('Could not re-read the captured photo.'));
            image.src = sourceFrame;
          });
          if (!mountedRef.current) {
            return;
          }
          setDoodleSize({
            width: frame.naturalWidth || frame.width,
            height: frame.naturalHeight || frame.height,
          });
          setCapturedImage(sourceFrame);
        } catch (err) {
          if (mountedRef.current) {
            setSecurityError(err.message || 'Could not restore the original.');
          }
        } finally {
          if (mountedRef.current) {
            setIsRecropping(false);
          }
        }
        return;
      }

      setIsRecropping(true);
      try {
        const frame = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error('Could not re-read the captured photo.'));
          image.src = sourceFrame;
        });

        if (!mountedRef.current) {
          return;
        }

        const sourceWidth = frame.naturalWidth || frame.width;
        const sourceHeight = frame.naturalHeight || frame.height;

        // A null rect means "keep the whole frame", expressed as a rect covering the
        // entire image. Saying it this way means a flip with no crop reuses the exact
        // same draw below instead of needing a branch of its own.
        //
        // Clamped against the frame's REAL dimensions rather than trusted: the rect
        // was derived from a decode in the crop editor, and a rect that overhangs the
        // image is silently clipped by some canvas implementations and mis-scaled by
        // others — so a stale rect would corrupt the photo instead of failing.
        const full = { sx: 0, sy: 0, sWidth: sourceWidth, sHeight: sourceHeight };
        const crop = rect
          ? {
              sWidth: Math.max(1, Math.min(rect.sWidth, sourceWidth)),
              sHeight: Math.max(1, Math.min(rect.sHeight, sourceHeight)),
              sx: Math.max(0, Math.min(rect.sx, sourceWidth - 1)),
              sy: Math.max(0, Math.min(rect.sy, sourceHeight - 1)),
            }
          : full;
        crop.sWidth = Math.min(crop.sWidth, sourceWidth - crop.sx);
        crop.sHeight = Math.min(crop.sHeight, sourceHeight - crop.sy);

        const out = computeTargetDimensions(crop.sWidth, crop.sHeight, FULL_MAX_DIMENSION);

        const target = document.createElement('canvas');
        target.width = out.width;
        target.height = out.height;
        const ctx = target.getContext('2d');

        // The horizontal flip, applied here rather than to `sourceFrame` so it stays
        // undoable.
        //
        // ORDERING MATTERS, AND IS ALREADY HANDLED. `rect` arrives in the STORED
        // image's coordinates — `CropEditor` converts it with `mirrorRectX` on the way
        // out — so cropping happens first and the result is mirrored, which is exactly
        // what the user saw in the frame. This used to be safe to hand-wave because
        // every crop was centred and a centred rect is its own mirror; an arbitrary
        // rect is not, so the conversion is now load bearing.
        //
        // On the web selfie path `sourceFrame` is ALREADY mirrored at capture to match
        // the mirrored preview, so this composes with that rather than replacing it —
        // one tap returns such a photo to the true sensor orientation.
        if (flipped) {
          ctx.translate(out.width, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(
          frame,
          crop.sx,
          crop.sy,
          crop.sWidth,
          crop.sHeight,
          0,
          0,
          out.width,
          out.height
        );
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        setDoodleSize({ width: out.width, height: out.height });
        setCapturedImage(target.toDataURL('image/jpeg', CAPTURE_QUALITY));
      } catch (err) {
        if (mountedRef.current) {
          setSecurityError(err.message || 'Could not update the photo.');
        }
      } finally {
        if (mountedRef.current) {
          setIsRecropping(false);
        }
      }
    },
    [sourceFrame, mountedRef, setSecurityError]
  );

  /**
   * Commits a region chosen in the crop editor.
   *
   * `rect` is in the retained original's pixel coordinates, already converted out of
   * the editor's mirrored display space, so it can be stored and replayed as-is.
   *
   * Every crop re-derives from `sourceFrame`, never from the photo currently on
   * screen, which is what makes cropping non-destructive: reopening the editor offers
   * the whole original again rather than a crop of a crop, and there is always a way
   * back to the uncropped photo.
   *
   * Any doodle is discarded. The overlay canvas is sized to the displayed photo's
   * pixels, and a browser wipes a canvas whenever its `width`/`height` attributes
   * change — so the strokes cannot survive the resize regardless. `clearDrawing` is
   * still called explicitly to keep `hasDoodle` honest: left set, it would send the
   * snap down the compositing path to blend an overlay that is now blank.
   *
   * @param {{sx:number,sy:number,sWidth:number,sHeight:number}} rect
   */
  const applyCrop = useCallback(
    (rect) => {
      setCropRect(rect);
      setCropMode(false);
      clearDrawing();
      // Carries the current flip through the crop. Dropping it here would silently
      // reverse the photo again the moment the user adjusted their selection.
      renderEdits(rect, isFlipped);
    },
    [clearDrawing, renderEdits, isFlipped]
  );

  /**
   * Discards the whole crop, restoring the photo exactly as it was captured.
   *
   * Kept separate from the editor's own Cancel — that abandons an in-progress
   * selection and leaves the previous crop standing, whereas this removes the crop
   * itself. Both are needed: without this, a crop would be a one-way door whose only
   * undo is retaking the photo.
   */
  const clearCrop = useCallback(() => {
    if (!cropRect) {
      return;
    }
    setCropRect(null);
    clearDrawing();
    renderEdits(null, isFlipped);
  }, [cropRect, clearDrawing, renderEdits, isFlipped]);

  /**
   * Mirrors the captured photo left-to-right, or undoes the mirroring.
   *
   * This is the correction for a phone camera app that saved a selfie the opposite way
   * round from what was framed — see `isFlipped` for why it cannot be applied
   * automatically on the native path.
   *
   * Re-renders from the retained original at the CURRENT crop, so flipping is
   * independent of the selected region and toggling twice returns exactly the photo
   * that was captured. Any doodle is discarded for the same reason a re-crop discards
   * it: the overlay canvas is resized, which a browser wipes regardless, and leaving
   * `hasDoodle` set would publish through the compositing path to blend a blank layer.
   */
  const flipPhoto = useCallback(() => {
    if (!capturedImage) {
      return;
    }
    const next = !isFlipped;
    setIsFlipped(next);
    clearDrawing();
    renderEdits(cropRect, next);
  }, [capturedImage, isFlipped, cropRect, clearDrawing, renderEdits]);

  /** Discards the captured photo and its edits, returning to the live preview. */
  const retake = useCallback(() => {
    setCapturedImage(null);
    setSourceFrame(null);
    // The region was chosen inside the photo being discarded, so it means
    // nothing now. `acceptPhoto` resets it again for the next photo; this
    // keeps the state honest in the gap between the two.
    setCropRect(null);
    setCropMode(false);
    // Discard the doodle along with the photo it was drawn on. Without this the
    // strokes stayed on the overlay canvas and reappeared on top of the NEXT photo
    // the user took.
    resetDoodle();
  }, [resetDoodle]);

  /**
   * Drops the photo after a successful send. Releases the retained full frame too —
   * it is only needed while a captured photo is on screen and can still be
   * re-cropped, and holding it would keep a multi-hundred-KB data URL alive for the
   * rest of the session.
   */
  const clearCapture = useCallback(() => {
    setCapturedImage(null);
    setSourceFrame(null);
  }, []);

  return {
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
    acceptPhoto,
    takePhotoNative,
    takePhotoWeb,
    renderEdits,
    applyCrop,
    clearCrop,
    flipPhoto,
    retake,
    clearCapture,
  };
}
