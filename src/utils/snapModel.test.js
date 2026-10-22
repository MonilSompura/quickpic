import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  normalizeSnap,
  toFirestoreSnap,
  fromFirestoreSnap,
  VALID_FILTER_STYLES,
} from './snapModel.js';

/**
 * Property-based tests for the Snap_Model.
 *
 * Feature: snapit-optimization, Property 1: Snap normalization is total
 * Validates: Requirements 3.2, 3.3
 */

/** The canonical `Snap` fields and their single declared type: string. */
const SNAP_STRING_FIELDS = [
  'id',
  'circleId',
  'senderId',
  'senderName',
  'imageUrl',
  'caption',
  'filterStyle',
  'createdAt',
];

/**
 * Generates values of every JavaScript flavor a Firestore field might hold:
 * strings, numbers, booleans, null, undefined, objects, and arrays. Used to
 * populate document fields with correctly- and wrongly-typed values alike.
 */
const anyValue = () =>
  fc.oneof(
    fc.string(),
    fc.integer(),
    fc.double(),
    fc.boolean(),
    fc.constant(null),
    fc.constant(undefined),
    fc.object(),
    fc.array(fc.anything()),
  );

/**
 * Generates arbitrary "document data" inputs: not just well-formed objects but
 * also the non-object values (`null`, `undefined`, primitives, arrays) that a
 * total normalizer must survive.
 */
const arbitraryData = () =>
  fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.string(),
    fc.integer(),
    fc.boolean(),
    fc.array(fc.anything()),
    // Objects with an arbitrary subset of Snap-ish keys, each wrongly/rightly typed.
    fc.record(
      {
        id: anyValue(),
        circleId: anyValue(),
        senderId: anyValue(),
        senderName: anyValue(),
        caption: anyValue(),
        filterStyle: anyValue(),
        thumbData: anyValue(),
        imageData: anyValue(),
        image_url: anyValue(),
        createdAt: anyValue(),
        createdAtISO: anyValue(),
        created_at: anyValue(),
      },
      { requiredKeys: [] },
    ),
    // Fully free-form objects to stress unexpected shapes.
    fc.object(),
  );

/** Document id can itself be absent or wrongly typed. */
const arbitraryDocId = () =>
  fc.oneof(fc.string(), fc.constant(null), fc.constant(undefined), fc.integer());

describe('normalizeSnap — Property 1: Snap normalization is total', () => {
  it('never throws and returns a fully typed Snap for any input (Requirements 3.2, 3.3)', () => {
    fc.assert(
      fc.property(arbitraryDocId(), arbitraryData(), (docId, data) => {
        let snap;
        // Totality: normalizeSnap must not throw for any input.
        expect(() => {
          snap = normalizeSnap(docId, data);
        }).not.toThrow();

        // Every declared field is present and of its declared type (string).
        expect(snap).toBeTypeOf('object');
        expect(snap).not.toBeNull();
        for (const field of SNAP_STRING_FIELDS) {
          expect(snap[field]).toBeTypeOf('string');
        }

        // createdAt is a valid ISO-8601 string.
        expect(Number.isNaN(Date.parse(snap.createdAt))).toBe(false);
        expect(snap.createdAt).toBe(new Date(snap.createdAt).toISOString());

        // filterStyle collapses to one of the four known filters.
        expect(VALID_FILTER_STYLES).toContain(snap.filterStyle);
      }),
      { numRuns: 200 },
    );
  });

  it('defaults missing/wrong-typed string fields to empty string (Requirement 3.2)', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.integer(), fc.boolean()),
        (nonStringField) => {
          const snap = normalizeSnap('doc-1', {
            circleId: nonStringField,
            senderId: nonStringField,
            senderName: nonStringField,
            caption: nonStringField,
          });
          expect(snap.circleId).toBe('');
          expect(snap.senderId).toBe('');
          expect(snap.senderName).toBe('');
          expect(snap.caption).toBe('');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('sets id from the document id, else source.id, else empty string (Requirement 3.3)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), (docId, srcId) => {
        // Non-empty docId wins.
        expect(normalizeSnap(docId, { id: srcId }).id).toBe(docId);
        // Falls back to source.id when docId is absent.
        expect(normalizeSnap('', { id: srcId }).id).toBe(srcId);
        expect(normalizeSnap(null, { id: srcId }).id).toBe(srcId);
        // Empty string when neither is present.
        expect(normalizeSnap('', {}).id).toBe('');
        expect(normalizeSnap(undefined, undefined).id).toBe('');
      }),
      { numRuns: 100 },
    );
  });

  it('resolves imageUrl from thumbData, then imageData, then image_url, else empty (Requirement 3.3)', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        (thumb, image, url) => {
          // thumbData takes priority.
          expect(normalizeSnap('id', { thumbData: thumb, imageData: image, image_url: url }).imageUrl).toBe(thumb);
          // imageData is next when thumbData is empty/missing.
          expect(normalizeSnap('id', { imageData: image, image_url: url }).imageUrl).toBe(image);
          // image_url is the last resort.
          expect(normalizeSnap('id', { image_url: url }).imageUrl).toBe(url);
          // Empty string when none is present.
          expect(normalizeSnap('id', {}).imageUrl).toBe('');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('collapses any unrecognized filterStyle to "normal" (Requirement 3.3)', () => {
    fc.assert(
      fc.property(anyValue(), (filterStyle) => {
        const snap = normalizeSnap('id', { filterStyle });
        if (typeof filterStyle === 'string' && VALID_FILTER_STYLES.includes(filterStyle)) {
          expect(snap.filterStyle).toBe(filterStyle);
        } else {
          expect(snap.filterStyle).toBe('normal');
        }
      }),
      { numRuns: 200 },
    );
  });
});

