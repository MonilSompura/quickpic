import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  buildCandidates,
  isNight,
  selectSurprise,
  selectSweetOnly,
} from './surpriseEngine.js';
import {
  CUSTOM_SWEET_SHARE,
  RECENT_MEMORY_SIZE,
  SURPRISE_TYPES,
  surpriseKey,
} from './surpriseTypes.js';
import { SWEET_CATEGORIES, tagSweetLines } from './sweetMessages.js';
import CUTE_LINES from './sweetMessageLines/cute.js';
import MOTIVATIONAL_LINES from './sweetMessageLines/motivational.js';

/** The built-in pool exactly as `loadSweetMessages` builds it. */
const SWEET_MESSAGES = [
  ...tagSweetLines(CUTE_LINES, SWEET_CATEGORIES.CUTE),
  ...tagSweetLines(MOTIVATIONAL_LINES, SWEET_CATEGORIES.MOTIVATIONAL),
];

/**
 * Tests for the automatic surprise's draw: when nothing is new, one sweet line or
 * nothing. Photos and romantic notes never take part (new notes come through
 * `selectUnseenOnOpen`, covered with the inbox).
 *
 * `random` is injected everywhere, so nothing here depends on chance.
 */

// Local noon, so the motivational quiet hours (19:00–07:00 local) never apply
// whatever the test machine's time zone.
const NOW = new Date(2026, 8, 11, 12, 0, 0);

/** A usable photo `daysAgo` days before NOW. */
function photo(id, daysAgo) {
  return {
    id,
    circleId: 'c1',
    senderId: 'him',
    senderName: 'Him',
    imageUrl: 'data:image/jpeg;base64,AAAA',
    caption: '',
    filterStyle: 'normal',
    createdAt: new Date(NOW.getTime() - daysAgo * 86400000).toISOString(),
  };
}

function note(id, kind, overrides = {}) {
  return {
    id,
    circleId: 'c1',
    kind,
    authorId: 'him',
    recipientId: 'her',
    text: `body of ${id}`,
    cancelled: false,
    unlockAt: null,
    ...overrides,
  };
}

/** A partner-written sweet-message doc, from 'him' to 'her' by default. */
function customLine(id, overrides = {}) {
  return {
    id,
    circleId: 'c1',
    authorId: 'him',
    recipientId: 'her',
    category: SWEET_CATEGORIES.CUTE,
    text: `custom ${id}`,
    ...overrides,
  };
}

