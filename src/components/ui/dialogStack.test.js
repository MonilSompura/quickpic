import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

/**
 * Property-based and example tests for the dialog history stack.
 *
 * Feature: snapit-perf-ux-polish, Property 17: Back closes the top-most dialog, and UI closes consume exactly one entry
 * Validates: Requirements 7.9, 7.10, 7.11, 13.1
 *
 * `history` is replaced by a fake depth model: `pushState` adds an entry, and
 * `back()` removes one and queues a `popstate`, delivered on `flush()` as a
 * browser would (asynchronously). A back press removes an entry and queues a
 * `popstate` without calling `history.back()`.
 *
 * `dialogStack.js` keeps module state and registers a `popstate` listener on
 * import, so each run re-imports a fresh module and removes the listener it
 * registered afterwards.
 */

const DIALOG_IDS = ['d0', 'd1', 'd2', 'd3'];

let registered = [];
let fake;

/** Fresh module + fake history. Returns the module and the fake. */
async function setup() {
  vi.resetModules();
  fake = { depth: 0, queue: [], backCalls: 0, pushCalls: 0 };
  vi.spyOn(history, 'pushState').mockImplementation(() => {
    fake.pushCalls += 1;
    fake.depth += 1;
  });
  vi.spyOn(history, 'back').mockImplementation(() => {
    fake.backCalls += 1;
    if (fake.depth > 0) {
      fake.depth -= 1;
      fake.queue.push(new PopStateEvent('popstate', { state: null }));
    }
  });
  const addSpy = vi.spyOn(window, 'addEventListener');
  const mod = await import('./dialogStack.js');
  const listeners = addSpy.mock.calls.filter(([type]) => type === 'popstate').map(([, fn]) => fn);
  addSpy.mockRestore();
  registered.push(...listeners);
  return { mod, listeners };
}

function teardown() {
  for (const fn of registered) window.removeEventListener('popstate', fn);
  registered = [];
  vi.restoreAllMocks();
}

/** Deliver queued `popstate` events (the browser's async delivery). */
function flush() {
  while (fake.queue.length) window.dispatchEvent(fake.queue.shift());
}

/** User presses back: the browser pops an entry and fires `popstate`. */
function pressBack() {
  if (fake.depth > 0) fake.depth -= 1;
  fake.queue.push(new PopStateEvent('popstate', { state: null }));
  flush();
}

/**
 * Opens a dialog the way `DialogFrame` does. `close` mirrors the parent
 * setting `open` false, whose cleanup calls `popDialogFromUi` (a no-op once a
 * back press has already removed the dialog).
 */
function openDialog(mod, id, closes) {
  const entry = {
    id,
    close: () => {
      closes.push(id);
      mod.popDialogFromUi(id);
    },
    regionRef: { current: null },
  };
  mod.pushDialog(entry);
  return entry;
}

/** Walks the module's stack from the top by reading `topDialog()` only. */
function topId(mod) {
  return mod.topDialog()?.id ?? null;
}

const opArb = fc.oneof(
  fc.record({ kind: fc.constant('open'), slot: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ kind: fc.constant('uiClose'), slot: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ kind: fc.constant('back') }),
);

