// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The app is called QuickPic wherever a user can see the name. Identifiers that
 * updates and stored data depend on keep their original `snapit` values.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, 'utf8');

describe('QuickPic branding', () => {
  it('names the Capacitor app QuickPic and keeps the app id', () => {
    for (const path of ['capacitor.config.json', 'android/app/src/main/assets/capacitor.config.json']) {
      const config = JSON.parse(read(path));
      expect(config.appName).toBe('QuickPic');
      expect(config.appId).toBe('com.snapit.widget');
    }
  });

  it('names the Android app QuickPic and keeps the package name', () => {
    const strings = read('android/app/src/main/res/values/strings.xml');
    const value = (name) => new RegExp(`<string name="${name}">([^<]*)</string>`).exec(strings)?.[1];
    expect(value('app_name')).toBe('QuickPic');
    expect(value('title_activity_main')).toBe('QuickPic');
    expect(value('snap_notification_body_fallback')).toBe('Tap to open QuickPic');
    expect(value('package_name')).toBe('com.snapit.widget');
    const visible = strings
      .split('\n')
      .filter((line) => line.includes('<string') && !/name="(package_name|custom_url_scheme)"/.test(line));
    for (const line of visible) {
      expect(line).not.toMatch(/snap\s?it/i);
    }
    expect(read('android/app/build.gradle')).toMatch(/applicationId\s+"com\.snapit\.widget"/);
  });

  it('titles the web page QuickPic', () => {
    const html = read('index.html');
    expect(html).toContain('<title>QuickPic - Private Live Photo Widget</title>');
    expect(html).toMatch(/name="description"\s+content="QuickPic — /);
    expect(html).not.toMatch(/snap\s?it/i);
  });

  it('uses QuickPic in the service worker fallback text', () => {
    const worker = read('public/firebase-messaging-sw.js');
    expect(worker).toContain("'Tap to open QuickPic'");
    expect(worker).not.toMatch(/'Tap to open SnapIt'/);
  });
});
