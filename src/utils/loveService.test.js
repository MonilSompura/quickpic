import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Query shape for the love-content reads.
 *
 * `fetchLoveNotes` and `fetchMemories` must ask the server for the newest 60 by
 * `createdAt`, rather than reading every document in the circle and trimming on
 * the client. Firestore is mocked so the constraints passed to `query` can be
 * inspected directly.
 */

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
  db: { __db: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  doc: vi.fn((_db, name, id) => ({ __ref: true, name, id })),
  where: vi.fn((field, op, value) => ({ __constraint: 'where', field, op, value })),
  orderBy: vi.fn((field, direction = 'asc') => ({ __constraint: 'orderBy', field, direction })),
  limit: vi.fn((n) => ({ __constraint: 'limit', n })),
  query: vi.fn((ref, ...constraints) => ({ __query: true, ref, constraints })),
  getDocs: vi.fn(async () => ({ docs: [] })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  getDocsFromCache: vi.fn(async () => {
    throw new Error('not cached');
  }),
  getDocFromCache: vi.fn(async () => {
    throw new Error('not cached');
  }),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  writeBatch: vi.fn(() => {
    const batch = {
      deletes: [],
      delete: vi.fn((ref) => batch.deletes.push(ref)),
      commit: vi.fn(async () => {}),
    };
    return batch;
  }),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
}));

const firestore = await import('firebase/firestore');
const firebaseModule = await import('../firebase');
const {
  CACHE_FRESH_MS,
  createLoveNote,
  createMemory,
  deleteLoveNote,
  fetchLoveNotes,
  fetchMemories,
  fetchMyLoveNotes,
  readCacheFirst,
} = await import('./loveService.js');

/** The constraints of the query passed to the most recent `getDocs` for `name`. */
function constraintsFor(name) {
  const call = firestore.getDocs.mock.calls.find(([q]) => q?.ref?.name === name);
  expect(call, `a getDocs call on ${name}`).toBeDefined();
  return call[0].constraints;
}

function expectOrderedAndLimited(constraints) {
  expect(constraints).toContainEqual({ __constraint: 'where', field: 'circleId', op: '==', value: 'C1' });
  expect(constraints).toContainEqual({ __constraint: 'orderBy', field: 'createdAt', direction: 'desc' });
  expect(constraints).toContainEqual({ __constraint: 'limit', n: 60 });
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.localStorage?.clear();
});

describe('Property 8 (M6): love queries are ordered and limited server-side', () => {
  it('fetchLoveNotes queries orderBy(createdAt, desc) and limit(60)', async () => {
    await fetchLoveNotes('C1', 'me');
    expectOrderedAndLimited(constraintsFor('loveNotes'));
  });

  it('fetchMemories queries orderBy(createdAt, desc) and limit(60)', async () => {
    await fetchMemories('C1');
    expectOrderedAndLimited(constraintsFor('memories'));
  });
});

describe('deleteLoveNote', () => {
  it('deletes the note and its body in one batch, and nothing else', async () => {
    await deleteLoveNote('n1');
    expect(firestore.writeBatch).toHaveBeenCalledTimes(1);
    const batch = firestore.writeBatch.mock.results[0].value;
    expect(batch.deletes).toEqual([
      { __ref: true, name: 'loveNoteBodies', id: 'n1' },
      { __ref: true, name: 'loveNotes', id: 'n1' },
    ]);
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.deleteDoc).not.toHaveBeenCalled();
  });

  it('rejects when the batch fails, so the caller can roll back', async () => {
    firestore.writeBatch.mockImplementationOnce(() => ({
      delete: vi.fn(),
      commit: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      }),
    }));
    await expect(deleteLoveNote('n1')).rejects.toThrow('denied');
  });

  it('needs a note id and a signed-in user', async () => {
    await expect(deleteLoveNote('')).rejects.toThrow('A noteId is required.');
    const saved = firebaseModule.auth.currentUser;
    firebaseModule.auth.currentUser = null;
    try {
      await expect(deleteLoveNote('n1')).rejects.toThrow(/signed in/);
    } finally {
      firebaseModule.auth.currentUser = saved;
    }
    expect(firestore.writeBatch).not.toHaveBeenCalled();
  });

  it('no longer offers a soft cancel', async () => {
    expect(await import('./loveService.js')).not.toHaveProperty('cancelLoveNote');
  });
});

