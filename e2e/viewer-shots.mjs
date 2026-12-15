// @ts-check
/**
 * Screenshots of the viewer page with the Shuttle player, for design review: the password gate in
 * dark and light, the player in light, dark and at phone width, the speed menu and captions on,
 * and a keyboard focus ring. Starts the server's test host and a plain Chromium, so it needs
 * nothing else.
 *
 *   node e2e/viewer-shots.mjs [out-dir]     (default design/screens/ux/)
 */

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { browserChoice } from './fixtures.js';
import { publishVideo, recordWebm, startServer } from './viewer-support.js';

const out = process.argv[2] || fileURLToPath(new URL('../design/screens/ux/', import.meta.url));
await mkdir(out, { recursive: true });

const browser = await chromium.launch({ ...browserChoice(), headless: true });
const server = await startServer();
try {
  const webm = await recordWebm(browser, 8);
  const open = await publishVideo(server, { webm, durationMs: 8000 });
  const locked = await publishVideo(server, { webm, durationMs: 8000, password: 'k7m2-x9qp-4tfa' });

  /** @param {import('@playwright/test').Page} page @param {string} name */
  const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png` });

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await desktop.newPage();

  // Password gate, dark and light.
  for (const scheme of /** @type {const} */ (['dark', 'light'])) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(locked.link);
    await page.locator('#gate-password').waitFor();
    await shot(page, `viewer-gate-${scheme}`);
  }

  // The player, paused at the start and playing, light and dark.
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(open.link);
    await page.locator('[data-bar]').waitFor();
    await page.locator('video').evaluate((v) => /** @type {HTMLVideoElement} */ (v).readyState >= 2 || new Promise((r) => v.addEventListener('loadeddata', r, { once: true })));
    await shot(page, `viewer-${scheme}-start`);
    await page.locator('video').evaluate((v) => {
      /** @type {HTMLVideoElement} */ (v).currentTime = 3;
    });
    await page.getByRole('button', { name: 'Play video' }).click();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Pause', exact: true }).hover();
    await page.getByRole('button', { name: 'Captions' }).click();
    await page.waitForTimeout(400);
    await shot(page, `viewer-${scheme}-playing`);
  }

  // The seek bar focused from the keyboard.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(open.link);
  await page.locator('[data-bar]').waitFor();
  await page.getByRole('slider', { name: 'Seek' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  await shot(page, 'viewer-light-seek-focus');
  await page.getByRole('combobox', { name: 'Speed' }).focus();
  await shot(page, 'viewer-light-speed-focus');
  await page.getByRole('tab', { name: /Steps/ }).click();
  await page.waitForTimeout(800); // the icons load when the panel first shows
  await shot(page, 'viewer-light-steps');

  // Phone width.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const p = await phone.newPage();
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.goto(open.link);
    await p.locator('[data-bar]').waitFor();
    await p.waitForTimeout(600);
    await shot(p, `viewer-phone-${scheme}`);
  }
  await p.emulateMedia({ colorScheme: 'light' });
  await p.goto(open.link);
  await p.getByRole('tab', { name: /Steps/ }).tap();
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${out}/viewer-phone-light-steps.png` });
  await p.goto(locked.link);
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.locator('#gate-password').waitFor();
  await shot(p, 'viewer-gate-phone-dark');
  console.log(`Screenshots in ${out}`);
} finally {
  await browser.close();
  await server.stop();
}
