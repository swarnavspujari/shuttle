// @ts-check
/**
 * Recorder core, tab mode (S-02, S-04, S-05): start a tab recording with the messages the popup
 * sends, pause and resume, survive a service-worker restart, stop, and check the stored file and
 * the live upload to a fake server.
 *
 * No fake media devices here: `--use-fake-device-for-media-stream` makes tab capture fail
 * ("Requested device not found"), so the tab recording has tab audio and no microphone.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import {
  ask,
  configureServer,
  inspectMedia,
  openSender,
  recState,
  stopServiceWorker,
  tabIdOf,
  tabOptions,
  videoRecord,
  waitForRec,
} from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

// No autoplay switch: real Chrome's autoplay rules apply to the offscreen document's audio mix.
// The fixture page gets a click (its own tone needs a gesture, like a real page).
test.use({ extraBrowserArgs: [] });

/** @type {import('./fake-server.mjs').FakeServer} */
let server;
test.beforeEach(async () => {
  // Small parts, so a few seconds of a mostly flat test page span several of them.
  server = await startFakeServer({ partSize: 32 * 1024 });
});
test.afterEach(async () => {
  await server.stop();
});

test('tab recording: pause, resume, a service-worker restart, stop, file and live upload', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(90_000);
  const page = await context.newPage();
  await page.goto(`${server.origin}/fixture/tab.html`);
  await page.mouse.click(5, 5);
  await page.evaluate(() => /** @type {any} */ (window).resumeAudio?.());
  await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).audioState())).toBe('running');
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/fixture/`);

  const popup = await openSender(context, extensionId, 'popup');
  await configureServer(popup, server);

  const start = await ask(popup, 'sw', 'sw/rec-start', { options: tabOptions(), tabId, streamId: null });
  const { sessionId, videoId } = start;
  expect(videoId).toMatch(/^v_[A-Za-z0-9_-]{22}$/);
  const recording = await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  expect(recording?.source).toBe('tab');
  expect(recording?.tabId).toBe(tabId);

  await delay(2500);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'pause', reason: null });
  await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
  await delay(2000);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'resume', reason: null });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording again');
  await delay(1000);

  // Chrome stops idle service workers at any time: the session must not notice.
  const bytesBefore = (await videoRecord(popup, videoId))?.bytes ?? 0;
  await serviceWorker.evaluate(() => {
    /** @type {any} */ (self).beforeRestart = true;
  });
  await stopServiceWorker(context, popup);
  expect((await recState(popup))?.state).toBe('recording');
  // The next message runs in a new worker: nothing of the old one is left.
  await ask(popup, 'sw', 'sw/focus-recording');
  expect(await serviceWorker.evaluate(() => /** @type {any} */ (self).beforeRestart ?? false)).toBe(false);
  await delay(1500);

  // Parts arrive while recording (the fake server's part size is 32 KiB).
  const partsDuringRecording = server.requests.filter((r) => r.method === 'PUT' && r.path.includes('/parts/'));
  expect(partsDuringRecording.length).toBeGreaterThan(0);

  const stopAt = Date.now();
  const stopped = await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  expect(stopped['state'].state).toBe('stopped');
  expect(stopped['state'].stopReason).toBe('stopped');
  await waitForRec(popup, (r) => r === null, 'idle after stop');

  // The review page opens next to the recorded tab.
  await pollUntil(
    () => context.pages().find((p) => p.url().includes(`src/review/review.html?id=${videoId}`)),
    { message: 'review tab' },
  );

  const rec = await videoRecord(popup, videoId);
  expect(rec?.state).toBe('ready');
  expect(rec?.stopReason).toBe('stopped');
  expect(rec?.bytes).toBeGreaterThan(bytesBefore);
  expect(rec?.durationMs).toBeGreaterThan(4500);
  expect(rec?.durationMs).toBeLessThan(5800);

  // The complete call arrives soon after Stop, and the server has exactly the local bytes.
  const video = await pollUntil(() => server.videos.get(videoId)?.completeBody && server.videos.get(videoId), {
    timeoutMs: 10_000,
    message: 'complete call',
  });
  const complete = server.requests.find((r) => r.method === 'POST' && r.path.endsWith('/complete'));
  expect((complete?.at ?? Infinity) - stopAt).toBeLessThan(10_000);
  expect(video.completeBody?.['final']).toBe(false);
  expect(video.completeBody?.['durationMs']).toBe(rec?.durationMs);

  const media = await inspectMedia(popup, videoId);
  console.log(
    `tab recording: ${media.name}, ${rec?.mimeType}, ${media.codec}/${media.audioCodec}, ${media.size} bytes, ${media.width}x${media.height}, ` +
      `duration ${media.durationS.toFixed(2)} s (in header: ${media.headerDuration}), seek ok: ${media.seeked}, ` +
      `audio ${media.audioRmsDb.toFixed(1)} dBFS over ${media.audioDurationS.toFixed(2)} s`,
  );
  expect(media.size).toBe(rec?.bytes);
  expect(video.media?.length).toBe(media.size);
  const crypto = await import('node:crypto');
  expect(crypto.createHash('sha256').update(/** @type {Buffer} */ (video.media)).digest('hex')).toBe(media.sha256);
  // Active time about 5 s (2.5 + 1 + 1.5), paused 2 s not in it.
  expect(Math.abs(media.durationS - (rec?.durationMs ?? 0) / 1000)).toBeLessThan(0.5);
  expect(Math.abs(media.durationS - 5)).toBeLessThan(0.75);
  expect(media.seeked).toBe(true);
  // The tab plays a 440 Hz tone at about -29 dBFS RMS.
  expect(media.audioRmsDb).toBeGreaterThan(-45);

  // Transcript segments: 16 kHz mono WAV (the fake server checks the header), one closed at the
  // pause and one at Stop, back to back on the active clock.
  const segments = await pollUntil(() => (video.segments.length >= 2 ? video.segments : null), {
    message: 'two transcript segments',
  });
  const [s0, s1] = [...segments].sort((a, b) => a.n - b.n);
  expect(s0?.startMs).toBe(0);
  expect(s1?.startMs).toBe(s0?.durationMs);
  expect(Math.abs((s0?.durationMs ?? 0) + (s1?.durationMs ?? 0) - (rec?.durationMs ?? 0))).toBeLessThan(400);
  // The tidy pass: a remuxed copy with the same length.
  await pollUntil(async () => (await videoRecord(popup, videoId))?.finalEditsVersion === 0, { timeoutMs: 20_000, message: 'tidy pass' });
  // H.264 recorded in WebM is copied into MP4 (the video packet for packet), with AAC audio when
  // this browser can encode it.
  const final = await inspectMedia(popup, videoId, { file: 'final.mp4' });
  console.log(
    `tidy: final.mp4 ${final.size} bytes, ${final.codec}/${final.audioCodec}, ${final.durationS.toFixed(2)} s, ` +
      `seek ok: ${final.seeked}, audio ${final.audioRmsDb.toFixed(1)} dBFS`,
  );
  expect(final.codec).toBe(media.codec);
  expect(Math.abs(final.durationS - media.durationS)).toBeLessThan(0.2);
  expect(final.seeked).toBe(true);
  expect(final.audioRmsDb).toBeGreaterThan(-45);
  expect((await videoRecord(popup, videoId))?.finalMimeType).toBe('video/mp4');
  const codecs = await popup.evaluate(() =>
    ['video/webm;codecs=avc1.640028,opus', 'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm;codecs=vp9,opus'].map(
      (t) => `${t}: ${MediaRecorder.isTypeSupported(t)}`,
    ),
  );
  console.log(`recorder types: ${codecs.join('; ')}`);
});

test('a still tab gives a file as long as the recorded time (frames are repeated)', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const page = await context.newPage();
  await page.goto(`${server.origin}/fixture/still.html`);
  const tabId = await tabIdOf(serviceWorker, `${server.origin}/fixture/still.html`);
  const popup = await openSender(context, extensionId, 'popup');
  const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', {
    options: tabOptions({ tabAudio: false }),
    tabId,
    streamId: null,
  });
  await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
  await delay(3000);
  await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
  await waitForRec(popup, (r) => r === null, 'idle');
  const rec = await videoRecord(popup, videoId);
  const media = await inspectMedia(popup, videoId);
  console.log(`still tab: duration ${media.durationS.toFixed(2)} s, recorded ${rec?.durationMs} ms, ${media.size} bytes`);
  expect(Math.abs(media.durationS - (rec?.durationMs ?? 0) / 1000)).toBeLessThan(0.3);
});