/** A generator that walks a fixed sequence, so a draw is fully determined. */
function sequence(values) {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

/** A deterministic generator in [0, 1), seeded, for long simulations. */
function seeded(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Simulates `opens` app opens, feeding the shared recent-memory like the hook. */
function simulateOpens(candidates, random, opens) {
  const recent = [];
  const shown = [];
  for (let open = 0; open < opens; open += 1) {
    const recentBefore = recent.slice();
    const result = selectSurprise({ candidates, recentKeys: recentBefore, random });
    shown.push({ result, recentBefore });
    const existing = recent.filter((key) => key !== result.key);
    recent.splice(0, recent.length, result.key, ...existing);
    recent.splice(RECENT_MEMORY_SIZE);
  }
  return shown;
}

const sweetKey = (id) => surpriseKey(SURPRISE_TYPES.SWEET_MESSAGE, id);

describe('selectSurprise — a sweet line or nothing, never a photo', () => {
  it('builds only a sweet-message pool, whatever photos and notes are passed', () => {
    const candidates = buildCandidates({
      snaps: [photo('p1', 400), photo('p2', 365)],
      notes: [note('n1', 'romantic'), note('s1', 'secret')],
      sweetMessages: SWEET_MESSAGES,
      viewerUid: 'her',
      now: NOW,
    });
    expect(Object.keys(candidates)).toEqual([SURPRISE_TYPES.SWEET_MESSAGE]);
  });

  it('only ever returns a sweet line without a photo, for any random draw', () => {
    const candidates = buildCandidates({
      snaps: [photo('p1', 400)],
      notes: [note('n1', 'romantic')],
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [customLine('a')],
      viewerUid: 'her',
      now: NOW,
    });
    for (let r = 0; r < 1; r += 0.01) {
      const result = selectSurprise({ candidates, random: () => r });
      expect(result.type).toBe(SURPRISE_TYPES.SWEET_MESSAGE);
      expect(result.snap).toBeUndefined();
      expect(result.text.length).toBeGreaterThan(0);
    }
  });

  it('returns null when the sweet pool is empty, even with photos and notes', () => {
    const candidates = buildCandidates({
      snaps: [photo('p1', 400)],
      notes: [note('n1', 'romantic')],
      viewerUid: 'her',
      now: NOW,
    });
    expect(selectSurprise({ candidates, random: () => 0.5 })).toBeNull();
  });

  it('never throws and returns null for junk input', () => {
    for (const input of [undefined, null, {}, { candidates: null }, { candidates: [] }, { candidates: 7 }]) {
      expect(() => selectSurprise(input)).not.toThrow();
      expect(selectSurprise(input)).toBeNull();
    }
  });

  it('draws only well-formed sweet lines for arbitrary libraries', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 900 }), { maxLength: 6 }),
        fc.array(fc.constantFrom('romantic', 'secret', 'locked'), { maxLength: 6 }),
        fc.integer({ min: 0, max: 5 }),
        fc.double({ min: 0, max: 0.999, noNaN: true }),
        (photoAges, noteKinds, lineCount, r) => {
          const candidates = buildCandidates({
            snaps: photoAges.map((age, i) => photo(`p${i}`, age)),
            notes: noteKinds.map((kind, i) => note(`n${i}`, kind)),
            sweetMessages: SWEET_MESSAGES.slice(0, lineCount),
            viewerUid: 'her',
            now: NOW,
          });
          const result = selectSurprise({ candidates, random: () => r });
          if (lineCount === 0) {
            expect(result).toBeNull();
          } else {
            expect(result.type).toBe(SURPRISE_TYPES.SWEET_MESSAGE);
            expect(result.snap).toBeUndefined();
            expect(result.text.trim().length).toBeGreaterThan(0);
          }
        }
      ),
      { numRuns: 300 }
    );
  });
});

