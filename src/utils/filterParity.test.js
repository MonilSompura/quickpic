// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VALID_FILTER_STYLES } from './snapModel';

/**
 * The widget applies each photo filter natively (SnapFilters.java) while the app
 * applies it with the `.filter-*` CSS rules. This keeps the two tables identical.
 */

const CSS_PATH = fileURLToPath(new URL('../index.css', import.meta.url));
const JAVA_PATH = fileURLToPath(
  new URL('../../android/app/src/main/java/com/snapit/widget/SnapFilters.java', import.meta.url)
);

/** `{ warm: [['sepia', 0.3], ...], ... }` from the `.filter-*` rules. */
function cssTable() {
  const css = readFileSync(CSS_PATH, 'utf8');
  const table = {};
  for (const [, style, value] of css.matchAll(/\.filter-([a-z]+)\s*\{\s*filter:\s*([^;]+);/g)) {
    table[style] =
      value.trim() === 'none'
        ? []
        : [...value.matchAll(/([a-z-]+)\(\s*(-?[\d.]+)(deg)?\s*\)/g)].map(([, fn, amount]) => [
            fn,
            Number(amount),
          ]);
  }
  return table;
}

/** The same shape from `SnapFilters.TABLE`. */
function javaTable() {
  const java = readFileSync(JAVA_PATH, 'utf8');
  const table = { normal: [] };
  for (const [, constant, body] of java.matchAll(/table\.put\((\w+), new Step\[\] \{([^}]*)\}\);/g)) {
    table[constant.toLowerCase()] = [
      ...body.matchAll(/new Step\(Function\.(\w+), (-?[\d.]+)f\)/g),
    ].map(([, fn, amount]) => [fn.toLowerCase().replace('_', '-'), Number(amount)]);
  }
  return table;
}

describe('photo filter parity between CSS and the native widget', () => {
  it('defines exactly the styles in VALID_FILTER_STYLES on both sides', () => {
    expect(Object.keys(cssTable()).sort()).toEqual([...VALID_FILTER_STYLES].sort());
    expect(Object.keys(javaTable()).sort()).toEqual([...VALID_FILTER_STYLES].sort());
  });

  it('uses the same functions, order and amounts on both sides', () => {
    const css = cssTable();
    expect(css.warm.length).toBeGreaterThan(0);
    expect(javaTable()).toEqual(css);
  });
});
