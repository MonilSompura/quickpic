import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The request handler end to end, with token verification and the Google access
 * token stubbed and Firestore/FCM served by a fake `fetch`. Covers the wiring the
 * pure modules cannot: request shapes, status codes, the FCM payload that actually
 * goes out, and dead-token pruning for the new event types.
 */

// `uid:<uid>` verifies as that uid with email `<uid>@example.com`; `uid:<uid>:noemail`
// verifies with no email claim.
vi.mock('./verify.js', () => ({
  verifyIdToken: vi.fn(async (token) => {
    if (!token.startsWith('uid:')) throw new Error('bad token');
    const [uid, flag] = token.slice(4).split(':');
    return { uid, email: flag === 'noemail' ? '' : `${uid}@example.com` };
  }),
}));
vi.mock('./google.js', () => ({ getAccessToken: vi.fn(async () => 'access-token') }));

const { default: worker } = await import('./index.js');
const { getAccessToken } = await import('./google.js');
const { RATE_LIMIT, resetGuardState } = await import('./guard.js');

const ENV = { FIREBASE_PROJECT_ID: 'p1', SERVICE_ACCOUNT_JSON: '{}' };
const DOCS_PREFIX = 'https://firestore.googleapis.com/v1/projects/p1/databases/(default)/documents/';

/** REST-encodes a plain document, enough for the shapes used here. */
function encode(value) {
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'object') return { mapValue: { fields: encodeFields(value) } };
  return { stringValue: String(value) };
}
function encodeFields(obj) {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, encode(v)]));
}

let store;
let fcmMessages;
let commits;
let deadTokens;

function installFetch() {
  global.fetch = vi.fn(async (url, init = {}) => {
    if (url.startsWith('https://fcm.googleapis.com/')) {
      const message = JSON.parse(init.body).message;
      fcmMessages.push(message);
      if (deadTokens.has(message.token)) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (url.endsWith(':commit')) {
      commits.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({}) };
    }
    const path = url.slice(DOCS_PREFIX.length);
    if (!(path in store)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ fields: encodeFields(store[path]) }) };
  });
}

