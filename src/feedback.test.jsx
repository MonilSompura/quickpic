import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import SnapGallery from './components/SnapGallery';
import ReactionBar from './components/ReactionBar';
import HomeScreenWidget from './components/HomeScreenWidget';

/**
 * Press feedback (Requirement 10.8): raw touch controls that are not Button /
 * IconButton carry the shared `.pressable` class. The BottomNav tabs are
 * covered in App.feedback.test.jsx, which needs App's own mocks.
 */

vi.mock('./utils/firebaseService', () => ({
  subscribeSnapHistory: vi.fn((_circleId, _limitN, cb) => {
    cb(
      [
        {
          id: 'snap-1',
          circleId: 'circle-1',
          senderId: 'user-1',
          senderName: 'Alice',
          imageUrl: 'data:image/jpeg;base64,THUMB',
          caption: '',
          filterStyle: 'none',
          createdAt: '2024-01-01T12:00:00.000Z',
        },
      ],
      null
    );
    return vi.fn();
  }),
  loadFullImage: vi.fn(),
  deleteSnap: vi.fn(),
  REACTION_EMOJIS: ['❤', '🔥', '😍', '😂', '😮', '👍'],
  subscribeSnapReactions: vi.fn(() => vi.fn()),
  setSnapReaction: vi.fn(),
  clearSnapReaction: vi.fn(),
  subscribeCircleReactions: vi.fn((_circleId, cb) => {
    cb({}, null);
    return vi.fn();
  }),
}));
vi.mock('./firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
  db: { __db: true },
}));

afterEach(() => cleanup());

describe('.pressable on raw controls', () => {
  it('is on the archive GalleryTile', async () => {
    render(<SnapGallery circleId="circle-1" />);
    const tile = await screen.findByRole('button', { name: /^Photo from Alice, / });
    expect(tile).toHaveClass('pressable');
  });

  it('is on every ReactionBar emoji button, without the hover scale', () => {
    render(<ReactionBar myReaction={null} onReact={() => {}} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      expect(button).toHaveClass('pressable');
      expect(button).not.toHaveClass('hover:scale-110');
    }
  });

  it('is on the HomeScreenWidget expand button', () => {
    const snap = {
      id: 'snap-1',
      senderName: 'Alex',
      imageUrl: 'data:image/png;base64,AAAA',
      caption: '',
      filterStyle: 'none',
      createdAt: new Date().toISOString(),
    };
    render(<HomeScreenWidget snap={snap} onExpand={() => {}} />);
    expect(screen.getByRole('button', { name: 'Expand preview' })).toHaveClass('pressable');
  });
});
