import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import CameraSnap from './CameraSnap';

// CameraSnap publishes through the Firestore-only service layer, which imports
// `../firebase` (whose module load asserts the build-time env). Mock the
// service so these tests exercise CameraSnap's own camera-stream lifecycle
// without a live Firebase project.
vi.mock('../utils/firebaseService', () => ({
  publishSnap: vi.fn(),
}));

/**
 * A fake media track whose `stop()` transitions `readyState` to `ended`, so a
 * test can assert Requirement 7.3 ("each track's readyState becomes ended").
 */
function makeTrack() {
  return {
    readyState: 'live',
    stop: vi.fn(function stop() {
      this.readyState = 'ended';
    }),
  };
}

function makeStream(tracks) {
  return { getTracks: () => tracks };
}

let getUserMedia;

beforeEach(() => {
  vi.clearAllMocks();
  getUserMedia = vi.fn();
  // jsdom has no mediaDevices; install a controllable stub.
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('CameraSnap camera stream lifecycle', () => {
  // Requirement 7.3 / 7.4 (the A5 fix): the cleanup path reaches the CURRENT
  // stream (held in a ref) and stops every track so each readyState is 'ended'.
  it('stops every acquired track on unmount', async () => {
    const tracks = [makeTrack(), makeTrack()];
    getUserMedia.mockResolvedValue(makeStream(tracks));

    const { unmount } = render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));

    unmount();

    tracks.forEach((track) => {
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(track.readyState).toBe('ended');
    });
  });

  // Requirement 7.5: on getUserMedia rejection, show an error indication, a
  // gallery-picker fallback control, and a retry control — no dead preview.
  it('shows an error and a retry control when getUserMedia is rejected', async () => {
    getUserMedia.mockRejectedValue(new Error('Permission denied'));

    render(<CameraSnap user={null} circleId={null} />);

    // The failure reason is surfaced (it appears in both the banner and the
    // in-preview fallback, so there is at least one match).
    expect((await screen.findAllByText(/permission denied/i)).length).toBeGreaterThan(0);
    expect(screen.getByText(/camera unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry camera/i })).toBeInTheDocument();
    // No live preview is rendered in the error state.
    expect(document.querySelector('video')).toBeNull();
  });

  // Snaps must be live camera captures, so there is no gallery picker anywhere —
  // not as a primary action and not as a camera-failure fallback. This pins that
  // down so a file input cannot quietly reappear.
  it('offers no gallery picker, even when the camera is unavailable', async () => {
    getUserMedia.mockRejectedValue(new Error('Permission denied'));

    render(<CameraSnap user={null} circleId={null} />);

    await screen.findByText(/camera unavailable/i);
    expect(screen.queryByText(/gallery/i)).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('offers no gallery picker while the camera is working', async () => {
    getUserMedia.mockResolvedValue(makeStream([makeTrack()]));

    render(<CameraSnap user={null} circleId={null} />);

    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    expect(screen.queryByText(/gallery/i)).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  // Requirement 7.5 (retry) + 7.4: retrying acquires a fresh stream, and the
  // cleanup path then stops THAT stream (not a stale one).
  it('re-acquires a working stream on retry and stops it on unmount', async () => {
    const retryTracks = [makeTrack()];
    getUserMedia
      .mockRejectedValueOnce(new Error('Permission denied'))
      .mockResolvedValueOnce(makeStream(retryTracks));

    const { unmount } = render(<CameraSnap user={null} circleId={null} />);

    const retryButton = await screen.findByRole('button', { name: /retry camera/i });
    fireEvent.click(retryButton);

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    // Live preview is now shown.
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    unmount();
    expect(retryTracks[0].stop).toHaveBeenCalledTimes(1);
    expect(retryTracks[0].readyState).toBe('ended');
  });

  // Requirement 7.6 + 7.2: a stream not acquired within 10 seconds is treated
  // as failed (fallback shown), and a stream that arrives AFTER the timeout is
  // stopped so no second active stream is ever leaked.
  it('times out at 10s and stops a late-arriving stream', async () => {
    vi.useFakeTimers();
    const lateTracks = [makeTrack()];
    let resolveGum;
    getUserMedia.mockReturnValue(
      new Promise((resolve) => {
        resolveGum = resolve;
      })
    );

    render(<CameraSnap user={null} circleId={null} />);

    // Cross the 10s acquisition deadline; the request is treated as failed.
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });

    expect(screen.getByText(/camera unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry camera/i })).toBeInTheDocument();

    // The stream arrives late — its tracks must be stopped, not retained.
    await act(async () => {
      resolveGum(makeStream(lateTracks));
      await Promise.resolve();
    });

    expect(lateTracks[0].stop).toHaveBeenCalledTimes(1);
    expect(lateTracks[0].readyState).toBe('ended');
  });
});

