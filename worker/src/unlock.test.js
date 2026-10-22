import { describe, it, expect, vi } from 'vitest';
import {
  dueLockedNotesQuery,
  selectDueLockedNotes,
  runUnlockSweep,
  UNLOCK_LOOKBACK_MS,
} from './unlock.js';
import { UNLOCK_TITLE } from './events.js';

/**
 * The scheduled unlock sweep. What matters: only due, uncancelled, not-yet-announced
 * locked notes are picked; each is announced at most once even across overlapping
 * runs; and nothing from the note's words or label reaches the push.
 */

const NOW = Date.parse('2026-03-01T12:00:00.000Z');
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

function note(id, data = {}, updateTime = `ut-${id}`) {
  return {
    id,
    updateTime,
    data: {
      kind: 'locked',
      cancelled: false,
      unlockAt: iso(-60_000),
      circleId: 'c1',
      authorId: 'alice',
      recipientId: 'bob',
      label: 'LABEL_SPOILER',
      ...data,
    },
  };
}

describe('dueLockedNotesQuery', () => {
  it('selects locked, uncancelled notes that unlocked inside the window, oldest first', () => {
    const q = dueLockedNotesQuery(NOW);
    expect(q.from).toEqual([{ collectionId: 'loveNotes' }]);
    expect(q.where.compositeFilter.op).toBe('AND');
    expect(q.where.compositeFilter.filters.map((f) => f.fieldFilter)).toEqual([
      { field: { fieldPath: 'kind' }, op: 'EQUAL', value: { stringValue: 'locked' } },
      { field: { fieldPath: 'cancelled' }, op: 'EQUAL', value: { booleanValue: false } },
      {
        field: { fieldPath: 'unlockAt' },
        op: 'GREATER_THAN',
        value: { timestampValue: new Date(NOW - UNLOCK_LOOKBACK_MS).toISOString() },
      },
      { field: { fieldPath: 'unlockAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: iso(0) } },
    ]);
    expect(q.orderBy).toEqual([{ field: { fieldPath: 'unlockAt' }, direction: 'ASCENDING' }]);
  });
});

describe('selectDueLockedNotes', () => {
  it('keeps a due, uncancelled, unannounced locked note', () => {
    expect(selectDueLockedNotes([note('n1')], NOW).map((n) => n.id)).toEqual(['n1']);
  });

  it('includes a note unlocking exactly now', () => {
    expect(selectDueLockedNotes([note('n1', { unlockAt: iso(0) })], NOW)).toHaveLength(1);
  });

  it.each([
    ['not yet due', { unlockAt: iso(60_000) }],
    ['cancelled', { cancelled: true }],
    ['already announced', { unlockNotifiedAt: iso(-1000) }],
    ['not a locked note', { kind: 'secret' }],
    ['older than the window', { unlockAt: iso(-UNLOCK_LOOKBACK_MS - 1) }],
    ['missing its unlock date', { unlockAt: null }],
    ['missing a recipient', { recipientId: '' }],
  ])('drops a note that is %s', (_label, data) => {
    expect(selectDueLockedNotes([note('n1', data)], NOW)).toEqual([]);
  });

  it('drops an id that could escape a document path', () => {
    expect(selectDueLockedNotes([note('../x')], NOW)).toEqual([]);
  });
});

/** In-memory io that behaves like Firestore preconditions: a claim wins once. */
function fakeIo(notes, { circle = { memberIds: ['alice', 'bob'] } } = {}) {
  const store = new Map(notes.map((n) => [n.id, structuredClone(n)]));
  const reads = [];
  const io = {
    runQuery: vi.fn(async () => [...store.values()].map((n) => structuredClone(n))),
    getDocument: vi.fn(async (_ctx, path) => {
      reads.push(path);
      return path === 'circles/c1' ? circle : null;
    }),
    updateFieldsIfUnchanged: vi.fn(async (_ctx, path, fields, updateTime) => {
      const id = path.split('/')[1];
      const current = store.get(id);
      if (!current || current.updateTime !== updateTime) return false;
      current.data.unlockNotifiedAt = fields.unlockNotifiedAt.timestampValue;
      current.updateTime = `${updateTime}+`;
      return true;
    }),
    deliver: vi.fn(async () => ({ sent: 1, failed: 0, pruned: 0, errors: [] })),
  };
  return { io, store, reads };
}

describe('runUnlockSweep', () => {
  const ctx = { projectId: 'p', accessToken: 'a' };

  it('claims, then sends the fixed unlock text to the recipient only', async () => {
    const { io, store } = fakeIo([note('n1')]);

    const result = await runUnlockSweep(ctx, NOW, io);

    expect(result).toEqual({ due: 1, claimed: 1, sent: 1 });
    expect(io.updateFieldsIfUnchanged).toHaveBeenCalledWith(
      ctx,
      'loveNotes/n1',
      { unlockNotifiedAt: { timestampValue: iso(0) } },
      'ut-n1'
    );
    expect(io.deliver).toHaveBeenCalledWith(ctx, ['bob'], {
      type: 'unlock',
      eventId: 'n1',
      title: UNLOCK_TITLE,
      body: '',
    });
    // Claim strictly before send.
    expect(io.updateFieldsIfUnchanged.mock.invocationCallOrder[0]).toBeLessThan(
      io.deliver.mock.invocationCallOrder[0]
    );
    expect(store.get('n1').data.unlockNotifiedAt).toBe(iso(0));
  });

  it('sends once: a second run finds the note already announced', async () => {
    const { io } = fakeIo([note('n1')]);
    await runUnlockSweep(ctx, NOW, io);
    const second = await runUnlockSweep(ctx, NOW + 15 * 60_000, io);
    expect(second).toEqual({ due: 0, claimed: 0, sent: 0 });
    expect(io.deliver).toHaveBeenCalledTimes(1);
  });

  it('sends once when two runs overlap on the same query result', async () => {
    const { io } = fakeIo([note('n1')]);
    const snapshot = await io.runQuery();
    io.runQuery.mockResolvedValue(snapshot);

    await Promise.all([runUnlockSweep(ctx, NOW, io), runUnlockSweep(ctx, NOW, io)]);

    expect(io.deliver).toHaveBeenCalledTimes(1);
  });

  it('skips cancelled and not-yet-due notes without claiming them', async () => {
    const { io } = fakeIo([note('c', { cancelled: true }), note('f', { unlockAt: iso(60_000) })]);
    expect(await runUnlockSweep(ctx, NOW, io)).toEqual({ due: 0, claimed: 0, sent: 0 });
    expect(io.updateFieldsIfUnchanged).not.toHaveBeenCalled();
    expect(io.deliver).not.toHaveBeenCalled();
  });

  it('does not send when the recipient has left the circle', async () => {
    const { io } = fakeIo([note('n1')], { circle: { memberIds: ['alice', 'carol'] } });
    expect(await runUnlockSweep(ctx, NOW, io)).toEqual({ due: 1, claimed: 1, sent: 0 });
    expect(io.deliver).not.toHaveBeenCalled();
  });

  it('never reads the body and never puts the label in the push', async () => {
    const { io, reads } = fakeIo([note('n1')]);
    await runUnlockSweep(ctx, NOW, io);
    expect(reads.some((path) => path.startsWith('loveNoteBodies/'))).toBe(false);
    expect(JSON.stringify(io.deliver.mock.calls)).not.toContain('LABEL_SPOILER');
  });

  it('skips a note deleted after the query, without sending, and carries on', async () => {
    const { io, store } = fakeIo([note('gone'), note('n2')]);
    const snapshot = await io.runQuery();
    io.runQuery.mockResolvedValue(snapshot);
    // The author deletes it between the query and the claim.
    store.delete('gone');

    expect(await runUnlockSweep(ctx, NOW, io)).toEqual({ due: 2, claimed: 1, sent: 1 });
    expect(io.deliver).toHaveBeenCalledTimes(1);
    expect(io.deliver.mock.calls[0][2].eventId).toBe('n2');
    expect(store.has('gone')).toBe(false);
  });

  it('keeps going after one note fails', async () => {
    const { io } = fakeIo([note('n1'), note('n2')]);
    io.deliver.mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runUnlockSweep(ctx, NOW, io)).toEqual({ due: 2, claimed: 2, sent: 1 });
    console.error.mockRestore();
  });
});
