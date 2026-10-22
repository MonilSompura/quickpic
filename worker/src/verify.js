/**
 * Firebase ID token verification.
 *
 * This is the Worker's only gate. Everything behind it — reading Firestore with a
 * service account, sending FCM messages — runs with privileges the caller does not
 * have, so if this is wrong the endpoint becomes an open relay that anyone can use to
 * push notifications into the project.
 *
 * Verification is deliberately split in two:
 *
 *  - `validateIdTokenClaims` is PURE. Every rule that decides whether a token is
 *    acceptable (issuer, audience, expiry, subject) lives there, with no network and
 *    no crypto, so all of it is directly unit-testable. Security checks that can only
 *    be exercised through a live network call tend not to be exercised at all.
 *  - `verifyIdToken` adds the signature check, which needs Google's public keys.
 *
 * The keys come from the JWK endpoint rather than the x509 one. Both are published;
 * the x509 variant hands back PEM certificates, and extracting a public key from a
 * certificate means parsing ASN.1 by hand because WebCrypto cannot import an x509
 * cert. The JWK form imports directly.
 */

/** Where Google publishes the public keys for Firebase ID tokens, in JWK form. */
const JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/**
 * Tolerance, in seconds, for clock differences between Google's signing servers and
 * the Cloudflare edge. Without it, a token issued a moment ago can look as though it
 * was issued in the future and be rejected.
 */
const CLOCK_SKEW_SECONDS = 60;

/** Fallback lifetime for a cached key set when the response carries no `max-age`. */
const DEFAULT_JWK_TTL_SECONDS = 3600;

/**
 * In-memory key cache, scoped to the Worker isolate.
 *
 * Google rotates these keys infrequently and the response is explicitly cacheable, so
 * re-fetching per request would add a round-trip to every notification for no benefit.
 * A cold isolate simply fetches once.
 *
 * @type {{ keys: Record<string, CryptoKey>, expiresAt: number } | null}
 */
let jwkCache = null;

/** Decodes a base64url segment into bytes. */
function base64UrlToBytes(segment) {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  // `atob` requires the padding that base64url omits.
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Decodes a base64url segment into a UTF-8 string. */
function base64UrlToString(segment) {
  // TextDecoder rather than `atob` alone: `atob` yields a binary string, which mangles
  // any multi-byte character — a display name with an accent or an emoji would corrupt.
  return new TextDecoder().decode(base64UrlToBytes(segment));
}

/**
 * Splits a JWT into its parts without verifying anything.
 *
 * @param {string} token
 * @returns {{ header: object, payload: object, signedData: Uint8Array, signature: Uint8Array }}
 * @throws {Error} when the token is not three well-formed base64url segments of JSON
 */
export function decodeJwt(token) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('Missing token');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed token: expected three segments');
  }

  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlToString(parts[0]));
    payload = JSON.parse(base64UrlToString(parts[1]));
  } catch {
    throw new Error('Malformed token: segments are not valid JSON');
  }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
    throw new Error('Malformed token: segments are not objects');
  }

  return {
    header,
    payload,
    signedData: new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    signature: base64UrlToBytes(parts[2]),
  };
}

/**
 * Checks every non-cryptographic rule a Firebase ID token must satisfy.
 *
 * Pure: no network, no crypto, no clock of its own — `nowSeconds` is passed in so
 * expiry behaviour is testable at an exact instant rather than by sleeping.
 *
 * A valid signature alone is NOT enough. Google signs tokens for every Firebase
 * project with the same keys, so a token minted for somebody else's project carries a
 * perfectly valid signature. The `aud` and `iss` checks are what tie a token to THIS
 * project; without them the endpoint would accept a token from any Firebase app in the
 * world.
 *
 * @param {object} payload decoded (unverified) claims
 * @param {string} projectId the Firebase project this Worker serves
 * @param {number} nowSeconds current time, in epoch seconds
 * @returns {{ valid: boolean, error?: string, uid?: string, email?: string }}
 */
