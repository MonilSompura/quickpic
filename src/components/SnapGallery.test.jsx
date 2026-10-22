import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import SnapGallery, { tileSenderLabel } from './SnapGallery';

// SnapGallery reads snap history and full images through the Firestore-only
// service layer (which imports `../firebase` and asserts build-time env). Mock
// the service so these tests exercise SnapGallery's own wiring without a live
// Firebase project.
vi.mock('../utils/firebaseService', () => ({
  subscribeSnapHistory: vi.fn(),
  loadFullImage: vi.fn(),
  deleteSnap: vi.fn(),
  // Reaction surface, reached through `useSnapReactions` and `ReactionBar`.
  REACTION_EMOJIS: ['❤️', '🔥', '😍', '😂', '😮', '👍'],
  subscribeSnapReactions: vi.fn((_snapId, cb) => {
    cb({}, null);
    return vi.fn();
  }),
  setSnapReaction: vi.fn(),
  clearSnapReaction: vi.fn(),
  // Circle-wide reactions, reached through `useCircleReactions`, which badges the
  // grid tiles. Defaults to "nobody has reacted to anything".
  subscribeCircleReactions: vi.fn((_circleId, cb) => {
    cb({}, null);
    return vi.fn();
  }),
}));

// `useSnapReactions` reads the signed-in uid straight off the Auth singleton, and
// importing the real module would run the build-time env assertion.
vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'me' } },
  db: { __db: true },
}));

import {
  subscribeSnapHistory,
  loadFullImage,
  deleteSnap,
  subscribeCircleReactions,
} from '../utils/firebaseService';

/**
 * Alt text for the default snap: sender plus relative time. The fixture's
 * `createdAt` is fixed, so the relative part moves with the wall clock; the
 * regex pins the shape of every `getTimeAgo` bucket rather than one value.
 */
const SNAP_ALT = /^Photo from Alice, (Just now|\d+(m|h|d|w|mo|y) ago)$/;

/** The grid tile for a snap — a `<button>` named by its thumbnail's alt text. */
function findTile() {
  return screen.findByRole('button', { name: /^Photo from Alice, / });
}

/**
 * The detail view's image. The grid tile behind the dialog carries the same
 * alt text, so scope the lookup to the dialog.
 */
async function findDetailImage() {
  return within(await screen.findByRole('dialog')).findByAltText(SNAP_ALT);
}

function getDetailImage() {
  return within(screen.getByRole('dialog')).getByAltText(SNAP_ALT);
}

/** A canonical Snap (src/utils/snapModel.js) — never raw Firestore fields. */
function makeSnap(overrides = {}) {
  return {
    id: 'snap-1',
    circleId: 'circle-1',
    senderId: 'user-1',
    senderName: 'Alice',
    imageUrl: 'data:image/jpeg;base64,THUMB',
    caption: 'Hello there',
    filterStyle: 'warm',
    createdAt: '2024-01-01T12:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: a listener that delivers nothing and returns a spy unsubscribe.
  subscribeSnapHistory.mockReturnValue(vi.fn());
  // `vi.clearAllMocks()` wipes the implementation set in the factory above, so the
  // reactions listener has to be re-armed or every render would call `undefined`.
  subscribeCircleReactions.mockImplementation((_circleId, cb) => {
    cb({}, null);
    return vi.fn();
  });
});

afterEach(() => {
  cleanup();
});

