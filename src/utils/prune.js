/**
 * Prune Module (Prune_Module)
 *
 * Snap retention: keeps a circle bounded to at most `SNAP_QUOTA` snaps by
 * deleting the oldest snaps — and their paired full-image documents — once the
 * quota is exceeded. This is the real fix for issue 6, replacing the orphaned
 * no-op `storagePruner.js` stub that deleted nothing.
 *
 * Two pieces:
 * - `selectSnapsToPrune` — a pure, deterministic partition of a snap list into
 *   "keep the newest `quota`" and "prune the rest". No I/O, no mutation. This is
 *   the part the property tests (tasks 18.3 / 18.4) pin down.
 * - `pruneCircle` — the Firestore side: read the circle's recent snaps, ask
 *   `selectSnapsToPrune` which ones fall outside the quota, and delete both the
 *   `snaps/{id}` and `snapImages/{id}` documents for each.
 *
 * Error handling (see design "Error Handling"): each delete is caught and logged
 * independently. A partial failure is not fatal — the surviving excess is simply
 * re-selected and re-deleted on the next publish, so pruning self-heals. This is
 * also why `publishSnap` treats a `pruneCircle` rejection as best-effort.
 */

import { auth, db } from '../firebase';
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  getCountFromServer,
  doc,
  deleteDoc,
} from 'firebase/firestore';
import { fromFirestoreSnap } from './snapModel';

/** Default maximum number of snaps retained per circle (Requirement 14.1). */
export const SNAP_QUOTA = 30;

/**
 * How many snaps beyond the quota to read in the FALLBACK path (see
 * `pruneCircle`). Only used when the aggregation-count query is unavailable.
 */
const PRUNE_BATCH = 10;

/**
 * Parses a `Snap.createdAt` (always an ISO-8601 string on the canonical shape)
 * to epoch milliseconds for ordering. Unparseable values sort as epoch 0 so the
 * comparison stays total and deterministic.
 *
 * @param {unknown} createdAt
 * @returns {number}
 */
