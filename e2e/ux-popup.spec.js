// @ts-check
/**
 * UX item 7, popup: with the "allow microphone and camera" notice showing, the Capture steps
 * switch is in view without scrolling at the popup's tallest size (560 px).
 */

import { SERVER_SEED, expect, openPage, test } from './popup-support.js';

const POPUP = 'src/popup/popup.html';
const TALLEST = { width: 360, height: 560 };

/**
 * @param {import('@playwright/test').Page} page
 */
async function expectStepsSwitchInView(page) {
  const sw = page.getByRole('switch', { name: 'Capture steps' });
  await expect(sw).toBeVisible();
  const box = await sw.boundingBox();
  const area = await page.locator('.pop-scroll').boundingBox();
  if (!box || !area) throw new Error('no box');
  // Inside the part that scrolls, not cut off at its bottom edge, and above the Record button.
  expect(box.y).toBeGreaterThanOrEqual(area.y);
  expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(TALLEST.height);
  // The popup does not need to scroll at all for the switch to show.
  expect(await page.locator('.pop-scroll').evaluate((el) => el.scrollTop)).toBe(0);
}

test.describe('Capture steps stays in view (UX 7)', () => {
  test('with the allow microphone and camera notice', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { size: TALLEST, seed: SERVER_SEED, stub: { mic: 'prompt', camera: 'prompt' } });
    await expect(page.getByText('Let Shuttle use your microphone and camera. Chrome will ask once.')).toBeVisible();
    await expectStepsSwitchInView(page);
  });

  test('with the microphone blocked notice', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { size: TALLEST, seed: SERVER_SEED, stub: { mic: 'denied', camera: 'denied' } });
    await expect(page.getByText('The microphone is blocked for Shuttle.')).toBeVisible();
    await expectStepsSwitchInView(page);
  });

  test('with the notice, for Screen or window (a longer hint)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, {
      size: TALLEST,
      seed: { ...SERVER_SEED, settings: { version: 1, source: 'screen' } },
      stub: { mic: 'prompt', camera: 'prompt' },
    });
    await expect(page.getByText('Let Shuttle use your microphone and camera. Chrome will ask once.')).toBeVisible();
    await expectStepsSwitchInView(page);
  });
});
