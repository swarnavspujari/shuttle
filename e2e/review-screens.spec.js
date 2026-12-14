// @ts-check
/**
 * Screenshots of every review and library state in light and dark, for design review, written
 * to design/screens/b5/. Runs only with SHUTTLE_SCREENS=1 (it writes into the repository).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, installFakeBackground, openReviewScene, prepareBuild, seedLibrary } from './review-support.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'b5');

test.skip(!process.env['SHUTTLE_SCREENS'], 'set SHUTTLE_SCREENS=1 to write the screenshots');
test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`review screens (${scheme})`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    await installFakeBackground(serviceWorker);
    const { page } = await openReviewScene(context, extensionId, { server: true, steps: true });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForSelector('.rv-has-frames');
    const shot = (/** @type {string} */ name) => page.screenshot({ path: path.join(OUT, `${name}-${scheme}.png`) });

    // Transcript tab, playing position in the middle, a search.
    await page.getByRole('slider', { name: 'Playhead' }).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('searchbox', { name: 'Search transcript' }).fill('bucket');
    await page.locator('body').click({ position: { x: 5, y: 890 } });
    await shot('review-transcript');

    // Trim in progress: start trimmed, one part cut, a second selection open.
    await page.getByRole('searchbox', { name: 'Search transcript' }).fill('');
    await page.getByRole('slider', { name: 'Start of video' }).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.getByRole('slider', { name: 'End of video' }).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    // A cut at about 3.4-4.4 s with I and O.
    const playhead = page.getByRole('slider', { name: 'Playhead' });
    await playhead.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('o');
    await page.keyboard.press('x');
    // A second selection open at about 1.5-2.4 s.
    await playhead.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: 'Cut a part' }).click();
    await page.getByRole('slider', { name: 'Cut ends' }).focus();
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.getByRole('slider', { name: 'Cut starts' }).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await shot('review-trim');
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Steps tab with step 2 open.
    await page.getByRole('tab', { name: /Steps/ }).click();
    await page.getByRole('button', { name: /^Step 2: / }).click();
    await page.locator('body').click({ position: { x: 5, y: 890 } });
    await shot('review-steps');

    // Hide areas dialog.
    await page.getByRole('button', { name: 'Hide more' }).click();
    const dialog = page.getByRole('dialog', { name: 'Hide part of the screenshot' });
    await dialog.getByRole('button', { name: 'Add area' }).click();
    await shot('review-hide-areas');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // Link settings sheet with a password.
    await page.getByRole('button', { name: 'Link settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Link settings' });
    await sheet.getByRole('switch', { name: 'Require a password' }).check();
    await expect(sheet.getByRole('textbox', { name: 'Password' })).toBeVisible({ timeout: 15_000 });
    await sheet.getByRole('radio', { name: '7 days' }).click();
    await expect(sheet.getByText(/^Stops working on/)).toBeVisible();
    await shot('review-link-sheet');
    await page.keyboard.press('Escape');

    // Save file menu.
    await page.getByRole('button', { name: 'Save file' }).click();
    await shot('review-save-menu');
    await page.keyboard.press('Escape');
  });

  test(`library and other screens (${scheme})`, async ({ context, extensionId }) => {
    await prepareBuild();
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
    await page.waitForSelector('html[data-ready]');
    await page.screenshot({ path: path.join(OUT, `library-empty-${scheme}.png`) });
    await seedLibrary(page);
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await page.screenshot({ path: path.join(OUT, `library-${scheme}.png`) });

    await page.goto(`chrome-extension://${extensionId}/src/review/review.html?id=v_missingAAAAAAAAAAAAAAAA`);
    await page.waitForSelector('.n-empty');
    await page.screenshot({ path: path.join(OUT, `review-not-found-${scheme}.png`) });
  });

  test(`review without a server, steps-only (${scheme})`, async ({ context, extensionId, serviceWorker }) => {
    await installFakeBackground(serviceWorker);
    const { page } = await openReviewScene(context, extensionId, { transcript: false });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForSelector('.rv-has-frames');
    await page.screenshot({ path: path.join(OUT, `review-no-server-${scheme}.png`) });
    const steps = await openReviewScene(context, extensionId, {
      steps: true,
      transcript: false,
      video: { id: 'v_stepsOnlyAAAAAAAAAAAAA', kind: 'steps', source: null, title: 'Steps on dash.cloudflare.com 13 Dec', durationMs: 0, finalEditsVersion: -1 },
    });
    await steps.page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await steps.page.waitForSelector('.rv-bigshot img');
    await steps.page.screenshot({ path: path.join(OUT, `review-steps-only-${scheme}.png`) });
  });
}
