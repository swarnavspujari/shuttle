// @ts-check
/**
 * Recorder core, screen mode (S-03, contracts 3.5 and 4.1): the control window is the recorder.
 * It opens Chrome's picker on load (`chooseDesktopMedia`; the test answers it with
 * `--auto-select-desktop-capture-source`, which picks the tab titled "Blank fixture"), runs the
 * countdown, records with the camera drawn into the video, and closes after Stop.
 * Fake camera and mic: `--use-fake-device-for-media-stream`.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, configureServer, inspectMedia, openSender, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({
  extraBrowserArgs: [
    '--use-fake-ui-for-media-stream',
    // A 30 fps fake camera, like a real webcam (the fake device's default is 20 fps).
    '--use-fake-device-for-media-stream=fps=30',
    '--auto-select-desktop-capture-source=Blank fixture',
  ],
});

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  server = await startFakeServer();
});
test.afterEach(async () => {
  await server.stop();
});

/** @param {number[]} px @returns {boolean} True for the white of the shared page. */
const isWhite = (px) => px.every((v) => v > 225);

/** Bubble centers for size M (diameter 20 %, margin 3 % of the height) at 16:9. */
function centers() {
  const d = 0.2;
  const m = 0.03;
  const cy = (/** @type {boolean} */ top) => (top ? m + d / 2 : 1 - m - d / 2);
  const cx = (/** @type {boolean} */ left) => (left ? (m + d / 2) * (9 / 16) : 1 - (m + d / 2) * (9 / 16));
  return {
    topLeft: /** @type {[number, number]} */ ([cx(true), cy(true)]),
    bottomRight: /** @type {[number, number]} */ ([cx(false), cy(false)]),
    middle: /** @type {[number, number]} */ ([0.5, 0.5]),
  };
}

/**
 * Shares the blank fixture tab from a real control window and waits until it records.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {Record<string, unknown>} settings Saved settings for this recording.
 */
async function startScreen(context, extensionId, settings) {
  const fixture = await context.newPage();
  await fixture.goto(`${server.origin}/fixture/blank.html`);
  const popup = await openSender(context, extensionId, 'popup');
  await popup.evaluate(async (patch) => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings(patch);
  }, settings);
  const windowOpened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html') });
  const options = { kind: 'video', source: 'screen', camera: true, cameraDeviceId: null, mic: true, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: true, keepHere: false };
  await ask(popup, 'sw', 'sw/open-recorder', { options });
  const control = await windowOpened;
  const rec = await waitForRec(popup, (r) => r?.state === 'recording', 'recording (after the countdown in the window)', 15_000);
  return { fixture, popup, control, rec: /** @type {Record<string, any>} */ (rec) };
}

test('the control window records the shared screen with the camera bubble, and follows layout changes', async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const { popup, control, rec } = await startScreen(context, extensionId, {
    source: 'screen', cameraOn: true, micOn: true, countdown: true, quality: 'standard',
    screenBubble: { corner: 'bottom-right', size: 'M' },
  });
  expect(rec.source).toBe('screen');
  expect(rec.cameraOn).toBe(true);
  expect(rec.micOn).toBe(true);
  const { sessionId, videoId } = rec;
  await delay(2500);
  const recorderSender = await openSender(context, extensionId, 'recorder');
  await ask(recorderSender, 'offscreen', 'off/bubble-layout', { sessionId, corner: 'top-left', size: 'M', hidden: false });
  await delay(2500);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  // The window closes after Stop.
  await pollUntil(() => control.isClosed(), { message: 'the control window closed' });

  const video = await videoRecord(popup, videoId);
  const { topLeft, bottomRight, middle } = centers();
  const media = await inspectMedia(popup, videoId, { times: [1.2, 4.2], points: [bottomRight, topLeft, middle] });
  console.log(
    `screen recording: ${media.name}, ${video?.mimeType}, ${media.size} bytes, ${media.width}x${media.height}, ` +
      `duration ${media.durationS.toFixed(2)} s (recorded ${video?.durationMs} ms), audio ${media.audioRmsDb.toFixed(1)} dBFS, ` +
      `samples ${JSON.stringify(media.samples)}`,
  );
  const [early, late] = [media.samples.slice(0, 3), media.samples.slice(3, 6)];
  const px = (/** @type {number[][]} */ list, /** @type {number} */ i) => /** @type {number[]} */ (list[i]);
  // Before the change: camera bottom-right; the shared page (white) top-left and in the middle.
  expect(isWhite(px(early, 0))).toBe(false);
  expect(isWhite(px(early, 1))).toBe(true);
  expect(isWhite(px(early, 2))).toBe(true);
  // After `off/bubble-layout` top-left (answered by the control window): the bubble moved.
  expect(isWhite(px(late, 0))).toBe(true);
  expect(isWhite(px(late, 1))).toBe(false);
  expect(media.audioRmsDb).toBeGreaterThan(-60);
  expect(Math.abs(media.durationS - (video?.durationMs ?? 0) / 1000)).toBeLessThan(0.5);
  expect(video?.state).toBe('ready');
});

