/**
 * Partner Inbox loading
 *
 * Reads what the Lovebox inbox is built from: the notes addressed to the viewer
 * and the circle's memories, through loveService's
 * cache-first reads. Photos are read only when a partner memory points at one, so
 * a viewer with no photo memories costs no snap read.
 *
 * Each read fails on its own and resolves to an empty list, logged, never thrown.
 */

import { fetchRecentSnaps } from './firebaseService';
import { fetchLoveNotes, fetchMemories } from './loveService';

/** Matches the surprise photo pool, and `fetchRecentSnaps`'s own cap. */
const SNAP_POOL_SIZE = 50;

function unwrap(result, label) {
  if (result.status === 'fulfilled' && Array.isArray(result.value)) {
    return result.value;
  }
  if (result.status === 'rejected') {
    console.warn(`Inbox: could not load ${label}:`, result.reason);
  }
  return [];
}

/**
 * @param {string} circleId
 * @param {string} viewerUid
 * @returns {Promise<{ notes: Array<Object>, memories: Array<Object>, snaps: Array<Object> }>}
 */
export async function loadInboxPools(circleId, viewerUid) {
  const [notesResult, memoriesResult] = await Promise.allSettled([
    fetchLoveNotes(circleId, viewerUid),
    fetchMemories(circleId),
  ]);
  const notes = unwrap(notesResult, 'notes');
  const memories = unwrap(memoriesResult, 'memories');

  const needsPhotos = memories.some(
    (memory) => memory && memory.authorId !== viewerUid && memory.snapId
  );
  let snaps = [];
  if (needsPhotos) {
    const [snapsResult] = await Promise.allSettled([fetchRecentSnaps(circleId, SNAP_POOL_SIZE)]);
    snaps = unwrap(snapsResult, 'photos');
  }
  return { notes, memories, snaps };
}

/**
 * The partner's display name, from a photo they sent, or undefined.
 *
 * @param {Array<Object>} snaps
 * @param {string} authorId
 * @returns {string|undefined}
 */
export function nameFromSnaps(snaps, authorId) {
  if (!Array.isArray(snaps) || !authorId) {
    return undefined;
  }
  const sent = snaps.find(
    (snap) =>
      snap &&
      snap.senderId === authorId &&
      typeof snap.senderName === 'string' &&
      snap.senderName !== ''
  );
  return sent ? sent.senderName : undefined;
}
