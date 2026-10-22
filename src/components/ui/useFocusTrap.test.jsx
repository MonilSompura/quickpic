import React, { useRef } from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import fc from 'fast-check';
import { useFocusTrap } from './useFocusTrap';

// Child kinds: some are tabbable, some are focusable but not tabbable, some neither.
const KINDS = {
  button: () => <button type="button">b</button>,
  buttonDisabled: () => <button type="button" disabled>b</button>,
  input: () => <input aria-label="i" />,
  inputDisabled: () => <input aria-label="i" disabled />,
  select: () => <select aria-label="s"><option>o</option></select>,
  textarea: () => <textarea aria-label="t" />,
  textareaDisabled: () => <textarea aria-label="t" disabled />,
  link: () => <a href="#x">a</a>,
  linkNoHref: () => <a>a</a>,
  divTab0: () => <div tabIndex={0}>d</div>,
  divTabMinus1: () => <div tabIndex={-1}>d</div>,
  span: () => <span>s</span>,
};

// The browser's sequential-focus order for the elements above (all tabindex 0 or none),
// written independently of the hook's selector.
function isTabbable(el) {
  if (el.disabled) return false;
  const attr = el.getAttribute('tabindex');
  if (attr !== null) return Number(attr) >= 0;
  if (el.tagName === 'A') return el.hasAttribute('href');
  return ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
}

// jsdom does not move focus on Tab; emulate the browser default when not prevented:
// next/previous tabbable in document order, wrapping at the document ends.
function pressTab(shiftKey) {
  const from = document.activeElement || document.body;
  const notPrevented = fireEvent.keyDown(from, { key: 'Tab', code: 'Tab', shiftKey });
  if (!notPrevented) return;
  const order = [...document.body.querySelectorAll('*')].filter(isTabbable);
  if (order.length === 0) return;
  const after = (el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
  const before = (el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING;
  const target = shiftKey
    ? [...order].reverse().find((el) => before(el) && !el.contains(from)) || order[order.length - 1]
    : order.find((el) => after(el)) || order[0];
  target.focus();
}

function Harness({ kinds }) {
  const ref = useRef(null);
  useFocusTrap(ref, { active: true });
  return (
    <div>
      <button type="button" data-testid="outside-before">before</button>
      {/* Matches the Modal/Sheet container: focusable but not in the tab order. */}
      <div ref={ref} tabIndex={-1} data-testid="trap">
        {kinds.map((k, i) => <React.Fragment key={i}>{KINDS[k]()}</React.Fragment>)}
      </div>
      <button type="button" data-testid="outside-after">after</button>
    </div>
  );
}

describe('useFocusTrap', () => {
  afterEach(cleanup);

  it('Feature: snapit-perf-ux-polish, Property 11: Focus trap keeps focus inside', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...Object.keys(KINDS)), { maxLength: 10 }),
        // Where focus starts: the hook's own initial focus, or a click on a focusable
        // element inside the container (index into container + its focusable descendants).
        fc.option(fc.nat(), { nil: null }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        (kinds, start, presses) => {
          try {
            const { getByTestId } = render(<Harness kinds={kinds} />);
            const trap = getByTestId('trap');
            if (start !== null) {
              const focusable = [trap, ...trap.querySelectorAll('*')]
                .filter((el) => el.tabIndex >= -1 && el.matches('[tabindex],button,input,select,textarea,a[href]') && !el.disabled);
              focusable[start % focusable.length].focus();
            }
            expect(trap.contains(document.activeElement)).toBe(true);
            for (const shift of presses) {
              pressTab(shift);
              expect(trap.contains(document.activeElement)).toBe(true);
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('only the innermost active trap handles Tab', () => {
    function Trap({ testId }) {
      const ref = useRef(null);
      useFocusTrap(ref, { active: true });
      return (
        <div ref={ref} tabIndex={-1} data-testid={testId}>
          <button type="button">{`${testId}-1`}</button>
          <button type="button">{`${testId}-2`}</button>
        </div>
      );
    }
    function Nested({ showInner }) {
      return (
        <div>
          <Trap testId="outer" />
          {showInner && <Trap testId="inner" />}
        </div>
      );
    }

    const { rerender, getByText } = render(<Nested showInner={false} />);
    rerender(<Nested showInner />);
    expect(document.activeElement).toBe(getByText('inner-1'));

    pressTab(false);
    expect(document.activeElement).toBe(getByText('inner-2'));
    pressTab(false);
    expect(document.activeElement).toBe(getByText('inner-1'));
    pressTab(true);
    expect(document.activeElement).toBe(getByText('inner-2'));
  });
});
