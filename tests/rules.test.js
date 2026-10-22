import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  deleteDoc,
  deleteField,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

/**
 * Firestore security-rules tests, driven against the Firestore emulator via
 * `@firebase/rules-unit-testing`. Run with `npm run test:rules`, which boots
 * the emulator with `firebase emulators:exec` before invoking Vitest.
 *
 * These cover the membership-scoped authorization rules in `firestore.rules`
 * (Requirement 6): non-members cannot read, senders cannot be forged, and a
 * join can only append the caller's own uid to `memberIds`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const RULES_PATH = resolve(__dirname, '..', 'firestore.rules');
const PROJECT_ID = 'snapit-rules-test';

/** @type {import('@firebase/rules-unit-testing').RulesTestEnvironment} */
let testEnv;

// Monotonically increasing suffix so each property run works on a fresh circle
// id, avoiding cross-iteration interference without a full emulator clear.
let seq = 0;
const nextId = (prefix) => `${prefix}_${Date.now()}_${seq++}`;

/** Alphanumeric uid generator producing valid, distinct Firestore-safe uids. */
const uidArb = fc
  .integer({ min: 0, max: 1_000_000_000 })
  .map((n) => `uid_${n.toString(36)}`);

/** Seed a circle document (bypassing rules) with the given member list. */
async function seedCircle(cid, memberIds) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'circles', cid), {
      id: cid,
      name: 'Test Circle',
      inviteCode: 'ABC123',
      memberIds,
      createdBy: memberIds[0] ?? 'seed',
      createdAtISO: new Date().toISOString(),
    });
  });
}

/** Seed a snap + its snapImage (bypassing rules) for the given circle. */
async function seedSnap(sid, cid, senderId) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'snaps', sid), {
      id: sid,
      circleId: cid,
      senderId,
      senderName: 'Seed Sender',
      thumbData: 'data:image/jpeg;base64,AAA=',
      caption: 'seed',
      filterStyle: 'normal',
      createdAtISO: new Date().toISOString(),
    });
    await setDoc(doc(db, 'snapImages', sid), {
      snapId: sid,
      circleId: cid,
      fullData: 'data:image/jpeg;base64,AAA=',
    });
  });
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(RULES_PATH, 'utf8'),
    },
  });
});

afterAll(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

/**
 * Feature: snapit-optimization, Property 10: Non-members cannot read a circle's snaps
 * Validates: Requirements 6.1, 6.2, 6.8
 *
 * For any circle, any set of member uids, and any uid outside that set, a read
 * of that circle's `circles`, `snaps`, or `snapImages` documents by the outside
 * uid is denied; a member's read of the same documents succeeds.
 */
describe('Property 10: Non-members cannot read a circle\'s snaps (Requirements 6.1, 6.2, 6.8)', () => {
  it('denies non-member reads and allows member reads across generated membership sets', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uidArb, { minLength: 2, maxLength: 4 }),
        async (uids) => {
          // Split into a member set (all but last) and a single outsider (last).
          const outsider = uids[uids.length - 1];
          const memberIds = uids.slice(0, -1);
          const member = memberIds[0];

          const cid = nextId('circle');
          const sid = nextId('snap');
          await seedCircle(cid, memberIds);
          await seedSnap(sid, cid, member);

          const outsiderDb = testEnv.authenticatedContext(outsider).firestore();
          // A uid outside memberIds is denied on every collection.
          await assertFails(getDoc(doc(outsiderDb, 'circles', cid)));
          await assertFails(getDoc(doc(outsiderDb, 'snaps', sid)));
          await assertFails(getDoc(doc(outsiderDb, 'snapImages', sid)));

          const memberDb = testEnv.authenticatedContext(member).firestore();
          // A member reads all three successfully (sanity: rules are not
          // denying everything unconditionally).
          await assertSucceeds(getDoc(doc(memberDb, 'circles', cid)));
          await assertSucceeds(getDoc(doc(memberDb, 'snaps', sid)));
          await assertSucceeds(getDoc(doc(memberDb, 'snapImages', sid)));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('denies all reads for an unauthenticated request (Requirement 6.8)', async () => {
    const cid = nextId('circle');
    const sid = nextId('snap');
    await seedCircle(cid, ['member_a', 'member_b']);
    await seedSnap(sid, cid, 'member_a');

    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'circles', cid)));
    await assertFails(getDoc(doc(anonDb, 'snaps', sid)));
    await assertFails(getDoc(doc(anonDb, 'snapImages', sid)));
  });
});

/**
 * Feature: snapit-optimization, Property 11: A snap's sender cannot be forged
 * Validates: Requirements 6.3
 *
 * For any authenticated uid and any senderId different from it, a create in
 * `snaps` carrying that senderId is denied, regardless of circle membership; a
 * create whose senderId equals the caller's uid (and who is a member) succeeds.
 */
