import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'espree';
import App from './App';
import { Button, IconButton, Sheet, ToastRegion } from './components/ui';
import { CONTROL_SIZES } from './components/ui/sizes';
import { keyboardInset } from './hooks/useVisualViewportInset';

/**
 * Control sizing and responsive layout (Requirement 12). Covered elsewhere and
 * not repeated here: per-size min heights and glyphs (`controlSizes.test.jsx`),
 * and the `Modal` sheet/center backdrops including `.safe-x` and the absent
 * `items-end` on `placement="center"` (`Modal.test.jsx`).
 */

vi.mock('./utils/onIdle', () => ({ onIdle: () => () => {} }));
vi.mock('./lazyImports', () => {
  const never = () => new Promise(() => {});
  return {
    importAuthModal: never,
    importSurpriseOverlay: never,
    importProfileMenuPanel: never,
  };
});
vi.mock('./utils/widgetCache', () => ({
  getNotificationStatus: () => Promise.resolve(null),
  openNotificationSettings: () => Promise.resolve(),
}));
vi.mock('./utils/firebaseService', () => ({
  signOutUser: vi.fn(),
  REACTION_EMOJIS: [],
  // The real `SnapGallery` below stays in its loading state.
  subscribeSnapHistory: vi.fn(() => () => {}),
  subscribeCircleReactions: vi.fn(() => () => {}),
  loadFullImage: vi.fn(),
  deleteSnap: vi.fn(),
}));

const AUTH = vi.hoisted(() => ({
  user: { uid: 'u1', name: 'Me', email: 'me@example.com', avatar: '' },
  loading: false,
}));
const CIRCLE_STATE = vi.hoisted(() => ({
  circle: { id: 'c1', name: 'Us', inviteCode: 'ABC123' },
  partnerUid: 'p1',
  loading: false,
  needsCircle: false,
}));
const SNAP_STATE = vi.hoisted(() => ({ snap: null, error: null, fromServer: false, fromCache: false }));
const REACTION_STATE = vi.hoisted(() => ({
  reactions: {},
  myReaction: null,
  partnerReactions: [],
  react: () => {},
  pending: false,
}));
const SURPRISE_STATE = vi.hoisted(() => ({
  surprise: null,
  dismissSurprise: () => {},
}));
const TOAST_STATE = vi.hoisted(() => ({ toast: null, showToast: () => {} }));

vi.mock('./hooks/useAuth', () => ({ useAuth: () => AUTH }));
vi.mock('./hooks/useCircle', () => ({ useCircle: () => CIRCLE_STATE }));
vi.mock('./hooks/useLatestSnap', () => ({ useLatestSnap: () => SNAP_STATE }));
vi.mock('./hooks/useSnapReactions', () => ({ useSnapReactions: () => REACTION_STATE }));
vi.mock('./hooks/useSurprise', () => ({ useSurprise: () => SURPRISE_STATE }));
vi.mock('./hooks/useWidgetSync', () => ({ useWidgetSync: () => {} }));
vi.mock('./hooks/useToast', () => ({ useToast: () => TOAST_STATE }));
vi.mock('./components/CameraSnap', () => ({ default: () => <section aria-label="Camera screen" /> }));
vi.mock('./components/HomeScreenWidget', () => ({ default: () => null }));
vi.mock('./components/SnapGallery', () => ({ default: () => null }));
vi.mock('./components/CircleManager', () => ({ default: () => null }));
vi.mock('./components/LoveComposer', () => ({ default: () => null }));

// Closing a dialog calls history.back(); jsdom delivers the popstate on a later task.
async function settleHistory() {
  await act(() => new Promise((r) => setTimeout(r, 30)));
}

afterEach(() => cleanup());

