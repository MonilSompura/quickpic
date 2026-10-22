import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../utils/firebaseService', () => ({ fetchRecentSnaps: vi.fn(async () => []) }));
vi.mock('../utils/loveService', () => ({
  fetchLoveNotes: vi.fn(async () => []),
  fetchMemories: vi.fn(async () => []),
  invalidateLoveReads: vi.fn(),
}));
vi.mock('../utils/sweetMessages', async (importOriginal) => ({
  ...(await importOriginal()),
  loadSweetMessages: vi.fn(),
}));
vi.mock('../utils/sweetMessageService', () => ({
  fetchSweetMessageSettings: vi.fn(async () => ({ hiddenBuiltinIds: [] })),
  fetchSweetMessagesForMe: vi.fn(async () => []),
}));

const firebaseService = await import('../utils/firebaseService');
const { loadSweetMessages } = await import('../utils/sweetMessages');
const sweetService = await import('../utils/sweetMessageService');
const { resetSessionGuard } = await import('../utils/surpriseHistory');
const { useSurprise } = await import('./useSurprise');

const HER = { uid: 'her', name: 'Her' };
const MONIL = { uid: 'monil', name: 'Monil' };
const CIRCLE = { id: 'c1', memberIds: ['her', 'monil'] };

const BUILTINS = Object.freeze([
  Object.freeze({ id: 'cute-01', category: 'cute', text: 'built-in one' }),
  Object.freeze({ id: 'cute-02', category: 'cute', text: 'built-in two' }),
]);

function custom(id, authorId, recipientId) {
  return { id, circleId: 'c1', authorId, recipientId, category: 'cute', text: `custom ${id}` };
}

async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSessionGuard();
  localStorage.clear();
  sessionStorage.clear();
  loadSweetMessages.mockReset().mockResolvedValue(BUILTINS);
  sweetService.fetchSweetMessageSettings.mockReset().mockResolvedValue({ hiddenBuiltinIds: [] });
  sweetService.fetchSweetMessagesForMe.mockReset().mockResolvedValue([]);
  firebaseService.fetchRecentSnaps.mockReset().mockResolvedValue([]);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useSurprise — the audience', () => {
  it('leaves hidden built-ins out', async () => {
    sweetService.fetchSweetMessageSettings.mockResolvedValue({ hiddenBuiltinIds: ['cute-01'] });
    const { result } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
    await waitFor(() => expect(result.current.surprise).not.toBeNull());
    expect(result.current.surprise.text).toBe('built-in two');
  });

  it('includes the partner line and names its author from their photos', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    sweetService.fetchSweetMessagesForMe.mockResolvedValue([custom('x', 'monil', 'her')]);
    firebaseService.fetchRecentSnaps.mockResolvedValue([
      { id: 'p1', senderId: 'monil', senderName: 'Monil', imageUrl: 'data:image/jpeg;base64,A', createdAt: new Date().toISOString() },
    ]);
    const { result } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
    await waitFor(() => expect(result.current.surprise).not.toBeNull());
    expect(result.current.surprise).toMatchObject({
      custom: true,
      text: 'custom x',
      key: 'sweetMessage:custom-x',
      authorName: 'Monil',
    });
    expect(sweetService.fetchSweetMessagesForMe).toHaveBeenCalledWith('c1', 'her');
  });

  it('falls back to the built-ins when the partner lines and settings fail to load', async () => {
    sweetService.fetchSweetMessagesForMe.mockRejectedValue(new Error('offline'));
    sweetService.fetchSweetMessageSettings.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
    await waitFor(() => expect(result.current.surprise).not.toBeNull());
    expect(['built-in one', 'built-in two']).toContain(result.current.surprise.text);
  });

  it.each([
    [21, null],
    [10, 'keep going'],
  ])('passes the clock through: at %i:00 a motivational-only pool shows %s', async (hour, text) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 8, 11, hour, 0, 0));
    try {
      loadSweetMessages.mockResolvedValue([
        Object.freeze({ id: 'motivational-01', category: 'motivational', text: 'keep going' }),
      ]);
      const { result } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
      await settle();
      expect(result.current.surprise?.text ?? null).toBe(text);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows nothing when the sweet pool is empty, even with photos', async () => {
    loadSweetMessages.mockRejectedValue(new Error('chunk failed'));
    sweetService.fetchSweetMessagesForMe.mockRejectedValue(new Error('offline'));
    firebaseService.fetchRecentSnaps.mockResolvedValue([
      { id: 'p1', senderId: 'monil', senderName: 'Monil', imageUrl: 'data:image/jpeg;base64,A', createdAt: new Date(2024, 0, 1).toISOString() },
    ]);
    const { result } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
    await settle();
    expect(result.current.surprise).toBeNull();
  });

  it('never shows a photo or an already-seen romantic note on open', async () => {
    const { fetchLoveNotes } = await import('../utils/loveService');
    localStorage.setItem('snapit.surprise.seen.her.c1', JSON.stringify(['note:n1']));
    fetchLoveNotes.mockResolvedValue([
      { id: 'n1', circleId: 'c1', kind: 'romantic', authorId: 'monil', recipientId: 'her', text: 'seen note', cancelled: false, createdAt: new Date(2024, 0, 1) },
    ]);
    firebaseService.fetchRecentSnaps.mockResolvedValue([
      { id: 'p1', senderId: 'monil', senderName: 'Monil', imageUrl: 'data:image/jpeg;base64,A', createdAt: new Date(2024, 0, 1).toISOString() },
    ]);
    for (const r of [0, 0.3, 0.6, 0.99]) {
      vi.spyOn(Math, 'random').mockReturnValue(r);
      resetSessionGuard();
      sessionStorage.clear();
      const { result, unmount } = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
      await waitFor(() => expect(result.current.surprise).not.toBeNull());
      expect(result.current.surprise.type).toBe('sweetMessage');
      expect(result.current.surprise.snap).toBeUndefined();
      unmount();
    }
    fetchLoveNotes.mockReset().mockResolvedValue([]);
  });
});

