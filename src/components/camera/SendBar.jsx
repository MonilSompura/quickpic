import { RefreshCw, Send } from 'lucide-react';
import { Button } from '../ui';

/**
 * Sticks above the bottom nav (its measured height plus the safe-area inset it
 * excludes), or at the viewport bottom while the keyboard is open, so Send stays
 * visible when the controls are taller than the screen. The negative margins
 * match the Card's padding so the bar spans the Card. In short landscape it sits
 * static at the end of the side column, which is already pinned in view.
 */
const SEND_BAR_CLASS = [
  'flex items-center justify-between mt-2',
  'sticky bottom-[calc(var(--nav-h,4.5rem)+env(safe-area-inset-bottom,0px))] [html[data-kb-open]_&]:bottom-0 z-10',
  '-mx-3 px-3 sm:-mx-5 sm:px-5 py-2 bg-ink-900 border-t border-white/10',
  '[@media(max-height:499px)]:static [@media(max-height:499px)]:mx-0 [@media(max-height:499px)]:px-0',
].join(' ');

/** Retake and Send for a captured photo. */
export default function SendBar({ isSending, onRetake, onSend }) {
  return (
    <div className={SEND_BAR_CLASS}>
      <Button variant="secondary" size="lg" icon={<RefreshCw />} onClick={onRetake}>
        Retake
      </Button>

      <Button variant="primary" size="lg" icon={<Send />} onClick={onSend} loading={isSending}>
        {isSending ? 'Sending…' : 'Send Snap'}
      </Button>
    </div>
  );
}