/**
 * Crop is an EDIT, not a framing control.
 *
 * These previously asserted the opposite — that the shape buttons were present while
 * you were still framing a shot, and that picking one reshaped the live preview box.
 * That was the wrong contract: choosing a shape before the shutter meant committing
 * to a crop of a photo you had not seen yet, and it silently threw away the pixels
 * outside it. Cropping now happens after the photo exists, where it is reversible.
 *
 * Only the WIRING is covered here. The cropped pixels themselves need
 * `canvas.getContext('2d')` and `toDataURL`, neither of which jsdom implements; the
 * geometry that decides them is tested exhaustively in `src/utils/cropGeometry.test.js`.
 */
describe('CameraSnap crop control placement', () => {
  /** The photo box: the `<video>`'s parent element while the preview is live. */
  const previewBox = () => document.querySelector('video').parentElement;

  beforeEach(() => {
    getUserMedia.mockResolvedValue(makeStream([makeTrack()]));
  });

  it('offers no crop control before a photo has been taken', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    expect(screen.queryByRole('group', { name: /photo shape/i })).not.toBeInTheDocument();
    ['Original', '3:4', '1:1', '4:5', '9:16'].forEach((label) => {
      expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument();
    });
  });

  it('says nothing about cropping before a photo has been taken', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    expect(screen.queryByText(/cropping clears any doodle/i)).not.toBeInTheDocument();
  });

  // The box carries no fixed aspect class any more: its shape is set from the
  // camera's own frame, so the preview cannot disagree with what gets captured.
  it('shapes the live preview box from the camera frame, not a fixed crop', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    const box = previewBox();
    expect(box.className).not.toMatch(/aspect-/);
    // Falls back to portrait until the stream reports its real dimensions.
    expect(box.style.aspectRatio).toBe(String(3 / 4));

    // The camera turns out to be landscape 16:9; the box follows it.
    const video = document.querySelector('video');
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    fireEvent.loadedMetadata(video);

    expect(previewBox().style.aspectRatio).toBe(String(1920 / 1080));
  });

  it('ignores a frame size of zero rather than collapsing the box', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    const video = document.querySelector('video');
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 0 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 0 });
    fireEvent.loadedMetadata(video);

    expect(previewBox().style.aspectRatio).toBe(String(3 / 4));
  });
});

/**
 * The web capture controls.
 *
 * On native these are gone entirely — the system camera owns the viewfinder, shutter
 * and front/rear switch. This pins that the browser still gets its own, because the
 * plugin's web path would otherwise fall back to a file picker, which is the gallery
 * upload this app deliberately does not offer.
 */
describe('CameraSnap web capture controls', () => {
  beforeEach(() => {
    getUserMedia.mockResolvedValue(makeStream([makeTrack()]));
  });

  it('keeps a live preview and a flip control in the browser', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    expect(screen.getByRole('button', { name: /switch to rear camera/i })).toBeInTheDocument();
    // And no native "open the phone's camera" affordance.
    expect(screen.queryByText(/open camera/i)).not.toBeInTheDocument();
  });

  it('still offers no gallery picker', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});
