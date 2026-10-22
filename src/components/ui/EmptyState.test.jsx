import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Camera, Plus } from 'lucide-react';
import { EmptyState } from './EmptyState';

describe('EmptyState', () => {
  it('renders the icon (hidden), title, and message', () => {
    const { container } = render(<EmptyState icon={Camera} title="No snaps" message="Take one." />);
    expect(screen.getByRole('heading', { name: 'No snaps' })).toBeInTheDocument();
    expect(screen.getByText('Take one.')).toBeInTheDocument();
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders exactly one action button that calls onClick', () => {
    const onClick = vi.fn();
    render(
      <EmptyState
        icon={Camera}
        title="No snaps"
        message="Take one."
        action={{ label: 'Snap', onClick, icon: <Plus /> }}
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Snap');
    fireEvent.click(buttons[0]);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders no button without an action', () => {
    render(<EmptyState icon={Camera} title="No snaps" message="Take one." />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders children between the message and the action', () => {
    render(
      <EmptyState title="T" message="M" action={{ label: 'Go', onClick: () => {} }}>
        <span>extra</span>
      </EmptyState>,
    );
    const extra = screen.getByText('extra');
    const message = screen.getByText('M');
    const button = screen.getByRole('button', { name: 'Go' });
    expect(message.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(extra.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
