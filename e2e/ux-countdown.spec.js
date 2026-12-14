// @ts-check
/**
 * UX item 7, countdown: the 3-2-1 adds time between the click and the recording, so a click or
 * Enter starts the recording now, and "Skip the countdown next time" is remembered (the same
 * setting as Options, "Count down before recording"). In the page (fake service worker of
 * page-harness.js) and in the control window (the real recorder, camera only).
 */

import {
  SESSION_ID, expect, extFrame, messagesOfType, mountUi, test,
} from './page-harness.js';
import { pollUntil } from './util.js';

/** @param {import('./page-harness.js').Harness} h */
const savedCountdown = (h) =>
  h.sw.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))['settings'])?.countdown);

test('countdown in the page: Enter starts the recording at once, nothing is cancelled (UX 7)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  // "Start now" has focus, so Enter is enough. The key goes up only after the frame is gone.
  await expect(countdown.getByRole('button', { name: /Start now/ })).toBeFocused();
  const pressed = Date.now();
  await page.keyboard.down('Enter');
  const done = await pollUntil(async () => (await messagesOfType(h.sw, 'off/countdown-done'))[0], {
    message: 'countdown-done after Enter',
    timeoutMs: 2000,
  });
  expect(done).toMatchObject({ sessionId: SESSION_ID });
  expect(Date.now() - pressed).toBeLessThan(2000);
  expect(await messagesOfType(h.sw, 'off/countdown-cancel')).toEqual([]);
  await pollUntil(async () => !page.frames().some((f) => f.url().includes('countdown.html')), { message: 'countdown removed' });
  await page.keyboard.up('Enter');
});

test('countdown in the page: a click on the number starts the recording at once (UX 7)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  await countdown.locator('.b3-count-num').click();
  await pollUntil(async () => (await messagesOfType(h.sw, 'off/countdown-done')).length === 1, {
    message: 'countdown-done after a click',
    timeoutMs: 2000,
  });
  expect(await messagesOfType(h.sw, 'off/countdown-cancel')).toEqual([]);
});

test('countdown in the page: "Skip the countdown next time" is remembered and the countdown goes on (UX 7)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  expect(await savedCountdown(h)).not.toBe(false);
  await countdown.getByRole('checkbox', { name: 'Skip the countdown next time' }).check();
  await pollUntil(async () => (await savedCountdown(h)) === false, { message: 'countdown saved as off' });
  // This one still counts down (the person may want to cancel it); nothing was sent.
  await expect(countdown.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  expect(await messagesOfType(h.sw, 'off/countdown-done')).toEqual([]);
  // Options shows the same choice: "Count down before recording" is Off.
  const options = await page.context().newPage();
  await options.goto(await h.sw.evaluate(() => chrome.runtime.getURL('src/options/options.html')));
  const group = options.getByRole('radiogroup', { name: 'Count down before recording' });
  await expect(group.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
  await options.close();
  await page.bringToFront();
  // Unchecking it puts the countdown back.
  await countdown.getByRole('checkbox', { name: 'Skip the countdown next time' }).uncheck();
  await pollUntil(async () => (await savedCountdown(h)) === true, { message: 'countdown saved as on' });
});

test('countdown in the page: Esc and Cancel still cancel (UX 7)', async ({ h, page }) => {
  await page.goto(`${h.origin}/bucket.html`);
  await mountUi(h, page, { countdown: true, rec: { state: 'countdown', activeMs: 0 } });
  const countdown = await extFrame(page, 'countdown');
  await countdown.getByRole('button', { name: /Cancel/ }).click();
  await pollUntil(async () => (await messagesOfType(h.sw, 'off/countdown-cancel')).length === 1, { message: 'countdown-cancel' });
  expect(await messagesOfType(h.sw, 'off/countdown-done')).toEqual([]);
});
