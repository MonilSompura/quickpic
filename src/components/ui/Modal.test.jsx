import React, { useRef, useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { Modal } from './Modal';
import { topDialog } from './dialogStack';

// Closing a dialog calls history.back(); jsdom delivers the popstate on a later
// task. Drain it so dialogStack's expected-pop count never leaks between tests.
async function settleHistory() {
  await act(() => new Promise((r) => setTimeout(r, 30)));
}

function Harness({ onClose, withInitialFocus = false, ...props }) {
  const [open, setOpen] = useState(false);
  const initialRef = useRef(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Modal
        open={open}
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
        initialFocusRef={withInitialFocus ? initialRef : undefined}
        {...props}
      >
        <h2 id="modal-title">Title</h2>
        <button type="button">First</button>
        <button type="button" ref={initialRef}>
          Last
        </button>
      </Modal>
    </>
  );
}

function openModal(props = { label: 'Settings' }) {
  render(<Harness {...props} />);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
}

describe('Modal', () => {
  afterEach(async () => {
    cleanup();
    await settleHistory();
    vi.restoreAllMocks();
    expect(topDialog()).toBeNull();
  });

  it('renders nothing while closed', () => {
    render(<Modal open={false} onClose={() => {}} label="x">body</Modal>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens as role="dialog" aria-modal="true" with its accessible name, portaled to body', () => {
    const { dialog } = openModal();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Settings');
    expect(dialog.parentElement).toBe(document.body);
  });

  it('prefers labelledBy over label', () => {
    const { dialog } = openModal({ labelledBy: 'modal-title', label: 'ignored' });
    expect(dialog).toHaveAttribute('aria-labelledby', 'modal-title');
    expect(dialog).not.toHaveAttribute('aria-label');
    expect(dialog).toHaveAccessibleName('Title');
  });

  it('pushes one history entry on open', () => {
    const spy = vi.spyOn(history, 'pushState');
    openModal();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('moves focus to the first tabbable inside', () => {
    openModal();
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
  });

  it('moves focus to initialFocusRef when given', () => {
    openModal({ label: 'Settings', withInitialFocus: true });
    expect(screen.getByRole('button', { name: 'Last' })).toHaveFocus();
  });

  it('traps Tab and Shift+Tab inside the dialog', () => {
    openModal();
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });

  it('closes on Escape and returns focus to the opener', () => {
    const onClose = vi.fn();
    const { opener } = openModal({ label: 'Settings', onClose });
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('closes on a backdrop tap and returns focus to the opener', () => {
    const onClose = vi.fn();
    const { opener, dialog } = openModal({ label: 'Settings', onClose });
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('does not close when the press starts or ends inside the panel', () => {
    const onClose = vi.fn();
    const { dialog } = openModal({ label: 'Settings', onClose });
    const inner = screen.getByRole('button', { name: 'First' });
    fireEvent.pointerDown(inner);
    fireEvent.pointerUp(dialog);
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(inner);
    fireEvent.click(inner);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes on a popstate (back press) while top-most', () => {
    const onClose = vi.fn();
    const { opener } = openModal({ label: 'Settings', onClose });
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('applies size, scrim, and layer classes', () => {
    const { dialog } = openModal({ label: 'S', size: 'lg', scrim: 'photo', layer: 'top' });
    expect(dialog).toHaveClass('bg-black/90', 'z-[60]');
    expect(dialog.firstChild).toHaveClass('sm:max-w-lg');
  });

  it('placement="sheet" is a bottom sheet below sm and a centred dialog from sm', () => {
    const { dialog } = openModal({ label: 'S' });
    expect(dialog).toHaveClass('items-end', 'sm:items-center', 'sm:pt-4', 'safe-x', 'sm:[--safe-x-base:1rem]', 'pb-[var(--kb-inset,0px)]');
    expect(dialog.firstChild).toHaveClass(
      'w-full',
      'rounded-t-sheet',
      'sm:rounded-sheet',
      'sm:max-w-md',
      'max-h-[calc(100dvh-var(--kb-inset,0px)-1rem)]',
      'overscroll-contain',
    );
  });

  it('placement="center" is centred at every width', () => {
    const { dialog } = openModal({ label: 'S', placement: 'center', size: 'lg' });
    expect(dialog).toHaveClass('items-center', 'justify-center', 'pt-4', 'safe-x', '[--safe-x-base:1rem]');
    expect(dialog).not.toHaveClass('items-end');
    expect(dialog.firstChild).toHaveClass('rounded-sheet', 'max-w-lg');
    expect(dialog.firstChild).not.toHaveClass('rounded-t-sheet');
  });
});
