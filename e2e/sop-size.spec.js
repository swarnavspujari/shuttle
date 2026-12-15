// @ts-check
/**
 * What one SOP costs in bytes (Shuttle 0.3.0, steps narration): the same scripted minute of work
 * (a sign-up form, eight actions, two page changes) recorded once as a video (default quality)
 * and once as steps with narration (fake microphone, no video, no audio file). Everything the
 * fake server receives is counted; the numbers go to the test output.
 *
 * "Stored" is what the server keeps (the final media plus the files: Pattern, pictures,
 * transcript). "Uploaded" is every request body, which also holds the transcript parts (16 kHz
 * WAV, 32 KB per second, thrown away by a real server after Whisper) and the live copy of a video
 * that the tidy pass replaces.
 *
 * The video run has the tab's audio (silent here) and no microphone: Chromium's fake audio device
 * makes tab capture fail, so the two cannot share one browser. Its transcript parts are the same
 * size as the narration's.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test, extensionDir, findServiceWorker, launchExtensionContext } from './fixtures.js';
import { ask, configureServer, openSender, tabIdOf, tabOptions, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */

/** The length of the scripted SOP, and the least a run may last. */
const SOP_MS = 60_000;

const MB = 1_000_000;

/**
 * Plays the SOP in `page`: eight actions, one every few seconds, over about a minute.
 * @param {import('@playwright/test').Page} page On `/fixture/sop-1.html`.
 * @param {string} origin
 */
async function playSop(page, origin) {
  const type = async (/** @type {string} */ selector, /** @type {string} */ text) => {
    await page.locator(selector).click();
    await page.keyboard.type(text, { delay: 45 });
  };
  await type('#name', 'Maya Chen');
  await delay(6000);
  await type('#email', 'maya.chen@example.com');
  await delay(6000);
  await page.locator('#terms').click();
  await delay(5000);
  await page.locator('#continue').click();
  await page.waitForURL(`${origin}/fixture/sop-2.html`);
  await delay(8000);
  await type('#company', 'Northwind Traders');
  await delay(6000);
  await type('#notes', 'Weekly reports for the sales team');
  await delay(7000);
  await page.locator('#review').click();
  await page.waitForURL(`${origin}/fixture/sop-3.html`);
  await delay(8000);
  await page.locator('#confirm').click();
  await delay(3000);
}

/**
 * Records the SOP as `kind` in a fresh browser against a fresh fake server and waits until the
 * server has everything.
 * @param {'video'|'steps'} kind
 * @param {string[]} browserArgs
 */