describe('SnapGallery history subscription (Requirement 4.4)', () => {
  it('subscribes to at most the 30 most recent snaps for the circle', () => {
    render(<SnapGallery circleId="circle-1" />);

    expect(subscribeSnapHistory).toHaveBeenCalledTimes(1);
    const [circleId, limitN] = subscribeSnapHistory.mock.calls[0];
    expect(circleId).toBe('circle-1');
    expect(limitN).toBe(30);
  });

  it('renders delivered snaps using canonical fields', async () => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap()], null);
      return vi.fn();
    });

    render(<SnapGallery circleId="circle-1" />);

    const tile = await findTile();
    expect(tile.tagName).toBe('BUTTON');
    expect(tile).toHaveAttribute('type', 'button');
    // Once in the corner chip and once in the `sm`+ footer.
    expect(within(tile).getAllByText('Alice')).toHaveLength(2);
    expect(screen.getByText('Hello there')).toBeInTheDocument();
    const img = screen.getByAltText(SNAP_ALT);
    expect(img).toHaveAttribute('src', 'data:image/jpeg;base64,THUMB');
    expect(img.className).toContain('filter-warm');
  });

  it('shows the empty state with one Take a snap action when the circle has no snaps', async () => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([], null);
      return vi.fn();
    });
    const onOpenCamera = vi.fn();

    render(<SnapGallery circleId="circle-1" onOpenCamera={onOpenCamera} />);

    expect(await screen.findByText('No snaps yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Take a snap' }));
    expect(onOpenCamera).toHaveBeenCalledTimes(1);
  });

  it('shows a skeleton grid, not a spinner, until history arrives (8.2)', () => {
    const { container } = render(<SnapGallery circleId="circle-1" />);

    expect(container.querySelectorAll('[aria-hidden="true"][class*="animate-pulse"]')).toHaveLength(6);
    expect(container.querySelectorAll('[class*="animate-spin"]')).toHaveLength(0);
  });

  it('unsubscribes on unmount', () => {
    const unsubscribe = vi.fn();
    subscribeSnapHistory.mockReturnValue(unsubscribe);

    const { unmount } = render(<SnapGallery circleId="circle-1" />);
    unmount();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('does not subscribe when no circleId is provided', () => {
    render(<SnapGallery circleId={undefined} />);
    expect(subscribeSnapHistory).not.toHaveBeenCalled();
  });
});

describe('SnapGallery full-image on demand (Requirement 4.5)', () => {
  beforeEach(() => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap()], null);
      return vi.fn();
    });
  });

  it('loads the full-size image via loadFullImage when a tile is tapped', async () => {
    loadFullImage.mockResolvedValue('data:image/jpeg;base64,FULL');

    render(<SnapGallery circleId="circle-1" />);

    fireEvent.click(await findTile());

    expect(loadFullImage).toHaveBeenCalledWith('snap-1');
    const fullImg = await findDetailImage();
    await waitFor(() => expect(fullImg).toHaveAttribute('src', 'data:image/jpeg;base64,FULL'));
  });

  it('shows the thumbnail at once with a loading pill until the full image arrives', async () => {
    let resolveFull;
    loadFullImage.mockReturnValue(new Promise((resolve) => { resolveFull = resolve; }));

    render(<SnapGallery circleId="circle-1" />);
    fireEvent.click(await findTile());

    expect(getDetailImage()).toHaveAttribute('src', 'data:image/jpeg;base64,THUMB');
    expect(screen.getByText('Loading full quality').closest('[role="status"]')).toBeInTheDocument();

    resolveFull('data:image/jpeg;base64,FULL');
    await waitFor(() =>
      expect(getDetailImage()).toHaveAttribute('src', 'data:image/jpeg;base64,FULL')
    );
    expect(screen.queryByText('Loading full quality')).not.toBeInTheDocument();
  });

  it('shows no skeleton in the detail view while the full image loads (8.6)', async () => {
    loadFullImage.mockReturnValue(new Promise(() => {}));

    render(<SnapGallery circleId="circle-1" />);
    fireEvent.click(await findTile());

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Loading full quality')).toBeInTheDocument();
    expect(dialog.querySelectorAll('[class*="animate-pulse"]')).toHaveLength(0);
  });

  it('keeps the thumbnail and says so when the full image fails to load', async () => {
    loadFullImage.mockRejectedValue(new Error('Timed out'));

    render(<SnapGallery circleId="circle-1" />);

    fireEvent.click(await findTile());

    expect(await screen.findByText('Full quality unavailable')).toBeInTheDocument();
    expect(getDetailImage()).toHaveAttribute('src', 'data:image/jpeg;base64,THUMB');
  });
});

/**
 * Delete affordance.
 *
 * A photo may only be deleted by the person who sent it, so the control appears on
 * your own snaps and nowhere else. Deletion is permanent and removes the photo for
 * both people, so it is behind a confirm step rather than a single tap.
 */
