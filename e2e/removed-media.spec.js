// @ts-check
/**
 * Retention (contracts 10.8): a video whose file the server removed to save space stays removed.
 * A trim or cut is kept on this computer, and `send-final` sends nothing (the next run of the rule
 * would delete the file again), against the real server code (`server/test/node-host.js`).
 */

import { expect, test } from './fixtures.js';
import { configureServer, openSender } from './recorder-driver.js';
import { prepareBuild, readVideo, seedVideo, testVideoId, videoRecord } from './review-support.js';
import { pollUntil } from './util.js';

test.use({ extraBrowserArgs: [] });

test('a removed video is not sent again: send-final sends nothing and the edit counts as saved here', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  await prepareBuild();
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  const server = await startTestServer({ port: 0 });
  try {
    const page = await openSender(context, extensionId, 'popup');
    await configureServer(page, server);
    const id = testVideoId(5);
    const info = await page.evaluate(async (videoId) => {
      const { getApi } = await import(chrome.runtime.getURL('src/net/api.js'));
      const api = await getApi();
      const made = await api.createVideo({ id: videoId, title: 'Create an R2 bucket', kind: 'video', media: { mimeType: 'video/webm' }, link: { password: null, expiresAt: null, allowDownload: false } });
      return made.video;
    }, id);
    // The rule ran: the file is gone.
    await server.db.prepare('UPDATE videos SET media_key = NULL, media_bytes = 0, media_removed_at = ? WHERE id = ?').bind(Date.now(), id).run();

    const video = videoRecord({ id, edits: { trimStartMs: 1000, trimEndMs: null, cuts: [] }, editsVersion: 1, finalEditsVersion: 1, mimeType: 'video/webm' });
    video['remote'] = {
      origin: server.origin, slug: info.slug, link: info.link, liveUploadId: null, finalUploadId: null, sentEditsVersion: 0,
      hasPassword: false, expiresAt: null, allowDownload: false, revoked: false, viewCount: 0, sentTitle: video['title'],
    };
    await seedVideo(page, { video, files: { 'final.webm': Buffer.from('not really a video').toString('base64') } });
    await page.evaluate(async (videoId) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      await db.putJob({ id: `${videoId}:send-final`, videoId, type: 'send-final', state: 'pending', attempts: 0, runAfter: 1, version: 0, error: null });
      await chrome.runtime.sendMessage({ v: 1, target: 'sw', type: 'sw/kick', videoId });
    }, id);

    await pollUntil(async () => ((await readVideo(page, id))?.['remote']?.sentEditsVersion === 1 ? true : null), { timeoutMs: 30_000, message: 'the edit counted as sent' });
    expect(server.requests.filter((/** @type {any} */ r) => r.method === 'POST' && r.path.includes('/uploads'))).toEqual([]);
    expect((await readVideo(page, id))?.['remote']?.hide ?? null).toBe(null);
  } finally {
    await server.stop();
  }
});