describe('dialogStack — Property 17', () => {
  afterEach(teardown);

  it('Feature: snapit-perf-ux-polish, Property 17: Back closes the top-most dialog, and UI closes consume exactly one entry', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 30 }), async (ops) => {
        try {
          const { mod, listeners } = await setup();
          expect(listeners).toHaveLength(1);

          const closes = [];
          let fallbackCalls = 0;
          mod.setFallbackPopHandler(() => {
            fallbackCalls += 1;
          });

          // Reference model.
          const model = [];
          let modelFallback = 0;
          const modelCloses = [];

          for (const op of ops) {
            const backBefore = fake.backCalls;
            const pushBefore = fake.pushCalls;

            if (op.kind === 'open') {
              const id = DIALOG_IDS[op.slot];
              if (model.includes(id)) continue; // a dialog is open at most once
              openDialog(mod, id, closes);
              flush();
              model.push(id);
              expect(fake.pushCalls - pushBefore).toBe(1);
              expect(fake.backCalls).toBe(backBefore);
            } else if (op.kind === 'uiClose') {
              if (model.length === 0) continue;
              const id = model[op.slot % model.length];
              mod.popDialogFromUi(id);
              flush();
              model.splice(model.indexOf(id), 1);
              // Exactly one history.back(), and its popstate closes nothing.
              expect(fake.backCalls - backBefore).toBe(1);
              expect(closes).toEqual(modelCloses);
              expect(fallbackCalls).toBe(modelFallback);
            } else {
              pressBack();
              if (model.length) modelCloses.push(model.pop());
              else modelFallback += 1;
              // A back press never causes history.back().
              expect(fake.backCalls).toBe(backBefore);
            }

            expect(topId(mod)).toBe(model.at(-1) ?? null);
            expect(closes).toEqual(modelCloses);
            expect(fallbackCalls).toBe(modelFallback);
            expect(fake.queue).toHaveLength(0);
            // One history entry per open dialog.
            expect(fake.depth).toBe(model.length);
          }

          // Drain: closing the rest from the UI empties the stack and history.
          while (model.length) {
            mod.popDialogFromUi(model.pop());
            flush();
          }
          expect(topId(mod)).toBeNull();
          expect(fake.depth).toBe(0);
          expect(fallbackCalls).toBe(modelFallback);
        } finally {
          teardown();
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('dialogStack — examples', () => {
  let mod;
  beforeEach(async () => {
    ({ mod } = await setup());
  });
  afterEach(teardown);

  it('back presses close nested dialogs top-down, one per press', () => {
    const closes = [];
    openDialog(mod, 'a', closes);
    openDialog(mod, 'b', closes);
    openDialog(mod, 'c', closes);
    expect(fake.depth).toBe(3);

    pressBack();
    expect(closes).toEqual(['c']);
    expect(topId(mod)).toBe('b');
    pressBack();
    expect(closes).toEqual(['c', 'b']);
    expect(topId(mod)).toBe('a');
    pressBack();
    expect(closes).toEqual(['c', 'b', 'a']);
    expect(topId(mod)).toBeNull();
    expect(fake.depth).toBe(0);
    expect(fake.backCalls).toBe(0);
  });

  it('a UI close of a lower dialog consumes one entry and leaves the top open', () => {
    const closes = [];
    openDialog(mod, 'a', closes);
    openDialog(mod, 'b', closes);

    mod.popDialogFromUi('a');
    flush();
    expect(fake.backCalls).toBe(1);
    expect(fake.depth).toBe(1);
    expect(closes).toEqual([]);
    expect(topId(mod)).toBe('b');

    // A repeat UI close of the same dialog is a no-op.
    mod.popDialogFromUi('a');
    flush();
    expect(fake.backCalls).toBe(1);

    pressBack();
    expect(closes).toEqual(['b']);
    expect(topId(mod)).toBeNull();
  });

  it('the fallback handler fires only when no dialog is open', () => {
    const fallback = vi.fn();
    mod.setFallbackPopHandler(fallback);
    const closes = [];

    openDialog(mod, 'a', closes);
    pressBack();
    expect(closes).toEqual(['a']);
    expect(fallback).not.toHaveBeenCalled();

    openDialog(mod, 'b', closes);
    mod.popDialogFromUi('b');
    flush();
    expect(fallback).not.toHaveBeenCalled();

    pressBack();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0][0]).toBeInstanceOf(PopStateEvent);

    mod.setFallbackPopHandler(null);
    expect(() => pressBack()).not.toThrow();
    expect(fallback).toHaveBeenCalledTimes(1);
  });
});
