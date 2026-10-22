import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CalendarClock, Check, Heart, Lock, Sparkles, Trash2 } from 'lucide-react';
import {
  MAX_LABEL_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_QUIZ_OPTIONS,
  MAX_STORY_LENGTH,
  NOTE_KINDS,
  createLoveNote,
  createMemory,
  deleteLoveNote,
  deleteMemory,
  fetchMemories,
  fetchMyLoveNotes,
} from '../utils/loveService';
import { fetchRecentSnaps } from '../utils/firebaseService';
import {
  formatMemoryDate,
  parseDateInput,
  toDateInputValue,
  toDateOrNull,
} from '../utils/surpriseTypes';
import { partnerPronouns } from '../utils/surpriseAudience';
import { Button, Card } from './ui';

/**
 * LoveComposer
 *
 * Where the content behind the surprises is written.
 *
 * WHY THIS EXISTS AT ALL. Romantic messages, secrets, locked future surprises, and
 * memories with their quizzes have no source other than someone writing them. A new
 * romantic note pops up on the partner's next open; everything here also waits in
 * their Lovebox inbox. So this is not an admin panel bolted on; it is the other half
 * of the feature.
 *
 * WHERE IT LIVES. Inside the existing Circle tab rather than as a fifth destination.
 * Circle is already the "us" screen — the invite code, the pairing — and adding a nav
 * tab would change the app's primary navigation for a secondary activity.
 *
 * WHAT IT DOES NOT DO. It never shows the partner's notes to you, and it never shows
 * yours as though they were theirs. The list below is scoped to what YOU wrote, notes
 * and memories alike, so it only offers to delete your own.
 *
 * @param {Object} props
 * @param {{ uid: string }} props.user
 * @param {{ id: string }|null} props.circle
 * @param {string|null} props.partnerUid
 */

const TABS = Object.freeze([
  { id: NOTE_KINDS.ROMANTIC, label: 'Note', icon: Heart },
  { id: NOTE_KINDS.SECRET, label: 'Secret', icon: Sparkles },
  { id: NOTE_KINDS.LOCKED, label: 'Locked', icon: Lock },
  { id: 'memory', label: 'Memory', icon: CalendarClock },
]);

/**
 * Short, human explanation per tab, with the partner's pronouns. Sets the
 * expectation before the textarea.
 */
function tabHints(p) {
  return {
    [NOTE_KINDS.ROMANTIC]: `A little note that can show up any time ${p.subject} opens the app.`,
    [NOTE_KINDS.SECRET]: `Hidden behind a tap. ${p.Subject} has to choose to reveal it.`,
    [NOTE_KINDS.LOCKED]: `${p.Subject} will see that something is waiting, but cannot read it until the date.`,
    memory: 'A story about a photo. Add a question to turn it into a little quiz.',
  };
}

/**
 * Per-session cache of what this user has already written, keyed by `uid|circleId`.
 * A remount reuses it instead of reading again; only the user's own create or
 * delete refreshes it. Entries for any other uid are dropped on mount, so a
 * different signed-in user never sees them.
 */
const sessionCache = new Map();

function cacheKey(uid, circleId) {
  return `${uid}|${circleId}`;
}

function dropOtherUsers(uid) {
  for (const key of sessionCache.keys()) {
    if (!key.startsWith(`${uid}|`)) {
      sessionCache.delete(key);
    }
  }
}

/** Today plus `days`, as a local `YYYY-MM-DD`. */
function localDayOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return toDateInputValue(date);
}

/**
 * A labelled native date input that is easy to hit on a dark card.
 *
 * `color-scheme: dark` makes the calendar indicator and the picker light-on-dark;
 * without it the indicator is black on black. A click or tap anywhere on the field
 * opens the picker through `showPicker()`, so desktop Chrome does not need a hit on
 * a tiny date segment. `showPicker` is missing on older WebViews and throws without
 * a user gesture, so failure falls back to the browser's own behaviour. The line
 * under the field names the chosen date, or says none is chosen, because an empty
 * date input on Android shows nothing at all.
 */
