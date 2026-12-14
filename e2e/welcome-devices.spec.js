// @ts-check
/**
 * Welcome (screens.md 11, S-01 AC1-AC3). The fake media flags answer Chrome's prompt, so "Allow"
 * ends with a live meter; a second browser without them shows the blocked help.
 */

import { expect, openPage, test } from './popup-support.js';

const WELCOME = 'src/welcome/welcome.html';

test('the page: headline, lead, three steps and the shortcut', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, WELCOME, { stub: { mic: 'prompt', camera: 'prompt' } });
  await expect(page.getByRole('heading', { level: 1, name: 'Record. Trim. Send.' })).toBeVisible();
  await expect(page.getByText('Record your screen, then send a link with a transcript and a step-by-step guide that people and AI can follow.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Allow your microphone and camera' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pin Shuttle to the toolbar' })).toBeVisible();
  await expect(page.getByText('Click the puzzle piece, then the pin next to Shuttle.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Set up your server (optional)' })).toBeVisible();
  await expect(page.getByText('Needed for links and transcripts. Without it, you can still record and save files.')).toBeVisible();
  await expect(page.getByText('Try it: click the Shuttle icon, then Record.')).toBeVisible();
  await expect(page.locator('.wel-try .n-kbd')).toHaveText(['Alt', 'Shift', 'R']);
  await expect(page.getByRole('link', { name: 'Set up' })).toHaveAttribute('href', '../setup/setup.html');
});

test('S-01 AC2: Allow shows "Allowed", a camera preview and a meter that moves within 1 s', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, WELCOME, { stub: { mic: 'prompt', camera: 'prompt' } });
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('Allowed', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Camera preview')).toBeVisible();
  const meter = page.getByRole('meter', { name: 'Microphone level' });
  const seen = new Set();
  const until = Date.now() + 1000;
  while (Date.now() < until || seen.size < 2) {
    seen.add(await meter.getAttribute('aria-valuenow'));
    await page.waitForTimeout(60);
    if (Date.now() > until + 3000) break;
  }
  expect(seen.size).toBeGreaterThan(1);
  await expect(page.locator('[data-live="polite"]')).toHaveText('Microphone and camera allowed');
});

test('when access was already granted the page opens on the result', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, WELCOME, { stub: { mic: 'granted', camera: 'granted' } });
  await expect(page.getByText('Allowed', { exact: true })).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Microphone level' })).toBeVisible();
});

test('#devices puts focus on Allow', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, `${WELCOME}#devices`, { stub: { mic: 'prompt', camera: 'prompt' } });
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeFocused();
});

test('#blocked shows the three fix steps', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, `${WELCOME}#blocked`, { stub: { mic: 'prompt', camera: 'prompt' } });
  const help = page.locator('#blocked');
  await expect(help).toContainText('Chrome blocked the microphone for Shuttle.');
  await expect(help.getByRole('listitem')).toHaveText([
    'Click the lock or tune icon left of the address.',
    'Set Microphone and Camera to Allow.',
    'Come back and click Allow again.',
  ]);
});

test.describe('Chrome says no', () => {
  test.use({ extraBrowserArgs: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'] });

  test('S-01 AC3: blocked: the notice with the steps', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, WELCOME, { stub: { mic: 'prompt', camera: 'prompt' } });
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.locator('#blocked')).toContainText('Chrome blocked the microphone for Shuttle.');
    await expect(page.locator('#blocked').getByRole('listitem')).toHaveCount(3);
    await expect(page.getByText('Allowed', { exact: true })).toBeHidden();
  });
});