describe('Property 11: A snap\'s sender cannot be forged (Requirement 6.3)', () => {
  it('denies creates whose senderId differs from the caller, even for a member', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uidArb, { minLength: 2, maxLength: 3 }),
        async (uids) => {
          const caller = uids[0];
          const forgedSender = uids[1];

          // The caller IS a member of the circle, so the ONLY reason a forged
          // create is denied is the senderId check — proving forgery is
          // rejected regardless of membership.
          const cid = nextId('circle');
          await seedCircle(cid, uids);

          const callerDb = testEnv.authenticatedContext(caller).firestore();
          const snapBody = (senderId) => ({
            id: 'x',
            circleId: cid,
            senderId,
            senderName: 'X',
            thumbData: 'data:image/jpeg;base64,AAA=',
            caption: 'hi',
            filterStyle: 'normal',
            createdAtISO: new Date().toISOString(),
          });

          // Forged senderId -> denied.
          await assertFails(
            setDoc(doc(callerDb, 'snaps', nextId('snap')), snapBody(forgedSender)),
          );

          // Honest senderId (== caller) and caller is a member -> allowed.
          await assertSucceeds(
            setDoc(doc(callerDb, 'snaps', nextId('snap')), snapBody(caller)),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

/**
 * Feature: snapit-optimization, Property 12: Joining a circle cannot remove or add other members
 * Validates: Requirements 6.6
 *
 * For any circle membership list and any authenticated uid, an update to
 * `memberIds` is accepted only if the resulting list equals the original plus
 * that same uid appended, and is denied for every other resulting list.
 */
describe('Property 12: Joining a circle cannot remove or add other members (Requirement 6.6)', () => {
  it('accepts only appending the caller and denies every other resulting list', async () => {
    await fc.assert(
      fc.asyncProperty(
        // A solo original member, a joining caller, and a distinct "other" uid
        // to attempt as an illegal addition. The circle starts with ONE member
        // so that appending the caller lands exactly at the two-person cap and
        // the accept case tests the shape rule rather than the capacity rule.
        fc.uniqueArray(uidArb, { minLength: 3, maxLength: 3 }),
        async (uids) => {
          const [caller, other, solo] = uids;
          const original = [solo];

          const cid = nextId('circle');
          await seedCircle(cid, original);

          const callerDb = testEnv.authenticatedContext(caller).firestore();
          const circleRef = doc(callerDb, 'circles', cid);

          // DENY: adding someone other than the caller (within the cap, so the
          // only reason for denial is the shape constraint).
          await assertFails(updateDoc(circleRef, { memberIds: [solo, other] }));

          // DENY: replacing the list entirely with just the caller (drops solo).
          await assertFails(updateDoc(circleRef, { memberIds: [caller] }));

          // DENY: changing an unrelated field alongside the append.
          await assertFails(
            updateDoc(circleRef, {
              memberIds: [...original, caller],
              name: 'Renamed',
            }),
          );

          // ACCEPT: appending exactly the caller's own uid.
          await assertSucceeds(
            updateDoc(circleRef, { memberIds: [...original, caller] }),
          );
        },
      ),
      { numRuns: 25 },
    );
  });

  it('denies dropping an existing member while appending the caller', async () => {
    // A full two-member circle: swapping one member out for the caller keeps the
    // list within the cap, so this isolates the "cannot remove a member" rule.
    const [m1, m2, caller] = ['mem_one', 'mem_two', 'caller_one'];
    const cid = nextId('circle');
    await seedCircle(cid, [m1, m2]);

    const callerDb = testEnv.authenticatedContext(caller).firestore();
    await assertFails(
      updateDoc(doc(callerDb, 'circles', cid), { memberIds: [m1, caller] }),
    );
  });
});

/**
 * Capacity cap (Requirement 15.x / two-person circle invariant).
 *
 * The two-person limit is enforced by the rules, not merely by the client. A
 * third uid cannot append itself to a circle that already holds two members,
 * even though it knows the circle id (the invite code).
 */
describe('Circle capacity is enforced server-side', () => {
  it('denies a third member appending itself to a full circle', async () => {
    const cid = nextId('circle');
    await seedCircle(cid, ['member_a', 'member_b']);

    const intruderDb = testEnv.authenticatedContext('intruder').firestore();
    await assertFails(
      updateDoc(doc(intruderDb, 'circles', cid), {
        memberIds: ['member_a', 'member_b', 'intruder'],
      }),
    );
  });

  it('allows the second member to join a solo circle (exactly at the cap)', async () => {
    const cid = nextId('circle');
    await seedCircle(cid, ['member_a']);

    const joinerDb = testEnv.authenticatedContext('member_b').firestore();
    await assertSucceeds(
      updateDoc(doc(joinerDb, 'circles', cid), {
        memberIds: ['member_a', 'member_b'],
      }),
    );
  });

  it('denies creating a circle pre-seeded with another uid', async () => {
    const creatorDb = testEnv.authenticatedContext('creator').firestore();
    await assertFails(
      setDoc(doc(creatorDb, 'circles', nextId('circle')), {
        memberIds: ['creator', 'someone_else'],
        name: 'Pre-seeded',
      }),
    );
  });

  it('allows creating a circle containing exactly the creator', async () => {
    const creatorDb = testEnv.authenticatedContext('creator').firestore();
    await assertSucceeds(
      setDoc(doc(creatorDb, 'circles', nextId('circle')), {
        memberIds: ['creator'],
        name: 'Mine',
      }),
    );
  });
});

/**
 * Idempotent re-join.
 *
 * `joinCircleByCode` uses `arrayUnion`, which is a no-op when the caller is
 * already a member. The rules must permit that no-op update, otherwise a user
 * entering their own invite code receives a PERMISSION_DENIED that reads like an
 * invalid code.
 */
describe('Re-joining a circle you already belong to is a permitted no-op', () => {
  it('allows an existing member to write an unchanged memberIds list', async () => {
    const cid = nextId('circle');
    await seedCircle(cid, ['member_a', 'member_b']);

    const memberDb = testEnv.authenticatedContext('member_a').firestore();
    await assertSucceeds(
      updateDoc(doc(memberDb, 'circles', cid), {
        memberIds: ['member_a', 'member_b'],
      }),
    );
  });

  it('still denies a non-member writing an unchanged memberIds list', async () => {
    const cid = nextId('circle');
    await seedCircle(cid, ['member_a', 'member_b']);

    const outsiderDb = testEnv.authenticatedContext('outsider').firestore();
    await assertFails(
      updateDoc(doc(outsiderDb, 'circles', cid), {
        memberIds: ['member_a', 'member_b'],
      }),
    );
  });
});

/**
 * Membership resolution uses a single `get()` on the circle document. When that
 * circle does not exist, the dereference raises an evaluation error, which
 * Firestore treats as a denial. This pins that behaviour down so the
 * `exists()`-free helper cannot silently start allowing orphaned snaps.
 */
/**
 * Snap reactions.
 *
 * `snapReactions/{snapId}` holds a `reactions` map of `uid -> emoji`. The rule that
 * matters is that a member may write ONLY their own key: in a two-person circle
 * both people can write the same document, so without that constraint either could
 * overwrite, forge, or delete the other's reaction.
 */
describe('Snap reactions are per-person and unforgeable', () => {
  const CID = 'react_circle';
  const SID = 'react_snap';

  /** Seed a reactions document (bypassing rules). */
  async function seedReactions(reactions) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'snapReactions', SID), {
        snapId: SID,
        circleId: CID,
        reactions,
      });
    });
  }

  beforeEach(async () => {
    await seedCircle(CID, ['alice', 'bob']);
    await seedSnap(SID, CID, 'alice');
  });

  it('lets a member create the document with only their own reaction', async () => {
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(
      setDoc(doc(db, 'snapReactions', SID), {
        snapId: SID,
        circleId: CID,
        reactions: { bob: '❤️' },
      }),
    );
  });

  it("denies creating the document pre-seeded with someone else's reaction", async () => {
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertFails(
      setDoc(doc(db, 'snapReactions', SID), {
        snapId: SID,
        circleId: CID,
        reactions: { alice: '❤️' },
      }),
    );
    await assertFails(
      setDoc(doc(db, 'snapReactions', SID), {
        snapId: SID,
        circleId: CID,
        reactions: { bob: '❤️', alice: '🔥' },
      }),
    );
  });

  it('denies a non-member reacting at all', async () => {
    const db = testEnv.authenticatedContext('outsider').firestore();
    await assertFails(
      setDoc(doc(db, 'snapReactions', SID), {
        snapId: SID,
        circleId: CID,
        reactions: { outsider: '❤️' },
      }),
    );
  });

  it("lets a member add their own reaction alongside their partner's", async () => {
    await seedReactions({ alice: '❤️' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(
      updateDoc(doc(db, 'snapReactions', SID), { 'reactions.bob': '🔥' }),
    );
  });

  it('lets a member replace and then remove their own reaction', async () => {
    await seedReactions({ alice: '❤️', bob: '🔥' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(
      updateDoc(doc(db, 'snapReactions', SID), { 'reactions.bob': '😂' }),
    );
    await assertSucceeds(
      updateDoc(doc(db, 'snapReactions', SID), { 'reactions.bob': deleteField() }),
    );
  });

  it("denies overwriting the partner's reaction", async () => {
    await seedReactions({ alice: '❤️', bob: '🔥' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertFails(
      updateDoc(doc(db, 'snapReactions', SID), { 'reactions.alice': '😂' }),
    );
  });

  it("denies deleting the partner's reaction", async () => {
    await seedReactions({ alice: '❤️', bob: '🔥' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertFails(
      updateDoc(doc(db, 'snapReactions', SID), { 'reactions.alice': deleteField() }),
    );
  });

  it('denies changing your own reaction while also touching theirs', async () => {
    await seedReactions({ alice: '❤️', bob: '🔥' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertFails(
      updateDoc(doc(db, 'snapReactions', SID), {
        'reactions.bob': '😂',
        'reactions.alice': '😮',
      }),
    );
  });

  it('denies repointing the document at another circle', async () => {
    await seedReactions({ bob: '🔥' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertFails(
      updateDoc(doc(db, 'snapReactions', SID), { circleId: 'someone_elses_circle' }),
    );
  });

  it('lets members read reactions and denies everyone else', async () => {
    await seedReactions({ alice: '❤️' });
    const memberDb = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(getDoc(doc(memberDb, 'snapReactions', SID)));

    const outsiderDb = testEnv.authenticatedContext('outsider').firestore();
    await assertFails(getDoc(doc(outsiderDb, 'snapReactions', SID)));

    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'snapReactions', SID)));
  });

  it('allows reading a snap that has no reactions yet', async () => {
    // The common case: both the UI and pruning read this optimistically.
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(getDoc(doc(db, 'snapReactions', 'snap_with_no_reactions')));
  });

  it('lets a member delete the document, as retention pruning does', async () => {
    await seedReactions({ alice: '❤️' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(deleteDoc(doc(db, 'snapReactions', SID)));
  });

  /**
   * The archive grid badges every tile from ONE circle-scoped query rather than a
   * listener per snap, so `list` on `snapReactions` filtered by `circleId` has to be
   * permitted for a member and refused for everyone else.
   *
   * The filter is not optional: the rule authorises each matched document by looking
   * up membership of ITS `circleId`, so an unfiltered listing would have to be
   * refused — Firestore cannot prove every document in the collection satisfies the
   * rule. That is exactly the behaviour the last case here pins down.
   */
  it('lets a member list the reactions for their own circle', async () => {
    await seedReactions({ alice: '❤️' });
    const db = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(
      getDocs(query(collection(db, 'snapReactions'), where('circleId', '==', CID))),
    );
  });

  it("denies listing the reactions for a circle you are not in", async () => {
    await seedReactions({ alice: '❤️' });
    const outsiderDb = testEnv.authenticatedContext('outsider').firestore();
    await assertFails(
      getDocs(query(collection(outsiderDb, 'snapReactions'), where('circleId', '==', CID))),
    );

    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      getDocs(query(collection(anonDb, 'snapReactions'), where('circleId', '==', CID))),
    );
  });

  it('denies listing every reaction in the database', async () => {
    await seedReactions({ alice: '❤️' });
    const db = testEnv.authenticatedContext('bob').firestore();
    // No `circleId` filter, so membership cannot be established per document.
    await assertFails(getDocs(collection(db, 'snapReactions')));
  });
});

/**
 * Reading a document that does not exist.
 *
 * Firestore evaluates such a read with `resource == null`, so a rule that
 * dereferences `resource.data` raises a null-dereference error and the client sees
 * `permission-denied` rather than an empty snapshot. That broke the ordinary
 * `getDoc(...)` / `.exists()` pattern — specifically `loadFullImage`'s
 * missing-image fallback (Requirement 4.6), the one case it exists to handle.
 *
 * `snaps` and `snapImages` therefore permit reading a non-existent document:
 * there is no data to disclose, and their ids are unguessable 20-character
 * Firestore auto-ids. `circles` deliberately does NOT, because a circle's id is
 * its short invite code and confirming which codes exist would let an attacker
 * enumerate them before attempting to join.
 */
describe('Reads of non-existent documents', () => {
  it('allows reading a missing snap and snapImage as an empty snapshot', async () => {
    const db = testEnv.authenticatedContext('anyone').firestore();
    await assertSucceeds(getDoc(doc(db, 'snaps', 'no_such_snap')));
    await assertSucceeds(getDoc(doc(db, 'snapImages', 'no_such_snap')));
  });

  it('allows deleting an already-absent snap pair as a no-op', async () => {
    // Pruning routinely races against an already-removed pair.
    const db = testEnv.authenticatedContext('anyone').firestore();
    await assertSucceeds(deleteDoc(doc(db, 'snaps', 'no_such_snap')));
    await assertSucceeds(deleteDoc(doc(db, 'snapImages', 'no_such_snap')));
  });

  it('still denies reading a missing CIRCLE, so invite codes cannot be enumerated', async () => {
    const db = testEnv.authenticatedContext('anyone').firestore();
    await assertFails(getDoc(doc(db, 'circles', 'ABC123')));
  });

  it('still denies an unauthenticated read of a missing snap', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'snaps', 'no_such_snap')));
  });

  it('still denies a non-member reading a snap that DOES exist', async () => {
    // The null branch must not have loosened the real membership check.
    const cid = nextId('circle');
    const sid = nextId('snap');
    await seedCircle(cid, ['member_a', 'member_b']);
    await seedSnap(sid, cid, 'member_a');

    const db = testEnv.authenticatedContext('outsider').firestore();
    await assertFails(getDoc(doc(db, 'snaps', sid)));
    await assertFails(getDoc(doc(db, 'snapImages', sid)));
  });
});

describe('Snaps whose circle does not exist are unreadable', () => {
  it('denies reading a snap pointing at a missing circle', async () => {
    const sid = nextId('snap');
    await seedSnap(sid, 'circle_that_does_not_exist', 'member_a');

    const anyoneDb = testEnv.authenticatedContext('member_a').firestore();
    await assertFails(getDoc(doc(anyoneDb, 'snaps', sid)));
    await assertFails(getDoc(doc(anyoneDb, 'snapImages', sid)));
  });

  it('denies creating a snap in a circle that does not exist', async () => {
    const callerDb = testEnv.authenticatedContext('member_a').firestore();
    await assertFails(
      setDoc(doc(callerDb, 'snaps', nextId('snap')), {
        id: 'x',
        circleId: 'circle_that_does_not_exist',
        senderId: 'member_a',
        senderName: 'X',
        thumbData: 'data:image/jpeg;base64,AAA=',
        caption: 'hi',
        filterStyle: 'normal',
        createdAtISO: new Date().toISOString(),
      }),
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 9 (M7): A sole member can move to another circle
 * Validates: Requirements 1.14, 2.14
 *
 * User A is the only member of circle X and enters the code of circle Y, which
 * has one member (B). After joining Y, A must be able to leave X by writing
 * `memberIds: [A] -> []`. Bug-condition exploration test: on the unfixed rules
 * the shrink is denied, so this is expected to FAIL there.
 */
describe('Property 9 (M7): A sole member can leave their circle to join another', () => {
  it('allows the sole member to shrink memberIds from [A] to []', async () => {
    const a = 'sole_a';
    const cid = nextId('circle');
    await seedCircle(cid, [a]);

    const aDb = testEnv.authenticatedContext(a).firestore();
    await assertSucceeds(updateDoc(doc(aDb, 'circles', cid), { memberIds: [] }));
  });

  it('lets A join Y and then leave X, for any distinct A and B', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uidArb, { minLength: 2, maxLength: 2 }),
        async ([a, b]) => {
          const x = nextId('circleX');
          const y = nextId('circleY');
          await seedCircle(x, [a]);
          await seedCircle(y, [b]);

          const aDb = testEnv.authenticatedContext(a).firestore();
          // Join Y first (already permitted on F), then leave X.
          await assertSucceeds(updateDoc(doc(aDb, 'circles', y), { memberIds: [b, a] }));
          await assertSucceeds(updateDoc(doc(aDb, 'circles', x), { memberIds: [] }));
        },
      ),
      { numRuns: 10 },
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 12 (L3): Reactions and images match their snap's circle
 * Validates: Requirements 1.17, 2.17
 *
 * A caller who belongs to circles X and Y must not be able to create
 * `snapReactions/{sid}` or `snapImages/{sid}` for a snap in X while tagging the
 * doc with `circleId: Y`. The payload is otherwise valid (own-key-only reaction,
 * snap sent by the partner), so the mismatched circleId is the only defect.
 */
describe('Property 12 (L3): Reactions and images must carry their snap\'s circleId', () => {
  /** Seed X = [a, b], Y = [a, c], and a snap in X sent by b (no snapImage yet). */
  async function seedTwoCircles(a, b, c) {
    const x = nextId('l3_x');
    const y = nextId('l3_y');
    const sid = nextId('l3_snap');
    await seedCircle(x, [a, b]);
    await seedCircle(y, [a, c]);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'snaps', sid), {
        id: sid,
        circleId: x,
        senderId: b,
        senderName: 'Seed Sender',
        thumbData: 'data:image/jpeg;base64,AAA=',
        caption: 'seed',
        filterStyle: 'normal',
        createdAtISO: new Date().toISOString(),
      });
    });
    return { x, y, sid };
  }

  const actorsArb = fc
    .uniqueArray(uidArb, { minLength: 3, maxLength: 3 })
    .map(([a, b, c]) => ({ a, b, c }));

  it('sanity: the same payloads with the snap\'s own circleId are allowed', async () => {
    await fc.assert(
      fc.asyncProperty(actorsArb, async ({ a, b, c }) => {
        const { x, sid } = await seedTwoCircles(a, b, c);
        const db = testEnv.authenticatedContext(a).firestore();
        await assertSucceeds(
          setDoc(doc(db, 'snapReactions', sid), {
            snapId: sid,
            circleId: x,
            reactions: { [a]: '❤️' },
          }),
        );
        await assertSucceeds(
          setDoc(doc(db, 'snapImages', sid), {
            snapId: sid,
            circleId: x,
            fullData: 'data:image/jpeg;base64,AAA=',
          }),
        );
      }),
      { numRuns: 10 },
    );
  });

  it('denies snapReactions and snapImages creates whose circleId differs from the snap\'s', async () => {
    await fc.assert(
      fc.asyncProperty(actorsArb, async ({ a, b, c }) => {
        const { y, sid } = await seedTwoCircles(a, b, c);
        const db = testEnv.authenticatedContext(a).firestore();
        await assertFails(
          setDoc(doc(db, 'snapReactions', sid), {
            snapId: sid,
            circleId: y,
            reactions: { [a]: '❤️' },
          }),
        );
        await assertFails(
          setDoc(doc(db, 'snapImages', sid), {
            snapId: sid,
            circleId: y,
            fullData: 'data:image/jpeg;base64,AAA=',
          }),
        );
      }),
      { numRuns: 10 },
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 19: Preservation - Security rules outside L3 and M7
 * Validates: Requirements 3.11, 3.12
 *
 * Every (actor, operation) pair below is outside the bug conditions: no
 * sole-member leave, no operation on an emptied circle, and no reaction or
 * image create whose circleId differs from its snap's. The fix must allow or
 * deny each one exactly as the current rules do.
 *
 * The ORACLE table was recorded by running each pair against the emulator with
 * the unfixed rules. Notable observations: reordering a two-member circle to
 * [B, A] is denied for everyone, and an outsider appending themselves to a
 * full circle is denied by the two-person cap. The sole member of [A] may
 * append themselves again, producing [A, A], because the append shape only
 * checks `concat([caller])` and the size cap.
 */
describe('Property 19 (preservation): circle, reaction and image rules outside L3 and M7', () => {
  const ACTORS = ['A', 'B', 'C', 'anon'];

  /** Firestore handle for an actor; `anon` is unauthenticated. */
  function dbFor(actor, u) {
    return actor === 'anon'
      ? testEnv.unauthenticatedContext().firestore()
      : testEnv.authenticatedContext(u[actor]).firestore();
  }

  /** The caller's uid, or a placeholder for the unauthenticated actor. */
  const callerUid = (actor, u) => (actor === 'anon' ? 'anon_uid' : u[actor]);

  /** Seed X = [A, B] with a snap in X sent by B (no snapImage yet). */
  async function seedPairWithSnap(u) {
    const cid = nextId('p19_pair');
    const sid = nextId('p19_snap');
    await seedCircle(cid, [u.A, u.B]);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'snaps', sid), {
        id: sid,
        circleId: cid,
        senderId: u.B,
        senderName: 'Seed Sender',
        thumbData: 'data:image/jpeg;base64,AAA=',
        caption: 'seed',
        filterStyle: 'normal',
        createdAtISO: new Date().toISOString(),
      });
    });
    return { cid, sid };
  }

  /**
   * Operations. Each sets up its own fresh documents and returns the request
   * promise for the given actor.
   */
  const OPS = {
    // ---- two-member circle [A, B] ----
    pairShrinkToA: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.A] });
    },
    pairShrinkToB: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.B] });
    },
    pairShrinkToEmpty: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [] });
    },
    pairReorder: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.B, u.A] });
    },
    pairAddOutsider: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.A, u.B, u.C] });
    },
    pairAppendCaller: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), {
        memberIds: [u.A, u.B, callerUid(actor, u)],
      });
    },
    pairDelete: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return deleteDoc(doc(dbFor(actor, u), 'circles', cid));
    },
    pairRead: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return getDoc(doc(dbFor(actor, u), 'circles', cid));
    },
    pairRejoinNoop: async (actor, u) => {
      const cid = nextId('p19_pair');
      await seedCircle(cid, [u.A, u.B]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.A, u.B] });
    },

    // ---- creates on a fresh id ----
    createCreatorOnly: async (actor, u) =>
      setDoc(doc(dbFor(actor, u), 'circles', nextId('p19_new')), {
        name: 'New', memberIds: [callerUid(actor, u)],
      }),
    createWithOther: async (actor, u) => {
      const other = actor === 'A' ? u.B : u.A;
      return setDoc(doc(dbFor(actor, u), 'circles', nextId('p19_new')), {
        name: 'New', memberIds: [callerUid(actor, u), other],
      });
    },
    createForSomeoneElse: async (actor, u) => {
      const other = actor === 'C' ? u.A : u.C;
      return setDoc(doc(dbFor(actor, u), 'circles', nextId('p19_new')), {
        name: 'New', memberIds: [other],
      });
    },
    createThreeMembers: async (actor, u) =>
      setDoc(doc(dbFor(actor, u), 'circles', nextId('p19_new')), {
        name: 'New', memberIds: [callerUid(actor, u), `${u.A}_x`, `${u.B}_y`],
      }),

    // ---- one-member circle [A] (never shrunk) ----
    soloJoinByCaller: async (actor, u) => {
      const cid = nextId('p19_solo');
      await seedCircle(cid, [u.A]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), {
        memberIds: [u.A, callerUid(actor, u)],
      });
    },
    soloAddSomeoneElse: async (actor, u) => {
      const cid = nextId('p19_solo');
      await seedCircle(cid, [u.A]);
      const other = actor === 'B' ? u.C : u.B;
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.A, other] });
    },
    soloRejoinNoop: async (actor, u) => {
      const cid = nextId('p19_solo');
      await seedCircle(cid, [u.A]);
      return updateDoc(doc(dbFor(actor, u), 'circles', cid), { memberIds: [u.A] });
    },
    soloRead: async (actor, u) => {
      const cid = nextId('p19_solo');
      await seedCircle(cid, [u.A]);
      return getDoc(doc(dbFor(actor, u), 'circles', cid));
    },

    // ---- reaction / image creates with the snap's own circleId ----
    reactionMatching: async (actor, u) => {
      const { cid, sid } = await seedPairWithSnap(u);
      return setDoc(doc(dbFor(actor, u), 'snapReactions', sid), {
        snapId: sid, circleId: cid, reactions: { [callerUid(actor, u)]: '❤️' },
      });
    },
    imageMatching: async (actor, u) => {
      const { cid, sid } = await seedPairWithSnap(u);
      return setDoc(doc(dbFor(actor, u), 'snapImages', sid), {
        snapId: sid, circleId: cid, fullData: 'data:image/jpeg;base64,AAA=',
      });
    },
  };

  // Observed on the unfixed rules. Columns: A, B, C (outsider), anon.
  // A is the only member of every one-member circle; the reaction/image snap
  // is sent by B, so B reacting is the self-reaction ban.
  const ORACLE = {
    pairShrinkToA:        ['deny', 'deny', 'deny', 'deny'],
    pairShrinkToB:        ['deny', 'deny', 'deny', 'deny'],
    pairShrinkToEmpty:    ['deny', 'deny', 'deny', 'deny'],
    pairReorder:          ['deny', 'deny', 'deny', 'deny'],
    pairAddOutsider:      ['deny', 'deny', 'deny', 'deny'],
    pairAppendCaller:     ['deny', 'deny', 'deny', 'deny'],
    pairDelete:           ['deny', 'deny', 'deny', 'deny'],
    pairRead:             ['allow', 'allow', 'deny', 'deny'],
    pairRejoinNoop:       ['allow', 'allow', 'deny', 'deny'],
    createCreatorOnly:    ['allow', 'allow', 'allow', 'deny'],
    createWithOther:      ['deny', 'deny', 'deny', 'deny'],
    createForSomeoneElse: ['deny', 'deny', 'deny', 'deny'],
    createThreeMembers:   ['deny', 'deny', 'deny', 'deny'],
    soloJoinByCaller:     ['allow', 'allow', 'allow', 'deny'],
    soloAddSomeoneElse:   ['deny', 'deny', 'deny', 'deny'],
    soloRejoinNoop:       ['allow', 'deny', 'deny', 'deny'],
    soloRead:             ['allow', 'deny', 'deny', 'deny'],
    reactionMatching:     ['allow', 'deny', 'deny', 'deny'],
    imageMatching:        ['allow', 'allow', 'deny', 'deny'],
  };

  const expected = (op, actor) => ORACLE[op][ACTORS.indexOf(actor)];

  /** Run one pair and report 'allow' or 'deny' (permission-denied only). */
  async function observe(op, actor, u) {
    try {
      await OPS[op](actor, u);
      return 'allow';
    } catch (err) {
      if (err?.code === 'permission-denied' || /PERMISSION_DENIED/i.test(String(err?.message))) {
        return 'deny';
      }
      throw err;
    }
  }

  const usersArb = fc
    .uniqueArray(uidArb, { minLength: 3, maxLength: 3 })
    .map(([A, B, C]) => ({ A, B, C }));

  it('matches the observed allow/deny for every (actor, operation) pair', async () => {
    const u = { A: 'p19_a', B: 'p19_b', C: 'p19_c' };
    const mismatches = [];
    for (const op of Object.keys(ORACLE)) {
      for (const actor of ACTORS) {
        const got = await observe(op, actor, u);
        if (got !== expected(op, actor)) mismatches.push(`${op}/${actor}: got ${got}`);
      }
    }
    if (mismatches.length) throw new Error(`Oracle mismatch:\n${mismatches.join('\n')}`);
  });

  it('matches the observed allow/deny across generated users and sampled pairs', async () => {
    await fc.assert(
      fc.asyncProperty(
        usersArb,
        fc.constantFrom(...Object.keys(ORACLE)),
        fc.constantFrom(...ACTORS),
        async (u, op, actor) => {
          const got = await observe(op, actor, u);
          if (got !== expected(op, actor)) {
            throw new Error(`${op}/${actor}: expected ${expected(op, actor)}, got ${got}`);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});

/**
 * Feature: snapit-bug-sweep, Property 9 (M7): Emptied circles stay closed
 * Validates: Requirements 2.14, 3.11
 *
 * After its sole member leaves, a circle's `memberIds` is `[]`. Nobody may read
 * it, join it, re-create it or delete it, and only a sole member may empty a
 * circle.
 */
describe('Property 9 (M7): Emptied circles are unreadable, unjoinable and permanent', () => {
  const FORMER = 'tomb_former';
  const OTHER = 'tomb_other';

  async function seedTombstone() {
    const cid = nextId('tomb');
    await seedCircle(cid, []);
    return cid;
  }

  it('denies reads by the former member and by anyone else', async () => {
    const cid = await seedTombstone();
    for (const uid of [FORMER, OTHER]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(getDoc(doc(db, 'circles', cid)));
    }
  });

  it('denies joining by appending the caller', async () => {
    const cid = await seedTombstone();
    for (const uid of [FORMER, OTHER]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(updateDoc(doc(db, 'circles', cid), { memberIds: [uid] }));
    }
  });

  it('denies re-creating the circle with setDoc', async () => {
    const cid = await seedTombstone();
    for (const uid of [FORMER, OTHER]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(
        setDoc(doc(db, 'circles', cid), {
          id: cid,
          name: 'Revived',
          inviteCode: 'ABC123',
          memberIds: [uid],
          createdBy: uid,
          createdAtISO: new Date().toISOString(),
        }),
      );
    }
  });

  it('denies deleting the circle', async () => {
    const cid = await seedTombstone();
    for (const uid of [FORMER, OTHER]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(deleteDoc(doc(db, 'circles', cid)));
    }
  });

  it('denies emptying a circle to anyone but its sole member', async () => {
    const solo = nextId('tomb_solo');
    await seedCircle(solo, [FORMER]);
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(updateDoc(doc(otherDb, 'circles', solo), { memberIds: [] }));

    const pair = nextId('tomb_pair');
    await seedCircle(pair, [FORMER, OTHER]);
    for (const uid of [FORMER, OTHER]) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(updateDoc(doc(db, 'circles', pair), { memberIds: [] }));
    }
  });
});

/**
 * `unlockNotifiedAt` on a love note is the relay's "already announced" marker. Only
 * the service account writes it; no client may set it at create time or set or clear
 * it later, while normal note create, read and cancel keep working with it present.
 */
describe('loveNotes.unlockNotifiedAt is server-only', () => {
  const CID = 'unlock_circle';
  const AUTHOR = 'unlock_author';
  const RECIPIENT = 'unlock_recipient';

  function lockedNote(id, extra = {}) {
    return {
      id,
      circleId: CID,
      authorId: AUTHOR,
      recipientId: RECIPIENT,
      kind: 'locked',
      label: '',
      unlockAt: new Date(Date.now() - 60_000),
      cancelled: false,
      createdAt: new Date(),
      ...extra,
    };
  }

  async function seedNote(id, extra) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'loveNotes', id), lockedNote(id, extra));
    });
  }

  beforeEach(async () => {
    await seedCircle(CID, [AUTHOR, RECIPIENT]);
  });

  it('still lets the author create a note without the field', async () => {
    const db = testEnv.authenticatedContext(AUTHOR).firestore();
    await assertSucceeds(setDoc(doc(db, 'loveNotes', 'n_ok'), lockedNote('n_ok')));
  });

  it.each([
    ['a timestamp', new Date()],
    ['null', null],
  ])('denies a create that pre-sets it to %s', async (_label, value) => {
    const db = testEnv.authenticatedContext(AUTHOR).firestore();
    await assertFails(
      setDoc(doc(db, 'loveNotes', 'n_pre'), lockedNote('n_pre', { unlockNotifiedAt: value }))
    );
  });

  it.each([AUTHOR, RECIPIENT])('denies %s setting it on an existing note', async (uid) => {
    await seedNote('n_set');
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertFails(updateDoc(doc(db, 'loveNotes', 'n_set'), { unlockNotifiedAt: new Date() }));
  });

  it.each([AUTHOR, RECIPIENT])('denies %s clearing it once the relay wrote it', async (uid) => {
    await seedNote('n_clear', { unlockNotifiedAt: new Date() });
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertFails(updateDoc(doc(db, 'loveNotes', 'n_clear'), { unlockNotifiedAt: deleteField() }));
  });

  it('lets both partners read a note carrying it, and the author cancel it', async () => {
    await seedNote('n_read', { unlockNotifiedAt: new Date() });
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext(RECIPIENT).firestore(), 'loveNotes', 'n_read')));
    const authorDb = testEnv.authenticatedContext(AUTHOR).firestore();
    await assertSucceeds(getDoc(doc(authorDb, 'loveNotes', 'n_read')));
    await assertSucceeds(updateDoc(doc(authorDb, 'loveNotes', 'n_read'), { cancelled: true }));
  });
});

