/**
 * Service-account authentication for Google APIs.
 *
 * The Worker needs to act as the project itself: read Firestore past the security
 * rules, and send FCM messages. That requires an OAuth access token minted from a
 * service account key, which is done by signing a JWT assertion and exchanging it at
 * Google's token endpoint.
 *
 * Cloudflare Workers have no Node crypto and no `googleapis` library, so the JWT is
 * signed with WebCrypto directly. That is the whole reason this file exists rather
 * than a dependency.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/**
 * Scopes requested for the access token.
 *
 * Exactly the two capabilities the Worker uses, and no more: send messages, and read
 * and write Firestore documents. `cloud-platform` would be far easier to ask for and
 * would grant the Worker authority over the entire Google Cloud project.
 */
const SCOPES = [
  'https://www.googleapis.com/auth/firebase.messaging',
  'https://www.googleapis.com/auth/datastore',
].join(' ');

/** Lifetime requested for the assertion and the resulting token, in seconds. */
const TOKEN_LIFETIME_SECONDS = 3600;

/**
 * Re-mint this many seconds before expiry, so a token cannot lapse between the check
 * and the API call that uses it.
 */
const EXPIRY_SKEW_SECONDS = 300;

/**
 * Cached access token, scoped to the Worker isolate.
 *
 * Without this, every notification would pay for an RSA signature plus a round-trip to
 * Google's token endpoint before doing any real work. The token is valid for an hour.
 *
 * @type {{ token: string, expiresAt: number, clientEmail: string, projectId: string } | null}
 */
let tokenCache = null;

/** Encodes bytes or a string as base64url, which is what JWT segments use. */
function base64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Imports a service account's PEM private key for signing.
 *
 * @param {string} pem the `private_key` field from the service account JSON
 * @returns {Promise<CryptoKey>}
 */
async function importPrivateKey(pem) {
  if (typeof pem !== 'string' || !pem.includes('PRIVATE KEY')) {
    throw new Error('Service account private key is missing or not in PEM form');
  }
  // Service account JSON stores the key with literal "\n" sequences when it has been
  // through an environment variable, so accept both those and real newlines.
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '');

  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return crypto.subtle.importKey(
    'pkcs8',
    bytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Parses the service account JSON held in a Worker secret.
 *
 * @param {string} raw
 * @returns {{ client_email: string, private_key: string, project_id?: string }}
 */
export function parseServiceAccount(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('SERVICE_ACCOUNT_JSON secret is not set');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('SERVICE_ACCOUNT_JSON is not valid JSON');
  }
  if (!parsed || typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
    throw new Error('SERVICE_ACCOUNT_JSON is missing client_email or private_key');
  }
  return parsed;
}

/**
 * Builds the signed JWT assertion Google exchanges for an access token.
 *
 * @param {{ client_email: string, private_key: string }} serviceAccount
 * @param {number} nowSeconds
 * @returns {Promise<string>}
 */
async function buildAssertion(serviceAccount, nowSeconds) {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: SCOPES,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + TOKEN_LIFETIME_SECONDS,
    })
  );

  const key = await importPrivateKey(serviceAccount.private_key);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${claims}`)
  );

  return `${header}.${claims}.${base64Url(signature)}`;
}

/**
 * Returns a valid access token for the service account, minting one if needed.
 *
 * @param {string} serviceAccountJson the raw secret
 * @param {typeof fetch} [fetchImpl] injectable for tests
 * @param {string} [expectedProjectId] the Worker target project
 * @returns {Promise<string>}
 */
export async function getAccessToken(
  serviceAccountJson,
  fetchImpl = fetch,
  expectedProjectId = ''
) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const serviceAccount = parseServiceAccount(serviceAccountJson);

  // A key from another project can still mint a perfectly valid OAuth token. The
  // failure only appears later as Firestore/FCM permission errors, which used to be
  // swallowed into "no registered devices". Fail here, naming the configuration
  // mismatch in Worker logs before any request is attempted.
  if (
    expectedProjectId &&
    serviceAccount.project_id &&
    serviceAccount.project_id !== expectedProjectId
  ) {
    throw new Error(
      `SERVICE_ACCOUNT_JSON belongs to ${serviceAccount.project_id}, expected ${expectedProjectId}`
    );
  }

  const cacheProject = serviceAccount.project_id || expectedProjectId || '';
  if (
    tokenCache &&
    tokenCache.clientEmail === serviceAccount.client_email &&
    tokenCache.projectId === cacheProject &&
    tokenCache.expiresAt - EXPIRY_SKEW_SECONDS > nowSeconds
  ) {
    return tokenCache.token;
  }

  const assertion = await buildAssertion(serviceAccount, nowSeconds);

  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Could not obtain an access token (HTTP ${response.status}) ${detail}`.trim());
  }

  const body = await response.json();
  if (!body || typeof body.access_token !== 'string') {
    throw new Error('Access token response contained no token');
  }

  const expiresIn = Number(body.expires_in) || TOKEN_LIFETIME_SECONDS;
  tokenCache = {
    token: body.access_token,
    expiresAt: nowSeconds + expiresIn,
    clientEmail: serviceAccount.client_email,
    projectId: cacheProject,
  };
  return body.access_token;
}

/** Clears the cached access token. Exposed for tests. */
export function resetAccessTokenCache() {
  tokenCache = null;
}
