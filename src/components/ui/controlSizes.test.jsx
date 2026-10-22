import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import fc from 'fast-check';
import { Heart } from 'lucide-react';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { CONTROL_MIN_PX } from './sizes';

// Glyph px per size, from the design's size table.
const GLYPH_PX = { sm: 18, md: 20, lg: 24 };
const KNOWN = ['sm', 'md', 'lg'];

// Known sizes, omitted, and unknown values (including prototype keys) that fall back to md.
const sizeArb = fc.oneof(
  fc.constantFrom(...KNOWN),
  fc.constant(undefined),
  fc.constantFrom('xl', 'xs', 'MD', '', 'shutter', 'toString', '__proto__', 'constructor'),
  fc.string().filter((s) => !KNOWN.includes(s)),
);

const expectedKey = (size) => (KNOWN.includes(size) ? size : 'md');

function assertSizing(button, size) {
  const key = expectedKey(size);
  const minH = [...button.classList].filter((c) => /^min-h-/.test(c));
  expect(minH).toHaveLength(1);
  const n = Number(minH[0].slice('min-h-'.length));
  expect(n * 4).toBe(CONTROL_MIN_PX[key]);
  expect(n * 4).toBeGreaterThanOrEqual(44);

  const svgs = button.querySelectorAll('svg');
  expect(svgs).toHaveLength(1);
  expect(svgs[0].getAttribute('width')).toBe(String(GLYPH_PX[key]));
  expect(svgs[0].getAttribute('height')).toBe(String(GLYPH_PX[key]));
  expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
}

describe('Feature: snapit-perf-ux-polish, Property 15: Control sizes match the size table', () => {
  /** **Validates: Requirements 12.1, 12.2, 12.3** */
  it('Button min height and glyph follow the size row (icon and loading spinner)', () => {
    fc.assert(
      fc.property(
        sizeArb,
        fc.constantFrom('primary', 'secondary', 'ghost', 'danger'),
        fc.boolean(),
        (size, variant, loading) => {
          const { container, unmount } = render(
            <Button size={size} variant={variant} loading={loading} icon={<Heart size={99} />}>
              Label
            </Button>,
          );
          try {
            assertSizing(container.querySelector('button'), size);
          } finally {
            unmount();
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 12.1, 12.2, 12.3** */
  it('IconButton min height and glyph follow the size row', () => {
    fc.assert(
      fc.property(sizeArb, fc.constantFrom('ghost', 'solid', 'overlay'), (size, variant) => {
        const { container, unmount } = render(
          <IconButton aria-label="Like" size={size} variant={variant} icon={<Heart size={99} />} />,
        );
        try {
          assertSizing(container.querySelector('button'), size);
        } finally {
          unmount();
        }
      }),
      { numRuns: 100 },
    );
  });
});