/**
 * Property-based test for snap serialization round-trip.
 *
 * Feature: snapit-optimization, Property 2: Snap serialization round-trips
 * Validates: Requirements 3.4
 *
 * A canonical `Snap` serialized with `toFirestoreSnap` and read back with
 * `fromFirestoreSnap` produces a `Snap` equal to the original on every field
 * except `imageUrl`, which equals the thumb.
 */

/**
 * Generates a well-formed canonical `Snap`: every string field is a string,
 * `filterStyle` is one of the four known styles, and `createdAt` is a valid,
 * canonical ISO-8601 string (the exact form `toISOString()` produces), so that
 * a round-trip is expected to preserve every field.
 */
const arbitrarySnap = () =>
  fc.record({
    id: fc.string(),
    circleId: fc.string(),
    senderId: fc.string(),
    senderName: fc.string(),
    imageUrl: fc.string(),
    caption: fc.string(),
    filterStyle: fc.constantFrom(...VALID_FILTER_STYLES),
    // Epoch millis from 1970 through ~year 2100, rendered as canonical ISO-8601.
    createdAt: fc
      .integer({ min: 0, max: 4102444800000 })
      .map((ms) => new Date(ms).toISOString()),
  });

describe('toFirestoreSnap/fromFirestoreSnap — Property 2: Snap serialization round-trips', () => {
  it('round-trips a canonical Snap equal on every field except imageUrl, which equals the thumb (Requirement 3.4)', () => {
    fc.assert(
      fc.property(arbitrarySnap(), (snap) => {
        const { snapDoc } = toFirestoreSnap(snap);
        const roundTripped = fromFirestoreSnap(snap.id, snapDoc);

        // imageUrl equals the thumb stored on the snap document.
        expect(roundTripped.imageUrl).toBe(snapDoc.thumbData);

        // Every other field is preserved exactly.
        expect(roundTripped.id).toBe(snap.id);
        expect(roundTripped.circleId).toBe(snap.circleId);
        expect(roundTripped.senderId).toBe(snap.senderId);
        expect(roundTripped.senderName).toBe(snap.senderName);
        expect(roundTripped.caption).toBe(snap.caption);
        expect(roundTripped.filterStyle).toBe(snap.filterStyle);
        expect(roundTripped.createdAt).toBe(snap.createdAt);

        // The thumb is the original snap's imageUrl, so the whole Snap is equal.
        expect(roundTripped).toEqual(snap);
      }),
      { numRuns: 200 },
    );
  });
});

/**
 * Unit tests for `normalizeSnap` on malformed documents.
 *
 * Covers null/undefined/non-object inputs and missing/unparseable timestamps.
 * Validates: Requirements 3.2 (normalization is total, every field present and
 * typed, empty-string default for missing/wrong-typed string fields, for any
 * input including null/undefined/non-object) and 3.6 (missing/null/unparseable
 * source timestamp -> createdAt set to the normalization time as a valid
 * ISO-8601 string).
 */

/** Asserts a value is a canonical Snap with every declared field a string. */
function expectTypedSnap(snap) {
  expect(snap).toBeTypeOf('object');
  expect(snap).not.toBeNull();
  for (const field of SNAP_STRING_FIELDS) {
    expect(snap[field]).toBeTypeOf('string');
  }
  expect(VALID_FILTER_STYLES).toContain(snap.filterStyle);
  // createdAt is always a valid, canonical ISO-8601 string.
  expect(Number.isNaN(Date.parse(snap.createdAt))).toBe(false);
  expect(snap.createdAt).toBe(new Date(snap.createdAt).toISOString());
}

/**
 * Asserts `createdAt` was set to the normalization time (Requirement 3.6) by
 * checking it falls within the [before, after] window around the call.
 */
function expectCreatedAtIsNow(createdAt, before, after) {
  const ms = Date.parse(createdAt);
  expect(Number.isNaN(ms)).toBe(false);
  expect(ms).toBeGreaterThanOrEqual(before);
  expect(ms).toBeLessThanOrEqual(after);
}

