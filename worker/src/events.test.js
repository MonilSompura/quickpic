import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseNotifyRequest,
  displayNameOf,
  formatUnlockDate,
  formatUnlockDay,
  noteTitle,
  memoryTitle,
  reactionTitle,
  authorizeReaction,
  authorizeNote,
  authorizeMemory,
  resolveEvent,
  normalizeEmoji,
  REACTION_EMOJIS,
  FALLBACK_NAME,
  MAX_NAME_LENGTH,
} from './events.js';

/**
 * Reactions, notes and memories. These decide who can make a notification appear on
 * the other person's phone and what it says, so they are covered directly — and the
 * note cases also pin that a secret or locked note can never be spoiled by its push.
 */

const CIRCLE = { memberIds: ['alice', 'bob'] };
const FUTURE = new Date(Date.now() + 10 * 86_400_000).toISOString();

/** A fake `getDoc` over a path -> document map that records every path read. */
function docs(map) {
  const reads = [];
  const getDoc = vi.fn(async (path) => {
    reads.push(path);
    return Object.prototype.hasOwnProperty.call(map, path) ? map[path] : null;
  });
  return { getDoc, reads };
}

describe('parseNotifyRequest', () => {
  it('keeps the original { snapId } request working as a snap', () => {
    expect(parseNotifyRequest({ snapId: ' s1 ' })).toEqual({ type: 'snap', id: 's1' });
  });

  it('accepts { type: "snap", snapId } and { type: "snap", id }', () => {
    expect(parseNotifyRequest({ type: 'snap', snapId: 's1' })).toEqual({ type: 'snap', id: 's1' });
    expect(parseNotifyRequest({ type: 'snap', id: 's1' })).toEqual({ type: 'snap', id: 's1' });
  });

  it.each(['reaction', 'note', 'memory'])('accepts { type: "%s", id }', (type) => {
    expect(parseNotifyRequest({ type, id: 'x_1-2' })).toEqual({ type, id: 'x_1-2' });
  });

  it.each([
    ['an unknown type', { type: 'unlock', id: 'n1' }],
    ['a non-string type', { type: 7, id: 'n1' }],
    ['a missing id', { type: 'note' }],
    ['a path-escaping id', { type: 'note', id: '../users/bob' }],
    ['a snap with no id', {}],
    ['an array body', []],
    ['null', null],
  ])('rejects %s', (_label, body) => {
    expect(parseNotifyRequest(body).error).toBeTruthy();
  });

  // A client must not be able to ask the relay to send the scheduled unlock push.
  it('does not accept the server-only unlock type', () => {
    expect(parseNotifyRequest({ type: 'unlock', id: 'n1' })).toEqual({ error: 'Unsupported type' });
  });
});

