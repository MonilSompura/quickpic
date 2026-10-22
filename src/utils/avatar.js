/**
 * Local, deterministic avatar generation.
 *
 * Avatars were previously fetched from `https://api.dicebear.com/7.x/avataaars/svg?seed=<uid>`,
 * which had three problems for an app whose whole premise is private sharing:
 *
 *  1. **It leaked an identifier.** The seed was the user's Firebase uid, so every
 *     avatar render sent that uid to a third-party service in a URL.
 *  2. **It broke offline.** No network, no avatar — a broken image in the header
 *     and on every gallery tile, on a device that otherwise works fine from cache.
 *  3. **It was a per-render network request** on a surface that renders constantly.
 *
 * This module generates the avatar locally instead: a GitHub-style symmetric
 * identicon rendered as an inline SVG data URL. Same seed always yields the same
 * avatar, so identity stays stable across devices and sessions without anything
 * leaving the device.
 *
 * Everything here is pure and total — any input produces a valid data URL.
 */

/** Grid is 5 wide; only 3 columns are computed and mirrored for symmetry. */
const GRID_SIZE = 5;
const MIRROR_COLUMNS = 3;

/** Viewport size of the generated SVG, in user units. */
const VIEWBOX = 100;

/**
 * FNV-1a (32-bit). Small, fast, and well-distributed for short strings — good
 * enough to scatter seeds across hues and cell patterns.
 *
 * @param {string} seed
 * @returns {number} an unsigned 32-bit hash
 */
function hashSeed(seed) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Creates a deterministic bit source from a 32-bit seed, using an xorshift32
 * generator. Used to decide which identicon cells are filled.
 *
 * @param {number} seed
 * @returns {() => number} yields an unsigned 32-bit value per call
 */
function makeRandom(seed) {
  // xorshift32 is degenerate at 0, so nudge a zero seed off the fixed point.
  let state = seed === 0 ? 0x9e3779b9 : seed;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
}

/**
 * Builds the foreground/background colour pair for a seed.
 *
 * Saturation and lightness are fixed so every generated avatar reads clearly
 * against the app's dark surfaces; only the hue varies. The background is the
 * same hue heavily darkened, which keeps the pair harmonious for any hue.
 *
 * @param {number} hash
 * @returns {{ foreground: string, background: string }}
 */
function colorsFor(hash) {
  const hue = hash % 360;
  return {
    foreground: `hsl(${hue} 68% 62%)`,
    background: `hsl(${hue} 42% 16%)`,
  };
}

/**
 * Computes the filled cells of the identicon grid.
 *
 * Only the left `MIRROR_COLUMNS` columns are decided; the remainder mirror them,
 * which is what makes an identicon look deliberate rather than like noise.
 *
 * @param {number} hash
 * @returns {boolean[][]} `grid[row][col]`, `GRID_SIZE` x `GRID_SIZE`
 */
function buildGrid(hash) {
  const next = makeRandom(hash);
  const grid = [];

  for (let row = 0; row < GRID_SIZE; row += 1) {
    const cells = new Array(GRID_SIZE).fill(false);
    for (let col = 0; col < MIRROR_COLUMNS; col += 1) {
      // Bias slightly toward filled (~55%) so avatars are not mostly empty.
      const filled = next() % 100 < 55;
      cells[col] = filled;
      cells[GRID_SIZE - 1 - col] = filled;
    }
    grid.push(cells);
  }

  return grid;
}

/**
 * Generates a deterministic avatar for a seed as an inline SVG data URL.
 *
 * Total: a null, undefined, empty, or non-string seed falls back to a fixed
 * placeholder seed rather than throwing, so a caller never has to guard.
 *
 * @param {unknown} seed any stable identifier (a uid, or a user-chosen seed)
 * @returns {string} a `data:image/svg+xml,...` URL, safe to use as an `<img src>`
 */
export function avatarDataUrl(seed) {
  const safeSeed =
    typeof seed === 'string' && seed.trim() !== '' ? seed.trim() : 'snapit-default';

  const hash = hashSeed(safeSeed);
  const { foreground, background } = colorsFor(hash);
  const grid = buildGrid(hash);
  const cell = VIEWBOX / GRID_SIZE;

  const rects = [];
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      if (grid[row][col]) {
        rects.push(
          `<rect x="${col * cell}" y="${row * cell}" width="${cell}" height="${cell}"/>`
        );
      }
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEWBOX} ${VIEWBOX}">` +
    `<rect width="${VIEWBOX}" height="${VIEWBOX}" fill="${background}"/>` +
    `<g fill="${foreground}">${rects.join('')}</g>` +
    `</svg>`;

  // encodeURIComponent (not base64) keeps the URL readable and avoids needing
  // btoa, which is not available in every runtime this module is imported from.
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * A fresh, random seed for the sign-up avatar picker.
 *
 * @returns {string}
 */
export function randomAvatarSeed() {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}