test('a still screen still gives a moving bubble at 20 or more frames a second', async ({ context, extensionId }) => {
  test.setTimeout(90_000);
  const { popup, rec } = await startScreen(context, extensionId, {
    source: 'screen', cameraOn: true, micOn: false, countdown: true, quality: 'standard',
  });
  await delay(4000);
  await ask(popup, 'offscreen', 'off/command', { sessionId: rec.sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const video = await videoRecord(popup, rec.videoId);
  const media = await inspectMedia(popup, rec.videoId, { play: true });
  const fps = media.decodedFrames / media.durationS;
  console.log(`still screen: ${media.decodedFrames} frames in ${media.durationS.toFixed(2)} s = ${fps.toFixed(1)} fps (recorded ${video?.durationMs} ms)`);
  expect(fps).toBeGreaterThanOrEqual(20);
  expect(Math.abs(media.durationS - (video?.durationMs ?? 0) / 1000)).toBeLessThan(0.5);
});

test('closing the shared tab ends the session with reason source-ended', async ({ context, extensionId }) => {
  const { fixture, popup, rec } = await startScreen(context, extensionId, {
    source: 'screen', cameraOn: false, micOn: false, countdown: true, quality: 'standard',
  });
  await delay(1500);
  await fixture.close();
  await waitForRec(popup, (r) => r === null, 'idle');
  expect((await videoRecord(popup, rec.videoId))?.stopReason).toBe('source-ended');
});

test('closing the control window stops and keeps the recording', async ({ context, extensionId }) => {
  const { popup, control, rec } = await startScreen(context, extensionId, {
    source: 'screen', cameraOn: false, micOn: false, countdown: true, quality: 'standard',
  });
  await delay(3000);
  await control.close();
  await waitForRec(popup, (r) => r === null, 'idle');
  const video = await pollUntil(async () => {
    const v = await videoRecord(popup, rec.videoId);
    return v?.state === 'ready' ? v : null;
  }, { message: 'a saved video' });
  expect(video.stopReason).toBe('stopped');
  expect(video.durationMs).toBeGreaterThan(1500);
  await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${rec.videoId}`)), { message: 'review tab' });
  // The file ends mid-recording; the tidy pass makes a complete, seekable copy of what was saved.
  await pollUntil(async () => (await videoRecord(popup, rec.videoId))?.finalEditsVersion === 0, {
    timeoutMs: 20_000,
    message: 'tidy pass',
  });
  const media = await inspectMedia(popup, rec.videoId, { file: 'final.mp4' });
  console.log(`closed window: final ${media.durationS.toFixed(2)} s (header ${media.headerDuration}), recorded ${video.durationMs} ms`);
  expect(media.headerDuration).toBe(true);
  expect(media.seeked).toBe(true);
  expect(media.durationS).toBeGreaterThan(1.5);
});

test('the control window: countdown, controls, live layout, Hide camera and Stop from its own buttons (screens.md 3.3)', async ({
  context,
  extensionId,
}) => {
  test.setTimeout(90_000);
  const fixture = await context.newPage();
  await fixture.goto(`${server.origin}/fixture/blank.html`);
  const popup = await openSender(context, extensionId, 'popup');
  await popup.evaluate(async () => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings({ source: 'screen', cameraOn: true, micOn: false, countdown: true, screenBubble: { corner: 'bottom-left', size: 'M' } });
  });
  const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html') });
  const options = { kind: 'video', source: 'screen', camera: true, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: true, keepHere: false };
  await ask(popup, 'sw', 'sw/open-recorder', { options });
  const win = await opened;
  const rec = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'recording', 'recording', 15_000));
  await expect(win).toHaveTitle('Shuttle – Recording');
  await expect(win.getByRole('toolbar', { name: 'Recording controls' })).toBeVisible();
  await expect(
    win.getByText('This window shows in the video if it is on the screen you share. Minimize it; stop with Alt+Shift+R or the Shuttle icon.'),
  ).toBeVisible();
  await win.getByRole('radiogroup', { name: 'Corner' }).getByRole('radio', { name: 'Top right' }).click();
  await expect(win.locator('[aria-live="polite"]')).toHaveText('Camera moved to top right');
  await win.getByRole('button', { name: 'Hide camera' }).click();
  await waitForRec(popup, (r) => r?.cameraHidden === true, 'camera hidden');
  await delay(1000);
  await win.getByRole('button', { name: 'Stop recording (Alt+Shift+R)' }).click();
  await waitForRec(popup, (r) => r === null, 'idle');
  await pollUntil(() => win.isClosed(), { message: 'the control window closed' });
  await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${rec.videoId}`)), { message: 'review tab' });
  expect((await videoRecord(popup, rec.videoId))?.stopReason).toBe('stopped');
});

