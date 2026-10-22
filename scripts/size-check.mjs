// Gzip bundle budget check for the Vite build in `dist/`.
//
// Usage: npm run build && npm run size [-- --json]
// Exit codes: 0 within budget, 1 over budget, 2 build output missing or inconsistent.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gzipSync, constants } from 'node:zlib';

export const BUDGET_INITIAL = 250 * 1024;
export const BUDGET_TOTAL = 600 * 1024;

/** Pure: asset basenames index.html loads eagerly. */
export function parseInitialAssets(html) {
  const refs = new Set();
  const tagRe = /<(script|link)\b[^>]*>/gi;
  for (const [tag, name] of html.matchAll(tagRe)) {
    const attr = (k) => (tag.match(new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`, 'i')) || [])[1];
    if (name.toLowerCase() === 'script' && attr('src')) refs.add(basename(attr('src')));
    if (name.toLowerCase() === 'link') {
      const rel = (attr('rel') || '').toLowerCase();
      if ((rel === 'modulepreload' || rel === 'stylesheet') && attr('href')) refs.add(basename(attr('href')));
    }
  }
  return refs;
}

/** Pure: rows + totals from { name -> Buffer } and the initial set. */
export function measure(files, initialSet) {
  const rows = Object.entries(files)
    .filter(([n]) => /\.(js|css)$/.test(n))
    .map(([name, buf]) => ({
      name,
      raw: buf.length,
      gzip: gzipSync(buf, { level: constants.Z_BEST_COMPRESSION }).length,
      initial: initialSet.has(name),
    }))
    .sort((a, b) => Number(b.initial) - Number(a.initial) || b.gzip - a.gzip);
  const sum = (rs) => rs.reduce((n, r) => n + r.gzip, 0);
  return { rows, initialGzip: sum(rows.filter((r) => r.initial)), totalGzip: sum(rows) };
}

/** Pure: exit code. */
export const exitCodeFor = ({ initialGzip, totalGzip }) =>
  initialGzip > BUDGET_INITIAL || totalGzip > BUDGET_TOTAL ? 1 : 0;

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/** Pure: the per-file table and the two budget summary lines. */
export function formatReport({ rows, initialGzip, totalGzip }) {
  const header = ['file', 'raw', 'gzip', 'initial'];
  const body = rows.map((r) => [r.name, kb(r.raw), kb(r.gzip), r.initial ? '✓' : '']);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells) =>
    cells.map((c, i) => (i === 0 || i === 3 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join(' | ').trimEnd();
  const summary = (label, size, budget) =>
    `${label.padEnd(15)}${kb(size).padStart(10)} / ${kb(budget)}  ${size > budget ? 'OVER' : 'OK'}`;
  return [
    line(header),
    widths.map((w) => '-'.repeat(w)).join('-|-'),
    ...body.map(line),
    '',
    summary('Initial route', initialGzip, BUDGET_INITIAL),
    summary('Total', totalGzip, BUDGET_TOTAL),
  ].join('\n');
}

/**
 * Reads `distDir`, prints the report, and returns the exit code.
 * Takes its inputs as parameters so tests can drive it against a temp directory.
 */
export function main({ distDir = 'dist', argv = [], log = console.log, error = console.error } = {}) {
  const indexPath = join(distDir, 'index.html');
  if (!existsSync(indexPath)) {
    error(`size-check: ${indexPath} not found; run \`npm run build\` first.`);
    return 2;
  }
  const assetsDir = join(distDir, 'assets');
  const names = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  const initialSet = parseInitialAssets(readFileSync(indexPath, 'utf8'));
  const missing = [...initialSet].filter((n) => !names.includes(n));
  if (missing.length > 0) {
    error(`size-check: index.html references files not in ${assetsDir}: ${missing.join(', ')}`);
    return 2;
  }
  const files = Object.fromEntries(names.map((n) => [n, readFileSync(join(assetsDir, n))]));
  const result = measure(files, initialSet);
  const { initialGzip, totalGzip, rows } = result;
  log(argv.includes('--json') ? JSON.stringify({ initialGzip, totalGzip, rows }, null, 2) : formatReport(result));
  return exitCodeFor(result);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === decodeURIComponent(new URL(import.meta.url).pathname)) {
  process.exit(main({ argv: process.argv.slice(2) }));
}
