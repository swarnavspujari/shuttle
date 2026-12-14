// @ts-check
/**
 * The control window for screen and camera-only recording (docs/product/screens.md 3; contracts
 * 3.5, 4.1). The test copy has a stand-in for Chrome's screen picker that cancels (see
 * page-harness.js).
 */

import { expect, messagesOfType, test } from './page-harness.js';
import { pollUntil } from './util.js';

/** @typedef {import('./page-harness.js').Harness} Harness */

/** @param {Harness} h */
async function recorderUrl(h) {
  return h.sw.evaluate(() => chrome.runtime.getURL('src/recorder/recorder.html'));
}

/** @param {Harness} h */
async function settings(h) {
  return /** @type {Promise<any>} */ (
    h.sw.evaluate(async () => (await chrome.storage.local.get('settings'))['settings'] ?? null)
  );
}

test('screen: picker cancelled shows "Nothing was shared." with Choose again (screens.md 3.1)', async ({
  h,
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 420 });
  await page.goto(`${await recorderUrl(h)}?source=screen&e2e-picker=cancel`);
  await expect(page.getByText('Nothing was shared.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose again' })).toBeFocused();
  await expect(page).toHaveTitle('Shuttle – Ready to record');
  await expect(page.getByRole('heading', { name: 'Where your camera goes' })).toBeVisible();
  expect(await messagesOfType(h.sw, 'sw/rec-start')).toEqual([]);
});

test('screen: the corner and size choice saves at once; arrows move inside the group', async ({
  h,
  page,
}) => {
  await page.goto(`${await recorderUrl(h)}?source=screen&e2e-picker=cancel`);
  const corner = page.getByRole('radiogroup', { name: 'Corner' });
  await expect(corner.getByRole('radio', { name: 'Bottom left' })).toHaveAttribute('aria-checked', 'true');
  await corner.getByRole('radio', { name: 'Bottom left' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(corner.getByRole('radio', { name: 'Bottom right' })).toBeFocused();
  await page.getByRole('radiogroup', { name: 'Size' }).getByRole('radio', { name: 'Large' }).click();
  const saved = await pollUntil(
    async () => {
      const s = await settings(h);
      return s?.screenBubble?.size === 'L' ? s : null;
    },
    { message: 'saved layout' },
  );
  expect(saved.screenBubble).toEqual({ corner: 'bottom-right', size: 'L' });
});

// Screen sharing with the real recorder (picker, countdown, controls, live layout, stop) is in
// e2e/record-screen.spec.js: the control window is the recorder in screen mode.

// Camera only with the real recorder: e2e/record-screen.spec.js.