function post(body, uid = 'bob', env = ENV) {
  return worker.fetch(
    new Request('https://relay.example/', {
      method: 'POST',
      headers: { Authorization: `Bearer uid:${uid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env
  );
}

beforeEach(() => {
  resetGuardState();
  getAccessToken.mockClear();
  fcmMessages = [];
  commits = [];
  deadTokens = new Set();
  store = {
    'circles/c1': { memberIds: ['alice', 'bob'] },
    'users/alice': { name: 'Monil', fcmTokens: ['alice-phone', 'alice-old'] },
    'users/bob': { name: 'Bob', fcmTokens: ['bob-phone'] },
    'snaps/s1': { senderId: 'alice', circleId: 'c1', senderName: 'Monil', caption: 'hi' },
    'snapReactions/s1': { circleId: 'c1', reactions: { bob: '❤️' } },
    'loveNotes/n1': {
      authorId: 'alice',
      recipientId: 'bob',
      circleId: 'c1',
      kind: 'secret',
      label: 'LABEL_SPOILER',
      cancelled: false,
    },
    'memories/m1': { authorId: 'alice', circleId: 'c1', quiz: null },
  };
  installFetch();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

/** Every log line the worker wrote, parsed, whichever console level it used. */
function logLines() {
  return [console.log, console.warn, console.error]
    .flatMap((spy) => spy.mock.calls)
    .map((args) => JSON.parse(args[0]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('worker.fetch', () => {
  it('rejects a missing or invalid ID token with 401', async () => {
    const response = await worker.fetch(
      new Request('https://relay.example/', { method: 'POST', body: '{}' }),
      ENV
    );
    expect(response.status).toBe(401);
  });

  it('keeps the original { snapId } request working, and tags it type=snap', async () => {
    const response = await post({ snapId: 's1' }, 'alice');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, sent: 1 });
    expect(fcmMessages).toHaveLength(1);
    expect(fcmMessages[0].token).toBe('bob-phone');
    expect(fcmMessages[0].data).toMatchObject({ type: 'snap', snapId: 's1', senderName: 'Monil' });
  });

  it('sends a reaction to the photo sender with relay-built text and no snapId', async () => {
    const response = await post({ type: 'reaction', id: 's1' }, 'bob');
    expect(response.status).toBe(200);
    expect(fcmMessages.map((m) => m.token).sort()).toEqual(['alice-old', 'alice-phone']);
    for (const message of fcmMessages) {
      expect(message.data).toEqual({
        type: 'reaction',
        eventId: 's1',
        title: 'Bob reacted ❤️ to your photo',
        body: '',
      });
      // An old APK routes everything to its snap handler; without a snapId it no-ops.
      expect(message.data.snapId).toBeUndefined();
      expect(message.notification).toBeUndefined();
    }
  });

  it('ignores any client-supplied text', async () => {
    await post({ type: 'reaction', id: 's1', title: 'INJECTED', body: 'INJECTED' }, 'bob');
    expect(JSON.stringify(fcmMessages)).not.toContain('INJECTED');
  });

  it.each([
    ['the photo sender announcing a reaction', { type: 'reaction', id: 's1' }, 'alice'],
    ['a stranger announcing a reaction', { type: 'reaction', id: 's1' }, 'eve'],
    ['the recipient announcing a note', { type: 'note', id: 'n1' }, 'bob'],
    ['the non-author announcing a memory', { type: 'memory', id: 'm1' }, 'bob'],
    ['an unknown note', { type: 'note', id: 'missing' }, 'alice'],
  ])('refuses %s with 403 and sends nothing', async (_label, body, uid) => {
    const response = await post(body, uid);
    expect(response.status).toBe(403);
    expect(fcmMessages).toEqual([]);
  });

  it('answers a cleared reaction with sent: 0 and sends nothing', async () => {
    store['snapReactions/s1'] = { circleId: 'c1', reactions: {} };
    const response = await post({ type: 'reaction', id: 's1' }, 'bob');
    expect(await response.json()).toEqual({ ok: true, sent: 0, reason: 'no reaction' });
    expect(fcmMessages).toEqual([]);
  });

  it('rejects an unsupported type with 400', async () => {
    expect((await post({ type: 'unlock', id: 'n1' }, 'alice')).status).toBe(400);
  });

  it('sends a secret note without its label, and prunes a dead token', async () => {
    store['users/bob'].fcmTokens = ['bob-phone', 'bob-dead'];
    deadTokens.add('bob-dead');

    const response = await post({ type: 'note', id: 'n1' }, 'alice');

    expect(await response.json()).toMatchObject({ ok: true, sent: 1, failed: 1, pruned: 1 });
    expect(fcmMessages[0].data.title).toBe('🔐 Monil left you a secret');
    expect(JSON.stringify(fcmMessages)).not.toContain('LABEL_SPOILER');
    expect(commits).toHaveLength(1);
    const transform = commits[0].writes[0].transform;
    expect(transform.document).toMatch(/\/users\/bob$/);
    expect(transform.fieldTransforms[0].removeAllFromArray.values).toEqual([
      { stringValue: 'bob-dead' },
    ]);
  });

  it('sends a memory to the other member', async () => {
    const response = await post({ type: 'memory', id: 'm1' }, 'alice');
    expect(response.status).toBe(200);
    expect(fcmMessages[0].token).toBe('bob-phone');
    expect(fcmMessages[0].data.title).toBe('🕰️ Monil added a memory');
  });
});

describe('worker.fetch gates before Firestore', () => {
  const ALLOWLISTED = { ...ENV, ALLOWED_EMAILS: ' Alice@Example.com , ' };

  it.each([
    ['an unlisted email', 'bob'],
    ['a token with no email', 'alice:noemail'],
  ])('refuses %s with 403, before any fetch or Google auth', async (_label, uid) => {
    const response = await post({ type: 'memory', id: 'm1' }, uid, ALLOWLISTED);
    expect(response.status).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  it('lets a listed email through, compared case-insensitively', async () => {
    const response = await post({ type: 'memory', id: 'm1' }, 'alice', ALLOWLISTED);
    expect(response.status).toBe(200);
    expect(fcmMessages).toHaveLength(1);
  });

  it('allows every account when ALLOWED_EMAILS is empty', async () => {
    const response = await post({ type: 'memory', id: 'm1' }, 'alice', { ...ENV, ALLOWED_EMAILS: '' });
    expect(response.status).toBe(200);
  });

  it('rate-limits per uid in memory without a binding, before any fetch', async () => {
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      expect((await post({ type: 'nope', id: 'x' }, 'bob')).status).toBe(400);
    }
    const limited = await post({ type: 'memory', id: 'm1' }, 'bob');
    expect(limited.status).toBe(429);
    expect(global.fetch).not.toHaveBeenCalled();
    // Another uid is unaffected.
    expect((await post({ type: 'memory', id: 'm1' }, 'alice')).status).toBe(200);
  });

  it('uses the rate-limit binding keyed by uid when configured', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const response = await post({ type: 'memory', id: 'm1' }, 'alice', {
      ...ENV,
      NOTIFY_RATE_LIMITER: { limit },
    });
    expect(response.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: 'alice' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('answers a repeat of a delivered event with a no-op, without fetching', async () => {
    expect((await post({ type: 'memory', id: 'm1' }, 'alice')).status).toBe(200);
    const fetchesAfterFirst = global.fetch.mock.calls.length;

    const repeat = await post({ type: 'memory', id: 'm1' }, 'alice');
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ ok: true, sent: 0, reason: 'duplicate' });
    expect(global.fetch.mock.calls.length).toBe(fetchesAfterFirst);
    expect(fcmMessages).toHaveLength(1);
  });

  it('dedupes the snap path too, keyed by type', async () => {
    await post({ snapId: 's1' }, 'alice');
    expect(await (await post({ type: 'snap', id: 's1' }, 'alice')).json()).toMatchObject({
      reason: 'duplicate',
    });
    expect(fcmMessages).toHaveLength(1);
  });

  it('does not remember a failed delivery, so a retry sends again', async () => {
    deadTokens.add('bob-phone');
    expect((await post({ type: 'memory', id: 'm1' }, 'alice')).status).toBe(502);
    deadTokens.clear();
    store['users/bob'].fcmTokens = ['bob-phone'];
    const retry = await post({ type: 'memory', id: 'm1' }, 'alice');
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ sent: 1 });
  });
});

// The production documents behind a reaction push that never arrived: the reactor's
// emoji is stored as bare U+2764, with no U+FE0F variation selector.
describe('worker.fetch, reaction incident data', () => {
  const SENDER = 'AniejWsenderuid0000000000001';
  const REACTOR = 'sE1A0greactoruid000000000002';
  const SNAP_ID = 'v4eh00NpSnapId00000001';
  const ALLOWLIST = { ...ENV, ALLOWED_EMAILS: `${SENDER}@example.com, ${REACTOR.toUpperCase()}@EXAMPLE.COM` };

  beforeEach(() => {
    store[`circles/IPROOG`] = { memberIds: [SENDER, REACTOR] };
    store[`users/${SENDER}`] = { name: 'Monil', fcmTokens: ['sender-token-secret'] };
    store[`users/${REACTOR}`] = { name: 'Anisha', fcmTokens: [] };
    store[`snaps/${SNAP_ID}`] = { senderId: SENDER, circleId: 'IPROOG', senderName: 'Monil' };
    store[`snapReactions/${SNAP_ID}`] = {
      reactions: { [REACTOR]: '\u2764' },
      snapId: SNAP_ID,
      circleId: 'IPROOG',
    };
  });

  it.each([
    ['bare U+2764', '\u2764'],
    ['U+2764 U+FE0F', '\u2764\uFE0F'],
  ])('pushes a %s heart to the photo sender', async (_label, stored) => {
    store[`snapReactions/${SNAP_ID}`].reactions[REACTOR] = stored;

    const response = await post({ type: 'reaction', id: SNAP_ID }, REACTOR, ALLOWLIST);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, sent: 1, failed: 0 });
    expect(fcmMessages).toHaveLength(1);
    expect(fcmMessages[0].token).toBe('sender-token-secret');
    // The canonical emoji from REACTION_EMOJIS, whichever form was stored.
    expect(fcmMessages[0].data).toEqual({
      type: 'reaction',
      eventId: SNAP_ID,
      title: 'Anisha reacted \u2764\uFE0F to your photo',
      body: '',
    });
  });

  it('writes one structured line with short ids and no token or email', async () => {
    await post({ type: 'reaction', id: SNAP_ID }, REACTOR, ALLOWLIST);

    const lines = logLines();
    expect(lines).toEqual([
      {
        msg: 'notify',
        type: 'reaction',
        outcome: 'sent',
        caller: 'sE1A0g',
        id: 'v4eh00',
        recipients: ['AniejW'],
        sent: 1,
        failed: 0,
        status: 200,
      },
    ]);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain('sender-token-secret');
    expect(raw).not.toContain('@');
    expect(raw).not.toContain(REACTOR);
    expect(raw).not.toContain(SENDER);
  });

  it.each([
    [
      'a refused reaction, with the reason',
      () => {
        store[`snapReactions/${SNAP_ID}`].reactions[REACTOR] = '💩';
      },
      { outcome: 'refused', reason: 'Unsupported reaction', status: 403 },
    ],
    [
      'a recipient with no tokens',
      () => {
        store[`users/${SENDER}`].fcmTokens = [];
      },
      { outcome: 'no_tokens', reason: 'no registered devices', sent: 0, status: 200 },
    ],
    [
      'an FCM failure, with its code',
      () => {
        deadTokens.add('sender-token-secret');
      },
      { outcome: 'fcm_failed', sent: 0, failed: 1, fcmErrors: ['HTTP_404:404'], status: 502 },
    ],
  ])('logs %s', async (_label, arrange, expected) => {
    arrange();
    await post({ type: 'reaction', id: SNAP_ID }, REACTOR, ALLOWLIST);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ type: 'reaction', caller: 'sE1A0g', ...expected });
    expect(JSON.stringify(lines)).not.toContain('sender-token-secret');
  });

  it('logs an allowlist refusal and a duplicate without an email', async () => {
    await post({ type: 'reaction', id: SNAP_ID }, REACTOR, { ...ENV, ALLOWED_EMAILS: 'x@example.com' });
    await post({ type: 'reaction', id: SNAP_ID }, REACTOR, ALLOWLIST);
    await post({ type: 'reaction', id: SNAP_ID }, REACTOR, ALLOWLIST);

    const lines = logLines().map(({ outcome, reason }) => ({ outcome, reason }));
    expect(lines).toEqual(
      expect.arrayContaining([
        { outcome: 'refused', reason: 'email not in ALLOWED_EMAILS' },
        { outcome: 'sent', reason: undefined },
        { outcome: 'duplicate', reason: undefined },
      ])
    );
    expect(JSON.stringify(logLines())).not.toContain('@');
  });
});

describe('worker.scheduled', () => {
  it('runs the unlock sweep under waitUntil', async () => {
    global.fetch = vi.fn(async (url) => {
      expect(url).toMatch(/documents:runQuery$/);
      return { ok: true, status: 200, json: async () => [{ readTime: 'x' }] };
    });
    const waitUntil = vi.fn();
    await worker.scheduled({}, ENV, { waitUntil });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