export function validateIdTokenClaims(payload, projectId, nowSeconds) {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'Token has no claims' };
  }
  if (typeof projectId !== 'string' || projectId === '') {
    return { valid: false, error: 'Worker is misconfigured: no project id' };
  }

  if (payload.aud !== projectId) {
    return { valid: false, error: 'Token audience does not match this project' };
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    return { valid: false, error: 'Token issuer is not Firebase Auth for this project' };
  }

  const exp = Number(payload.exp);
  if (!Number.isFinite(exp)) {
    return { valid: false, error: 'Token has no expiry' };
  }
  if (exp + CLOCK_SKEW_SECONDS <= nowSeconds) {
    return { valid: false, error: 'Token has expired' };
  }

  const iat = Number(payload.iat);
  if (!Number.isFinite(iat)) {
    return { valid: false, error: 'Token has no issued-at time' };
  }
  if (iat - CLOCK_SKEW_SECONDS > nowSeconds) {
    return { valid: false, error: 'Token was issued in the future' };
  }

  // `sub` is the uid. A token without one identifies nobody, so there would be no
  // way to decide what the caller is allowed to do.
  const uid = payload.sub;
  if (typeof uid !== 'string' || uid === '') {
    return { valid: false, error: 'Token has no subject' };
  }

  // `email` is optional (phone or anonymous accounts have none); it is passed through
  // for the relay's allowlist and is never used to identify the caller.
  const email = typeof payload.email === 'string' ? payload.email : '';

  return { valid: true, uid, email };
}

/**
 * Loads Google's signing keys, importing each into a WebCrypto key.
 *
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<Record<string, CryptoKey>>} keyed by `kid`
 */
async function loadSigningKeys(fetchImpl) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (jwkCache && jwkCache.expiresAt > nowSeconds) {
    return jwkCache.keys;
  }

  const response = await fetchImpl(JWK_URL);
  if (!response.ok) {
    throw new Error(`Could not load Google signing keys (HTTP ${response.status})`);
  }
  const body = await response.json();
  if (!body || !Array.isArray(body.keys)) {
    throw new Error('Google signing key response had no keys');
  }

  const keys = {};
  await Promise.all(
    body.keys.map(async (jwk) => {
      if (!jwk || typeof jwk.kid !== 'string') {
        return;
      }
      keys[jwk.kid] = await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
    })
  );

  // Respect the endpoint's own cache lifetime so a key rotation is picked up.
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAge = /max-age=(\d+)/.exec(cacheControl);
  const ttl = maxAge ? Number(maxAge[1]) : DEFAULT_JWK_TTL_SECONDS;
  jwkCache = { keys, expiresAt: nowSeconds + Math.max(60, ttl) };

  return keys;
}

/**
 * Fully verifies a Firebase ID token and returns the caller's identity.
 *
 * @param {string} token the bearer token from the request
 * @param {string} projectId the Firebase project this Worker serves
 * @param {typeof fetch} [fetchImpl] injectable for tests
 * @returns {Promise<{ uid: string, email: string }>} the verified uid, and the
 *   token's `email` claim ('' when absent)
 * @throws {Error} when the token is malformed, unsigned, wrongly signed, or fails any claim
 */
export async function verifyIdToken(token, projectId, fetchImpl = fetch) {
  const { header, payload, signedData, signature } = decodeJwt(token);

  // Pin the algorithm. Accepting whatever the token asks for is the classic JWT
  // vulnerability: a token declaring `alg: none`, or a symmetric algorithm keyed on
  // the public key, would otherwise verify.
  if (header.alg !== 'RS256') {
    throw new Error(`Unexpected token algorithm: ${header.alg}`);
  }
  if (typeof header.kid !== 'string' || header.kid === '') {
    throw new Error('Token has no key id');
  }

  const keys = await loadSigningKeys(fetchImpl);
  const key = keys[header.kid];
  if (!key) {
    throw new Error('Token was signed with an unknown key');
  }

  const signatureValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signature,
    signedData
  );
  if (!signatureValid) {
    throw new Error('Token signature is invalid');
  }

  // Claims are checked only AFTER the signature, so an attacker cannot learn which
  // claim they got wrong by probing with unsigned tokens.
  const claims = validateIdTokenClaims(payload, projectId, Math.floor(Date.now() / 1000));
  if (!claims.valid) {
    throw new Error(claims.error);
  }

  return { uid: claims.uid, email: claims.email };
}

/** Clears the cached signing keys. Exposed for tests. */
export function resetSigningKeyCache() {
  jwkCache = null;
}
