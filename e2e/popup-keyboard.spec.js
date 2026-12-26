// @ts-check
/**
 * Keyboard order, arrow keys and the accessibility tree of the popup (screens.md 1.1, S-18).
 */

import { SERVER_SEED, expect, openPage, test } from './popup-support.js';

const POPUP = 'src/popup/popup.html';

/** @param {import('@playwright/test').Page} page */
async function activeName(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return '';
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    const label = /** @type {HTMLInputElement} */ (el).labels?.[0]?.textContent;
    return label || (el.textContent ?? '').trim().replace(/\s+/g, ' ');
  });
}

test('focus order follows the spec: header, hint, source, camera, mic, steps, Record, steps only, footer', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP);
  await expect(page.getByRole('button', { name: 'Record this tab' })).toBeFocused();
  await page.getByRole('button', { name: 'Library' }).focus();
  const order = [await activeName(page)];
  for (let i = 0; i < 11; i++) {
    await page.keyboard.press('Tab');
    order.push(await activeName(page));
  }
  expect(order).toEqual([
    'Library',
    'Settings',
    'Dismiss hint', // the one-time Steps + narration hint
    'This tab', // the source group is one tab stop
    'Choose camera',
    'Camera',
    'Choose microphone',
    'Microphone',
    'Capture steps',
    'Record this tab',
    'Capture steps only',
    'Set up your server',
  ]);
});

test('arrow keys move through the source group, Space and Enter work on buttons', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  await page.getByRole('radio', { name: 'This tab' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Screen or window' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Screen or window' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Camera only' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'This tab' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'Camera only' })).toHaveAttribute('aria-checked', 'true');
});

test('with "This tab" disabled the arrows skip it', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { stub: { tab: { url: 'chrome://extensions/' } } });
  await page.getByRole('radio', { name: 'Screen or window' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'Camera only' })).toHaveAttribute('aria-checked', 'true');
});

test('Space toggles a switch and Enter on Record starts (the whole flow with the keyboard only)', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, settings: { version: 1, allSitesAsked: true } } });
  await page.getByRole('switch', { name: 'Capture steps' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('switch', { name: 'Capture steps' })).toBeChecked();
  await page.getByRole('button', { name: 'Record this tab' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).__b4.sent.length)).toBeGreaterThan(0);
});

test('the one-time ask is reachable and answerable with the keyboard', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  await page.getByRole('button', { name: 'Record this tab' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Allow and record' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Record without it' })).toBeFocused();
});

test('screen reader: on open the polite region says nothing; the ask announces its question', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  await expect(page.getByRole('button', { name: 'Record this tab' })).toBeFocused();
  await expect(page.locator('[data-live="polite"]')).toHaveText('');
  await page.getByRole('button', { name: 'Record this tab' }).click();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Shuttle asks one question before recording');
});

test('accessibility tree of the ready state', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP, { seed: SERVER_SEED });
  await expect(page.getByRole('button', { name: 'Record this tab' })).toBeVisible();
  await expect(page.locator('body')).toMatchAriaSnapshot(`
    - banner:
      - text: Shuttle
      - radiogroup "What to capture":
        - radio "Video" [checked]
        - radio "Steps only"
      - button "Library"
      - button "Settings"
    - main:
      - text: "Steps + narration use about a tenth of the storage of a video"
      - button "Dismiss hint"
      - radiogroup "What to record":
        - radio "This tab" [checked]
        - radio "Screen or window"
        - radio "Camera only"
      - img "Preview of this tab"
      - combobox "Choose camera"
      - switch "Camera" [checked]
      - combobox "Choose microphone"
      - meter "Microphone level"
      - switch "Microphone" [checked]
      - switch "Capture steps"
      - button "Record this tab"
      - button "Capture steps only"
    - contentinfo:
      - radiogroup "Where it goes":
        - radio "Send to my server" [checked]
        - radio "Keep on this computer"
      - paragraph: Links go to shuttle.acme.workers.dev
  `);
});

test('every icon button has a name that is also its tooltip', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, POPUP);
  for (const name of ['Library', 'Settings']) {
    const button = page.getByRole('button', { name });
    await expect(button).toHaveAttribute('title', name);
  }
});
