import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * End-to-end integration dry run.
 *
 * Drives the REAL service layer against the Auth + Firestore emulators with the
 * REAL `firestore.rules` loaded, covering the full journey a first-time pair goes
 * through: sign up, create a circle, join it from a second account, publish a
 * snap, read it back in realtime, load the full image, prune to the retention
 * quota, and get correctly refused when a third person tries to join.
 *
 * WHY THIS EXISTS: the unit tests mock Firestore, and the rules tests exercise
 * rules without the client. Neither can catch a disagreement BETWEEN them — a
 * write the rules reject, a query with no matching composite index, or a service
 * function that assumes a document shape the rules forbid. This suite is the only
 * place the client, the rules, and the indexes all have to agree.
 *
 * Canvas is the one thing a Node environment cannot provide, so
 * `makeSnapPayload` is stubbed with fixed data URLs. Everything downstream of it
 * — the size assertions, the two-document write, the rollback, the prune — is the
 * real implementation.
 *
 * Run with `npm run test:integration`.
 */

// --- Stub only the canvas-dependent encode step. -----------------------------
// The real module needs a DOM canvas. Its pure parts (`estimateBase64Bytes`,
// the byte caps) are re-exported unchanged so publishSnap's real size guards
// still run against these payloads.
const THUMB_DATA_URL = `data:image/jpeg;base64,${'A'.repeat(2048)}`;
const FULL_DATA_URL = `data:image/jpeg;base64,${'B'.repeat(8192)}`;

// --- Record every single-document read path, passing the call straight through.
// Lets the surprise-pool preservation suite assert that no locked body is ever
// requested early, which a denied-and-swallowed read could not show on its own.
// Bodies are read cache-first, so the cache read is recorded as well as the server
// one: a body already in the local cache never reaches `getDoc`.
const getDocPaths = vi.hoisted(() => []);

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getDoc: (ref, ...rest) => {
      getDocPaths.push(ref.path);
      return actual.getDoc(ref, ...rest);
    },
    getDocFromCache: (ref, ...rest) => {
      getDocPaths.push(ref.path);
      return actual.getDocFromCache(ref, ...rest);
    },
  };
});

vi.mock('../src/utils/imageOptimizer.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    makeSnapPayload: vi.fn(async () => ({ thumb: THUMB_DATA_URL, full: FULL_DATA_URL })),
  };
});

const {
  signUp,
  signIn,
  signOutUser,
  captureAndRegisterFcmToken,
  registerFcmToken,
  createCircle,
  joinCircleByCode,
  leaveSoleMemberCircle,
  publishSnap,
  subscribeLatestSnap,
  subscribeSnapHistory,
  subscribeCircles,
  loadFullImage,
  setSnapReaction,
  clearSnapReaction,
  subscribeSnapReactions,
  subscribeAuthState,
} = await import('../src/utils/firebaseService.js');

const { pruneCircle, SNAP_QUOTA } = await import('../src/utils/prune.js');
const { fetchLoveNotes, fetchMemories } = await import('../src/utils/loveService.js');
const { auth, db } = await import('../src/firebase.js');
const { doc, getDoc, setDoc, deleteDoc, serverTimestamp, writeBatch, Timestamp } = await import(
  'firebase/firestore'
);
const fc = (await import('fast-check')).default;

const PROJECT_ID = 'snapit-integration';
const EMULATOR_HOST = '127.0.0.1';
const FIRESTORE_PORT = 8080;

/** Unique suffix per run so repeated runs never collide on an email or id. */
const RUN = `${Date.now().toString(36)}`;
let seq = 0;
const uniq = (prefix) => `${prefix}_${RUN}_${seq++}`;
const emailFor = (label) => `${label}.${RUN}.${seq++}@example.com`;
const PASSWORD = 'Str0ng!pass';

/** Wipes all Firestore data between tests via the emulator's REST endpoint. */
async function clearFirestore() {
  const url =
    `http://${EMULATOR_HOST}:${FIRESTORE_PORT}/emulator/v1/projects/` +
    `${PROJECT_ID}/databases/(default)/documents`;
  const response = await fetch(url, { method: 'DELETE' });
  if (!response.ok) {
    throw new Error(`Failed to clear Firestore emulator: HTTP ${response.status}`);
  }
}

/** Waits for a listener callback to satisfy `predicate`, or rejects on timeout. */
function waitForListener(subscribe, predicate, description, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${description}`));
    }, timeoutMs);

    unsubscribe = subscribe((value, error) => {
      if (error) {
        return;
      }
      if (predicate(value)) {
        clearTimeout(timer);
        // Defer so the unsubscribe is not called from inside the SDK callback.
        setTimeout(() => unsubscribe(), 0);
        resolve(value);
      }
    });
  });
}

beforeAll(async () => {
  // Fail fast with a useful message if the emulators are not running.
  try {
    await fetch(`http://${EMULATOR_HOST}:${FIRESTORE_PORT}/`);
  } catch {
    throw new Error(
      'Firestore emulator is not reachable. Run `npm run test:integration`, which boots it.'
    );
  }
  await clearFirestore();
});

