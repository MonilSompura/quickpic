// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { gzipSync, constants } from 'node:zlib';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseInitialAssets,
  measure,
  exitCodeFor,
  formatReport,
  main,
  BUDGET_INITIAL,
  BUDGET_TOTAL,
} from './size-check.mjs';

const gzipLen = (buf) => gzipSync(buf, { level: constants.Z_BEST_COMPRESSION }).length;

const hash = fc.stringMatching(/^[A-Za-z0-9_-]{8}$/);
const stem = fc.constantFrom('index', 'vendor-react', 'vendor-firebase', 'SnapGallery', 'web', 'LoveComposer');
const ext = fc.constantFrom('js', 'css', 'svg', 'png', 'map');
const assetName = fc.tuple(stem, hash, ext).map(([s, h, e]) => `${s}-${h}.${e}`);
const prefix = fc.constantFrom('/assets/', './assets/', 'assets/', 'https://cdn.example.com/assets/');
const quote = fc.constantFrom('"', "'");

const attr = (q) => ([k, v]) => (v === null ? k : `${k}=${q}${v}${q}`);

/** Renders a tag with its attributes shuffled into the given order. */
const tagArb = (tagName, attrs, closing) =>
  fc
    .tuple(quote, fc.shuffledSubarray(attrs, { minLength: attrs.length, maxLength: attrs.length }))
    .map(([q, ordered]) => `<${tagName} ${ordered.map(attr(q)).join(' ')}>${closing}`);

const eagerTag = (form, href) => {
  if (form === 'script') {
    return tagArb('script', [['type', 'module'], ['crossorigin', null], ['src', href]], '</script>');
  }
  const extra = form === 'modulepreload' ? [['crossorigin', null]] : [];
  return tagArb('link', [['rel', form], ['href', href], ...extra], '');
};

const unrelatedTag = (rel, href) =>
  tagArb('link', [['rel', rel], ['href', href], ['type', 'image/svg+xml']], '');

const scenario = fc
  .uniqueArray(fc.tuple(assetName, fc.uint8Array({ maxLength: 512 })), {
    minLength: 1,
    maxLength: 10,
    selector: ([n]) => n,
  })
  .chain((files) =>
    fc.record({
      files: fc.constant(files),
      // Each file is eager (via one or more of the three forms), referenced only by an
      // unrelated <link>, or not referenced at all (lazy).
      roles: fc.array(
        fc.oneof(
          fc.record({
            kind: fc.constant('eager'),
            forms: fc.uniqueArray(fc.constantFrom('script', 'modulepreload', 'stylesheet'), {
              minLength: 1,
              maxLength: 3,
            }),
          }),
          fc.record({ kind: fc.constant('unrelated'), rel: fc.constantFrom('icon', 'preconnect') }),
          fc.record({ kind: fc.constant('lazy') }),
        ),
        { minLength: files.length, maxLength: files.length },
      ),
      prefixes: fc.array(prefix, { minLength: files.length * 3, maxLength: files.length * 3 }),
    }),
  )
  .chain(({ files, roles, prefixes }) => {
    const tagArbs = [];
    files.forEach(([name], i) => {
      const role = roles[i];
      if (role.kind === 'eager') {
        role.forms.forEach((f, j) => tagArbs.push(eagerTag(f, `${prefixes[i * 3 + j]}${name}`)));
      } else if (role.kind === 'unrelated') {
        tagArbs.push(unrelatedTag(role.rel, `${prefixes[i * 3]}${name}`));
      }
    });
    // Noise that must never count: inline script, a bare preconnect origin.
    tagArbs.push(fc.constant('<script>window.x = 1</script>'));
    tagArbs.push(fc.constant('<link rel="preconnect" href="https://firestore.googleapis.com">'));
    return fc.tuple(fc.constant({ files, roles }), fc.shuffledSubarray(tagArbs.map((_, i) => i), {
      minLength: tagArbs.length,
      maxLength: tagArbs.length,
    }), fc.tuple(...tagArbs));
  })
  .map(([{ files, roles }, order, tags]) => {
    const head = order.map((i) => tags[i]).join('\n    ');
    const html = `<!doctype html>\n<html>\n  <head>\n    ${head}\n  </head>\n  <body><div id="root"></div></body>\n</html>`;
    const expected = new Set(files.filter((_, i) => roles[i].kind === 'eager').map(([n]) => n));
    return { html, files: Object.fromEntries(files.map(([n, b]) => [n, Buffer.from(b)])), expected };
  });

