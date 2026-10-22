import { Camera, SwitchCamera } from 'lucide-react';
import { IconButton } from '../ui';
import { SHUTTER } from '../ui/sizes';

const SHUTTER_CLASS = [
  'inline-flex items-center justify-center shrink-0 transition',
  SHUTTER.box,
  'rounded-pill bg-gradient-to-tr from-brand-500 to-blush-600 text-white border-[3px] border-white/90 shadow-lg',
  'active:brightness-90 motion-safe:active:scale-[0.97]',
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:brightness-100 disabled:active:scale-100',
].join(' ');

/** Shutter and front/rear switch for the browser's live preview. */
export default function CaptureControls({ ready, facingMode, onShutter, onFlipCamera }) {
  const switchLabel = facingMode === 'user' ? 'Switch to rear camera' : 'Switch to front camera';
  return (
    <>
      {/* Matches the flip control's 48 px width so the shutter stays centred. */}
      <div className="w-12" aria-hidden="true" />

      <button
        type="button"
        aria-label="Take photo"
        onClick={onShutter}
        disabled={!ready}
        className={SHUTTER_CLASS}
      >
        <Camera size={SHUTTER.icon} aria-hidden="true" />
      </button>

      <IconButton
        aria-label={switchLabel}
        title={switchLabel}
        variant="solid"
        icon={<SwitchCamera />}
        onClick={onFlipCamera}
        disabled={!ready}
      />
    </>
  );
}
