import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  RATE_LIMIT,
  RATE_LIMIT_PERIOD_MS,
  DEDUPE_TTL_SECONDS,
  checkRateLimit,
  dedupeKey,
  isDuplicateEvent,
  isEmailAllowed,
  memoryRateLimit,
  parseAllowedEmails,
  rememberEvent,
  resetGuardState,
} from './guard.js';

/**
 * The pre-Firestore gates: allowlist, per-uid rate limit and event dedupe, each in
 * both its binding/cache form and its in-memory fallback.
 */

const NOW = 1_700_000_000_000;

beforeEach(() => {
  resetGuardState();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ALLOWED_EMAILS', () => {
  it('parses a comma-separated list, trimmed and lower-cased, dropping blanks', () => {
    expect([...parseAllowedEmails(' A@x.com, ,b@Y.com,')]).toEqual(['a@x.com', 'b@y.com']);
  });

  it.each([undefined, null, '', ' , ', 7])('treats %j as allow-all', (raw) => {
    const allowed = parseAllowedEmails(raw);
    expect(allowed.size).toBe(0);
    expect(isEmailAllowed(allowed, '')).toBe(true);
    expect(isEmailAllowed(allowed, 'anyone@x.com')).toBe(true);
  });

  it('allows a listed email in any case and refuses the rest', () => {
    const allowed = parseAllowedEmails('a@x.com');
    expect(isEmailAllowed(allowed, 'A@X.com')).toBe(true);
    expect(isEmailAllowed(allowed, 'b@x.com')).toBe(false);
    expect(isEmailAllowed(allowed, '')).toBe(false);
    expect(isEmailAllowed(allowed, undefined)).toBe(false);
  });
});

describe('rate limit', () => {
  it('in memory: allows RATE_LIMIT per uid per window, then refuses until it resets', () => {
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect(memoryRateLimit('bob', NOW + i)).toBe(true);
    }
    expect(memoryRateLimit('bob', NOW + RATE_LIMIT)).toBe(false);
    // Another uid has its own budget.
    expect(memoryRateLimit('alice', NOW + RATE_LIMIT)).toBe(true);
    expect(memoryRateLimit('bob', NOW + RATE_LIMIT_PERIOD_MS)).toBe(true);
  });

  it('uses the binding keyed by uid when configured', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    expect(await checkRateLimit({ NOTIFY_RATE_LIMITER: { limit } }, 'bob', NOW)).toBe(false);
    expect(limit).toHaveBeenCalledWith({ key: 'bob' });
  });

  it('falls back to memory without a binding, or when the binding throws', async () => {
    const limit = vi.fn(async () => {
      throw new Error('down');
    });
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect(await checkRateLimit(i % 2 ? {} : { NOTIFY_RATE_LIMITER: { limit } }, 'bob', NOW)).toBe(
        true
      );
    }
    expect(await checkRateLimit({}, 'bob', NOW)).toBe(false);
  });
});

describe('dedupe', () => {
  const KEY = dedupeKey('bob', 'note', 'n1');

  it('keys by caller, type and id', () => {
    expect(new Set([KEY, dedupeKey('alice', 'note', 'n1'), dedupeKey('bob', 'memory', 'n1'), dedupeKey('bob', 'note', 'n2')]).size).toBe(4);
    expect(() => new URL(KEY)).not.toThrow();
  });

  it('in memory: a remembered event is a duplicate until the TTL passes', async () => {
    expect(await isDuplicateEvent(KEY, NOW)).toBe(false);
    await rememberEvent(KEY, NOW);
    expect(await isDuplicateEvent(KEY, NOW + DEDUPE_TTL_SECONDS * 1000 - 1)).toBe(true);
    expect(await isDuplicateEvent(dedupeKey('alice', 'note', 'n1'), NOW)).toBe(false);
    expect(await isDuplicateEvent(KEY, NOW + DEDUPE_TTL_SECONDS * 1000)).toBe(false);
  });

  it('writes the edge cache with the TTL, and finds a record another isolate wrote', async () => {
    const stored = new Map();
    const cache = {
      match: vi.fn(async (request) => stored.get(request.url)),
      put: vi.fn(async (request, response) => stored.set(request.url, response)),
    };
    vi.stubGlobal('caches', { default: cache });

    await rememberEvent(KEY, NOW);
    expect(cache.put).toHaveBeenCalledTimes(1);
    expect(cache.put.mock.calls[0][1].headers.get('Cache-Control')).toBe(
      `max-age=${DEDUPE_TTL_SECONDS}`
    );

    resetGuardState(); // a fresh isolate: nothing in memory
    expect(await isDuplicateEvent(KEY, NOW)).toBe(true);
    expect(await isDuplicateEvent(dedupeKey('bob', 'note', 'other'), NOW)).toBe(false);
  });

  it('treats a failing cache as "not seen" and still remembers in memory', async () => {
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async () => {
          throw new Error('cache down');
        }),
        put: vi.fn(async () => {
          throw new Error('cache down');
        }),
      },
    });
    expect(await isDuplicateEvent(KEY, NOW)).toBe(false);
    await rememberEvent(KEY, NOW);
    expect(await isDuplicateEvent(KEY, NOW)).toBe(true);
  });
});
