import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
  db: { __db: true },
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  doc: vi.fn((first, name, id) =>
    first && first.__collection
      ? { __ref: true, name: first.name, id: 'auto-id' }
      : { __ref: true, name, id }
  ),
  where: vi.fn((field, op, value) => ({ __constraint: 'where', field, op, value })),
  orderBy: vi.fn((field, direction = 'asc') => ({ __constraint: 'orderBy', field, direction })),
  limit: vi.fn((n) => ({ __constraint: 'limit', n })),
  query: vi.fn((ref, ...constraints) => ({ __query: true, ref, constraints })),
  getDocs: vi.fn(async () => ({ docs: [], metadata: { fromCache: false } })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}), metadata: { fromCache: false } })),
  getDocsFromCache: vi.fn(async () => {
    throw new Error('not cached');
  }),
  getDocFromCache: vi.fn(async () => {
    throw new Error('not cached');
  }),
  setDoc: vi.fn(async () => {}),
  updateDoc: vi.fn(async () => {}),
  deleteDoc: vi.fn(async () => {}),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
}));

const firestore = await import('firebase/firestore');
const firebase = await import('../firebase');
const service = await import('./sweetMessageService.js');
const {
  MAX_SWEET_MESSAGE_LENGTH,
  createSweetMessage,
  deleteSweetMessage,
  fetchMySweetMessages,
  fetchSweetMessageSettings,
  fetchSweetMessagesForMe,
  normalizeHiddenIds,
  saveHiddenBuiltinIds,
  updateSweetMessage,
  validateSweetMessage,
} = service;

beforeEach(() => {
  vi.clearAllMocks();
  firebase.auth.currentUser = { uid: 'me' };
  globalThis.localStorage?.clear();
});

describe('validateSweetMessage', () => {
  it('trims and accepts both categories', () => {
    expect(validateSweetMessage({ category: 'cute', text: '  hi  you ' })).toEqual({
      category: 'cute',
      text: 'hi you',
    });
    expect(validateSweetMessage({ category: 'motivational', text: 'go' }).category).toBe(
      'motivational'
    );
  });

  it.each([['other'], [''], [undefined]])('rejects category %s', (category) => {
    expect(() => validateSweetMessage({ category, text: 'hi' })).toThrow(/category/i);
  });

  it('rejects blank text', () => {
    expect(() => validateSweetMessage({ category: 'cute', text: '   ' })).toThrow(/write something/i);
    expect(() => validateSweetMessage({ category: 'cute', text: null })).toThrow();
  });

  it('accepts exactly the cap and rejects one over', () => {
    const max = 'a'.repeat(MAX_SWEET_MESSAGE_LENGTH);
    expect(validateSweetMessage({ category: 'cute', text: max }).text).toBe(max);
    expect(() => validateSweetMessage({ category: 'cute', text: `${max}a` })).toThrow(/120/);
  });
});

describe('sweet message reads', () => {
  const constraintsOf = () => firestore.getDocs.mock.calls[0][0].constraints;

  it('lists mine by circle and author, newest first, limited', async () => {
    firestore.getDocs.mockResolvedValueOnce({
      docs: [{ id: 'm1', data: () => ({ text: 'hi', authorId: 'me' }) }],
      metadata: { fromCache: false },
    });
    const lines = await fetchMySweetMessages('C1', 'me');
    expect(lines).toEqual([{ id: 'm1', text: 'hi', authorId: 'me' }]);
    expect(firestore.getDocs.mock.calls[0][0].ref.name).toBe('sweetMessages');
    expect(constraintsOf()).toEqual(
      expect.arrayContaining([
        { __constraint: 'where', field: 'circleId', op: '==', value: 'C1' },
        { __constraint: 'where', field: 'authorId', op: '==', value: 'me' },
        { __constraint: 'orderBy', field: 'createdAt', direction: 'desc' },
        expect.objectContaining({ __constraint: 'limit' }),
      ])
    );
  });

  it('lists for-me by circle and recipient', async () => {
    await fetchSweetMessagesForMe('C1', 'me');
    expect(constraintsOf()).toEqual(
      expect.arrayContaining([
        { __constraint: 'where', field: 'circleId', op: '==', value: 'C1' },
        { __constraint: 'where', field: 'recipientId', op: '==', value: 'me' },
      ])
    );
  });

  it('reads nothing when signed out or without a circle', async () => {
    firebase.auth.currentUser = null;
    expect(await fetchMySweetMessages('C1', 'me')).toEqual([]);
    firebase.auth.currentUser = { uid: 'me' };
    expect(await fetchSweetMessagesForMe('', 'me')).toEqual([]);
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });

  it('serves a fresh repeat read from the cache', async () => {
    await fetchSweetMessagesForMe('C1', 'me');
    firestore.getDocsFromCache.mockResolvedValueOnce({
      empty: false,
      docs: [{ id: 'x', data: () => ({}) }],
    });
    expect(await fetchSweetMessagesForMe('C1', 'me')).toEqual([{ id: 'x' }]);
    expect(firestore.getDocs).toHaveBeenCalledTimes(1);
  });
});

