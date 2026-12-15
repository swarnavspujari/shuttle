// @ts-check
/**
 * A recording that saved nothing (issue #3: an empty or unreadable file) is `failed`, never
 * `ready`: the review page says nothing was recorded, offers no player, no video file and no
 * Send link, and Delete removes it.
 */

import { expect, test } from './fixtures.js';
import { openSender } from './recorder-driver.js';
import { readVideo, seedVideo, testVideoId, videoRecord } from './review-support.js';

test('a recording with nothing in it says so on the review page, and Delete removes it', async ({ context, extensionId }) => {
  const id = testVideoId(31);
  const sender = await openSender(context, extensionId, 'popup');
  await seedVideo(sender, {
    video: videoRecord({ id, state: 'failed', bytes: 0, durationMs: 3100, finalEditsVersion: -1, editsVersion: 0 }),
    files: { 'original.webm': '' },
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${id}&from=stop`);
  const alert = page.getByRole('alert').filter({ hasText: 'Nothing was recorded' });
  await expect(alert).toBeVisible();
  await expect(page.locator('video')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send link' })).toBeHidden();

  await alert.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete this recording?' });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/src\/library\/library\.html/);
  await expect.poll(() => readVideo(sender, id)).toBeNull();
});

test('the tidy pass marks a video whose file cannot be read failed, not ready', async ({ context, extensionId }) => {
  const id = testVideoId(32);
  const sender = await openSender(context, extensionId, 'popup');
  // The first bytes of a WebM file and nothing else (what a crash in the first seconds can leave).
  const junk = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
  await seedVideo(sender, {
    video: videoRecord({ id, state: 'recovered', bytes: junk.length, finalEditsVersion: -1 }),
    files: { 'original.webm': junk.toString('base64') },
  });
  const made = await sender.evaluate(async (videoId) => {
    const { tidy } = await import(chrome.runtime.getURL('src/offscreen/prepare.js'));
    return tidy(videoId);
  }, id);
  expect(made).toBe(false);
  const rec = await readVideo(sender, id);
  expect(rec?.['state']).toBe('failed');
  expect(rec?.['finalEditsVersion']).toBe(-1);
});