describe('normalizeSnap — malformed documents (Requirement 3.2)', () => {
  it('returns a fully typed, empty-defaulted Snap for null data', () => {
    const snap = normalizeSnap('doc-1', null);
    expectTypedSnap(snap);
    expect(snap.id).toBe('doc-1');
    expect(snap.circleId).toBe('');
    expect(snap.senderId).toBe('');
    expect(snap.senderName).toBe('');
    expect(snap.imageUrl).toBe('');
    expect(snap.caption).toBe('');
    expect(snap.filterStyle).toBe('normal');
  });

  it('returns a fully typed, empty-defaulted Snap for undefined data', () => {
    const snap = normalizeSnap('doc-2', undefined);
    expectTypedSnap(snap);
    expect(snap.id).toBe('doc-2');
    expect(snap.circleId).toBe('');
    expect(snap.imageUrl).toBe('');
    expect(snap.caption).toBe('');
  });

  it('returns a fully typed Snap for non-object primitive inputs', () => {
    for (const data of [42, 'a raw string', true, 0, '', false, NaN]) {
      const snap = normalizeSnap('doc-3', data);
      expectTypedSnap(snap);
      expect(snap.id).toBe('doc-3');
      expect(snap.circleId).toBe('');
      expect(snap.imageUrl).toBe('');
      expect(snap.filterStyle).toBe('normal');
    }
  });

  it('returns a fully typed Snap for an array input', () => {
    const snap = normalizeSnap('doc-4', []);
    expectTypedSnap(snap);
    expect(snap.id).toBe('doc-4');
    expect(snap.circleId).toBe('');
  });

  it('does not throw and falls back to empty id when both docId and data are missing', () => {
    let snap;
    expect(() => {
      snap = normalizeSnap(undefined, undefined);
    }).not.toThrow();
    expectTypedSnap(snap);
    expect(snap.id).toBe('');
  });

  it('coerces wrongly-typed string fields to empty string', () => {
    const snap = normalizeSnap('doc-5', {
      circleId: 123,
      senderId: { nested: true },
      senderName: ['array'],
      caption: false,
      imageData: 999,
    });
    expectTypedSnap(snap);
    expect(snap.circleId).toBe('');
    expect(snap.senderId).toBe('');
    expect(snap.senderName).toBe('');
    expect(snap.caption).toBe('');
    // Wrong-typed image sources fall through to empty string.
    expect(snap.imageUrl).toBe('');
  });
});

describe('normalizeSnap — timestamps (Requirement 3.6)', () => {
  it('sets createdAt to the normalization time when no timestamp field is present', () => {
    const before = Date.now();
    const snap = normalizeSnap('doc-1', { caption: 'hi' });
    const after = Date.now();
    expectCreatedAtIsNow(snap.createdAt, before, after);
  });

  it('sets createdAt to the normalization time for null/undefined data (no timestamp)', () => {
    const before = Date.now();
    const snap = normalizeSnap('doc-2', null);
    const after = Date.now();
    expectCreatedAtIsNow(snap.createdAt, before, after);
  });

  it('sets createdAt to the normalization time when createdAt is null', () => {
    const before = Date.now();
    const snap = normalizeSnap('doc-3', { createdAt: null });
    const after = Date.now();
    expectCreatedAtIsNow(snap.createdAt, before, after);
  });

  it('sets createdAt to the normalization time for unparseable timestamp strings', () => {
    for (const bad of ['not a date', 'yesterday', '', '   ', 'banana']) {
      const before = Date.now();
      const snap = normalizeSnap('doc-4', { createdAt: bad });
      const after = Date.now();
      expectCreatedAtIsNow(snap.createdAt, before, after);
    }
  });

  it('sets createdAt to the normalization time for non-date-shaped values', () => {
    for (const bad of [true, {}, [], { seconds: 'nope' }, { toDate: 'not-a-fn' }, NaN, Infinity]) {
      const before = Date.now();
      const snap = normalizeSnap('doc-5', { createdAt: bad });
      const after = Date.now();
      expectCreatedAtIsNow(snap.createdAt, before, after);
    }
  });

  it('resolves a valid createdAt from a Firestore Timestamp (toDate)', () => {
    const date = new Date('2023-06-15T12:34:56.000Z');
    const snap = normalizeSnap('doc-6', { createdAt: { toDate: () => date } });
    expect(snap.createdAt).toBe(date.toISOString());
  });

  it('resolves a valid createdAt from a Timestamp-like seconds field', () => {
    const seconds = 1_686_800_000;
    const snap = normalizeSnap('doc-7', { createdAt: { seconds } });
    expect(snap.createdAt).toBe(new Date(seconds * 1000).toISOString());
  });

  it('falls back to createdAtISO when createdAt is missing/unparseable', () => {
    const iso = '2022-01-02T03:04:05.000Z';
    const snap = normalizeSnap('doc-8', { createdAt: 'garbage', createdAtISO: iso });
    expect(snap.createdAt).toBe(iso);
  });

  it('falls back to created_at (legacy snake_case) when the others are absent', () => {
    const iso = '2021-12-31T23:59:59.000Z';
    const snap = normalizeSnap('doc-9', { created_at: iso });
    expect(snap.createdAt).toBe(iso);
  });

  it('falls back to the normalization time when a Timestamp.toDate returns an invalid Date', () => {
    const before = Date.now();
    const snap = normalizeSnap('doc-10', { createdAt: { toDate: () => new Date('invalid') } });
    const after = Date.now();
    expectCreatedAtIsNow(snap.createdAt, before, after);
  });
});
