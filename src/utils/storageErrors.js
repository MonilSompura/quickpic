/**
 * Recognises a failure of the browser's IndexedDB storage, as raised by the
 * browser itself or by a Firebase SDK that keeps state there.
 *
 * Covers the raw browser errors ("Failed to execute 'transaction' on
 * 'IDBDatabase': The database connection is closing"), the Auth SDK's own
 * "Database is closing/hidden", Firebase's IndexedDB error codes
 * (`app/idb-open`, `messaging/indexed-db-unsupported`, …), and an
 * `auth/internal-error` whose message names an IndexedDB failure.
 */

const INDEXED_DB_MESSAGE =
  /IDBDatabase|IndexedDB|database connection is closing|Database is closing\/hidden/i;

const INDEXED_DB_CODE = /(^|\/)(idb-|indexed-?db)/i;

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isIndexedDbError(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = typeof error.code === 'string' ? error.code : '';
  if (INDEXED_DB_CODE.test(code)) {
    return true;
  }
  const message = typeof error.message === 'string' ? error.message : '';
  return INDEXED_DB_MESSAGE.test(message);
}
