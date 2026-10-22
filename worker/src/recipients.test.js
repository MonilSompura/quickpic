import { describe, it, expect } from 'vitest';
import {
  authorizeNotifyRequest,
  recipientsOf,
  tokenTargets,
  groupDeadTokensByUid,
} from './recipients.js';

/**
 * The relay's authorisation rules.
 *
 * These decide who can cause a push notification to appear on someone else's phone, so
 * they get direct coverage rather than being reached only through a live request with a
 * real signed token. A mistake here turns the endpoint into something either member —
 * or anyone who obtained a token for the project — could abuse.
 */
describe('authorizeNotifyRequest', () => {
  const CIRCLE = { memberIds: ['alice', 'bob'] };
  const SNAP = { senderId: 'alice', circleId: 'c1' };

  it('allows the sender of a snap in their own circle', () => {
    expect(authorizeNotifyRequest(SNAP, CIRCLE, 'alice')).toEqual({ allowed: true });
  });

  // The notification reads "Alice sent you a photo", so only Alice has any business
  // announcing it. Otherwise Bob could re-announce Alice's snap as often as he liked.
  it('refuses a circle member who is not the sender', () => {
    const result = authorizeNotifyRequest(SNAP, CIRCLE, 'bob');
    expect(result.allowed).toBe(false);
    expect(result.error).toMatch(/only the sender/i);
  });

  it('refuses someone outside the circle', () => {
    const result = authorizeNotifyRequest(SNAP, CIRCLE, 'stranger');
    expect(result.allowed).toBe(false);
  });

  // A snap whose senderId matches the caller but whose circle no longer contains them:
  // left the circle, or a tampered circleId. Either way it must not be a delivery route.
  it('refuses a sender who is no longer a member of the circle', () => {
    const result = authorizeNotifyRequest(SNAP, { memberIds: ['bob', 'carol'] }, 'alice');
    expect(result.allowed).toBe(false);
    expect(result.error).toMatch(/not a member/i);
  });

  it.each([
    ['a missing snap', null, CIRCLE, 'alice'],
    ['a missing circle', SNAP, null, 'alice'],
    ['no caller identity', SNAP, CIRCLE, ''],
    ['a circle with no memberIds', SNAP, {}, 'alice'],
  ])('refuses %s', (_label, snap, circle, uid) => {
    expect(authorizeNotifyRequest(snap, circle, uid).allowed).toBe(false);
  });
});

describe('recipientsOf', () => {
  it('is everyone in the circle except the sender', () => {
    expect(recipientsOf({ memberIds: ['alice', 'bob'] }, 'alice')).toEqual(['bob']);
  });

  // The normal state before a partner joins. Not an error — just nobody to tell.
  it('is empty for a circle of one', () => {
    expect(recipientsOf({ memberIds: ['alice'] }, 'alice')).toEqual([]);
  });

  it('de-duplicates and drops blank ids', () => {
    expect(recipientsOf({ memberIds: ['bob', 'bob', '', null, 'carol'] }, 'alice')).toEqual([
      'bob',
      'carol',
    ]);
  });

  it('is empty when the circle is missing or malformed', () => {
    expect(recipientsOf(null, 'alice')).toEqual([]);
    expect(recipientsOf({}, 'alice')).toEqual([]);
  });
});

describe('tokenTargets', () => {
  it('pairs every token with the user it belongs to', () => {
    const targets = tokenTargets([
      { uid: 'bob', user: { fcmTokens: ['t1', 't2'] } },
      { uid: 'carol', user: { fcmTokens: ['t3'] } },
    ]);
    expect(targets).toEqual([
      { token: 't1', uid: 'bob' },
      { token: 't2', uid: 'bob' },
      { token: 't3', uid: 'carol' },
    ]);
  });

  // One physical device can end up registered against two accounts if the app was
  // signed in and out. Sending to it twice would show the notification twice.
  it('de-duplicates a token shared across users', () => {
    const targets = tokenTargets([
      { uid: 'bob', user: { fcmTokens: ['shared'] } },
      { uid: 'carol', user: { fcmTokens: ['shared'] } },
    ]);
    expect(targets).toEqual([{ token: 'shared', uid: 'bob' }]);
  });

  it('skips users with no document or no tokens', () => {
    expect(
      tokenTargets([
        { uid: 'bob', user: null },
        { uid: 'carol', user: {} },
        { uid: 'dave', user: { fcmTokens: [] } },
        { uid: 'erin', user: { fcmTokens: [null, '', 'good'] } },
      ])
    ).toEqual([{ token: 'good', uid: 'erin' }]);
  });
});

describe('groupDeadTokensByUid', () => {
  const TARGETS = [
    { token: 't1', uid: 'bob' },
    { token: 't2', uid: 'bob' },
    { token: 't3', uid: 'carol' },
  ];

  it('groups dead tokens under the user document they must be removed from', () => {
    const grouped = groupDeadTokensByUid(TARGETS, ['t1', 't3']);
    expect(grouped.get('bob')).toEqual(['t1']);
    expect(grouped.get('carol')).toEqual(['t3']);
  });

  it('leaves live tokens alone', () => {
    expect(groupDeadTokensByUid(TARGETS, []).size).toBe(0);
  });

  it('ignores a dead token that was never a target', () => {
    const grouped = groupDeadTokensByUid(TARGETS, ['unknown']);
    expect(grouped.size).toBe(0);
  });
});
