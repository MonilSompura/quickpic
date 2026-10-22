import { describe, it, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import {
  buildMessage,
  buildEventMessage,
  isTokenPermanentlyDead,
  sendToTokens,
  DATA_SNAP_ID,
  DATA_SENDER_NAME,
} from './fcm.js';

/**
 * The dead-token judgement decides whether a device's registration is DELETED, so
 * getting it wrong in either direction is costly: too eager and a working phone
 * silently stops receiving photos until the app is reopened; too lax and dead tokens
 * accumulate, wasting a send on every snap forever.
 */
describe('isTokenPermanentlyDead', () => {
  it('treats a 404 as an unregistered token', () => {
    expect(isTokenPermanentlyDead(404, null)).toBe(true);
  });

  it.each(['UNREGISTERED', 'NOT_FOUND', 'SENDER_ID_MISMATCH'])(
    'treats a 400 carrying %s as permanently dead',
    (errorCode) => {
      const body = { error: { details: [{ errorCode }] } };
      expect(isTokenPermanentlyDead(400, body)).toBe(true);
    }
  );

  it('reads the code from error.status as well as the details array', () => {
    expect(isTokenPermanentlyDead(400, { error: { status: 'NOT_FOUND' } })).toBe(true);
  });

  // Everything below is a reason to RETRY later, not to throw the token away.
  it.each([
    ['a 500 from FCM', 500, null],
    ['a 503 outage', 503, null],
    ['a 429 quota error', 429, null],
    ['a 400 with an unrelated code', 400, { error: { details: [{ errorCode: 'INTERNAL' }] } }],
    ['a 400 carrying INVALID_ARGUMENT', 400, { error: { details: [{ errorCode: 'INVALID_ARGUMENT' }] } }],
    ['a 400 with no body', 400, null],
    ['a 403 with no recognisable code', 403, { error: {} }],
  ])('keeps the token on %s', (_label, status, body) => {
    expect(isTokenPermanentlyDead(status, body)).toBe(false);
  });
});

/**
 * Property 13: Bug Condition - Only true token deaths prune
 *
 * FCM also returns INVALID_ARGUMENT for a malformed payload, so treating it as a
 * dead token lets one bad payload wipe every registered device.
 *
 * **Validates: Requirements 1.18, 2.18**
 */
describe('isTokenPermanentlyDead keeps tokens on INVALID_ARGUMENT', () => {
  const FCM_ERROR_TYPE = 'type.googleapis.com/google.firebase.fcm.v1.FcmError';

  // FCM v1 error bodies that carry INVALID_ARGUMENT in error.status, in
  // error.details[].errorCode, or both, with optional code, message and @type.
  const invalidArgumentBody = fc
    .record(
      {
        code: fc.constantFrom(400, 403),
        message: fc.string(),
        withStatus: fc.boolean(),
        withDetails: fc.boolean(),
        withType: fc.boolean(),
      },
      { requiredKeys: ['withStatus', 'withDetails', 'withType'] }
    )
    .filter(({ withStatus, withDetails }) => withStatus || withDetails)
    .map(({ code, message, withStatus, withDetails, withType }) => {
      const error = {};
      if (code !== undefined) error.code = code;
      if (message !== undefined) error.message = message;
      if (withStatus) error.status = 'INVALID_ARGUMENT';
      if (withDetails) {
        const detail = { errorCode: 'INVALID_ARGUMENT' };
        if (withType) detail['@type'] = FCM_ERROR_TYPE;
        error.details = [detail];
      }
      return { error };
    });

  it('keeps the token for the canonical FCM v1 INVALID_ARGUMENT body', () => {
    const body = {
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: 'Invalid JSON payload received.',
        details: [{ '@type': FCM_ERROR_TYPE, errorCode: 'INVALID_ARGUMENT' }],
      },
    };
    expect(isTokenPermanentlyDead(400, body)).toBe(false);
  });

  it('keeps the token for any INVALID_ARGUMENT body on 400 or 403', () => {
    fc.assert(
      fc.property(fc.constantFrom(400, 403), invalidArgumentBody, (status, body) => {
        expect(isTokenPermanentlyDead(status, body)).toBe(false);
      })
    );
  });
});