describe('useSurprise — sweet-only mode', () => {
  const render = () =>
    renderHook(() =>
      useSurprise({ user: MONIL, circle: CIRCLE, autoEnabled: false, sweetOnly: true })
    );

  it('shows only a partner-written line and reads nothing else', async () => {
    sweetService.fetchSweetMessagesForMe.mockResolvedValue([custom('y', 'her', 'monil')]);
    const { result } = render();
    await waitFor(() => expect(result.current.surprise).not.toBeNull());
    expect(result.current.surprise).toMatchObject({ custom: true, text: 'custom y' });
    expect(loadSweetMessages).not.toHaveBeenCalled();
    expect(firebaseService.fetchRecentSnaps).not.toHaveBeenCalled();
    expect(sweetService.fetchSweetMessageSettings).not.toHaveBeenCalled();
  });

  it('shows nothing when the partner wrote nothing', async () => {
    const { result } = render();
    await settle();
    expect(sweetService.fetchSweetMessagesForMe).toHaveBeenCalledWith('c1', 'monil');
    expect(result.current.surprise).toBeNull();
  });

  it('shows nothing when the load fails', async () => {
    sweetService.fetchSweetMessagesForMe.mockRejectedValue(new Error('offline'));
    const { result } = render();
    await settle();
    expect(result.current.surprise).toBeNull();
  });

  it('ignores lines Monil wrote himself', async () => {
    sweetService.fetchSweetMessagesForMe.mockResolvedValue([custom('z', 'monil', 'monil')]);
    const { result } = render();
    await settle();
    expect(result.current.surprise).toBeNull();
  });
});

it('reads nothing with both modes off', async () => {
  const { result } = renderHook(() =>
    useSurprise({ user: MONIL, circle: CIRCLE, autoEnabled: false })
  );
  await settle();
  expect(result.current.surprise).toBeNull();
  expect(sweetService.fetchSweetMessagesForMe).not.toHaveBeenCalled();
  expect(firebaseService.fetchRecentSnaps).not.toHaveBeenCalled();
});

