import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import fc from 'fast-check';

// LoveComposer reads through loveService and firebaseService, both of which import
// `../firebase`. Mock them at the exact paths LoveComposer imports so every read is
// countable. `fetchMyLoveNotes` is the author-scoped query the composer should use.
vi.mock('../utils/loveService', () => ({
  MAX_LABEL_LENGTH: 80,
  MAX_NOTE_LENGTH: 600,
  MAX_QUIZ_OPTIONS: 4,
  MAX_STORY_LENGTH: 600,
  NOTE_KINDS: Object.freeze({ ROMANTIC: 'romantic', SECRET: 'secret', LOCKED: 'locked' }),
  createLoveNote: vi.fn(async () => ({ id: 'new-note' })),
  createMemory: vi.fn(async () => ({ id: 'new-memory' })),
  deleteLoveNote: vi.fn(async () => {}),
  deleteMemory: vi.fn(async () => {}),
  fetchLoveNotes: vi.fn(async () => []),
  fetchMyLoveNotes: vi.fn(async () => []),
  fetchMemories: vi.fn(async () => []),
}));

vi.mock('../utils/firebaseService', () => ({
  fetchRecentSnaps: vi.fn(async () => []),
}));

const USER = { uid: 'user-1' };
const PARTNER = 'user-2';
const CIRCLE = { id: 'circle-1' };

function note(id, authorId, text) {
  return {
    id,
    circleId: CIRCLE.id,
    authorId,
    recipientId: authorId === USER.uid ? PARTNER : USER.uid,
    kind: 'romantic',
    cancelled: false,
    createdAt: new Date('2024-01-01T00:00:00Z'),
    text,
  };
}

/**
 * Loads a fresh LoveComposer and fresh mocks. Modules are reset only between
 * tests, never between mount and remount, so a module-level session cache in
 * the fixed composer survives the remount the way it would in the app.
 */
async function loadFresh() {
  // resetModules keeps the mock registry, so the same vi.fn instances survive;
  // clear their call history so each load (and each fast-check run) counts from zero.
  vi.clearAllMocks();
  vi.resetModules();
  const love = await import('../utils/loveService');
  const fb = await import('../utils/firebaseService');
  const { default: LoveComposer } = await import('./LoveComposer');
  return { love, fb, LoveComposer };
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Property 15 (O1): the composer reads only what it shows, once', () => {
  /**
   * **Validates: Requirements 2.20, 2.21**
   */
  it('mount + remount: one author-scoped notes read, no partner bodies, snaps only when Memory opens', async () => {
    const { love, fb, LoveComposer } = await loadFresh();

    // The circle contains a partner-authored note with a readable body.
    love.fetchLoveNotes.mockResolvedValue([
      note('mine-1', USER.uid, 'my words'),
      note('theirs-1', PARTNER, 'partner words'),
    ]);
    love.fetchMyLoveNotes.mockResolvedValue([note('mine-1', USER.uid, 'my words')]);
    fb.fetchRecentSnaps.mockResolvedValue([
      { id: 'snap-1', imageUrl: 'data:image/jpeg;base64,AAAA', senderName: 'P' },
    ]);

    const first = render(<LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();
    first.unmount();

    render(<LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();

    // Own notes: exactly one read across both mounts, scoped to this author.
    expect(love.fetchMyLoveNotes).toHaveBeenCalledTimes(1);
    expect(love.fetchMyLoveNotes).toHaveBeenCalledWith(CIRCLE.id, USER.uid);

    // Partner body reads happen inside fetchLoveNotes (it fetches every readable
    // body, the partner's included), so its call count is the proxy for them.
    expect(love.fetchLoveNotes).toHaveBeenCalledTimes(0);

    // No recent snaps until the Memory tab is opened.
    expect(fb.fetchRecentSnaps).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByRole('button', { name: /memory/i }));
    await waitFor(() => expect(fb.fetchRecentSnaps).toHaveBeenCalledTimes(1));
  });

  /**
   * **Validates: Requirements 2.20, 2.21**
   *
   * Over any number of mounts (1–4) and any mix of own and partner notes, the
   * composer issues one own-notes read in total, never the circle-wide read, and
   * no snap read before the Memory tab opens.
   */
  it('holds for any mount count and any own/partner note mix', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }).filter((mix) => mix.includes(false)),
        async (mounts, mix) => {
          const { love, fb, LoveComposer } = await loadFresh();
          const all = mix.map((mine, i) =>
            note(`n${i}`, mine ? USER.uid : PARTNER, mine ? `mine ${i}` : `theirs ${i}`)
          );
          love.fetchLoveNotes.mockResolvedValue(all);
          love.fetchMyLoveNotes.mockResolvedValue(all.filter((n) => n.authorId === USER.uid));

          try {
            for (let i = 0; i < mounts; i += 1) {
              const view = render(
                <LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />
              );
              await settle();
              view.unmount();
            }
            expect(love.fetchMyLoveNotes).toHaveBeenCalledTimes(1);
            expect(love.fetchLoveNotes).toHaveBeenCalledTimes(0);
            expect(fb.fetchRecentSnaps).toHaveBeenCalledTimes(0);
          } finally {
            cleanup();
          }
        }
      ),
      { numRuns: 20 }
    );
  });
});

