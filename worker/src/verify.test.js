import { describe, it, expect } from 'vitest';
import { decodeJwt, validateIdTokenClaims } from './verify.js';

/**
 * Claim validation for Firebase ID tokens.
 *
 * These are the checks that tie a token to THIS Firebase project. A valid signature is
 * not sufficient on its own: Google signs the ID tokens of every Firebase project in
 * the world with the same key set, so a token minted for someone else's app carries a
 * perfectly good signature. `aud` and `iss` are the only things standing between this
 * endpoint and any Firebase user anywhere.
 *
 * The signature check itself lives in `verifyIdToken` and needs Google's live keys; it
 * is exercised in production rather than here. Everything that can be decided from the
 * claims alone is decided by this pure function, which is why it is testable at all.
 */

const PROJECT_ID = 'memory-it-b2b35';
const NOW = 1_800_000_000;

/** A full set of valid claims, for tests to spread and override. */
function validClaims(overrides = {}) {
  return {
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    sub: 'alice',
    iat: NOW - 60,
    exp: NOW + 3540,
    ...overrides,
  };
}

function base64Url(value) {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('validateIdTokenClaims', () => {
  it('accepts a well-formed token for this project and returns the uid', () => {
    expect(validateIdTokenClaims(validClaims(), PROJECT_ID, NOW)).toEqual({
      valid: true,
      uid: 'alice',
      email: '',
    });
  });

  it('passes the email claim through, whether or not it is verified', () => {
    const claims = validClaims({ email: 'Alice@Example.com', email_verified: false });
    expect(validateIdTokenClaims(claims, PROJECT_ID, NOW)).toEqual({
      valid: true,
      uid: 'alice',
      email: 'Alice@Example.com',
    });
  });

  // The attack this blocks: sign up for any Firebase project, get a real token, and
  // post it here. Without the audience check it would be accepted.
  it("rejects a token issued for a different project", () => {
    const result = validateIdTokenClaims(
      validClaims({ aud: 'someone-elses-project' }),
      PROJECT_ID,
      NOW
    );
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/audience/i);
  });

  it('rejects a token from a non-Firebase issuer', () => {
    const result = validateIdTokenClaims(
      validClaims({ iss: 'https://evil.example.com/' }),
      PROJECT_ID,
      NOW
    );
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/issuer/i);
  });

  it('rejects an expired token', () => {
    const result = validateIdTokenClaims(validClaims({ exp: NOW - 3600 }), PROJECT_ID, NOW);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/expired/i);
  });

  // Clock skew between Google's signing servers and the Cloudflare edge would otherwise
  // reject tokens that only just expired, or were issued a second "in the future".
  it('tolerates a small amount of clock skew at both ends', () => {
    expect(validateIdTokenClaims(validClaims({ exp: NOW - 30 }), PROJECT_ID, NOW).valid).toBe(true);
    expect(validateIdTokenClaims(validClaims({ iat: NOW + 30 }), PROJECT_ID, NOW).valid).toBe(true);
  });

  it('rejects a token issued well into the future', () => {
    const result = validateIdTokenClaims(validClaims({ iat: NOW + 7200 }), PROJECT_ID, NOW);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/future/i);
  });

  it.each([
    ['no subject', { sub: undefined }],
    ['a blank subject', { sub: '' }],
    ['no expiry', { exp: undefined }],
    ['no issued-at', { iat: undefined }],
  ])('rejects a token with %s', (_label, overrides) => {
    expect(validateIdTokenClaims(validClaims(overrides), PROJECT_ID, NOW).valid).toBe(false);
  });

  it.each([
    ['null claims', null],
    ['a non-object', 'not-an-object'],
  ])('rejects %s', (_label, payload) => {
    expect(validateIdTokenClaims(payload, PROJECT_ID, NOW).valid).toBe(false);
  });

  // A Worker deployed without FIREBASE_PROJECT_ID must fail closed. Failing open would
  // make the audience check vacuous and accept every token.
  it('rejects everything when the Worker has no project id configured', () => {
    expect(validateIdTokenClaims(validClaims(), '', NOW).valid).toBe(false);
    expect(validateIdTokenClaims(validClaims(), undefined, NOW).valid).toBe(false);
  });
});

describe('decodeJwt', () => {
  it('splits a token into header, claims and signature', () => {
    const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
    const payload = base64Url(JSON.stringify(validClaims()));
    const { header: h, payload: p, signature } = decodeJwt(`${header}.${payload}.AAAA`);

    expect(h).toEqual({ alg: 'RS256', kid: 'k1' });
    expect(p.sub).toBe('alice');
    expect(signature).toBeInstanceOf(Uint8Array);
  });

  // Names and captions are user text and routinely contain accents or emoji. Decoding
  // with `atob` alone mangles any multi-byte character.
  it('decodes multi-byte characters correctly', () => {
    const claims = validClaims({ name: 'Zoé 😀' });
    // btoa cannot take multi-byte input directly, so encode as UTF-8 bytes first.
    const utf8 = new TextEncoder().encode(JSON.stringify(claims));
    let binary = '';
    utf8.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    const token = `${base64Url(JSON.stringify({ alg: 'RS256' }))}.${base64Url(binary)}.AAAA`;

    expect(decodeJwt(token).payload.name).toBe('Zoé 😀');
  });

  it.each([
    ['an empty string', ''],
    ['a non-string', null],
    ['two segments', 'a.b'],
    ['four segments', 'a.b.c.d'],
    ['segments that are not JSON', `${base64Url('nope')}.${base64Url('nope')}.AAAA`],
  ])('throws on %s', (_label, token) => {
    expect(() => decodeJwt(token)).toThrow();
  });
});
