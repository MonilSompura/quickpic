import { describe, expect, it } from 'vitest';
import { compactTimeAgo } from './snapModel.js';

const NOW = '2024-06-10T12:00:00.000Z';
const ago = (seconds) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();

describe('compactTimeAgo', () => {
  it.each([
    [10, 'now'],
    [5 * 60, '5m'],
    [3 * 3600, '3h'],
    [3 * 86400, '3d'],
    [14 * 86400, '2w'],
    [60 * 86400, '2mo'],
    [800 * 86400, '2y'],
  ])('%i seconds ago -> %s', (seconds, expected) => {
    expect(compactTimeAgo(ago(seconds), NOW)).toBe(expected);
  });

  it('is "now" for missing or malformed timestamps', () => {
    expect(compactTimeAgo(undefined, NOW)).toBe('now');
    expect(compactTimeAgo('not a date', NOW)).toBe('now');
  });
});
