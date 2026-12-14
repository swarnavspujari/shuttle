// @ts-check
/**
 * S-05 (link copied at Stop), S-06 AC8 (rename) and S-09 (link settings) against the fake server.
 */

import { pbkdf2Sync } from 'node:crypto';
import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, fakeServerState, installFakeBackground, openReviewScene, setFakeServerOffline } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1440, height: 900 } });

/**
 * Extension pages cannot be granted clipboard-read, so the tests record what the page writes.
 * @param {import('@playwright/test').BrowserContext} context
 */
async function spyClipboard(context) {
  await context.addInitScript(() => {
    /** @type {any} */ (window).clips = [];
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (/** @type {string} */ text) => {
        /** @type {any} */ (window).clips.push(text);
      },
    });
  });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<string|undefined>} */
const lastClip = (page) => page.evaluate(() => /** @type {any} */ (window).clips.at(-1));

/** @param {string} s */
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

test('at Stop the link is copied, and the title saves to the server (S-05 AC2, S-06 AC8)', async ({ context, extensionId, serviceWorker }) => {
  await spyClipboard(context);
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { server: true, query: '&from=stop' });
  const toast = page.getByRole('status').filter({ hasText: 'Link copied. Paste it anywhere.' });
  await expect(toast).toBeVisible();
  const link = video['remote'].link;
  expect(await lastClip(page)).toBe(link);
  await expect(page.locator('.rv-status')).toContainText('Private link · Anyone with the link can watch · Sent');
  expect(new URL(page.url()).searchParams.get('from')).toBeNull();

  const title = page.getByRole('textbox', { name: 'Video title' });
  await title.fill('Make the team bucket');
  await title.press('Enter');
  await expect(page.locator('[data-live="polite"]')).toHaveText('Title saved');
  await expect.poll(async () => (await fakeServerState(page)).requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ title: 'Make the team bucket' }]);

  // Copy link button.
  await page.evaluate(() => (/** @type {any} */ (window).clips = []));
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await lastClip(page)).toBe(link);
});

test('link settings: password, expiry, download, turn off, new link (S-09)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  await spyClipboard(context);
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId, { server: true });
  const opener = page.getByRole('button', { name: 'Link settings' });
  await opener.click();
  const sheet = page.getByRole('dialog', { name: 'Link settings' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Copy', exact: true }).first()).toBeFocused();
  await expect(sheet.getByText('Anyone with the link can watch.')).toBeVisible();
  await expect(sheet.getByText('12 views')).toBeVisible();

  // Password (AC1, AC2).
  await sheet.getByRole('switch', { name: 'Require a password' }).check();
  const pwField = sheet.getByRole('textbox', { name: 'Password' });
  await expect(pwField).toHaveValue(/^[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}$/, { timeout: 15_000 });
  const shown = await pwField.inputValue();
  const plain = shown.replace(/-/g, '');
  const patch = (await fakeServerState(page)).requests.filter((r) => r.method === 'PATCH').at(-1);
  expect(Object.keys(patch?.body ?? {})).toEqual(['password']);
  const key = patch?.body.password;
  expect(key.iterations).toBe(600000);
  expect(fromB64url(key.salt).length).toBe(16);
  expect(key.key).toBe(pbkdf2Sync(plain, fromB64url(key.salt), 600000, 32, 'sha256').toString('base64url'));
  expect(JSON.stringify(patch)).not.toContain(plain);
  expect(await lastClip(page)).toBe(shown);
  await page.evaluate(() => (/** @type {any} */ (window).clips = []));
  await sheet.getByRole('button', { name: 'Copy', exact: true }).nth(1).click();
  expect(await lastClip(page)).toBe(shown);
  await expect(sheet.getByText('People with the link and the password can watch.')).toBeVisible();

  // Expiry (AC3).
  const before = Date.now();
  await sheet.getByRole('radio', { name: '7 days' }).click();
  await expect(sheet.getByText(/^Stops working on .+ at .+\.$/)).toBeVisible();
  const exp = (await fakeServerState(page)).requests.filter((r) => r.method === 'PATCH').at(-1)?.body.expiresAt;
  expect(Math.abs(Date.parse(exp) - (before + 604_800_000))).toBeLessThan(5000);
  await expect(page.locator('[data-live="polite"]')).toHaveText('Link stops working in 7 days');

  // Download.
  await sheet.getByRole('switch', { name: 'Allow download' }).check();
  await expect(sheet.getByText('Viewers can save the video file.')).toBeVisible();
  expect((await fakeServerState(page)).requests.filter((r) => r.method === 'PATCH').at(-1)?.body).toEqual({ allowDownload: true });

  // Esc closes, focus returns (AC8); reopening hides the password.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator('.rv-status')).toContainText('Password');
  await opener.click();
  await expect(sheet.getByText('Password set')).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: 'Password' })).toBeHidden();
  await expect(sheet.getByRole('radio', { name: '7 days' })).toHaveAttribute('aria-checked', 'true');

  // Turn off (AC6).
  await sheet.getByRole('button', { name: 'Turn off link' }).click();
  const confirm = page.getByRole('dialog', { name: 'Turn off this link?' });
  await confirm.getByRole('button', { name: 'Turn off link' }).click();
  await expect(sheet.getByText('This link is off.')).toBeVisible();
  expect((await fakeServerState(page)).requests.at(-1)?.path).toMatch(/\/revoke$/);

  // New link (AC7).
  const oldLink = await sheet.getByRole('textbox', { name: 'Private link' }).inputValue();
  await sheet.getByRole('button', { name: 'Make a new link' }).click();
  await page.getByRole('dialog', { name: 'Make a new link?' }).getByRole('button', { name: 'Make a new link' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'New link copied' })).toBeVisible();
  const newLink = await sheet.getByRole('textbox', { name: 'Private link' }).inputValue();
  expect(newLink).not.toBe(oldLink);
  expect(await lastClip(page)).toBe(newLink);
  expect((await fakeServerState(page)).requests.at(-1)?.path).toMatch(/\/link$/);
});

test('server unreachable: the change is queued and the sheet says so (S-09 edge)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, video } = await openReviewScene(context, extensionId, { server: true });
  await page.getByRole('button', { name: 'Link settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Link settings' });
  await expect(sheet.getByText('12 views')).toBeVisible();
  setFakeServerOffline(page, true);
  await sheet.getByRole('switch', { name: 'Allow download' }).check();
  await expect(sheet.getByText("Can't reach your server. Your settings will be saved when it's back.")).toBeVisible();
  await expect(sheet.getByRole('switch', { name: 'Allow download' })).toBeDisabled();
  const pending = await page.evaluate(async () => {
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    return new Promise((r) => { const q = db.transaction('pending').objectStore('pending').getAll(); q.onsuccess = () => r(q.result); });
  });
  expect(pending).toEqual([expect.objectContaining({ videoId: video.id, patch: { allowDownload: true } })]);
});

test('no server: the sheet offers setup and Save file leads (S-07, 6.6)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page } = await openReviewScene(context, extensionId);
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Save file' })).toHaveClass(/n-btn-primary/);
  await page.getByRole('button', { name: 'Link settings' }).click();
  await expect(page.getByText('Send a link with your own server.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set up your server' })).toBeFocused();
});
