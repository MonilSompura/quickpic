import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_ID_PATTERN,
  SWEET_CATEGORIES,
  __setSweetLineLoaders,
  loadSweetMessages,
  tagSweetLines,
} from './sweetMessages.js';
import CUTE_LINES from './sweetMessageLines/cute.js';
import MOTIVATIONAL_LINES from './sweetMessageLines/motivational.js';

afterEach(() => {
  __setSweetLineLoaders();
});

/** Pins the editorial rules the pool's module header states. */
describe('loadSweetMessages: the built-in pool', () => {
  it('tags every line of both files, cute first, with a category each', async () => {
    const pool = await loadSweetMessages();
    expect(CUTE_LINES.length).toBeGreaterThanOrEqual(1);
    expect(MOTIVATIONAL_LINES.length).toBeGreaterThanOrEqual(1);
    expect(pool).toHaveLength(CUTE_LINES.length + MOTIVATIONAL_LINES.length);
    const cute = pool.filter((m) => m.category === SWEET_CATEGORIES.CUTE);
    const motivational = pool.filter((m) => m.category === SWEET_CATEGORIES.MOTIVATIONAL);
    expect(cute.map((m) => m.text)).toEqual(CUTE_LINES);
    expect(motivational.map((m) => m.text)).toEqual(MOTIVATIONAL_LINES);
    expect(pool[0].category).toBe(SWEET_CATEGORIES.CUTE);
  });

  it('keeps every line short and non-empty', async () => {
    for (const { text } of await loadSweetMessages()) {
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(120);
    }
  });

  it('has unique, well-formed ids and no duplicated lines', async () => {
    const pool = await loadSweetMessages();
    expect(new Set(pool.map((m) => m.id)).size).toBe(pool.length);
    expect(new Set(pool.map((m) => m.text.toLowerCase())).size).toBe(pool.length);
    for (const { id } of pool) {
      expect(id).toMatch(BUILTIN_ID_PATTERN);
    }
  });

  it('uses emoji sparingly', async () => {
    const pool = await loadSweetMessages();
    const withEmoji = pool.filter((m) => /\p{Extended_Pictographic}/u.test(m.text));
    expect(withEmoji.length).toBeLessThanOrEqual(pool.length / 5);
  });

  it('freezes the pool and its entries', async () => {
    const pool = await loadSweetMessages();
    expect(Object.isFrozen(pool)).toBe(true);
    expect(Object.isFrozen(pool[0])).toBe(true);
  });
});

describe('loadSweetMessages: ids are stable', () => {
  it('numbers by 1-based position within the category, padded to two digits', async () => {
    const pool = await loadSweetMessages();
    const byId = new Map(pool.map((m) => [m.id, m]));
    CUTE_LINES.forEach((text, index) => {
      expect(byId.get(`cute-${String(index + 1).padStart(2, '0')}`)?.text).toBe(text);
    });
    MOTIVATIONAL_LINES.forEach((text, index) => {
      expect(byId.get(`motivational-${String(index + 1).padStart(2, '0')}`)?.text).toBe(text);
    });
  });

  it('keeps the original lines at their original ids', async () => {
    const byId = new Map((await loadSweetMessages()).map((m) => [m.id, m.text]));
    expect(byId.get('cute-01')).toBe(
      'I was halfway through something and stopped, just to think about you.'
    );
    expect(byId.get('cute-40')).toBe(
      'If I could send you a warm cup of tea through this screen, I would.'
    );
    expect(byId.get('motivational-01')).toBe(
      'You don’t have to do it all today. Just the next small thing.'
    );
    expect(byId.get('motivational-40')).toBe(
      'Keep going. Future you is going to be so glad you did.'
    );
  });

  it('does not shift later ids when a line is blank', () => {
    const tagged = tagSweetLines(['a', '', 'c'], SWEET_CATEGORIES.CUTE);
    expect(tagged.map((m) => m.id)).toEqual(['cute-01', 'cute-03']);
  });

  it('pads to the index width beyond 99 and still matches the id pattern', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i}`);
    const tagged = tagSweetLines(lines, SWEET_CATEGORIES.MOTIVATIONAL);
    expect(tagged[8].id).toBe('motivational-09');
    expect(tagged[119].id).toBe('motivational-120');
    expect(tagged.every((m) => BUILTIN_ID_PATTERN.test(m.id))).toBe(true);
  });
});

describe('loadSweetMessages: caching', () => {
  it('loads each line file once and returns the same promise', async () => {
    const cute = vi.fn(async () => ({ default: ['one'] }));
    const motivational = vi.fn(async () => ({ default: ['two'] }));
    __setSweetLineLoaders({ cute, motivational });

    const first = loadSweetMessages();
    const second = loadSweetMessages();
    expect(second).toBe(first);
    const pool = await first;
    expect(await loadSweetMessages()).toBe(pool);
    expect(cute).toHaveBeenCalledTimes(1);
    expect(motivational).toHaveBeenCalledTimes(1);
    expect(pool.map((m) => m.id)).toEqual(['cute-01', 'motivational-01']);
  });

  it('retries after a failed load instead of caching the failure', async () => {
    const cute = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValue({ default: ['one'] });
    __setSweetLineLoaders({ cute, motivational: async () => ({ default: [] }) });

    await expect(loadSweetMessages()).rejects.toThrow('chunk failed');
    await expect(loadSweetMessages()).resolves.toHaveLength(1);
    expect(cute).toHaveBeenCalledTimes(2);
  });
});