describe('SnapGallery delete', () => {
  beforeEach(() => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap({ senderId: 'me' })], null);
      return vi.fn();
    });
    loadFullImage.mockResolvedValue('data:image/jpeg;base64,FULL');
  });

  it('offers delete on a snap you sent', async () => {
    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    fireEvent.click(await findTile());

    expect(await screen.findByText(/delete this photo/i)).toBeInTheDocument();
  });

  it('does NOT offer delete on a snap your partner sent', async () => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap({ senderId: 'partner' })], null);
      return vi.fn();
    });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    fireEvent.click(await findTile());

    await findDetailImage();
    expect(screen.queryByText(/delete this photo/i)).not.toBeInTheDocument();
  });

  it('does not delete on the first tap — it asks first', async () => {
    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    fireEvent.click(await findTile());

    fireEvent.click(await screen.findByText(/delete this photo/i));

    expect(deleteSnap).not.toHaveBeenCalled();
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
  });

  it('deletes once confirmed', async () => {
    deleteSnap.mockResolvedValue(undefined);

    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    fireEvent.click(await findTile());
    fireEvent.click(await screen.findByText(/delete this photo/i));
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    await waitFor(() => expect(deleteSnap).toHaveBeenCalledWith('snap-1'));
  });

  it('can be cancelled without deleting', async () => {
    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    fireEvent.click(await findTile());
    fireEvent.click(await screen.findByText(/delete this photo/i));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(deleteSnap).not.toHaveBeenCalled();
    expect(await screen.findByText(/delete this photo/i)).toBeInTheDocument();
  });

  it('offers no delete control when the viewer is unknown', async () => {
    render(<SnapGallery circleId="circle-1" />);
    fireEvent.click(await findTile());

    await findDetailImage();
    expect(screen.queryByText(/delete this photo/i)).not.toBeInTheDocument();
  });
});

/**
 * Reaction badges on the grid tiles.
 *
 * The archive previously showed no sign of reactions at all — you had to open a
 * photo to discover one. These pin that a reaction is visible from the grid, in the
 * same corner the native home screen widget puts it, and that the whole grid is
 * served by ONE circle-scoped subscription rather than a listener per tile.
 */