describe('Property 21 (preservation): composer features are unchanged', () => {
  function memory(id, story) {
    return { id, circleId: CIRCLE.id, authorId: USER.uid, snapId: null, story, quiz: null };
  }

  /**
   * Keeps both note readers consistent: the circle-wide read returns everything,
   * the author-scoped read returns exactly the own subset.
   */
  function serveNotes(love, all) {
    love.fetchLoveNotes.mockResolvedValue(all);
    love.fetchMyLoveNotes.mockResolvedValue(all.filter((n) => n.authorId === USER.uid));
  }

  /** loadFresh plus empty defaults, so no earlier test's mock values leak in. */
  async function freshComposer() {
    const loaded = await loadFresh();
    serveNotes(loaded.love, []);
    loaded.love.fetchMemories.mockResolvedValue([]);
    loaded.fb.fetchRecentSnaps.mockResolvedValue([]);
    return loaded;
  }

  async function mount(LoveComposer) {
    render(<LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();
  }

  /**
   * **Validates: Requirements 3.15**
   */
  it('lists own notes only', async () => {
    const { love, LoveComposer } = await freshComposer();
    serveNotes(love, [note('mine-1', USER.uid, 'my words'), note('theirs-1', PARTNER, 'partner words')]);
    await mount(LoveComposer);

    expect(await screen.findByText('my words')).toBeInTheDocument();
    expect(screen.queryByText('partner words')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Delete this note' })).toHaveLength(1);
  });

  /**
   * **Validates: Requirements 3.15**
   */
  it('lists memories, and deleting one refreshes the list', async () => {
    const { love, LoveComposer } = await freshComposer();
    love.fetchMemories.mockResolvedValue([memory('mem-1', 'first story'), memory('mem-2', 'second story')]);
    await mount(LoveComposer);

    expect(await screen.findByText('first story')).toBeInTheDocument();
    expect(screen.getByText('second story')).toBeInTheDocument();

    love.fetchMemories.mockResolvedValue([memory('mem-2', 'second story')]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete this memory' })[0]);

    await waitFor(() => expect(love.deleteMemory).toHaveBeenCalledWith('mem-1'));
    await waitFor(() => expect(screen.queryByText('first story')).not.toBeInTheDocument());
    expect(screen.getByText('second story')).toBeInTheDocument();
  });

  it('lists only memories I created, and offers delete only on those', async () => {
    const { love, LoveComposer } = await freshComposer();
    love.fetchMemories.mockResolvedValue([
      memory('mem-1', 'my story'),
      { ...memory('mem-2', 'partner story'), authorId: PARTNER },
    ]);
    await mount(LoveComposer);

    expect(await screen.findByText('my story')).toBeInTheDocument();
    expect(screen.queryByText('partner story')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Delete this memory' })).toHaveLength(1);
  });

  it('labels the list and each note state clearly', async () => {
    const { love, LoveComposer } = await freshComposer();
    serveNotes(love, [
      note('ready', USER.uid, 'any time'),
      { ...note('locked', USER.uid, 'later'), kind: 'locked', unlockAt: new Date(2999, 0, 1) },
      { ...note('gone', USER.uid, 'cancelled one'), cancelled: true },
    ]);
    await mount(LoveComposer);

    expect(await screen.findByRole('heading', { name: 'Notes you’ve left for him' })).toBeInTheDocument();
    expect(screen.queryByText('Already waiting')).not.toBeInTheDocument();
    expect(screen.getByText('Can show up anytime')).toBeInTheDocument();
    expect(screen.queryByText('Ready')).not.toBeInTheDocument();
    expect(screen.getByText(/^Opens /)).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
  });

  it('hides the list when only my partner has written memories', async () => {
    const { love, LoveComposer } = await freshComposer();
    love.fetchMemories.mockResolvedValue([{ ...memory('mem-2', 'partner story'), authorId: PARTNER }]);
    await mount(LoveComposer);
    expect(screen.queryByRole('heading', { name: /Notes you’ve left/ })).not.toBeInTheDocument();
  });

  /**
   * **Validates: Requirements 3.15**
   */
  it('shows recent snaps in the Memory picker once it is opened', async () => {
    const { fb, LoveComposer } = await freshComposer();
    fb.fetchRecentSnaps.mockResolvedValue([
      { id: 'snap-1', imageUrl: 'data:image/jpeg;base64,AAAA', senderName: 'Partner' },
    ]);
    await mount(LoveComposer);

    fireEvent.click(screen.getByRole('button', { name: /^memory$/i }));
    const pick = await screen.findByRole('button', { name: 'Attach photo from Partner' });
    fireEvent.click(pick);
    expect(pick).toHaveAttribute('aria-pressed', 'true');
  });

  /**
   * **Validates: Requirements 3.15**
   */
  it('refreshes the notes list after submitting a note', async () => {
    const { love, LoveComposer } = await freshComposer();
    serveNotes(love, []);
    await mount(LoveComposer);

    serveNotes(love, [note('new-note', USER.uid, 'fresh words'), note('theirs-1', PARTNER, 'partner words')]);
    fireEvent.change(screen.getByPlaceholderText('Just a tiny reminder that I love you.'), {
      target: { value: 'fresh words' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for him' }));

    await waitFor(() =>
      expect(love.createLoveNote).toHaveBeenCalledWith(
        expect.objectContaining({ circleId: CIRCLE.id, recipientId: PARTNER, kind: 'romantic', text: 'fresh words' })
      )
    );
    expect(await screen.findByText('fresh words')).toBeInTheDocument();
    expect(screen.queryByText('partner words')).not.toBeInTheDocument();
  });

  /**
   * **Validates: Requirements 3.15**
   */
  it('refreshes the memories list after submitting a memory', async () => {
    const { love, LoveComposer } = await freshComposer();
    await mount(LoveComposer);

    fireEvent.click(screen.getByRole('button', { name: /^memory$/i }));
    love.fetchMemories.mockResolvedValue([memory('new-memory', 'our story')]);
    fireEvent.change(screen.getByPlaceholderText("You were pretending you weren't nervous here."), {
      target: { value: 'our story' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for him' }));

    await waitFor(() =>
      expect(love.createMemory).toHaveBeenCalledWith(
        expect.objectContaining({ circleId: CIRCLE.id, story: 'our story' })
      )
    );
    expect(await screen.findByText('our story')).toBeInTheDocument();
  });
});

describe('deleting a note I left', () => {
  const CONFIRM = 'Delete this note? It disappears for both of you.';

  async function mountWith(notes) {
    const loaded = await loadFresh();
    loaded.love.fetchMyLoveNotes.mockResolvedValue(notes);
    loaded.love.fetchMemories.mockResolvedValue([]);
    render(<loaded.LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();
    return loaded;
  }

  const rowOf = (text) => screen.getByText(text).closest('div.flex.items-start');

  it('asks first, and Keep leaves the note alone', async () => {
    const { love } = await mountWith([note('a', USER.uid, 'first'), note('b', USER.uid, 'second')]);

    fireEvent.click(within(rowOf('first')).getByRole('button', { name: 'Delete this note' }));
    expect(screen.getByText(CONFIRM)).toBeInTheDocument();
    expect(love.deleteLoveNote).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByText(CONFIRM)).not.toBeInTheDocument();
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(love.deleteLoveNote).not.toHaveBeenCalled();
  });

  it('removes the note at once on confirm, and really deletes it', async () => {
    let finish;
    const { love } = await mountWith([note('a', USER.uid, 'first'), note('b', USER.uid, 'second')]);
    love.deleteLoveNote.mockImplementation(() => new Promise((resolve) => (finish = resolve)));

    fireEvent.click(within(rowOf('first')).getByRole('button', { name: 'Delete this note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    // Gone before the delete has settled.
    expect(screen.queryByText('first')).not.toBeInTheDocument();
    expect(screen.getByText('second')).toBeInTheDocument();
    expect(love.deleteLoveNote).toHaveBeenCalledWith('a');

    await act(async () => finish());
    expect(screen.queryByText('first')).not.toBeInTheDocument();
    // No reload: the list already shows the result.
    expect(love.fetchMyLoveNotes).toHaveBeenCalledTimes(1);
  });

  it('puts the note back in its place and says why when the delete fails', async () => {
    const { love } = await mountWith([
      note('a', USER.uid, 'first'),
      note('b', USER.uid, 'second'),
      note('c', USER.uid, 'third'),
    ]);
    love.deleteLoveNote.mockRejectedValueOnce(new Error('Could not delete that note.'));

    fireEvent.click(within(rowOf('second')).getByRole('button', { name: 'Delete this note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('Could not delete that note.')).toBeInTheDocument();
    const texts = ['first', 'second', 'third'].map((text) => screen.getByText(text));
    expect(texts[0].compareDocumentPosition(texts[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(texts[1].compareDocumentPosition(texts[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers delete on a cancelled note too, so it can be cleaned up', async () => {
    const { love } = await mountWith([{ ...note('gone', USER.uid, 'old one'), cancelled: true }]);
    expect(screen.getByText('Cancelled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete this note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(love.deleteLoveNote).toHaveBeenCalledWith('gone'));
    expect(screen.queryByText('old one')).not.toBeInTheDocument();
  });

  it('keeps the deleted note out after a remount', async () => {
    const { love, LoveComposer } = await mountWith([note('a', USER.uid, 'first'), note('b', USER.uid, 'second')]);
    fireEvent.click(within(rowOf('first')).getByRole('button', { name: 'Delete this note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await settle();
    cleanup();

    render(<LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();
    expect(screen.queryByText('first')).not.toBeInTheDocument();
    expect(screen.getByText('second')).toBeInTheDocument();
    expect(love.fetchMyLoveNotes).toHaveBeenCalledTimes(1);
  });
});

describe('partner pronouns', () => {
  it('says "Leave it for her" and "she" to Monil', async () => {
    const { LoveComposer } = await loadFresh();
    render(
      <LoveComposer user={{ uid: 'm', name: 'Monil' }} circle={CIRCLE} partnerUid={PARTNER} />
    );
    await settle();
    expect(screen.getByRole('button', { name: 'Leave it for her' })).toBeInTheDocument();
    expect(
      screen.getByText('A little note that can show up any time she opens the app.')
    ).toBeInTheDocument();
  });

  it('says "Leave it for him" and "he" to the partner', async () => {
    const { LoveComposer } = await loadFresh();
    render(
      <LoveComposer user={{ uid: 'a', name: 'Anisha' }} circle={CIRCLE} partnerUid={PARTNER} />
    );
    await settle();
    expect(screen.getByRole('button', { name: 'Leave it for him' })).toBeInTheDocument();
    expect(
      screen.getByText('A little note that can show up any time he opens the app.')
    ).toBeInTheDocument();
  });
});

describe('date fields', () => {
  /** Local `YYYY-MM-DD` for today plus `days`. */
  function day(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  async function mountOn(tabName) {
    const loaded = await loadFresh();
    loaded.love.fetchMyLoveNotes.mockResolvedValue([]);
    loaded.love.fetchMemories.mockResolvedValue([]);
    loaded.fb.fetchRecentSnaps.mockResolvedValue([]);
    render(<loaded.LoveComposer user={USER} circle={CIRCLE} partnerUid={PARTNER} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: tabName }));
    return loaded;
  }

  it('Locked: the labelled field updates, has min tomorrow, and submits unlockAt', async () => {
    const { love } = await mountOn(/^locked$/i);
    const input = screen.getByLabelText('Opens on');
    expect(input).toHaveAttribute('type', 'date');
    expect(input).toHaveAttribute('min', day(1));
    expect(screen.getByText('No date chosen yet')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '2030-06-14' } });
    expect(input).toHaveValue('2030-06-14');
    expect(screen.queryByText('No date chosen yet')).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Just a tiny reminder that I love you.'), {
      target: { value: 'open me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for him' }));
    await waitFor(() =>
      expect(love.createLoveNote).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'locked', text: 'open me', unlockAt: '2030-06-14' })
      )
    );
  });

  it('Memory: the labelled field updates, has max today, and submits happenedAt', async () => {
    const { love } = await mountOn(/^memory$/i);
    const input = screen.getByLabelText('When was this? (optional)');
    expect(input).toHaveAttribute('max', day(0));
    expect(input).not.toBeRequired();

    fireEvent.change(input, { target: { value: '2023-02-14' } });
    expect(input).toHaveValue('2023-02-14');

    fireEvent.change(screen.getByPlaceholderText("You were pretending you weren't nervous here."), {
      target: { value: 'our day' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for him' }));
    await waitFor(() =>
      expect(love.createMemory).toHaveBeenCalledWith(
        expect.objectContaining({ story: 'our day', happenedAt: '2023-02-14' })
      )
    );
  });

  it('Memory: leaving the date empty submits null', async () => {
    const { love } = await mountOn(/^memory$/i);
    fireEvent.change(screen.getByPlaceholderText("You were pretending you weren't nervous here."), {
      target: { value: 'undated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for him' }));
    await waitFor(() =>
      expect(love.createMemory).toHaveBeenCalledWith(expect.objectContaining({ happenedAt: null }))
    );
  });

  it('a click calls showPicker when the browser has it', async () => {
    await mountOn(/^locked$/i);
    const input = screen.getByLabelText('Opens on');
    input.showPicker = vi.fn();
    fireEvent.click(input);
    expect(input.showPicker).toHaveBeenCalledTimes(1);
  });

  it('a click does not throw when showPicker is missing or refuses', async () => {
    await mountOn(/^memory$/i);
    const input = screen.getByLabelText('When was this? (optional)');
    input.showPicker = undefined;
    expect(() => fireEvent.click(input)).not.toThrow();
    input.showPicker = vi.fn(() => {
      throw new DOMException('needs a user gesture', 'NotAllowedError');
    });
    expect(() => fireEvent.click(input)).not.toThrow();
    expect(input.showPicker).toHaveBeenCalledTimes(1);
  });
});