afterEach(async () => {
  if (auth.currentUser) {
    await signOutUser();
  }
  await clearFirestore();
});

afterAll(async () => {
  if (auth.currentUser) {
    await signOutUser();
  }
});

describe('A session that outlives a database wipe', () => {
  it('recreates the profile on restore, then creating a circle and recording a token both work', async () => {
    const user = await signUp(emailFor('wiped'), PASSWORD, 'Wren', 'seed-w');
    await clearFirestore();
    expect((await getDoc(doc(db, 'users', user.uid))).exists()).toBe(false);

    // Subscribing while signed in is a session restore.
    const restored = await waitForListener(
      (cb) => subscribeAuthState((u) => cb(u)),
      (u) => Boolean(u && u.uid === user.uid),
      'the restored user'
    );
    expect(restored.uid).toBe(user.uid);

    let profile = null;
    for (let i = 0; i < 50 && !profile?.exists(); i += 1) {
      profile = await getDoc(doc(db, 'users', user.uid));
      if (!profile.exists()) await new Promise((r) => setTimeout(r, 100));
    }
    expect(profile.exists()).toBe(true);
    expect(profile.data()).toMatchObject({ uid: user.uid, name: 'Wren' });

    const circle = await createCircle('After the wipe', user.uid);
    expect(circle.memberIds).toEqual([user.uid]);

    await registerFcmToken(user.uid, 'token-after-wipe');
    const after = await getDoc(doc(db, 'users', user.uid));
    expect(after.data().fcmTokens).toEqual(['token-after-wipe']);
  }, 30000);
});

describe('Dry run: account creation', () => {
  it('signs a new user up and writes their profile document', async () => {
    const email = emailFor('alex');
    const user = await signUp(email, PASSWORD, "Mom's Favourite", 'seed-abc');

    expect(user.uid).toBeTruthy();
    expect(user.email).toBe(email);

    // The display name survives sanitization with its apostrophe intact — the
    // regression that used to store `Mom&#x27;s Favourite`.
    expect(user.name).toBe("Mom's Favourite");
    expect(user.avatar.startsWith('data:image/svg+xml,')).toBe(true);

    const profile = await getDoc(doc(db, 'users', user.uid));
    expect(profile.exists()).toBe(true);
    expect(profile.data().name).toBe("Mom's Favourite");
  });

  it('signs an existing user back in', async () => {
    const email = emailFor('alex');
    const created = await signUp(email, PASSWORD, 'Alex');
    await signOutUser();

    const signedIn = await signIn(email, PASSWORD);
    expect(signedIn.uid).toBe(created.uid);
    expect(signedIn.name).toBe('Alex');
  });

  it('rejects a wrong password without establishing a session', async () => {
    const email = emailFor('alex');
    await signUp(email, PASSWORD, 'Alex');
    await signOutUser();

    await expect(signIn(email, 'not-the-password')).rejects.toThrow();
    expect(auth.currentUser).toBeNull();
  });

  it("signs out by removing only this device's FCM token", async () => {
    const email = emailFor('devices');
    const user = await signUp(email, PASSWORD, 'Devices');
    const THIS_DEVICE = 'fcm-token-this-device';
    const OTHER_DEVICE = 'fcm-token-other-device';

    const hadWindow = 'window' in globalThis;
    const previousWindow = globalThis.window;
    globalThis.window = {
      Capacitor: {
        Plugins: {
          WidgetCache: {
            getFcmToken: async () => ({ token: THIS_DEVICE }),
            clearAuthToken: async () => undefined,
            clearCache: async () => ({ cleared: true }),
          },
        },
      },
    };
    try {
      await registerFcmToken(user.uid, OTHER_DEVICE);
      expect(await captureAndRegisterFcmToken(user.uid)).toBe(THIS_DEVICE);
      const before = await getDoc(doc(db, 'users', user.uid));
      expect([...before.data().fcmTokens].sort()).toEqual([OTHER_DEVICE, THIS_DEVICE].sort());

      await signOutUser();
    } finally {
      if (hadWindow) globalThis.window = previousWindow;
      else delete globalThis.window;
    }

    await signIn(email, PASSWORD);
    const after = await getDoc(doc(db, 'users', user.uid));
    expect(after.data().fcmTokens).toEqual([OTHER_DEVICE]);
  });
});

