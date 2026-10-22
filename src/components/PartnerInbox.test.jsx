import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../utils/loveService', () => ({
  fetchLoveNotes: vi.fn(async () => []),
  fetchMemories: vi.fn(async () => []),
}));
vi.mock('../utils/firebaseService', () => ({ fetchRecentSnaps: vi.fn(async () => []) }));

const love = await import('../utils/loveService');
const firebaseService = await import('../utils/firebaseService');
const { readSeenKeys } = await import('../utils/surpriseHistory');
const { default: PartnerInbox } = await import('./PartnerInbox');

const MONIL = { uid: 'monil', name: 'Monil' };
const HER = { uid: 'her', name: 'Anisha' };
const CIRCLE = { id: 'c1' };

function note(id, overrides = {}) {
  return {
    id,
    circleId: 'c1',
    authorId: 'her',
    recipientId: 'monil',
    kind: 'romantic',
    cancelled: false,
    createdAt: new Date(2026, 0, 1),
    text: `words ${id}`,
    ...overrides,
  };
}

async function mount(user = MONIL) {
  render(<PartnerInbox user={user} circle={CIRCLE} partnerName="Anisha" />);
  await waitFor(() =>
    expect(screen.queryByRole('status', { name: 'Loading little things' })).not.toBeInTheDocument()
  );
}

const list = () => within(screen.getByRole('list'));

/** The seen-store key that marks a viewer as past their first run. */
const SEEN_KEY = (uid) => `snapit.surprise.seen.${uid}.c1`;

beforeEach(() => {
  localStorage.clear();
  // An established viewer: the fixtures are older than a day, and a first run
  // would mark them all seen (covered on its own below).
  localStorage.setItem(SEEN_KEY('monil'), '[]');
  localStorage.setItem(SEEN_KEY('her'), '[]');
  love.fetchLoveNotes.mockReset().mockResolvedValue([]);
  love.fetchMemories.mockReset().mockResolvedValue([]);
  firebaseService.fetchRecentSnaps.mockReset().mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
});

