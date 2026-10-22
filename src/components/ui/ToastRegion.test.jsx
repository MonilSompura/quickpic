import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, within, cleanup, act } from '@testing-library/react';
import { ToastRegion } from './ToastRegion';
import { Modal } from './Modal';
import { topDialog } from './dialogStack';

/**
 * The toast live region (Requirements 9.3, 9.6). `history.back` is mocked so
 * jsdom's async traversal cannot leak a `popstate` into a later test; every
 * back() a close makes is answered with the `popstate` dialogStack expects.
 */

let back;

beforeEach(() => {
  back = vi.spyOn(history, 'back').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  for (let i = 0; i < back.mock.calls.length; i += 1) {
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  vi.restoreAllMocks();
  expect(topDialog()).toBeNull();
});

function Harness({ message, open }) {
  return (
    <>
      <ToastRegion message={message} />
      <Modal open={open} onClose={() => {}} label="Settings">
        <button type="button">Inside</button>
      </Modal>
    </>
  );
}

/** The body-level region: the only status region outside any dialog. */
const bodyRegion = () =>
  screen.getAllByRole('status').find((el) => el.parentElement === document.body);

describe('ToastRegion', () => {
  it('renders a polite atomic status region as the last child of document.body', () => {
    render(<Harness message="Snap sent" open={false} />);
    const region = bodyRegion();
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(document.body.lastElementChild).toBe(region);
    expect(region).toHaveTextContent('Snap sent');
  });

  it('stays mounted, empty, while there is no message', () => {
    const { rerender } = render(<Harness message={null} open={false} />);
    const region = bodyRegion();
    expect(region).toBeEmptyDOMElement();
    rerender(<Harness message="Copied" open={false} />);
    expect(bodyRegion()).toBe(region);
    expect(region).toHaveTextContent('Copied');
    expect(document.body.lastElementChild).toBe(region);
  });

  it("moves its text into the open dialog's region and back when the dialog closes", () => {
    const { rerender } = render(<Harness message="Snap sent" open={false} />);
    const region = bodyRegion();

    rerender(<Harness message="Snap sent" open />);
    const dialogRegion = within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('status');
    expect(dialogRegion).toHaveTextContent('Snap sent');
    expect(region).toBeEmptyDOMElement();
    expect(bodyRegion()).toBe(region);

    rerender(<Harness message="Copied" open />);
    expect(dialogRegion).toHaveTextContent('Copied');
    expect(region).toBeEmptyDOMElement();

    rerender(<Harness message="Copied" open={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bodyRegion()).toBe(region);
    expect(region).toHaveTextContent('Copied');
    expect(document.body.lastElementChild).toBe(region);
  });

  it('clears the dialog region when the message clears', () => {
    const { rerender } = render(<Harness message="Snap sent" open />);
    const dialogRegion = within(screen.getByRole('dialog')).getByRole('status');
    expect(dialogRegion).toHaveTextContent('Snap sent');
    act(() => rerender(<Harness message={null} open />));
    expect(dialogRegion).toBeEmptyDOMElement();
    expect(bodyRegion()).toBeEmptyDOMElement();
  });
});