describe('selectSurprise — built-in sweet messages', () => {
  it('builds one candidate per pool line, keyed by line id and tagged by category', () => {
    const candidates = buildCandidates({ sweetMessages: SWEET_MESSAGES, viewerUid: 'her', now: NOW });
    const sweet = candidates[SURPRISE_TYPES.SWEET_MESSAGE];

    expect(sweet).toHaveLength(SWEET_MESSAGES.length);
    expect(new Set(sweet.map((c) => c.key)).size).toBe(SWEET_MESSAGES.length);
    for (const candidate of sweet) {
      expect(candidate.text.length).toBeGreaterThan(0);
      expect(Object.values(SWEET_CATEGORIES)).toContain(candidate.category);
    }
  });

  it('leaves the pool out unless it is supplied', () => {
    const candidates = buildCandidates({ viewerUid: 'her', now: NOW });
    expect(candidates[SURPRISE_TYPES.SWEET_MESSAGE]).toHaveLength(0);
  });

  it('selects lines from both categories over many opens', () => {
    const candidates = buildCandidates({ sweetMessages: SWEET_MESSAGES, viewerUid: 'her', now: NOW });
    const shown = simulateOpens(candidates, seeded(7), 400).map(({ result }) => result);
    expect(new Set(shown.map((r) => r.category))).toEqual(
      new Set([SWEET_CATEGORIES.CUTE, SWEET_CATEGORIES.MOTIVATIONAL])
    );
  });

  it('never repeats a line that is still in the recent window', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const candidates = buildCandidates({ sweetMessages: SWEET_MESSAGES, viewerUid: 'her', now: NOW });
        for (const { result, recentBefore } of simulateOpens(candidates, seeded(seed), 150)) {
          expect(recentBefore).not.toContain(result.key);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('reuses a line rather than running dry once every line is recent', () => {
    const tiny = [{ id: 'only', category: SWEET_CATEGORIES.CUTE, text: 'Hi you.' }];
    const candidates = buildCandidates({ sweetMessages: tiny, viewerUid: 'her', now: NOW });
    const result = selectSurprise({ candidates, recentKeys: [sweetKey('only')], random: () => 0.5 });
    expect(result.key).toBe(sweetKey('only'));
  });
});

describe('sweet messages — hidden built-ins and partner-written lines', () => {
  it('leaves hidden built-ins out of the pool', () => {
    const hidden = SWEET_MESSAGES.slice(0, 3).map((m) => m.id);
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      hiddenSweetIds: hidden,
      viewerUid: 'her',
      now: NOW,
    });
    const keys = candidates[SURPRISE_TYPES.SWEET_MESSAGE].map((c) => c.key);
    expect(keys).toHaveLength(SWEET_MESSAGES.length - hidden.length);
    for (const id of hidden) {
      expect(keys).not.toContain(sweetKey(id));
    }
  });

  it('includes partner lines addressed to the viewer, keyed custom-<docId>', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [
        customLine('a'),
        customLine('mine', { authorId: 'her', recipientId: 'him' }),
        customLine('blank', { text: '   ' }),
      ],
      viewerUid: 'her',
      now: NOW,
    });
    const custom = candidates[SURPRISE_TYPES.SWEET_MESSAGE].filter((c) => c.custom);
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({
      key: sweetKey('custom-a'),
      text: 'custom a',
      authorId: 'him',
      category: SWEET_CATEGORIES.CUTE,
    });
  });

  it('prefers a partner line with probability CUSTOM_SWEET_SHARE when both kinds exist', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [customLine('a'), customLine('b')],
      viewerUid: 'her',
      now: NOW,
    });
    let custom = 0;
    for (let i = 0; i < 100; i += 1) {
      // The first draw is the custom-vs-built-in coin.
      const result = selectSurprise({ candidates, random: sequence([i / 100, 0.5]) });
      expect(result.type).toBe(SURPRISE_TYPES.SWEET_MESSAGE);
      if (result.custom) {
        custom += 1;
      }
    }
    expect(custom).toBe(Math.round(CUSTOM_SWEET_SHARE * 100));
  });

  it('shows partner lines alone when every built-in is hidden', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      hiddenSweetIds: SWEET_MESSAGES.map((m) => m.id),
      customSweetMessages: [customLine('a')],
      viewerUid: 'her',
      now: NOW,
    });
    for (let r = 0; r < 1; r += 0.05) {
      expect(selectSurprise({ candidates, random: () => r }).key).toBe(sweetKey('custom-a'));
    }
  });

  it('applies repeat-avoidance to partner lines, falling to a fresh built-in', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES.slice(0, 1),
      customSweetMessages: [customLine('a')],
      viewerUid: 'her',
      now: NOW,
    });
    const result = selectSurprise({
      candidates,
      recentKeys: [sweetKey('custom-a')],
      random: () => 0.1,
    });
    expect(result.key).toBe(sweetKey(SWEET_MESSAGES[0].id));
  });

  it('tolerates junk inputs for the sweet fields', () => {
    expect(() =>
      buildCandidates({
        sweetMessages: SWEET_MESSAGES,
        hiddenSweetIds: null,
        customSweetMessages: [null, 7, { id: '' }],
        viewerUid: 'her',
        now: NOW,
      })
    ).not.toThrow();
    expect(() => buildCandidates()).not.toThrow();
  });
});

