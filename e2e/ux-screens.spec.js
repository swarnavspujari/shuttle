// @ts-check
/**
 * Screenshots of the screens changed by the UX fixes (items 5 to 7), light and dark, written to
 * design/screens/ux/. Runs only with SHUTTLE_SCREENS=1 (it writes into the repository).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import {
  REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene, prepareBuild, seedLibrary, seedVideo, stepsFor, testVideoId, videoRecord,
} from './review-support.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'ux');

test.skip(!process.env['SHUTTLE_SCREENS'], 'set SHUTTLE_SCREENS=1 to write the screenshots');
test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1280, height: 800 } });

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`link sheet (${scheme})`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    await installFakeBackground(serviceWorker);
    const { page } = await openReviewScene(context, extensionId, { server: true, steps: true });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForSelector('.rv-has-frames');
    await page.getByRole('button', { name: 'Link settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Link settings' });
    await sheet.getByRole('switch', { name: 'Require a password' }).check();
    await expect(sheet.getByRole('textbox', { name: 'Password' })).toBeVisible({ timeout: 15_000 });
    await sheet.getByRole('radio', { name: '7 days' }).click();
    await expect(sheet.getByText(/^Stops working on/)).toBeVisible();
    await page.screenshot({ path: path.join(OUT, `link-sheet-${scheme}.png`) });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.getByRole('button', { name: 'Link settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Link settings' })).toBeVisible();
    await page.screenshot({ path: path.join(OUT, `link-sheet-phone-${scheme}.png`) });
  });

  test(`steps tab and enlarged picture (${scheme})`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    await installFakeBackground(serviceWorker);
    const { page } = await openReviewScene(context, extensionId, { server: true, steps: true });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForSelector('.rv-has-frames');
    await page.getByRole('tab', { name: /Steps/ }).click();
    await page.locator('body').click({ position: { x: 5, y: 790 } });
    await page.screenshot({ path: path.join(OUT, `steps-tab-${scheme}.png`) });
    await page.getByRole('button', { name: 'Enlarge the screenshot for step 2' }).click();
    await expect(page.getByRole('dialog', { name: 'Step 2' })).toBeVisible();
    await page.screenshot({ path: path.join(OUT, `steps-lightbox-${scheme}.png`) });
  });

  test(`library with a steps-only card and the card menu (${scheme})`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    await installFakeBackground(serviceWorker);
    await prepareBuild();
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
    await seedLibrary(page);
    const c = videoRecord({ id: testVideoId(31), kind: 'steps', source: null, title: 'Steps on dash.cloudflare.com 13 Dec', createdAt: Date.now() - 2 * 3600_000, durationMs: 0, mimeType: null, finalEditsVersion: -1 });
    const steps = stepsFor(c.id, 1000).slice(0, 4);
    const colors = ['#f97316', '#2563eb', '#16a34a', '#9333ea'];
    await seedVideo(page, { video: c, steps, shots: steps.map((st, i) => ({ file: `steps/${st['shotFile']}`, label: String(st['instruction']), color: colors[i] ?? '#000000' })) });
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await page.getByRole('button', { name: 'More actions for Steps on dash.cloudflare.com 13 Dec' }).click();
    await expect(page.getByRole('menuitem', { name: 'Copy for AI' })).toBeVisible();
    await page.screenshot({ path: path.join(OUT, `library-menu-${scheme}.png`) });
  });
}
