import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  validateDataUrl,
  ALLOWED_DATA_URL_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
} from './securityValidator.js';

/**
 * Property-based test for base64 Data URL payload validation.
 *
 * Feature: snapit-optimization, Property 8: Payload validation agrees with the size limit
 * Validates: Requirements 2.7
 *
 * For any base64 image data URL, `validateDataUrl` reports valid EXACTLY when
 * the decoded size is at or below the 5 MB cap AND the MIME type is one of the
 * allowed types (JPEG, PNG, WebP). Any disallowed MIME type is reported invalid
 * regardless of size.
 */

/**
 * MIME types the data-URL validator must reject. Notably includes `image/jpg`
 * (the non-canonical spelling), `image/gif`, and non-image types — none of
 * which are in ALLOWED_DATA_URL_MIME_TYPES.
 */
const DISALLOWED_MIME_TYPES = [
  'image/jpg',
  'image/gif',
  'image/svg+xml',
  'image/bmp',
  'image/tiff',
  'image/heic',
  'text/plain',
  'application/octet-stream',
  'application/pdf',
];

/**
 * Builds a syntactically valid base64 payload whose decoded byte length is
 * exactly `n`. Uses the canonical base64 grouping rules (4 chars per 3 bytes,
 * with `=` padding for the trailing partial group) so that the validator's
 * decoded-size computation yields exactly `n`.
 *
 * @param {number} n - target decoded size in bytes (>= 0)
 * @returns {string} base64 string of decoded size `n`
 */
function base64OfDecodedSize(n) {
  const fullGroups = Math.floor(n / 3);
  const remainder = n % 3;
  let body = 'A'.repeat(fullGroups * 4);
  if (remainder === 1) {
    body += 'AA==';
  } else if (remainder === 2) {
    body += 'AAA=';
  }
  return body;
}

/** Assembles a full `data:<mime>;base64,<payload>` URL of a given decoded size. */
function makeDataUrl(mimeType, decodedSize) {
  return `data:${mimeType};base64,${base64OfDecodedSize(decodedSize)}`;
}

/**
 * Generates decoded sizes that cluster around the interesting regions: well
 * under the cap, exactly on the boundary, and just/clearly over it. This keeps
 * generated payloads bounded (~5 MB + 1 KB max) while still exercising both
 * sides of the size limit.
 */
const decodedSize = () =>
  fc.oneof(
    // Small payloads, comfortably under the cap.
    fc.integer({ min: 0, max: 8192 }),
    // Mid-range up to the cap.
    fc.integer({ min: 1, max: MAX_FILE_SIZE_BYTES }),
    // Tightly around the boundary (both sides).
    fc.integer({ min: MAX_FILE_SIZE_BYTES - 8, max: MAX_FILE_SIZE_BYTES + 8 }),
    // Clearly over the cap.
    fc.integer({ min: MAX_FILE_SIZE_BYTES + 1, max: MAX_FILE_SIZE_BYTES + 1024 }),
  );

/** Generates both allowed and disallowed MIME types. */
const anyMimeType = () =>
  fc.constantFrom(...ALLOWED_DATA_URL_MIME_TYPES, ...DISALLOWED_MIME_TYPES);

describe('validateDataUrl — Property 8: Payload validation agrees with the size limit', () => {
  it('reports valid exactly when size <= 5 MB AND MIME is JPEG/PNG/WebP (Requirement 2.7)', () => {
    fc.assert(
      fc.property(anyMimeType(), decodedSize(), (mimeType, size) => {
        const result = validateDataUrl(makeDataUrl(mimeType, size));

        const mimeAllowed = ALLOWED_DATA_URL_MIME_TYPES.includes(mimeType);
        const withinLimit = size <= MAX_FILE_SIZE_BYTES;
        const expectedValid = mimeAllowed && withinLimit;

        // valid IFF (MIME allowed AND size within the cap).
        expect(result.valid).toBe(expectedValid);

        // Disallowed MIME types are invalid regardless of size.
        if (!mimeAllowed) {
          expect(result.valid).toBe(false);
        }

        // On success the reported mimeType echoes the allowed input.
        if (expectedValid) {
          expect(result.mimeType).toBe(mimeType);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('rejects disallowed MIME types even when the payload is tiny (Requirement 2.7)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DISALLOWED_MIME_TYPES),
        fc.integer({ min: 0, max: 4096 }),
        (mimeType, size) => {
          const result = validateDataUrl(makeDataUrl(mimeType, size));
          expect(result.valid).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects oversized payloads even for allowed MIME types (Requirement 2.7)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALLOWED_DATA_URL_MIME_TYPES),
        fc.integer({ min: MAX_FILE_SIZE_BYTES + 1, max: MAX_FILE_SIZE_BYTES + 1024 }),
        (mimeType, size) => {
          const result = validateDataUrl(makeDataUrl(mimeType, size));
          expect(result.valid).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