function createdAtMillis(createdAt) {
  if (typeof createdAt !== 'string') {
    return 0;
  }
  const parsed = Date.parse(createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Selects the snaps that fall outside the retention quota — a pure,
 * deterministic partition.
 *
 * Orders `snaps` by `createdAt` descending, breaking ties by `id` ascending
 * (a total order, so the result never depends on the input order), and returns
 * everything after the newest `quota`. The kept set is the newest `quota`
 * snaps; the returned set is the rest. Every pruned snap is therefore no newer
 * than every kept snap under the ordering.
 *
 * Properties (design "selectSnapsToPrune"):
 * - `|result| === max(0, snaps.length - quota)`.
 * - `result` and `kept` are disjoint and together are exactly `snaps`.
 * - Every element of `result` is `≤` every element of `kept` under the order.
 * - Pure: `snaps` is not mutated.
 *
 * @param {import('./snapModel').Snap[]} snaps
 * @param {number} quota integer `≥ 0`
 * @returns {import('./snapModel').Snap[]} the snaps to prune (outside the quota)
 */
export function selectSnapsToPrune(snaps, quota) {
  if (!Array.isArray(snaps)) {
    return [];
  }

  const effectiveQuota = Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : 0;

  // Copy before sorting so the caller's array is never mutated (purity).
  const sorted = [...snaps].sort((a, b) => {
    const byTime = createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt);
    if (byTime !== 0) {
      return byTime;
    }
    // Deterministic tie-break: id ascending.
    const idA = typeof a.id === 'string' ? a.id : '';
    const idB = typeof b.id === 'string' ? b.id : '';
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });

  return sorted.slice(effectiveQuota);
}

/**
 * How many snaps are in excess of the quota, given a total count. The count-based
 * counterpart to `selectSnapsToPrune`'s partition: both express the same
 * retention rule ("keep the newest `quota`"), one over a list and one over a
 * cardinality.
 *
 * @param {number} total
 * @param {number} quota
 * @returns {number} the number of oldest snaps to delete
 */
export function countSnapsToPrune(total, quota) {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const safeQuota = Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : 0;
  return Math.max(0, safeTotal - safeQuota);
}

/**
 * Deletes the `snaps/{id}`, `snapImages/{id}` and `snapReactions/{id}` documents
 * for a batch of snap ids. Each delete has an independent catch: one failure is
 * logged and skipped rather than aborting the run, and the still-excess snap is
 * re-selected on the next publish (design "Error Handling"). The security rules
 * permit these deletes only for circle members (Requirement 6.9).
 *
 * All three documents share the snap's id, so a pruned snap must take its
 * reactions with it — otherwise `snapReactions` would accumulate orphans forever,
 * unreachable through the UI and never cleaned up.
 *
 * Deletes are issued CONCURRENTLY rather than sequentially. Pruning runs in the
 * background after a publish, and awaiting each round trip in turn made a
 * multi-snap drain take as many round trips as there were snaps.
 *
 * @param {string[]} snapIds
 * @returns {Promise<number>} how many `snaps/{id}` documents were deleted
 */
async function deleteSnapDocuments(snapIds) {
  const results = await Promise.all(
    snapIds.map(async (snapId) => {
      let snapDeleted = true;

      // Delete the hot-path metadata doc.
      try {
        await deleteDoc(doc(db, 'snaps', snapId));
      } catch (error) {
        snapDeleted = false;
        console.warn(`Failed to prune snaps/${snapId}:`, error);
      }

      // Delete the paired full-image doc so no orphaned blob is left behind.
      try {
        await deleteDoc(doc(db, 'snapImages', snapId));
      } catch (error) {
        console.warn(`Failed to prune snapImages/${snapId}:`, error);
      }

      // Delete any reactions on the snap. Most snaps have none, in which case the
      // document does not exist and the rules treat the delete as a permitted
      // no-op, so this costs a write and nothing else.
      try {
        await deleteDoc(doc(db, 'snapReactions', snapId));
      } catch (error) {
        console.warn(`Failed to prune snapReactions/${snapId}:`, error);
      }

      return snapDeleted;
    })
  );

  return results.filter(Boolean).length;
}

/**
 * Prunes a circle down to at most `quota` snaps, deleting both the
 * `snaps/{id}` and `snapImages/{id}` documents for each pruned snap.
 *
 * ## Why this is a count query and not a list read
 *
 * This used to read the circle's `quota + PRUNE_BATCH` (40) most recent snaps on
 * EVERY publish and hand them to `selectSnapsToPrune`. Because a `snaps`
 * document carries its ~87 KB base64 thumbnail inline, that meant ~40 billed
 * document reads and roughly 3 MB of egress per snap sent — almost always to
 * discover that nothing needed pruning at all. Firestore cannot project a subset
 * of fields, so there is no way to read those documents cheaply.
 *
 * The current path instead:
 *   1. Issues an aggregation `count()` query, billed as a single read regardless
 *      of how many documents match, and reading no document bodies.
 *   2. Returns immediately when the circle is within quota — the overwhelmingly
 *      common case, now costing one read and zero egress.
 *   3. Otherwise reads ONLY the oldest `total - quota` documents (ascending by
 *      `createdAt`), i.e. exactly the ones it is about to delete.
 *
 * If the count query is unavailable (an older emulator, or a backend that
 * rejects aggregation queries) it falls back to the previous read-a-batch
 * strategy via `selectSnapsToPrune`, so pruning still works, just less cheaply.
 *
 * @param {string} circleId
 * @param {number} [quota=SNAP_QUOTA]
 * @returns {Promise<{ deleted: number }>} the number of snaps pruned
 */
export async function pruneCircle(circleId, quota = SNAP_QUOTA) {
  if (typeof circleId !== 'string' || circleId === '') {
    return { deleted: 0 };
  }

  const current = auth.currentUser;
  if (!current || !current.uid) {
    // Unauthenticated: the rules would deny every delete anyway. Nothing to do.
    return { deleted: 0 };
  }

  const effectiveQuota = Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : SNAP_QUOTA;
  const circleSnaps = query(collection(db, 'snaps'), where('circleId', '==', circleId));

  let excessCount;
  try {
    const countSnapshot = await getCountFromServer(circleSnaps);
    excessCount = countSnapsToPrune(countSnapshot.data().count, effectiveQuota);
  } catch (error) {
    // Aggregation unavailable: fall back to the list-based partition.
    console.warn(
      `Count query unavailable while pruning circle "${circleId}"; falling back to a batch read:`,
      error
    );
    return pruneCircleByBatchRead(circleId, effectiveQuota);
  }

  if (excessCount === 0) {
    return { deleted: 0 };
  }

  // Read only the documents that are about to be deleted: the oldest `excess`.
  const oldestQuery = query(
    collection(db, 'snaps'),
    where('circleId', '==', circleId),
    orderBy('createdAt', 'asc'),
    limit(excessCount)
  );

  const snapshot = await getDocs(oldestQuery);
  const snapIds = snapshot.docs.map((docSnap) => docSnap.id).filter(Boolean);

  const deleted = await deleteSnapDocuments(snapIds);
  return { deleted };
}

/**
 * Fallback prune strategy: read `quota + PRUNE_BATCH` recent snaps and use the
 * pure `selectSnapsToPrune` partition to decide what to delete. Used only when
 * the aggregation-count query in `pruneCircle` is unavailable.
 *
 * @param {string} circleId
 * @param {number} effectiveQuota
 * @returns {Promise<{ deleted: number }>}
 */
async function pruneCircleByBatchRead(circleId, effectiveQuota) {
  const recentQuery = query(
    collection(db, 'snaps'),
    where('circleId', '==', circleId),
    orderBy('createdAt', 'desc'),
    limit(effectiveQuota + PRUNE_BATCH)
  );

  const snapshot = await getDocs(recentQuery);
  const snaps = snapshot.docs.map((docSnap) => fromFirestoreSnap(docSnap.id, docSnap.data()));

  const excess = selectSnapsToPrune(snaps, effectiveQuota);
  if (excess.length === 0) {
    return { deleted: 0 };
  }

  const deleted = await deleteSnapDocuments(excess.map((snap) => snap.id).filter(Boolean));
  return { deleted };
}
