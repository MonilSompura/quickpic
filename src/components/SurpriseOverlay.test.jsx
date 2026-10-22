import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SurpriseOverlay from './SurpriseOverlay.jsx';
import { SURPRISE_TYPES, surpriseKey } from '../utils/surpriseTypes.js';

/**
 * Tests for the surprise overlay.
 *
 * Written around the two promises the brief makes hardest:
 *
 *   1. The user is never trapped. Every surprise must be closable, by more than one
 *      route, from the first frame.
 *   2. Locked content does not leak. The engine withholds the text; this checks the
 *      component cannot render what it was not given, and does not offer a way to try.
 */

const PHOTO = {
  id: 's1',
  circleId: 'c1',
  senderId: 'him',
  senderName: 'Him',
  imageUrl: 'data:image/jpeg;base64,AAAA',
  caption: 'my favourite',
  filterStyle: 'normal',
  createdAt: '2025-04-02T10:00:00.000Z',
};

afterEach(() => {
  cleanup();
});

/** Renders the overlay; it opens straight on its content. */
function renderRevealed(surprise, props = {}) {
  const onClose = vi.fn();
  const result = render(
    <SurpriseOverlay surprise={surprise} onClose={onClose} {...props} />
  );
  return { ...result, onClose };
}

describe('SurpriseOverlay — one popup, no teaser', () => {
  const note = {
    type: SURPRISE_TYPES.ROMANTIC_MESSAGE,
    key: surpriseKey(SURPRISE_TYPES.ROMANTIC_MESSAGE, 'n1'),
    text: 'I love you',
  };

  it('opens straight on the content card, with no hint screen first', () => {
    vi.useFakeTimers();
    try {
      renderRevealed(note);
      // On the first frame, without any time passing.
      expect(screen.getByText('I love you')).toBeInTheDocument();
      expect(screen.getByText('💌 A note for you')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /show me/i })).not.toBeInTheDocument();
      expect(screen.queryByText(/tap to open/i)).not.toBeInTheDocument();
      expect(
        screen.queryByText(
          /Something for you|I found something|A little surprise|Wait — look at this/
        )
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pops the card in once, and not under reduced motion', () => {
    renderRevealed(note);
    const animated = document.querySelectorAll('.animate-pop-in');
    expect(animated).toHaveLength(1);
    expect(animated[0]).toHaveClass('motion-reduce:animate-none');
    expect(animated[0]).toContainElement(screen.getByText('I love you'));
  });

  it('offers both close controls from the first frame', () => {
    const { onClose } = renderRevealed(note);
    fireEvent.click(screen.getByRole('button', { name: /dismiss surprise/i }));
    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('SurpriseOverlay — the user is never trapped', () => {
  it('renders nothing at all when there is no surprise', () => {
    render(<SurpriseOverlay surprise={null} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape', () => {
    const { onClose } = renderRevealed({
      type: SURPRISE_TYPES.ROMANTIC_MESSAGE,
      key: 'k',
      text: 'I love you',
    });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a backdrop tap, but not on a tap inside the card', () => {
    const { onClose } = renderRevealed({
      type: SURPRISE_TYPES.ROMANTIC_MESSAGE,
      key: 'k',
      text: 'I love you',
    });

    // Inside the card: must NOT close, or reading a note would dismiss it.
    const card = screen.getByText('I love you');
    fireEvent.pointerDown(card);
    fireEvent.pointerUp(card);
    expect(onClose).not.toHaveBeenCalled();

    const backdrop = screen.getByRole('dialog');
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers TWO distinctly-named exits once revealed, so neither is ambiguous', () => {
    const { onClose } = renderRevealed({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: 'k',
      text: 'You are loved',
    });

    // The corner dismiss and the footer button must not share an accessible name,
    // or a screen reader announces two identical controls.
    const dismiss = screen.getByRole('button', { name: /dismiss surprise/i });
    const close = screen.getByRole('button', { name: /^close$/i });
    expect(dismiss).not.toBe(close);

    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(dismiss);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('SurpriseOverlay — locked content does not leak', () => {
  it('shows only when it opens, with no text and no way to try', () => {
    renderRevealed({
      type: SURPRISE_TYPES.LOCKED,
      key: 'k',
      unlocked: false,
      dateLabel: 'October 18, 2026',
      note: { label: 'Open on our anniversary' },
      // No `text` — the engine never received one, because the server withheld it.
    });

    expect(screen.getByText(/Open on our anniversary/i)).toBeInTheDocument();
    expect(screen.getByText(/Opens on October 18, 2026/i)).toBeInTheDocument();
    // Critically: no reveal affordance at all while locked.
    expect(screen.queryByRole('button', { name: /open it/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reveal/i })).not.toBeInTheDocument();
  });

  it('becomes openable once unlocked, revealing only on a deliberate tap', () => {
    renderRevealed({
      type: SURPRISE_TYPES.LOCKED,
      key: 'k',
      unlocked: true,
      text: 'Happy anniversary, I love you',
      note: { label: 'Open on our anniversary' },
    });

    // Not shown until asked for.
    expect(screen.queryByText(/Happy anniversary/i)).not.toBeInTheDocument();
    expect(screen.getByText(/You can open this now/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /open it/i }));
    expect(screen.getByText(/Happy anniversary, I love you/i)).toBeInTheDocument();
  });

  it('keeps a secret hidden behind a reveal', () => {
    renderRevealed({
      type: SURPRISE_TYPES.SECRET,
      key: 'k',
      text: 'I still smile whenever I think about that day.',
    });

    expect(screen.queryByText(/I still smile/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /reveal/i }));
    expect(screen.getByText(/I still smile/i)).toBeInTheDocument();
  });
});

describe('SurpriseOverlay — never a broken frame', () => {
  it('shows a note or sweet line as words only, even when a snap is attached', () => {
    for (const type of [SURPRISE_TYPES.ROMANTIC_MESSAGE, SURPRISE_TYPES.SWEET_MESSAGE]) {
      const { unmount } = renderRevealed({ type, key: 'k', text: 'Hi you', snap: PHOTO });
      expect(screen.getByText('Hi you')).toBeInTheDocument();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('keeps the story when a memory\'s photo fails, because the story is the point', () => {
    renderRevealed({
      type: SURPRISE_TYPES.MEMORY,
      key: 'k',
      snap: PHOTO,
      memory: { id: 'm1', story: 'We got completely lost that day.' },
    });

    fireEvent.error(screen.getByRole('img'));

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText(/completely lost that day/i)).toBeInTheDocument();
  });

});

describe('SurpriseOverlay — honest labelling', () => {
  it('shows no date line when the content carried no date', () => {
    renderRevealed({
      type: SURPRISE_TYPES.MEMORY,
      key: 'k',
      memory: { id: 'm1', story: 'A story with no date attached.' },
      // No dateLabel: the engine sets one only from a stored timestamp.
    });

    expect(screen.getByText(/no date attached/i)).toBeInTheDocument();
    // Nothing that looks like a fabricated date.
    expect(screen.queryByText(/\d{4}/)).not.toBeInTheDocument();
  });
});

describe('SurpriseOverlay — built-in sweet messages', () => {
  it('frames a cute line as "Just because"', () => {
    renderRevealed({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, 'cute-01'),
      category: 'cute',
      text: 'I like us. Like, a lot.',
    });
    expect(screen.getByText('I like us. Like, a lot.')).toBeInTheDocument();
    expect(screen.getByText('💕 Just because')).toBeInTheDocument();
  });

  it('frames a motivational line as "A little boost for today"', () => {
    renderRevealed({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, 'motivational-01'),
      category: 'motivational',
      text: 'Small wins are still wins. Count them tonight.',
    });
    expect(screen.getByText(/Small wins are still wins/)).toBeInTheDocument();
    expect(screen.getByText('💪 A little boost for today')).toBeInTheDocument();
    expect(screen.queryByText('💕 Just because')).not.toBeInTheDocument();
  });

  it('falls back to the type framing for an unknown category', () => {
    renderRevealed({
      type: SURPRISE_TYPES.SWEET_MESSAGE,
      key: 'k',
      text: 'Hello you.',
    });
    expect(screen.getByText('Hello you.')).toBeInTheDocument();
    expect(screen.getByText('💕 Just because')).toBeInTheDocument();
  });
});

describe('SurpriseOverlay — the quiz is playful', () => {
  const quizSurprise = {
    type: SURPRISE_TYPES.QUIZ,
    key: 'k',
    quiz: { question: 'Where was this?', options: ['Goa', 'Coorg'], answerIndex: 1 },
    memory: { id: 'm1', story: 'It rained the whole time.' },
  };

  it('congratulates a correct answer and reveals the story', () => {
    renderRevealed(quizSurprise);

    expect(screen.queryByText(/It rained/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Coorg' }));

    expect(screen.getByText(/Correct/i)).toBeInTheDocument();
    expect(screen.getByText(/It rained the whole time/i)).toBeInTheDocument();
  });

  it('is kind about a wrong answer', () => {
    renderRevealed(quizSurprise);
    fireEvent.click(screen.getByRole('button', { name: 'Goa' }));

    expect(screen.getByText(/Nope/i)).toBeInTheDocument();
    expect(screen.getByText(/impressed by the confidence/i)).toBeInTheDocument();
  });

  it('accepts only one answer, so it cannot be retried into a win', () => {
    renderRevealed(quizSurprise);

    fireEvent.click(screen.getByRole('button', { name: 'Goa' }));
    expect(screen.getByText(/Nope/i)).toBeInTheDocument();

    // The options are disabled after answering.
    fireEvent.click(screen.getByRole('button', { name: 'Coorg' }));
    expect(screen.queryByText(/Correct/i)).not.toBeInTheDocument();
  });
});

describe('SurpriseOverlay — partner-written sweet messages', () => {
  const customSurprise = (extra = {}) => ({
    type: SURPRISE_TYPES.SWEET_MESSAGE,
    key: surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, 'custom-abc'),
    text: 'You are my favourite.',
    category: 'motivational',
    custom: true,
    authorId: 'him',
    ...extra,
  });

  it('badges the line with the author name it carries', () => {
    renderRevealed(customSurprise({ authorName: 'Monil' }), { partnerName: 'Someone' });
    expect(screen.getByText('💌 From Monil')).toBeInTheDocument();
    expect(screen.getByText('You are my favourite.')).toBeInTheDocument();
    expect(screen.queryByText('💪 A little boost for today')).not.toBeInTheDocument();
  });

  it('falls back to the partner name, then to "your partner"', () => {
    renderRevealed(customSurprise(), { partnerName: 'Her' });
    expect(screen.getByText('💌 From Her')).toBeInTheDocument();
    cleanup();
    renderRevealed(customSurprise());
    expect(screen.getByText('💌 From your partner')).toBeInTheDocument();
  });
});

describe('SurpriseOverlay — footer and corner dismiss layout', () => {
  const NOTE = { type: SURPRISE_TYPES.ROMANTIC_MESSAGE, key: 'k', text: 'I love you' };

  it('puts the heart inside one full-width Close button, before its label', () => {
    renderRevealed(NOTE);
    const close = screen.getByRole('button', { name: 'Close' });

    const heart = close.querySelector('svg');
    expect(heart).not.toBeNull();
    expect(heart).toHaveAttribute('aria-hidden', 'true');
    expect(close.firstElementChild).toBe(heart);
    expect(close).toHaveClass('w-full', 'rounded-pill', 'justify-center', 'items-center', 'min-h-12');
    // No free-standing heart elsewhere in the footer.
    expect(close.parentElement.querySelectorAll('svg')).toHaveLength(1);
  });

  it('lays Next beside Close in one row of equal-height buttons that stacks when narrow', () => {
    renderRevealed(NOTE, { remaining: 3, onNext: () => {} });
    const close = screen.getByRole('button', { name: 'Close' });
    const next = screen.getByRole('button', { name: 'Next (3 more)' });

    const row = close.parentElement;
    expect(next.parentElement).toBe(row);
    expect(row).toHaveClass('flex', 'flex-col', 'gap-2', 'min-[360px]:flex-row');
    expect(row).not.toHaveClass('items-center');
    for (const button of [close, next]) {
      expect(button).toHaveClass('min-h-12', 'w-full', 'min-[360px]:flex-1');
    }
  });

  it('gives the corner X a 44 px target with equal top and right insets', () => {
    renderRevealed(NOTE);
    const dismiss = screen.getByRole('button', { name: 'Dismiss surprise' });

    expect(dismiss).toHaveClass('absolute', 'top-2', 'right-2', 'size-11', 'rounded-full');
    expect(dismiss.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});
