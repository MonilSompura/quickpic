import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildInbox,
  inboxItemKey,
  seenFromRecent,
  selectUnseen,
  selectUnseenOnOpen,
} from './surpriseEngine';
import { SEEN_MEMORY_SIZE, markSeen, readSeenKeys, subscribeSeen } from './surpriseHistory';
import { SURPRISE_TYPES } from './surpriseTypes';

const ME = 'monil';
const HER = 'her';
const NOW = new Date(2026, 5, 10, 12, 0, 0);

function note(id, overrides = {}) {
  return {
    id,
    circleId: 'c1',
    authorId: HER,
    recipientId: ME,
    kind: 'romantic',
    cancelled: false,
    createdAt: new Date(2026, 5, 1),
    text: `words ${id}`,
    ...overrides,
  };
}

function memory(id, overrides = {}) {
  return {
    id,
    circleId: 'c1',
    authorId: HER,
    snapId: null,
    story: `story ${id}`,
    quiz: null,
    createdAt: new Date(2026, 5, 1),
    ...overrides,
  };
}

describe('buildInbox', () => {
  it('lists notes addressed to me and memories my partner created, newest first', () => {
    const inbox = buildInbox({
      notes: [
        note('romantic', { createdAt: new Date(2026, 5, 3) }),
        note('secret', { kind: 'secret', createdAt: new Date(2026, 5, 5) }),
        note('mine', { authorId: ME, recipientId: HER }),
        note('cancelled', { cancelled: true }),
      ],
      memories: [
        memory('hers', { createdAt: new Date(2026, 5, 4) }),
        memory('mine', { authorId: ME }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    expect(inbox.map((item) => item.key)).toEqual(['note:secret', 'memory:hers', 'note:romantic']);
    expect(inbox.every((item) => item.openable)).toBe(true);
  });

  it('opens a memory with a valid quiz as the quiz, and one without as the story', () => {
    const quiz = { question: 'Where?', options: ['Goa', 'Pune'], answerIndex: 0 };
    const [withQuiz, plain] = buildInbox({
      memories: [
        memory('q', { quiz, createdAt: new Date(2026, 5, 2) }),
        memory('s', { createdAt: new Date(2026, 5, 1) }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    expect(withQuiz.surprise.type).toBe(SURPRISE_TYPES.QUIZ);
    expect(withQuiz.surprise.memory.story).toBe('story q');
    expect(plain.surprise.type).toBe(SURPRISE_TYPES.MEMORY);
  });

  it('attaches a memory photo when the snap is loaded', () => {
    const snap = { id: 'p1', imageUrl: 'data:image/jpeg;base64,A' };
    const [item] = buildInbox({
      memories: [memory('m', { snapId: 'p1', story: '' })],
      snaps: [snap],
      viewerUid: ME,
      now: NOW,
    });
    expect(item.surprise.snap).toBe(snap);
  });

  it('lists a waiting locked note as not openable, keyed as a teaser, with no words', () => {
    const [item] = buildInbox({
      notes: [note('l', { kind: 'locked', unlockAt: new Date(2026, 6, 1), text: 'TOP SECRET' })],
      viewerUid: ME,
      now: NOW,
    });
    expect(item).toMatchObject({ key: 'teaser:l', openable: false });
    expect(JSON.stringify(item)).not.toContain('TOP SECRET');
  });

  it('lists an opened locked note as openable, keyed as a note, dated by its unlock', () => {
    const unlockAt = new Date(2026, 5, 9);
    const [item] = buildInbox({
      notes: [note('l', { kind: 'locked', unlockAt, createdAt: new Date(2026, 4, 1) })],
      viewerUid: ME,
      now: NOW,
    });
    expect(item).toMatchObject({ key: 'note:l', openable: true, time: unlockAt });
    expect(item.surprise.text).toBe('words l');
  });

  it('is empty without a viewer', () => {
    expect(buildInbox({ notes: [note('a')], viewerUid: '' })).toEqual([]);
  });

  it('keeps a locked note with an unreadable unlock date waiting', () => {
    const [item] = buildInbox({
      notes: [note('l', { kind: 'locked', unlockAt: 'not a date', text: undefined })],
      viewerUid: ME,
      now: NOW,
    });
    expect(item).toMatchObject({ key: 'teaser:l', openable: false });
    expect(item.surprise.unlocked).toBe(false);
  });

  it('drops an opened locked note whose body failed to load', () => {
    const inbox = buildInbox({
      notes: [note('l', { kind: 'locked', unlockAt: new Date(2026, 5, 9), text: '' })],
      viewerUid: ME,
      now: NOW,
    });
    expect(inbox).toEqual([]);
  });

  it('leaves out secret and locked notes addressed to someone else, or cancelled', () => {
    const inbox = buildInbox({
      notes: [
        note('s', { kind: 'secret', recipientId: HER }),
        note('l', { kind: 'locked', recipientId: HER, unlockAt: NOW }),
        note('sc', { kind: 'secret', cancelled: true }),
        note('lc', { kind: 'locked', cancelled: true, unlockAt: NOW }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    expect(inbox).toEqual([]);
  });

  it('keeps a story whose photo was deleted, and drops a memory with nothing to show', () => {
    const inbox = buildInbox({
      memories: [
        memory('story', { snapId: 'gone' }),
        memory('empty', { story: '   ', snapId: 'missing' }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    expect(inbox.map((item) => item.key)).toEqual(['memory:story']);
    expect(inbox[0].surprise.snap).toBeUndefined();
  });

  it('shows a memory date only when one was recorded', () => {
    const [withDate, withoutDate] = buildInbox({
      memories: [
        memory('d', { happenedAt: '2025-04-02T00:00:00.000Z', createdAt: new Date(2026, 5, 2) }),
        memory('n', { createdAt: new Date(2026, 5, 1) }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    expect(withDate.surprise.dateLabel).toContain('2025');
    expect(withoutDate.surprise.dateLabel).toBeUndefined();
  });

  it('opens a memory with a malformed quiz as its story', () => {
    const malformed = [
      { question: '', options: ['a', 'b'], answerIndex: 0 },
      { question: 'Where?', options: ['only one'], answerIndex: 0 },
      { question: 'Where?', options: ['a', 'b'], answerIndex: 5 },
      { question: 'Where?', options: ['a', 'b'], answerIndex: -1 },
      { question: 'Where?', options: 'nope', answerIndex: 0 },
    ];
    const inbox = buildInbox({
      memories: malformed.map((quiz, i) => memory(`q${i}`, { quiz })),
      viewerUid: ME,
      now: NOW,
    });
    expect(inbox).toHaveLength(malformed.length);
    expect(inbox.every((item) => item.surprise.type === SURPRISE_TYPES.MEMORY)).toBe(true);
  });
});

describe('selectUnseenOnOpen — only romantic notes pop up', () => {
  const everything = () =>
    buildInbox({
      notes: [
        note('romantic', { createdAt: new Date(2026, 5, 2) }),
        note('secret', { kind: 'secret', createdAt: new Date(2026, 5, 9) }),
        note('waiting', { kind: 'locked', unlockAt: new Date(2026, 6, 1), text: undefined }),
        note('opened', { kind: 'locked', unlockAt: new Date(2026, 5, 8) }),
      ],
      memories: [
        memory('story', { createdAt: new Date(2026, 5, 7) }),
        memory('quiz', {
          createdAt: new Date(2026, 5, 6),
          quiz: { question: 'Where?', options: ['Goa', 'Pune'], answerIndex: 0 },
        }),
      ],
      viewerUid: ME,
      now: NOW,
    });

  it('returns only the unseen romantic notes, while the inbox still lists every kind', () => {
    const inbox = everything();
    expect(inbox).toHaveLength(6);
    expect(selectUnseenOnOpen({ inbox }).map((item) => item.key)).toEqual(['note:romantic']);
  });

  it('returns nothing once the romantic note is seen, even with other kinds unseen', () => {
    expect(selectUnseenOnOpen({ inbox: everything(), seenKeys: ['note:romantic'] })).toEqual([]);
  });

  it('tolerates junk', () => {
    expect(selectUnseenOnOpen({ inbox: null })).toEqual([]);
  });
});

describe('selectUnseen and keys', () => {
  it('drops seen items and keeps the newest first', () => {
    const inbox = buildInbox({
      notes: [
        note('old', { createdAt: new Date(2026, 5, 1) }),
        note('new', { createdAt: new Date(2026, 5, 8) }),
        note('seen', { createdAt: new Date(2026, 5, 9) }),
      ],
      viewerUid: ME,
      now: NOW,
    });
    const unseen = selectUnseen({ inbox, seenKeys: ['note:seen'] });
    expect(unseen.map((item) => item.key)).toEqual(['note:new', 'note:old']);
  });

  it('keeps a locked note new after its teaser was seen, once it opens', () => {
    const locked = note('l', { kind: 'locked', unlockAt: new Date(2026, 5, 9) });
    const inbox = buildInbox({ notes: [locked], viewerUid: ME, now: NOW });
    expect(selectUnseen({ inbox, seenKeys: ['teaser:l'] })).toHaveLength(1);
  });

  it('inboxItemKey ignores built-in content', () => {
    expect(inboxItemKey({ type: SURPRISE_TYPES.SWEET_MESSAGE, key: 'sweetMessage:x' })).toBeNull();
    expect(inboxItemKey(null)).toBeNull();
  });

  it('seenFromRecent carries over notes and memories but never locked notes', () => {
    const inbox = buildInbox({
      notes: [note('r'), note('l', { kind: 'locked', unlockAt: new Date(2026, 5, 9) })],
      memories: [memory('m')],
      viewerUid: ME,
      now: NOW,
    });
    expect(
      seenFromRecent(inbox, ['romanticMessage:r', 'locked:l', 'quiz:m']).sort()
    ).toEqual(['memory:m', 'note:r']);
  });
});

describe('the seen store', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('is scoped per viewer and circle, and tells listeners', () => {
    const calls = [];
    const stop = subscribeSeen((viewer, circle) => calls.push(`${viewer}/${circle}`));
    markSeen(ME, 'c1', 'note:a');
    stop();
    markSeen(ME, 'c1', 'note:b');
    expect(readSeenKeys(ME, 'c1')).toEqual(['note:b', 'note:a']);
    expect(readSeenKeys(HER, 'c1')).toEqual([]);
    expect(readSeenKeys(ME, 'c2')).toEqual([]);
    expect(calls).toEqual(['monil/c1']);
  });

  it('is bounded', () => {
    for (let i = 0; i < SEEN_MEMORY_SIZE + 5; i += 1) {
      markSeen(ME, 'c1', `note:${i}`);
    }
    const keys = readSeenKeys(ME, 'c1');
    expect(keys).toHaveLength(SEEN_MEMORY_SIZE);
    expect(keys[0]).toBe(`note:${SEEN_MEMORY_SIZE + 4}`);
  });

  it('survives storage that throws or holds garbage', () => {
    localStorage.setItem('snapit.surprise.seen.monil.c1', '{not json');
    expect(readSeenKeys(ME, 'c1')).toEqual([]);
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('quota');
    };
    try {
      expect(() => markSeen(ME, 'c1', 'note:x')).not.toThrow();
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});