describe('Control sizes', () => {
  /** **Validates: Requirements 12.1** */
  it('Button and IconButton default to the md size classes', () => {
    render(
      <>
        <Button>Go</Button>
        <IconButton aria-label="Like" icon={<span />} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Go' })).toHaveClass(...CONTROL_SIZES.md.button.split(' '));
    expect(screen.getByRole('button', { name: 'Like' })).toHaveClass(...CONTROL_SIZES.md.square.split(' '));
  });

  /** **Validates: Requirements 12.1** */
  it.each(['sm', 'lg'])('Button size="%s" takes its row of classes', (size) => {
    render(<Button size={size}>Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' })).toHaveClass(...CONTROL_SIZES[size].button.split(' '));
  });

  /** **Validates: Requirements 12.6** */
  it('fullWidth="mobile" is full width below sm and content-sized from sm', () => {
    render(<Button fullWidth="mobile">Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' })).toHaveClass('w-full', 'sm:w-auto');
  });
});

describe('Gallery grid', () => {
  /** **Validates: Requirements 12.9** */
  it('shows 3 columns, 4 from sm, 5 from lg', async () => {
    const { default: SnapGallery } = await vi.importActual('./components/SnapGallery');
    const { container } = render(<SnapGallery circleId="c1" circleName="Us" currentUid="u1" />);
    const grid = container.querySelector('.grid');
    expect(grid).toHaveClass('grid-cols-3', 'sm:grid-cols-4', 'lg:grid-cols-5');
  });
});

describe('keyboardInset', () => {
  /** **Validates: Requirements 12.14** */
  it.each([
    [{ innerHeight: 800, vvHeight: 800, vvOffsetTop: 0 }, 0], // no keyboard
    [{ innerHeight: 800, vvHeight: 500, vvOffsetTop: 0 }, 300], // keyboard over a non-resizing view
    [{ innerHeight: 800, vvHeight: 500, vvOffsetTop: 40 }, 260], // visual viewport scrolled down
    [{ innerHeight: 800, vvHeight: 499.6, vvOffsetTop: 0 }, 300], // rounded
    [{ innerHeight: 600, vvHeight: 650, vvOffsetTop: 0 }, 0], // never negative
  ])('%o -> %i', (m, expected) => {
    expect(keyboardInset(m)).toBe(expected);
  });
});

describe('Safe-area side insets', () => {
  beforeEach(() => {
    vi.spyOn(history, 'back').mockImplementation(() => {});
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(() => vi.restoreAllMocks());

  /** **Validates: Requirements 12.15** */
  it('header, main and the bottom nav list carry .safe-x', async () => {
    render(<App />);
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {});
    }
    expect(screen.getByRole('banner')).toHaveClass('safe-x');
    expect(screen.getByRole('main')).toHaveClass('safe-x');
    expect(screen.getByRole('navigation', { name: 'Primary' }).querySelector('ul')).toHaveClass('safe-x');
  });

  /**
   * The design centres the toast and caps its width by both side insets rather
   * than padding it with `.safe-x`: a padded fixed pill would only grow wider.
   *
   * **Validates: Requirements 12.15**
   */
  it('toast region is capped by the left and right insets', () => {
    render(<ToastRegion message="Saved" />);
    expect(screen.getByRole('status')).toHaveClass(
      'left-1/2',
      '-translate-x-1/2',
      'max-w-[calc(100%-2rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]',
    );
  });
});

describe('Bottom sheet', () => {
  afterEach(async () => {
    cleanup();
    await settleHistory();
  });

  /** **Validates: Requirements 12.15** */
  it('bottom Sheet panel carries .safe-x', () => {
    render(
      <Sheet open onClose={() => {}} label="Options">
        <button type="button">First</button>
      </Sheet>,
    );
    expect(screen.getByRole('dialog').firstChild).toHaveClass('safe-x', '[--safe-x-base:1rem]');
  });
});

describe('Latest view', () => {
  /** **Validates: Requirements 12.16, 12.17** */
  it('renders the reaction bar after the photo box and pins the caption at bottom-3', async () => {
    const { default: HomeScreenWidget } = await vi.importActual('./components/HomeScreenWidget');
    const snap = {
      id: 's1',
      imageUrl: 'data:image/png;base64,AAAA',
      senderName: 'Alex',
      caption: 'Hello',
      filterStyle: 'none',
      createdAt: new Date().toISOString(),
    };
    render(<HomeScreenWidget snap={snap} size="large" reactionBar={<div data-testid="bar" />} />);
    const box = screen.getByRole('img').closest('.overflow-hidden');
    const bar = screen.getByTestId('bar');
    expect(box.contains(bar)).toBe(false);
    expect(box.nextElementSibling).toBe(bar);
    const pill = screen.getByText('Hello').parentElement;
    expect(pill).toHaveClass('absolute', 'bottom-3');
    expect(pill).not.toHaveClass('bottom-12');
    expect(pill).not.toHaveClass('bottom-14');
  });
});

// ---------------------------------------------------------------------------
// vh scan
// ---------------------------------------------------------------------------

const ROOT = process.cwd();
const SRC_DIR = resolve(ROOT, 'src');

/** Removes the given `[start, end)` ranges from `text`. */
function cut(text, ranges) {
  let out = '';
  let at = 0;
  for (const [start, end] of ranges) {
    out += text.slice(at, start);
    at = end;
  }
  return out + text.slice(at);
}

/**
 * Source with comments removed. JS/JSX is parsed, so `//` inside strings and
 * URLs, apostrophes in JSX text, and `{/* *\/}` comments are handled exactly.
 */
function stripComments(text, path) {
  if (/\.jsx?$/.test(path)) {
    const ast = parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
      comment: true,
      range: true,
    });
    return cut(text, ast.comments.map((c) => c.range));
  }
  if (/\.css$/.test(path)) return text.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\.html$/.test(path)) return text.replace(/<!--[\s\S]*?-->/g, '');
  return text;
}

