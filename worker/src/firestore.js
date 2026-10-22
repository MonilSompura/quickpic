/**
 * Firestore REST access for the Worker.
 *
 * Cloudflare Workers cannot run the Firebase Admin SDK, so documents are read over
 * the REST API with the service account's access token. Firestore's REST
 * representation wraps every field in a type tag (`{ stringValue: 'x' }`), so the
 * decoding helpers below exist to turn that back into plain JavaScript. They are pure
 * and exported so the shape handling is testable without a network.
 */

const FIRESTORE_HOST = 'https://firestore.googleapis.com/v1';

/**
 * Unwraps one Firestore REST value into a plain JavaScript value.
 *
 * Returns `undefined` for a type this app never stores, rather than guessing — a
 * silent wrong guess in a security decision (like reading `memberIds`) would be worse
 * than an obvious absence.
 *
 * @param {object|undefined} value
 * @returns {*}
 */
export function decodeValue(value) {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) {
    const values = value.arrayValue && Array.isArray(value.arrayValue.values)
      ? value.arrayValue.values
      : [];
    return values.map(decodeValue);
  }
  if ('mapValue' in value) {
    return decodeFields(value.mapValue && value.mapValue.fields);
  }
  return undefined;
}

/**
 * Unwraps a Firestore REST `fields` object into a plain object.
 *
 * @param {object|undefined} fields
 * @returns {Record<string, *>}
 */
export function decodeFields(fields) {
  if (!fields || typeof fields !== 'object') {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = decodeValue(value);
  }
  return out;
}

/**
 * Reads a single document.
 *
 * @param {object} ctx
 * @param {string} ctx.projectId
 * @param {string} ctx.accessToken
 * @param {typeof fetch} [ctx.fetchImpl]
 * @param {string} path e.g. `snaps/abc123`
 * @returns {Promise<Record<string, *>|null>} decoded fields, or null when absent
 */
export async function getDocument({ projectId, accessToken, fetchImpl = fetch }, path) {
  const url = `${FIRESTORE_HOST}/projects/${projectId}/databases/(default)/documents/${path}`;
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Firestore read of ${path} failed (HTTP ${response.status})`);
  }

  const body = await response.json();
  return decodeFields(body && body.fields);
}

/**
 * Removes values from an array field, best-effort.
 *
 * Uses the `:commit` endpoint with a field transform rather than a plain PATCH,
 * because a PATCH would need the whole array and would clobber a token the device
 * registered in the meantime. The transform removes exactly the named entries.
 *
 * @param {object} ctx as `getDocument`
 * @param {string} path document path
 * @param {string} field field name
 * @param {string[]} values values to remove
 * @returns {Promise<boolean>} whether the write succeeded
 */
export async function removeFromArray({ projectId, accessToken, fetchImpl = fetch }, path, field, values) {
  if (!Array.isArray(values) || values.length === 0) {
    return true;
  }

  const url = `${FIRESTORE_HOST}/projects/${projectId}/databases/(default)/documents:commit`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          transform: {
            document: `projects/${projectId}/databases/(default)/documents/${path}`,
            fieldTransforms: [
              {
                fieldPath: field,
                removeAllFromArray: { values: values.map((value) => ({ stringValue: value })) },
              },
            ],
          },
        },
      ],
    }),
  });

  return response.ok;
}

/**
 * Runs a structured query against the root collection set.
 *
 * @param {object} ctx as `getDocument`
 * @param {object} structuredQuery a Firestore REST `StructuredQuery`
 * @returns {Promise<Array<{ id: string, updateTime: string, data: Record<string, *> }>>}
 */
export async function runQuery({ projectId, accessToken, fetchImpl = fetch }, structuredQuery) {
  const url = `${FIRESTORE_HOST}/projects/${projectId}/databases/(default)/documents:runQuery`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!response.ok) {
    throw new Error(`Firestore query failed (HTTP ${response.status})`);
  }
  return decodeQueryResponse(await response.json());
}

/**
 * Turns a `runQuery` response (an array of `{ document?, readTime }`) into plain
 * documents. Entries without a document — the trailing read-time marker — are dropped.
 *
 * @param {Array<object>|null} body
 * @returns {Array<{ id: string, updateTime: string, data: Record<string, *> }>}
 */
export function decodeQueryResponse(body) {
  if (!Array.isArray(body)) {
    return [];
  }
  const out = [];
  for (const entry of body) {
    const document = entry && entry.document;
    if (!document || typeof document.name !== 'string') {
      continue;
    }
    out.push({
      id: document.name.slice(document.name.lastIndexOf('/') + 1),
      updateTime: typeof document.updateTime === 'string' ? document.updateTime : '',
      data: decodeFields(document.fields),
    });
  }
  return out;
}

/**
 * Writes the given (already REST-encoded) fields onto a document, but only if the
 * document has not changed since `updateTime`. Other fields are left untouched.
 *
 * The precondition is what makes a claim exclusive: two overlapping runs that both
 * read the same document can both try, and exactly one succeeds.
 *
 * @param {object} ctx as `getDocument`
 * @param {string} path document path
 * @param {Record<string, object>} fields REST-encoded values, e.g. `{ x: { timestampValue } }`
 * @param {string} updateTime the `updateTime` the caller read
 * @returns {Promise<boolean>} whether the write was applied
 */
export async function updateFieldsIfUnchanged(
  { projectId, accessToken, fetchImpl = fetch },
  path,
  fields,
  updateTime
) {
  const url = `${FIRESTORE_HOST}/projects/${projectId}/databases/(default)/documents:commit`;
  const write = {
    update: {
      name: `projects/${projectId}/databases/(default)/documents/${path}`,
      fields,
    },
    updateMask: { fieldPaths: Object.keys(fields) },
    // Without a known updateTime, at least require the document to still exist, so a
    // claim never resurrects a deleted note as a stub.
    currentDocument: updateTime ? { updateTime } : { exists: true },
  };
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes: [write] }),
  });
  return response.ok;
}
