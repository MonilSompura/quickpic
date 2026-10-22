import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { mimeOfDataUrl, snapFileName } from './downloadImage';

const snap = { senderName: 'Alex', createdAt: '2024-05-01T12:34:56.000Z' };

describe('mimeOfDataUrl', () => {
  it('reads known image MIME types case-insensitively', () => {
    expect(mimeOfDataUrl('data:image/webp;base64,AAAA')).toBe('image/webp');
    expect(mimeOfDataUrl('data:IMAGE/PNG;base64,AAAA')).toBe('image/png');
    expect(mimeOfDataUrl('data:image/jpeg;base64,AAAA')).toBe('image/jpeg');
  });

  it('defaults to image/jpeg for absent, unknown, or non-string input', () => {
    expect(mimeOfDataUrl('data:image/gif;base64,AAAA')).toBe('image/jpeg');
    expect(mimeOfDataUrl('https://example.com/a.webp')).toBe('image/jpeg');
    expect(mimeOfDataUrl('')).toBe('image/jpeg');
    expect(mimeOfDataUrl(undefined)).toBe('image/jpeg');
    expect(mimeOfDataUrl(42)).toBe('image/jpeg');
  });
});

describe('snapFileName', () => {
  it('uses the payload extension', () => {
    expect(snapFileName(snap, 'data:image/webp;base64,AAAA')).toMatch(/\.webp$/);
    expect(snapFileName(snap, 'data:image/png;base64,AAAA')).toMatch(/\.png$/);
    expect(snapFileName(snap, 'data:image/jpeg;base64,AAAA')).toMatch(/\.jpg$/);
  });

  it('falls back to .jpg without a payload', () => {
    expect(snapFileName(snap)).toMatch(/^quickpic-Alex-2024-05-01-12-34-56\.jpg$/);
  });
});

describe('Feature: snapit-perf-ux-polish, Property 7: Saved file MIME and extension match the payload', () => {
  // **Validates: Requirements 2.11**
  const EXT = { jpeg: 'jpg', webp: 'webp', png: 'png' };
  const randomCase = (s) =>
    fc
      .array(fc.boolean(), { minLength: s.length, maxLength: s.length })
      .map((flags) => [...s].map((ch, i) => (flags[i] ? ch.toUpperCase() : ch)).join(''));
  const subtype = fc.constantFrom('jpeg', 'webp', 'png', 'gif', 'svg+xml', 'bmp', 'x-icon', 'jpg');
  const dataUrl = fc
    .record({
      sub: subtype,
      base64: fc.boolean(),
      body: fc.base64String({ maxLength: 16 }),
    })
    .chain(({ sub, base64, body }) =>
      fc
        .tuple(randomCase('data:image/'), randomCase(sub), randomCase(';base64,'))
        .map(([head, s, sep]) => ({
          sub,
          base64,
          url: `${head}${s}${base64 ? sep : ','}${body}`,
        }))
    );

  it('allowlisted payloads keep their MIME and extension; others fall back to jpeg/.jpg', () => {
    fc.assert(
      fc.property(dataUrl, ({ sub, base64, url }) => {
        const allowed = base64 && Object.hasOwn(EXT, sub);
        const expectedMime = allowed ? `image/${sub}` : 'image/jpeg';
        const expectedExt = allowed ? EXT[sub] : 'jpg';
        expect(mimeOfDataUrl(url)).toBe(expectedMime);
        expect(snapFileName(snap, url).endsWith(`.${expectedExt}`)).toBe(true);
      }),
      { numRuns: 200 }
    );
  });

  it('non-data-URL strings fall back to jpeg/.jpg', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !/^data:/i.test(s)),
        (s) => {
          expect(mimeOfDataUrl(s)).toBe('image/jpeg');
          expect(snapFileName(snap, s).endsWith('.jpg')).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });
});
