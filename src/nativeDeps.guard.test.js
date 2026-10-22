import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * MainActivity.java owns Android back handling through an OnBackPressedCallback.
 * `@capacitor/app` registers its own back handler, and the two would compete.
 *
 * package.json is resolved from the vitest root because `import.meta.url` is
 * not a file URL under jsdom.
 */
const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));

const MESSAGE =
  '`@capacitor/app` adds a back handler that competes with the OnBackPressedCallback in MainActivity.java (13.2); remove that callback first or do not add the plugin.';

describe('native dependency guard', () => {
  it.each(['dependencies', 'devDependencies'])('%s does not include @capacitor/app', (field) => {
    expect(Object.keys(pkg[field] ?? {}), MESSAGE).not.toContain('@capacitor/app');
  });
});