describe('displayNameOf', () => {
  it('uses the profile name', () => {
    expect(displayNameOf({ name: 'Monil' })).toBe('Monil');
  });

  it('flattens control characters and newlines onto one line', () => {
    expect(displayNameOf({ name: 'Mo\nnil\u0007 ' })).toBe('Mo nil');
  });

  it('caps the length without splitting an emoji', () => {
    const name = displayNameOf({ name: '❤️'.repeat(50) });
    expect(Array.from(name).length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    expect(name).not.toContain('\uFFFD');
  });

  it.each([null, {}, { name: '   ' }, { name: 3 }])('falls back for %j', (user) => {
    expect(displayNameOf(user)).toBe(FALLBACK_NAME);
  });
});

describe('notification text', () => {
  it('reaction', () => {
    expect(reactionTitle('Monil', '❤️')).toBe('Monil reacted ❤️ to your photo');
  });

  it('romantic, secret and locked notes', () => {
    expect(noteTitle('Monil', { kind: 'romantic' })).toBe('💌 Monil left you a note');
    expect(noteTitle('Monil', { kind: 'secret' })).toBe('🔐 Monil left you a secret');
    expect(noteTitle('Monil', { kind: 'locked', unlockAt: '2026-02-14T00:00:00Z' })).toBe(
      '🔒 Something is waiting for you until 14 Feb 2026'
    );
  });

  // IST author picks 14 Feb: unlockAt is local midnight, 2026-02-13T18:30Z.
  it('prints unlockDay verbatim over a UTC unlockAt that falls on the day before', () => {
    expect(
      noteTitle('Monil', {
        kind: 'locked',
        unlockAt: '2026-02-13T18:30:00Z',
        unlockDay: '2026-02-14',
      })
    ).toBe('🔒 Something is waiting for you until 14 Feb 2026');
  });

  it('falls back to unlockAt in UTC when unlockDay is absent or invalid', () => {
    const unlockAt = '2026-02-13T18:30:00Z';
    expect(noteTitle('Monil', { kind: 'locked', unlockAt })).toBe(
      '🔒 Something is waiting for you until 13 Feb 2026'
    );
    expect(noteTitle('Monil', { kind: 'locked', unlockAt, unlockDay: '2026-02-30' })).toBe(
      '🔒 Something is waiting for you until 13 Feb 2026'
    );
    expect(noteTitle('Monil', { kind: 'locked' })).toBe('🔒 Something is waiting for you');
  });

  it.each([
    ['2026-02-14', '14 Feb 2026'],
    ['2026-01-01', '1 Jan 2026'],
    ['2026-12-31', '31 Dec 2026'],
    ['2028-02-29', '29 Feb 2028'],
    ['2000-02-29', '29 Feb 2000'],
  ])('formats unlockDay %s as %s', (value, expected) => {
    expect(formatUnlockDay(value)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    20260214,
    '',
    '2026-2-14',
    '2026-02-14T00:00:00Z',
    '2026-00-10',
    '2026-13-01',
    '2026-02-00',
    '2026-02-29',
    '1900-02-29',
    '2026-04-31',
  ])('rejects unlockDay %j', (value) => {
    expect(formatUnlockDay(value)).toBe('');
  });

  it('formats a fallback unlockAt as the UTC calendar day', () => {
    expect(formatUnlockDate('2026-02-14T00:00:00.000Z')).toBe('14 Feb 2026');
    expect(formatUnlockDate('2026-02-14T23:59:59.000Z')).toBe('14 Feb 2026');
    expect(formatUnlockDate(undefined)).toBe('');
    expect(formatUnlockDate('garbage')).toBe('');
  });

  it('memory and memory quiz', () => {
    expect(memoryTitle('Monil', { quiz: null })).toBe('🕰️ Monil added a memory');
    expect(
      memoryTitle('Monil', { quiz: { question: 'Where?', options: ['a', 'b'], answerIndex: 0 } })
    ).toBe('🧠 Monil added a memory quiz');
  });
});

describe('authorizeReaction', () => {
  const SNAP = { senderId: 'alice', circleId: 'c1' };
  const reacted = (emoji) => ({ circleId: 'c1', reactions: { bob: emoji } });

  it('notifies the photo sender, never the reactor', () => {
    expect(authorizeReaction(SNAP, CIRCLE, reacted('❤️'), 'bob')).toEqual({
      status: 'send',
      recipients: ['alice'],
      emoji: '❤️',
    });
  });

  it.each([
    ['bare U+2764', '\u2764'],
    ['U+2764 U+FE0F', '\u2764\uFE0F'],
    ['a stray U+FE0F after 🔥', '🔥\uFE0F'],
  ])('accepts %s, announcing the canonical emoji', (_label, stored) => {
    const decision = authorizeReaction(SNAP, CIRCLE, reacted(stored), 'bob');
    expect(decision.status).toBe('send');
    expect(REACTION_EMOJIS).toContain(decision.emoji);
    expect(normalizeEmoji(decision.emoji)).toBe(normalizeEmoji(stored));
  });

  it.each(['\uFE0F', '❤❤', '♥'])('still denies %j', (stored) => {
    expect(authorizeReaction(SNAP, CIRCLE, reacted(stored), 'bob').status).toBe('deny');
  });

  it('sends nothing when the reaction has been removed', () => {
    expect(authorizeReaction(SNAP, CIRCLE, { circleId: 'c1', reactions: {} }, 'bob')).toEqual({
      status: 'skip',
      reason: 'no reaction',
    });
    expect(authorizeReaction(SNAP, CIRCLE, null, 'bob').status).toBe('skip');
  });

  // Only the caller's own key counts: bob cannot announce alice's reaction.
  it('ignores the other member’s reaction', () => {
    const doc = { circleId: 'c1', reactions: { alice: '🔥' } };
    expect(authorizeReaction(SNAP, CIRCLE, doc, 'bob').status).toBe('skip');
  });

  it.each([
    ['the sender reacting to their own photo', SNAP, CIRCLE, reacted('❤️'), 'alice'],
    ['a non-member', SNAP, CIRCLE, { circleId: 'c1', reactions: { eve: '❤️' } }, 'eve'],
    ['a missing snap', null, CIRCLE, reacted('❤️'), 'bob'],
    ['a missing circle', SNAP, null, reacted('❤️'), 'bob'],
    ['a sender who left the circle', SNAP, { memberIds: ['bob', 'carol'] }, reacted('❤️'), 'bob'],
    ['a reactions doc from another circle', SNAP, CIRCLE, { circleId: 'c2', reactions: { bob: '❤️' } }, 'bob'],
    ['an emoji outside the allowed set', SNAP, CIRCLE, reacted('click evil.example'), 'bob'],
    ['no caller', SNAP, CIRCLE, reacted('❤️'), ''],
  ])('denies %s', (_label, snap, circle, doc, caller) => {
    expect(authorizeReaction(snap, circle, doc, caller).status).toBe('deny');
  });
});

describe('authorizeNote', () => {
  const NOTE = { authorId: 'alice', recipientId: 'bob', circleId: 'c1', kind: 'secret', cancelled: false };

  it('notifies the recipient', () => {
    expect(authorizeNote(NOTE, CIRCLE, 'alice')).toEqual({ status: 'send', recipients: ['bob'] });
  });

  it.each([
    ['the recipient announcing it', NOTE, CIRCLE, 'bob'],
    ['a stranger', NOTE, CIRCLE, 'eve'],
    ['a missing note', null, CIRCLE, 'alice'],
    ['a missing circle', NOTE, null, 'alice'],
    ['an author no longer in the circle', NOTE, { memberIds: ['bob', 'carol'] }, 'alice'],
    ['a recipient outside the circle', { ...NOTE, recipientId: 'eve' }, CIRCLE, 'alice'],
    ['a self-addressed note', { ...NOTE, recipientId: 'alice' }, CIRCLE, 'alice'],
    ['an unknown kind', { ...NOTE, kind: 'poem' }, CIRCLE, 'alice'],
  ])('denies %s', (_label, note, circle, caller) => {
    expect(authorizeNote(note, circle, caller).status).toBe('deny');
  });

  it('skips a cancelled note', () => {
    expect(authorizeNote({ ...NOTE, cancelled: true }, CIRCLE, 'alice').status).toBe('skip');
  });

  it('skips a locked note that has already opened (the cron announces those)', () => {
    const past = new Date(Date.now() - 1000).toISOString();
    expect(authorizeNote({ ...NOTE, kind: 'locked', unlockAt: past }, CIRCLE, 'alice').status).toBe('skip');
    expect(authorizeNote({ ...NOTE, kind: 'locked', unlockAt: FUTURE }, CIRCLE, 'alice').status).toBe('send');
  });
});

describe('authorizeMemory', () => {
  const MEMORY = { authorId: 'alice', circleId: 'c1' };

  it('notifies the other member', () => {
    expect(authorizeMemory(MEMORY, CIRCLE, 'alice')).toEqual({ status: 'send', recipients: ['bob'] });
  });

  it.each([
    ['the other member announcing it', MEMORY, CIRCLE, 'bob'],
    ['a stranger', { authorId: 'eve', circleId: 'c1' }, CIRCLE, 'eve'],
    ['a missing memory', null, CIRCLE, 'alice'],
    ['a missing circle', MEMORY, null, 'alice'],
  ])('denies %s', (_label, memory, circle, caller) => {
    expect(authorizeMemory(memory, circle, caller).status).toBe('deny');
  });
});

describe('resolveEvent', () => {
  afterEach(() => vi.restoreAllMocks());

  const BASE = {
    'circles/c1': CIRCLE,
    'users/alice': { name: 'Monil', fcmTokens: ['t'] },
    'users/bob': { name: 'Bob' },
  };

  it('builds the reaction text from the reactions doc and the reactor’s profile', async () => {
    const { getDoc } = docs({
      ...BASE,
      'snaps/s1': { senderId: 'alice', circleId: 'c1', caption: 'ignored' },
      'snapReactions/s1': { circleId: 'c1', reactions: { bob: '🔥' } },
    });
    expect(await resolveEvent({ type: 'reaction', id: 's1' }, 'bob', getDoc)).toEqual({
      status: 'send',
      recipients: ['alice'],
      payload: { type: 'reaction', eventId: 's1', title: 'Bob reacted 🔥 to your photo', body: '' },
    });
  });

  // The core no-spoil guarantee: whatever the note holds, the push carries none of it,
  // and its body document is never even read.
  it.each([
    ['secret', '🔐 Monil left you a secret'],
    ['locked', '🔒 Something is waiting for you until'],
    ['romantic', '💌 Monil left you a note'],
  ])('never reads or leaks the body or label of a %s note', async (kind, expected) => {
    const { getDoc, reads } = docs({
      ...BASE,
      'loveNotes/n1': {
        authorId: 'alice',
        recipientId: 'bob',
        circleId: 'c1',
        kind,
        label: 'LABEL_SPOILER',
        unlockAt: kind === 'locked' ? FUTURE : null,
        cancelled: false,
      },
      'loveNoteBodies/n1': { text: 'BODY_SPOILER' },
    });

    const result = await resolveEvent({ type: 'note', id: 'n1' }, 'alice', getDoc);

    expect(result.status).toBe('send');
    expect(result.recipients).toEqual(['bob']);
    expect(result.payload.title.startsWith(expected)).toBe(true);
    const text = JSON.stringify(result);
    expect(text).not.toContain('BODY_SPOILER');
    expect(text).not.toContain('LABEL_SPOILER');
    expect(reads.some((path) => path.startsWith('loveNoteBodies/'))).toBe(false);
  });

  it('builds the memory text, with the quiz variant', async () => {
    const { getDoc } = docs({
      ...BASE,
      'memories/m1': { authorId: 'alice', circleId: 'c1', story: 'STORY', quiz: { question: 'Q?' } },
    });
    const result = await resolveEvent({ type: 'memory', id: 'm1' }, 'alice', getDoc);
    expect(result.payload.title).toBe('🧠 Monil added a memory quiz');
    expect(result.recipients).toEqual(['bob']);
    expect(JSON.stringify(result)).not.toContain('STORY');
  });

  it.each([
    ['reaction', 's1', 'alice'],
    ['note', 'n1', 'bob'],
    ['memory', 'm1', 'bob'],
  ])('denies a %s the caller does not own', async (type, id, caller) => {
    const { getDoc } = docs({
      ...BASE,
      'snaps/s1': { senderId: 'alice', circleId: 'c1' },
      'snapReactions/s1': { circleId: 'c1', reactions: { alice: '❤️' } },
      'loveNotes/n1': { authorId: 'alice', recipientId: 'bob', circleId: 'c1', kind: 'romantic', cancelled: false },
      'memories/m1': { authorId: 'alice', circleId: 'c1' },
    });
    expect((await resolveEvent({ type, id }, caller, getDoc)).status).toBe('deny');
  });

  it('does not read a circle through a path-escaping circleId', async () => {
    const { getDoc, reads } = docs({
      ...BASE,
      'memories/m1': { authorId: 'alice', circleId: '../users/bob' },
    });
    expect((await resolveEvent({ type: 'memory', id: 'm1' }, 'alice', getDoc)).status).toBe('deny');
    expect(reads).toEqual(['memories/m1']);
  });
});
