import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Heart } from 'lucide-react';
import { Button } from './Button';

// Tailwind min-h/min-w classes that are at least 44 px (2.75rem).
const MIN_44 = { 'min-h-11': 44, 'min-h-12': 48, 'min-h-14': 56 };
const MIN_W_44 = ['min-w-11', 'min-w-12', 'min-w-14'];

describe('Button', () => {
  it.each([
    ['primary', 'from-brand-500'],
    ['secondary', 'bg-white/10'],
    ['ghost', 'bg-transparent'],
    ['danger', 'bg-red-500'],
  ])('applies the %s variant classes', (variant, cls) => {
    render(<Button variant={variant}>Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' })).toHaveClass(cls);
  });

  it('defaults to the primary variant and type="button"', () => {
    render(<Button>Go</Button>);
    const btn = screen.getByRole('button', { name: 'Go' });
    expect(btn).toHaveClass('from-brand-500');
    expect(btn).toHaveAttribute('type', 'button');
  });

  it.each(['sm', 'md', 'lg', undefined])('size %s has a touch target of at least 44 px', (size) => {
    render(<Button size={size}>Go</Button>);
    const classes = [...screen.getByRole('button').classList];
    const h = classes.find((c) => c in MIN_44);
    expect(h).toBeDefined();
    expect(MIN_44[h]).toBeGreaterThanOrEqual(44);
    expect(classes.some((c) => MIN_W_44.includes(c))).toBe(true);
  });

  it('calls onClick when enabled', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('loading shows a spinner, marks busy, stays focusable, and blocks clicks', () => {
    const onClick = vi.fn();
    render(
      <Button loading icon={<Heart data-testid="icon" />} onClick={onClick}>
        Save
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).not.toBeDisabled();
    expect(btn.querySelector('svg.motion-safe\\:animate-spin')).not.toBeNull();
    expect(screen.queryByTestId('icon')).toBeNull();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('loading stops a submit button from submitting its form', () => {
    const onSubmit = vi.fn((e) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading>
          Send
        </Button>
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('disabled sets the native attribute and blocks clicks', () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Go
      </Button>,
    );
    const btn = screen.getByRole('button');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders the icon hidden from assistive tech', () => {
    render(<Button icon={<Heart data-testid="icon" />}>Like</Button>);
    expect(screen.getByTestId('icon')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('button', { name: 'Like' })).toBeInTheDocument();
  });
});