describe('size-check', () => {
  // Feature: snapit-perf-ux-polish, Property 5: Size_Check classifies initial vs lazy exactly
  // **Validates: Requirements 1.2, 1.3, 1.5**
  it('Property 5: classifies initial vs lazy exactly', () => {
    fc.assert(
      fc.property(scenario, ({ html, files, expected }) => {
        const initialSet = parseInitialAssets(html);
        expect([...initialSet].sort()).toEqual([...expected].sort());

        const { rows, initialGzip, totalGzip } = measure(files, initialSet);
        const measured = Object.keys(files).filter((n) => /\.(js|css)$/.test(n));
        expect(rows.map((r) => r.name).sort()).toEqual(measured.sort());
        for (const r of rows) {
          expect(r.initial).toBe(expected.has(r.name));
          expect(r.raw).toBe(files[r.name].length);
          expect(r.gzip).toBe(gzipLen(files[r.name]));
        }
        const sum = (names) => names.reduce((n, name) => n + gzipLen(files[name]), 0);
        expect(initialGzip).toBe(sum(measured.filter((n) => expected.has(n))));
        expect(totalGzip).toBe(sum(measured));
      }),
      { numRuns: 200 },
    );
  });

  // Feature: snapit-perf-ux-polish, Property 6: Size_Check exit code matches the budgets
  // **Validates: Requirements 1.4**
  it('Property 6: exit code matches the budgets', () => {
    // Bias sizes toward each budget's boundary so at-budget and budget+1 are exercised.
    const sizeNear = (budget) =>
      fc.oneof(
        fc.constantFrom(0, budget - 1, budget, budget + 1),
        fc.integer({ min: budget - 64, max: budget + 64 }),
        fc.integer({ min: 0, max: budget * 4 }),
      );
    fc.assert(
      fc.property(sizeNear(BUDGET_INITIAL), sizeNear(BUDGET_TOTAL), (initialGzip, totalGzip) => {
        const overBudget = initialGzip > BUDGET_INITIAL || totalGzip > BUDGET_TOTAL;
        const code = exitCodeFor({ initialGzip, totalGzip });
        expect(code !== 0).toBe(overBudget);
      }),
      { numRuns: 500 },
    );
  });

  it('exit code at the exact budget boundaries', () => {
    expect(BUDGET_INITIAL).toBe(250 * 1024);
    expect(BUDGET_TOTAL).toBe(600 * 1024);
    expect(exitCodeFor({ initialGzip: BUDGET_INITIAL, totalGzip: BUDGET_TOTAL })).toBe(0);
    expect(exitCodeFor({ initialGzip: BUDGET_INITIAL + 1, totalGzip: BUDGET_TOTAL })).not.toBe(0);
    expect(exitCodeFor({ initialGzip: BUDGET_INITIAL, totalGzip: BUDGET_TOTAL + 1 })).not.toBe(0);
  });
});

// Mirrors the shape of a real `vite build` dist/index.html.
const VITE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SnapIt</title>
    <script type="module" crossorigin src="/assets/index-ITDFLMJh.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-react-Ds7D3P6J.js">
    <link rel="modulepreload" crossorigin href="/assets/vendor-firebase-8F1YonVs.js">
    <link rel="stylesheet" crossorigin href="/assets/index-CaSEE_G4.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const EAGER = ['index-ITDFLMJh.js', 'vendor-react-Ds7D3P6J.js', 'vendor-firebase-8F1YonVs.js', 'index-CaSEE_G4.css'];