describe('Dry run: pairing two people into a circle', () => {
  it('creates a circle, joins it from a second account, and refuses a third', async () => {
    // --- Person one creates the circle. ---
    const one = await signUp(emailFor('one'), PASSWORD, 'One');
    const circle = await createCircle('Our Circle', one.uid);

    expect(circle.inviteCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(circle.id).toBe(circle.inviteCode);
    expect(circle.memberIds).toEqual([one.uid]);

    // The creator can read their own circle back through the listener.
    const ownCircles = await waitForListener(
      (cb) => subscribeCircles(one.uid, cb),
      (circles) => circles.some((c) => c.id === circle.id),
      "the creator's circle listener"
    );
    expect(ownCircles.length).toBe(1);

    await signOutUser();

    // --- Person two joins with the code. ---
    const two = await signUp(emailFor('two'), PASSWORD, 'Two');
    const joined = await joinCircleByCode(circle.inviteCode, two.uid);
    expect(joined.memberIds).toEqual([one.uid, two.uid]);

    // Re-entering their own code is now an idempotent no-op, not a denial.
    await expect(joinCircleByCode(circle.inviteCode, two.uid)).resolves.toMatchObject({
      id: circle.id,
    });

    await signOutUser();

    // --- Person three is refused by the security rules. ---
    const three = await signUp(emailFor('three'), PASSWORD, 'Three');
    await expect(joinCircleByCode(circle.inviteCode, three.uid)).rejects.toThrow(
      /already full|Check the code/i
    );

    // And they genuinely cannot read the circle, so the refusal is not merely
    // cosmetic: the rules deny the read outright.
    await expect(getDoc(doc(db, 'circles', circle.id))).rejects.toThrow();

    // Membership is unchanged — still exactly the original two.
    await signOutUser();
    await signIn(two.email, PASSWORD);
    const asMember = await getDoc(doc(db, 'circles', circle.id));
    expect(asMember.data().memberIds).toEqual([one.uid, two.uid]);
  });

  it('lets a sole member join another circle and leaves the old one as a tombstone', async () => {
    const b = await signUp(emailFor('b'), PASSWORD, 'B');
    const y = await createCircle('Circle Y', b.uid);
    await signOutUser();

    const a = await signUp(emailFor('a'), PASSWORD, 'A');
    const x = await createCircle('Circle X', a.uid);

    // Join first, then leave: the order CircleManager uses.
    const joined = await joinCircleByCode(y.inviteCode, a.uid);
    expect(joined.memberIds).toEqual([b.uid, a.uid]);
    await leaveSoleMemberCircle(x.id);

    // A now belongs to Y alone; X is no longer readable to its former member.
    const circles = await waitForListener(
      (cb) => subscribeCircles(a.uid, cb),
      (list) => list.length === 1 && list[0].id === y.id,
      "A's circle listener after the move"
    );
    expect(circles[0].memberIds).toEqual([b.uid, a.uid]);
    await expect(getDoc(doc(db, 'circles', x.id))).rejects.toThrow();
    await signOutUser();

    // Nobody can join the emptied circle.
    const c = await signUp(emailFor('c'), PASSWORD, 'C');
    await expect(joinCircleByCode(x.inviteCode, c.uid)).rejects.toThrow();
  });

  it('rejects a malformed invite code before any network call', async () => {
    const user = await signUp(emailFor('solo'), PASSWORD, 'Solo');
    await expect(joinCircleByCode('nope', user.uid)).rejects.toThrow(/Invalid invite code/i);
  });

  it('rejects an unknown invite code', async () => {
    const user = await signUp(emailFor('solo'), PASSWORD, 'Solo');
    await expect(joinCircleByCode('ZZZZZZ', user.uid)).rejects.toThrow();
  });
});

describe('Dry run: publishing and receiving a snap', () => {
  it('publishes a snap and delivers it to the partner in realtime', async () => {
    const sender = await signUp(emailFor('sender'), PASSWORD, 'Sender');
    const circle = await createCircle('Shared', sender.uid);
    await signOutUser();

    const receiver = await signUp(emailFor('receiver'), PASSWORD, 'Receiver');
    await joinCircleByCode(circle.inviteCode, receiver.uid);
    await signOutUser();

    // --- The sender signs back in and publishes. ---
    const publisher = await signIn(sender.email, PASSWORD);

    const published = await publishSnap(
      {
        circleId: circle.id,
        caption: "Mom's dinner 7/4 — \"amazing\"",
        filterStyle: 'warm',
        imageDataUrl: FULL_DATA_URL,
      },
      publisher
    );

    expect(published.id).toBeTruthy();
    // Caption keeps its apostrophes, slash, and quotes.
    expect(published.caption).toBe("Mom's dinner 7/4 — \"amazing\"");
    expect(published.filterStyle).toBe('warm');

    // Both documents exist and share the id.
    const snapDoc = await getDoc(doc(db, 'snaps', published.id));
    const imageDoc = await getDoc(doc(db, 'snapImages', published.id));
    expect(snapDoc.exists()).toBe(true);
    expect(imageDoc.exists()).toBe(true);
    expect(snapDoc.data().thumbData).toBe(THUMB_DATA_URL);
    expect(imageDoc.data().fullData).toBe(FULL_DATA_URL);

    // --- The realtime listener delivers it (exercises the DESC composite index). ---
    const latest = await waitForListener(
      (cb) => subscribeLatestSnap(circle.id, cb),
      (snap) => snap && snap.id === published.id,
      'the latest-snap listener'
    );
    expect(latest.caption).toBe("Mom's dinner 7/4 — \"amazing\"");
    expect(latest.imageUrl).toBe(THUMB_DATA_URL);
    // createdAt resolved to a real ISO timestamp, not a fabricated fallback.
    expect(Number.isNaN(Date.parse(latest.createdAt))).toBe(false);

    // --- History listener returns thumbnails only. ---
    const history = await waitForListener(
      (cb) => subscribeSnapHistory(circle.id, 50, cb),
      (snaps) => snaps.length === 1,
      'the history listener'
    );
    expect(history[0].imageUrl).toBe(THUMB_DATA_URL);

    // --- Full image on demand. ---
    await expect(loadFullImage(published.id)).resolves.toBe(FULL_DATA_URL);

    // --- The PARTNER (a different account) sees the same snap. ---
    await signOutUser();
    await signIn(receiver.email, PASSWORD);
    const asPartner = await waitForListener(
      (cb) => subscribeLatestSnap(circle.id, cb),
      (snap) => snap && snap.id === published.id,
      "the partner's latest-snap listener"
    );
    expect(asPartner.senderName).toBe('Sender');
    await expect(loadFullImage(published.id)).resolves.toBe(FULL_DATA_URL);
  });

  it('falls back to the thumbnail when the full-image document is missing', async () => {
    const user = await signUp(emailFor('solo'), PASSWORD, 'Solo');
    const circle = await createCircle('Solo Circle', user.uid);

    const published = await publishSnap(
      { circleId: circle.id, caption: 'hi', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      user
    );

    await deleteDoc(doc(db, 'snapImages', published.id));
    await expect(loadFullImage(published.id)).resolves.toBe(THUMB_DATA_URL);
  });

  it('refuses to publish into a circle the user does not belong to', async () => {
    const owner = await signUp(emailFor('owner'), PASSWORD, 'Owner');
    const circle = await createCircle('Private', owner.uid);
    await signOutUser();

    const outsider = await signUp(emailFor('outsider'), PASSWORD, 'Outsider');
    await expect(
      publishSnap(
        { circleId: circle.id, caption: 'sneaky', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
        outsider
      )
    ).rejects.toThrow();

    // No orphaned snap document was left behind by the failed write.
    await signOutUser();
    await signIn(owner.email, PASSWORD);
    const history = await waitForListener(
      (cb) => subscribeSnapHistory(circle.id, 50, cb),
      () => true,
      'the history listener'
    );
    expect(history.length).toBe(0);
  });

  it('rejects an invalid image payload before writing anything', async () => {
    const user = await signUp(emailFor('solo'), PASSWORD, 'Solo');
    const circle = await createCircle('Solo Circle', user.uid);

    await expect(
      publishSnap(
        { circleId: circle.id, caption: 'x', filterStyle: 'normal', imageDataUrl: 'not-a-data-url' },
        user
      )
    ).rejects.toThrow(/Invalid image format/i);
  });
});

describe('Dry run: the widget shows only the partner\'s photo', () => {
  it('delivers the partner\'s latest snap and never your own', async () => {
    const alex = await signUp(emailFor('alex'), PASSWORD, 'Alex');
    const circle = await createCircle('Widget Circle', alex.uid);
    await signOutUser();

    const sam = await signUp(emailFor('sam'), PASSWORD, 'Sam');
    await joinCircleByCode(circle.inviteCode, sam.uid);

    // Sam sends one.
    const fromSam = await publishSnap(
      { circleId: circle.id, caption: 'from sam', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      sam
    );

    // Sam's own widget watches ALEX, so it must see nothing yet — even though
    // Sam's snap is the circle's most recent.
    const samsWidget = await new Promise((resolve) => {
      const unsubscribe = subscribeLatestSnap(
        circle.id,
        (snap) => {
          setTimeout(() => unsubscribe(), 0);
          resolve(snap);
        },
        { fromSenderId: alex.uid }
      );
    });
    expect(samsWidget).toBeNull();

    // Alex's widget watches SAM, so it sees Sam's snap.
    await signOutUser();
    await signIn(alex.email, PASSWORD);
    const alexsWidget = await waitForListener(
      (cb) => subscribeLatestSnap(circle.id, cb, { fromSenderId: sam.uid }),
      (snap) => snap && snap.id === fromSam.id,
      "Alex's widget"
    );
    expect(alexsWidget.senderName).toBe('Sam');

    // Alex now sends one too. Alex's widget must STILL show Sam's, not the newer
    // one Alex just sent — this is the whole point of the filter.
    const fromAlex = await publishSnap(
      { circleId: circle.id, caption: 'from alex', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      alex
    );
    const alexsWidgetAfter = await new Promise((resolve) => {
      const unsubscribe = subscribeLatestSnap(
        circle.id,
        (snap) => {
          setTimeout(() => unsubscribe(), 0);
          resolve(snap);
        },
        { fromSenderId: sam.uid }
      );
    });
    expect(alexsWidgetAfter.id).toBe(fromSam.id);
    expect(alexsWidgetAfter.id).not.toBe(fromAlex.id);

    // The unfiltered query still returns the circle's newest, which the shared
    // archive relies on.
    const newestInCircle = await waitForListener(
      (cb) => subscribeSnapHistory(circle.id, 50, cb),
      (snaps) => snaps.length === 2,
      'the shared archive'
    );
    expect(newestInCircle[0].id).toBe(fromAlex.id);
  });
});

describe('Dry run: reactions between partners', () => {
  it('lets the recipient leave, change, and remove a reaction', async () => {
    const alex = await signUp(emailFor('alex'), PASSWORD, 'Alex');
    const circle = await createCircle('React Circle', alex.uid);
    const alexSnap = await publishSnap(
      { circleId: circle.id, caption: 'react to me', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      alex
    );
    await signOutUser();

    const sam = await signUp(emailFor('sam'), PASSWORD, 'Sam');
    await joinCircleByCode(circle.inviteCode, sam.uid);

    // Sam is the recipient of Alex's snap, so Sam may react.
    await setSnapReaction(alexSnap.id, circle.id, '❤️');
    let reactions = await waitForListener(
      (cb) => subscribeSnapReactions(alexSnap.id, cb),
      (r) => r[sam.uid] === '❤️',
      "Sam's reaction"
    );
    expect(reactions[sam.uid]).toBe('❤️');

    // Changing it replaces rather than appends.
    await setSnapReaction(alexSnap.id, circle.id, '😂');
    reactions = await waitForListener(
      (cb) => subscribeSnapReactions(alexSnap.id, cb),
      (r) => r[sam.uid] === '😂',
      "Sam's changed reaction"
    );
    expect(Object.keys(reactions)).toEqual([sam.uid]);

    // Sam sends their own snap; Alex is the recipient of that one and may react to
    // it. Reactions are therefore per-snap and one-way, never a shared tally.
    const samSnap = await publishSnap(
      { circleId: circle.id, caption: 'now you', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      sam
    );
    await signOutUser();
    await signIn(alex.email, PASSWORD);
    await setSnapReaction(samSnap.id, circle.id, '🔥');
    const onSamSnap = await waitForListener(
      (cb) => subscribeSnapReactions(samSnap.id, cb),
      (r) => r[alex.uid] === '🔥',
      "Alex's reaction on Sam's snap"
    );
    expect(onSamSnap[alex.uid]).toBe('🔥');

    // Alex removes their own.
    await clearSnapReaction(samSnap.id);
    const cleared = await waitForListener(
      (cb) => subscribeSnapReactions(samSnap.id, cb),
      (r) => r[alex.uid] === undefined,
      "Alex's reaction removed"
    );
    expect(cleared).toEqual({});

    // Sam's reaction on Alex's snap is untouched by any of that.
    const stillThere = await waitForListener(
      (cb) => subscribeSnapReactions(alexSnap.id, cb),
      (r) => r[sam.uid] === '😂',
      "Sam's reaction still present"
    );
    expect(stillThere[sam.uid]).toBe('😂');
  });

  it('refuses a reaction on your OWN snap', async () => {
    // Reactions are feedback from the recipient. Enforced by the rules, not just by
    // hiding the buttons — so a direct API call is refused too.
    const alex = await signUp(emailFor('alex'), PASSWORD, 'Alex');
    const circle = await createCircle('Own Snap Circle', alex.uid);
    const own = await publishSnap(
      { circleId: circle.id, caption: 'mine', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      alex
    );

    await expect(setSnapReaction(own.id, circle.id, '❤️')).rejects.toThrow();
  });

  it('rejects an unsupported emoji before writing anything', async () => {
    const user = await signUp(emailFor('solo'), PASSWORD, 'Solo');
    const circle = await createCircle('Solo Circle', user.uid);
    const published = await publishSnap(
      { circleId: circle.id, caption: 'x', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      user
    );

    await expect(setSnapReaction(published.id, circle.id, '🦖')).rejects.toThrow(
      /Unsupported reaction/i
    );
  });

  it('refuses a reaction from someone outside the circle', async () => {
    const owner = await signUp(emailFor('owner'), PASSWORD, 'Owner');
    const circle = await createCircle('Private', owner.uid);
    const published = await publishSnap(
      { circleId: circle.id, caption: 'x', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      owner
    );
    await signOutUser();

    await signUp(emailFor('outsider'), PASSWORD, 'Outsider');
    await expect(setSnapReaction(published.id, circle.id, '❤️')).rejects.toThrow();
  });

  it('deletes reactions when the snap is pruned', async () => {
    const pruner = await signUp(emailFor('prune'), PASSWORD, 'Pruner');
    const circle = await createCircle('Prune Circle', pruner.uid);
    await signOutUser();

    // The snaps must come from the PARTNER, because only the recipient may react and
    // the pruner has to be able to leave one. Seeded through the real flows — a
    // direct write to add a member is (correctly) refused by the join rule.
    const partner = await signUp(emailFor('partner'), PASSWORD, 'Partner');
    await joinCircleByCode(circle.inviteCode, partner.uid);

    const ids = [];
    for (let index = 0; index < SNAP_QUOTA + 1; index += 1) {
      const id = uniq('snap');
      ids.push(id);
      await setDoc(doc(db, 'snaps', id), {
        id,
        circleId: circle.id,
        senderId: partner.uid,
        senderName: 'Partner',
        thumbData: THUMB_DATA_URL,
        caption: `snap ${index}`,
        filterStyle: 'normal',
        createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'snapImages', id), {
        snapId: id,
        circleId: circle.id,
        fullData: FULL_DATA_URL,
      });
    }

    await signOutUser();
    await signIn(pruner.email, PASSWORD);

    const oldest = ids[0];
    await setSnapReaction(oldest, circle.id, '❤️');
    expect((await getDoc(doc(db, 'snapReactions', oldest))).exists()).toBe(true);

    await expect(pruneCircle(circle.id)).resolves.toEqual({ deleted: 1 });

    // All three documents for the pruned snap are gone — no orphaned reactions.
    expect((await getDoc(doc(db, 'snaps', oldest))).exists()).toBe(false);
    expect((await getDoc(doc(db, 'snapImages', oldest))).exists()).toBe(false);
    expect((await getDoc(doc(db, 'snapReactions', oldest))).exists()).toBe(false);
  });
});

describe('Dry run: retention pruning', () => {
  it('keeps the newest SNAP_QUOTA snaps and deletes both documents for the rest', async () => {
    const user = await signUp(emailFor('prune'), PASSWORD, 'Pruner');
    const circle = await createCircle('Prune Circle', user.uid);

    // Seed quota + 5 snaps directly (far faster than publishing each), with
    // increasing timestamps so "oldest" is unambiguous.
    const total = SNAP_QUOTA + 5;
    const ids = [];
    for (let index = 0; index < total; index += 1) {
      const id = uniq('snap');
      ids.push(id);
      await setDoc(doc(db, 'snaps', id), {
        id,
        circleId: circle.id,
        senderId: user.uid,
        senderName: 'Pruner',
        thumbData: THUMB_DATA_URL,
        caption: `snap ${index}`,
        filterStyle: 'normal',
        createdAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'snapImages', id), {
        snapId: id,
        circleId: circle.id,
        fullData: FULL_DATA_URL,
      });
    }

    // Exercises the count() aggregation and the ASC composite index.
    const result = await pruneCircle(circle.id);
    expect(result.deleted).toBe(5);

    // The five oldest are gone, both documents each.
    for (const id of ids.slice(0, 5)) {
      expect((await getDoc(doc(db, 'snaps', id))).exists()).toBe(false);
      expect((await getDoc(doc(db, 'snapImages', id))).exists()).toBe(false);
    }
    // The newest survive.
    expect((await getDoc(doc(db, 'snaps', ids[total - 1]))).exists()).toBe(true);

    // Idempotent: a second pass at quota deletes nothing.
    await expect(pruneCircle(circle.id)).resolves.toEqual({ deleted: 0 });
  });

  it('does nothing for a circle within quota', async () => {
    const user = await signUp(emailFor('prune'), PASSWORD, 'Pruner');
    const circle = await createCircle('Small', user.uid);

    await publishSnap(
      { circleId: circle.id, caption: 'one', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
      user
    );

    await expect(pruneCircle(circle.id)).resolves.toEqual({ deleted: 0 });
  });
});

describe('Dry run: unauthenticated access is refused', () => {
  it('rejects publishing and reading with no session', async () => {
    expect(auth.currentUser).toBeNull();

    await expect(
      publishSnap(
        { circleId: 'ABC123', caption: 'x', filterStyle: 'normal', imageDataUrl: FULL_DATA_URL },
        { uid: 'nobody' }
      )
    ).rejects.toThrow(/must be signed in/i);

    await expect(loadFullImage('any-snap')).rejects.toThrow(/must be signed in/i);
    await expect(createCircle('Nope')).rejects.toThrow(/must be signed in/i);
  });

  it('delivers an empty list rather than hanging when a listener cannot attach', async () => {
    // The sticky-spinner guard: no session means the callback still fires, so a
    // consumer's `loading` state settles instead of spinning forever.
    const circles = await new Promise((resolve) => {
      subscribeCircles('nobody', resolve);
    });
    expect(circles).toEqual([]);

    const history = await new Promise((resolve) => {
      subscribeSnapHistory('ABC123', 50, resolve);
    });
    expect(history).toEqual([]);
  });
});



describe('Property 8 (M6): notes and memories are the newest 60', () => {
  const LIMIT = 60;
  const BASE_MS = Date.UTC(2024, 0, 1);

  /**
   * Seeds K notes and K memories into `circleId`. Item i is created at BASE + i
   * minutes, and its doc id rises with i, so doc-id order is oldest first: the
   * opposite of the newest-first order the reads must return. A doc-id-ordered
   * read trimmed to 60 therefore keeps the oldest. Returns the ids newest first.
   */
  async function seedOppositeOrder(circleId, authorUid, k, tag) {
    const noteIds = [];
    const memoryIds = [];
    for (let start = 0; start < k; start += 200) {
      const batch = writeBatch(db);
      for (let i = start; i < Math.min(k, start + 200); i += 1) {
        const suffix = String(i).padStart(4, '0');
        const createdAt = Timestamp.fromMillis(BASE_MS + i * 60000);
        const noteId = `n_${tag}_${suffix}`;
        const memoryId = `m_${tag}_${suffix}`;
        noteIds.push(noteId);
        memoryIds.push(memoryId);
        batch.set(doc(db, 'loveNotes', noteId), {
          id: noteId,
          circleId,
          authorId: authorUid,
          recipientId: 'partner-uid',
          kind: 'romantic',
          label: '',
          unlockAt: null,
          cancelled: false,
          createdAt,
        });
        batch.set(doc(db, 'memories', memoryId), {
          id: memoryId,
          circleId,
          authorId: authorUid,
          snapId: null,
          story: `memory ${i}`,
          happenedAt: null,
          quiz: null,
          createdAt,
        });
      }
      await batch.commit();
    }
    return { notesNewestFirst: noteIds.reverse(), memoriesNewestFirst: memoryIds.reverse() };
  }

  it('returns exactly the 60 newest of 70, newest first', async () => {
    const user = await signUp(emailFor('m6'), PASSWORD, 'Lover');
    const circle = await createCircle('M6 Circle', user.uid);
    const expected = await seedOppositeOrder(circle.id, user.uid, 70, 'k70');

    const notes = await fetchLoveNotes(circle.id, user.uid);
    const memories = await fetchMemories(circle.id);

    expect(notes.map((n) => n.id)).toEqual(expected.notesNewestFirst.slice(0, LIMIT));
    expect(memories.map((m) => m.id)).toEqual(expected.memoriesNewestFirst.slice(0, LIMIT));
  });

  it('returns the top min(K, 60) by createdAt for seeded-random K in [0, 120]', async () => {
    const user = await signUp(emailFor('m6r'), PASSWORD, 'Lover');
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 120 }), async (k) => {
        const circle = await createCircle(`M6 ${run}`, user.uid);
        const expected = await seedOppositeOrder(circle.id, user.uid, k, `r${run++}`);

        const notes = await fetchLoveNotes(circle.id, user.uid);
        const memories = await fetchMemories(circle.id);

        expect(notes.map((n) => n.id)).toEqual(expected.notesNewestFirst.slice(0, LIMIT));
        expect(memories.map((m) => m.id)).toEqual(expected.memoriesNewestFirst.slice(0, LIMIT));
      }),
      { seed: 20240601, numRuns: 6, endOnFailure: true }
    );
  }, 120000);
});

describe('Property 21 (preservation): surprise pools are unchanged', () => {
  const BASE_MS = Date.UTC(2024, 0, 1);
  const PAST = Timestamp.fromMillis(Date.UTC(2020, 0, 1));
  const FUTURE = Timestamp.fromMillis(Date.UTC(2099, 0, 1));
  const KINDS = ['romantic', 'secret', 'lockedPast', 'lockedFuture'];

  /** Signs up a fresh pair sharing one circle. B creates it, A (the viewer) joins. */
  async function freshPair(tag) {
    const b = await signUp(emailFor(`b${tag}`), PASSWORD, 'Bee');
    const circle = await createCircle(`P21 ${tag}`, b.uid);
    await signOutUser();
    const a = await signUp(emailFor(`a${tag}`), PASSWORD, 'Ay');
    await joinCircleByCode(circle.inviteCode, a.uid);
    await signOutUser();
    return { a, b, circleId: circle.id };
  }

  /**
   * Writes `items` as the signed-in author: metadata first, then bodies, in two
   * batches, because the body rule reads the committed metadata.
   */
  async function seedAs(author, recipientUid, circleId, notes, memories) {
    await signIn(author.email, PASSWORD);
    const meta = writeBatch(db);
    for (const n of notes) {
      const locked = n.kind.startsWith('locked');
      meta.set(doc(db, 'loveNotes', n.id), {
        id: n.id,
        circleId,
        authorId: author.uid,
        recipientId: recipientUid,
        kind: locked ? 'locked' : n.kind,
        label: locked ? 'Open later' : '',
        unlockAt: n.kind === 'lockedPast' ? PAST : n.kind === 'lockedFuture' ? FUTURE : null,
        cancelled: false,
        createdAt: Timestamp.fromMillis(n.createdAtMs),
      });
    }
    for (const m of memories) {
      meta.set(doc(db, 'memories', m.id), {
        id: m.id,
        circleId,
        authorId: author.uid,
        snapId: null,
        story: m.story,
        happenedAt: null,
        quiz: null,
        createdAt: Timestamp.fromMillis(m.createdAtMs),
      });
    }
    await meta.commit();
    const bodies = writeBatch(db);
    for (const n of notes) {
      bodies.set(doc(db, 'loveNoteBodies', n.id), { noteId: n.id, circleId, text: n.text });
    }
    await bodies.commit();
    await signOutUser();
  }

  /**
   * Oracle observed on F for the viewer A: every note, newest first; a body for
   * own notes and for partner notes that are romantic, secret or unlocked in the
   * past; no body (and no body request) for a partner note locked until later.
   */
  function expectedPools(viewerUid, notes, memories) {
    const sorted = [...notes].sort((x, y) => y.createdAtMs - x.createdAtMs);
    return {
      noteIds: sorted.map((n) => n.id),
      texts: sorted.map((n) =>
        n.authorUid === viewerUid || n.kind !== 'lockedFuture' ? n.text : undefined
      ),
      lockedEarly: notes
        .filter((n) => n.authorUid !== viewerUid && n.kind === 'lockedFuture')
        .map((n) => `loveNoteBodies/${n.id}`),
      memoryIds: memories.map((m) => m.id).sort(),
    };
  }

  /** Builds K notes and K memories with createdAt shuffled against doc-id order. */
  function buildItems(tag, pair, specs, order) {
    const notes = specs.map(([mine, kindIndex], i) => ({
      id: `p21n_${tag}_${String(i).padStart(3, '0')}`,
      authorUid: mine ? pair.a.uid : pair.b.uid,
      kind: KINDS[kindIndex],
      text: `note ${tag} ${i}`,
      createdAtMs: BASE_MS + order[i] * 60000,
    }));
    const memories = specs.map(([mine], i) => ({
      id: `p21m_${tag}_${String(i).padStart(3, '0')}`,
      authorUid: mine ? pair.a.uid : pair.b.uid,
      story: `memory ${tag} ${i}`,
      createdAtMs: BASE_MS + order[i] * 60000,
    }));
    return { notes, memories };
  }

  async function seedAndRead(pair, notes, memories) {
    const byA = (x) => x.authorUid === pair.a.uid;
    await seedAs(pair.b, pair.a.uid, pair.circleId, notes.filter((n) => !byA(n)), memories.filter((m) => !byA(m)));
    await seedAs(pair.a, pair.b.uid, pair.circleId, notes.filter(byA), memories.filter(byA));

    // The exact calls useSurprise's loadPools makes, as the viewer A.
    await signIn(pair.a.email, PASSWORD);
    getDocPaths.length = 0;
    const gotNotes = await fetchLoveNotes(pair.circleId, pair.a.uid);
    const gotMemories = await fetchMemories(pair.circleId);
    const bodyReads = getDocPaths.filter((p) => p.startsWith('loveNoteBodies/'));
    await signOutUser();
    return { gotNotes, gotMemories, bodyReads };
  }

  function assertPools(pair, notes, memories, { gotNotes, gotMemories, bodyReads }) {
    const expected = expectedPools(pair.a.uid, notes, memories);
    expect(gotNotes.map((n) => n.id)).toEqual(expected.noteIds);
    expect(gotNotes.map((n) => n.text)).toEqual(expected.texts);
    expect(gotMemories.map((m) => m.id).sort()).toEqual(expected.memoryIds);
    for (const path of expected.lockedEarly) {
      expect(bodyReads).not.toContain(path);
    }
    // The recorder sees every readable body requested (a cache miss is requested
    // twice, cache then server), so the absence above is real.
    const readable = notes
      .map((n) => `loveNoteBodies/${n.id}`)
      .filter((path) => !expected.lockedEarly.includes(path))
      .sort();
    expect([...new Set(bodyReads)].sort()).toEqual(readable);
  }

  /**
   * **Validates: Requirements 3.10**
   */
  it('every kind from both partners: ids, bodies, newest-first order, memory set', async () => {
    const pair = await freshPair('fixed');
    const specs = [];
    for (const mine of [true, false]) {
      for (let k = 0; k < KINDS.length; k += 1) specs.push([mine, k]);
    }
    const order = specs.map((_, i) => specs.length - 1 - i); // doc ids oldest-last
    const { notes, memories } = buildItems('fixed', pair, specs, order);

    const result = await seedAndRead(pair, notes, memories);
    assertPools(pair, notes, memories, result);
    // The partner's future-locked note is present as a teaser with no words.
    const teaser = result.gotNotes.find(
      (n) => n.authorId === pair.b.uid && n.kind === 'locked' && n.text === undefined
    );
    expect(teaser).toBeTruthy();
  }, 60000);

  /**
   * **Validates: Requirements 3.10**
   */
  it('holds for seeded-random K in [0, 60] notes and memories', async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(fc.tuple(fc.boolean(), fc.integer({ min: 0, max: 3 })), { maxLength: 60 })
          .chain((specs) =>
            fc.tuple(
              fc.constant(specs),
              fc.shuffledSubarray(
                specs.map((_, i) => i),
                { minLength: specs.length, maxLength: specs.length }
              )
            )
          ),
        async ([specs, order]) => {
          const tag = `r${run++}`;
          const pair = await freshPair(tag);
          const { notes, memories } = buildItems(tag, pair, specs, order);
          const result = await seedAndRead(pair, notes, memories);
          assertPools(pair, notes, memories, result);
        }
      ),
      { seed: 20240621, numRuns: 5, endOnFailure: true }
    );
  }, 180000);
});
