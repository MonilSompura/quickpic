import { DialogFrame } from './DialogFrame';

const DEFAULT_SIZE = 'md';

/**
 * Layout per placement. `sheet` is a full-width bottom sheet below `sm` and a
 * centred dialog from `sm`; `center` is a centred dialog at every width. The
 * backdrop's bottom padding adds `--kb-inset` so the panel sits above the
 * on-screen keyboard; where the backdrop has a `p-4` gutter, the inset is
 * added to it rather than replacing it. Left/right gutters come from `.safe-x`
 * on the backdrop, so a caller's panel padding (e.g. `p-6`) is kept.
 */
const PLACEMENTS = {
  sheet: {
    backdrop:
      'flex items-end justify-center pb-[var(--kb-inset,0px)] safe-x ' +
      'sm:items-center sm:pt-4 sm:[--safe-x-base:1rem] sm:pb-[calc(1rem+var(--kb-inset,0px))]',
    // The safe-area gap is an ::after spacer, so a caller's own padding (e.g. `p-6`) is kept.
    panel:
      'rounded-t-sheet sm:rounded-sheet ' +
      'after:block after:h-[env(safe-area-inset-bottom,0px)] sm:after:hidden',
    sizes: { sm: 'sm:max-w-sm', md: 'sm:max-w-md', lg: 'sm:max-w-lg' },
  },
  center: {
    backdrop:
      'flex items-center justify-center pt-4 safe-x [--safe-x-base:1rem] pb-[calc(1rem+var(--kb-inset,0px))]',
    panel: 'rounded-sheet',
    sizes: { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-lg' },
  },
};

const SCRIMS = { default: 'bg-black/70', photo: 'bg-black/90' };
const LAYERS = { base: 'z-50', top: 'z-[60]' };

const PANEL =
  'relative w-full max-h-[calc(100dvh-var(--kb-inset,0px)-1rem)] overflow-y-auto overscroll-contain ' +
  'bg-ink-900 border border-white/10 shadow-overlay';

/**
 * Modal dialog. Closes on Escape, on a backdrop tap, and on the Android back
 * button; returns focus to the opener on close.
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {string} [props.labelledBy] Id of the visible title (preferred over `label`).
 * @param {string} [props.label] Accessible name when there is no visible title.
 * @param {{ current: HTMLElement|null }} [props.initialFocusRef]
 * @param {'sm'|'md'|'lg'} [props.size='md']
 * @param {'sheet'|'center'} [props.placement='sheet']
 * @param {'default'|'photo'} [props.scrim='default'] `bg-black/70` or `bg-black/90`.
 * @param {'base'|'top'} [props.layer='base'] `z-50` or `z-[60]`.
 * @param {string} [props.panelClassName] Extra panel classes (e.g. an entrance animation).
 * @param {React.ReactNode} props.children
 */
export function Modal({
  open,
  onClose,
  labelledBy,
  label,
  initialFocusRef,
  size = DEFAULT_SIZE,
  placement = 'sheet',
  scrim = 'default',
  layer = 'base',
  panelClassName = '',
  children,
}) {
  const layout = PLACEMENTS[placement] ?? PLACEMENTS.sheet;
  const backdrop = [layout.backdrop, SCRIMS[scrim] ?? SCRIMS.default, LAYERS[layer] ?? LAYERS.base].join(' ');
  const panel = [PANEL, layout.panel, layout.sizes[size] ?? layout.sizes[DEFAULT_SIZE], panelClassName]
    .filter(Boolean)
    .join(' ');

  return (
    <DialogFrame
      open={open}
      onClose={onClose}
      label={label}
      labelledBy={labelledBy}
      initialFocusRef={initialFocusRef}
      backdropClassName={backdrop}
      panelClassName={panel}
    >
      {children}
    </DialogFrame>
  );
}