describe('fetchMyLoveNotes: own notes only, ordered and limited server-side', () => {
  function noteDoc(id, data) {
    return { id, data: () => data };
  }

  it('queries circleId, authorId == uid, orderBy(createdAt, desc) and limit(60)', async () => {
    await fetchMyLoveNotes('C1', 'me');
    const constraints = constraintsFor('loveNotes');
    expectOrderedAndLimited(constraints);
    expect(constraints).toContainEqual({ __constraint: 'where', field: 'authorId', op: '==', value: 'me' });
  });

  it('attaches bodies for own notes, including locked ones, and reads no other body', async () => {
    const future = new Date(Date.now() + 86_400_000);
    firestore.getDocs.mockResolvedValueOnce({
      docs: [
        noteDoc('n2', { authorId: 'me', kind: 'locked', unlockAt: future, createdAt: new Date(2000) }),
        noteDoc('n1', { authorId: 'me', kind: 'romantic', createdAt: new Date(1000) }),
      ],
    });
    firestore.getDoc.mockImplementation(async (ref) => ({
      exists: () => true,
      data: () => ({ text: `body-${ref.id}` }),
    }));

    const notes = await fetchMyLoveNotes('C1', 'me');

    expect(notes.map((n) => [n.id, n.text])).toEqual([
      ['n2', 'body-n2'],
      ['n1', 'body-n1'],
    ]);
    const bodyIds = firestore.getDoc.mock.calls.map(([ref]) => ref.id).sort();
    expect(bodyIds).toEqual(['n1', 'n2']);
    firestore.getDoc.mockImplementation(async () => ({ exists: () => false, data: () => ({}) }));
  });

  it('returns [] without querying when the circle or author is missing', async () => {
    expect(await fetchMyLoveNotes('', 'me')).toEqual([]);
    expect(await fetchMyLoveNotes('C1', '')).toEqual([]);
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });
});

