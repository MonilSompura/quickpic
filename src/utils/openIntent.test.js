import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OPEN_EVENT,
  openHashFor,
  parseOpenDetail,
  parseOpenHash,
  routeForOpen,
  subscribeOpenRequests,
} from './openIntent';
import { openData } from './pushNotification';

afterEach(() => {
  delete window.Capacitor;
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('parseOpenDetail / routeForOpen', () => {
  it('routes each type to its tab', () => {
    expect(routeForOpen(parseOpenDetail({ type: 'snap', snapId: 's1' }))).toEqual({ tab: 'home' });
    expect(routeForOpen(parseOpenDetail({ type: 'reaction', eventId: 's2' }))).toEqual({
      tab: 'gallery',
      snapId: 's2',
    });
    for (const type of ['note', 'memory', 'unlock']) {
      expect(routeForOpen(parseOpenDetail({ type, eventId: 'n1' }))).toEqual({ tab: 'home', inbox: true });
    }
  });

  it('treats a bare snapId as a snap and rejects unknown types', () => {
    expect(parseOpenDetail({ snapId: 's1' })).toEqual({ type: 'snap', id: 's1', circleId: '' });
    expect(parseOpenDetail({ type: 'poke', eventId: 'x' })).toBeNull();
    expect(parseOpenDetail(null)).toBeNull();
  });

  it('keeps the circle id', () => {
    expect(parseOpenDetail({ type: 'note', eventId: 'n1', circleId: 'c1' })).toEqual({
      type: 'note',
      id: 'n1',
      circleId: 'c1',
    });
  });
});

describe('open hash', () => {
  it('round-trips through the service worker URL shape', () => {
    const { url } = openData('reaction', 'snap/1');
    expect(url.startsWith('/#open=')).toBe(true);
    expect(parseOpenHash(url.slice(1))).toEqual({ type: 'reaction', id: 'snap/1', circleId: '' });
    expect(openHashFor({ type: 'reaction', eventId: 'snap/1' })).toBe(url.slice(1));
  });

  it('ignores other hashes', () => {
    expect(parseOpenHash('#foo')).toBeNull();
    expect(parseOpenHash('')).toBeNull();
  });
});

describe('subscribeOpenRequests', () => {
  it('delivers window quickpic:open events', () => {
    const handler = vi.fn();
    const stop = subscribeOpenRequests(handler);
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { type: 'note', eventId: 'n1' } }));
    stop();
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { type: 'note', eventId: 'n2' } }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ type: 'note', id: 'n1', circleId: '' });
  });

  it('delivers a request in the URL hash once and clears the hash', () => {
    history.replaceState(null, '', '/#open=memory%3Am1');
    const handler = vi.fn();
    const stop = subscribeOpenRequests(handler);
    stop();
    expect(handler).toHaveBeenCalledWith({ type: 'memory', id: 'm1', circleId: '' });
    expect(window.location.hash).toBe('');
  });

  it('takes the request parked natively for a cold start', async () => {
    const takePendingOpen = vi
      .fn()
      .mockResolvedValueOnce({ open: { type: 'reaction', eventId: 's1', snapId: 's1' } })
      .mockResolvedValue({});
    window.Capacitor = { Plugins: { WidgetCache: { takePendingOpen } } };
    const handler = vi.fn();
    const stop = subscribeOpenRequests(handler);
    await flush();
    stop();
    expect(handler).toHaveBeenCalledWith({ type: 'reaction', id: 's1', circleId: '' });
  });

  it('clears the parked copy when a live event arrives', async () => {
    const takePendingOpen = vi.fn().mockResolvedValue({});
    window.Capacitor = { Plugins: { WidgetCache: { takePendingOpen } } };
    const stop = subscribeOpenRequests(vi.fn());
    await flush();
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { type: 'snap', snapId: 's1' } }));
    stop();
    expect(takePendingOpen).toHaveBeenCalledTimes(2);
  });
});
