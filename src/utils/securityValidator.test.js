import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { sanitizeInput } from './securityValidator.js';

/**
 * Property-based tests for text sanitization in the Security_Validator.
 *
 * Feature: snapit-optimization, Property 7: Sanitization eliminates markup
 * Validates: Requirements 2.6
 *
 * For any string, the output of `sanitizeInput` contains no `<` or `>` — the
 * only two characters that can turn plain text into markup. Both are removed
 * outright, so no tag can survive sanitization.
 *
 * `sanitizeInput` no longer HTML-entity-encodes. The previous implementation
 * escaped `& < > " ' /` into entities, and because the encoded form was the form
 * PERSISTED to Firestore (and nothing ever decoded it), a caption typed as
 * `Mom's dinner 7/4` was stored and displayed as `Mom&#x27;s dinner 7&#x2F;4`.
 * Every render site is JSX text, which React already escapes, so the encoding
 * added no safety while corrupting ordinary human text.
 *
 * Two consequences are now pinned down as properties below:
 *  - Output is free of tag delimiters (the actual security property).
 *  - Sanitization is IDEMPOTENT, which retires the old defect-A9 footgun where
 *    sanitizing twice double-escaped ampersands.
 */

/** The characters that can form markup, which sanitization must eliminate. */
const TAG_DELIMITERS = ['<', '>'];

/**
 * Characters that are common in human text and MUST survive sanitization
 * unchanged. Each of these used to be entity-encoded.
 */
const MUST_SURVIVE = ["'", '"', '/', '&'];

describe('sanitizeInput — Property 7: Sanitization eliminates markup', () => {
  it('removes every tag delimiter from arbitrary strings (Requirement 2.6)', () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const output = sanitizeInput(input);
        for (const ch of TAG_DELIMITERS) {
          expect(output.includes(ch)).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('removes markup even from strings dense with markup characters (Requirement 2.6)', () => {
    // Bias the generator toward the exact characters the property is about, so
    // inputs are saturated with markup rather than only incidentally containing
    // it. Mixed with arbitrary unicode to keep coverage broad.
    const markupHeavy = fc.stringOf(
      fc.constantFrom('<', '>', '"', "'", '/', '&', 'a', ' ', '\t', '\n'),
      { minLength: 0, maxLength: 200 },
    );

    fc.assert(
      fc.property(markupHeavy, (input) => {
        const output = sanitizeInput(input);
        for (const ch of TAG_DELIMITERS) {
          expect(output.includes(ch)).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('is idempotent for any input (retires the defect-A9 double-escape)', () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const once = sanitizeInput(input);
        expect(sanitizeInput(once)).toBe(once);
      }),
      { numRuns: 200 },
    );
  });

  it('is idempotent for markup-dense input', () => {
    const markupHeavy = fc.stringOf(
      fc.constantFrom('<', '>', '"', "'", '/', '&', 'a', ' ', '\t', '\n'),
      { minLength: 0, maxLength: 200 },
    );

    fc.assert(
      fc.property(markupHeavy, (input) => {
        const once = sanitizeInput(input);
        expect(sanitizeInput(once)).toBe(once);
      }),
      { numRuns: 200 },
    );
  });

  it('never emits an HTML entity for a character it did not receive as one', () => {
    // The concrete regression: no output may contain an escaped form of the
    // characters that used to be encoded.
    const entities = ['&amp;', '&lt;', '&gt;', '&quot;', '&#x27;', '&#x2F;'];
    fc.assert(
      fc.property(
        fc.stringOf(fc.constantFrom('<', '>', '"', "'", '/', 'a', ' '), { maxLength: 100 }),
        (input) => {
          const output = sanitizeInput(input);
          for (const entity of entities) {
            expect(output.includes(entity)).toBe(false);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('sanitizeInput — preserves ordinary human text', () => {
  it('leaves apostrophes, quotes, slashes, and ampersands unchanged', () => {
    for (const ch of MUST_SURVIVE) {
      expect(sanitizeInput(`a${ch}b`)).toBe(`a${ch}b`);
    }
  });

  it.each([
    ["Mom's dinner", "Mom's dinner"],
    ['O\u2019Brien', 'O\u2019Brien'],
    ['5/10 stars', '5/10 stars'],
    ['Sam & Alex', 'Sam & Alex'],
    ["Dad's BBQ 7/4", "Dad's BBQ 7/4"],
    ['Say "cheese"', 'Say "cheese"'],
  ])('round-trips %j unchanged', (input, expected) => {
    expect(sanitizeInput(input)).toBe(expected);
  });

  it('strips tags while keeping the surrounding text readable', () => {
    expect(sanitizeInput('<script>alert(1)</script>')).toBe('scriptalert(1)/script');
    expect(sanitizeInput("Mom's <b>best</b> pie")).toBe("Mom's bbest/b pie");
  });

  it('collapses whitespace runs and trims', () => {
    expect(sanitizeInput('  hello   world  ')).toBe('hello world');
    expect(sanitizeInput('line\none')).toBe('line one');
  });

  it('strips control characters', () => {
    expect(sanitizeInput('a\u0000b\u001Fc')).toBe('abc');
  });

  it('returns an empty string for empty or non-string input', () => {
    expect(sanitizeInput(null)).toBe('');
    expect(sanitizeInput(undefined)).toBe('');
    expect(sanitizeInput('')).toBe('');
    expect(sanitizeInput('   ')).toBe('');
  });
});
