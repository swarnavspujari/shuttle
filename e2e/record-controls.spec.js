// @ts-check
/**
 * Recorder core, controls and automatic stops in tab mode (S-02 AC3, AC7, AC8, AC10, AC11;
 * S-04 AC3, AC4; crash recovery), against the fake server.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import {
  ask,
  configureServer,
  hook,
  openSender,
  recState,
  tabIdOf,
  tabOptions,
  videoRecord,
  waitForRec,
} from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--autoplay-policy=no-user-gesture-required'] });

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer({ partSize: 32 * 1024 });
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Opens the fixture tab and the sender pages, with the fake server configured.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {import('@playwright/test').Worker} serviceWorker
 */
async function setup(context, extensionId, serviceWorker) {
  const page = await context.newPage();
  await page.goto(`${server.origin}/fixture/tab.html`);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/fixture/`);
  const popup = await openSender(context, extensionId, 'popup');
  await configureServer(popup, server);
  const recorder = await openSender(context, extensionId, 'recorder');
  return { page, tabId, popup, recorder };
}

/**
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} videoId
 * @returns {boolean}
 */
function reviewOpened(context, videoId) {
  return context.pages().some((p) => p.url().includes(`review.html?id=${videoId}`));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} videoId
 * @returns {Promise<boolean>} True when the video's OPFS folder exists.
 */
function hasFolder(page, videoId) {
  return page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    try {
      await (await root.getDirectoryHandle('videos')).getDirectoryHandle(id);
      return true;
    } catch {
      return false;
    }
  }, videoId);
}

test('the time limit stops the recording (reason limit)', async ({ context, extensionId, serviceWorker }) => {
  const { tabId, popup } = await setup(context, extensionId, serviceWorker);
  await ask(popup, 'sw', 'sw/ensure-offscreen');
  await hook(popup, 'setLimitMs', 2500);
  const { videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  const rec = await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  expect(rec?.limitMs).toBe(2500);
  await waitForRec(popup, (r) => r === null, 'stopped by the limit', 8000);
  const video = await videoRecord(popup, videoId);
  expect(video?.stopReason).toBe('limit');
  expect(video?.durationMs).toBeGreaterThanOrEqual(2500);
  expect(video?.durationMs).toBeLessThan(3200);
});

test('low disk space stops the recording (reason disk-low)', async ({ context, extensionId, serviceWorker }) => {
  const { tabId, popup } = await setup(context, extensionId, serviceWorker);
  const { videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await delay(1000);
  await hook(popup, 'stubFreeBytes', 250_000_000);
  await waitForRec(popup, (r) => r === null, 'stopped for disk space');
  expect((await videoRecord(popup, videoId))?.stopReason).toBe('disk-low');
});

test('closing the recorded tab stops (reason tab-closed) and opens the review page', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const { page, tabId, popup } = await setup(context, extensionId, serviceWorker);
  const { videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await delay(1500);
  await page.close();
  await waitForRec(popup, (r) => r === null, 'stopped');
  expect((await videoRecord(popup, videoId))?.stopReason).toBe('tab-closed');
  await pollUntil(() => reviewOpened(context, videoId), { message: 'review tab' });
});

test('delete recording removes everything, here and on the server, and opens nothing', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const { tabId, popup } = await setup(context, extensionId, serviceWorker);
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'recording and sending');
  await delay(1500);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'discard', reason: null });
  await waitForRec(popup, (r) => r === null, 'idle');
  expect(await videoRecord(popup, videoId)).toBeNull();
  expect(await hasFolder(popup, videoId)).toBe(false);
  expect(server.requests.some((r) => r.method === 'DELETE' && r.path === `/api/videos/${videoId}`)).toBe(true);
  await delay(500);
  expect(reviewOpened(context, videoId)).toBe(false);
});

for (const kind of ['steps', 'video']) {
  for (const [first, second, gap] of /** @type {const} */ ([['stop', 'discard', 0], ['stop', 'discard', 400], ['discard', 'stop', 0]])) {
    test(`${first}, then ${second} ${gap} ms later (${kind}): a deleted recording is never sent or brought back`, async ({ context, extensionId, serviceWorker }) => {
      const { page, tabId, popup } = await setup(context, extensionId, serviceWorker);
      const options = kind === 'video' ? tabOptions({ captureSteps: true }) : { ...tabOptions({ captureSteps: true }), kind, source: null, tabAudio: false };
      const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
      await waitForRec(popup, (r) => r?.state === 'recording' && r.link !== null, 'recording with a link');
      await page.bringToFront();
      await delay(3000); // The page's own step and its picture are over.
      // The last step's picture takes a while: Stop waits for it.
      await serviceWorker.evaluate(() => {
        const real = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
        /** @type {any} */ (chrome.tabs).captureVisibleTab = async (/** @type {number} */ w, /** @type {any} */ o) => {
          /** @type {any} */ (globalThis).capturing = true;
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return real(w, o);
        };
      });
      await page.evaluate(() => {
        document.body.prepend(Object.assign(document.createElement('button'), { id: 'last', textContent: 'Last' }));
      });
      await page.locator('#last').click();
      await pollUntil(() => serviceWorker.evaluate(() => /** @type {any} */ (globalThis).capturing === true), { message: 'the picture', intervalMs: 20 });
      // The second one may come when the recording is gone already.
      const command = (/** @type {string} */ c) =>
        ask(popup, 'offscreen', 'off/command', { sessionId, command: c, reason: c === 'stop' ? 'stopped' : null }).catch((e) => {
          if (!/E_NOT_RECORDING|failed: undefined|Receiving end|message port closed/.test(String(e))) throw e;
        });
      const sent = [command(first)];
      await delay(gap);
      sent.push(command(second));
      await Promise.all(sent);
      await waitForRec(popup, (r) => r === null, 'idle');
      await delay(2500);
      expect(await videoRecord(popup, videoId)).toBeNull();
      expect(await hasFolder(popup, videoId)).toBe(false);
      const left = await popup.evaluate(async (id) => {
        const db = await import(chrome.runtime.getURL('src/store/db.js'));
        return [...(await db.listJobs(id)).map((/** @type {any} */ j) => j.type), ...(await db.getSteps(id)).map((/** @type {any} */ s) => s.action)];
      }, videoId);
      expect(left).toEqual([]);
      const mine = server.requests.filter((r) => r.path.startsWith(`/api/videos/${videoId}`));
      expect(mine.at(-1)?.method).toBe('DELETE');
      expect(mine.filter((r) => r.path.includes('/files/') || r.path.endsWith('/complete'))).toEqual([]);
      expect(reviewOpened(context, videoId)).toBe(false);
    });
  }
}

test('cancelling the countdown keeps nothing and deletes the server video', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const { tabId, popup, recorder } = await setup(context, extensionId, serviceWorker);
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: tabOptions({ countdown: true }),
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown');
  await ask(recorder, 'offscreen', 'off/countdown-cancel', { sessionId });
  await waitForRec(popup, (r) => r === null, 'idle');
  expect(await videoRecord(popup, videoId)).toBeNull();
  await pollUntil(() => server.requests.some((r) => r.method === 'DELETE' && r.path === `/api/videos/${videoId}`), {
    message: 'DELETE of the server video',
  });
});

test('start over drops the first take, aborts its upload, counts down again and keeps the link', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const { tabId, popup, recorder } = await setup(context, extensionId, serviceWorker);
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: tabOptions({ countdown: true }),
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown');
  await ask(recorder, 'offscreen', 'off/countdown-done', { sessionId });
  const first = await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'recording');
  const firstUpload = (await videoRecord(popup, videoId))?.remote?.liveUploadId;
  await delay(2500);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'restart', reason: null });
  const again = await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown again');
  expect(again?.activeMs).toBe(0);
  expect(again?.link).toBe(first?.link);
  expect(server.requests.some((r) => r.method === 'DELETE' && r.path.endsWith(`/uploads/${firstUpload}`))).toBe(true);
  const secondUpload = (await videoRecord(popup, videoId))?.remote?.liveUploadId;
  expect(secondUpload).not.toBe(firstUpload);
  expect((await hook(popup, 'state'))).toMatchObject({ bytes: 0 });

  await ask(recorder, 'offscreen', 'off/countdown-done', { sessionId });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording the second take');
  await delay(1500);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const video = await pollUntil(() => server.videos.get(videoId)?.completeBody && server.videos.get(videoId), {
    message: 'complete',
  });
  expect(video.uploads.get(/** @type {string} */ (secondUpload))?.state).toBe('complete');
  expect(video.uploads.get(/** @type {string} */ (firstUpload))?.state).toBe('aborted');
  const rec = await videoRecord(popup, videoId);
  expect(rec?.durationMs).toBeLessThan(2500);
  expect(video.media?.length).toBe(rec?.bytes);
});

test('server offline mid-recording: recording goes on, parts arrive when it is back', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(90_000);
  const { tabId, popup } = await setup(context, extensionId, serviceWorker);
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'sending');
  server.setOffline(true);
  await waitForRec(popup, (r) => r?.server === 'offline', 'offline', 15_000);
  expect((await recState(popup))?.state).toBe('recording');
  await delay(2000);
  server.setOffline(false);
  await waitForRec(popup, (r) => r?.server === 'sending', 'sending again', 20_000);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const video = await pollUntil(() => server.videos.get(videoId)?.completeBody && server.videos.get(videoId), {
    timeoutMs: 20_000,
    message: 'complete',
  });
  const rec = await videoRecord(popup, videoId);
  expect(video.media?.length).toBe(rec?.bytes);
  const numbers = /** @type {{ partNumber: number }[]} */ (video.completeBody?.['parts']).map((p) => p.partNumber);
  expect(numbers).toEqual(numbers.map((_, i) => i + 1));
});

test('after the offscreen document dies mid-recording, the video is recovered and its upload finished', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const { tabId, popup } = await setup(context, extensionId, serviceWorker);
  const { videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording' && r.server === 'sending', 'sending');
  await delay(3000);
  // The document goes away without Stop (Chrome closed it, or it crashed).
  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
  expect((await videoRecord(popup, videoId))?.state).toBe('recording');
  // The next page that needs the recorder (the popup, review, library) wakes it up.
  await ask(popup, 'sw', 'sw/ensure-offscreen');
  expect(await recState(popup)).toBeNull();
  const rec = await pollUntil(async () => {
    const r = await videoRecord(popup, videoId);
    return r?.state === 'recovered' ? r : null;
  }, { message: 'recovered record' });
  expect(rec.bytes).toBeGreaterThan(0);
  const video = await pollUntil(() => server.videos.get(videoId)?.completeBody && server.videos.get(videoId), {
    timeoutMs: 15_000,
    message: 'complete after recovery',
  });
  expect(video.media?.length).toBe(rec.bytes);
  // WebM reaches the disk as it is written (issue #4: the MP4 recorder had written nothing readable
  // by then), so what is lost is at most the last 1 s chunk the recorder had not handed over yet.
  // The tidy pass reads the length from the file.
  const tidied = await pollUntil(async () => {
    const r = await videoRecord(popup, videoId);
    return r?.finalEditsVersion === 0 ? r : null;
  }, { timeoutMs: 20_000, message: 'tidy pass' });
  console.log(`crash after 3 s: kept ${tidied.durationMs} ms (stored before: ${rec.durationMs} ms), ${tidied.bytes} bytes`);
  expect(tidied.durationMs).toBeGreaterThan(1500);
});
