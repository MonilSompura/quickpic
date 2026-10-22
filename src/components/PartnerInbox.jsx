import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Mail } from 'lucide-react';
import { loadInboxPools, nameFromSnaps } from '../utils/partnerInbox';
import { subscribeLoveReadsInvalidated } from '../utils/loveFreshness';
import { buildInbox } from '../utils/surpriseEngine';
import {
  markSeen,
  markSeenBeforeFirstRun,
  readSeenKeys,
  subscribeSeen,
} from '../utils/surpriseHistory';
import { SURPRISE_TYPES, formatMemoryDate, toDateOrNull } from '../utils/surpriseTypes';
import { partnerPronouns } from '../utils/surpriseAudience';
import { importSurpriseOverlay } from '../lazyImports';
import { LazyOverlay } from './lazy';
import { Card, Skeleton } from './ui';

/**
 * PartnerInbox
 *
 * The Lovebox list of what the partner left for the viewer: notes addressed to
 * them and memories the partner created, newest first. Tapping an item opens it in
 * the same SurpriseOverlay card it would get as a surprise, and marks it seen.
 *
 * A locked note that has not opened is listed with its date but is not a button,
 * and has no text to show: the body is never read before it unlocks. A secret is
 * listed without its words, which stay behind the card's tap-to-reveal.
 *
 * @param {Object} props
 * @param {{ uid: string, name?: string, email?: string }} props.user
 * @param {{ id: string }|null} props.circle
 * @param {string|null} [props.partnerName]
 */

/** A one-line preview for a list row. Never a secret's words. */
function describe(item) {
  const { surprise } = item;
  switch (surprise.type) {
    case SURPRISE_TYPES.ROMANTIC_MESSAGE:
      return { icon: '💌', title: surprise.text, detail: 'A note' };
    case SURPRISE_TYPES.SECRET:
      return { icon: '🔐', title: 'A secret, just for you', detail: 'Tap to reveal' };
    case SURPRISE_TYPES.LOCKED: {
      const label = surprise.note?.label || '';
      if (!surprise.unlocked) {
        return {
          icon: '🔒',
          title: label || 'Something is waiting',
          detail: surprise.dateLabel ? `Opens ${surprise.dateLabel}` : 'Opens later',
        };
      }
      return { icon: '💌', title: label || 'A locked note has opened', detail: 'Opened' };
    }
    case SURPRISE_TYPES.QUIZ:
      return { icon: '🧠', title: surprise.quiz.question, detail: 'A memory quiz' };
    case SURPRISE_TYPES.MEMORY:
    default:
      return {
        icon: '🕰️',
        title: surprise.memory?.story || 'A photo memory',
        detail: 'A memory',
      };
  }
}

export default function PartnerInbox({ user, circle, partnerName = null }) {
  const uid = user ? user.uid : null;
  const circleId = circle ? circle.id : null;
  const pronouns = partnerPronouns(user);

  const [items, setItems] = useState(null);
  const [snaps, setSnaps] = useState([]);
  const [seen, setSeen] = useState(() => new Set());
  const [open, setOpen] = useState(null);
  // Bumped when the love reads are invalidated (a push, or a return to the app),
  // so the list is read again. A refetch keeps the current list on screen.
  const [reload, setReload] = useState(0);
  const loadedScopeRef = useRef(null);

  useEffect(
    () =>
      subscribeLoveReadsInvalidated((scope) => {
        if (!scope || scope === circleId) setReload((n) => n + 1);
      }),
    [circleId]
  );

  useEffect(() => {
    if (!uid || !circleId) {
      loadedScopeRef.current = null;
      setItems([]);
      return undefined;
    }
    let active = true;
    const scope = `${uid}|${circleId}`;
    if (loadedScopeRef.current !== scope) {
      loadedScopeRef.current = scope;
      setItems(null);
    }
    loadInboxPools(circleId, uid)
      .then((pools) => {
        if (!active) return;
        const now = new Date();
        const inbox = buildInbox({ ...pools, viewerUid: uid, now });
        // On a first run only the last day's content is new.
        markSeenBeforeFirstRun(uid, circleId, inbox, now);
        setSnaps(pools.snaps);
        setItems(inbox);
      })
      .catch((error) => {
        // Decorative, like the surprise: a failure reads as an empty inbox.
        console.warn('Inbox: could not load:', error);
        if (active) setItems([]);
      });
    return () => {
      active = false;
    };
  }, [uid, circleId, reload]);

  // Seen state is shared with the on-open surprise, so redraw when either marks.
  useEffect(() => {
    if (!uid || !circleId) return undefined;
    const refresh = () => setSeen(new Set(readSeenKeys(uid, circleId)));
    refresh();
    return subscribeSeen((viewer, scope) => {
      if (viewer === uid && scope === circleId) refresh();
    });
  }, [uid, circleId]);

  const openItem = useCallback(
    (item) => {
      const authorId = item.surprise.note?.authorId || item.surprise.memory?.authorId;
      const authorName = nameFromSnaps(snaps, authorId);
      setOpen({
        ...item.surprise,
        isNew: !seen.has(item.key),
        ...(authorName ? { authorName } : {}),
      });
      markSeen(uid, circleId, item.key);
    },
    [snaps, seen, uid, circleId]
  );
  const close = useCallback(() => setOpen(null), []);

  const headingId = useId();

  return (
    <Card as="section" aria-labelledby={headingId} className="w-full max-w-md mx-auto space-y-3">
      <div className="flex items-center gap-2">
        <Mail size={16} className="text-brand-400 shrink-0" aria-hidden="true" />
        <h2 id={headingId} className="text-sm font-bold text-ink-100">
          Little things from {pronouns.object}
        </h2>
      </div>

      {items === null ? (
        <div role="status" aria-label="Loading little things" className="space-y-2">
          <Skeleton shape="text" lines={2} />
        </div>
      ) : items.length === 0 ? (
        <p className="text-xs text-ink-400">
          Nothing yet. Notes and memories {pronouns.subject} leaves you will show up here.
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const { icon, title, detail } = describe(item);
            const isNew = item.openable && !seen.has(item.key);
            const when = item.time ? formatMemoryDate(toDateOrNull(item.time)) : null;
            const body = (
              <>
                <span className="shrink-0 text-base" aria-hidden="true">
                  {icon}
                </span>
                <span className="flex-1 min-w-0 text-left">
                  <span className="block truncate text-xs font-semibold text-ink-100">{title}</span>
                  <span className="block text-xs text-ink-400">
                    {detail}
                    {when && item.openable ? ` · ${when}` : ''}
                  </span>
                </span>
                {isNew && (
                  <span className="shrink-0 flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-brand-500" aria-hidden="true" />
                    <span className="sr-only">New</span>
                  </span>
                )}
              </>
            );
            return (
              <li key={item.key}>
                {item.openable ? (
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    className="w-full min-h-11 flex items-center gap-2.5 px-3 py-2 rounded-xl bg-black/30 border border-white/10 hover:bg-white/5 transition-colors"
                  >
                    {body}
                  </button>
                ) : (
                  <div className="w-full min-h-11 flex items-center gap-2.5 px-3 py-2 rounded-xl bg-white/5 border border-white/10 opacity-80">
                    {body}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {open && (
        <LazyOverlay loader={importSurpriseOverlay} label="this one">
          {(SurpriseOverlay) => (
            <SurpriseOverlay
              surprise={open}
              onClose={close}
              partnerName={partnerName}
            />
          )}
        </LazyOverlay>
      )}
    </Card>
  );
}
