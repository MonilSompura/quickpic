import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * The NATIVE capture path.
 *
 * A separate file from `CameraSnap.test.jsx` because `CameraSnap` reads
 * `Capacitor.isNativePlatform()` once at module load into a module-level constant.
 * That is deliberate — the platform cannot change mid-session — but it means the
 * branch cannot be toggled per test, so the native side needs its own module registry
 * with `@capacitor/core` mocked before the component is imported.
 *
 * What matters most here is the OPTIONS passed to `getPhoto`. Two of them are load
 * bearing in a way that is easy to regress silently:
 *
 *  - `source: 'CAMERA'` — with `Prompt` or `Photos`, the user is offered their photo
 *    library, which is the gallery upload this app removed on purpose. Snaps have to
 *    be live photos.
 *  - `correctOrientation: true` — phone photos carry EXIF rotation, and both the crop
 *    and the doodle draw the photo onto a canvas, which ignores EXIF. Without this a
 *    portrait shot is silently processed sideways.
 */

const getPhoto = vi.fn();

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
}));

vi.mock('@capacitor/camera', () => ({
  Camera: { getPhoto: (...args) => getPhoto(...args) },
  CameraResultType: { DataUrl: 'dataUrl', Uri: 'uri', Base64: 'base64' },
  CameraSource: { Camera: 'CAMERA', Photos: 'PHOTOS', Prompt: 'PROMPT' },
}));

vi.mock('../utils/firebaseService', () => ({
  publishSnap: vi.fn(),
}));

const { default: CameraSnap } = await import('./CameraSnap');

beforeEach(() => {
  vi.clearAllMocks();
  // Present but unused: the native path must not touch getUserMedia at all, and this
  // is here so that a regression shows up as a failed assertion rather than a crash.
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
});

afterEach(() => {
  cleanup();
});

describe('CameraSnap on native', () => {
  it('shows an open-camera affordance instead of a shutter and flip', () => {
    render(<CameraSnap user={null} circleId={null} />);

    expect(screen.getAllByText(/open camera/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /switch to rear camera/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /switch to front camera/i })).not.toBeInTheDocument();
  });

  it('renders no in-app video preview', () => {
    render(<CameraSnap user={null} circleId={null} />);
    expect(document.querySelector('video')).toBeNull();
  });

  // Holding the camera open for a preview that is never rendered would waste the
  // device's camera and prompt for a permission this path does not need.
  it('never requests a getUserMedia stream', () => {
    render(<CameraSnap user={null} circleId={null} />);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('opens the system camera with live-photo-only, orientation-corrected options', async () => {
    getPhoto.mockResolvedValue({ dataUrl: '' });

    render(<CameraSnap user={null} circleId={null} />);
    fireEvent.click(screen.getByRole('button', { name: /open camera/i }));

    await waitFor(() => expect(getPhoto).toHaveBeenCalledTimes(1));

    const options = getPhoto.mock.calls[0][0];
    expect(options.source).toBe('CAMERA');
    expect(options.resultType).toBe('dataUrl');
    expect(options.correctOrientation).toBe(true);
    // The system crop editor varies by device and would compete with this app's own
    // crop control.
    expect(options.allowEditing).toBe(false);
  });

  it('offers no gallery picker', () => {
    render(<CameraSnap user={null} circleId={null} />);
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByText(/gallery/i)).not.toBeInTheDocument();
  });

  // Backing out of the system camera rejects. Reporting that as a failure would show
  // an error for the perfectly ordinary act of changing your mind.
  it('treats a cancelled capture as a no-op, not an error', async () => {
    getPhoto.mockRejectedValue(new Error('User cancelled photos app'));

    render(<CameraSnap user={null} circleId={null} />);
    fireEvent.click(screen.getByRole('button', { name: /open camera/i }));

    await waitFor(() => expect(getPhoto).toHaveBeenCalledTimes(1));

    expect(screen.queryByText(/cancel/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/could not be opened/i)).not.toBeInTheDocument();
    // Still on the pre-capture screen, ready to try again.
    expect(screen.getByRole('button', { name: /open camera/i })).toBeInTheDocument();
  });

  it('surfaces a real camera failure', async () => {
    getPhoto.mockRejectedValue(new Error('Camera unavailable on this device'));

    render(<CameraSnap user={null} circleId={null} />);
    fireEvent.click(screen.getByRole('button', { name: /open camera/i }));

    expect(await screen.findByText(/camera unavailable on this device/i)).toBeInTheDocument();
  });
});