describe('buildMessage', () => {
  it('sends data only, so Android wakes the service instead of drawing its own tray item', () => {
    const message = buildMessage('tok', { snapId: 's1', senderName: 'Alice', caption: 'hi' });

    expect(message.message.token).toBe('tok');
    expect(message.message.data[DATA_SNAP_ID]).toBe('s1');
    expect(message.message.data[DATA_SENDER_NAME]).toBe('Alice');
    // A `notification` block would make the system draw the notification and never
    // hand the payload to SnapMessagingService, so the widget would never refresh.
    expect(message.message.notification).toBeUndefined();
  });

  it('asks for high priority so delivery is not deferred by Doze', () => {
    expect(buildMessage('tok', { snapId: 's1' }).message.android.priority).toBe('high');
  });

  // FCM rejects a data payload containing a non-string, which would fail the entire
  // send rather than just omitting the field.
  it('stringifies every data value, including missing ones', () => {
    const data = buildMessage('tok', { snapId: 's1' }).message.data;
    Object.values(data).forEach((value) => expect(typeof value).toBe('string'));
    expect(data[DATA_SENDER_NAME]).toBe('');
  });

  it('never carries image bytes', () => {
    const snap = { snapId: 's1', senderName: 'Alice', caption: 'hi', createdAtMs: '123' };
    // A thumbnail is far larger than FCM's ~4 KB data cap, which is why the device
    // fetches the image by id instead.
    expect(JSON.stringify(buildMessage('tok', snap)).length).toBeLessThan(1024);
  });
});

describe('sendToTokens diagnostics', () => {
  const context = {
    projectId: 'project-1',
    accessToken: 'access-token',
  };
  const snap = { snapId: 's1', senderName: 'Alice', caption: 'hi' };

  it('reports a successful delivery without exposing the device token', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    const result = await sendToTokens({ ...context, fetchImpl }, ['secret-device-token'], snap);

    expect(result).toEqual({ sent: 1, failed: 0, deadTokens: [], errors: [] });
    expect(JSON.stringify(result)).not.toContain('secret-device-token');
  });

  it('preserves the FCM error code and status instead of collapsing them into a counter', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: vi.fn().mockResolvedValue({ error: { status: 'PERMISSION_DENIED' } }),
    });

    const result = await sendToTokens({ ...context, fetchImpl }, ['secret-device-token'], snap);

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.errors).toEqual([{ status: 403, code: 'PERMISSION_DENIED' }]);
    expect(JSON.stringify(result)).not.toContain('secret-device-token');
  });

  it('reports a network failure as transient and keeps the token', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));

    const result = await sendToTokens({ ...context, fetchImpl }, ['tok'], snap);

    expect(result).toEqual({
      sent: 0,
      failed: 1,
      deadTokens: [],
      errors: [{ status: 0, code: 'NETWORK_ERROR' }],
    });
  });

  it('still prunes a permanently dead token while reporting why it failed', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({
        error: { details: [{ errorCode: 'UNREGISTERED' }] },
      }),
    });

    const result = await sendToTokens({ ...context, fetchImpl }, ['dead-token'], snap);

    expect(result.deadTokens).toEqual(['dead-token']);
    expect(result.errors).toEqual([{ status: 400, code: 'UNREGISTERED' }]);
  });
});

/**
 * Property 20: Preservation - Worker sending
 *
 * Every FCM outcome outside the INVALID_ARGUMENT case must be classified, pruned,
 * counted and reported exactly as today, with data-only high-priority messages and
 * no device token in any diagnostic.
 *
 * Oracle recorded by running the current sendToTokens over statuses
 * 200/400/401/403/404/429/500/503 plus a thrown fetch, with codes from the set below
 * carried in error.status, error.details[].errorCode, both, or neither:
 * - 2xx: sent, nothing reported.
 * - dead (pruned) iff status 404, or status 400/403 with UNREGISTERED, NOT_FOUND or
 *   SENDER_ID_MISMATCH in error.status or any details errorCode.
 * - reported code: first non-empty details errorCode, else error.status, else
 *   HTTP_<status>; a thrown fetch reports { status: 0, code: 'NETWORK_ERROR' }.
 *
 * **Validates: Requirements 3.13**
 */