/** Non-test sources under `src/` plus `index.html`, comments stripped. */
function strippedSources() {
  const files = readdirSync(SRC_DIR, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(jsx?|css)$/.test(d.name) && !/\.test\./.test(d.name))
    .map((d) => join(d.parentPath ?? d.path, d.name))
    .filter((p) => !relative(SRC_DIR, p).startsWith(`test${'/'}`));
  files.push(resolve(ROOT, 'index.html'));
  return files.map((p) => ({ path: relative(ROOT, p), text: stripComments(readFileSync(p, 'utf8'), p) }));
}

describe('No vh units (Requirement 12.15)', () => {
  it('stripComments keeps code and strings and drops every comment form', () => {
    const src = [
      "const url = 'https://example.com/a'; // 100vh line",
      '/* h-screen block */',
      'const el = <p className="min-h-dvh">Don\'t {/* min-h-screen */} it\'s {"//x"}</p>;',
    ].join('\n');
    const out = stripComments(src, 'x.jsx');
    expect(out).toContain("'https://example.com/a'");
    expect(out).toContain('"//x"');
    expect(out).toContain('min-h-dvh');
    expect(out).not.toMatch(/100vh|h-screen/);
    expect(stripComments('<!-- 100vh --><b class="x">', 'x.html')).toBe('<b class="x">');
  });

  /** **Validates: Requirements 12.15** */
  it.each([
    ['100vh', /100vh/],
    ['\\d+vh', /\d+vh\b/],
    ['h-screen', /\bh-screen\b/],
    ['min-h-screen', /min-h-screen/],
  ])('no %s outside comments', (_label, pattern) => {
    const sources = strippedSources();
    expect(sources.map((s) => s.path)).toEqual(expect.arrayContaining(['index.html', join('src', 'App.jsx')]));
    const hits = sources
      .filter(({ text }) => pattern.test(text))
      .map(({ path }) => path);
    expect(hits).toEqual([]);
  });
});
