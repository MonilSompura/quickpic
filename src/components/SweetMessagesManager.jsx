import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, MessageCircleHeart } from 'lucide-react';
import {
  MAX_SWEET_MESSAGE_LENGTH,
  createSweetMessage,
  deleteSweetMessage,
  fetchMySweetMessages,
  fetchSweetMessageSettings,
  saveHiddenBuiltinIds,
  updateSweetMessage,
} from '../utils/sweetMessageService';
import { SWEET_CATEGORIES, loadSweetMessages } from '../utils/sweetMessages';
import { isSurpriseAudience } from '../utils/surpriseAudience';
import { Button, Card } from './ui';

/**
 * SweetMessagesManager
 *
 * Write the short lines that pop up when your partner opens the app, and manage
 * the ones you have written. For the user who does not get the full automatic
 * surprise (see `surpriseAudience`), it also lists the built-in lines with a
 * Show/Hide toggle each; the hide list applies to the whole circle.
 *
 * Every change is applied on screen first and rolled back if the write fails.
 *
 * @param {Object} props
 * @param {{ uid: string, name?: string, email?: string }} props.user
 * @param {{ id: string }|null} props.circle
 * @param {string|null} props.partnerUid
 * @param {string|null} [props.partnerName]
 */

/** Built-in lines rendered per category before "Show more". */
export const BUILTIN_PAGE_SIZE = 50;

const CATEGORY_OPTIONS = Object.freeze([
  { id: SWEET_CATEGORIES.CUTE, label: 'Cute' },
  { id: SWEET_CATEGORIES.MOTIVATIONAL, label: 'Motivational' },
]);

const CATEGORY_LABELS = Object.freeze({
  [SWEET_CATEGORIES.CUTE]: 'Cute',
  [SWEET_CATEGORIES.MOTIVATIONAL]: 'Motivational',
});

const FIELD_CLASS =
  'w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white placeholder-ink-400 resize-none disabled:opacity-50';

const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/** Cute / Motivational segmented control. */
function CategoryPicker({ value, onChange, disabled, label }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid grid-cols-2 gap-2 p-1 bg-black/40 rounded-2xl border border-white/10"
    >
      {CATEGORY_OPTIONS.map(({ id, label: optionLabel }) => (
        <Button
          key={id}
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={value === id ? '!bg-brand-600 !text-white' : ''}
        >
          {optionLabel}
        </Button>
      ))}
    </div>
  );
}