describe('Property 20 (preservation): Worker sending', () => {
  const FCM_ERROR_TYPE = 'type.googleapis.com/google.firebase.fcm.v1.FcmError';
  const STATUSES = [200, 400, 401, 403, 404, 429, 500, 503];
  // INVALID_ARGUMENT is deliberately absent: it is the L4 bug condition.
  const CODES = ['UNREGISTERED', 'NOT_FOUND', 'SENDER_ID_MISMATCH', 'QUOTA_EXCEEDED', 'UNAVAILABLE', 'INTERNAL'];
  const DEAD_CODES = new Set(['UNREGISTERED', 'NOT_FOUND', 'SENDER_ID_MISMATCH']);

  // One FCM response: a status, or a network failure, with an optional v1 error body.
  const response = fc.oneof(
    { weight: 1, arbitrary: fc.constant({ network: true }) },
    {
      weight: 6,
      arbitrary: fc.record({
        network: fc.constant(false),
        status: fc.constantFrom(...STATUSES),
        statusCode: fc.option(fc.constantFrom(...CODES), { nil: undefined }),
        detailCodes: fc.option(fc.array(fc.constantFrom(...CODES), { maxLength: 2 }), { nil: undefined }),
        withType: fc.boolean(),
        badJson: fc.boolean(),
      }),
    }
  );

  // Tokens are long and prefixed so a match in diagnostics can only be a real leak.
  const token = fc
    .stringMatching(/^[A-Za-z0-9_-]{12,40}$/)
    .map((suffix) => `fcm-token-${suffix}`);

  const cases = fc
    .uniqueArray(token, { minLength: 1, maxLength: 5 })
    .chain((tokens) =>
      fc.tuple(fc.constant(tokens), fc.array(response, { minLength: tokens.length, maxLength: tokens.length }))
    );

  const snapArb = fc.record({
    snapId: fc.string({ minLength: 1, maxLength: 20 }),
    senderName: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
    caption: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
    createdAtMs: fc.option(fc.integer({ min: 0 }).map(String), { nil: undefined }),
  });

  function bodyOf(r) {
    const error = { code: r.status, message: 'fcm error' };
    if (r.statusCode !== undefined) error.status = r.statusCode;
    if (r.detailCodes !== undefined) {
      error.details = r.detailCodes.map((errorCode) =>
        r.withType ? { '@type': FCM_ERROR_TYPE, errorCode } : { errorCode }
      );
    }
    return { error };
  }

  // The observed classification of the current code, per token.
  function expectedOutcome(r) {
    if (r.network) return { ok: false, dead: false, status: 0, code: 'NETWORK_ERROR' };
    if (r.status === 200) return { ok: true };
    const body = r.badJson ? null : bodyOf(r);
    const details = body?.error.details ?? [];
    const statusCode = body?.error.status;
    const dead =
      r.status === 404 ||
      ((r.status === 400 || r.status === 403) &&
        (details.some((d) => DEAD_CODES.has(d.errorCode)) || DEAD_CODES.has(statusCode)));
    const code = details[0]?.errorCode ?? statusCode ?? `HTTP_${r.status}`;
    return { ok: false, dead, status: r.status, code };
  }

  const consoleSpies = [];
  afterEach(() => {
    consoleSpies.splice(0).forEach((spy) => spy.mockRestore());
  });

  it('classifies, prunes, counts and reports exactly as recorded, never leaking a token', async () => {
    await fc.assert(
      fc.asyncProperty(cases, snapArb, async ([tokens, responses], snap) => {
        const logged = [];
        for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
          consoleSpies.push(vi.spyOn(console, level).mockImplementation((...args) => logged.push(args)));
        }

        const byToken = new Map(tokens.map((t, i) => [t, responses[i]]));
        const requests = [];
        const fetchImpl = vi.fn(async (url, init) => {
          const message = JSON.parse(init.body);
          requests.push({ url, init, message });
          const r = byToken.get(message.message.token);
          if (r.network) throw new Error('network down');
          return {
            ok: r.status >= 200 && r.status < 300,
            status: r.status,
            json: r.badJson
              ? vi.fn().mockRejectedValue(new SyntaxError('bad json'))
              : vi.fn().mockResolvedValue(bodyOf(r)),
          };
        });

        const result = await sendToTokens(
          { projectId: 'project-1', accessToken: 'access-token', fetchImpl },
          tokens,
          snap
        );

        const outcomes = responses.map(expectedOutcome);
        expect(result).toEqual({
          sent: outcomes.filter((o) => o.ok).length,
          failed: outcomes.filter((o) => !o.ok).length,
          deadTokens: tokens.filter((_t, i) => !outcomes[i].ok && outcomes[i].dead),
          errors: outcomes.filter((o) => !o.ok).map((o) => ({ status: o.status, code: o.code })),
        });

        // One data-only, high-priority request per token.
        expect(requests).toHaveLength(tokens.length);
        expect(requests.map((r) => r.message.message.token).sort()).toEqual([...tokens].sort());
        for (const { url, init, message } of requests) {
          expect(url).toBe('https://fcm.googleapis.com/v1/projects/project-1/messages:send');
          expect(init.method).toBe('POST');
          expect(init.headers.Authorization).toBe('Bearer access-token');
          expect(message.message.notification).toBeUndefined();
          expect(message.message.android).toEqual({ priority: 'high' });
          expect(Object.keys(message.message).sort()).toEqual(['android', 'data', 'token']);
          Object.values(message.message.data).forEach((value) => expect(typeof value).toBe('string'));
        }

        // Diagnostics (everything except the prune list itself) and logs never carry a token.
        const diagnostics = { ...result };
        delete diagnostics.deadTokens;
        const diagnosticText = JSON.stringify(diagnostics);
        const logText = JSON.stringify(logged.map((args) => args.map(String)));
        for (const t of tokens) {
          expect(diagnosticText).not.toContain(t);
          expect(logText).not.toContain(t);
        }

        consoleSpies.splice(0).forEach((spy) => spy.mockRestore());
      }),
      { numRuns: 200 }
    );
  });

  it('isTokenPermanentlyDead matches the recorded judgement for every non-INVALID_ARGUMENT body', () => {
    fc.assert(
      fc.property(response.filter((r) => !r.network), (r) => {
        const body = r.badJson ? null : bodyOf(r);
        const expected = r.status === 200 ? false : expectedOutcome(r).dead;
        // 200 never reaches the judgement in sendToTokens; F's pure function also says false.
        expect(isTokenPermanentlyDead(r.status, body)).toBe(expected);
      }),
      { numRuns: 300 }
    );
  });
});

