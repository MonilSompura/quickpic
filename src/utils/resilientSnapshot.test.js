import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { resilientSnapshot, RESUBSCRIBE_BASE_MS, RESUBSCRIBE_MAX_MS } from './resilientSnapshot';

/**
 * A fake `subscribe` that records every inner listener: its `(next, fail)`
 * handlers and whether it has been torn down.
 */
function makeSource() {
  const subs = [];
  const subscribe = vi.fn((next, fail) => {
    const entry = { next, fail, closed: false };
    subs.push(entry);
    return () => {
      entry.closed = true;
    };
  });
  return {
    subs,
    subscribe,
    last: () => subs[subs.length - 1],
    live: () => subs.filter((s) => !s.closed).length,
  };
}

function setup(overrides = {}) {
  const source = makeSource();
  const target = new EventTarget();
  const onData = vi.fn();
  const onError = vi.fn();
  const unsubscribe = resilientSnapshot({
    subscribe: source.subscribe,
    onData,
    onError,
    target,
    ...overrides,
  });
  return { source, target, onData, onError, unsubscribe };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('resilientSnapshot', () => {
  it('uses 1 s base and 60 s cap by default', () => {
    expect(RESUBSCRIBE_BASE_MS).toBe(1000);
    expect(RESUBSCRIBE_MAX_MS).toBe(60000);
  });

  it('forwards data and passes the last data with each error', () => {
    const { source, onData, onError } = setup();
    source.last().next('d1');
    expect(onData).toHaveBeenCalledWith('d1');
    const err = new Error('boom');
    source.last().fail(err);
    expect(onError).toHaveBeenCalledWith(err, 'd1');
    expect(source.subs[0].closed).toBe(true);
  });

  it('re-subscribes with doubling delay capped at max', () => {
    const { source } = setup();
    const expected = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];
    for (const delay of expected) {
      const before = source.subs.length;
      source.last().fail(new Error('x'));
      vi.advanceTimersByTime(delay - 1);
      expect(source.subs.length).toBe(before);
      vi.advanceTimersByTime(1);
      expect(source.subs.length).toBe(before + 1);
    }
  });

  it('resets the backoff after data', () => {
    const { source } = setup();
    source.last().fail(new Error('x'));
    vi.advanceTimersByTime(1000);
    source.last().fail(new Error('x'));
    vi.advanceTimersByTime(2000);
    source.last().next('ok');
    const before = source.subs.length;
    source.last().fail(new Error('x'));
    vi.advanceTimersByTime(1000);
    expect(source.subs.length).toBe(before + 1);
  });

  it.each(['focus', 'online'])('re-subscribes at once on %s only while errored', (name) => {
    const { source, target } = setup();
    target.dispatchEvent(new Event(name));
    expect(source.subs.length).toBe(1);

    source.last().fail(new Error('x'));
    target.dispatchEvent(new Event(name));
    expect(source.subs.length).toBe(2);
    // The pending timer was cancelled.
    vi.advanceTimersByTime(RESUBSCRIBE_MAX_MS);
    expect(source.subs.length).toBe(2);

    source.last().next('ok');
    target.dispatchEvent(new Event(name));
    expect(source.subs.length).toBe(2);
  });

  it('does not retry while isActive() is false', () => {
    let active = false;
    const { source, target } = setup({ isActive: () => active });
    source.last().fail(new Error('x'));
    vi.advanceTimersByTime(RESUBSCRIBE_MAX_MS * 2);
    target.dispatchEvent(new Event('focus'));
    expect(source.subs.length).toBe(1);

    active = true;
    target.dispatchEvent(new Event('online'));
    expect(source.subs.length).toBe(2);
  });

  it('delivers nothing after unsubscribe, including from stale handlers', () => {
    const { source, target, onData, onError, unsubscribe } = setup();
    const first = source.last();
    first.fail(new Error('x'));
    vi.advanceTimersByTime(1000);
    const second = source.last();

    // A handler from a torn-down listener is ignored.
    first.next('stale');
    first.fail(new Error('stale'));
    expect(onData).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(second.closed).toBe(true);
    second.next('late');
    second.fail(new Error('late'));
    target.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(RESUBSCRIBE_MAX_MS * 2);
    expect(onData).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(source.subs.length).toBe(2);
  });

  it('cancels a pending retry and removes its event listeners on unsubscribe', () => {
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const source = makeSource();
    const unsubscribe = resilientSnapshot({ subscribe: source.subscribe, onData: vi.fn(), target });
    expect(target.addEventListener.mock.calls.map((c) => c[0]).sort()).toEqual(['focus', 'online']);
    source.last().fail(new Error('x'));
    unsubscribe();
    vi.advanceTimersByTime(RESUBSCRIBE_MAX_MS);
    expect(source.subs.length).toBe(1);
    expect(target.removeEventListener.mock.calls).toEqual(target.addEventListener.mock.calls);
  });

  it('tolerates a target without addEventListener', () => {
    const source = makeSource();
    const unsubscribe = resilientSnapshot({ subscribe: source.subscribe, onData: vi.fn(), target: {} });
    source.last().fail(new Error('x'));
    vi.advanceTimersByTime(1000);
    expect(source.subs.length).toBe(2);
    expect(() => unsubscribe()).not.toThrow();
  });

  it('treats a synchronous throw from subscribe as an error', () => {
    let calls = 0;
    const onError = vi.fn();
    resilientSnapshot({
      subscribe: () => {
        calls += 1;
        if (calls === 1) throw new Error('sync');
        return () => {};
      },
      onData: vi.fn(),
      onError,
      target: {},
    });
    expect(onError).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(calls).toBe(2);
  });

  it('property: bounded delay, one live listener, errors carry last data, silent after unsubscribe', () => {
    const op = fc.oneof(
      fc.record({ type: fc.constant('data'), value: fc.integer() }),
      fc.record({ type: fc.constant('error') }),
      fc.record({ type: fc.constant('focus') }),
      fc.record({ type: fc.constant('online') }),
      fc.record({ type: fc.constant('tick'), ms: fc.integer({ min: 0, max: 70000 }) }),
      fc.record({ type: fc.constant('unsubscribe') }),
    );
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops) => {
        vi.clearAllTimers();
        const { source, target, onData, onError, unsubscribe } = setup();
        let closed = false;
        let lastData;
        let erroredAt = null;
        for (const o of ops) {
          const dataCalls = onData.mock.calls.length;
          const errorCalls = onError.mock.calls.length;
          const subsBefore = source.subs.length;
          const inner = source.last();
          switch (o.type) {
            case 'data':
              inner.next(o.value);
              if (!inner.closed) {
                lastData = o.value;
                erroredAt = null;
              }
              break;
            case 'error':
              inner.fail(new Error('e'));
              if (inner.closed && onError.mock.calls.length === errorCalls) break;
              expect(onError.mock.calls.length).toBe(errorCalls + 1);
              expect(onError.mock.calls.at(-1)[1]).toBe(lastData);
              erroredAt = true;
              break;
            case 'focus':
            case 'online':
              target.dispatchEvent(new Event(o.type));
              break;
            case 'tick':
              vi.advanceTimersByTime(o.ms);
              break;
            case 'unsubscribe':
              unsubscribe();
              closed = true;
              break;
          }
          expect(source.live()).toBeLessThanOrEqual(1);
          if (closed) {
            expect(source.live()).toBe(0);
            if (o.type !== 'unsubscribe') {
              expect(onData.mock.calls.length).toBe(dataCalls);
              expect(onError.mock.calls.length).toBe(errorCalls);
              expect(source.subs.length).toBe(subsBefore);
            }
          }
        }
        // An outstanding error is always retried within the cap.
        if (!closed && source.live() === 0 && erroredAt) {
          const before = source.subs.length;
          vi.advanceTimersByTime(RESUBSCRIBE_MAX_MS);
          expect(source.subs.length).toBe(before + 1);
        }
        unsubscribe();
      }),
      { numRuns: 200 },
    );
  });
});
