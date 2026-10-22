import { RefreshCw, Edit3, Trash2, Crop, FlipHorizontal } from 'lucide-react';
import { IconButton } from '../ui';

/** Highlight for a pressed toggle. */
const PRESSED = 'aria-pressed:bg-brand-500 aria-pressed:text-white';

/**
 * One row of icon-only edits to the captured photo: crop, remove crop, flip,
 * doodle, and clear doodle. A one-line status shows while an edit re-renders.
 */
export default function EditToolbar({
  cropRect,
  isRecropping,
  isFlipped,
  drawingMode,
  onCrop,
  onClearCrop,
  onFlip,
  onToggleDoodle,
  onClearDoodle,
}) {
  return (
    <>
      <div className="mt-2.5 flex justify-center gap-2">
        <IconButton
          size="sm"
          aria-label="Crop photo"
          title={cropRect ? 'Adjust crop' : 'Crop'}
          icon={<Crop />}
          onClick={onCrop}
          disabled={isRecropping}
        />

        {/* Only offered when there is a crop to remove. */}
        {cropRect && (
          <IconButton
            size="sm"
            aria-label="Remove crop and restore the full photo"
            title="Full photo"
            icon={<RefreshCw />}
            onClick={onClearCrop}
            disabled={isRecropping}
          />
        )}

        <IconButton
          size="sm"
          aria-label="Flip photo horizontally"
          title="Mirror the photo left-to-right — use this if a selfie came back the opposite way round from what you framed"
          icon={<FlipHorizontal />}
          pressed={isFlipped}
          onClick={onFlip}
          disabled={isRecropping}
          className={PRESSED}
        />

        <IconButton
          size="sm"
          aria-label="Draw on photo"
          title={drawingMode ? 'Drawing on' : 'Doodle'}
          icon={<Edit3 />}
          pressed={drawingMode}
          onClick={onToggleDoodle}
          className={PRESSED}
        />

        {drawingMode && (
          <IconButton
            size="sm"
            aria-label="Clear doodle"
            title="Clear doodle"
            icon={<Trash2 />}
            onClick={onClearDoodle}
            className="text-red-400 hover:text-red-300"
          />
        )}
      </div>

      {isRecropping && (
        <p role="status" className="mt-1.5 text-center text-xs text-ink-400">
          Updating…
        </p>
      )}
    </>
  );
}
