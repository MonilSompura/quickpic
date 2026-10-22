import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * History writes issued while a self-caused `history.back()` is still in flight.
 *
 * The fake models a real session history: `pushState`/`replaceState` act on the
 * current entry immediately, while `back()` only moves the index (and fires
 * `popstate`) when the test delivers it with `deliver()` — i.e. late.
 */

let registered = [];
let fake;

async function setup() {
  vi.resetModules();
  fake = { entries: [{ base: true }], index: 0, traversals: 0, backCalls: 0 };
  vi.spyOn(history, 'pushState').mockImplementation((state) => {
    fake.entries = fake.entries.slice(0, fake.index + 1);
    fake.entries.push(state);
    fake.index += 1;
  });
  vi.spyOn(history, 'replaceState').mockImplementation((state) => {
    fake.entries[fake.index] = state;
  });
  vi.spyOn(history, 'back').mockImplementation(() => {
    fake.backCalls += 1;
    fake.traversals += 1;
  });
  const addSpy = vi.spyOn(window, 'addEventListener');
  const mod = await import('./dialogStack.js');
  registered.push(
    ...addSpy.mock.calls.filter(([type]) => type === 'popstate').map(([, fn]) => fn)
  );
  addSpy.mockRestore();
  return mod;
}

/** Applies the pending back() traversals and fires their popstate events. */
function deliver() {
  while (fake.traversals > 0) {
    fake.traversals -= 1;
    if (fake.index > 0) fake.index -= 1;
    window.dispatchEvent(new PopStateEvent('popstate', { state: fake.entries[fake.index] }));
  }
}

const live = () => fake.entries.slice(0, fake.index + 1);

function dialog(mod, id, closes = []) {
  return {
    id,
    close: () => {
      closes.push(id);
      mod.popDialogFromUi(id);
    },
    regionRef: { current: null },
  };
}

describe('dialogStack — writes while a back() is pending', () => {
  let mod;
  beforeEach(async () => {
    mod = await setup();
  });
  afterEach(() => {
    for (const fn of registered) window.removeEventListener('popstate', fn);
    registered = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('close-then-open with a late popstate leaves the new dialog on top', () => {
    const closes = [];
    mod.pushDialog(dialog(mod, 'a', closes));
    expect(live()).toEqual([{ base: true }, { snapitDialog: 'a' }]);

    mod.popDialogFromUi('a');
    mod.pushDialog(dialog(mod, 'b', closes));
    expect(mod.topDialog().id).toBe('b');

    deliver();

    expect(live()).toEqual([{ base: true }, { snapitDialog: 'b' }]);
    expect(closes).toEqual([]);
    expect(fake.backCalls).toBe(1);
  });

  it('runs queued writes after the timeout when no popstate arrives', () => {
    vi.useFakeTimers();
    mod.pushDialog(dialog(mod, 'a'));
    mod.popDialogFromUi('a');
    const run = vi.fn();
    mod.whenHistorySettled(run);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(mod.SETTLE_TIMEOUT_MS);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs immediately when nothing is pending', () => {
    const run = vi.fn();
    mod.whenHistorySettled(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a queued back() holds the writes behind it until its own popstate', () => {
    mod.pushDialog(dialog(mod, 'a'));
    mod.pushDialog(dialog(mod, 'b'));
    mod.popDialogFromUi('b');
    mod.popDialogFromUi('a');
    mod.pushDialog(dialog(mod, 'c'));

    deliver(); // b's back lands, then a's back is issued
    deliver(); // a's back lands, then c is pushed

    expect(live()).toEqual([{ base: true }, { snapitDialog: 'c' }]);
    expect(fake.backCalls).toBe(2);
    expect(mod.topDialog().id).toBe('c');
  });
});