describe('cache-first loveService reads (2.13)', () => {
  const NOW = 10_000_000_000;
  const now = () => NOW;
  const Q = { __query: true, ref: { name: 'loveNotes' }, constraints: [] };
  const key = (queryKey, circleId = 'C1') => `snapit.loveRead.${circleId}.${queryKey}`;

  function snap(docs, fromCache = false) {
    return { docs, empty: docs.length === 0, metadata: { fromCache } };
  }
  const oneDoc = [{ id: 'x', data: () => ({}) }];

  const notCached = async () => {
    throw new Error('not cached');
  };

  afterEach(() => {
    firestore.getDocs.mockImplementation(async () => ({ docs: [] }));
    firestore.getDocsFromCache.mockImplementation(notCached);
    firestore.getDocFromCache.mockImplementation(notCached);
    firestore.getDoc.mockImplementation(async () => ({ exists: () => false, data: () => ({}) }));
  });

  it('fresh key + non-empty cache returns the cache and skips getDocs', async () => {
    localStorage.setItem(key('loveNotes'), String(NOW - CACHE_FRESH_MS + 1));
    const cached = snap(oneDoc, true);
    firestore.getDocsFromCache.mockResolvedValue(cached);

    const result = await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now);

    expect(result).toBe(cached);
    expect(firestore.getDocsFromCache).toHaveBeenCalledWith(Q);
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });

  it.each([
    ['stale', () => localStorage.setItem(key('loveNotes'), String(NOW - CACHE_FRESH_MS))],
    ['missing', () => {}],
    ['unparseable', () => localStorage.setItem(key('loveNotes'), 'garbage')],
  ])('%s key goes to the server even with a non-empty cache', async (_label, setup) => {
    setup();
    firestore.getDocsFromCache.mockResolvedValue(snap(oneDoc, true));
    const server = snap(oneDoc);
    firestore.getDocs.mockResolvedValue(server);

    expect(await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now)).toBe(server);
    expect(firestore.getDocsFromCache).not.toHaveBeenCalled();
    expect(firestore.getDocs).toHaveBeenCalledWith(Q);
  });

  it.each([
    ['empty', () => firestore.getDocsFromCache.mockResolvedValue(snap([], true))],
    ['rejecting', () => firestore.getDocsFromCache.mockImplementation(notCached)],
  ])('fresh key with an %s cache falls through to getDocs', async (_label, setup) => {
    localStorage.setItem(key('loveNotes'), String(NOW - 1));
    setup();
    const server = snap(oneDoc);
    firestore.getDocs.mockResolvedValue(server);

    expect(await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now)).toBe(server);
    expect(firestore.getDocsFromCache).toHaveBeenCalledTimes(1);
    expect(firestore.getDocs).toHaveBeenCalledWith(Q);
  });

  it('a server-sourced result writes the key with the current time', async () => {
    firestore.getDocs.mockResolvedValue(snap([]));
    await readCacheFirst(Q, 'C1', 'memories', 'msg', now);
    expect(localStorage.getItem(key('memories'))).toBe(String(NOW));
  });

  it('a cache-sourced getDocs result (offline) does not write the key', async () => {
    firestore.getDocs.mockResolvedValue(snap(oneDoc, true));
    await readCacheFirst(Q, 'C1', 'memories', 'msg', now);
    expect(localStorage.getItem(key('memories'))).toBeNull();
  });

  it('a getDocsFromCache hit does not refresh the key', async () => {
    const stamp = String(NOW - 1000);
    localStorage.setItem(key('loveNotes'), stamp);
    firestore.getDocsFromCache.mockResolvedValue(snap(oneDoc, true));
    await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now);
    expect(localStorage.getItem(key('loveNotes'))).toBe(stamp);
  });

  it('fetchMyLoveNotes and fetchLoveNotes use different keys', async () => {
    firestore.getDocs.mockResolvedValue(snap([]));

    await fetchMyLoveNotes('C1', 'me');
    expect(localStorage.getItem(key('loveNotes.author.me'))).not.toBeNull();
    expect(localStorage.getItem(key('loveNotes'))).toBeNull();

    // The author-scoped read must not make the circle-wide read fresh.
    firestore.getDocsFromCache.mockResolvedValue(snap(oneDoc, true));
    firestore.getDocs.mockClear();
    await fetchLoveNotes('C1', 'me');
    expect(firestore.getDocs).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(key('loveNotes'))).not.toBeNull();
  });

  it('fetchMemories uses the memories key', async () => {
    firestore.getDocs.mockResolvedValue(snap([]));
    await fetchMemories('C1');
    expect(localStorage.getItem(key('memories'))).not.toBeNull();
  });

  it('a body cache miss falls back to getDoc; a cache hit skips it', async () => {
    firestore.getDocs.mockResolvedValue(
      snap([
        { id: 'hit', data: () => ({ authorId: 'partner', kind: 'romantic', createdAt: new Date(2000) }) },
        { id: 'miss', data: () => ({ authorId: 'partner', kind: 'romantic', createdAt: new Date(1000) }) },
      ])
    );
    firestore.getDocFromCache.mockImplementation(async (ref) => {
      if (ref.id === 'hit') return { exists: () => true, data: () => ({ text: 'cached' }) };
      throw new Error('not cached');
    });
    firestore.getDoc.mockImplementation(async (ref) => ({
      exists: () => true,
      data: () => ({ text: `server-${ref.id}` }),
    }));

    const notes = await fetchLoveNotes('C1', 'me');

    expect(notes.map((n) => [n.id, n.text])).toEqual([
      ['hit', 'cached'],
      ['miss', 'server-miss'],
    ]);
    expect(firestore.getDoc.mock.calls.map(([ref]) => ref.id)).toEqual(['miss']);
  });

  it('invalidateLoveReads drops the clocks of one circle, or of every circle, and tells listeners', async () => {
    const { invalidateLoveReads, subscribeLoveReadsInvalidated } = await import('./loveService.js');
    const heard = [];
    const unsubscribe = subscribeLoveReadsInvalidated((circleId) => heard.push(circleId));
    localStorage.setItem(key('loveNotes'), String(NOW));
    localStorage.setItem(key('memories'), String(NOW));
    localStorage.setItem(key('loveNotes', 'C2'), String(NOW));
    localStorage.setItem('snapit.surprise.seen.me.C1', '[]');

    invalidateLoveReads('C1');
    expect(localStorage.getItem(key('loveNotes'))).toBeNull();
    expect(localStorage.getItem(key('memories'))).toBeNull();
    expect(localStorage.getItem(key('loveNotes', 'C2'))).toBe(String(NOW));

    invalidateLoveReads();
    expect(localStorage.getItem(key('loveNotes', 'C2'))).toBeNull();
    expect(localStorage.getItem('snapit.surprise.seen.me.C1')).toBe('[]');
    unsubscribe();
    expect(heard).toEqual(['C1', undefined]);
  });

  it('a fresh key no longer answers from cache once invalidated', async () => {
    const { invalidateLoveReads } = await import('./loveService.js');
    localStorage.setItem(key('loveNotes'), String(NOW - 1));
    firestore.getDocsFromCache.mockResolvedValue(snap(oneDoc, true));
    const server = snap(oneDoc);
    firestore.getDocs.mockResolvedValue(server);

    invalidateLoveReads('C1');
    expect(await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now)).toBe(server);
    expect(firestore.getDocsFromCache).not.toHaveBeenCalled();
  });

  it('a server read in flight across an invalidation does not mark the query fresh', async () => {
    const { invalidateLoveReads } = await import('./loveService.js');
    let answer;
    firestore.getDocs.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(snap(oneDoc));
        })
    );
    const read = readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now);
    await Promise.resolve();
    invalidateLoveReads('C1');
    answer();
    await read;
    expect(localStorage.getItem(key('loveNotes'))).toBeNull();
  });

  it('a love push drops that circle\'s clocks; a snap push does not', async () => {
    const { invalidateLoveReadsForPush } = await import('./loveFreshness.js');
    for (const type of ['note', 'memory', 'reaction', 'unlock']) {
      localStorage.setItem(key('loveNotes'), String(NOW));
      expect(invalidateLoveReadsForPush({ type, circleId: 'C1' })).toBe(true);
      expect(localStorage.getItem(key('loveNotes'))).toBeNull();
    }
    localStorage.setItem(key('loveNotes'), String(NOW));
    expect(invalidateLoveReadsForPush({ type: 'snap' })).toBe(false);
    expect(invalidateLoveReadsForPush({})).toBe(false);
    expect(localStorage.getItem(key('loveNotes'))).toBe(String(NOW));
    // No circle in the payload: every circle.
    expect(invalidateLoveReadsForPush({ type: 'note' })).toBe(true);
    expect(localStorage.getItem(key('loveNotes'))).toBeNull();
  });

  it('a return after more than 30 seconds hidden drops the clocks; a shorter one does not', async () => {
    let state = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      firestore.getDocs.mockResolvedValue(snap([]));
      await readCacheFirst(Q, 'C1', 'loveNotes', 'msg', now); // installs the watch
      const cycle = (ms) => {
        state = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        vi.setSystemTime(new Date(Date.now() + ms));
        state = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
      };
      cycle(10_000);
      expect(localStorage.getItem(key('loveNotes'))).toBe(String(NOW));
      cycle(31_000);
      expect(localStorage.getItem(key('loveNotes'))).toBeNull();
    } finally {
      vi.useRealTimers();
      delete document.visibilityState;
    }
  });

  it("never requests a still-locked partner note's body from cache or server", async () => {
    const future = new Date(Date.now() + 86_400_000);
    firestore.getDocs.mockResolvedValue(
      snap([
        {
          id: 'locked',
          data: () => ({ authorId: 'partner', kind: 'locked', unlockAt: future, createdAt: new Date(1000) }),
        },
      ])
    );

    const notes = await fetchLoveNotes('C1', 'me');

    expect(notes[0].text).toBeUndefined();
    const requested = [...firestore.getDocFromCache.mock.calls, ...firestore.getDoc.mock.calls].map(
      ([ref]) => ref.id
    );
    expect(requested).not.toContain('locked');
  });
});

