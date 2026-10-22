import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Card } from './Card';

const TOKENS = ['bg-ink-900', 'border', 'border-white/10', 'rounded-card', 'shadow-card'];

describe('Card', () => {
  it('applies the surface, border, radius, and shadow tokens', () => {
    render(<Card data-testid="card">Body</Card>);
    const card = screen.getByTestId('card');
    expect(card.tagName).toBe('DIV');
    for (const cls of TOKENS) expect(card).toHaveClass(cls);
    expect(card).toHaveTextContent('Body');
  });

  it.each([
    ['md', 'p-4'],
    ['lg', 'p-6'],
    [undefined, 'p-4'],
  ])('padding %s maps to %s', (padding, cls) => {
    render(<Card data-testid="card" padding={padding} />);
    expect(screen.getByTestId('card')).toHaveClass(cls);
  });

  it('padding={null} applies no padding', () => {
    render(<Card data-testid="card" padding={null} className="px-2" />);
    const card = screen.getByTestId('card');
    expect(card).not.toHaveClass('p-4');
    expect(card).not.toHaveClass('p-6');
    expect(card).toHaveClass('px-2');
  });

  it('renders the `as` element and keeps the tokens', () => {
    render(<Card as="section" aria-label="Panel" />);
    const card = screen.getByRole('region', { name: 'Panel' });
    expect(card.tagName).toBe('SECTION');
    for (const cls of TOKENS) expect(card).toHaveClass(cls);
  });
});
