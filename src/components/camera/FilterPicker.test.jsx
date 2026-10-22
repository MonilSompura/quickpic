import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import fc from 'fast-check';
import FilterPicker from './FilterPicker';
import { FILTER_PRESETS } from './filterPresets';

function Harness({ initial = 'normal' }) {
  const [selected, setSelected] = useState(initial);
  return <FilterPicker selectedFilter={selected} onSelect={setSelected} />;
}

const checkedName = () =>
  screen.getAllByRole('radio').find(r => r.getAttribute('aria-checked') === 'true').textContent;

describe('FilterPicker', () => {
  it('is a labelled radio group of radios named by filter label', () => {
    render(<Harness />);
    const group = screen.getByRole('radiogroup', { name: 'Filter' });
    expect(group).toHaveClass('flex', 'gap-2', 'overflow-x-auto', 'snap-x', 'snap-mandatory');
    expect(group).not.toHaveClass('flex-wrap');
    for (const f of FILTER_PRESETS) {
      const radio = screen.getByRole('radio', { name: f.name });
      expect(radio).toHaveClass('shrink-0', 'snap-start');
    }
  });

  it('marks only the checked radio as checked and tabbable', () => {
    render(<Harness initial="warm" />);
    for (const radio of screen.getAllByRole('radio')) {
      const checked = radio.textContent === 'Warm';
      expect(radio).toHaveAttribute('aria-checked', String(checked));
      expect(radio).toHaveAttribute('tabindex', checked ? '0' : '-1');
    }
  });

  it('selects on click', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'Vintage' }));
    expect(checkedName()).toBe('Vintage');
  });

  it('wraps from the last radio to the first and back', () => {
    render(<Harness initial="mono" />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'B&W' }), { key: 'ArrowRight' });
    expect(checkedName()).toBe('None');
    expect(screen.getByRole('radio', { name: 'None' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('radio', { name: 'None' }), { key: 'ArrowUp' });
    expect(checkedName()).toBe('B&W');
  });

  it('has no data-overflow when the row fits (jsdom, no ResizeObserver)', () => {
    render(<Harness />);
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('data-overflow');
  });

  // Arrow keys move the checked radio by +1/-1 modulo the preset count.
  it('arrow keys move selection cyclically (property)', () => {
    const n = FILTER_PRESETS.length;
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: n - 1 }),
        fc.array(fc.constantFrom(...Object.keys(keys)), { maxLength: 12 }),
        (start, presses) => {
          const { unmount } = render(<Harness initial={FILTER_PRESETS[start].id} />);
          let expected = start;
          for (const key of presses) {
            fireEvent.keyDown(screen.getByRole('radiogroup'), { key });
            expected = (expected + keys[key] + n) % n;
          }
          const ok = checkedName() === FILTER_PRESETS[expected].name;
          unmount();
          return ok;
        }
      ),
      { numRuns: 50 }
    );
  });
});