describe('useSurprise — new things first', () => {
  const NOW = new Date(2026, 5, 10, 12, 0, 0);
  let love;
  let history;

  function note(id, authorId, recipientId, overrides = {}) {
    return {
      id,
      circleId: 'c1',
      authorId,
      recipientId,
      kind: 'romantic',
      cancelled: false,
      createdAt: new Date(2026, 5, 1),
      text: `note ${id}`,
      ...overrides,
    };
  }
  function memory(id, authorId, overrides = {}) {
    return {
      id,
      circleId: 'c1',
      authorId,
      snapId: null,
      story: `story ${id}`,
      quiz: null,
      createdAt: new Date(2026, 5, 1),
      ...overrides,
    };
  }

  const renderFor = (user) =>
    renderHook(() =>
      useSurprise({
        user,
        circle: CIRCLE,
        autoEnabled: user === HER,
        sweetOnly: user !== HER,
      })
    );

  /** A fresh app open: a new session with storage kept. */
  const reopen = () => {
    cleanup();
    resetSessionGuard();
    sessionStorage.clear();
  };

  let cleanup = () => {};
  const open = async (user) => {
    const view = renderFor(user);
    cleanup = view.unmount;
    await settle();
    return view;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    love = await import('../utils/loveService');
    history = await import('../utils/surpriseHistory');
    love.fetchLoveNotes.mockReset().mockResolvedValue([]);
    love.fetchMemories.mockReset().mockResolvedValue([]);
    // Established viewers: the fixtures are days old, and a first run would mark
    // them all seen (covered in its own block).
    localStorage.setItem('snapit.surprise.seen.monil.c1', '[]');
    localStorage.setItem('snapit.surprise.seen.her.c1', '[]');
  });
  afterEach(() => {
    cleanup();
    cleanup = () => {};
    vi.useRealTimers();
    love.fetchLoveNotes.mockReset().mockResolvedValue([]);
    love.fetchMemories.mockReset().mockResolvedValue([]);
  });

  it('shows Monil a note from his partner on open, flagged new, and marks it seen', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('n1', 'her', 'monil')]);
    sweetService.fetchSweetMessagesForMe.mockResolvedValue([custom('y', 'her', 'monil')]);
    const { result } = await open(MONIL);
    expect(result.current.surprise).toMatchObject({
      type: 'romanticMessage',
      text: 'note n1',
      isNew: true,
    });
    expect(result.current.remaining).toBe(0);
    expect(history.readSeenKeys('monil', 'c1')).toContain('note:n1');
    expect(love.fetchLoveNotes).toHaveBeenCalledWith('c1', 'monil');
    expect(loadSweetMessages).not.toHaveBeenCalled();
  });

  it.each([
    ['Monil', MONIL, 'her', 'monil'],
    ['the partner', HER, 'monil', 'her'],
  ])('never pops up a secret, locked note, memory or quiz for %s', async (_, user, author, recipient) => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    firebaseService.fetchRecentSnaps.mockResolvedValue([]);
    loadSweetMessages.mockResolvedValue([]);
    love.fetchLoveNotes.mockResolvedValue([
      note('s', author, recipient, { kind: 'secret', createdAt: new Date(2026, 5, 9) }),
      note('w', author, recipient, {
        kind: 'locked',
        unlockAt: new Date(2026, 6, 1),
        text: undefined,
        createdAt: new Date(2026, 5, 8),
      }),
      note('o', author, recipient, {
        kind: 'locked',
        unlockAt: new Date(2026, 5, 7),
        text: 'open now',
      }),
    ]);
    love.fetchMemories.mockResolvedValue([
      memory('m', author),
      memory('q', author, { quiz: { question: 'Where?', options: ['Goa', 'Pune'], answerIndex: 0 } }),
    ]);
    const { result } = await open(user);
    const shown = result.current.surprise;
    // No sweet lines and nothing new: nothing at all pops up.
    expect(shown).toBeNull();
    expect(result.current.remaining).toBe(0);
    // Left unseen, so the inbox still shows them as new.
    expect(history.readSeenKeys(user.uid, 'c1')).toEqual([]);
    expect(love.fetchMemories).not.toHaveBeenCalled();
  });

  it('beats the random pick for the partner too', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    firebaseService.fetchRecentSnaps.mockResolvedValue([
      { id: 'p1', senderId: 'monil', senderName: 'Monil', imageUrl: 'data:image/jpeg;base64,A', createdAt: new Date(2024, 0, 1).toISOString() },
    ]);
    love.fetchLoveNotes.mockResolvedValue([note('n1', 'monil', 'her')]);
    const { result } = await open(HER);
    expect(result.current.surprise).toMatchObject({
      type: 'romanticMessage',
      isNew: true,
      authorName: 'Monil',
    });
  });

  it('shows the newest romantic note first and steps through the rest with Next, skipping other kinds', async () => {
    love.fetchLoveNotes.mockResolvedValue([
      note('old', 'her', 'monil', { createdAt: new Date(2026, 5, 1) }),
      note('secret', 'her', 'monil', { kind: 'secret', createdAt: new Date(2026, 5, 9) }),
      note('newest', 'her', 'monil', { createdAt: new Date(2026, 5, 8) }),
      note('middle', 'her', 'monil', { createdAt: new Date(2026, 5, 5) }),
    ]);
    love.fetchMemories.mockResolvedValue([
      memory('memory', 'her', { createdAt: new Date(2026, 5, 7) }),
    ]);
    const { result } = await open(MONIL);
    expect(result.current.surprise).toMatchObject({ type: 'romanticMessage', isNew: true });
    expect(result.current.surprise.note.id).toBe('newest');
    expect(result.current.remaining).toBe(2);
    expect(history.readSeenKeys('monil', 'c1')).toEqual(['note:newest']);

    act(() => result.current.nextSurprise());
    expect(result.current.surprise.note.id).toBe('middle');
    expect(result.current.remaining).toBe(1);

    act(() => result.current.nextSurprise());
    expect(result.current.surprise.note.id).toBe('old');
    expect(result.current.remaining).toBe(0);
    expect(history.readSeenKeys('monil', 'c1').sort()).toEqual(
      ['note:middle', 'note:newest', 'note:old'].sort()
    );
  });

  it('closing leaves the rest unseen for the next open', async () => {
    love.fetchLoveNotes.mockResolvedValue([
      note('a', 'her', 'monil', { createdAt: new Date(2026, 5, 9) }),
      note('b', 'her', 'monil', { createdAt: new Date(2026, 5, 1) }),
    ]);
    const first = await open(MONIL);
    expect(first.result.current.surprise.note.id).toBe('a');
    act(() => first.result.current.dismissSurprise());
    expect(first.result.current.surprise).toBeNull();
    expect(history.readSeenKeys('monil', 'c1')).toEqual(['note:a']);

    reopen();
    const second = await open(MONIL);
    expect(second.result.current.surprise.note.id).toBe('b');
  });

  it('goes back to the old behaviour once everything is seen', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('a', 'her', 'monil')]);
    sweetService.fetchSweetMessagesForMe.mockResolvedValue([custom('y', 'her', 'monil')]);
    await open(MONIL);
    reopen();
    const monil = await open(MONIL);
    expect(monil.result.current.surprise).toMatchObject({ custom: true, text: 'custom y' });
    expect(monil.result.current.surprise.isNew).toBeUndefined();

    love.fetchLoveNotes.mockResolvedValue([note('b', 'monil', 'her')]);
    reopen();
    await open(HER);
    reopen();
    // Sweet share wins with a low draw: the built-ins are back for her.
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const her = await open(HER);
    expect(her.result.current.surprise.type).toBe('sweetMessage');
    expect(her.result.current.surprise.isNew).toBeUndefined();
  });

  it('shows Monil nothing once everything is seen and there are no lines', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('a', 'her', 'monil')]);
    await open(MONIL);
    reopen();
    const { result } = await open(MONIL);
    expect(result.current.surprise).toBeNull();
    expect(firebaseService.fetchRecentSnaps).not.toHaveBeenCalled();
  });

  it('never pops up a locked note, before or after it opens', async () => {
    const unlockAt = new Date(2026, 5, 20);
    love.fetchLoveNotes.mockResolvedValue([
      note('l', 'her', 'monil', { kind: 'locked', unlockAt, text: undefined, label: 'Our day' }),
    ]);
    const waiting = await open(MONIL);
    expect(waiting.result.current.surprise).toBeNull();

    vi.setSystemTime(new Date(2026, 5, 21, 12));
    love.fetchLoveNotes.mockResolvedValue([
      note('l', 'her', 'monil', { kind: 'locked', unlockAt, text: 'open now', label: 'Our day' }),
    ]);
    reopen();
    const opened = await open(MONIL);
    expect(opened.result.current.surprise).toBeNull();
    expect(history.readSeenKeys('monil', 'c1')).toEqual([]);
  });

  it('keeps the night rule on the random path', async () => {
    vi.setSystemTime(new Date(2026, 5, 10, 22, 0, 0));
    love.fetchLoveNotes.mockResolvedValue([note('a', 'monil', 'her')]);
    loadSweetMessages.mockResolvedValue([
      Object.freeze({ id: 'motivational-01', category: 'motivational', text: 'keep going' }),
    ]);
    await open(HER);
    reopen();
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    // The seen note is not drawn again and the only line is motivational: nothing.
    const { result } = await open(HER);
    expect(result.current.surprise).toBeNull();
  });

  it('still claims once per session', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('a', 'her', 'monil')]);
    await open(MONIL);
    cleanup();
    const again = renderFor(MONIL);
    cleanup = again.unmount;
    await settle();
    expect(again.result.current.surprise).toBeNull();
  });
});

