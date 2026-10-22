import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import HomeScreenWidget from './HomeScreenWidget';
import { normalizeSnap, getTimeAgo } from '../utils/snapModel';

afterEach(() => cleanup());

// A canonical Snap as produced by normalizeSnap: only the declared fields
// (imageUrl, senderName, caption, filterStyle, createdAt, ...) are present.
function makeSnap(overrides = {}) {
  return normalizeSnap('snap-1', {
    circleId: 'circle-1',
    senderId: 'sender-1',
    senderName: 'Alex',
    imageData: 'data:image/png;base64,AAAA',
    caption: 'Hello from the couch',
    filterStyle: 'warm',
    createdAt: new Date().toISOString(),
    ...overrides,
  });
}

// Alt text names the sender and the relative time. Matched by shape so the
// assertion does not depend on the wall clock.
const SNAP_ALT = /^Photo from Alex, (Just now|\d+(m|h|d|w|mo|y) ago)$/;

describe('HomeScreenWidget', () => {
  it('renders the canonical imageUrl on the snap image', () => {
    const snap = makeSnap();
    render(<HomeScreenWidget snap={snap} />);

    const img = screen.getByAltText(SNAP_ALT);
    expect(img).toHaveAttribute('src', snap.imageUrl);
  });

  it('describes the image by sender and relative time', () => {
    // 5.5 minutes back sits mid-bucket, so the label is "5m ago" for the
    // whole test run.
    const createdAt = new Date(Date.now() - 5.5 * 60 * 1000).toISOString();
    render(<HomeScreenWidget snap={makeSnap({ createdAt })} />);

    expect(screen.getByAltText('Photo from Alex, 5m ago')).toBeInTheDocument();
  });

  it('applies the filter-<filterStyle> class from the canonical field', () => {
    render(<HomeScreenWidget snap={makeSnap({ filterStyle: 'vintage' })} />);

    const img = screen.getByAltText(SNAP_ALT);
    expect(img.className).toContain('filter-vintage');
  });

  it('renders the canonical senderName and caption', () => {
    render(<HomeScreenWidget snap={makeSnap()} />);

    expect(screen.getByText('Alex')).toBeInTheDocument();
    expect(screen.getByText('Hello from the couch')).toBeInTheDocument();
  });

  it('renders elapsed time via getTimeAgo(createdAt)', () => {
    const createdAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    render(<HomeScreenWidget snap={makeSnap({ createdAt })} />);

    expect(screen.getByText(getTimeAgo(createdAt))).toBeInTheDocument();
  });

  it('shows the waiting-for-snap preview state when no snap is provided', () => {
    render(<HomeScreenWidget snap={null} circleName="Partner Circle" />);

    expect(screen.getByText('Partner Circle')).toBeInTheDocument();
    expect(screen.queryByAltText(/^Photo from /)).not.toBeInTheDocument();
  });

  it('is a memoized component (React.memo)', () => {
    expect(HomeScreenWidget.$$typeof).toBe(Symbol.for('react.memo'));
  });
});
