import { Camera, RefreshCw, AlertTriangle } from 'lucide-react';
import { Button } from '../ui';

/**
 * The photo box: live preview, native "Open camera" placeholder, error/retry,
 * or the captured photo with its doodle overlay and caption pill.
 *
 * Deliberately NOT memoized: it renders on every `CameraSnap` render, which is
 * what lets a test count `CameraSnap` renders by stubbing this module.
 */
export default function CameraFrame({
  boxRef,
  photoBoxStyle,
  flashEffect,
  capturedImage,
  filterClass,
  caption,
  cameraStatus,
  cameraError,
  cameraFailed,
  isNativeApp,
  isMirrored,
  videoRef,
  setPreviewRatio,
  startCamera,
  takePhotoNative,
  drawingCanvasRef,
  doodleSize,
  drawingMode,
  startDrawing,
  draw,
  stopDrawing,
}) {
  return (
    <div
      ref={boxRef}
      className="relative mx-auto shrink-0 rounded-2xl overflow-hidden bg-black border border-white/10 flex items-center justify-center"
      style={photoBoxStyle}
    >
      {flashEffect && <div className="absolute inset-0 bg-white z-50 rounded-2xl animate-ping" />}
      {capturedImage ? (
        <div className="relative w-full h-full">
          <img src={capturedImage} alt="Snap" loading="eager" decoding="async" className={`w-full h-full object-cover ${filterClass}`} />
          <canvas
            ref={drawingCanvasRef}
            // Sized to the captured photo's OWN pixel dimensions, so a stroke at
            // canvas (x, y) is a stroke at photo (x, y) and compositing needs no
            // rescaling.
            width={doodleSize.width}
            height={doodleSize.height}
            // Mouse and stylus only. Fingers are driven by the non-passive touch
            // listeners in `useDoodle`, which is the only way to
            // `preventDefault()` a touchmove — see that hook's comment.
            // `onPointerLeave` is deliberately absent: with pointer capture it can
            // fire mid-gesture and cut a stroke short.
            onPointerDown={startDrawing}
            onPointerMove={draw}
            onPointerUp={stopDrawing}
            onPointerCancel={stopDrawing}
            // Suppress the Android long-press selection/callout, which cancels the
            // pointer stream part-way through a stroke.
            onContextMenu={(e) => e.preventDefault()}
            style={
              drawingMode
                ? {
                    touchAction: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                    WebkitTouchCallout: 'none',
                  }
                : undefined
            }
            className={`absolute inset-0 w-full h-full ${drawingMode ? 'cursor-crosshair z-30' : 'pointer-events-none z-10'}`}
          />
          {caption && (
            <div className="absolute bottom-4 left-4 right-4 z-20 text-center pointer-events-none">
              <span className="inline-block px-3 py-1.5 rounded-full glass-pill text-xs font-semibold text-white">
                {caption}
              </span>
            </div>
          )}
        </div>
      ) : cameraFailed ? (
        // Fallback UI: no dead preview. Retry only — snaps must be live photos,
        // so there is deliberately no gallery picker here.
        <div className="flex flex-col items-center text-ink-300 p-6 text-center">
          <AlertTriangle size={32} className="text-amber-400 mb-2" />
          <p className="text-xs font-semibold text-ink-200 mb-1">Camera unavailable</p>
          <p className="text-xs text-ink-400 mb-4 max-w-[18rem]">{cameraError || 'Could not start the camera.'}</p>
          <Button variant="secondary" size="sm" icon={<RefreshCw />} onClick={startCamera}>
            Retry Camera
          </Button>
        </div>
      ) : isNativeApp ? (
        // Native: no in-app preview at all. Tapping opens the phone's own camera
        // app, which brings its own viewfinder, flip, flash and zoom — so
        // duplicating any of that here would only be a worse copy of it.
        <button
          onClick={takePhotoNative}
          className="flex flex-col items-center justify-center gap-3 w-full h-full text-ink-300 hover:text-ink-100 transition-colors"
        >
          <span className="w-20 h-20 rounded-full bg-gradient-to-tr from-brand-500 to-blush-600 p-1 shadow-lg flex items-center justify-center">
            <span className="w-full h-full rounded-full border-2 border-white flex items-center justify-center">
              <Camera size={30} className="text-white" />
            </span>
          </span>
          <span className="text-xs font-semibold">Open camera</span>
        </button>
      ) : cameraStatus === 'ready' ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${filterClass}`}
          // The box is sized to the camera's real frame ratio, so record it as soon
          // as the stream reports its dimensions. Until then the box uses a portrait
          // fallback, which is the common case on a phone.
          onLoadedMetadata={(e) => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth > 0 && videoHeight > 0) {
              setPreviewRatio(videoWidth / videoHeight);
            }
          }}
          // Mirror the front camera so the preview behaves like a mirror, which
          // is what every native camera app does. `getUserMedia` hands over the
          // raw sensor feed, which reads as reversed. The rear camera is left alone.
          style={isMirrored ? { transform: 'scaleX(-1)' } : undefined}
        />
      ) : (
        <div className="flex flex-col items-center text-ink-400 p-6">
          <Camera size={36} className="text-ink-500 mb-2" />
          <p className="text-xs">Camera preview loading...</p>
        </div>
      )}
    </div>
  );
}
