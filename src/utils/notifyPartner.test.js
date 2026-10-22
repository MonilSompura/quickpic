import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The client half of the notification relay.
 *
 * Two properties matter far more than the happy path, and both are asserted here:
 *
 *  - It must NEVER throw or reject. It is called from `publishSnap` after the snap has
 *    already been written, so if it could fail, a Cloudflare outage would surface to the
 *    user as a failure to send a photo that in fact sent perfectly.
 *  - It must be a no-op when no relay is configured, so the app is unchanged for anyone
 *    who has not deployed the Worker.
 *
 * `RELAY_URL` is read once at module load, so each test re-imports the module after
 * stubbing the environment rather than trying to mutate it in place.
 */

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'alice', getIdToken: vi.fn().mockResolvedValue('ID_TOKEN') } },
  db: { __db: true },
}));

const RELAY = 'https://snapit-notify.example.workers.dev';

/** Imports a fresh copy of the module with `VITE_NOTIFY_RELAY_URL` set to `url`. */
async function loadWith(url) {
  vi.resetModules();
  if (url === undefined) {
    vi.stubEnv('VITE_NOTIFY_RELAY_URL', '');
  } else {
    vi.stubEnv('VITE_NOTIFY_RELAY_URL', url);
  }
  return import('./notifyPartner.js');
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('notifyPartner when no relay is configured', () => {
  it('does nothing and reports why', async () => {
    const { notifyPartner, isRelayConfigured } = await loadWith(undefined);

    expect(isRelayConfigured()).toBe(false);
    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'no relay configured',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('notifyPartner when a relay is configured', () => {
  it('posts the snap id with the caller’s ID token as a bearer credential', async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ ok: true, sent: 1, failed: 0 }),
    });
    const { notifyPartner, isRelayConfigured } = await loadWith(RELAY);

    expect(isRelayConfigured()).toBe(true);
    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: true,
      sent: 1,
      failed: 0,
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe(RELAY);
    expect(options.method).toBe('POST');
    expect(options.headers.Authorization).toBe('Bearer ID_TOKEN');
    expect(JSON.parse(options.body)).toEqual({ snapId: 'snap-1' });
  });

  // The relay re-reads the snap from Firestore precisely so that the notification text
  // cannot be chosen by the client. Sending it would be pointless at best.
  it('sends only the snap id, never the caption or sender name', async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ ok: true, sent: 1, failed: 0 }),
    });
    const { notifyPartner } = await loadWith(RELAY);

    await notifyPartner('snap-1');

    expect(Object.keys(JSON.parse(global.fetch.mock.calls[0][1].body))).toEqual(['snapId']);
  });

  it('resolves without throwing when the relay returns an error status', async () => {
    global.fetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: vi.fn().mockResolvedValue({ error: 'Could not send the notification' }),
    });
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'http 502',
      status: 502,
      failed: 0,
    });
  });

  it('does not claim delivery when the relay handled the request but found no device', async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        ok: true,
        sent: 0,
        reason: 'no registered devices',
      }),
    });
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'no registered devices',
      sent: 0,
      failed: 0,
    });
  });

  it('preserves the relay failure reason when every FCM send failed', async () => {
    global.fetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: vi.fn().mockResolvedValue({
        ok: false,
        sent: 0,
        failed: 1,
        reason: 'all sends failed',
      }),
    });
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'all sends failed',
      status: 502,
      failed: 1,
    });
  });

  it('resolves without throwing when the relay is unreachable', async () => {
    global.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'unreachable',
    });
  });

  it('resolves without throwing when the ID token cannot be minted', async () => {
    const { auth } = await import('../firebase');
    auth.currentUser.getIdToken.mockRejectedValueOnce(new Error('token error'));
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner('snap-1')).resolves.toEqual({
      notified: false,
      reason: 'unreachable',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty snap id', ''],
    ['a non-string snap id', null],
  ])('skips the call for %s', async (_label, snapId) => {
    const { notifyPartner } = await loadWith(RELAY);

    await expect(notifyPartner(snapId)).resolves.toEqual({
      notified: false,
      reason: 'no snapId',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('passes an abort signal so a hung request cannot linger', async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ ok: true, sent: 1, failed: 0 }),
    });
    const { notifyPartner } = await loadWith(RELAY);

    await notifyPartner('snap-1');

    expect(global.fetch.mock.calls[0][1].signal).toBeDefined();
  });
});

describe('notifyEvent', () => {
  const okResponse = () => ({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue({ ok: true, sent: 1, failed: 0 }),
  });

  it.each(['reaction', 'note', 'memory'])('posts only { type: "%s", id }', async (type) => {
    global.fetch.mockResolvedValue(okResponse());
    const { notifyEvent } = await loadWith(RELAY);

    await expect(notifyEvent(type, 'id-1')).resolves.toEqual({ notified: true, sent: 1, failed: 0 });

    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe(RELAY);
    expect(options.headers.Authorization).toBe('Bearer ID_TOKEN');
    expect(JSON.parse(options.body)).toEqual({ type, id: 'id-1' });
  });

  it('is a no-op without a relay', async () => {
    const { notifyEvent } = await loadWith(undefined);
    await expect(notifyEvent('note', 'n1')).resolves.toEqual({
      notified: false,
      reason: 'no relay configured',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['an unsupported type', 'snap', 'x'],
    ['an empty id', 'note', ''],
  ])('skips %s', async (_label, type, id) => {
    const { notifyEvent } = await loadWith(RELAY);
    const result = await notifyEvent(type, id);
    expect(result.notified).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('resolves without throwing when the relay is unreachable', async () => {
    global.fetch.mockRejectedValue(new Error('Failed to fetch'));
    const { notifyEvent } = await loadWith(RELAY);
    await expect(notifyEvent('memory', 'm1')).resolves.toEqual({
      notified: false,
      reason: 'unreachable',
    });
  });
});

describe('notifyEvent keepalive', () => {
  const ok = () => ({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue({ ok: true, sent: 1, failed: 0 }),
  });

  it('passes keepalive to fetch when asked', async () => {
    global.fetch.mockResolvedValue(ok());
    const { notifyEvent } = await loadWith(RELAY);
    await notifyEvent('reaction', 's1', { keepalive: true });
    expect(global.fetch.mock.calls[0][1].keepalive).toBe(true);
  });

  it('omits keepalive by default', async () => {
    global.fetch.mockResolvedValue(ok());
    const { notifyEvent } = await loadWith(RELAY);
    await notifyEvent('reaction', 's1');
    expect(global.fetch.mock.calls[0][1]).not.toHaveProperty('keepalive');
  });
});
