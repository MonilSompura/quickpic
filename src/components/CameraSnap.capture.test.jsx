import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import CameraSnap from './CameraSnap';

/**
 * The WEB capture path, end to end through to the review screen.
 *
 * This exists because the capture path had NO coverage at all: jsdom implements
 * neither `canvas.getContext('2d')` nor `toDataURL`, nor does it decode images, so
 * every existing test stopped at the live preview. A crash that only happened once a
 * photo existed was therefore invisible to the whole suite.
 *
 * The stubs below supply the three things jsdom lacks — a 2D context, a JPEG encoder,
 * and image decoding — which is enough to drive the real component logic. Only the
 * PIXELS remain untestable here; the geometry that produces them is covered in
 * `src/utils/cropGeometry.test.js`.
 */

vi.mock('../utils/firebaseService', () => ({
  publishSnap: vi.fn(),
}));

/** A 1x1 JPEG, so `validateDataUrl` sees a real `image/jpeg` header. */
const JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDIzNP/AABEIAAEAAQMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoLhwkYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDAQACEQMRAD8A/9k=';

let mockCtx;
let originalImage;

beforeEach(() => {
  vi.clearAllMocks();

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ readyState: 'live', stop: vi.fn() }],
      }),
    },
  });

  // A 2D context that records nothing but answers every call the component makes.
  mockCtx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    strokeStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
  };
  HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx);
  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => JPEG_DATA_URL);

  // jsdom never fires `load` for an image, so `acceptPhoto`'s measuring probe would
  // hang forever. Resolve it asynchronously with a portrait size.
  originalImage = global.Image;
  global.Image = class {
    constructor() {
      this.naturalWidth = 1080;
      this.naturalHeight = 1440;
      this.width = 1080;
      this.height = 1440;
      setTimeout(() => this.onload && this.onload(), 0);
    }
    set src(_value) {
      // Ignored: the fake decodes instantly regardless of payload.
    }
  };
});

afterEach(() => {
  cleanup();
  global.Image = originalImage;
});

/** Renders, waits for the live preview, then presses the shutter. */
async function captureAPhoto() {
  render(<CameraSnap user={null} circleId={null} />);
  await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

  const video = document.querySelector('video');
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1080 });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1440 });
  fireEvent.loadedMetadata(video);

  const shutter = screen.getByRole('button', { name: 'Take photo' });
  fireEvent.click(shutter);
  return screen.findByAltText('Snap');
}

describe('CameraSnap web capture', () => {
  it('shows the captured photo instead of crashing', async () => {
    const photo = await captureAPhoto();
    expect(photo).toBeInTheDocument();
    expect(photo.getAttribute('src')).toBe(JPEG_DATA_URL);
  });

  it('reveals the crop control only once a photo exists', async () => {
    render(<CameraSnap user={null} circleId={null} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());

    // Before the shutter there is nothing to crop, so the control is absent —
    // cropping is an edit to a photo, not a way of framing the next one.
    expect(screen.queryByRole('button', { name: /crop photo/i })).not.toBeInTheDocument();

    cleanup();
    await captureAPhoto();

    expect(screen.getByRole('button', { name: /crop photo/i })).toBeInTheDocument();
  });

  /**
   * The crop is INTERACTIVE, and this is the seam that matters: the entry point has to
   * actually open the editor. The preset row it replaced applied a centre crop straight
   * from the button, so there was no editor to open and nothing here to regress.
   */
  it('opens the interactive crop editor, which offers a shape and an apply', async () => {
    await captureAPhoto();

    fireEvent.click(screen.getByRole('button', { name: /crop photo/i }));

    expect(await screen.findByRole('group', { name: /crop shape/i })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: /zoom/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /apply crop/i })).toBeInTheDocument();

    // The editor owns the screen while it is open: Send must not be reachable behind
    // it, or a stray tap publishes the uncropped photo mid-edit.
    expect(screen.queryByRole('button', { name: /send snap/i })).not.toBeInTheDocument();
  });

  it('leaves the photo untouched when a crop is cancelled', async () => {
    const photo = await captureAPhoto();
    const before = photo.getAttribute('src');

    fireEvent.click(screen.getByRole('button', { name: /crop photo/i }));
    fireEvent.click(await screen.findByRole('button', { name: /cancel/i }));

    expect(screen.getByAltText('Snap').getAttribute('src')).toBe(before);
    expect(screen.getByRole('button', { name: /send snap/i })).toBeInTheDocument();
  });

  it('offers Retake and Send once a photo exists', async () => {
    await captureAPhoto();

    expect(screen.getByRole('button', { name: /retake/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send snap/i })).toBeInTheDocument();
  });

  it('sizes the doodle overlay to the photo, so strokes land where they are drawn', async () => {
    await captureAPhoto();

    const overlay = document.querySelector('canvas:not(.hidden)');
    expect(overlay).not.toBeNull();
    expect(overlay.width).toBe(1080);
    expect(overlay.height).toBe(1440);
  });

  it('returns to the live preview on Retake', async () => {
    await captureAPhoto();

    fireEvent.click(screen.getByRole('button', { name: /retake/i }));

    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    expect(screen.queryByAltText('Snap')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /photo shape/i })).not.toBeInTheDocument();
  });
});
