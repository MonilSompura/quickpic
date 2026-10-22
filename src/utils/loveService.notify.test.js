import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `createLoveNote` and `createMemory` ask the relay to push to the partner, only
 * after their writes succeed, with only the new document's id.
 */

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
  db: { __db: true },
}));

vi.mock('./notifyPartner', () => ({ notifyEvent: vi.fn(async () => ({ notified: true })) }));

let nextId = 0;
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ __collection: true, name })),
  doc: vi.fn((_db, name, id) => ({ __ref: true, name, id: id ?? `auto-${++nextId}` })),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  query: vi.fn(),
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  getDocsFromCache: vi.fn(),
  getDocFromCache: vi.fn(),
  setDoc: vi.fn(async () => {}),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(async () => {}),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
}));

const firestore = await import('firebase/firestore');
const { notifyEvent } = await import('./notifyPartner');
const { createLoveNote, createMemory } = await import('./loveService.js');

const FUTURE = new Date(Date.now() + 7 * 86_400_000);

beforeEach(() => {
  vi.clearAllMocks();
  firestore.setDoc.mockImplementation(async () => {});
});

describe('createLoveNote notifies the recipient', () => {
  it.each(['romantic', 'secret', 'locked'])('after a %s note is saved', async (kind) => {
    const { id } = await createLoveNote({
      circleId: 'C1',
      recipientId: 'partner',
      kind,
      text: 'words',
      label: 'label',
      unlockAt: kind === 'locked' ? FUTURE : null,
    });

    expect(notifyEvent).toHaveBeenCalledTimes(1);
    expect(notifyEvent).toHaveBeenCalledWith('note', id);
    // Called after both documents were written.
    expect(firestore.setDoc).toHaveBeenCalledTimes(2);
    expect(notifyEvent.mock.invocationCallOrder[0]).toBeGreaterThan(
      firestore.setDoc.mock.invocationCallOrder[1]
    );
  });

  it('does not notify when the body write fails', async () => {
    firestore.setDoc
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        throw new Error('denied');
      });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      createLoveNote({ circleId: 'C1', recipientId: 'partner', kind: 'secret', text: 'x' })
    ).rejects.toThrow('denied');
    expect(notifyEvent).not.toHaveBeenCalled();
  });

  it('still resolves when the notify call reports failure', async () => {
    notifyEvent.mockResolvedValueOnce({ notified: false, reason: 'unreachable' });
    await expect(
      createLoveNote({ circleId: 'C1', recipientId: 'partner', kind: 'romantic', text: 'x' })
    ).resolves.toEqual({ id: expect.any(String) });
  });
});

describe('createMemory notifies the partner', () => {
  it('after the memory is saved', async () => {
    const { id } = await createMemory({ circleId: 'C1', story: 'our story' });
    expect(notifyEvent).toHaveBeenCalledWith('memory', id);
    expect(notifyEvent.mock.invocationCallOrder[0]).toBeGreaterThan(
      firestore.setDoc.mock.invocationCallOrder[0]
    );
  });

  it('does not notify when the write fails', async () => {
    firestore.setDoc.mockImplementationOnce(async () => {
      throw new Error('denied');
    });
    await expect(createMemory({ circleId: 'C1', story: 'x' })).rejects.toThrow('denied');
    expect(notifyEvent).not.toHaveBeenCalled();
  });
});
