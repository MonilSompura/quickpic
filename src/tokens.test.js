import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import resolveConfig from 'tailwindcss/resolveConfig.js';
import tailwindConfig from '../tailwind.config.js';

/**
 * Design-token checks against `tailwind.config.js`.
 *
 * Token values are read from the config itself, so a palette edit that breaks
 * contrast fails here rather than on a device.
 */

const ink = tailwindConfig.theme.extend.colors.ink;
const white = '#FFFFFF';

/** `#RRGGBB` -> [r, g, b] in 0..255. */
function parseHex(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Expected #RRGGBB, got ${hex}`);
  return m.slice(1).map((h) => parseInt(h, 16));
}

/**
 * Source-over composite of `top` at `alpha` onto an opaque `base`, in sRGB
 * space and rounded to 8 bits per channel, the way the browser paints it.
 */
function composite(top, alpha, base) {
  return top.map((c, i) => Math.round(c * alpha + base[i] * (1 - alpha)));
}

/** WCAG 2.x relative luminance of an sRGB colour. */
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio, always >= 1. */
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The seven backgrounds the grey tokens sit on (design 6.3). Alpha surfaces
 * are composited over their real base: `.glass-panel` is ink-800 at 78 % over
 * the black page, and the `white/5` and `white/10` fills sit on a glass panel.
 */
const page = parseHex(ink[950]);
const glassPanel = composite(parseHex(ink[800]), 0.78, page);
const BACKGROUNDS = {
  'bg-ink-950': page,
  'bg-ink-900': parseHex(ink[900]),
  '.glass-panel over ink-950': glassPanel,
  'bg-ink-800': parseHex(ink[800]),
  'bg-white/5 over .glass-panel': composite(parseHex(white), 0.05, glassPanel),
  'bg-ink-700': parseHex(ink[700]),
  'bg-white/10 over .glass-panel': composite(parseHex(white), 0.1, glassPanel),
};

/** Minimum ratio per token: text tokens need 4.5:1, the non-text token 3:1. */
const TOKEN_MINIMUMS = { 300: 4.5, 400: 4.5, 500: 3 };

/** Every token/background pair in the declared usage matrix, plus 300 vs 400. */
const PAIRS = [
  ...Object.entries(TOKEN_MINIMUMS).flatMap(([token, min]) =>
    Object.entries(BACKGROUNDS).map(([bgName, bg]) => ({
      label: `ink-${token} on ${bgName}`,
      fg: parseHex(ink[token]),
      bg,
      min,
    })),
  ),
  {
    label: 'ink-300 vs ink-400',
    fg: parseHex(ink[300]),
    bg: parseHex(ink[400]),
    min: 1.5,
  },
];

describe('token contrast', () => {
  it('Feature: snapit-perf-ux-polish, Property 10: Every token text/background pair meets AA', () => {
    // Validates: Requirements 6.4, 6.8
    expect(PAIRS).toHaveLength(Object.keys(TOKEN_MINIMUMS).length * 7 + 1);
    fc.assert(
      fc.property(fc.constantFrom(...PAIRS), ({ label, fg, bg, min }) => {
        const ratio = contrast(fg, bg);
        expect(ratio, `${label}: ${ratio.toFixed(2)}:1 < ${min}:1`).toBeGreaterThanOrEqual(min);
      }),
      // The matrix is small and finite, so seed every pair as an explicit
      // example; random draws alone could skip one.
      { numRuns: 100, examples: PAIRS.map((pair) => [pair]) },
    );
  });
});

// `import.meta.url` is not a file URL under jsdom, so resolve from the vitest
// root (the project directory).
const SRC_DIR = resolve(process.cwd(), 'src');

/**
 * Every non-test source file under `src/`, as `{ path, text }`. Test files are
 * skipped so this file's own regex literals do not match themselves.
 */
function readSources() {
  return readdirSync(SRC_DIR, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(jsx?|tsx?|css|html)$/.test(d.name) && !/\.test\./.test(d.name))
    .map((d) => {
      const path = join(d.parentPath ?? d.path, d.name);
      return { path: relative(SRC_DIR, path), text: readFileSync(path, 'utf8') };
    });
}

/** Source files whose text matches `pattern`, for a readable failure message. */
function filesMatching(pattern) {
  return readSources()
    .filter(({ text }) => pattern.test(text))
    .map(({ path }) => path);
}

/** A Tailwind `fontSize` value (`'0.75rem'` or `['0.75rem', {...}]`) in px. */
function fontSizePx(value) {
  const size = Array.isArray(value) ? value[0] : value;
  const m = /^([\d.]+)(rem|px)$/.exec(size);
  if (!m) throw new Error(`Unexpected font size ${size}`);
  return m[2] === 'rem' ? Number(m[1]) * 16 : Number(m[1]);
}

describe('type scale', () => {
  // Validates: Requirements 6.1
  const { fontSize } = resolveConfig(tailwindConfig).theme;

  it('has 12 px as the smallest step', () => {
    const smallest = Math.min(...Object.values(fontSize).map(fontSizePx));
    expect(smallest).toBe(12);
    expect(fontSizePx(fontSize.xs)).toBe(12);
  });

  it('keeps the 4xl step', () => {
    expect(fontSize['4xl']).toBeDefined();
  });
});

describe('index.css colours', () => {
  // Validates: Requirements 6.7
  const css = readFileSync(join(SRC_DIR, 'index.css'), 'utf8');

  it('contains no hardcoded hex colours', () => {
    expect(css.match(/#[0-9a-f]{3,8}/gi)).toBeNull();
  });

  it('contains no rgb()/rgba() literals', () => {
    expect(css.match(/rgba?\(/g)).toBeNull();
  });
});

describe('source class scans', () => {
  it('finds the source files to scan', () => {
    const paths = readSources().map(({ path }) => path);
    expect(paths).toContain('index.css');
    expect(paths.some((p) => p.endsWith('.jsx'))).toBe(true);
    expect(paths.some((p) => /\.test\./.test(p))).toBe(false);
  });

  it('uses no text-[9px], text-[10px], or text-[11px]', () => {
    // Validates: Requirements 6.2
    expect(filesMatching(/text-\[(9|10|11)px\]/)).toEqual([]);
  });

  it('uses no placeholder-ink-500', () => {
    // Validates: Requirements 6.8. `text-ink-500` stays legal: icons take
    // their colour from it.
    expect(filesMatching(/placeholder-ink-500/)).toEqual([]);
  });
});
