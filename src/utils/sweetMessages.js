/**
 * Sweet Messages
 *
 * A built-in pool of short lines that join the automatic surprise rotation, so
 * every app open has something warm to show even before the couple has written,
 * saved or photographed anything.
 *
 * Two categories: CUTE (affection, just because) and MOTIVATIONAL (encouragement
 * for the day). The category drives the badge the overlay shows above the line.
 *
 * WHERE THE LINES LIVE. The text is in `sweetMessageLines/<category>.js`, one
 * default-exported array per category, and is reached only through a dynamic
 * `import()` in `loadSweetMessages`. That keeps the pool out of the initial route:
 * this module (the categories and the id scheme) is all that ships eagerly.
 *
 * RULES FOR EDITING THE LINE FILES. Each line is written as if from a loving
 * partner, is at most 120 characters, and uses emoji sparingly. No religious
 * content and nothing about weight or appearance. Nothing may claim a specific
 * shared memory, place or date. A line's id is its category and 1-based position
 * (`cute-01`, `motivational-123`), and ids are the repeat-avoidance and hide-list
 * identity, so only ever append: never reorder, insert or remove.
 */

/** The two kinds of line, each framed differently by the overlay. */
export const SWEET_CATEGORIES = Object.freeze({
  CUTE: 'cute',
  MOTIVATIONAL: 'motivational',
});

/** The shape every built-in id has: category, dash, a 2–4 digit index. */
export const BUILTIN_ID_PATTERN = /^(cute|motivational)-\d{2,4}$/;

/**
 * The id of the line at `index` (0-based) in `category`.
 *
 * @param {string} category
 * @param {number} index
 * @returns {string}
 */
export function builtinId(category, index) {
  return `${category}-${String(index + 1).padStart(2, '0')}`;
}

/**
 * Builds frozen entries with stable, category-prefixed ids. Non-string or blank
 * lines are skipped but still consume their index, so a bad line never shifts
 * the ids of the lines after it.
 *
 * @param {ReadonlyArray<unknown>} lines
 * @param {string} category
 * @returns {Array<{ id: string, category: string, text: string }>}
 */
export function tagSweetLines(lines, category) {
  if (!Array.isArray(lines)) {
    return [];
  }
  const entries = [];
  lines.forEach((text, index) => {
    if (typeof text === 'string' && text.trim() !== '') {
      entries.push(Object.freeze({ id: builtinId(category, index), category, text }));
    }
  });
  return entries;
}

/** The line-file loaders. A test seam: `__setSweetLineLoaders` swaps them. */
const DEFAULT_LOADERS = Object.freeze({
  [SWEET_CATEGORIES.CUTE]: () => import('./sweetMessageLines/cute.js'),
  [SWEET_CATEGORIES.MOTIVATIONAL]: () => import('./sweetMessageLines/motivational.js'),
});

let loaders = DEFAULT_LOADERS;
let pending = null;

/**
 * Every built-in line, cute first then motivational, as frozen tagged entries.
 *
 * The promise is cached, so the line files are fetched and tagged once per
 * session. A rejected load is not cached: the next call tries again.
 *
 * @returns {Promise<ReadonlyArray<{ id: string, category: string, text: string }>>}
 */
export function loadSweetMessages() {
  if (!pending) {
    pending = Promise.all([
      loaders[SWEET_CATEGORIES.CUTE](),
      loaders[SWEET_CATEGORIES.MOTIVATIONAL](),
    ]).then(
      ([cute, motivational]) =>
        Object.freeze([
          ...tagSweetLines(cute?.default, SWEET_CATEGORIES.CUTE),
          ...tagSweetLines(motivational?.default, SWEET_CATEGORIES.MOTIVATIONAL),
        ]),
      (error) => {
        pending = null;
        throw error;
      }
    );
  }
  return pending;
}

/**
 * Test-only: replaces the line-file loaders (or restores the real ones when
 * called with nothing) and drops the cached promise.
 *
 * @param {Record<string, () => Promise<{ default: string[] }>>} [next]
 */
export function __setSweetLineLoaders(next) {
  loaders = next || DEFAULT_LOADERS;
  pending = null;
}
