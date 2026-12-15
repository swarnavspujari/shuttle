// @ts-check
/**
 * Options "Server storage": remove videos after N days (contracts 10.8). Off by default, asks
 * before turning on, and is hidden on a server that does not have it (0.2).
 */

import { expect, test } from './fixtures.js';
import { REVIEW_BROWSER_ARGS, connectFakeServer, fakeServerState, prepareBuild, remoteOf, seedVideo, testVideoId, videoInfo, videoRecord } from './review-support.js';
import { pollUntil } from './util.js';

test.use({ extraBrowserArgs: REVIEW_BROWSER_ARGS, viewport: { width: 1000, height: 900 } });

const OPTIONS = 'src/options/options.html';

/**
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {{ settings?: boolean }} o
 */
async function openOptions(context, extensionId, { settings }) {
  await prepareBuild();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.goto(`chrome-extension://${extensionId}/${OPTIONS}`);
  await connectFakeServer(page, []);
  const state = await fakeServerState(page);
  if (settings) {
    state.settings = {
      removeMediaAfterDays: null,
      preview: { 30: { videos: 3, bytes: 2_500_000_000 }, 90: { videos: 1, bytes: 400_000_000 }, 365: { videos: 0, bytes: 0 } },
    };
  }
  await page.reload();
  return { page, state };
}

test('a server without the setting (0.2) shows no "Server storage"', async ({ context, extensionId }) => {
  const { page } = await openOptions(context, extensionId, { settings: false });
  await expect(page.getByRole('heading', { level: 2, name: 'Your server' })).toBeVisible();
  await expect(page.getByText(/^Connected to /)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { level: 2, name: 'Server storage' })).toHaveCount(0);
});

test('remove videos after: never by default, asks before turning on, saves, can go back to never', async ({ context, extensionId }) => {
  const { page, state } = await openOptions(context, extensionId, { settings: true });
  const group = page.getByRole('region', { name: 'Server storage' });
  await expect(group).toBeVisible();
  await expect(group.getByRole('radio')).toHaveText(['Never', '30 days', '90 days', '1 year']);
  await expect(group.getByRole('radio', { name: 'Never' })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByText('Videos stay on your server until you delete them.')).toBeVisible();
  await expect(group.getByText('Steps, pictures and transcripts always stay.')).toBeVisible();

  // Cancel: nothing is saved and the choice goes back.
  await group.getByRole('radio', { name: '30 days' }).click();
  const dialog = page.getByRole('dialog', { name: 'Remove videos after 30 days?' });
  await expect(dialog).toContainText("Videos older than 30 days will be deleted from your server. Steps, pictures and transcripts stay. This can't be undone.");
  await expect(dialog).toContainText('Would remove 3 videos, ');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(group.getByRole('radio', { name: 'Never' })).toHaveAttribute('aria-checked', 'true');
  expect(state.settings?.removeMediaAfterDays).toBe(null);
  expect(state.requests.filter((r) => r.method === 'PATCH')).toEqual([]);

  // Confirm: saved, with the preview under it.
  await group.getByRole('radio', { name: '90 days' }).click();
  await page.getByRole('dialog', { name: 'Remove videos after 90 days?' }).getByRole('button', { name: 'Turn on' }).click();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Saved');
  await expect(group.getByRole('radio', { name: '90 days' })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByText(/^Would remove 1 video, /)).toBeVisible();
  expect(state.requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ removeMediaAfterDays: 90 }]);

  // It is still on after a reload, and "1 year" with nothing to remove says so.
  await page.reload();
  await expect(group.getByRole('radio', { name: '90 days' })).toHaveAttribute('aria-checked', 'true');
  await group.getByRole('radio', { name: '1 year' }).click();
  await page.getByRole('dialog', { name: 'Remove videos after 1 year?' }).getByRole('button', { name: 'Turn on' }).click();
  await expect(group.getByText('Nothing to remove yet.')).toBeVisible();
  expect(state.settings?.removeMediaAfterDays).toBe(365);

  // Never needs no question.
  await group.getByRole('radio', { name: 'Never' }).click();
  await expect(group.getByText('Videos stay on your server until you delete them.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.settings?.removeMediaAfterDays).toBe(null);
});