describe('typed payloads', () => {
  it('tags a snap message with type=snap and keeps its original keys', () => {
    const data = buildMessage('tok', { snapId: 's1', senderName: 'Alice' }).message.data;
    expect(data).toMatchObject({ type: 'snap', snapId: 's1', senderName: 'Alice' });
  });

  // An APK that predates typed pushes sends every message to its snap handler, which
  // ignores a payload without `snapId`. A snapId here would make it announce a photo.
  it('builds an event message with title/body and no snapId', () => {
    const message = buildEventMessage('tok', {
      type: 'reaction',
      eventId: 's1',
      title: 'Bob reacted ❤️ to your photo',
    }).message;
    expect(message.data).toEqual({
      type: 'reaction',
      eventId: 's1',
      title: 'Bob reacted ❤️ to your photo',
      body: '',
    });
    expect(message.data[DATA_SNAP_ID]).toBeUndefined();
    expect(message.notification).toBeUndefined();
    expect(message.android.priority).toBe('high');
  });

  it('sendToTokens uses the event shape for a non-snap type', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    await sendToTokens({ projectId: 'p', accessToken: 'a', fetchImpl }, ['tok'], {
      type: 'note',
      eventId: 'n1',
      title: 'T',
    });
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body).message.data;
    expect(sent).toEqual({ type: 'note', eventId: 'n1', title: 'T', body: '' });
  });
});
