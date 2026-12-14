// @ts-check
/**
 * Screenshot of the in-page countdown (UX 7) written to design/screens/ux/. Runs only with
 * SHUTTLE_SCREENS=1.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, extFrame, mountUi, test } from './page-harness.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'ux');

test.skip(!process.env['SHUTTLE_SCREENS'], 'set SHUTTLE_SCREENS=1 to write the screenshots');

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`countdown in the page (${scheme})`, async ({ h, page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto(`${h.origin}/bucket.html`);
    await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
    const countdown = await extFrame(page, 'countdown');
    await expect(countdown.getByRole('checkbox', { name: 'Skip the countdown next time' })).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `countdown-page-${scheme}.png`) });
  });
}