describe('selectSweetOnly — partner-written lines only', () => {
  it('returns only a partner line, ignoring built-ins, photos and notes', () => {
    const candidates = buildCandidates({
      snaps: [photo('p1', 400)],
      notes: [note('n1', 'romantic', { recipientId: 'monil' })],
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [customLine('a', { authorId: 'her', recipientId: 'monil' })],
      viewerUid: 'monil',
      now: NOW,
    });
    for (let r = 0; r < 1; r += 0.05) {
      const result = selectSweetOnly({ candidates, random: () => r });
      expect(result).toMatchObject({ type: SURPRISE_TYPES.SWEET_MESSAGE, custom: true });
    }
  });

  it('returns null when the partner wrote nothing', () => {
    const candidates = buildCandidates({
      snaps: [photo('p1', 400)],
      sweetMessages: SWEET_MESSAGES,
      viewerUid: 'monil',
      now: NOW,
    });
    expect(selectSweetOnly({ candidates })).toBeNull();
    expect(selectSweetOnly({ candidates: null })).toBeNull();
    expect(selectSweetOnly({ candidates: {} })).toBeNull();
  });

  it('avoids a recent line while another exists, and repeats rather than going dry', () => {
    const candidates = buildCandidates({
      customSweetMessages: [
        customLine('a', { authorId: 'her', recipientId: 'monil' }),
        customLine('b', { authorId: 'her', recipientId: 'monil' }),
      ],
      viewerUid: 'monil',
      now: NOW,
    });
    const keyA = sweetKey('custom-a');
    const keyB = sweetKey('custom-b');
    expect(selectSweetOnly({ candidates, recentKeys: [keyA], random: () => 0 }).key).toBe(keyB);
    expect([keyA, keyB]).toContain(
      selectSweetOnly({ candidates, recentKeys: [keyA, keyB], random: () => 0 }).key
    );
  });
});

describe('quiet hours — no motivational lines from 19:00 to 07:00 local', () => {
  const at = (hour, minute = 0) => new Date(2026, 8, 11, hour, minute, 0);
  const sweetOf = (candidates) => candidates[SURPRISE_TYPES.SWEET_MESSAGE];

  it.each([
    [6, 59, true],
    [7, 0, false],
    [12, 0, false],
    [18, 59, false],
    [19, 0, true],
    [23, 30, true],
    [0, 0, true],
  ])('isNight at %i:%i is %s', (hour, minute, expected) => {
    expect(isNight(at(hour, minute))).toBe(expected);
  });

  it('drops built-in and partner-written motivational lines at night, keeping cute ones', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [
        customLine('c'),
        customLine('m', { category: SWEET_CATEGORIES.MOTIVATIONAL }),
      ],
      viewerUid: 'her',
      now: at(21),
    });
    const sweet = sweetOf(candidates);
    expect(sweet.length).toBe(CUTE_LINES.length + 1);
    expect(sweet.every((c) => c.category === SWEET_CATEGORIES.CUTE)).toBe(true);
    expect(sweet.some((c) => c.custom && c.text === 'custom c')).toBe(true);
  });

  it('keeps motivational lines during the day', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [customLine('m', { category: SWEET_CATEGORIES.MOTIVATIONAL })],
      viewerUid: 'her',
      now: at(8),
    });
    expect(sweetOf(candidates)).toHaveLength(SWEET_MESSAGES.length + 1);
  });

  it('never selects a motivational line at night', () => {
    const candidates = buildCandidates({
      sweetMessages: SWEET_MESSAGES,
      customSweetMessages: [customLine('m', { category: SWEET_CATEGORIES.MOTIVATIONAL })],
      viewerUid: 'her',
      now: at(22),
    });
    for (let r = 0; r < 1; r += 0.01) {
      const result = selectSurprise({ candidates, random: () => r });
      expect(result.type).toBe(SURPRISE_TYPES.SWEET_MESSAGE);
      expect(result.category).not.toBe(SWEET_CATEGORIES.MOTIVATIONAL);
    }
  });

  it('shows nothing when only motivational lines exist at night', () => {
    const motivationalOnly = SWEET_MESSAGES.filter(
      (m) => m.category === SWEET_CATEGORIES.MOTIVATIONAL
    );
    const night = buildCandidates({
      snaps: [photo('p1', 400)],
      sweetMessages: motivationalOnly,
      customSweetMessages: [customLine('m', { category: SWEET_CATEGORIES.MOTIVATIONAL })],
      viewerUid: 'her',
      now: at(20),
    });
    expect(sweetOf(night)).toEqual([]);
    expect(selectSurprise({ candidates: night, random: () => 0.5 })).toBeNull();
    expect(selectSweetOnly({ candidates: night })).toBeNull();
  });
});
