// @ts-check
/**
 * Setup friction: the setup page's commands (npm install first, pinned wrangler), "Update your
 * server" only where it belongs, and the quiet "Your server needs an update." note in the popup and
 * on the setup page when the server is older than the extension.
 */

import { SERVER_SEED, expect, openPage, test } from './popup-support.js';

const SETUP = 'src/setup/setup.html';
const POPUP = 'src/popup/popup.html';
const OLD = { serverStatus: { ok: false, code: 'E_SERVER_VERSION', usage: null, checkedAt: 1 } };
const FINE = { serverStatus: { ok: true, code: null, usage: { bytes: 1_200_000_000, videos: 3, capBytes: 9e9, maxVideoBytes: 4e9 }, checkedAt: 1 } };
const UPDATE_LINES = ['git pull', 'cd server && npm install && npm run update'];

test.describe('setup page, first time', () => {
  test('the commands install first, so the pinned wrangler is used', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, SETUP);
    const code = page.getByLabel('Commands to create your server');
    const lines = (await code.locator('code').allTextContents()).map((t) => t.trim());
    expect(lines.slice(1)).toEqual(['cd shuttle/server', 'npm install', 'npm run setup']);
    expect(lines[0]).toMatch(/^git clone /);
    await expect(page.getByText('npm install makes sure the right version of Cloudflare\'s tool is used')).toBeVisible();
  });

  test('Copy puts every line on the clipboard', async ({ context, extensionId }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await openPage(context, extensionId, SETUP);
    await page.getByRole('button', { name: 'Copy' }).first().click();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text.split(/\r?\n/).slice(1)).toEqual(['cd shuttle/server', 'npm install', 'npm run setup']);
  });

  test('no update commands for someone who has no server yet', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, SETUP);
    await expect(page.getByRole('heading', { name: 'Update your server' })).toHaveCount(0);
    await expect(page.locator('#update')).toHaveCount(0);
    expect(await page.content()).not.toContain('git pull');
    await expect(page.getByText('Your server needs an update.')).toHaveCount(0);
  });

  test('the update commands show when the page is opened to update (#update)', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, `${SETUP}#update`);
    await expect(page.getByRole('heading', { name: 'Update your server' })).toBeVisible();
    await expect(page.getByLabel('Commands to update your server')).toContainText('git pull');
  });
});

test.describe('setup page, connected', () => {
  test('a server that is up to date: the update section is there, with no warning note', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, SETUP, { seed: { ...SERVER_SEED, ...FINE } });
    await expect(page.locator('.setup-ok')).toContainText('Connected to shuttle.acme.workers.dev');
    const update = page.locator('#update');
    await expect(update.getByRole('heading', { name: 'Update your server' })).toBeVisible();
    const lines = (await update.getByLabel('Commands to update your server').locator('code').allTextContents()).map((t) => t.trim());
    expect(lines).toEqual(UPDATE_LINES);
    await expect(page.locator('[data-notice="server-version"]')).toHaveCount(0);
  });

  test('an older server: a quiet note says so and shows the two commands', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, SETUP, { seed: { ...SERVER_SEED, ...OLD } });
    const note = page.locator('[data-notice="server-version"]');
    await expect(note).toContainText('Your server needs an update.');
    const lines = (await note.getByLabel('Commands to update your server').locator('code').allTextContents()).map((t) => t.trim());
    expect(lines).toEqual(UPDATE_LINES);
  });
});

test.describe('popup', () => {
  test('an older server: the note and the two commands', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, ...OLD } });
    const note = page.locator('[data-notice="server-version"]');
    await expect(note).toContainText('Your server needs an update');
    const lines = (await note.getByLabel('Commands to update your server').locator('code').allTextContents()).map((t) => t.trim());
    expect(lines).toEqual(UPDATE_LINES);
  });

  test('an up-to-date server: no note', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP, { seed: { ...SERVER_SEED, ...FINE } });
    await expect(page.locator('.pop-foot')).toContainText('shuttle.acme.workers.dev');
    await expect(page.locator('[data-notice="server-version"]')).toHaveCount(0);
  });

  test('no server connected: no note', async ({ context, extensionId }) => {
    const page = await openPage(context, extensionId, POPUP);
    await expect(page.locator('.pop-foot')).toContainText('Saving to this computer only.');
    await expect(page.locator('[data-notice="server-version"]')).toHaveCount(0);
  });
});
