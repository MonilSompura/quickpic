import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import fc from 'fast-check';
import App from './App';

/**
 * Feature: snapit-perf-ux-polish, Property 13: Camera does not re-render on
 * reaction or toast changes.
 *
 * `CameraFrame` is stubbed with a counter. It is not memoized and renders on
 * every `CameraSnap` render, so its count is the `CameraSnap` render count.
 *
 * The reaction and toast mocks keep identities stable for unchanged values, as
 * the real hooks do, so a changed count can only come from App or CameraSnap.
 *
 * **Validates: Requirements 5.1, 5.2, 5.4**
 */

const ctl = vi.hoisted(() => ({
  frameRenders: 0,
  setReactionState: null,
  setToast: null,
}));

vi.mock('./components/camera/CameraFrame', () => ({
  default: function CameraFrameStub() {
    ctl.frameRenders += 1;
    return <div data-testid="camera-frame" />;
  },
}));

// Nothing idle-scheduled runs, so no prefetch settles mid-property.
vi.mock('./utils/onIdle', () => ({ onIdle: () => () => {} }));
vi.mock('./lazyImports', () => {
  const never = () => new Promise(() => {});
  return {
    importAuthModal: never,
    importSurpriseOverlay: never,
    importProfileMenuPanel: never,
  };
});
vi.mock('./utils/firebaseService', () => ({
  signOutUser: vi.fn(),
  publishSnap: vi.fn(),
  REACTION_EMOJIS: [],
}));

const USER = vi.hoisted(() => ({ uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' }));
const AUTH = vi.hoisted(() => ({ user: USER, loading: false }));
const CIRCLE_STATE = vi.hoisted(() => ({
  circle: { id: 'c1', name: 'Us' },
  partnerUid: 'p1',
  loading: false,
  needsCircle: false,
}));
const SNAP_STATE = vi.hoisted(() => ({
  snap: { id: 's1', imageUrl: 'data:,', senderUid: 'p1' },
  error: null,
  fromServer: true,
  fromCache: false,
}));
const SURPRISE_STATE = vi.hoisted(() => ({
  surprise: null,
  dismissSurprise: () => {},
}));

vi.mock('./hooks/useAuth', () => ({ useAuth: () => AUTH }));
vi.mock('./hooks/useCircle', () => ({ useCircle: () => CIRCLE_STATE }));
vi.mock('./hooks/useLatestSnap', () => ({ useLatestSnap: () => SNAP_STATE }));
vi.mock('./hooks/useSurprise', () => ({ useSurprise: () => SURPRISE_STATE }));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));

vi.mock('./hooks/useSnapReactions', async () => {
  const { useState } = await import('react');
  const react = () => {};
  const initial = { reactions: {}, myReaction: null, partnerReactions: [], pending: false };
  return {
    useSnapReactions: () => {
      const [state, setState] = useState(initial);
      ctl.setReactionState = setState;
      return { ...state, react };
    },
  };
});

vi.mock('./hooks/useToast', async () => {
  const { useState } = await import('react');
  const showToast = (message) => ctl.setToast(message);
  return {
    useToast: () => {
      const [toast, setToast] = useState(null);
      ctl.setToast = setToast;
      return { toast, showToast };
    },
  };
});

const EMOJIS = ['❤️', '😂', '😮', '😢', '🔥'];

/** A reaction-state change: a new reaction map, with derived fields. */
const reactionEvent = fc
  .record({
    mine: fc.option(fc.constantFrom(...EMOJIS), { nil: null }),
    partner: fc.array(fc.constantFrom(...EMOJIS), { maxLength: 3 }),
    pending: fc.boolean(),
  })
  .map((r) => ({ kind: 'reaction', ...r }));

/** A toast change: show a message, or clear it. */
const toastEvent = fc
  .option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null })
  .map((message) => ({ kind: 'toast', message }));

function apply(event) {
  if (event.kind === 'reaction') {
    const reactions = {};
    if (event.mine) reactions.u1 = event.mine;
    event.partner.forEach((emoji, i) => {
      reactions[`p${i}`] = emoji;
    });
    ctl.setReactionState({
      reactions,
      myReaction: event.mine,
      partnerReactions: event.partner,
      pending: event.pending,
    });
  } else {
    ctl.setToast(event.message);
  }
}

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {});
  }
}

beforeEach(() => {
  // Resolve the camera so its status settles at 'ready' before counting.
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [] }),
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('Property 13: Camera does not re-render on reaction or toast changes', () => {
  it('keeps the CameraSnap render count unchanged across reaction and toast changes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(reactionEvent, toastEvent), { minLength: 1, maxLength: 12 }),
        async (events) => {
          ctl.frameRenders = 0;
          const { getByTestId, unmount } = render(<App />);
          await settle();
          getByTestId('camera-frame');
          const before = ctl.frameRenders;

          for (const event of events) {
            act(() => apply(event));
          }
          await settle();

          const after = ctl.frameRenders;
          unmount();
          expect(after).toBe(before);
        }
      ),
      { numRuns: 100 }
    );
  });
});