describe('date-picker values (YYYY-MM-DD) are read as local days', () => {
  /** Local `YYYY-MM-DD` for today plus `days`. */
  function day(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /** The latest write carrying `field` (a note also writes a separate body doc). */
  function written(field) {
    return firestore.setDoc.mock.calls.findLast(([, data]) => field in data)[1];
  }

  const LOCKED = { circleId: 'C1', recipientId: 'partner', kind: 'locked', text: 'hi', label: '' };

  it('createLoveNote stores a picked day as local midnight', async () => {
    await createLoveNote({ ...LOCKED, unlockAt: '2030-06-14' });
    expect(written('unlockAt').unlockAt).toEqual(new Date(2030, 5, 14));
  });

  it('createLoveNote accepts tomorrow (the input min) and rejects today', async () => {
    await expect(createLoveNote({ ...LOCKED, unlockAt: day(1) })).resolves.toHaveProperty('id');
    await expect(createLoveNote({ ...LOCKED, unlockAt: day(0) })).rejects.toThrow(
      'Pick a date in the future.'
    );
  });

  it('createLoveNote writes the picked day as unlockDay on a locked note only', async () => {
    await createLoveNote({ ...LOCKED, unlockAt: '2030-06-14' });
    expect(written('unlockAt')).toMatchObject({ unlockDay: '2030-06-14' });
    await createLoveNote({ ...LOCKED, kind: 'romantic', unlockAt: '2030-06-14' });
    const romantic = written('unlockAt');
    expect(romantic.kind).toBe('romantic');
    expect(romantic).not.toHaveProperty('unlockDay');
  });

  it('createLoveNote rejects an empty or impossible day', async () => {
    await expect(createLoveNote({ ...LOCKED, unlockAt: '' })).rejects.toThrow(
      'Choose when this should unlock.'
    );
    await expect(createLoveNote({ ...LOCKED, unlockAt: '2030-02-31' })).rejects.toThrow(
      'Choose when this should unlock.'
    );
  });

  it('createMemory stores a picked day as local midnight, and no day as null', async () => {
    await createMemory({ circleId: 'C1', story: 'us', happenedAt: '2023-02-14' });
    expect(written('happenedAt').happenedAt).toEqual(new Date(2023, 1, 14));
    await createMemory({ circleId: 'C1', story: 'us', happenedAt: null });
    expect(written('happenedAt').happenedAt).toBeNull();
  });
});
