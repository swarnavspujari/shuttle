// @ts-check
/**
 * Tab video size (UX evaluation item 4): a tab video is recorded at the tab's own size in device
 * pixels, capped at the quality size (aspect kept, even numbers), never scaled up.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, inspectMedia, openSender, tabIdOf, tabOptions, waitForRec } from './recorder-driver.js';
import { delay } from './util.js';

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/**
 * Records a still tab of the given size for about 2 s and returns the stored video's size.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {import('@playwright/test').Worker} serviceWorker
 * @param {{ width: number, height: number, dpr: number, quality: string }} o
 */
async function recordedSize(context, extensionId, serviceWorker, o) {
  const page = await context.newPage();
  await page.setViewportSize({ width: o.width, height: o.height });
  if (o.dpr !== 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: o.dpr, mobile: false });
  }
  const url = `${server.origin}/pages/shot-a.html?size=${o.width}x${o.height}x${o.dpr}`;
  await page.goto(url);
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([o.width, o.height, o.dpr]);
  const tabId = await tabIdOf(serviceWorker, url);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions({ tabAudio: false, quality: o.quality }), tabId, streamId: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await page.bringToFront();
  await delay(2000);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const media = await inspectMedia(popup, videoId);
  console.log(`${o.width}x${o.height} at DPR ${o.dpr}, quality ${o.quality}: video ${media.width}x${media.height}, ${media.size} bytes`);
  await popup.close();
  await page.close();
  return { width: media.width, height: media.height };
}

test('a tab video is recorded at the tab’s real size, never scaled up', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  expect(await recordedSize(context, extensionId, serviceWorker, { width: 1280, height: 720, dpr: 1, quality: 'high' })).toEqual({ width: 1280, height: 720 });
  expect(await recordedSize(context, extensionId, serviceWorker, { width: 801, height: 451, dpr: 1, quality: 'high' })).toEqual({ width: 800, height: 450 });
});

test('a tab video counts device pixels and is capped at the quality size', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  expect(await recordedSize(context, extensionId, serviceWorker, { width: 800, height: 450, dpr: 2, quality: 'high' })).toEqual({ width: 1600, height: 900 });
  expect(await recordedSize(context, extensionId, serviceWorker, { width: 2560, height: 1440, dpr: 1, quality: 'high' })).toEqual({ width: 1920, height: 1080 });
});
