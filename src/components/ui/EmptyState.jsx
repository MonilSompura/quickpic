import { forwardRef } from 'react';
import { Button } from './Button';

/**
 * Icon tile, title, message, optional extra content, and at most one action.
 * `action` is a single object, so a second action cannot be passed.
 *
 * @param {Object} props
 * @param {React.ComponentType<{size?: number, 'aria-hidden'?: boolean}>} props.icon Icon component, e.g. a lucide icon.
 * @param {string} props.title
 * @param {string} props.message
 * @param {React.ReactNode} [props.children] Rendered between the message and the action.
 * @param {{label: string, onClick: () => void, icon?: React.ReactNode}} [props.action]
 * @param {string} [props.className]
 */
export const EmptyState = forwardRef(function EmptyState(
  { icon: Icon, title, message, children, action, className = '', ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      className={['flex flex-col items-center justify-center text-center gap-4 py-12', className]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {Icon ? (
        <div className="w-14 h-14 rounded-control bg-brand-500/10 border border-brand-500/30 flex items-center justify-center text-brand-400">
          <Icon size={28} aria-hidden="true" />
        </div>
      ) : null}
      <div className="space-y-1">
        <h3 className="text-sm font-bold text-ink-100">{title}</h3>
        <p className="text-xs text-ink-400 max-w-xs">{message}</p>
      </div>
      {children}
      {action ? (
        <Button size="lg" icon={action.icon} onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
});