test('a change that is still being checked cannot be followed by another: the radios always match what is saved', async ({ context, extensionId }) => {
  const { page, state } = await openOptions(context, extensionId, { settings: true });
  const group = page.getByRole('region', { name: 'Server storage' });
  await expect(group).toBeVisible();
  /** @type {NonNullable<typeof state.settings>} */ (state.settings).previewDelayMs = 1500;
  await group.getByRole('radio', { name: '30 days' }).click();
  // While the preview loads the group is locked, so "Never" cannot be clicked on top of it.
  await expect(group.getByRole('radio', { name: 'Never' })).toBeDisabled();
  await expect(group.getByRole('radio', { name: '30 days' })).toBeDisabled();
  const dialog = page.getByRole('dialog', { name: 'Remove videos after 30 days?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(group.getByRole('radio', { name: 'Never' })).toBeEnabled();
  await expect(group.getByRole('radio', { name: 'Never' })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'false');
  expect(state.settings?.removeMediaAfterDays).toBe(null);
  expect(state.requests.filter((r) => r.method === 'PATCH')).toEqual([]);
  // And after a confirmed change the radios show the saved value.
  /** @type {NonNullable<typeof state.settings>} */ (state.settings).previewDelayMs = 0;
  await group.getByRole('radio', { name: '90 days' }).click();
  await page.getByRole('dialog', { name: 'Remove videos after 90 days?' }).getByRole('button', { name: 'Turn on' }).click();
  await expect(group.getByRole('radio', { name: '90 days' })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByRole('radio', { name: '90 days' })).toBeEnabled();
  expect(state.settings?.removeMediaAfterDays).toBe(90);
});

test('saving the hide settings only queues publish for Patterns sent with other settings: no render is re-queued, no failed job retried', async ({ context, extensionId }) => {
  const { page } = await openOptions(context, extensionId, { settings: false });
  /** Edits that wait for a render, as the review page leaves them. */
  const edits = { trimStartMs: 1000, trimEndMs: null, cuts: [] };
  const sent = (/** @type {number} */ n, /** @type {Record<string, any>} */ over) => {
    const video = videoRecord({ id: testVideoId(n), edits, editsVersion: 1, finalEditsVersion: 0, ...over });
    return video;
  };
  // A: sent, edits waiting, render failed (waits for "Try again"), and its Pattern was sent with other settings.
  const a = sent(1, {});
  a['remote'] = { ...remoteOf(videoInfo(a)), sentSteps: 2, sentRedaction: 'other' };
  // C: sent, nothing else pending, Pattern sent with other settings.
  const c = videoRecord({ id: testVideoId(3) });
  c['remote'] = { ...remoteOf(videoInfo(c)), sentTitle: c['title'], sentSteps: 2, sentRedaction: 'other' };
  // D: sent with the current settings.
  const d = videoRecord({ id: testVideoId(4) });
  const key = await page.evaluate(async () => (await import(chrome.runtime.getURL('src/lib/publish-plan.js'))).redactionKey({ hideEmails: true, words: ['salary'] }));
  d['remote'] = { ...remoteOf(videoInfo(d)), sentTitle: d['title'], sentSteps: 2, sentRedaction: key };
  for (const v of [a, c, d]) await seedVideo(page, { video: v });
  await page.evaluate(async (id) => {
    const db = await import(chrome.runtime.getURL('src/store/db.js'));
    await db.putJob({ id: `${id}:render`, videoId: id, type: 'render', state: 'failed', attempts: 3, runAfter: 1, version: 7, error: { code: 'E_INTERNAL', message: 'boom' } });
  }, a['id']);
  /** @type {(id: string) => Promise<{ type: string, state: string, attempts: number, version: number }[]>} */
  const jobs = (id) =>
    page.evaluate(async (v) => (await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(v)).map((/** @type {any} */ j) => ({ type: j.type, state: j.state, attempts: j.attempts, version: j.version })), id);

  await page.getByLabel('Also hide fields that match').fill('salary');
  await page.getByLabel('Also hide fields that match').blur();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Saved');
  await pollUntil(async () => ((await jobs(c['id'])).some((j) => j.type === 'publish') ? true : null), { timeoutMs: 20_000, message: 'publish queued for C' });
  expect((await jobs(a['id'])).some((j) => j.type === 'publish')).toBe(true);
  // The failed render is not retried, and a Pattern sent with the current settings is not sent again.
  expect((await jobs(a['id'])).filter((j) => j.type === 'render')).toEqual([{ type: 'render', state: 'failed', attempts: 3, version: 7 }]);
  expect(await jobs(d['id'])).toEqual([]);
});

test('the update migration writes the "hide emails" copy the offscreen document reads, so an upgraded install hides what its owner chose', async ({ context, extensionId }) => {
  const { page } = await openOptions(context, extensionId, { settings: false });
  // As 0.2 left it: the choice is in chrome.storage.local only.
  await page.evaluate(async () => {
    await chrome.storage.local.set({ settings: { hideEmails: false } });
  });
  const mirror = () => page.evaluate(async () => (await import(chrome.runtime.getURL('src/store/db.js'))).getHideEmails());
  expect(await mirror()).toBe(null);
  await page.evaluate(async () => (await import(chrome.runtime.getURL('src/shared/settings.js'))).migrateSettings());
  expect(await mirror()).toBe(false);
});