/**
 * `deleteLoveNote` removes `loveNotes/{id}` and `loveNoteBodies/{id}` in one batch.
 * Only the author may delete either document, cancelled or not.
 */
describe('loveNotes: only the author deletes a note and its body', () => {
  const CID = 'delete_circle';
  const AUTHOR = 'delete_author';
  const RECIPIENT = 'delete_recipient';
  const OUTSIDER = 'delete_outsider';

  async function seedNote(id, extra = {}, { body = true } = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'loveNotes', id), {
        id,
        circleId: CID,
        authorId: AUTHOR,
        recipientId: RECIPIENT,
        kind: 'romantic',
        label: '',
        unlockAt: null,
        cancelled: false,
        createdAt: new Date(),
        ...extra,
      });
      if (body) {
        await setDoc(doc(db, 'loveNoteBodies', id), { noteId: id, circleId: CID, text: 'words' });
      }
    });
  }

  function deleteBoth(uid, id) {
    const db = testEnv.authenticatedContext(uid).firestore();
    const batch = writeBatch(db);
    batch.delete(doc(db, 'loveNoteBodies', id));
    batch.delete(doc(db, 'loveNotes', id));
    return batch.commit();
  }

  async function exists(path, id) {
    let found;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      found = (await getDoc(doc(ctx.firestore(), path, id))).exists();
    });
    return found;
  }

  beforeEach(async () => {
    await seedCircle(CID, [AUTHOR, RECIPIENT]);
  });

  it.each([
    ['a live note', {}],
    ['a cancelled note', { cancelled: true }],
    ['a locked note before it opens', { kind: 'locked', unlockAt: new Date(Date.now() + 86_400_000) }],
  ])('lets the author delete %s and its body in one batch', async (_label, extra) => {
    await seedNote('n_del', extra);
    await assertSucceeds(deleteBoth(AUTHOR, 'n_del'));
    expect(await exists('loveNotes', 'n_del')).toBe(false);
    expect(await exists('loveNoteBodies', 'n_del')).toBe(false);
  });

  it('lets the author delete a note whose body is already gone', async () => {
    await seedNote('n_nobody', {}, { body: false });
    await assertSucceeds(deleteBoth(AUTHOR, 'n_nobody'));
    expect(await exists('loveNotes', 'n_nobody')).toBe(false);
  });

  it.each([RECIPIENT, OUTSIDER])('denies %s deleting the note, the body, or both', async (uid) => {
    await seedNote('n_keep');
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertFails(deleteBoth(uid, 'n_keep'));
    await assertFails(deleteDoc(doc(db, 'loveNotes', 'n_keep')));
    await assertFails(deleteDoc(doc(db, 'loveNoteBodies', 'n_keep')));
    expect(await exists('loveNotes', 'n_keep')).toBe(true);
    expect(await exists('loveNoteBodies', 'n_keep')).toBe(true);
  });
});

