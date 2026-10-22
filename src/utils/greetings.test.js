import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIENCE_KEY,
  GREETINGS,
  PARTNER_GREETING,
  nextGreeting,
  pickGreeting,
  pickStartupGreeting,
  readGreetingAudience,
  rememberGreetingAudience,
} from './greetings';
import CUTE_LINES from './sweetMessageLines/cute.js';
import MOTIVATIONAL_LINES from './sweetMessageLines/motivational.js';

const EMOJI = /\p{Extended_Pictographic}/gu;

/** Every line the loading screen can show. */
const STARTUP_GREETINGS = [...GREETINGS, PARTNER_GREETING];
/** The partner line may break the length and emoji rules; nothing else may. */
const RULE_BOUND = STARTUP_GREETINGS.filter((g) => g !== PARTNER_GREETING);

describe('GREETINGS', () => {
  it('has about 40 entries', () => {
    expect(GREETINGS.length).toBeGreaterThanOrEqual(36);
    expect(GREETINGS.length).toBeLessThanOrEqual(44);
  });

  it('keeps every greeting to 28 characters or fewer, the partner line excepted', () => {
    expect(RULE_BOUND.filter((g) => g.length > 28)).toEqual([]);
  });

  it('has no duplicates, including the partner line', () => {
    expect(new Set(STARTUP_GREETINGS).size).toBe(STARTUP_GREETINGS.length);
  });

  it('uses at most one emoji each, in about a third at most, the partner line excepted', () => {
    const counts = RULE_BOUND.map((g) => (g.match(EMOJI) || []).length);
    expect(counts.filter((c) => c > 1)).toEqual([]);
    expect(counts.filter((c) => c === 1).length).toBeLessThanOrEqual(Math.ceil(GREETINGS.length / 3));
  });

  it('uses typographic apostrophes only', () => {
    expect(STARTUP_GREETINGS.filter((g) => g.includes("'"))).toEqual([]);
  });

  it('keeps the partner line exact', () => {
    expect(PARTNER_GREETING).toBe('Hello My Cutie Pandaaa🐼🫂💕');
    expect(GREETINGS).not.toContain(PARTNER_GREETING);
  });
});

