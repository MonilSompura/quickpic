import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';

const MIN_H_44 = ['min-h-11', 'min-h-12', 'min-h-14'];
const MIN_W_44 = ['min-w-11', 'min-w-12', 'min-w-14'];

describe('IconButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes aria-label as the accessible name and hides the icon', () => {
    render(<IconButton aria-label="Close" icon={<X data-testid="icon" />} />);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByTestId('icon')).toHaveAttribute('aria-hidden', 'true');
  });

  it.each(['sm', 'md', 'lg', undefined])('size %s has a touch target of at least 44 px', (size) => {
    render(<IconButton aria-label="Close" size={size} icon={<X />} />);
    const classes = [...screen.getByRole('button').classList];
    expect(classes.some((c) => MIN_H_44.includes(c))).toBe(true);
    expect(classes.some((c) => MIN_W_44.includes(c))).toBe(true);
  });

  it.each([
    ['ghost', 'bg-transparent'],
    ['solid', 'bg-white/10'],
    ['overlay', 'bg-black/60'],
  ])('applies the %s variant classes', (variant, cls) => {
    render(<IconButton aria-label="Close" variant={variant} icon={<X />} />);
    expect(screen.getByRole('button')).toHaveClass(cls);
  });

  it.each(['ghost', 'solid', 'overlay'])('the %s variant sets exactly one background, text colour, and radius', (variant) => {
    render(<IconButton aria-label="Close" variant={variant} icon={<X />} />);
    const classes = [...screen.getByRole('button').classList];
    expect(classes.filter((c) => /^bg-/.test(c))).toHaveLength(1);
    expect(classes.filter((c) => /^text-(?!xs|sm|base)/.test(c))).toHaveLength(1);
    expect(classes.filter((c) => /^rounded/.test(c))).toHaveLength(1);
  });

  it('draws the overlay variant as a white-glyph dark round chip with a shadow', () => {
    render(<IconButton aria-label="Next" variant="overlay" size="sm" icon={<X />} />);
    expect(screen.getByRole('button')).toHaveClass('rounded-full', 'text-white', 'shadow-md', 'border-white/20', 'min-h-11');
  });

  it.each([[undefined], [''], ['   ']])('logs an error when aria-label is %j', (label) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<IconButton aria-label={label} icon={<X />} />);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('aria-label'));
  });

  it('does not log when aria-label is present', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<IconButton aria-label="Close" icon={<X />} />);
    expect(spy).not.toHaveBeenCalled();
  });

  it('maps pressed to aria-pressed only when given', () => {
    const { rerender } = render(<IconButton aria-label="Mute" icon={<X />} />);
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-pressed');
    rerender(<IconButton aria-label="Mute" pressed icon={<X />} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    rerender(<IconButton aria-label="Mute" pressed={false} icon={<X />} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  });

  it('calls onClick and defaults to type="button"', () => {
    const onClick = vi.fn();
    render(<IconButton aria-label="Close" icon={<X />} onClick={onClick} />);
    const btn = screen.getByRole('button');
    expect(btn).toHaveAttribute('type', 'button');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