describe('sweetMessages: author-written, author-or-recipient readable', () => {
  const CID = 'sweet_circle';
  const AUTHOR = 'sweet_author';
  const RECIPIENT = 'sweet_recipient';
  const OUTSIDER = 'sweet_outsider';
  const OTHER_CID = 'sweet_other_circle';

  const db = (uid) => testEnv.authenticatedContext(uid).firestore();

  function line(extra = {}) {
    return {
      circleId: CID,
      authorId: AUTHOR,
      recipientId: RECIPIENT,
      category: 'cute',
      text: 'You are lovely.',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      ...extra,
    };
  }

  async function seedLine(id, extra = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'sweetMessages', id), {
        ...line(extra),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
  }

  beforeEach(async () => {
    await seedCircle(CID, [AUTHOR, RECIPIENT]);
    await seedCircle(OTHER_CID, [OUTSIDER, AUTHOR]);
  });

  it('lets the author create a line for the other member', async () => {
    await assertSucceeds(setDoc(doc(db(AUTHOR), 'sweetMessages', 'ok'), line()));
  });

  it('accepts 120 characters, including multi-byte ones, and rejects 121', async () => {
    const max = '’'.repeat(120);
    await assertSucceeds(setDoc(doc(db(AUTHOR), 'sweetMessages', 'max'), line({ text: max })));
    await assertFails(
      setDoc(doc(db(AUTHOR), 'sweetMessages', 'over'), line({ text: `${max}a` }))
    );
  });

  it.each([
    ['a forged author', { authorId: RECIPIENT }],
    ['a self-addressed line', { recipientId: AUTHOR }],
    ['a recipient outside the circle', { recipientId: OUTSIDER }],
    ['an unknown category', { category: 'spicy' }],
    ['empty text', { text: '' }],
    ['untrimmed text', { text: ' hi ' }],
    ['non-string text', { text: 7 }],
    ['an extra field', { authorName: 'Me' }],
    ['a client createdAt', { createdAt: new Date(0) }],
    ['a circle the caller is not in', { circleId: 'nope' }],
  ])('denies a create with %s', async (_label, extra) => {
    await assertFails(setDoc(doc(db(AUTHOR), 'sweetMessages', 'bad'), line(extra)));
  });

  it('denies a create with a missing field', async () => {
    const partial = line();
    delete partial.updatedAt;
    await assertFails(setDoc(doc(db(AUTHOR), 'sweetMessages', 'partial'), partial));
  });

  it('denies a member creating a line for someone in another of their circles', async () => {
    await assertFails(
      setDoc(
        doc(db(AUTHOR), 'sweetMessages', 'cross'),
        line({ circleId: OTHER_CID, recipientId: RECIPIENT })
      )
    );
  });

  it('lets the author and the recipient read, and nobody else', async () => {
    await seedLine('r1');
    await assertSucceeds(getDoc(doc(db(AUTHOR), 'sweetMessages', 'r1')));
    await assertSucceeds(getDoc(doc(db(RECIPIENT), 'sweetMessages', 'r1')));
    await assertFails(getDoc(doc(db(OUTSIDER), 'sweetMessages', 'r1')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'sweetMessages', 'r1')));
  });

  it('allows the two list queries the app makes, and denies an unscoped one', async () => {
    await seedLine('q1');
    const lines = (uid) => collection(db(uid), 'sweetMessages');
    await assertSucceeds(
      getDocs(
        query(
          lines(AUTHOR),
          where('circleId', '==', CID),
          where('authorId', '==', AUTHOR),
          orderBy('createdAt', 'desc')
        )
      )
    );
    await assertSucceeds(
      getDocs(
        query(
          lines(RECIPIENT),
          where('circleId', '==', CID),
          where('recipientId', '==', RECIPIENT),
          orderBy('createdAt', 'desc')
        )
      )
    );
    await assertFails(getDocs(query(lines(RECIPIENT), where('circleId', '==', CID))));
    await assertFails(
      getDocs(
        query(lines(OUTSIDER), where('circleId', '==', CID), where('authorId', '==', AUTHOR))
      )
    );
  });

  it('lets the author edit text and category only', async () => {
    await seedLine('u1');
    const ref = doc(db(AUTHOR), 'sweetMessages', 'u1');
    await assertSucceeds(
      updateDoc(ref, { text: 'Keep going.', category: 'motivational', updatedAt: serverTimestamp() })
    );
    await assertFails(updateDoc(ref, { recipientId: OUTSIDER, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { authorId: RECIPIENT, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { circleId: OTHER_CID, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { text: 'x'.repeat(121), updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { category: 'spicy', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { text: 'no timestamp' }));
  });

  it('denies the recipient editing or deleting', async () => {
    await seedLine('u2');
    const ref = doc(db(RECIPIENT), 'sweetMessages', 'u2');
    await assertFails(updateDoc(ref, { text: 'mine now', updatedAt: serverTimestamp() }));
    await assertFails(deleteDoc(ref));
  });

  it('lets the author delete', async () => {
    await seedLine('d1');
    await assertSucceeds(deleteDoc(doc(db(AUTHOR), 'sweetMessages', 'd1')));
  });
});

describe('sweetMessageSettings: any member, built-in ids only', () => {
  const CID = 'settings_circle';
  const A = 'settings_a';
  const B = 'settings_b';
  const OUTSIDER = 'settings_outsider';
  const ref = (uid) => doc(testEnv.authenticatedContext(uid).firestore(), 'sweetMessageSettings', CID);

  beforeEach(async () => {
    await seedCircle(CID, [A, B]);
  });

  it('lets either member write and read the hide list', async () => {
    await assertSucceeds(setDoc(ref(A), { hiddenBuiltinIds: ['cute-01', 'motivational-123'] }));
    await assertSucceeds(setDoc(ref(B), { hiddenBuiltinIds: [] }));
    await assertSucceeds(getDoc(ref(A)));
    await assertSucceeds(getDoc(ref(B)));
  });

  it('lets a member hide every real built-in line at once', async () => {
    const { loadSweetMessages } = await import('../src/utils/sweetMessages.js');
    const ids = (await loadSweetMessages()).map((line) => line.id);
    expect(ids.length).toBeGreaterThanOrEqual(1000);
    await assertSucceeds(setDoc(ref(A), { hiddenBuiltinIds: ids }));
  });

  it('denies a non-member', async () => {
    await assertFails(setDoc(ref(OUTSIDER), { hiddenBuiltinIds: [] }));
    await assertFails(getDoc(ref(OUTSIDER)));
  });

  it.each([
    ['a custom id', ['custom-abc']],
    ['a one-digit index', ['cute-1']],
    ['a five-digit index', ['cute-12345']],
    ['a non-string', [7]],
    ['a duplicate', ['cute-01', 'cute-01']],
    ['an id with a comma trick', ['cute-01,cute-02']],
  ])('denies %s', async (_label, ids) => {
    await assertFails(setDoc(ref(A), { hiddenBuiltinIds: ids }));
  });

  it('denies extra fields and a non-list', async () => {
    await assertFails(setDoc(ref(A), { hiddenBuiltinIds: [], note: 'x' }));
    await assertFails(setDoc(ref(A), { hiddenBuiltinIds: 'cute-01' }));
  });

  it('denies deleting the settings doc', async () => {
    await assertSucceeds(setDoc(ref(A), { hiddenBuiltinIds: [] }));
    await assertFails(deleteDoc(ref(A)));
  });
});

/**
 * `loveNotes.unlockDay`: the picked calendar day, display-only. Optional; a
 * `YYYY-MM-DD` string only on a locked note; immutable after create.
 */
describe('loveNotes.unlockDay', () => {
  const CID = 'day_circle';
  const AUTHOR = 'day_author';
  const RECIPIENT = 'day_recipient';

  function note(id, extra = {}) {
    return {
      id,
      circleId: CID,
      authorId: AUTHOR,
      recipientId: RECIPIENT,
      kind: 'locked',
      label: '',
      unlockAt: new Date(Date.now() + 86_400_000),
      cancelled: false,
      createdAt: new Date(),
      ...extra,
    };
  }

  const authorDb = () => testEnv.authenticatedContext(AUTHOR).firestore();

  beforeEach(async () => {
    await seedCircle(CID, [AUTHOR, RECIPIENT]);
  });

  it.each([
    ['a locked note with a YYYY-MM-DD day', { unlockDay: '2026-02-14' }],
    ['a locked note without the field', {}],
    ['a locked note with null', { unlockDay: null }],
    ['a romantic note without the field', { kind: 'romantic', unlockAt: null }],
    ['a romantic note with null', { kind: 'romantic', unlockAt: null, unlockDay: null }],
  ])('allows creating %s', async (_label, extra) => {
    await assertSucceeds(setDoc(doc(authorDb(), 'loveNotes', 'n_ok'), note('n_ok', extra)));
  });

  it.each([
    ['on a romantic note', { kind: 'romantic', unlockAt: null, unlockDay: '2026-02-14' }],
    ['on a secret note', { kind: 'secret', unlockAt: null, unlockDay: '2026-02-14' }],
    ['as a timestamp', { unlockDay: new Date() }],
    ['as a number', { unlockDay: 20260214 }],
    ['without zero padding', { unlockDay: '2026-2-14' }],
    ['with a time part', { unlockDay: '2026-02-14T00:00:00Z' }],
    ['as an empty string', { unlockDay: '' }],
    ['as free text', { unlockDay: 'Valentine' }],
  ])('denies unlockDay %s', async (_label, extra) => {
    await assertFails(setDoc(doc(authorDb(), 'loveNotes', 'n_bad'), note('n_bad', extra)));
  });

  it.each([
    ['changing it', { unlockDay: '2026-01-01' }],
    ['clearing it', { unlockDay: deleteField() }],
    ['changing it alongside a cancel', { cancelled: true, unlockDay: '2026-01-01' }],
  ])('denies the author %s after create', async (_label, update) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'loveNotes', 'n_fix'), note('n_fix', { unlockDay: '2026-02-14' }));
    });
    await assertFails(updateDoc(doc(authorDb(), 'loveNotes', 'n_fix'), update));
  });

  it('denies adding it to a note created without one, and still allows a cancel', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'loveNotes', 'n_add'), note('n_add'));
    });
    await assertFails(updateDoc(doc(authorDb(), 'loveNotes', 'n_add'), { unlockDay: '2026-02-14' }));
    await assertSucceeds(updateDoc(doc(authorDb(), 'loveNotes', 'n_add'), { cancelled: true }));
  });
});

