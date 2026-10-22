/**
 * useSurprise
 *
 * Owns the surprise experience's state so `App.jsx` stays composition-only, matching
 * how `useAuth`, `useCircle`, `useLatestSnap` and `useToast` already work here.
 *
 * What comes out of it is the ONE automatic surprise for this app open.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FIRES EXACTLY ONCE
 * ---------------------------------------------------------------------------
 *
 * The brief's hardest behavioural requirement is not showing a surprise — it is NOT
 * showing several. Four things in this app would each retrigger a naive effect:
 *
 *   - `useCircle`'s Firestore listener is realtime, so `circle` changes identity
 *     whenever anything about the circle changes.
 *   - `useLatestSnap` delivers a new snap object on every publish.
 *   - React StrictMode mounts every effect twice in development.
 *   - Switching tabs unmounts and remounts tab bodies.
 *
 * So the guard cannot live in the dependency array. It is a persisted
 * once-per-session flag (`surpriseHistory`), checked and CLAIMED before any
 * asynchronous work begins — claimed first, deliberately, because two effects racing
 * would otherwise both pass the check before either finished loading.
 *
 * The load itself is kept with the claim (`setSessionLoad`), so an effect that
 * re-runs while it is in flight — StrictMode's second mount, or `autoEnabled` /
 * `sweetOnly` changing mid-load — adopts it rather than finding the claim taken and
 * showing nothing. A re-run in a different mode starts a fresh load that replaces
 * it; only the current load is ever shown.
 *
 * ---------------------------------------------------------------------------
 * COMING BACK TO THE APP
 * ---------------------------------------------------------------------------
 *
 * On Android a tapped push resumes the existing WebView, so the session flag is
 * still set and no new session surprise runs. When the page becomes visible after
 * `RESUME_SURPRISE_MS` hidden, the unseen romantic notes are read again from the
 * server and shown if there are any. The sweet-line draw never runs on resume, and
 * nothing is shown while a surprise is already on screen.
 *
 * ---------------------------------------------------------------------------
 * WHY A FAILURE HERE IS SILENT
 * ---------------------------------------------------------------------------
 *
 * This is a decorative feature layered onto a working photo-sharing app. Nothing it
 * does may interfere with sending or receiving a photo, so every failure path
 * resolves to "no surprise this time" and is logged rather than surfaced. There is
 * deliberately no error state in the return value: an error banner for a surprise
 * that failed to load would be worse than the surprise simply not appearing.
 *
 * ---------------------------------------------------------------------------
 * NEW THINGS FIRST
 * ---------------------------------------------------------------------------
 *
 * Romantic notes addressed to the viewer that the viewer has not seen
 * (`surpriseHistory`'s seen-store) take the slot, newest first, for both modes.
 *
 * ---------------------------------------------------------------------------
 * OTHERWISE ONE SWEET LINE, NEVER A PHOTO
 * ---------------------------------------------------------------------------
 *
 * With nothing new, the automatic surprise is a single sweet line: for the full
 * audience a cute or motivational line, built-in or partner-written; for the
 * sweet-only audience a partner-written line only. No motivational line from
 * 19:00 to 07:00, and recently shown lines are avoided. An empty pool shows
 * nothing.
 *
 * Photos never pop up on open, and a romantic note pops up only while it is new.
 * Secrets, locked notes, memories and quizzes never pop up; they wait in the
 * Lovebox inbox (`PartnerInbox`), as do older romantic notes.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getSessionLoad,
  hasShownThisSession,
  markShownThisSession,
  setSessionLoad,
} from '../utils/surpriseHistory';
import { useResume } from './useResume';

/** How long the page must have been hidden for its return to look for new notes. */
export const RESUME_SURPRISE_MS = 60 * 1000;

/**
 * The loading and selection code (`surpriseLoader`), imported on first use so the
 * engine and its reads stay off the initial route. The session claim stays here
 * because it must happen synchronously, before any await.
 */
let loader = null;
const loadSurpriseLoader = () =>
  import('../utils/surpriseLoader').then((module) => {
    loader = module;
    return module;
  });

async function prepareSessionSurprise(mode, uid, circleId) {
  try {
    const { prepareSessionSurprise: prepare } = await loadSurpriseLoader();
    return await prepare(mode, uid, circleId);
  } catch (error) {
    // Silent by design — see the module header.
    console.warn('Surprise: could not prepare one for this session:', error);
    return null;
  }
}

async function prepareResumeSurprise(mode, uid, circleId) {
  try {
    const { prepareResumeSurprise: prepare } = await loadSurpriseLoader();
    return await prepare(mode, uid, circleId);
  } catch (error) {
    console.warn('Surprise: could not check for new notes on return:', error);
    return [];
  }
}

/**
 * Records a surprise as displayed. Anything shown came from the loader, so it is
 * always loaded by the time this runs.
 */
function recordShown(uid, circleId, shown) {
  if (loader) {
    loader.recordShown(uid, circleId, shown);
  }
}