describe('sweet message writes', () => {
  it('creates with exactly the allowed fields and the caller as author', async () => {
    const saved = await createSweetMessage({
      circleId: 'C1',
      recipientId: 'partner',
      category: 'cute',
      text: '  hello  ',
    });
    expect(saved).toMatchObject({ id: 'auto-id', text: 'hello', authorId: 'me' });
    const [ref, data] = firestore.setDoc.mock.calls[0];
    expect(ref.name).toBe('sweetMessages');
    expect(Object.keys(data).sort()).toEqual(
      ['authorId', 'category', 'circleId', 'createdAt', 'recipientId', 'text', 'updatedAt'].sort()
    );
    expect(data).toMatchObject({
      circleId: 'C1',
      authorId: 'me',
      recipientId: 'partner',
      category: 'cute',
      text: 'hello',
    });
  });

  it.each([
    [{ circleId: '', recipientId: 'p', category: 'cute', text: 'x' }, /circleId/],
    [{ circleId: 'C1', recipientId: '', category: 'cute', text: 'x' }, /partner/i],
    [{ circleId: 'C1', recipientId: 'me', category: 'cute', text: 'x' }, /partner/i],
    [{ circleId: 'C1', recipientId: 'p', category: 'sad', text: 'x' }, /category/i],
    [{ circleId: 'C1', recipientId: 'p', category: 'cute', text: ' ' }, /write/i],
  ])('rejects an invalid create %#', async (input, message) => {
    await expect(createSweetMessage(input)).rejects.toThrow(message);
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('requires a signed-in user', async () => {
    firebase.auth.currentUser = null;
    await expect(
      createSweetMessage({ circleId: 'C1', recipientId: 'p', category: 'cute', text: 'x' })
    ).rejects.toThrow(/signed in/);
  });

  it('updates only text, category and updatedAt', async () => {
    await updateSweetMessage('m1', { category: 'motivational', text: ' go on ' });
    const [ref, data] = firestore.updateDoc.mock.calls[0];
    expect(ref).toMatchObject({ name: 'sweetMessages', id: 'm1' });
    expect(Object.keys(data).sort()).toEqual(['category', 'text', 'updatedAt']);
    expect(data.text).toBe('go on');
  });

  it('validates updates and deletes', async () => {
    await expect(updateSweetMessage('m1', { category: 'cute', text: '' })).rejects.toThrow();
    await expect(updateSweetMessage('', { category: 'cute', text: 'x' })).rejects.toThrow(/id/);
    await expect(deleteSweetMessage('')).rejects.toThrow(/id/);
    await deleteSweetMessage('m1');
    expect(firestore.deleteDoc.mock.calls[0][0]).toMatchObject({ name: 'sweetMessages', id: 'm1' });
  });
});

describe('hidden built-in settings', () => {
  it('normalizes: de-duplicates and accepts built-in ids', () => {
    expect(normalizeHiddenIds(['cute-01', 'cute-01', 'motivational-123'], 10)).toEqual([
      'cute-01',
      'motivational-123',
    ]);
  });

  it.each([['custom-abc'], ['cute-1'], ['cute-12345'], ['Cute-01'], [7]])(
    'rejects id %s',
    (id) => {
      expect(() => normalizeHiddenIds([id], 10)).toThrow(/built-in/);
    }
  );

  it('caps the list at the built-in count', () => {
    expect(() => normalizeHiddenIds(['cute-01', 'cute-02'], 1)).toThrow(/more lines/);
    expect(normalizeHiddenIds(['cute-01'], 1)).toEqual(['cute-01']);
  });

  it('accepts hiding every real built-in line, within the rules cap and id format', async () => {
    const { readFileSync } = await import('node:fs');
    const { loadSweetMessages } = await import('./sweetMessages.js');
    const pool = await loadSweetMessages();
    const ids = pool.map((line) => line.id);

    expect(normalizeHiddenIds(ids, pool.length)).toHaveLength(pool.length);
    await saveHiddenBuiltinIds('C1', ids, pool.length);
    expect(firestore.setDoc.mock.calls.at(-1)[1].hiddenBuiltinIds).toHaveLength(pool.length);

    // Mirror `isValidHiddenBuiltinIds` in firestore.rules.
    const rules = readFileSync(`${process.cwd()}/firestore.rules`, 'utf8');
    const body = rules.slice(rules.indexOf('function isValidHiddenBuiltinIds'));
    const cap = Number(/ids\.size\(\) <= (\d+)/.exec(body)[1]);
    const pattern = new RegExp(/\.matches\('([^']+)'\)/.exec(body)[1]);
    expect(ids.length).toBeLessThanOrEqual(cap);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.join(',').split(',')).toHaveLength(ids.length);
    expect(pattern.test(ids.join(','))).toBe(true);
  });

  it('saves the whole list to the circle settings doc', async () => {
    await saveHiddenBuiltinIds('C1', ['cute-02'], 5);
    const [ref, data] = firestore.setDoc.mock.calls[0];
    expect(ref).toMatchObject({ name: 'sweetMessageSettings', id: 'C1' });
    expect(data).toEqual({ hiddenBuiltinIds: ['cute-02'] });
  });

  it('reads a missing doc as an empty list and drops malformed ids', async () => {
    expect(await fetchSweetMessageSettings('C1')).toEqual({ hiddenBuiltinIds: [] });
    firestore.getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ hiddenBuiltinIds: ['cute-03', 'bad', 4] }),
      metadata: { fromCache: false },
    });
    globalThis.localStorage?.clear();
    expect(await fetchSweetMessageSettings('C1')).toEqual({ hiddenBuiltinIds: ['cute-03'] });
  });
});
