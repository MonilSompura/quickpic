import React, { Suspense, lazy, useCallback, useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Skeleton } from './ui/Skeleton';

/**
 * Lazy-loading primitives shared by the shell and by components that load their
 * own overlay chunks. Kept in their own module so a component rendered by `App`
 * can use them without importing `App` back.
 */

/** After this long, a not-yet-resolved lazy chunk load is treated as failed (10.8). */
const LAZY_LOAD_TIMEOUT_MS = 10000;

/**
 * Wraps a dynamic-import factory so it rejects if the chunk has not loaded
 * within `timeoutMs`. The rejection propagates through `React.lazy` to the
 * nearest error boundary, which renders the retry UI (Requirement 10.8).
 *
 * @param {() => Promise<{ default: React.ComponentType }>} factory
 * @param {number} timeoutMs
 * @returns {() => Promise<{ default: React.ComponentType }>}
 */
export function importWithTimeout(factory, timeoutMs = LAZY_LOAD_TIMEOUT_MS) {
  return async () => {
    // The timer is cleared in `finally` so a chunk that loads promptly does not
    // leave a pending 10-second timeout behind. Previously the timer was never
    // cleared: every successful tab load kept a handle alive until it fired and
    // rejected an already-settled promise.
    let timeoutId;
    const timeout = new Promise((_resolve, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error('This section took too long to load.')),
        timeoutMs
      );
    });

    try {
      return await Promise.race([factory(), timeout]);
    } finally {
      clearTimeout(timeoutId);
    }
  };
}

/**
 * Error boundary scoped to a single lazy tab. It catches a chunk load failure
 * (or the timeout rejection above) and renders `fallback` in place of the tab
 * body, leaving the rest of the shell — header, nav, current tab selection —
 * untouched (Requirement 10.8). Bumping `resetKey` (via the retry control)
 * clears the error so the tab can attempt to load again.
 */
class LazyLoadErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

/**
 * Renders a lazily-loaded tab with a loading indicator and a load-failure retry.
 *
 * A fresh `React.lazy` component is created whenever `attempt` changes, so the
 * retry control genuinely re-attempts the import (a rejected `React.lazy`
 * otherwise caches its failure). The `<Suspense>` fallback covers the loading
 * window (Requirement 10.7); the surrounding error boundary covers a failed or
 * timed-out load (Requirement 10.8). Because only this subtree is replaced, the
 * currently displayed view is retained on failure.
 *
 * @param {object} props
 * @param {() => Promise<{ default: React.ComponentType }>} props.loader
 * @param {string} props.label human-readable tab name for the messages
 * @param {(Component: React.ComponentType) => React.ReactNode} props.children
 *   render function receiving the resolved lazy component
 * @param {React.ReactNode} [props.fallback] Suspense fallback; defaults to the
 *   tab loading state. Pass `null` to render nothing while loading.
 * @param {(retry: () => void) => React.ReactNode} [props.errorFallback]
 *   replaces the tab load error; receives the retry callback
 */
export function LazyTab({ loader, label, children, fallback, errorFallback }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Recreate the lazy component on each retry so the import is re-attempted.
  const LazyComponent = useMemo(
    () => lazy(importWithTimeout(loader)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loader, attempt]
  );

  return (
    <LazyLoadErrorBoundary
      resetKey={attempt}
      fallback={
        errorFallback ? errorFallback(retry) : <TabLoadError label={label} onRetry={retry} />
      }
    >
      <Suspense fallback={fallback === undefined ? <TabSkeleton label={label} /> : fallback}>
        {children(LazyComponent)}
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}

/**
 * Overlay variant of `LazyTab`: renders nothing while the chunk loads, so the
 * current screen stays interactive, and a small retry pill if it fails.
 *
 * @param {object} props
 * @param {() => Promise<{ default: React.ComponentType }>} props.loader
 * @param {string} props.label human-readable overlay name for the error pill
 * @param {(Component: React.ComponentType) => React.ReactNode} props.children
 */
export function LazyOverlay({ loader, label, children }) {
  return (
    <LazyTab
      loader={loader}
      label={label}
      fallback={null}
      errorFallback={(retry) => <OverlayLoadError label={label} onRetry={retry} />}
    >
      {children}
    </LazyTab>
  );
}

/** Suspense fallback shown while a lazy tab chunk is loading (Requirement 10.7). */
function TabSkeleton({ label }) {
  return (
    <Card role="status" aria-label={`Loading ${label}`} className="space-y-4">
      <Skeleton shape="text" className="w-2/5 h-4" />
      <Skeleton shape="text" lines={3} />
    </Card>
  );
}

/**
 * Error state shown when a lazy tab chunk fails or times out (Requirement 10.8).
 * Rendering this in place of the tab body retains the surrounding view; the
 * retry control re-attempts the import.
 */
function TabLoadError({ label, onRetry }) {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center space-y-4">
      <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
        <AlertTriangle size={26} />
      </div>
      <div className="space-y-1">
        <h2 className="text-sm font-bold text-ink-100">Couldn&apos;t load {label}</h2>
        <p className="text-xs text-ink-400 max-w-xs">
          {label} could not be loaded. Check your connection and try again.
        </p>
      </div>
      <Button variant="primary" icon={<RefreshCw />} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/**
 * Error pill shown when a lazy overlay chunk fails or times out. It floats
 * above the bottom nav so the current screen is never blanked.
 */
export function OverlayLoadError({ label, onRetry }) {
  return (
    <div
      role="alert"
      className="fixed left-1/2 -translate-x-1/2 bottom-[calc(var(--nav-h,4.5rem)+1.5rem+env(safe-area-inset-bottom,0px))] z-50 w-max max-w-[calc(100vw-2rem)] flex items-center gap-3 pl-4 pr-1.5 py-1.5 rounded-3xl bg-ink-900/95 border border-amber-500/30 shadow-lg"
    >
      <AlertTriangle size={16} className="text-amber-400 shrink-0" aria-hidden="true" />
      <span className="min-w-0 text-xs font-semibold text-ink-100">
        Couldn&apos;t open {label}
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-[44px] min-w-[44px] flex items-center gap-1.5 px-4 rounded-full bg-gradient-to-r from-brand-500 to-blush-600 text-white text-xs font-bold shadow-md shadow-brand-500/20 hover:shadow-lg transition-all"
      >
        <RefreshCw size={14} aria-hidden="true" />
        <span>Retry</span>
      </button>
    </div>
  );
}
