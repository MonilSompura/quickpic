import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SurpriseOverlay from './SurpriseOverlay.jsx';

const secret = (id, text) => ({
  type: 'secret',
  key: `secret:${id}`,
  note: { id, authorId: 'her' },
  text,
  isNew: true,
});

afterEach(() => {
  cleanup();
});

describe('SurpriseOverlay — new items and Next', () => {
  it('badges a new item with the author, falling back to the partner name', () => {
    const { rerender } = render(
      <SurpriseOverlay surprise={{ ...secret('a', 'x'), authorName: 'Anisha' }} onClose={() => {}} />
    );
    expect(screen.getByText('💌 New from Anisha')).toBeInTheDocument();
    rerender(<SurpriseOverlay surprise={secret('a', 'x')} onClose={() => {}} partnerName="Her" />);
    expect(screen.getByText('💌 New from Her')).toBeInTheDocument();
    rerender(<SurpriseOverlay surprise={secret('a', 'x')} onClose={() => {}} />);
    expect(screen.getByText('💌 New from your partner')).toBeInTheDocument();
  });

  it('has no badge or Next for a drawn surprise', () => {
    render(
      <SurpriseOverlay
        surprise={{ type: 'sweetMessage', key: 'sweetMessage:a', text: 'hi' }}
        onClose={() => {}}
        remaining={0}
        onNext={() => {}}
      />
    );
    expect(screen.queryByText(/New from/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Next/ })).not.toBeInTheDocument();
  });

  it('shows "Next (n more)", and the next secret opens to its content still hidden', () => {
    const onNext = vi.fn();
    const { rerender } = render(
      <SurpriseOverlay surprise={secret('a', 'first words')} onClose={() => {}} remaining={2} onNext={onNext} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByText('first words')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next (2 more)' }));
    expect(onNext).toHaveBeenCalledTimes(1);
    rerender(
      <SurpriseOverlay surprise={secret('b', 'second words')} onClose={() => {}} remaining={1} onNext={onNext} />
    );
    // Straight to content, but the new secret is not pre-revealed.
    expect(screen.getByRole('button', { name: 'Reveal' })).toBeInTheDocument();
    expect(screen.queryByText('second words')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next (1 more)' })).toBeInTheDocument();
  });

  it('steps from a romantic note to the next one, each shown at once', () => {
    const note = (id, text) => ({
      type: 'romanticMessage',
      key: `romanticMessage:${id}`,
      note: { id },
      text,
      isNew: true,
    });
    const { rerender } = render(
      <SurpriseOverlay surprise={note('a', 'hello you')} onClose={() => {}} remaining={1} onNext={() => {}} />
    );
    expect(screen.getByText('hello you')).toBeInTheDocument();
    rerender(<SurpriseOverlay surprise={note('b', 'and again')} onClose={() => {}} remaining={0} onNext={() => {}} />);
    expect(screen.getByText('and again')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Next/ })).not.toBeInTheDocument();
  });
});