/** One of the viewer's lines: view, inline edit, or delete confirmation. */
function OwnLine({ line, onSave, onDelete }) {
  const [mode, setMode] = useState('view');
  const [text, setText] = useState(line.text);
  const [category, setCategory] = useState(line.category);

  if (mode === 'edit') {
    return (
      <li className="space-y-2 p-2.5 rounded-xl bg-black/30 border border-white/10">
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-ink-300">Edit line</span>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={MAX_SWEET_MESSAGE_LENGTH}
            rows={2}
            className={FIELD_CLASS}
          />
        </label>
        <p className="text-xs text-ink-400 text-right tabular-nums">
          {text.length}/{MAX_SWEET_MESSAGE_LENGTH}
        </p>
        <CategoryPicker value={category} onChange={setCategory} label="Edited line category" />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setMode('view')}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={text.trim() === ''}
            onClick={() => {
              setMode('view');
              onSave(line, { text, category });
            }}
          >
            Save changes
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li className="space-y-2 p-2.5 rounded-xl bg-black/30 border border-white/10">
      <p className="text-sm text-ink-100 break-words">{line.text}</p>
      <p className="text-xs text-ink-400">{CATEGORY_LABELS[line.category] || line.category}</p>
      {mode === 'confirm' ? (
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-ink-300 mr-auto">Delete this line?</span>
          <Button variant="ghost" size="sm" onClick={() => setMode('view')}>
            Keep
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => {
              setMode('view');
              onDelete(line);
            }}
          >
            Delete
          </Button>
        </div>
      ) : (
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={line.pending === true}
            onClick={() => {
              setText(line.text);
              setCategory(line.category);
              setMode('edit');
            }}
          >
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={line.pending === true}
            onClick={() => setMode('confirm')}
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}

/** One category of built-in lines, rendered a page at a time. */
function BuiltinGroup({ category, lines, hidden, onToggle, onSetAll }) {
  const [visible, setVisible] = useState(BUILTIN_PAGE_SIZE);
  const showing = lines.filter((line) => !hidden.has(line.id)).length;
  const headingId = `builtin-${category}-heading`;
  const label = CATEGORY_LABELS[category] || category;
  const lower = label.toLowerCase();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h5 id={headingId} className="text-xs font-bold text-ink-300">
          {label} · {showing} of {lines.length} showing
        </h5>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={showing === 0}
            aria-label={`Hide all ${lower} lines`}
            onClick={() => onSetAll(true)}
          >
            Hide all
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={showing === lines.length}
            aria-label={`Show all ${lower} lines`}
            onClick={() => onSetAll(false)}
          >
            Show all
          </Button>
        </div>
      </div>
      <ul className="space-y-1.5">
        {lines.slice(0, visible).map((line) => {
          const isHidden = hidden.has(line.id);
          return (
            <li
              key={line.id}
              className={`flex items-center gap-2 p-2 rounded-xl border border-white/10 ${
                isHidden ? 'bg-white/5' : 'bg-black/30'
              }`}
            >
              <p
                className={`flex-1 min-w-0 text-sm break-words ${
                  isHidden ? 'text-ink-400 line-through' : 'text-ink-100'
                }`}
              >
                {line.text}
              </p>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={isHidden}
                aria-label={`${isHidden ? 'Show' : 'Hide'}: ${line.text}`}
                onClick={() => onToggle(line.id)}
                className="shrink-0"
              >
                {isHidden ? 'Show' : 'Hide'}
              </Button>
            </li>
          );
        })}
      </ul>
      {visible < lines.length && (
        <Button
          variant="secondary"
          size="sm"
          fullWidth
          onClick={() => setVisible((count) => count + BUILTIN_PAGE_SIZE)}
        >
          Show {Math.min(BUILTIN_PAGE_SIZE, lines.length - visible)} more
        </Button>
      )}
    </section>
  );
}

/** The collapsible built-in list, loaded the first time it is expanded. */
function BuiltinSection({ circleId }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(null);
  const [hidden, setHidden] = useState(() => new Set());
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const hiddenRef = useRef(hidden);
  const saveChain = useRef(Promise.resolve());
  const requested = useRef(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [pool, settings] = await Promise.all([
        loadSweetMessages(),
        fetchSweetMessageSettings(circleId),
      ]);
      const next = new Set(settings.hiddenBuiltinIds);
      hiddenRef.current = next;
      setHidden(next);
      setLines(pool);
    } catch (err) {
      requested.current = false;
      setLoadError(messageOf(err));
    }
  }, [circleId]);

  useEffect(() => {
    if (open && !requested.current) {
      requested.current = true;
      load();
    }
  }, [open, load]);

  /**
   * Flips every id in `ids` between hidden and showing, on screen at once, and
   * saves the result in one write. On failure the same ids flip back.
   */
  const flipIds = (ids) => {
    if (ids.length === 0) {
      return;
    }
    setSaveError(null);
    const flip = (set) => {
      const next = new Set(set);
      for (const id of ids) {
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
      }
      return next;
    };
    hiddenRef.current = flip(hiddenRef.current);
    setHidden(hiddenRef.current);
    // Saves run one at a time, each writing the latest list, so a rollback never
    // races a later toggle's write.
    const total = lines ? lines.length : 0;
    saveChain.current = saveChain.current.then(async () => {
      try {
        await saveHiddenBuiltinIds(circleId, [...hiddenRef.current], total);
      } catch (err) {
        hiddenRef.current = flip(hiddenRef.current);
        setHidden(hiddenRef.current);
        setSaveError(messageOf(err));
      }
    });
  };

  const toggle = (id) => flipIds([id]);

  /** Hides (`hide` true) or shows every line in `group` that is not already so. */
  const setGroupHidden = (group, hide) => {
    flipIds(group.filter((line) => hiddenRef.current.has(line.id) !== hide).map((line) => line.id));
  };

  const groups = useMemo(() => {
    const byCategory = new Map(Object.values(SWEET_CATEGORIES).map((c) => [c, []]));
    for (const line of lines || []) {
      if (!byCategory.has(line.category)) {
        byCategory.set(line.category, []);
      }
      byCategory.get(line.category).push(line);
    }
    return [...byCategory.entries()].filter(([, group]) => group.length > 0);
  }, [lines]);

  const total = lines ? lines.length : 0;
  const showing = lines ? lines.filter((line) => !hidden.has(line.id)).length : 0;

  return (
    <div className="pt-3 border-t border-white/10 space-y-3">
      <Button
        variant="ghost"
        size="sm"
        fullWidth
        aria-expanded={open}
        aria-controls="builtin-lines"
        onClick={() => setOpen((value) => !value)}
        icon={open ? <ChevronUp /> : <ChevronDown />}
        className="!justify-between flex-row-reverse"
      >
        <span>Built-in lines</span>
      </Button>
      {open && (
        <div id="builtin-lines" className="space-y-3">
          {loadError && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs space-y-2"
            >
              <p>Couldn&apos;t load the built-in lines. {loadError}</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  requested.current = true;
                  load();
                }}
              >
                Retry
              </Button>
            </div>
          )}
          {!lines && !loadError && (
            <p role="status" className="text-xs text-ink-400">
              Loading built-in lines...
            </p>
          )}
          {lines && (
            <>
              <p className="text-xs text-ink-400" role="status">
                {showing} of {total} showing
              </p>
              {saveError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs"
                >
                  {saveError}
                </div>
              )}
              {groups.map(([category, group]) => (
                <BuiltinGroup
                  key={category}
                  category={category}
                  lines={group}
                  hidden={hidden}
                  onToggle={toggle}
                  onSetAll={(hide) => setGroupHidden(group, hide)}
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

let pendingSeq = 0;

export default function SweetMessagesManager({ user, circle, partnerUid, partnerName = null }) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState(SWEET_CATEGORIES.CUTE);
  const [saving, setSaving] = useState(false);
  const [lines, setLines] = useState([]);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);

  const uid = user ? user.uid : null;
  const circleId = circle ? circle.id : null;
  const partner = partnerName || 'your partner';
  const canWrite = Boolean(circleId && partnerUid);
  const showBuiltins = Boolean(user) && !isSurpriseAudience(user);

  useEffect(() => {
    if (!circleId || !uid) {
      return undefined;
    }
    let active = true;
    fetchMySweetMessages(circleId, uid)
      .then((mine) => {
        if (active) {
          setLines(mine);
        }
      })
      .catch((err) => {
        if (active) {
          console.warn('Sweet messages: could not load your lines:', err);
        }
      });
    return () => {
      active = false;
    };
  }, [circleId, uid]);

  const add = async () => {
    setError(null);
    setDone(null);
    if (!canWrite || saving) {
      return;
    }
    if (text.trim() === '') {
      setError('Write something first.');
      return;
    }
    const draft = { text, category };
    const tempId = `pending-${(pendingSeq += 1)}`;
    setLines((current) => [
      { id: tempId, text: text.trim(), category, pending: true },
      ...current,
    ]);
    setText('');
    setSaving(true);
    try {
      const saved = await createSweetMessage({
        circleId,
        recipientId: partnerUid,
        category: draft.category,
        text: draft.text,
      });
      setLines((current) => current.map((line) => (line.id === tempId ? saved : line)));
      setDone(`Saved. It could pop up the next time ${partner} opens the app.`);
    } catch (err) {
      setLines((current) => current.filter((line) => line.id !== tempId));
      setText(draft.text);
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const save = async (line, changes) => {
    setError(null);
    setDone(null);
    const previous = line;
    setLines((current) =>
      current.map((item) =>
        item.id === line.id ? { ...item, text: changes.text.trim(), category: changes.category } : item
      )
    );
    try {
      const stored = await updateSweetMessage(line.id, changes);
      setLines((current) =>
        current.map((item) => (item.id === line.id ? { ...item, ...stored } : item))
      );
    } catch (err) {
      setLines((current) => current.map((item) => (item.id === line.id ? previous : item)));
      setError(messageOf(err));
    }
  };

  const remove = async (line) => {
    setError(null);
    setDone(null);
    const index = lines.findIndex((item) => item.id === line.id);
    setLines((current) => current.filter((item) => item.id !== line.id));
    try {
      await deleteSweetMessage(line.id);
    } catch (err) {
      setLines((current) => {
        if (current.some((item) => item.id === line.id)) {
          return current;
        }
        const next = [...current];
        next.splice(index < 0 ? 0 : Math.min(index, next.length), 0, line);
        return next;
      });
      setError(messageOf(err));
    }
  };

  return (
    <Card padding={null} className="w-full max-w-md mx-auto p-5 space-y-4">
      <div className="flex items-center space-x-2 pb-2 border-b border-white/10">
        <MessageCircleHeart className="text-brand-500 shrink-0" size={20} aria-hidden="true" />
        <div>
          <h3 className="text-sm font-bold text-ink-100">Sweet nothings</h3>
          <p className="text-xs text-ink-400">Lines that pop up when {partner} opens the app</p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs"
        >
          {error}
        </div>
      )}
      {done && (
        <div
          role="status"
          className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs"
        >
          {done}
        </div>
      )}

      <div className="space-y-2.5">
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-ink-300">New line</span>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={MAX_SWEET_MESSAGE_LENGTH}
            rows={2}
            disabled={!canWrite}
            placeholder="You make every day better."
            aria-describedby="sweet-counter"
            className={FIELD_CLASS}
          />
        </label>
        <p id="sweet-counter" className="text-xs text-ink-400 text-right tabular-nums">
          {text.length}/{MAX_SWEET_MESSAGE_LENGTH}
        </p>
        <CategoryPicker
          value={category}
          onChange={setCategory}
          disabled={!canWrite}
          label="Category"
        />
        {!canWrite && (
          <p className="text-xs text-ink-400">
            Your partner needs to join the circle before you can write them lines.
          </p>
        )}
        <Button
          variant="primary"
          size="lg"
          fullWidth="mobile"
          loading={saving}
          disabled={!canWrite}
          onClick={add}
        >
          {saving ? 'Saving...' : 'Save'}
        </Button>
      </div>

      {lines.length > 0 && (
        <div className="space-y-2 pt-3 border-t border-white/10">
          <h4 className="text-xs font-bold text-ink-300">Your lines</h4>
          <ul className="space-y-2">
            {lines.map((line) => (
              <OwnLine key={line.id} line={line} onSave={save} onDelete={remove} />
            ))}
          </ul>
        </div>
      )}

      {showBuiltins && circleId && <BuiltinSection circleId={circleId} />}
    </Card>
  );
}