describe('useSurprise — first run, StrictMode, mode flips and resume', () => {
  const NOW = new Date(2026, 5, 10, 12, 0, 0);
  let love;
  let history;
  let visibility = 'visible';

  function note(id, overrides = {}) {
    return {
      id,
      circleId: 'c1',
      authorId: 'her',
      recipientId: 'monil',
      kind: 'romantic',
      cancelled: false,
      createdAt: new Date(2026, 5, 10, 9),
      text: `note ${id}`,
      ...overrides,
    };
  }

  const setVisibility = (state) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  /** Hides the page for `ms`, then shows it again. */
  const awayFor = async (ms) => {
    act(() => setVisibility('hidden'));
    vi.setSystemTime(new Date(Date.now() + ms));
    act(() => setVisibility('visible'));
    await settle();
  };

  let unmount = () => {};
  const renderMonil = (options = {}) => {
    const view = renderHook(
      (props) => useSurprise({ user: MONIL, circle: CIRCLE, autoEnabled: false, sweetOnly: true, ...props }),
      options
    );
    unmount = view.unmount;
    return view;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    love = await import('../utils/loveService');
    history = await import('../utils/surpriseHistory');
    love.fetchLoveNotes.mockReset().mockResolvedValue([]);
    love.invalidateLoveReads.mockReset();
  });
  afterEach(() => {
    unmount();
    unmount = () => {};
    delete document.visibilityState;
    vi.useRealTimers();
    love.fetchLoveNotes.mockReset().mockResolvedValue([]);
  });

  it('on a first run, marks everything older than a day seen and shows only what is newer', async () => {
    love.fetchLoveNotes.mockResolvedValue([
      note('fresh', { createdAt: new Date(2026, 5, 10, 9) }),
      note('stale', { createdAt: new Date(2026, 5, 8) }),
      note('secretOld', { kind: 'secret', createdAt: new Date(2026, 5, 1) }),
    ]);
    const { result } = renderMonil();
    await settle();
    expect(result.current.surprise).toMatchObject({ isNew: true, text: 'note fresh' });
    expect(result.current.remaining).toBe(0);
    expect(history.readSeenKeys('monil', 'c1').sort()).toEqual(
      ['note:fresh', 'note:secretOld', 'note:stale'].sort()
    );
  });

  it('on a first run with nothing from the last day, shows no note as new', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('stale', { createdAt: new Date(2026, 5, 1) })]);
    const { result } = renderMonil();
    await settle();
    expect(result.current.surprise).toBeNull();
    expect(history.readSeenKeys('monil', 'c1')).toEqual(['note:stale']);
  });

  it('shows exactly one surprise under React.StrictMode', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('a'), note('b', { createdAt: new Date(2026, 5, 10, 8) })]);
    const { result } = renderMonil({ wrapper: React.StrictMode });
    await settle();
    expect(result.current.surprise).toMatchObject({ text: 'note a', isNew: true });
    expect(result.current.remaining).toBe(1);
    // One load, adopted by the second mount, and one note recorded as shown.
    expect(love.fetchLoveNotes).toHaveBeenCalledTimes(1);
    expect(history.readSeenKeys('monil', 'c1')).toEqual(['note:a']);
    expect(history.readRecentKeys('monil', 'c1')).toHaveLength(1);
  });

  it('still shows the surprise when the mode flips mid-load', async () => {
    let release;
    love.fetchLoveNotes.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([note('a')]);
        })
    );
    const { result, rerender } = renderMonil();
    await settle();
    love.fetchLoveNotes.mockResolvedValue([note('a')]);
    rerender({ autoEnabled: true });
    await settle();
    release();
    await settle();
    expect(result.current.surprise).toMatchObject({ text: 'note a', isNew: true });
    expect(history.readSeenKeys('monil', 'c1')).toEqual(['note:a']);
    expect(history.readRecentKeys('monil', 'c1')).toHaveLength(1);
  });

  it('on a return after a minute, shows a note that arrived meanwhile, read fresh', async () => {
    const { result } = renderMonil();
    await settle();
    expect(result.current.surprise).toBeNull();
    const reads = love.fetchLoveNotes.mock.calls.length;

    love.fetchLoveNotes.mockResolvedValue([note('new')]);
    await awayFor(61 * 1000);
    expect(love.invalidateLoveReads).toHaveBeenCalledWith('c1');
    expect(love.fetchLoveNotes.mock.calls.length).toBe(reads + 1);
    expect(result.current.surprise).toMatchObject({ text: 'note new', isNew: true });
    expect(history.readSeenKeys('monil', 'c1')).toContain('note:new');
  });

  it('does nothing on a short absence, and never redraws at random on return', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const view = renderHook(() => useSurprise({ user: HER, circle: CIRCLE, autoEnabled: true }));
    const { result } = view;
    unmount = view.unmount;
    await settle();
    expect(result.current.surprise).not.toBeNull();
    act(() => result.current.dismissSurprise());
    const sweetLoads = loadSweetMessages.mock.calls.length;

    love.fetchLoveNotes.mockResolvedValue([note('new', { authorId: 'monil', recipientId: 'her' })]);
    await awayFor(30 * 1000);
    expect(result.current.surprise).toBeNull();

    love.fetchLoveNotes.mockResolvedValue([]);
    await awayFor(5 * 60 * 1000);
    expect(result.current.surprise).toBeNull();
    expect(loadSweetMessages.mock.calls.length).toBe(sweetLoads);
  });

  it('never stacks a resume note on a surprise already on screen', async () => {
    love.fetchLoveNotes.mockResolvedValue([note('first')]);
    const { result } = renderMonil();
    await settle();
    expect(result.current.surprise).toMatchObject({ text: 'note first' });

    love.fetchLoveNotes.mockResolvedValue([note('second', { createdAt: new Date(2026, 5, 10, 11) }), note('first')]);
    await awayFor(2 * 60 * 1000);
    expect(result.current.surprise).toMatchObject({ text: 'note first' });
    expect(result.current.remaining).toBe(0);
    expect(history.readSeenKeys('monil', 'c1')).not.toContain('note:second');
  });
});
