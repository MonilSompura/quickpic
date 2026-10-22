import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { Sheet } from './Sheet';
import { topDialog } from './dialogStack';

// Closing a dialog calls history.back(); jsdom delivers the popstate on a later
// task. Drain it so dialogStack's expected-pop count never leaks between tests.
async function settleHistory() {
  await act(() => new Promise((r) => setTimeout(r, 30)));
}

function Harness({ onClose, ...props }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Sheet
        open={open}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
        label="Options"
        {...props}
      >
        <button type="button">First</button>
        <button type="button">Last</button>
      </Sheet>
    </>
  );
}

function openSheet(props = {}) {
  render(<Harness {...props} />);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
}

describe.each(['bottom', 'top-end'])('Sheet anchor=%s', (anchor) => {
  afterEach(async () => {
    cleanup();
    await settleHistory();
    vi.restoreAllMocks();
    expect(topDialog()).toBeNull();
  });

  it('opens as role="dialog" aria-modal="true" with its label', () => {
    const { dialog } = openSheet({ anchor });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Options');
  });

  it('pushes one history entry on open', () => {
    const spy = vi.spyOn(history, 'pushState');
    openSheet({ anchor });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('moves focus inside and traps Tab and Shift+Tab', () => {
    openSheet({ anchor });
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
  });

  it('closes on Escape and returns focus to the opener', () => {
    const onClose = vi.fn();
    const { opener } = openSheet({ anchor, onClose });
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('closes on a backdrop tap and returns focus to the opener', () => {
    const onClose = vi.fn();
    const { opener, dialog } = openSheet({ anchor, onClose });
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('does not close on a press inside the panel', () => {
    const onClose = vi.fn();
    const { dialog } = openSheet({ anchor, onClose });
    const inner = screen.getByRole('button', { name: 'First' });
    fireEvent.pointerDown(inner);
    fireEvent.pointerUp(inner);
    fireEvent.pointerDown(inner);
    fireEvent.pointerUp(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Sheet layout', () => {
  afterEach(async () => {
    cleanup();
    await settleHistory();
    expect(topDialog()).toBeNull();
  });

  it('bottom anchor lays out as a bottom sheet', () => {
    const { dialog } = openSheet();
    expect(dialog).toHaveClass('items-end', 'bg-black/70', 'sm:items-center');
    expect(dialog.firstChild).toHaveClass('rounded-t-sheet', 'sm:rounded-sheet', 'sm:max-w-md');
  });

  it('top-end anchor falls back to the header corner when the trigger has no box', () => {
    const { dialog } = openSheet({ anchor: 'top-end' });
    expect(dialog).toHaveClass('bg-transparent');
    const panel = dialog.firstChild;
    expect(panel).toHaveClass('absolute', 'w-[min(20rem,calc(100vw-2rem))]');
    expect(panel.style.right).toBe('1rem');
    expect(panel.style.top).toContain('4rem');
  });
});