function DateField({ label, value, onChange, min, max, emptyText }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const chosen = value ? parseDateInput(value) : null;
  const openPicker = (event) => {
    try {
      event.currentTarget.showPicker?.();
    } catch {
      // Unsupported or not allowed here; the native control still works.
    }
  };
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-semibold text-ink-300">
        {label}
      </label>
      <input
        id={id}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.value)}
        onClick={openPicker}
        aria-describedby={hintId}
        className={`w-full min-h-11 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm cursor-pointer [color-scheme:dark] ${
          value ? 'text-white' : 'text-ink-400'
        }`}
      />
      <p id={hintId} className="text-xs text-ink-400">
        {chosen ? formatMemoryDate(chosen) : emptyText}
      </p>
    </div>
  );
}

export default function LoveComposer({ user, circle, partnerUid }) {
  const [tab, setTab] = useState(NOTE_KINDS.ROMANTIC);

  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [unlockAt, setUnlockAt] = useState('');

  const [story, setStory] = useState('');
  const [happenedAt, setHappenedAt] = useState('');
  const [snapId, setSnapId] = useState('');
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [answerIndex, setAnswerIndex] = useState(0);

  const [snaps, setSnaps] = useState([]);
  const [notes, setNotes] = useState([]);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const [memories, setMemories] = useState([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  /** The note whose delete is waiting for confirmation, if any. */
  const [confirmingNoteId, setConfirmingNoteId] = useState(null);

  const circleId = circle ? circle.id : null;
  const uid = user ? user.uid : null;
  const pronouns = partnerPronouns(user);

  /**
   * Loads what has already been written: my own notes (the only ones I may delete,
   * and showing my partner's would spoil surprises meant for me) and the circle's
   * memories. Served from the session cache unless `force` is set.
   *
   * `allSettled` so one failing read does not blank the other list — the same reason
   * the surprise hook loads its pools that way.
   */
  const reload = useCallback(
    async (force = false) => {
      if (!circleId || !uid) {
        return;
      }
      const key = cacheKey(uid, circleId);
      const cached = sessionCache.get(key);
      if (cached && !force) {
        setNotes(cached.notes);
        setMemories(cached.memories);
        return;
      }
      const [noteResult, memoryResult] = await Promise.allSettled([
        fetchMyLoveNotes(circleId, uid),
        fetchMemories(circleId),
      ]);
      const entry = { notes: cached?.notes ?? [], memories: cached?.memories ?? [] };
      if (noteResult.status === 'fulfilled') {
        entry.notes = noteResult.value;
        setNotes(entry.notes);
      }
      if (memoryResult.status === 'fulfilled') {
        entry.memories = memoryResult.value;
        setMemories(entry.memories);
      }
      // A read that failed is retried on the next mount rather than cached as empty.
      if (cached || (noteResult.status === 'fulfilled' && memoryResult.status === 'fulfilled')) {
        sessionCache.set(key, entry);
      }
    },
    [circleId, uid]
  );

  useEffect(() => {
    if (uid) {
      dropOtherUsers(uid);
    }
    let active = true;
    (async () => {
      try {
        await reload();
      } catch (err) {
        if (active) {
          console.warn('Composer: could not load existing content:', err);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [reload, uid]);

  // Recent snaps feed only the Memory photo picker, so they are read the first time
  // that tab opens in this mount, and held for the rest of it.
  const snapsLoadedFor = useRef(null);
  useEffect(() => {
    if (tab !== 'memory' || !circleId || snapsLoadedFor.current === circleId) {
      return undefined;
    }
    snapsLoadedFor.current = circleId;
    setSnaps([]);
    fetchRecentSnaps(circleId, 24)
      .then((recent) => {
        if (snapsLoadedFor.current === circleId) {
          setSnaps(recent);
        }
      })
      .catch((err) => {
        snapsLoadedFor.current = null;
        console.warn('Composer: could not load recent snaps:', err);
      });
    return undefined;
  }, [tab, circleId]);

  const resetForm = () => {
    setText('');
    setLabel('');
    setUnlockAt('');
    setStory('');
    setHappenedAt('');
    setSnapId('');
    setQuestion('');
    setOptions(['', '']);
    setAnswerIndex(0);
  };

  const submit = async () => {
    setError(null);
    setDone(null);

    if (!circleId) {
      setError('You need a circle first.');
      return;
    }
    if (tab !== 'memory' && !partnerUid) {
      setError('Your partner needs to join the circle before you can leave them a note.');
      return;
    }

    setBusy(true);
    try {
      if (tab === 'memory') {
        // A quiz is only sent when it is actually filled in; the service discards a
        // malformed one rather than storing something that cannot be rendered.
        const filledOptions = options.map((option) => option.trim()).filter(Boolean);
        const quiz =
          question.trim() !== '' && filledOptions.length >= 2
            ? { question, options: filledOptions, answerIndex }
            : null;

        await createMemory({
          circleId,
          snapId: snapId || undefined,
          story,
          happenedAt: happenedAt || null,
          quiz,
        });
        setDone('Memory saved.');
      } else {
        await createLoveNote({
          circleId,
          recipientId: partnerUid,
          kind: tab,
          text,
          label,
          unlockAt: tab === NOTE_KINDS.LOCKED ? unlockAt : null,
        });
        setDone(
          tab === NOTE_KINDS.LOCKED
            ? `Locked. ${pronouns.Subject} will see that something is waiting.`
            : `Saved. It could show up the next time ${pronouns.subject} opens the app.`
        );
      }
      resetForm();
      await reload(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * Deletes one of my notes after the inline confirm: removed from the list at once,
   * and put back where it was if the delete fails. The session cache follows the
   * list, so a remount shows the same thing.
   */
  const removeNote = async (noteId) => {
    setError(null);
    setConfirmingNoteId(null);
    const key = uid && circleId ? cacheKey(uid, circleId) : null;
    const writeNotes = (next) => {
      notesRef.current = next;
      setNotes(next);
      const cached = key ? sessionCache.get(key) : null;
      if (cached) {
        sessionCache.set(key, { ...cached, notes: next });
      }
    };
    const before = notesRef.current;
    writeNotes(before.filter((note) => note.id !== noteId));
    try {
      await deleteLoveNote(noteId);
    } catch (err) {
      // Back in its old place, without undoing anything else that changed meanwhile.
      const current = new Set(notesRef.current.map((note) => note.id));
      writeNotes(before.filter((note) => note.id === noteId || current.has(note.id)));
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const removeMemory = async (memoryId) => {
    setError(null);
    try {
      await deleteMemory(memoryId);
      await reload(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Only what I wrote is listed, so every delete offered here is on my
  // own item. The partner's memories are read in the Lovebox inbox instead.
  const myNotes = notes.filter((note) => note.authorId === uid);
  const myMemories = memories.filter((memory) => memory.authorId === uid);

  const isMemory = tab === 'memory';
  const isLocked = tab === NOTE_KINDS.LOCKED;

  return (
    <Card padding={null} className="w-full max-w-md mx-auto p-5 space-y-4">
      <div className="flex items-center space-x-2 pb-2 border-b border-white/10">
        <Sparkles className="text-brand-500" size={20} />
        <div>
          <h3 className="text-sm font-bold text-ink-100">Little love notes</h3>
          <p className="text-xs text-ink-400">
            Notes, secrets and memories that show up when {pronouns.subject} opens the app.
          </p>
        </div>
      </div>

      {/* Tab picker */}
      <div
        role="group"
        aria-label="What to leave"
        className="grid grid-cols-4 gap-2 p-1 bg-black/40 rounded-2xl border border-white/10"
      >
        {TABS.map(({ id, label: tabLabel, icon: Icon }) => (
          <Button
            key={id}
            variant="ghost"
            size="md"
            onClick={() => {
              setTab(id);
              setError(null);
              setDone(null);
            }}
            aria-pressed={tab === id}
            icon={<Icon />}
            // `!` overrides the primitive's row layout: four tabs share 320 px.
            className={`flex-col !gap-0.5 !px-1 !text-xs ${
              tab === id ? '!bg-brand-600 !text-white shadow-md shadow-brand-600/30' : ''
            }`}
          >
            <span>{tabLabel}</span>
          </Button>
        ))}
      </div>

      <p className="text-xs text-ink-400">{tabHints(pronouns)[tab]}</p>

      {error && (
        <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
          {error}
        </div>
      )}
      {done && (
        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-1.5">
          <Check size={13} className="shrink-0" />
          <span>{done}</span>
        </div>
      )}

      {/* ---- note / secret / locked ---- */}
      {!isMemory && (
        <div className="space-y-2.5">
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={MAX_NOTE_LENGTH}
            rows={4}
            placeholder="Just a tiny reminder that I love you."
            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400 resize-none"
          />
          <p className="text-xs text-ink-400 text-right tabular-nums">
            {text.length}/{MAX_NOTE_LENGTH}
          </p>

          {isLocked && (
            <>
              <input
                type="text"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                maxLength={MAX_LABEL_LENGTH}
                placeholder="Open on our anniversary"
                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
              />
              {/* The service requires a future unlock, read as local midnight, so the
                  earliest day that passes is tomorrow. */}
              <DateField
                label="Opens on"
                value={unlockAt}
                onChange={setUnlockAt}
                min={localDayOffset(1)}
                emptyText="No date chosen yet"
              />
            </>
          )}
        </div>
      )}

      {/* ---- memory + optional quiz ---- */}
      {isMemory && (
        <div className="space-y-2.5">
          <textarea
            value={story}
            onChange={(event) => setStory(event.target.value)}
            maxLength={MAX_STORY_LENGTH}
            rows={3}
            placeholder="You were pretending you weren't nervous here."
            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400 resize-none"
          />

          <DateField
            label="When was this? (optional)"
            value={happenedAt}
            onChange={setHappenedAt}
            max={localDayOffset(0)}
            emptyText="No date, that's fine"
          />

          {/* Photo picker. A horizontal strip of thumbnails rather than a dropdown of
              ids — you are choosing a picture, so you should be looking at pictures. */}
          {snaps.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-ink-300">
                Attach a photo (optional)
              </span>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {snaps.map((snap) => (
                  <button
                    key={snap.id}
                    type="button"
                    onClick={() => setSnapId(snapId === snap.id ? '' : snap.id)}
                    aria-pressed={snapId === snap.id}
                    aria-label={`Attach photo from ${snap.senderName || 'your circle'}`}
                    className={`shrink-0 w-14 h-14 rounded-xl overflow-hidden border-2 transition-colors ${
                      snapId === snap.id ? 'border-brand-500' : 'border-white/10'
                    }`}
                  >
                    <img
                      src={snap.imageUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      width={56}
                      height={56}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Quiz — entirely optional. Left blank, the memory is just a story. */}
          <div className="space-y-2 pt-1 border-t border-white/10">
            <span className="text-xs font-semibold text-ink-300">
              Turn it into a quiz (optional)
            </span>
            <input
              type="text"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Where was this photo taken?"
              className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
            />
            {options.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="answer"
                  checked={answerIndex === index}
                  onChange={() => setAnswerIndex(index)}
                  aria-label={`Mark option ${index + 1} as correct`}
                  className="accent-brand-500 shrink-0"
                />
                <input
                  type="text"
                  value={option}
                  onChange={(event) => {
                    const next = [...options];
                    next[index] = event.target.value;
                    setOptions(next);
                  }}
                  placeholder={index === 0 ? 'Goa' : 'I have absolutely no idea 😭'}
                  className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
                />
              </div>
            ))}
            {options.length < MAX_QUIZ_OPTIONS && (
              <button
                type="button"
                onClick={() => setOptions([...options, ''])}
                className="text-xs font-semibold text-brand-300 hover:text-brand-200"
              >
                + Add another option
              </button>
            )}
            <p className="text-xs text-ink-400">
              The radio marks the correct answer. Needs a question and two options to count.
            </p>
          </div>
        </div>
      )}

      <Button variant="primary" size="lg" fullWidth="mobile" loading={busy} onClick={submit}>
        {busy ? 'Saving...' : `Leave it for ${pronouns.object}`}
      </Button>

      {/* ---- what you have already left ---- */}
      {(myNotes.length > 0 || myMemories.length > 0) && (
        <div className="space-y-2 pt-3 border-t border-white/10">
          <h4 className="text-xs font-bold text-ink-300">{`Notes you’ve left for ${pronouns.object}`}</h4>

          {myNotes.map((note) => {
            const unlock = toDateOrNull(note.unlockAt);
            return (
              <div
                key={note.id}
                className={`flex items-start gap-2 p-2.5 rounded-xl border text-xs ${
                  note.cancelled
                    ? 'bg-white/5 border-white/10 text-ink-400'
                    : 'bg-black/30 border-white/10 text-ink-200'
                }`}
              >
                <span className="shrink-0 mt-0.5" aria-hidden="true">
                  {note.kind === NOTE_KINDS.LOCKED
                    ? '🔒'
                    : note.kind === NOTE_KINDS.SECRET
                      ? '🔐'
                      : '💌'}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="truncate">
                    {note.text || <span className="italic text-ink-400">(saved)</span>}
                  </p>
                  <p className="text-xs text-ink-400">
                    {note.cancelled
                      ? 'Cancelled'
                      : unlock
                        ? `Opens ${formatMemoryDate(unlock)}`
                        : 'Can show up anytime'}
                  </p>
                </div>
                {confirmingNoteId === note.id ? (
                  <div
                    role="group"
                    aria-label="Confirm delete"
                    className="shrink-0 flex flex-col items-end gap-1.5 max-w-[11rem]"
                  >
                    <p className="text-xs text-red-300 text-right">
                      Delete this note? It disappears for both of you.
                    </p>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmingNoteId(null)}
                        className="min-h-11 px-3 rounded-lg bg-white/5 border border-white/10 text-ink-200 font-semibold hover:bg-white/10"
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        onClick={() => removeNote(note.id)}
                        className="min-h-11 px-3 rounded-lg bg-red-500/15 border border-red-500/30 text-red-200 font-semibold hover:bg-red-500/25"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingNoteId(note.id)}
                    aria-label="Delete this note"
                    className="p-1 rounded-lg text-ink-500 hover:text-red-300 hover:bg-red-500/10 shrink-0"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            );
          })}

          {myMemories.map((memory) => (
            <div
              key={memory.id}
              className="flex items-start gap-2 p-2.5 rounded-xl bg-black/30 border border-white/10 text-xs text-ink-200"
            >
              <span className="shrink-0 mt-0.5" aria-hidden="true">
                {memory.quiz ? '🧠' : '🕰️'}
              </span>
              <div className="flex-1 min-w-0">
                <p className="truncate">
                  {memory.story || <span className="italic text-ink-400">(photo only)</span>}
                </p>
                <p className="text-xs text-ink-400">
                  {memory.quiz ? 'Story + quiz' : 'Story'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => removeMemory(memory.id)}
                aria-label="Delete this memory"
                className="p-1 rounded-lg text-ink-500 hover:text-red-300 hover:bg-red-500/10 shrink-0"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