describe('SnapGallery reaction badges on the grid', () => {
  /** Deliver `snaps` from the history listener. */
  function deliverSnaps(snaps) {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb(snaps, null);
      return vi.fn();
    });
  }

  /** Deliver a `{ snapId: { uid: emoji } }` map from the reactions listener. */
  function deliverReactions(bySnapId) {
    subscribeCircleReactions.mockImplementation((_circleId, cb) => {
      cb(bySnapId, null);
      return vi.fn();
    });
  }

  it('subscribes once for the whole circle, not once per snap', async () => {
    deliverSnaps([
      makeSnap({ id: 'snap-1' }),
      makeSnap({ id: 'snap-2' }),
      makeSnap({ id: 'snap-3' }),
    ]);

    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(3));

    expect(subscribeCircleReactions).toHaveBeenCalledTimes(1);
    expect(subscribeCircleReactions.mock.calls[0][0]).toBe('circle-1');
  });

  it("shows the partner's reaction on the tile", async () => {
    deliverSnaps([makeSnap({ id: 'snap-1' })]);
    deliverReactions({ 'snap-1': { partner: '❤️' } });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);

    expect(await screen.findByText('❤️')).toBeInTheDocument();
  });

  it('shows nothing on a tile nobody has reacted to', async () => {
    deliverSnaps([makeSnap({ id: 'snap-1' })]);
    deliverReactions({ 'snap-2': { partner: '❤️' } });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    await findTile();

    // The reaction belongs to a different snap, so this tile carries no badge.
    expect(screen.queryByText('❤️')).not.toBeInTheDocument();
  });

  it('badges only the tiles that have reactions', async () => {
    deliverSnaps([makeSnap({ id: 'snap-1' }), makeSnap({ id: 'snap-2' })]);
    deliverReactions({ 'snap-2': { partner: '🔥' } });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2));

    expect(screen.getAllByText('🔥')).toHaveLength(1);
  });

  it('renders every emoji when a snap carries more than one reaction', async () => {
    deliverSnaps([makeSnap({ id: 'snap-1' })]);
    deliverReactions({ 'snap-1': { me: '❤️', partner: '😂' } });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);

    expect(await screen.findByText('❤️')).toBeInTheDocument();
    expect(screen.getByText('😂')).toBeInTheDocument();
  });

  it('puts the reaction badge in the top-right corner, clear of the sender chip', async () => {
    deliverSnaps([makeSnap({ id: 'snap-1' })]);
    deliverReactions({ 'snap-1': { partner: '❤️' } });

    render(<SnapGallery circleId="circle-1" currentUid="me" />);

    const badge = (await screen.findByText('❤️')).parentElement;
    expect(badge).toHaveClass('top-1.5', 'right-1.5');
    expect(badge).not.toHaveClass('left-2');
  });

  it('tears the reactions listener down on unmount', async () => {
    const unsubscribe = vi.fn();
    deliverSnaps([makeSnap({ id: 'snap-1' })]);
    subscribeCircleReactions.mockImplementation((_circleId, cb) => {
      cb({}, null);
      return unsubscribe;
    });

    const { unmount } = render(<SnapGallery circleId="circle-1" currentUid="me" />);
    await findTile();

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('SnapGallery sender chip on the grid', () => {
  function renderSnaps(snaps, currentUid = 'me') {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb(snaps, null);
      return vi.fn();
    });
    render(<SnapGallery circleId="circle-1" currentUid={currentUid} />);
  }

  /** The decorative top-left chip of the tile at `index`. */
  async function chipOf(index) {
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(index));
    return screen.getAllByRole('button')[index].querySelector('span.top-1\\.5.left-1\\.5');
  }

  it('shows the first word of the sender name, as a hidden, truncated chip', async () => {
    renderSnaps([makeSnap({ senderName: '  Alice   Marie Smith ' })]);

    const chip = await chipOf(0);
    expect(chip).toHaveTextContent(/^Alice$/);
    expect(chip).toHaveAttribute('aria-hidden', 'true');
    expect(chip).toHaveClass('bg-black/55', 'border-white/15', 'text-xs', 'text-white', 'truncate');
    // Shown at every width: no breakpoint hides it.
    expect([...chip.classList].some((c) => /^(hidden|sm:hidden|sm:block)$/.test(c))).toBe(false);
  });

  it('says "You" on your own photos and "Partner" when the name is missing', async () => {
    renderSnaps([
      makeSnap({ id: 'mine', senderId: 'me', senderName: 'Monil Shah' }),
      makeSnap({ id: 'blank', senderId: 'p', senderName: '' }),
      makeSnap({ id: 'none', senderId: 'p', senderName: undefined }),
    ]);

    expect(await chipOf(0)).toHaveTextContent(/^You$/);
    expect(await chipOf(1)).toHaveTextContent(/^Partner$/);
    expect(await chipOf(2)).toHaveTextContent(/^Partner$/);
  });

  it('leaves the tile accessible name as the image alt', async () => {
    renderSnaps([makeSnap({ senderId: 'me' })]);

    expect(await screen.findByRole('button', { name: SNAP_ALT })).toBeInTheDocument();
  });
});

describe('tileSenderLabel', () => {
  it.each([
    [{ senderId: 'me', senderName: 'Monil' }, 'me', 'You'],
    [{ senderId: 'p', senderName: 'Anisha Rao' }, 'me', 'Anisha'],
    [{ senderId: 'p', senderName: '   ' }, 'me', 'Partner'],
    [{ senderId: 'p', senderName: null }, 'me', 'Partner'],
    [{ senderId: 'me', senderName: 'Monil' }, undefined, 'Monil'],
  ])('%j viewed by %s is %s', (snap, uid, label) => {
    expect(tileSenderLabel(snap, uid)).toBe(label);
  });
});

/**
 * Stepping between photos in the detail view, in grid order (newest first), so
 * "Next" moves to an older photo. Ends do not wrap.
 */