describe('PartnerInbox', () => {
  it('titles itself with pronouns and has a friendly empty state', async () => {
    await mount(MONIL);
    expect(screen.getByRole('heading', { name: 'Little things from her' })).toBeInTheDocument();
    expect(
      screen.getByText('Nothing yet. Notes and memories she leaves you will show up here.')
    ).toBeInTheDocument();
    cleanup();
    await mount(HER);
    expect(screen.getByRole('heading', { name: 'Little things from him' })).toBeInTheDocument();
  });

  it('lists notes to me and memories my partner made, newest first, and nothing of mine', async () => {
    love.fetchLoveNotes.mockResolvedValue([
      note('older', { createdAt: new Date(2026, 0, 1) }),
      note('mine', { authorId: 'monil', recipientId: 'her' }),
      note('secret', { kind: 'secret', text: 'hush', createdAt: new Date(2026, 0, 5) }),
    ]);
    love.fetchMemories.mockResolvedValue([
      { id: 'hers', circleId: 'c1', authorId: 'her', story: 'her story', createdAt: new Date(2026, 0, 3) },
      { id: 'mymem', circleId: 'c1', authorId: 'monil', story: 'my story', createdAt: new Date(2026, 0, 4) },
    ]);
    await mount();
    const buttons = list().getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringContaining('A secret, just for you'),
      expect.stringContaining('her story'),
      expect.stringContaining('words older'),
    ]);
    expect(screen.queryByText('words mine')).not.toBeInTheDocument();
    expect(screen.queryByText('my story')).not.toBeInTheDocument();
    // A secret's words stay behind the reveal.
    expect(screen.queryByText(/hush/)).not.toBeInTheDocument();
    // No photo memory, so no snap read.
    expect(firebaseService.fetchRecentSnaps).not.toHaveBeenCalled();
  });

  it('shows a waiting locked note with its date, not as a button, and never its words', async () => {
    love.fetchLoveNotes.mockResolvedValue([
      note('l', { kind: 'locked', unlockAt: new Date(2999, 0, 1), text: undefined, label: 'Our day' }),
    ]);
    await mount();
    expect(list().queryAllByRole('button')).toHaveLength(0);
    const row = list().getByText('Our day').closest('li');
    expect(row).toHaveTextContent(/Opens /);
    expect(row).not.toHaveTextContent('New');
  });

  it('opens an item in the surprise card and clears its New dot', async () => {
    love.fetchMemories.mockResolvedValue([
      {
        id: 'q',
        circleId: 'c1',
        authorId: 'her',
        story: 'the real story',
        quiz: { question: 'Where was this?', options: ['Goa', 'Pune'], answerIndex: 0 },
        createdAt: new Date(2026, 0, 3),
      },
    ]);
    await mount();
    const item = list().getByRole('button', { name: /Where was this\?/ });
    expect(item).toHaveTextContent('New');

    fireEvent.click(item);
    const dialog = await screen.findByRole('dialog', { name: 'A surprise for you' });
    expect(within(dialog).getByText('💌 New from Anisha')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Goa' }));
    expect(within(dialog).getByText('the real story')).toBeInTheDocument();

    expect(readSeenKeys('monil', 'c1')).toEqual(['memory:q']);
    expect(item).not.toHaveTextContent('New');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps a secret behind its tap-to-reveal when opened', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('s', { kind: 'secret', text: 'just us' })]);
    await mount();
    fireEvent.click(list().getByRole('button', { name: /A secret/ }));
    const dialog = await screen.findByRole('dialog', { name: 'A surprise for you' });
    expect(within(dialog).queryByText('just us')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reveal' }));
    expect(within(dialog).getByText('just us')).toBeInTheDocument();
  });

  it('reads photos only for a partner memory that has one', async () => {
    firebaseService.fetchRecentSnaps.mockResolvedValue([
      { id: 'p1', senderId: 'her', senderName: 'Anisha', imageUrl: 'data:image/jpeg;base64,A' },
    ]);
    love.fetchMemories.mockResolvedValue([
      { id: 'm', circleId: 'c1', authorId: 'her', snapId: 'p1', story: '', createdAt: new Date(2026, 0, 3) },
    ]);
    await mount();
    expect(firebaseService.fetchRecentSnaps).toHaveBeenCalledWith('c1', 50);
    fireEvent.click(list().getByRole('button', { name: /A photo memory/ }));
    const dialog = await screen.findByRole('dialog', { name: 'A surprise for you' });
    expect(within(dialog).getByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,A');
  });

  it('on a first run, flags only the last day as new', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 10, 12));
    try {
      localStorage.clear();
      love.fetchLoveNotes.mockResolvedValue([
        note('old', { createdAt: new Date(2026, 0, 8) }),
        note('fresh', { createdAt: new Date(2026, 0, 10, 9) }),
      ]);
      love.fetchMemories.mockResolvedValue([
        { id: 'oldmem', circleId: 'c1', authorId: 'her', story: 'old story', createdAt: new Date(2026, 0, 2) },
      ]);
      await mount();
      await waitFor(() =>
        expect(readSeenKeys('monil', 'c1').sort()).toEqual(['memory:oldmem', 'note:old'])
      );
      expect(list().getByRole('button', { name: /words fresh/ })).toHaveTextContent('New');
      expect(list().getByRole('button', { name: /words old/ })).not.toHaveTextContent('New');
      expect(list().getByRole('button', { name: /old story/ })).not.toHaveTextContent('New');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads again when the love reads are invalidated, keeping the list on screen', async () => {
    const { invalidateLoveReads } = await import('../utils/loveFreshness');
    love.fetchLoveNotes.mockResolvedValue([note('a')]);
    await mount();
    expect(list().getAllByRole('button')).toHaveLength(1);

    love.fetchLoveNotes.mockResolvedValue([note('b', { createdAt: new Date(2026, 0, 2) }), note('a')]);
    invalidateLoveReads('other-circle');
    invalidateLoveReads('c1');
    expect(screen.queryByRole('status', { name: 'Loading little things' })).not.toBeInTheDocument();
    await waitFor(() => expect(list().getAllByRole('button')).toHaveLength(2));
    expect(love.fetchLoveNotes).toHaveBeenCalledTimes(2);
  });

  it('shows the empty state when the reads fail', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    love.fetchLoveNotes.mockRejectedValue(new Error('offline'));
    love.fetchMemories.mockRejectedValue(new Error('offline'));
    await mount();
    expect(screen.getByText(/Nothing yet/)).toBeInTheDocument();
  });
});
