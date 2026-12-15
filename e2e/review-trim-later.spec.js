// @ts-check
/**
 * S-06 later: a trim made after the offscreen document went away still saves. Record a tab and
 * send it to the real server code (`server/test/node-host.js`), close the review, wait until
 * every job is done and close the offscreen document (as Chrome does after a minute idle), then
 * reopen the video from the library, trim the start and cut a part. The review page must reach
 * "Changes saved", and the local edited file and the copy the link serves must both be shorter.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, configureServer, inspectMedia, openSender, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: [] });

/** @returns {Promise<any>} */
async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

/**
 * @param {import('@playwright/test').Worker} worker
 * @returns {Promise<number>}
 */
const offscreenCount = (worker) =>
  worker.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: [/** @type {any} */ ('OFFSCREEN_DOCUMENT')] })).length);

test('a trim made after the offscreen document closed is saved and served (S-06)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(180_000);
  const server = await startServer();
  const pages = await startFakeServer();
  try {
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);

    // --- record 5 s of a tab, sent live to the server ---
    const page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto(`${pages.origin}/fixture/tab.html`);
    const tabId = await tabIdOf(serviceWorker, `${pages.origin}/fixture/`);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'recording and sending');
    await delay(5000);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
    const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${videoId}`)), { message: 'review tab' });
    const recorded = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    const row = () => server.db.prepare('SELECT duration_ms AS d FROM videos WHERE id = ?').bind(videoId).first();
    await pollUntil(async () => Number((await row())?.['d'] ?? 0) > 0, { timeoutMs: 30_000, message: 'the video on the server' });

    // --- close the review, let every job finish, then the document goes away ---
    await review.close();
    await pollUntil(
      () => popup.evaluate(async (id) => {
        const db = await import(chrome.runtime.getURL('src/store/db.js'));
        return (await db.listJobs(id)).every((/** @type {any} */ j) => j.state === 'done' || j.state === 'failed');
      }, videoId),
      { timeoutMs: 60_000, message: 'jobs done' },
    );
    await delay(500);
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => undefined));
    await pollUntil(async () => (await offscreenCount(serviceWorker)) === 0, { message: 'offscreen document closed' });

    // --- reopen from the library, trim 1 s off the start and cut 1 s ---
    const library = await context.newPage();
    await library.setViewportSize({ width: 1440, height: 900 });
    await library.goto(`chrome-extension://${extensionId}/src/library/library.html`);
    await library.getByRole('link', { name: recorded.title }).click();
    await library.waitForURL(/review\.html/);
    const start = library.getByRole('slider', { name: 'Start of video' });
    await start.focus();
    await library.keyboard.press('Shift+ArrowRight');
    const playhead = library.getByRole('slider', { name: 'Playhead' });
    await playhead.focus();
    await library.keyboard.press('Home');
    await library.keyboard.press('Shift+ArrowRight');
    await library.keyboard.press('Shift+ArrowRight');
    await library.getByRole('button', { name: 'Cut a part' }).click();
    await library.getByRole('button', { name: 'Cut', exact: true }).click();
    await expect(library.getByRole('button', { name: 'Bring back this part' })).toHaveCount(1);

    const status = library.locator('.rv-save-status');
    await expect(status).toHaveText('Changes saved. The link shows the trimmed video.', { timeout: 90_000 }).catch(async (e) => {
      const jobs = await popup.evaluate(async (id) => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs(id)).map((/** @type {any} */ j) => [j.type, j.state, j.error])), videoId);
      console.log('JOBS', jobs);
      throw e;
    });

    // --- the edited file and the served copy are both shorter ---
    const saved = /** @type {Record<string, any>} */ (await videoRecord(popup, videoId));
    const cutMs = saved.edits.cuts.reduce((/** @type {number} */ n, /** @type {any} */ c) => n + c.endMs - c.startMs, 0);
    expect(cutMs).toBeGreaterThan(0);
    const expectedMs = recorded.durationMs - saved.edits.trimStartMs - cutMs;
    expect(saved.edits.trimStartMs).toBe(1000);
    // The final file's own container (H.264 recorded in WebM is made into MP4).
    const ext = (saved.finalMimeType ?? saved.mimeType) === 'video/mp4' ? 'mp4' : 'webm';
    const final = await inspectMedia(popup, videoId, { file: `final.${ext}` });
    expect(Math.abs(final.durationS * 1000 - expectedMs)).toBeLessThan(400);
    await pollUntil(async () => Math.abs(Number((await row())?.['d'] ?? 0) - expectedMs) < 400, {
      timeoutMs: 30_000,
      message: 'the trimmed copy on the server',
    });
    const served = await library.request.get(`${saved.remote.link.replace(/\/$/, '')}`);
    expect(served.status()).toBe(200);
  } finally {
    await pages.stop();
    await server.stop();
  }
});
