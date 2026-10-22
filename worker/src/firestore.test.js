import { describe, it, expect, vi } from 'vitest';
import {
  decodeValue,
  decodeFields,
  decodeQueryResponse,
  updateFieldsIfUnchanged,
} from './firestore.js';

/**
 * Firestore's REST representation tags every value with its type
 * (`{ stringValue: 'x' }`), so these helpers exist to get back to plain JavaScript.
 *
 * Worth testing directly because `memberIds` — an array of strings — flows through
 * `decodeValue` on its way into the authorisation check. If array decoding returned
 * something unexpected, `memberIds.includes(uid)` would quietly become false for
 * everyone, or worse, throw and take the whole request with it.
 */
describe('decodeValue', () => {
  it.each([
    ['a string', { stringValue: 'hello' }, 'hello'],
    ['an empty string', { stringValue: '' }, ''],
    ['a boolean', { booleanValue: true }, true],
    ['an integer, which REST sends as a string', { integerValue: '42' }, 42],
    ['a double', { doubleValue: 1.5 }, 1.5],
    ['a timestamp, left as ISO text', { timestampValue: '2024-01-01T00:00:00Z' }, '2024-01-01T00:00:00Z'],
    ['null', { nullValue: null }, null],
  ])('decodes %s', (_label, input, expected) => {
    expect(decodeValue(input)).toEqual(expected);
  });

  it('decodes an array of strings, as memberIds and fcmTokens arrive', () => {
    expect(
      decodeValue({ arrayValue: { values: [{ stringValue: 'alice' }, { stringValue: 'bob' }] } })
    ).toEqual(['alice', 'bob']);
  });

  // Firestore omits `values` entirely for an empty array rather than sending `[]`.
  it('decodes an empty array that arrived with no values key', () => {
    expect(decodeValue({ arrayValue: {} })).toEqual([]);
  });

  it('decodes a nested map', () => {
    expect(
      decodeValue({ mapValue: { fields: { reactions: { stringValue: '❤️' } } } })
    ).toEqual({ reactions: '❤️' });
  });

  // Returning undefined rather than guessing: a wrong guess inside an authorisation
  // check would be worse than an obvious absence.
  it.each([
    ['an unknown type', { geoPointValue: { latitude: 1, longitude: 2 } }],
    ['null', null],
    ['a non-object', 'raw'],
  ])('returns undefined for %s', (_label, input) => {
    expect(decodeValue(input)).toBeUndefined();
  });
});

describe('decodeFields', () => {
  it('decodes a whole document', () => {
    expect(
      decodeFields({
        senderId: { stringValue: 'alice' },
        circleId: { stringValue: 'c1' },
        memberIds: { arrayValue: { values: [{ stringValue: 'alice' }, { stringValue: 'bob' }] } },
      })
    ).toEqual({ senderId: 'alice', circleId: 'c1', memberIds: ['alice', 'bob'] });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a non-object', 'raw'],
  ])('returns an empty object for %s', (_label, input) => {
    expect(decodeFields(input)).toEqual({});
  });
});

describe('decodeQueryResponse', () => {
  it('returns id, updateTime and decoded data, dropping the read-time marker', () => {
    expect(
      decodeQueryResponse([
        {
          document: {
            name: 'projects/p/databases/(default)/documents/loveNotes/n1',
            updateTime: '2026-01-01T00:00:00.123456Z',
            fields: { kind: { stringValue: 'locked' } },
          },
        },
        { readTime: '2026-01-01T00:00:01Z' },
      ])
    ).toEqual([{ id: 'n1', updateTime: '2026-01-01T00:00:00.123456Z', data: { kind: 'locked' } }]);
  });

  it.each([null, {}, 'raw'])('returns [] for %j', (body) => {
    expect(decodeQueryResponse(body)).toEqual([]);
  });
});

describe('updateFieldsIfUnchanged', () => {
  const ctx = (fetchImpl) => ({ projectId: 'p', accessToken: 'a', fetchImpl });

  it('writes only the named fields, preconditioned on the read updateTime', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    const fields = { unlockNotifiedAt: { timestampValue: '2026-01-01T00:00:00Z' } };

    await expect(updateFieldsIfUnchanged(ctx(fetchImpl), 'loveNotes/n1', fields, 'ut1')).resolves.toBe(true);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toMatch(/documents:commit$/);
    expect(JSON.parse(init.body).writes).toEqual([
      {
        update: { name: 'projects/p/databases/(default)/documents/loveNotes/n1', fields },
        updateMask: { fieldPaths: ['unlockNotifiedAt'] },
        currentDocument: { updateTime: 'ut1' },
      },
    ]);
  });

  it('reports a lost race (failed precondition) as false', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 400 });
    await expect(updateFieldsIfUnchanged(ctx(fetchImpl), 'loveNotes/n1', {}, 'ut1')).resolves.toBe(false);
  });

  it('never recreates a deleted note: requires it to exist, and reports NOT_FOUND as false', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    await expect(updateFieldsIfUnchanged(ctx(fetchImpl), 'loveNotes/gone', {}, '')).resolves.toBe(false);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).writes[0].currentDocument).toEqual({ exists: true });
  });
});
