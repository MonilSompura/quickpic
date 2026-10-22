import { getAccessToken, parseServiceAccount, resetAccessTokenCache } from './google.js';

/**
 * The Worker secret is opaque after deployment, so a key from the wrong Firebase
 * project is otherwise hard to diagnose: it can mint an OAuth token successfully and
 * only fails later at Firestore/FCM. These tests pin the early validation that turns
 * that into one explicit configuration error.
 */

afterEach(() => resetAccessTokenCache());

const minimalAccount = {
  client_email: 'relay@example.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n',
  project_id: 'project-a',
};

describe('parseServiceAccount', () => {
  it('rejects a missing or malformed secret before calling Google', () => {
    expect(() => parseServiceAccount('')).toThrow(/not set/i);
    expect(() => parseServiceAccount('{')).toThrow(/valid JSON/i);
    expect(() => parseServiceAccount('{}')).toThrow(/missing client_email or private_key/i);
  });
});

describe('getAccessToken project validation', () => {
  it('rejects a service-account key from another project before importing its key', async () => {
    const fetchImpl = vi.fn();

    await expect(
      getAccessToken(JSON.stringify(minimalAccount), fetchImpl, 'project-b')
    ).rejects.toThrow(/belongs to project-a, expected project-b/i);

    // The mismatch is local validation: no OAuth request should leave the Worker.
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