async function runSop(kind, browserArgs) {
  const server = await startFakeServer({ partSize: 5 * 1024 * 1024 });
  const { context } = await launchExtensionContext({ extensionDir: extensionDir(), extraArgs: browserArgs });
  try {
    const serviceWorker = await findServiceWorker(context);
    const extensionId = new URL(serviceWorker.url()).host;
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${server.origin}/fixture/sop-1.html`);
    const tabId = await tabIdOf(serviceWorker, `${server.origin}/fixture/sop-`);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);

    const options =
      kind === 'video'
        ? tabOptions({ quality: 'high', captureSteps: false })
        : { kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: true, micDeviceId: null, tabAudio: false, captureSteps: true, quality: 'high', countdown: false };
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options, tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    if (kind === 'steps') expect((await waitForRec(popup, (r) => r?.state === 'recording', 'recording'))?.micOn).toBe(true);
    await page.bringToFront();
    await delay(1500);

    const startedAt = Date.now();
    await playSop(page, server.origin);
    await delay(Math.max(0, SOP_MS - (Date.now() - startedAt)));
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');

    const rec = await videoRecord(popup, videoId);
    const stepCount = await popup.evaluate(async (id) => (await (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id)).length, videoId);
    const openJobs = () =>
      popup.evaluate(async () => {
        const jobs = await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs();
        return jobs.filter((/** @type {{ state: string }} */ j) => j.state !== 'done' && j.state !== 'failed').length;
      });
    // Pages ask for the jobs to run (publish, the final copy) when they open; do the same.
    let polls = 0;
    let lastJobs = '';
    await pollUntil(
      async () => {
        if (polls++ % 3 === 0) await ask(popup, 'sw', 'sw/kick', { videoId });
        const v = server.videos.get(videoId);
        const complete = kind === 'video' ? Boolean(v?.media) : Boolean(v?.files.has('pattern.json') && v.files.has('transcript.json'));
        lastJobs = await popup.evaluate(async () => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs()).map((/** @type {any} */ j) => [j.type, j.state, j.error?.code])));
        return complete && (await openJobs()) === 0;
      },
      {
        timeoutMs: 90_000,
        intervalMs: 1000,
        message: () => {
          const v = server.videos.get(videoId);
          return `the server to have the whole ${kind} recording (files ${JSON.stringify([...(v?.files.keys() ?? [])])}, segments ${v?.segments.length}, media ${v?.media?.length}, jobs ${lastJobs})`;
        },
      },
    );

    const v = /** @type {import('./fake-server.mjs').FakeVideo} */ (server.videos.get(videoId));
    const filesBytes = [...v.files.values()].reduce((sum, f) => sum + f.length, 0);
    const mediaBytes = v.media?.length ?? 0;
    const segmentBytes = new Map(v.segments.map((s) => [s.n, s.bytes])).values();
    return {
      kind,
      durationMs: /** @type {number} */ (rec?.durationMs ?? 0),
      stepCount,
      mediaBytes,
      filesBytes,
      fileNames: [...v.files.keys()],
      segments: v.segments.length,
      segmentBytes: [...segmentBytes].reduce((sum, n) => sum + n, 0),
      uploadedBytes: server.requests.reduce((sum, r) => sum + r.bytes, 0),
    };
  } finally {
    await context.close();
    await server.stop();
  }
}

test('SOP size: one scripted minute as video and as steps with narration, bytes at the server', async () => {
  test.setTimeout(360_000);
  const video = await runSop('video', ['--autoplay-policy=no-user-gesture-required']);
  const steps = await runSop('steps', ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']);

  /** @param {typeof video} r @param {number} stored @param {number} uploaded */
  const line = (r, stored, uploaded) => {
    const minutes = r.durationMs / 60_000;
    const perStep = steps.stepCount > 0 ? stored / steps.stepCount : 0;
    return (
      `SOP size [${r.kind}]: ${(r.durationMs / 1000).toFixed(1)} s, ${steps.stepCount} steps | ` +
      `stored ${(stored / MB).toFixed(2)} MB (media ${(r.mediaBytes / MB).toFixed(2)} + files ${(r.filesBytes / MB).toFixed(2)}) = ` +
      `${(stored / MB / minutes).toFixed(2)} MB per SOP-minute, ${Math.round(perStep)} bytes per step | ` +
      `uploaded ${(uploaded / MB).toFixed(2)} MB = ${(uploaded / MB / minutes).toFixed(2)} MB per SOP-minute, ` +
      `${Math.round(uploaded / Math.max(1, steps.stepCount))} bytes per step ` +
      `(transcript parts ${r.segments} x ${(r.segmentBytes / Math.max(1, r.segments) / MB).toFixed(2)} MB)`
    );
  };
  console.log(line(video, video.mediaBytes + video.filesBytes, video.uploadedBytes));
  console.log(line(steps, steps.mediaBytes + steps.filesBytes, steps.uploadedBytes));
  console.log(`SOP size: stored ratio video/steps = ${((video.mediaBytes + video.filesBytes) / Math.max(1, steps.mediaBytes + steps.filesBytes)).toFixed(1)}x, uploaded ratio = ${(video.uploadedBytes / Math.max(1, steps.uploadedBytes)).toFixed(1)}x`);

  // Steps with narration keep no media, but a Pattern, its pictures and the transcript.
  expect(steps.mediaBytes).toBe(0);
  expect(steps.fileNames).toEqual(expect.arrayContaining(['pattern.json', 'transcript.json', 'captions.vtt']));
  expect(steps.fileNames.filter((n) => n.startsWith('steps/')).length).toBeGreaterThanOrEqual(4);
  expect(steps.segments).toBeGreaterThanOrEqual(2);
  expect(video.mediaBytes).toBeGreaterThan(0);
  expect(steps.durationMs).toBeGreaterThan(55_000);
});