/**
 * @param {Object} input
 * @param {{ uid: string, name?: string, email?: string }|null} input.user
 * @param {{ id: string }|null} input.circle
 * @param {boolean} input.autoEnabled whether to show the automatic surprise
 * @param {boolean} [input.sweetOnly] when `autoEnabled` is false, still show an
 *   automatic surprise, but only a sweet message the partner wrote for this user;
 *   nothing at all when there is none
 *
 * In either mode, unseen romantic notes from the partner come first: the
 * newest is shown instead of the drawn surprise, and the rest wait behind it for
 * `nextSurprise`. Each is marked seen when it is displayed; dismissing leaves the
 * rest unseen for the next open.
 *
 * @returns {{
 *   surprise: Object|null,
 *   remaining: number,
 *   nextSurprise: () => void,
 *   dismissSurprise: () => void,
 *   checkNewNotes: () => void,
 * }}
 */
export function useSurprise({ user, circle, autoEnabled = true, sweetOnly = false }) {
  // The displayed surprise is the head; the rest are unseen items waiting for Next.
  const [queue, setQueue] = useState([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const uid = user ? user.uid : null;
  const circleId = circle ? circle.id : null;
  const scopeRef = useRef({ uid, circleId });
  scopeRef.current = { uid, circleId };

  // Guards every setState against a late resolve after unmount or sign-out.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Drop the shown surprise when the viewer or circle changes. Without this, signing
  // out and back in as the other partner would keep the previous person's surprise —
  // which could mean showing one partner a note addressed to the other.
  useEffect(() => {
    setQueue([]);
  }, [uid, circleId]);

  // Puts `items` on screen, recording the head as shown, unless a surprise already
  // is: there is only ever one overlay.
  const show = useCallback((items) => {
    const [head] = items;
    const { uid: viewer, circleId: scope } = scopeRef.current;
    if (!head || queueRef.current.length > 0 || !viewer || !scope) {
      return;
    }
    recordShown(viewer, scope, head);
    queueRef.current = items;
    setQueue(items);
  }, []);

  // ---- the automatic, once-per-session surprise --------------------------
  useEffect(() => {
    const mode = autoEnabled ? 'full' : sweetOnly ? 'sweetOnly' : null;
    if (!mode || !uid || !circleId) {
      return;
    }
    // CLAIM the session before any await, and keep the load with the claim. A re-run
    // while it is in flight adopts it; one in another mode replaces it.
    let load = getSessionLoad(uid, circleId);
    if (!load || load.mode !== mode) {
      if (!load && hasShownThisSession(uid, circleId)) {
        return;
      }
      markShownThisSession(uid, circleId);
      load = { mode, promise: prepareSessionSurprise(mode, uid, circleId) };
      setSessionLoad(uid, circleId, load);
    }

    let active = true;
    const current = load;
    current.promise.then((result) => {
      // Only the latest load is shown, once, by an effect that is still live.
      if (!active || !mountedRef.current || getSessionLoad(uid, circleId) !== current) {
        return;
      }
      setSessionLoad(uid, circleId, undefined);
      if (result) {
        show([result.chosen, ...result.waiting]);
      }
    });

    return () => {
      active = false;
    };
  }, [autoEnabled, sweetOnly, uid, circleId, show]);

  // ---- new notes on a return to the app ----------------------------------
  const resumingRef = useRef(false);
  const onResume = useCallback(() => {
    const mode = autoEnabled ? 'full' : sweetOnly ? 'sweetOnly' : null;
    if (
      !mode ||
      !uid ||
      !circleId ||
      resumingRef.current ||
      queueRef.current.length > 0 ||
      getSessionLoad(uid, circleId)
    ) {
      return;
    }
    resumingRef.current = true;
    prepareResumeSurprise(mode, uid, circleId).then((unseen) => {
      resumingRef.current = false;
      const scope = scopeRef.current;
      if (!mountedRef.current || scope.uid !== uid || scope.circleId !== circleId) {
        return;
      }
      if (unseen.length > 0) {
        show(unseen);
      }
    });
  }, [autoEnabled, sweetOnly, uid, circleId, show]);
  useResume(onResume, RESUME_SURPRISE_MS);

  // Closing drops whatever is still waiting; it was never displayed, so it stays
  // unseen and comes back on the next open.
  const dismissSurprise = useCallback(() => {
    setQueue([]);
  }, []);

  const nextSurprise = useCallback(() => {
    const [, next, ...rest] = queueRef.current;
    if (!next) {
      setQueue([]);
      return;
    }
    const { uid: viewer, circleId: scope } = scopeRef.current;
    if (viewer && scope) {
      recordShown(viewer, scope, next);
    }
    setQueue([next, ...rest]);
  }, []);

  return {
    surprise: queue[0] || null,
    remaining: Math.max(0, queue.length - 1),
    nextSurprise,
    dismissSurprise,
    // The return-to-app new-notes check, on demand (a tapped note notification).
    checkNewNotes: onResume,
  };
}
