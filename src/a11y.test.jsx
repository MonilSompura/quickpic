import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import CaptureControls from './components/camera/CaptureControls';
import EditToolbar from './components/camera/EditToolbar';
import ReactionBar from './components/ReactionBar';
import HomeScreenWidget from './components/HomeScreenWidget';
import ProfileMenu from './components/ProfileMenu';
import { normalizeSnap } from './utils/snapModel';

/**
 * Accessibility checks not covered elsewhere (Requirements 9.2, 9.4). Gallery
 * tiles and alt text live in SnapGallery.test.jsx and HomeScreenWidget.test.jsx,
 * filter radios in FilterPicker.test.jsx, and the bottom nav in App.a11y.test.jsx.
 */

vi.mock('./utils/firebaseService', () => ({ REACTION_EMOJIS: ['❤', '🔥', '😂'] }));

afterEach(() => cleanup());

const MIN_44 = ['min-h-11', 'min-w-11'];

const noop = () => {};

describe('camera controls are found by their names', () => {
  it('names the shutter and the camera switch', () => {
    const { rerender } = render(
      <CaptureControls ready facingMode="user" onShutter={noop} onFlipCamera={noop} />,
    );
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to rear camera' })).toBeInTheDocument();
    rerender(<CaptureControls ready facingMode="environment" onShutter={noop} onFlipCamera={noop} />);
    expect(screen.getByRole('button', { name: 'Switch to front camera' })).toBeInTheDocument();
  });

  it('names every edit control, with toggles exposing aria-pressed', () => {
    render(
      <EditToolbar
        cropRect={{ x: 0, y: 0, width: 1, height: 1 }}
        isRecropping={false}
        isFlipped
        drawingMode
        onCrop={noop}
        onClearCrop={noop}
        onFlip={noop}
        onToggleDoodle={noop}
        onClearDoodle={noop}
      />,
    );
    for (const name of ['Crop photo', 'Remove crop and restore the full photo', 'Clear doodle']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Flip photo horizontally' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Draw on photo' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('raw controls carry a 44 px minimum target', () => {
  it('ReactionBar emoji buttons', () => {
    render(<ReactionBar myReaction="🔥" onReact={noop} />);
    const buttons = screen.getAllByRole('button', { name: /React with|Remove .* reaction/ });
    expect(buttons).toHaveLength(3);
    for (const b of buttons) expect(b).toHaveClass(...MIN_44);
  });

  it('HomeScreenWidget expand button', () => {
    const snap = normalizeSnap('s1', {
      circleId: 'c1',
      senderId: 'u2',
      senderName: 'Alex',
      imageData: 'data:image/png;base64,AAAA',
      createdAt: new Date().toISOString(),
    });
    render(<HomeScreenWidget snap={snap} onExpand={noop} />);
    expect(screen.getByRole('button', { name: 'Expand preview' })).toHaveClass(...MIN_44);
  });

  it('ProfileMenu trigger', () => {
    render(
      <ProfileMenu
        user={{ uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' }}
        circle={null}
        partnerUid={null}
        onSignOut={noop}
      />,
    );
    expect(screen.getByRole('button', { name: 'Your profile' })).toHaveClass(...MIN_44);
  });
});
