// @ts-check
/**
 * Screenshots of the popup with the microphone and camera notice (UX 7), light and dark, written
 * to design/screens/ux/. Runs only with SHUTTLE_SCREENS=1.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_SEED, expect, openPage, test } from './popup-support.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'design', 'screens', 'ux');

test.skip(!process.env['SHUTTLE_SCREENS'], 'set SHUTTLE_SCREENS=1 to write the screenshots');

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`popup with the allow notice (${scheme})`, async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, 'src/popup/popup.html', {
      size: { width: 360, height: 560 }, scheme, reducedMotion: true, seed: SERVER_SEED, stub: { mic: 'prompt', camera: 'prompt' },
    });
    await expect(page.getByRole('switch', { name: 'Capture steps' })).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `popup-allow-notice-${scheme}.png`) });
  });

  test(`popup with the blocked notice (${scheme})`, async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, 'src/popup/popup.html', {
      size: { width: 360, height: 560 }, scheme, reducedMotion: true, seed: SERVER_SEED, stub: { mic: 'denied', camera: 'denied' },
    });
    await expect(page.getByRole('switch', { name: 'Capture steps' })).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `popup-blocked-notice-${scheme}.png`) });
  });
}