test('camera only: the window shows the preview, counts down over it, and Esc cancels (screens.md 3.2)', async ({
  context,
  extensionId,
}) => {
  const popup = await openSender(context, extensionId, 'popup');
  await popup.evaluate(async () => {
    const { saveSettings } = await import(chrome.runtime.getURL('src/shared/settings.js'));
    await saveSettings({ source: 'camera', cameraOn: true, micOn: false, countdown: true });
  });
  const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('src/recorder/recorder.html?source=camera') });
  const options = { kind: 'video', source: 'camera', camera: true, cameraDeviceId: null, mic: false, micDeviceId: null, tabAudio: false, captureSteps: false, quality: 'standard', countdown: true, keepHere: false };
  await ask(popup, 'sw', 'sw/open-recorder', { options });
  const win = await opened;
  await expect(win).toHaveTitle('Shuttle – Camera');
  await pollUntil(() => win.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 2), { message: 'camera preview' });
  const counting = /** @type {Record<string, any>} */ (await waitForRec(popup, (r) => r?.state === 'countdown', 'countdown'));
  expect(counting.source).toBe('camera');
  await expect(win.locator('.b3-count-text')).toHaveText('Recording starts in 3');
  await win.keyboard.press('Escape');
  await waitForRec(popup, (r) => r === null, 'idle');
  expect(await videoRecord(popup, counting.videoId)).toBeNull();
});

test('screen recording with "Keep on this computer": closing the control window keeps it, and the server gets no request', async ({ context, extensionId }) => {
  const setup = await openSender(context, extensionId, 'popup');
  await configureServer(setup, server);
  await setup.close();
  const { popup, control, rec } = await startScreen(context, extensionId, {
    source: 'screen', cameraOn: false, micOn: false, countdown: true, quality: 'standard', keepHere: true,
  });
  await delay(2500);
  await control.close();
  await waitForRec(popup, (r) => r === null, 'idle');
  const review = await pollUntil(() => context.pages().find((p) => p.url().includes(`review.html?id=${rec.videoId}`)), { message: 'review tab' });
  await expect(review.locator('.rv-status')).toHaveText('Kept on this computer');
  await pollUntil(async () => (await videoRecord(popup, rec.videoId))?.finalEditsVersion === 0, { timeoutMs: 20_000, message: 'tidy pass' });
  await delay(2000);
  // The fake server also serves the page that is recorded.
  expect(server.requests.filter((r) => r.path.startsWith('/api')).map((r) => `${r.method} ${r.path}`)).toEqual([]);
});