describe('size-check unit', () => {
  // **Validates: Requirements 1.2, 1.5**
  it('parses the real Vite index.html shape', () => {
    expect([...parseInitialAssets(VITE_HTML)].sort()).toEqual([...EAGER].sort());
  });

  // **Validates: Requirements 1.2**
  it('formats a table with every row and both budget lines', () => {
    const files = {
      'index-ITDFLMJh.js': Buffer.from('a'.repeat(4096)),
      'SnapGallery-BPOlDHwa.js': Buffer.from('b'.repeat(2048)),
      'index-CaSEE_G4.css': Buffer.from('c'.repeat(1024)),
    };
    const result = measure(files, new Set(['index-ITDFLMJh.js', 'index-CaSEE_G4.css']));
    const lines = formatReport(result).split('\n');

    expect(lines[0]).toMatch(/^file\s+\|\s+raw \|\s+gzip \| initial$/);
    expect(lines[1]).toMatch(/^-+-\|--+-\|--+-\|-+$/);
    const rowLines = lines.slice(2, 5);
    // Initial rows first, lazy last.
    expect(rowLines[2]).toMatch(/^SnapGallery-BPOlDHwa\.js/);
    expect(rowLines[2]).not.toContain('✓');
    for (const l of rowLines.slice(0, 2)) expect(l).toContain('✓');
    expect(rowLines.find((l) => l.startsWith('index-ITDFLMJh.js'))).toContain('4.0 KB');
    // Every table line has the same column separator positions.
    const sepIdx = (l) => [...l.matchAll(/\|/g)].map((m) => m.index);
    for (const l of rowLines) expect(sepIdx(l)).toEqual(sepIdx(lines[0]));

    expect(lines[5]).toBe('');
    expect(lines[6]).toMatch(/^Initial route\s+[\d.]+ KB \/ 250\.0 KB {2}OK$/);
    expect(lines[7]).toMatch(/^Total\s+[\d.]+ KB \/ 600\.0 KB {2}OK$/);
  });

  it('marks a summary line OVER when the budget is exceeded', () => {
    const report = formatReport({ rows: [], initialGzip: BUDGET_INITIAL + 1, totalGzip: BUDGET_TOTAL });
    expect(report).toMatch(/Initial route.*OVER/);
    expect(report).toMatch(/Total.*OK/);
  });

  describe('main()', () => {
    let dir;
    const run = (argv = []) => {
      const out = [];
      const err = [];
      const code = main({ distDir: dir, argv, log: (m) => out.push(m), error: (m) => err.push(m) });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const writeDist = (html, names) => {
      writeFileSync(join(dir, 'index.html'), html);
      mkdirSync(join(dir, 'assets'), { recursive: true });
      for (const n of names) writeFileSync(join(dir, 'assets', n), `/* ${n} */`);
    };

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'size-check-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    // **Validates: Requirements 1.4**
    it('returns 2 when dist/ is missing', () => {
      dir = join(dir, 'dist');
      const { code, err } = run();
      expect(code).toBe(2);
      expect(err).toMatch(/index\.html not found/);
    });

    // **Validates: Requirements 1.4**
    it('returns 2 when an eager file is missing from assets/', () => {
      writeDist(VITE_HTML, EAGER.filter((n) => n !== 'vendor-react-Ds7D3P6J.js'));
      const { code, err } = run();
      expect(code).toBe(2);
      expect(err).toContain('vendor-react-Ds7D3P6J.js');
    });

    // **Validates: Requirements 1.2, 1.4**
    it('returns 0 and prints the table for a small consistent build', () => {
      writeDist(VITE_HTML, [...EAGER, 'SnapGallery-BPOlDHwa.js']);
      const { code, out, err } = run();
      expect(code).toBe(0);
      expect(err).toBe('');
      expect(out).toContain('SnapGallery-BPOlDHwa.js');
      expect(out).toMatch(/Initial route.*OK/);
    });

    it('prints JSON with --json', () => {
      writeDist(VITE_HTML, EAGER);
      const { code, out } = run(['--json']);
      expect(code).toBe(0);
      const parsed = JSON.parse(out);
      expect(parsed.rows.map((r) => r.name).sort()).toEqual([...EAGER].sort());
      expect(parsed.rows.every((r) => r.initial)).toBe(true);
    });
  });
});
