// @ts-check
/**
 * Library: "Keep video" (pin against the server's "remove videos after" rule) and the "Video
 * removed" badge. Both appear only when the server sends the new fields (0.3); a 0.2 server
 * shows neither.
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, fakeServerState, installFakeBackground, prepareBuild, seedLibrary } from './review-support.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1280, height: 860 } });

/** @param {import('@playwright/test').BrowserContext} context @param {string} extensionId */
async function openLibrary(context, extensionId) {
  await prepareBuild();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const seeded = await seedLibrary(page);
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  return { page, ...seeded };
}

test('library: no pin and no badge on a server without the rule (0.2)', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page } = await openLibrary(context, extensionId);
  await page.getByRole('button', { name: 'More actions for Create an R2 bucket' }).click();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /keep(ing)? video/i })).toHaveCount(0);
  await expect(page.getByText('Video removed')).toHaveCount(0);
});

test('library: Keep video pins, Video removed shows, and a removed video cannot be pinned', async ({ context, extensionId, serviceWorker }) => {
  await installFakeBackground(serviceWorker);
  const { page, a, d } = await openLibrary(context, extensionId);
  const state = await fakeServerState(page);
  state.videos[a.id].keepMedia = false;
  state.videos[a.id].mediaRemovedAt = null;
  state.videos[d.id].keepMedia = false;
  state.videos[d.id].mediaRemovedAt = '2026-12-10T03:17:00.000Z';
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  const cards = page.getByRole('list', { name: 'Videos' }).getByRole('listitem');

  await expect(cards.filter({ hasText: 'Old demo' }).getByText('Video removed')).toBeVisible();
  await expect(cards.filter({ hasText: 'Create an R2 bucket' }).getByText('Video removed')).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Old demo' }).click();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Keep video' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'More actions for Create an R2 bucket' }).click();
  await page.getByRole('menuitem', { name: 'Keep video' }).click();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Video kept');
  const card = cards.filter({ hasText: 'Create an R2 bucket' });
  await expect(card.getByText('Kept', { exact: true })).toBeVisible();
  expect(state.requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ keepMedia: true }]);

  await page.getByRole('button', { name: 'More actions for Create an R2 bucket' }).click();
  await page.getByRole('menuitem', { name: 'Stop keeping video' }).click();
  await expect(card.getByText('Kept', { exact: true })).toHaveCount(0);
  expect(state.requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ keepMedia: true }, { keepMedia: false }]);
});
