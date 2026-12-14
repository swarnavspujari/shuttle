// @ts-check
/**
 * S-16 (library: list, search, rename, copy link, delete) and the library's empty and offline
 * states.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, fakeServerState, installFakeBackground, prepareBuild, seedLibrary } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1280, height: 860 } });

/** @param {import('@playwright/test').BrowserContext} context @param {string} extensionId */
async function openLibrary(context, extensionId, o = {}) {
  await prepareBuild();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const seeded = await seedLibrary(page, o);
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  return { page, ...seeded };
}

test('library: newest first, search, rename, copy link, delete (S-16)', async ({ context, extensionId, serviceWorker }) => {
  await context.addInitScript(() => {
    /** @type {any} */ (window).clips = [];
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async (/** @type {string} */ t) => void (/** @type {any} */ (window).clips.push(t)) });
  });
  await installFakeBackground(serviceWorker);
  const { page, a, b } = await openLibrary(context, extensionId);
  const cards = page.getByRole('list', { name: 'Videos' }).getByRole('listitem');
  // AC1
  await expect(cards).toHaveCount(4);
  await expect(cards.locator('.lb-title')).toHaveText(['Create an R2 bucket', 'Weekly update', 'Steps on pay.example.com 12 Dec', 'Old demo']);
  await expect(cards.nth(0)).toContainText('12 views');
  await expect(cards.nth(0)).toContainText('2:57');
  await expect(cards.nth(1)).toContainText('Not sent');
  await expect(cards.nth(2)).toContainText('3 steps');
  await expect(cards.nth(3)).toContainText('On your server only');
  await expect(cards.nth(0).getByRole('img', { name: 'Password' })).toBeVisible();

  // AC2
  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Search videos' });
  await expect(search).toBeFocused();
  await search.fill('BUCKET');
  await expect(cards.locator('.lb-title')).toHaveText(['Create an R2 bucket', 'Weekly update', 'Steps on pay.example.com 12 Dec']);
  await search.fill('zzz');
  await expect(page.getByText('No videos match "zzz".')).toBeVisible();
  await search.fill('');

  // Copy link
  await cards.nth(0).getByRole('button', { name: 'Copy link' }).click();
  expect(await page.evaluate(() => /** @type {any} */ (window).clips.at(-1))).toBe(a['remote'].link);

  // AC3: rename the first card (it is on the server).
  await page.getByRole('button', { name: 'More actions for Create an R2 bucket' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Video title' });
  await field.fill('Make the team bucket');
  await field.press('Enter');
  await expect(page.locator('[data-live="polite"]')).toHaveText('Renamed');
  await expect(cards.nth(0).locator('.lb-title')).toHaveText('Make the team bucket');
  await expect(cards.nth(0).locator('.lb-title')).toBeFocused();
  expect((await fakeServerState(page)).requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ title: 'Make the team bucket' }]);

  // AC4: delete "Weekly update"; focus goes to the next card.
  await cards.nth(1).locator('.lb-title').focus();
  await page.keyboard.press('Delete');
  const dialog = page.getByRole('dialog', { name: 'Delete "Weekly update"?' });
  await expect(dialog).toContainText("This deletes the video from this computer. This can't be undone.");
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Deleted "Weekly update"' })).toBeVisible();
  await expect(cards).toHaveCount(3);
  await expect(page.getByRole('link', { name: 'Steps on pay.example.com 12 Dec' })).toBeFocused();
  const gone = await page.evaluate(async (id) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('videos');
    try {
      await root.getDirectoryHandle(id);
      return false;
    } catch {
      return true;
    }
  }, b.id);
  expect(gone).toBe(true);
  const deleted = await serviceWorker.evaluate(() => /** @type {any} */ (globalThis).reviewMessages.filter((/** @type {any} */ m) => m.type === 'sw/delete-video').map((/** @type {any} */ m) => m.videoId));
  expect(deleted).toEqual([b.id]);
});

test('library: empty, and server unreachable', async ({ context, extensionId }) => {
  await prepareBuild();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  await page.waitForSelector('html[data-ready]');
  await expect(page.getByText('No videos yet.')).toBeVisible();
  await expect(page.getByText('Videos on this computer: 0 B')).toBeVisible();
  await page.getByRole('button', { name: 'How to record' }).click();
  await expect(page.getByText('Click the Shuttle icon in the toolbar, or press Alt+Shift+R.')).toBeVisible();

  await seedLibrary(page, { offline: true });
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await expect(page.getByText("Can't reach your server. Showing videos on this computer.")).toBeVisible();
  await expect(page.getByRole('list', { name: 'Videos' }).getByRole('listitem')).toHaveCount(3);
});
