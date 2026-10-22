/**
 * Cheap gates that run after the ID token is verified and before any Firestore read.
 *
 * Firebase sign-up is open, so a verified token proves only that the caller has SOME
 * account in the project. Every request that reaches Firestore costs reads against
 * the Spark plan's daily quota, so these refuse unwanted traffic first:
 *
 *  - `isEmailAllowed`: an optional allowlist of account emails (`ALLOWED_EMAILS`).
 *  - `checkRateLimit`: a per-uid request budget.
 *  - `isDuplicateEvent` / `rememberEvent`: the same event from the same caller is
 *    sent once per `DEDUPE_TTL_SECONDS`.
 */

/** Requests one uid may make per `RATE_LIMIT_PERIOD_MS`. Mirrors `[[ratelimits]]`. */
export const RATE_LIMIT = 30;
export const RATE_LIMIT_PERIOD_MS = 60_000;

/** How long a delivered event is remembered, so a repeat is a no-op. */
export const DEDUPE_TTL_SECONDS = 60;

/** Most entries an in-memory map holds before expired ones are swept. */
const MEMORY_SWEEP_THRESHOLD = 1000;

/** Synthetic origin for dedupe cache keys. Never fetched; only used as a cache key. */
const DEDUPE_KEY_ORIGIN = 'https://dedupe.snapit-notify.invalid';

/**
 * Parses `ALLOWED_EMAILS`: comma-separated, trimmed, lower-cased, blanks dropped.
 *
 * @param {unknown} raw
 * @returns {Set<string>} empty means every account is allowed
 */
export function parseAllowedEmails(raw) {
  if (typeof raw !== 'string') return new Set();
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== '')
  );
}

/**
 * Whether a caller's token email passes the allowlist. An empty allowlist allows
 * everyone. `email_verified` is not consulted: the allowlist names the two accounts
 * that may use the relay, and those accounts are not required to verify.
 *
 * @param {Set<string>} allowed from `parseAllowedEmails`
 * @param {unknown} email the token's `email` claim
 * @returns {boolean}
 */
export function isEmailAllowed(allowed, email) {
  if (allowed.size === 0) return true;
  return typeof email === 'string' && allowed.has(email.trim().toLowerCase());
}

/** Drops expired entries once a map grows past the sweep threshold. */
function sweepExpired(map, nowMs, expiresAtOf) {
  if (map.size < MEMORY_SWEEP_THRESHOLD) return;
  for (const [key, value] of map) {
    if (expiresAtOf(value) <= nowMs) map.delete(key);
  }
}

/** uid -> { windowStart, count }, per isolate. */
const rateWindows = new Map();

/**
 * Fixed-window limiter for when no rate-limit binding is configured. Per isolate,
 * so it bounds a burst hitting one isolate rather than giving a global guarantee.
 *
 * @param {string} uid
 * @param {number} nowMs
 * @returns {boolean} whether the request may proceed
 */
export function memoryRateLimit(uid, nowMs) {
  sweepExpired(rateWindows, nowMs, (entry) => entry.windowStart + RATE_LIMIT_PERIOD_MS);
  const entry = rateWindows.get(uid);
  if (!entry || nowMs - entry.windowStart >= RATE_LIMIT_PERIOD_MS) {
    rateWindows.set(uid, { windowStart: nowMs, count: 1 });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count += 1;
  return true;
}

/**
 * Per-uid rate limit: the `NOTIFY_RATE_LIMITER` binding when configured, otherwise
 * the in-memory limiter. A binding that throws fails open to the in-memory limiter,
 * so a rate-limiter outage does not stop notifications.
 *
 * @param {{ NOTIFY_RATE_LIMITER?: { limit: (opts: { key: string }) => Promise<{ success: boolean }> } }} env
 * @param {string} uid
 * @param {number} [nowMs]
 * @returns {Promise<boolean>} whether the request may proceed
 */
export async function checkRateLimit(env, uid, nowMs = Date.now()) {
  const binding = env && env.NOTIFY_RATE_LIMITER;
  if (binding && typeof binding.limit === 'function') {
    try {
      const { success } = await binding.limit({ key: uid });
      return success === true;
    } catch (error) {
      console.warn('Rate limiter binding failed, using the in-memory limiter:', error.message);
    }
  }
  return memoryRateLimit(uid, nowMs);
}

/** dedupe key -> expiresAtMs, per isolate. */
const recentEvents = new Map();

/** The edge cache, or null where the Cache API does not exist. */
function edgeCache() {
  return typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
}

/** The synthetic cache-key URL for one caller's event. */
export function dedupeKey(callerUid, type, id) {
  return `${DEDUPE_KEY_ORIGIN}/${encodeURIComponent(callerUid)}/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
}

/**
 * Whether this caller already had this event delivered within the TTL. Checks the
 * in-memory record first, then the edge cache. A cache error counts as "not seen",
 * so a cache outage can cost a repeat push but never drop a first one.
 *
 * @param {string} key from `dedupeKey`
 * @param {number} [nowMs]
 * @returns {Promise<boolean>}
 */
export async function isDuplicateEvent(key, nowMs = Date.now()) {
  const expiresAt = recentEvents.get(key);
  if (expiresAt !== undefined) {
    if (expiresAt > nowMs) return true;
    recentEvents.delete(key);
  }
  const cache = edgeCache();
  if (!cache) return false;
  try {
    return Boolean(await cache.match(new Request(key)));
  } catch (error) {
    console.warn('Dedupe cache lookup failed:', error.message);
    return false;
  }
}

/**
 * Records a delivered event for `DEDUPE_TTL_SECONDS`, in memory and in the edge cache.
 *
 * @param {string} key from `dedupeKey`
 * @param {number} [nowMs]
 */
export async function rememberEvent(key, nowMs = Date.now()) {
  sweepExpired(recentEvents, nowMs, (expiresAt) => expiresAt);
  recentEvents.set(key, nowMs + DEDUPE_TTL_SECONDS * 1000);
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.put(
      new Request(key),
      new Response('1', { headers: { 'Cache-Control': `max-age=${DEDUPE_TTL_SECONDS}` } })
    );
  } catch (error) {
    console.warn('Dedupe cache write failed:', error.message);
  }
}

/** Clears the in-memory limiter and dedupe records. Exposed for tests. */
export function resetGuardState() {
  rateWindows.clear();
  recentEvents.clear();
}