describe('greetings and built-in sweet lines do not overlap', () => {
  /** Case-, emoji- and punctuation-insensitive form. */
  const normalize = (s) =>
    s
      .toLowerCase()
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
      .replace(/[’']/g, "'")
      .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const builtins = [...CUTE_LINES, ...MOTIVATIONAL_LINES].map((text) => ({
    text,
    norm: normalize(text),
  }));
  const contains = (haystack, needle) => ` ${haystack} `.includes(` ${needle} `);

  it.each(STARTUP_GREETINGS)('"%s" is not inside any built-in line, nor one inside it', (g) => {
    const ng = normalize(g);
    expect(
      builtins.filter(({ norm }) => contains(norm, ng) || contains(ng, norm)).map((b) => b.text)
    ).toEqual([]);
  });

  it.each(STARTUP_GREETINGS)('"%s" shares no two-word opening with a built-in line', (g) => {
    const opening = normalize(g).split(' ').slice(0, 2).join(' ');
    expect(
      builtins.filter(({ norm }) => contains(norm.split(' ').slice(0, 2).join(' '), opening)).map((b) => b.text)
    ).toEqual([]);
  });

  it.each(STARTUP_GREETINGS.filter((g) => g.includes(',')))(
    'the pet name in "%s" appears in no built-in line',
    (g) => {
      const pet = normalize(g.slice(g.indexOf(',') + 1));
      expect(builtins.filter(({ norm }) => contains(norm, pet)).map((b) => b.text)).toEqual([]);
    }
  );
});

describe('pickStartupGreeting', () => {
  it('never shows the partner line to anyone else', () => {
    for (let k = 0; k < 100; k += 1) {
      const r = k / 100;
      for (const isPartner of [false, undefined, null, 'yes']) {
        const { text, index } = pickStartupGreeting({ isPartner, random: () => r, lastIndex: null });
        expect(text).not.toBe(PARTNER_GREETING);
        expect(text).toBe(GREETINGS[index]);
      }
    }
  });

  it('shows the partner line on exactly half of the partner’s draws, repeats allowed', () => {
    let special = 0;
    for (let k = 0; k < 100; k += 1) {
      const first = k / 100;
      const { text, index } = pickStartupGreeting({
        isPartner: true,
        random: () => first,
        lastIndex: null,
      });
      if (text === PARTNER_GREETING) {
        special += 1;
        expect(index).toBeNull();
      }
    }
    expect(special).toBe(50);
  });

  it('keeps the no-repeat rule for the partner’s normal greetings', () => {
    const draws = [0.75, 0];
    let i = 0;
    const random = () => draws[i++ % draws.length];
    const { text, index } = pickStartupGreeting({ isPartner: true, random, lastIndex: 0 });
    expect(index).not.toBe(0);
    expect(text).toBe(GREETINGS[index]);
  });

  it('defaults to a normal greeting', () => {
    expect(GREETINGS).toContain(pickStartupGreeting().text);
  });
});

describe('pickGreeting', () => {
  const n = GREETINGS.length;
  const draws = Array.from({ length: 50 }, (_, k) => k / 50);

  it.each([null, undefined, NaN, -1, n, 1.5])('picks any index when last is %s', (last) => {
    expect(pickGreeting(last, () => 0)).toBe(0);
    expect(pickGreeting(last, () => 0.999999)).toBe(n - 1);
  });

  it.each([0, 7, n - 1])('never repeats last index %i and stays in range', (last) => {
    for (const r of draws) {
      const i = pickGreeting(last, () => r);
      expect(i).not.toBe(last);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(n);
    }
  });

  it('can reach every other index', () => {
    const last = 3;
    const seen = new Set();
    for (let k = 0; k < n - 1; k += 1) seen.add(pickGreeting(last, () => (k + 0.5) / (n - 1)));
    expect(seen.size).toBe(n - 1);
    expect(seen.has(last)).toBe(false);
  });
});

describe('nextGreeting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockStorage(initial = {}) {
    const store = { ...initial };
    const storage = {
      getItem: vi.fn((k) => (k in store ? store[k] : null)),
      setItem: vi.fn((k, v) => {
        store[k] = String(v);
      }),
      removeItem: vi.fn((k) => {
        delete store[k];
      }),
    };
    vi.stubGlobal('localStorage', storage);
    return { store, storage };
  }

  it('remembers the pick and avoids it on the next load', () => {
    const { store } = mockStorage();
    const first = nextGreeting(() => 0);
    expect(first).toBe(GREETINGS[0]);
    expect(store['snapit.lastGreeting']).toBe('0');

    const second = nextGreeting(() => 0);
    expect(second).not.toBe(first);
    expect(store['snapit.lastGreeting']).toBe('1');
  });

  it('never shows the same greeting twice in a row across many loads', () => {
    mockStorage();
    let random = 0;
    const rand = () => {
      random = (random + 0.37) % 1;
      return random;
    };
    let prev = nextGreeting(rand);
    for (let k = 0; k < 200; k += 1) {
      const next = nextGreeting(rand);
      expect(next).not.toBe(prev);
      prev = next;
    }
  });

  it('still returns a greeting when storage throws', () => {
    const boom = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: vi.fn(boom), setItem: vi.fn(boom) });
    expect(GREETINGS).toContain(nextGreeting(() => 0.5));
  });

  it('shows only normal greetings while the audience is unknown', () => {
    mockStorage();
    for (let k = 0; k < 50; k += 1) {
      expect(nextGreeting(() => k / 50)).not.toBe(PARTNER_GREETING);
    }
  });

  it('shows only normal greetings to Monil', () => {
    mockStorage({ [AUDIENCE_KEY]: 'monil' });
    for (let k = 0; k < 50; k += 1) {
      expect(nextGreeting(() => k / 50)).not.toBe(PARTNER_GREETING);
    }
  });

  it('shows the partner line to a remembered partner on a low draw, without touching the no-repeat memory', () => {
    const { store } = mockStorage({ [AUDIENCE_KEY]: 'partner', 'snapit.lastGreeting': '4' });
    expect(nextGreeting(() => 0.1)).toBe(PARTNER_GREETING);
    expect(nextGreeting(() => 0.1)).toBe(PARTNER_GREETING);
    expect(store['snapit.lastGreeting']).toBe('4');

    const normal = nextGreeting(() => 0.9);
    expect(GREETINGS).toContain(normal);
    expect(normal).not.toBe(GREETINGS[4]);
  });
});

describe('greeting audience storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem(AUDIENCE_KEY);
  });

  it('remembers the partner, remembers Monil, and forgets on sign-out', () => {
    rememberGreetingAudience(true);
    expect(localStorage.getItem(AUDIENCE_KEY)).toBe('partner');
    expect(readGreetingAudience()).toBe(true);

    rememberGreetingAudience(false);
    expect(localStorage.getItem(AUDIENCE_KEY)).toBe('monil');
    expect(readGreetingAudience()).toBe(false);

    rememberGreetingAudience(true);
    rememberGreetingAudience(null);
    expect(localStorage.getItem(AUDIENCE_KEY)).toBeNull();
    expect(readGreetingAudience()).toBe(false);
  });

  it('treats an unrecognized value as unknown', () => {
    localStorage.setItem(AUDIENCE_KEY, 'true');
    expect(readGreetingAudience()).toBe(false);
  });

  it('never throws when storage does', () => {
    const boom = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(boom),
      setItem: vi.fn(boom),
      removeItem: vi.fn(boom),
    });
    expect(() => rememberGreetingAudience(true)).not.toThrow();
    expect(() => rememberGreetingAudience(null)).not.toThrow();
    expect(readGreetingAudience()).toBe(false);
  });
});
