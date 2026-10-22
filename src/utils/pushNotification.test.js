import { describe, it, expect } from 'vitest';
import { notificationFromPushData, MAX_PUSH_TITLE_LENGTH } from './pushNotification';

describe('notificationFromPushData', () => {
  it.each([undefined, 'snap'])('treats type=%s as a snap, as before', (type) => {
    const data = { snapId: 's1', senderName: 'Monil', caption: 'hi' };
    if (type) data.type = type;
    expect(notificationFromPushData(data)).toEqual({
      title: 'Monil sent you a photo',
      options: {
        body: 'hi',
        tag: 'snapit-new-snap',
        renotify: true,
        data: { url: '/#open=snap%3As1', open: { type: 'snap', eventId: 's1' } },
      },
    });
  });

  it.each(['reaction', 'note', 'memory', 'unlock'])('shows the relay text for %s', (type) => {
    const result = notificationFromPushData({ type, eventId: 'e1', title: 'T', body: '' });
    expect(result.title).toBe('T');
    expect(result.options.body).toBe('Tap to open QuickPic');
    expect(result.options.tag).toBe(`snapit-${type}`);
    expect(result.options.data).toEqual({
      url: `/#open=${type}%3Ae1`,
      open: { type, eventId: 'e1' },
    });
  });

  it('carries the circle id into the click data when present', () => {
    const result = notificationFromPushData({ type: 'note', eventId: 'n1', circleId: 'c1', title: 'T' });
    expect(result.options.data.open).toEqual({ type: 'note', eventId: 'n1', circleId: 'c1' });
  });

  it('shows nothing for an unknown type or a missing title', () => {
    expect(notificationFromPushData({ type: 'poke', title: 'x' })).toBeNull();
    expect(notificationFromPushData({ type: 'note', title: '  ' })).toBeNull();
  });

  it('makes the title single-line and caps it without splitting an emoji', () => {
    const { title } = notificationFromPushData({
      type: 'reaction',
      title: `a\n\tb ${'😍'.repeat(200)}`,
    });
    expect(title.startsWith('a b 😍')).toBe(true);
    expect(Array.from(title)).toHaveLength(MAX_PUSH_TITLE_LENGTH);
  });
});
