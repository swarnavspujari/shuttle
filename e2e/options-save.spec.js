// @ts-check
/**
 * Options (screens.md 10): every control saves at once and the polite region says "Saved"; the
 * all-pages switch requests and removes `<all_urls>` (contracts 3.6).
 */

import { SERVER_SEED, expect, openPage, test } from './popup-support.js';

const OPTIONS = 'src/options/options.html';

/** @param {import('@playwright/test').Page} page */
const stored = (page) => page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('settings'))).settings);

test('headings, groups and defaults match the spec', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  await expect(page.getByRole('heading', { level: 1, name: 'Shuttle settings' })).toBeVisible();
  for (const name of ['Recording', 'Sharing', 'Steps', 'Your server', 'Shortcuts', 'Storage']) {
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
  }
  await expect(page.getByRole('radio', { name: '3 seconds' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Shrink the controls while recording' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Video quality' })).toHaveValue('high');
  await expect(page.getByRole('switch', { name: "Record the tab's sound" })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Keep camera and controls on every page' })).not.toBeChecked();
  await expect(page.getByText('Lets Shuttle follow you to other sites while you record. Chrome asks first.')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Copy the link when I stop recording' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Never' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Require a password on new links' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Allow download on new links' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Hide email addresses I type' })).toBeChecked();
  await expect(page.getByText('Passwords, card numbers and codes are always hidden.')).toBeVisible();
  await expect(page.getByLabel('Also hide fields that match')).toHaveValue('');
  await expect(page.getByText('Comma-separated words, for example: salary, account number')).toBeVisible();
  await expect(page.getByText('Not connected')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set up your server' })).toBeVisible();
  await expect(page.getByText('Start or stop: Alt+Shift+R. Pause: Alt+Shift+P.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change shortcuts' })).toBeVisible();
  await expect(page.getByText(/^Videos on this computer use .+\.$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open library' })).toBeVisible();
});

test('every switch, segmented control and select saves at once and says "Saved"', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  const polite = page.locator('[data-live="polite"]');

  await page.getByRole('radio', { name: 'Off' }).click();
  await expect(polite).toHaveText('Saved');
  await expect.poll(async () => (await stored(page))?.countdown).toBe(false);

  await page.getByRole('switch', { name: 'Shrink the controls while recording' }).click();
  await expect.poll(async () => (await stored(page))?.shrinkControls).toBe(false);

  await page.getByRole('combobox', { name: 'Video quality' }).selectOption('highest');
  await expect.poll(async () => (await stored(page))?.quality).toBe('highest');

  await page.getByRole('switch', { name: "Record the tab's sound" }).click();
  await expect.poll(async () => (await stored(page))?.tabAudio).toBe(false);

  await page.getByRole('switch', { name: 'Copy the link when I stop recording' }).click();
  await expect.poll(async () => (await stored(page))?.copyLinkOnStop).toBe(false);

  await page.getByRole('radio', { name: '7 days' }).click();
  await expect.poll(async () => (await stored(page))?.linkExpiry).toBe('7d');
  await page.getByRole('radio', { name: '30 days' }).click();
  await expect.poll(async () => (await stored(page))?.linkExpiry).toBe('30d');
  await page.getByRole('radio', { name: 'Never' }).click();
  await expect.poll(async () => (await stored(page))?.linkExpiry).toBe('never');

  await page.getByRole('switch', { name: 'Require a password on new links' }).click();
  await page.getByRole('switch', { name: 'Allow download on new links' }).click();
  await page.getByRole('switch', { name: 'Hide email addresses I type' }).click();
  await expect.poll(() => stored(page)).toMatchObject({ linkPassword: true, linkDownload: true, hideEmails: false });

  // It all comes back after a reload.
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('combobox', { name: 'Video quality' })).toHaveValue('highest');
  await expect(page.getByRole('switch', { name: 'Allow download on new links' })).toBeChecked();
});

test('segmented controls move with the arrow keys', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  await page.getByRole('radio', { name: 'Never' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: '1 day' })).toBeFocused();
  await expect(page.getByRole('radio', { name: '1 day' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await stored(page))?.linkExpiry).toBe('1d');
});

test('"Also hide fields that match" saves a clean word list where pages cannot read it', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  const field = page.getByLabel('Also hide fields that match');
  await field.fill(' salary,, Account Number , salary ');
  await field.blur();
  await expect
    .poll(() => page.evaluate(async () => (await import(chrome.runtime.getURL('src/shared/settings.js'))).loadSettings().then((/** @type {{ hideWords: string[] }} */ x) => x.hideWords)))
    .toEqual(['salary', 'Account Number']);
  await expect(field).toHaveValue('salary, Account Number');
  // Not in chrome.storage.local, which content scripts in recorded pages can read (security review).
  await expect.poll(async () => (await stored(page))?.hideWords).toEqual([]);
  expect(JSON.stringify(await page.evaluate(() => chrome.storage.local.get(null)))).not.toContain('salary');
});

test('the all-pages switch requests <all_urls> when turned on and removes it when turned off', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  const sites = page.getByRole('switch', { name: 'Keep camera and controls on every page' });
  await sites.click();
  await expect(sites).toBeChecked();
  expect(await page.evaluate(() => /** @type {any} */ (window).__b4.requests)).toEqual([{ origins: ['<all_urls>'] }]);
  await expect.poll(async () => (await stored(page))?.allSitesAsked).toBe(true);
  // Off removes it (the real chrome.permissions.remove runs; the stub only fakes the prompt).
  await sites.click();
  await expect(sites).not.toBeChecked();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Saved');
});

test('the switch shows the real state when access is already granted', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS, { stub: { allSites: true } });
  await expect(page.getByRole('switch', { name: 'Keep camera and controls on every page' })).toBeChecked();
});

test('your server: host when connected, "Manage" opens the setup page', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS, { seed: SERVER_SEED });
  await expect(page.getByText('Connected to shuttle.acme.workers.dev')).toBeVisible();
  await page.getByRole('button', { name: 'Manage' }).click();
  expect(await page.evaluate(() => /** @type {any} */ (window).__b4.created)).toEqual([`chrome-extension://${extensionId}/src/setup/setup.html`]);
});

test('"Change shortcuts" opens the Chrome shortcuts page, "Open library" the library', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, OPTIONS);
  await page.getByRole('button', { name: 'Change shortcuts' }).click();
  await page.getByRole('button', { name: 'Open library' }).click();
  expect(await page.evaluate(() => /** @type {any} */ (window).__b4.created)).toEqual(['chrome://extensions/shortcuts', `chrome-extension://${extensionId}/src/library/library.html`]);
});