/** Memories: either member reads, only the author deletes. */
describe('memories: only the author deletes', () => {
  const CID = 'memory_circle';
  const AUTHOR = 'memory_author';
  const PARTNER = 'memory_partner';
  const OUTSIDER = 'memory_outsider';

  async function seedMemory(id) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'memories', id), {
        id,
        circleId: CID,
        authorId: AUTHOR,
        snapId: null,
        story: 'a story',
        happenedAt: null,
        quiz: null,
        createdAt: new Date(),
      });
    });
  }

  async function exists(id) {
    let found;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      found = (await getDoc(doc(ctx.firestore(), 'memories', id))).exists();
    });
    return found;
  }

  const ref = (uid, id) => doc(testEnv.authenticatedContext(uid).firestore(), 'memories', id);

  beforeEach(async () => {
    await seedCircle(CID, [AUTHOR, PARTNER]);
  });

  it('lets the author delete their memory', async () => {
    await seedMemory('m_del');
    await assertSucceeds(deleteDoc(ref(AUTHOR, 'm_del')));
    expect(await exists('m_del')).toBe(false);
  });

  it.each([PARTNER, OUTSIDER])('denies %s deleting it', async (uid) => {
    await seedMemory('m_keep');
    await assertFails(deleteDoc(ref(uid, 'm_keep')));
    expect(await exists('m_keep')).toBe(true);
  });

  it('still lets the partner read it', async () => {
    await seedMemory('m_read');
    await assertSucceeds(getDoc(ref(PARTNER, 'm_read')));
  });

  it('allows deleting a memory that is already gone', async () => {
    await assertSucceeds(deleteDoc(ref(AUTHOR, 'm_gone')));
  });

  it('denies an unauthenticated delete', async () => {
    await seedMemory('m_anon');
    await assertFails(deleteDoc(doc(testEnv.unauthenticatedContext().firestore(), 'memories', 'm_anon')));
  });
});