describe('SnapGallery previous / next in the detail view', () => {
  const SNAPS = [
    makeSnap({ id: 'snap-1', senderName: 'Alice', senderId: 'me' }),
    makeSnap({ id: 'snap-2', senderName: 'Bob' }),
    makeSnap({ id: 'snap-3', senderName: 'Cara' }),
  ];

  /** Delivers `SNAPS` and exposes the listener callback for later list updates. */
  function deliverLive(snaps = SNAPS) {
    const live = {};
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      live.push = cb;
      cb(snaps, null);
      return vi.fn();
    });
    return live;
  }

  async function openTile(name) {
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Photo from ${name}, `) }));
    return screen.findByRole('dialog');
  }

  function detailTitle(dialog) {
    return within(dialog).getByRole('heading', { level: 4 }).textContent;
  }

  /** Waits for the last full-image load to land, so no update settles after the test. */
  function settled(dialog) {
    return waitFor(() => expect(within(dialog).queryByText('Loading full quality')).not.toBeInTheDocument());
  }

  beforeEach(() => {
    loadFullImage.mockImplementation((id) => Promise.resolve(`data:image/jpeg;base64,FULL-${id}`));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Next and Previous step through the grid and load each full image', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    const dialog = await openTile('Bob');
    expect(loadFullImage).toHaveBeenLastCalledWith('snap-2');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next photo' }));
    expect(loadFullImage).toHaveBeenLastCalledWith('snap-3');
    expect(detailTitle(dialog)).toBe('Cara');
    await waitFor(() =>
      expect(within(dialog).getByAltText(/^Photo from Cara, /)).toHaveAttribute(
        'src',
        'data:image/jpeg;base64,FULL-snap-3'
      )
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous photo' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous photo' }));
    expect(loadFullImage).toHaveBeenLastCalledWith('snap-1');
    expect(detailTitle(dialog)).toBe('Alice');
    await settled(dialog);
  });

  it('hides Previous on the first photo and Next on the last', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Alice');

    expect(within(dialog).queryByRole('button', { name: 'Previous photo' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Next photo' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next photo' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next photo' }));

    expect(detailTitle(dialog)).toBe('Cara');
    expect(within(dialog).queryByRole('button', { name: 'Next photo' })).not.toBeInTheDocument();
    // Focus moves to the remaining control rather than falling to <body>.
    expect(within(dialog).getByRole('button', { name: 'Previous photo' })).toHaveFocus();
    await settled(dialog);
  });

  it('ArrowRight and ArrowLeft step, without wrapping at the ends', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Alice');

    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
    expect(detailTitle(dialog)).toBe('Alice');

    fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
    expect(detailTitle(dialog)).toBe('Bob');
    expect(loadFullImage).toHaveBeenLastCalledWith('snap-2');

    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
    expect(detailTitle(dialog)).toBe('Alice');

    // Escape still closes.
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a horizontal swipe on the photo steps; a short or vertical drag does not', async () => {
    // jsdom has no PointerEvent, so `fireEvent.pointer*` would drop the
    // coordinates and pointer fields. A MouseEvent subclass carries them.
    class TestPointerEvent extends MouseEvent {
      constructor(type, init = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.isPrimary = init.isPrimary ?? true;
        this.pointerType = init.pointerType ?? 'touch';
      }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Bob');
    const photo = within(dialog).getByAltText(/^Photo from Bob, /);

    const drag = (from, to) => {
      fireEvent.pointerDown(photo, { pointerId: 1, isPrimary: true, button: 0, clientX: from[0], clientY: from[1] });
      fireEvent.pointerUp(photo, { pointerId: 1, isPrimary: true, button: 0, clientX: to[0], clientY: to[1] });
    };

    drag([200, 200], [180, 200]);
    drag([200, 100], [140, 300]);
    expect(detailTitle(dialog)).toBe('Bob');

    drag([200, 200], [100, 210]);
    expect(detailTitle(dialog)).toBe('Cara');

    drag([100, 200], [220, 195]);
    expect(detailTitle(dialog)).toBe('Bob');

    // A swipe never reaches the backdrop's close path.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await settled(dialog);
  });

  it('resets the delete confirm when stepping', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" currentUid="me" />);
    const dialog = await openTile('Alice');

    fireEvent.click(within(dialog).getByText(/delete this photo/i));
    expect(within(dialog).getByText(/cannot be undone/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next photo' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous photo' }));

    expect(within(dialog).queryByText(/cannot be undone/i)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/delete this photo/i)).toBeInTheDocument();
    await settled(dialog);
  });

  it('follows the open photo by id when a new snap arrives', async () => {
    const live = deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Alice');
    expect(within(dialog).queryByRole('button', { name: 'Previous photo' })).not.toBeInTheDocument();

    act(() => live.push([makeSnap({ id: 'snap-0', senderName: 'Dev' }), ...SNAPS], null));

    expect(detailTitle(dialog)).toBe('Alice');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous photo' }));
    expect(detailTitle(dialog)).toBe('Dev');
    await settled(dialog);
  });

  it('renders both nav buttons as solid 44 px controls in a row below the photo', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Bob');
    const photo = within(dialog).getByAltText(/^Photo from Bob, /);
    const previous = within(dialog).getByRole('button', { name: 'Previous photo' });
    const next = within(dialog).getByRole('button', { name: 'Next photo' });

    // Off the photo: not inside the photo box, and in one row after it.
    const row = previous.parentElement;
    expect(row).toBe(next.parentElement);
    expect(row).toHaveClass('flex', 'items-center', 'justify-between');
    expect(photo.parentElement.contains(previous)).toBe(false);
    expect(photo.parentElement.nextElementSibling).toBe(row);
    expect(within(row).getByText('2 of 3')).toHaveClass('text-xs', 'text-ink-400');

    for (const button of [previous, next]) {
      expect(button).toHaveClass('bg-white/10', 'rounded-control', 'min-h-11', 'min-w-11');
      expect(button).not.toHaveClass('absolute', 'bg-black/60', 'invisible');
      // No class merging: one background, text colour, and radius each.
      const classes = [...button.classList];
      expect(classes.filter((c) => /^bg-/.test(c))).toEqual(['bg-white/10']);
      expect(classes.filter((c) => /^!?text-(?!xs|sm|base)/.test(c))).toEqual(['text-ink-100']);
      expect(classes.filter((c) => /^!?rounded/.test(c))).toEqual(['rounded-control']);
    }
    await settled(dialog);
  });

  it('keeps an end button in the row as an invisible, disabled placeholder', async () => {
    deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    const dialog = await openTile('Alice');

    expect(within(dialog).queryByRole('button', { name: 'Previous photo' })).not.toBeInTheDocument();
    const hidden = dialog.querySelector('button[aria-label="Previous photo"]');
    expect(hidden).toHaveClass('invisible');
    expect(hidden).toBeDisabled();
    expect(hidden).toHaveAttribute('aria-hidden', 'true');
    expect(within(dialog).getByText('1 of 3')).toBeInTheDocument();

    fireEvent.click(hidden);
    expect(detailTitle(dialog)).toBe('Alice');
    await settled(dialog);
  });

  it('closes when the open snap is deleted from the list', async () => {
    const live = deliverLive();
    render(<SnapGallery circleId="circle-1" />);
    await openTile('Bob');

    act(() => live.push(SNAPS.filter((snap) => snap.id !== 'snap-2'), null));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('SnapGallery open request (reaction notification tap)', () => {
  it("opens the requested snap's detail once the list has loaded", async () => {
    loadFullImage.mockResolvedValue('data:image/jpeg;base64,FULL');
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap({ id: 'snap-0' }), makeSnap()], null);
      return vi.fn();
    });

    render(<SnapGallery circleId="circle-1" openRequest={{ snapId: 'snap-1' }} />);

    await findDetailImage();
    expect(loadFullImage).toHaveBeenCalledWith('snap-1');
  });

  it('opens nothing when the snap is not in the list', async () => {
    subscribeSnapHistory.mockImplementation((_circleId, _limitN, cb) => {
      cb([makeSnap()], null);
      return vi.fn();
    });

    render(<SnapGallery circleId="circle-1" openRequest={{ snapId: 'gone' }} />);

    await findTile();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(loadFullImage).not.toHaveBeenCalled();
  });
});
