import React, { useRef, useState } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import fc from 'fast-check';
import { Modal } from './Modal';
import { Sheet } from './Sheet';
import { setFallbackPopHandler, topDialog } from './dialogStack';

const KINDS = ['modal', 'sheet-bottom', 'sheet-top-end'];
const CLOSE_PATHS = ['escape', 'backdrop', 'closeButton', 'openFalse', 'popstate'];

function Dialog({ kind, open, onClose, children }) {
  if (kind === 'modal') {
    return <Modal open={open} onClose={onClose} label="Test dialog">{children}</Modal>;
  }
  const anchor = kind === 'sheet-top-end' ? 'top-end' : 'bottom';
  return <Sheet open={open} onClose={onClose} label="Test dialog" anchor={anchor}>{children}</Sheet>;
}

// Several openers; any of them opens the one dialog. `control.current` lets the
// test set `open` from outside (the "parent sets open false" path).
function Host({ kind, openers, control }) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);
  control.current = setOpen;
  return (
    <div>
      {Array.from({ length: openers }, (_, i) => (
        <button key={i} type="button" data-testid={`opener-${i}`} onClick={() => setOpen(true)}>
          Open {i}
        </button>
      ))}
      <Dialog kind={kind} open={open} onClose={() => setOpen(false)}>
        <p>Body</p>
        <button type="button" ref={closeRef} onClick={() => setOpen(false)}>Close</button>
        <button type="button">Other</button>
      </Dialog>
    </div>
  );
}

function closeVia(path, dialog, control, getByText) {
  switch (path) {
    case 'escape':
      fireEvent.keyDown(document.activeElement, { key: 'Escape', code: 'Escape' });
      break;
    case 'backdrop':
      fireEvent.pointerDown(dialog);
      fireEvent.pointerUp(dialog);
      break;
    case 'closeButton':
      fireEvent.click(getByText('Close'));
      break;
    case 'openFalse':
      act(() => control.current(false));
      break;
    case 'popstate':
      // Android back: jsdom's history.back() is stubbed, so dispatch it ourselves.
      act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
      break;
    default:
      throw new Error(`unknown close path ${path}`);
  }
}

describe('Modal / Sheet focus return', () => {
  beforeEach(() => {
    // Keep jsdom's async history out of the picture; the browser's popstate for
    // a UI close is delivered explicitly below so dialogStack stays balanced.
    vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
    vi.spyOn(window.history, 'back').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    setFallbackPopHandler(null);
    vi.restoreAllMocks();
  });

  it('Feature: snapit-perf-ux-polish, Property 12: Closing returns focus to the opener', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...KINDS),
        fc.constantFrom(...CLOSE_PATHS),
        fc.integer({ min: 2, max: 6 }).chain((n) => fc.tuple(fc.constant(n), fc.nat({ max: n - 1 }))),
        (kind, path, [openers, index]) => {
          const control = { current: null };
          const back = window.history.back;
          back.mockClear();
          const { getByTestId, getByRole, getByText, queryByRole } = render(
            <Host kind={kind} openers={openers} control={control} />,
          );
          try {
            const opener = getByTestId(`opener-${index}`);
            opener.focus();
            fireEvent.click(opener);

            const dialog = getByRole('dialog');
            expect(dialog.contains(document.activeElement)).toBe(true);

            closeVia(path, dialog, control, getByText);

            expect(queryByRole('dialog')).toBeNull();
            expect(document.activeElement).toBe(opener);

            // Deliver the popstate a UI close's history.back() would cause, so
            // the next run starts with an empty stack and no expected pops.
            const uiPops = back.mock.calls.length;
            expect(uiPops).toBe(path === 'popstate' ? 0 : 1);
            for (let i = 0; i < uiPops; i += 1) {
              act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
            }

            // Balance check: no dialog left, and a fresh back press reaches the fallback.
            expect(topDialog()).toBeNull();
            const fallback = vi.fn();
            setFallbackPopHandler(fallback);
            window.dispatchEvent(new PopStateEvent('popstate'));
            setFallbackPopHandler(null);
            expect(fallback).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(opener);
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});
