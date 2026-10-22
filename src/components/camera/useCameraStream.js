import { useState, useRef, useEffect, useCallback } from 'react';

/**
 * Live camera stream for the web capture path.
 *
 * Camera stream lifecycle (Requirement 7):
 * - At most one active media stream is held at a time, in `streamRef` so the
 *   cleanup path can reach it. Any previously acquired stream is stopped before
 *   a new one is retained (7.2, 7.4), and every track is stopped on unmount so
 *   its `readyState` becomes `ended` (7.3). This is the fix for defect A5,
 *   where the old cleanup closed over a stale `stream` from the initial render.
 * - Acquisition is bounded by a 10-second timeout. On `getUserMedia` rejection
 *   or timeout, the hook reports the 'error' status so the caller can show an
 *   error indication and a retry control, while preserving any already-captured
 *   snap (7.5, 7.6).
 */

/** Longest a camera acquisition may take before it is treated as failed (7.6). */
const CAMERA_ACQUISITION_TIMEOUT_MS = 10000;

/** Fallback box ratio before the camera has reported its real frame size. */
const FALLBACK_PREVIEW_RATIO = 3 / 4;

/**
 * Requests a media stream, rejecting if it is not acquired within `timeoutMs`.
 *
 * If the underlying `getUserMedia` resolves *after* the timeout has already
 * fired, the late stream's tracks are stopped immediately so a stream is never
 * leaked (this preserves the "at most one active stream" guarantee, 7.2).
 *
 * @param {MediaStreamConstraints} constraints
 * @param {number} timeoutMs
 * @returns {Promise<MediaStream>}
 */
function getUserMediaWithTimeout(constraints, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Camera did not start within ${Math.round(timeoutMs / 1000)} seconds.`));
      }
    }, timeoutMs);

    navigator.mediaDevices.getUserMedia(constraints).then(
      (stream) => {
        if (settled) {
          // Timed out already: stop the late-arriving stream to avoid a leak.
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(stream);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * @param {{ enabled: boolean }} options `enabled` is false on native, where capture
 *   goes through the system camera app and no in-app stream is requested.
 */
export function useCameraStream({ enabled }) {
  // Camera acquisition state. 'idle' before the first attempt, 'acquiring'
  // while awaiting the stream, 'ready' once the preview is live, 'error' on a
  // rejection or the 10s timeout.
  const [cameraStatus, setCameraStatus] = useState('idle');
  const [cameraError, setCameraError] = useState(null);

  // Which camera to use. Previously hard-coded to 'user', leaving no way to
  // photograph anything other than yourself — an odd limitation for an app whose
  // whole purpose is sharing what you are looking at.
  const [facingMode, setFacingMode] = useState('user');

  // Real aspect ratio of the live web preview, read from the video once the camera
  // reports its frame size.
  //
  // The box used to be pinned to the SELECTED CROP shape, which meant `object-cover`
  // trimmed the preview to that shape while capture kept the whole frame — so what
  // you framed and what you sent disagreed. Now that cropping happens after the
  // shutter, the honest preview is the camera's own frame, and matching the box to it
  // means `object-cover` has nothing left to trim.
  const [previewRatio, setPreviewRatio] = useState(FALLBACK_PREVIEW_RATIO);

  const videoRef = useRef(null);
  // The single active media stream, held where the cleanup path can reach it.
  const streamRef = useRef(null);
  // Guards async setState so a resolved acquisition never updates an unmounted
  // component.
  const mountedRef = useRef(true);

  /**
   * Stops every track of the currently held stream (so each `readyState`
   * becomes `ended`) and detaches it from the video element. Safe to call when
   * no stream is held.
   */
  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  /**
   * Acquires the camera, stopping any previously held stream first so only one
   * stream is ever active (7.2, 7.4). On rejection or the 10s timeout, moves to
   * the 'error' state, which renders the fallback + retry controls (7.5, 7.6).
   */
  const startCamera = useCallback(async () => {
    // Stop any previously acquired stream before retaining a new one (7.4).
    stopStream();
    setCameraError(null);
    setCameraStatus('acquiring');

    try {
      const mediaStream = await getUserMediaWithTimeout(
        {
          video: {
            // PORTRAIT. The previous 1280x960 request asked for a landscape frame,
            // which on a phone held upright produced the wide, short preview —
            // letterboxed into the box and cropped on capture. A phone camera is
            // used vertically, so ask for a 3:4 portrait frame to match.
            width: { ideal: 1080 },
            height: { ideal: 1440 },
            aspectRatio: { ideal: 3 / 4 },
            facingMode,
          },
        },
        CAMERA_ACQUISITION_TIMEOUT_MS
      );

      if (!mountedRef.current) {
        // Unmounted mid-acquisition: do not leak the stream.
        mediaStream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = mediaStream;
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
      setCameraStatus('ready');
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      console.warn('Camera unavailable:', err.message);
      setCameraStatus('error');
      setCameraError(err.message || 'The camera could not be started.');
    }
  }, [stopStream, facingMode]);

  /**
   * Switches between the front and rear camera. `startCamera` depends on
   * `facingMode`, so flipping it re-runs the acquisition effect, which stops the
   * current stream before requesting the new one — the single-active-stream
   * guarantee (7.2, 7.4) is preserved without any extra teardown here.
   */
  const flipCamera = useCallback(() => {
    setFacingMode((current) => (current === 'user' ? 'environment' : 'user'));
  }, []);

  /**
   * Whether the front camera is active, and therefore whether the preview and the
   * capture should be mirrored.
   *
   * Selfie cameras are shown mirrored by every native camera app, because that is
   * how you see yourself in a mirror and how you expect to frame a shot.
   * `getUserMedia` delivers the unmirrored sensor feed, so the mirroring is ours
   * to apply — in TWO places, which must agree: the CSS transform on the preview
   * and the canvas transform in `takePhotoWeb`. Applying it to only the preview
   * would mean framing one image and sending its reverse.
   *
   * Gallery uploads are deliberately unaffected: an existing photo has a fixed
   * orientation and mirroring it would corrupt any text in it.
   */
  const isMirrored = facingMode === 'user';

  // Acquire on mount; stop the stream on unmount so no track is left running
  // (7.3). `startCamera`/`stopStream` are stable (useCallback) and the stream
  // lives in a ref, so cleanup always sees the current stream rather than a
  // stale closure (the A5 fix).
  //
  // Acquisition is skipped entirely when not `enabled` (native): capture goes
  // through the system camera app there, so there is no in-app preview to feed.
  // Requesting a stream anyway would hold the camera open for a `<video>` that is
  // never rendered, and would prompt for a permission the app does not need.
  useEffect(() => {
    mountedRef.current = true;
    if (enabled) {
      startCamera();
    }
    return () => {
      mountedRef.current = false;
      stopStream();
    };
  }, [enabled, startCamera, stopStream]);

  return {
    cameraStatus,
    cameraError,
    facingMode,
    isMirrored,
    previewRatio,
    setPreviewRatio,
    videoRef,
    streamRef,
    mountedRef,
    stopStream,
    startCamera,
    flipCamera,
  };
}
