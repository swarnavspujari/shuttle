// @ts-check
/**
 * Steps-only capture with narration (Shuttle 0.3.0): the microphone is heard for the transcript
 * only. Real pipeline against the fake server: the offscreen document opens the (fake) mic, cuts
 * 16 kHz WAV segments on the active clock, the jobs transcribe them and stitch the transcript.
 * No video and no audio file are kept.
 */

import { startFakeServer } from './fake-server.mjs';
import { expect, test } from './fixtures.js';
import { ask, configureServer, hook, message, openSender, recState, tabIdOf, videoRecord, waitForRec } from './recorder-driver.js';
import { delay, pollUntil } from './util.js';

test.use({ extraBrowserArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

/** @param {Record<string, unknown>} [o] */
const stepsOptions = (o = {}) => ({
  kind: 'steps', source: null, camera: false, cameraDeviceId: null, mic: true, micDeviceId: null,
  tabAudio: false, captureSteps: true, quality: 'standard', countdown: false, ...o,
});

/** @param {import('@playwright/test').Page} popup @param {string} videoId */
function readSteps(popup, videoId) {
  return popup.evaluate(async (id) => (await import(chrome.runtime.getURL('src/store/db.js'))).getSteps(id), videoId);
}

/** @param {import('@playwright/test').Page} popup @param {string} videoId @returns {Promise<string[]>} */
function filesOf(popup, videoId) {
  return popup.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle('videos')).getDirectoryHandle(id);
    /** @type {string[]} */
    const names = [];
    // @ts-ignore async iteration over a directory handle
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file') names.push(name);
      else for await (const [inner] of /** @type {any} */ (handle).entries()) names.push(`${name}/${inner}`);
    }
    return names;
  }, videoId);
}

test('narrated steps: segments on the active clock, transcript sent, no media and no audio file kept', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(120_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    const recording = await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    expect(recording?.kind).toBe('steps');
    expect(recording?.micOn).toBe(true);
    const wallStart = Date.now();
    await page.bringToFront();
    await delay(1500);
    await page.locator('#note').click();
    await page.keyboard.type('Before the pause');
    await delay(2500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'pause', reason: null });
    await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
    await delay(5000);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'resume', reason: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording again');
    await page.locator('#login').click();
    await delay(2500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
    const wallMs = Date.now() - wallStart;

    await pollUntil(
      async () => {
        await ask(popup, 'sw', 'sw/kick', { videoId });
        return server.videos.get(videoId)?.files.has('transcript.json');
      },
      { timeoutMs: 30_000, intervalMs: 1000, message: 'the transcript on the server' },
    );
    const v = /** @type {import('./fake-server.mjs').FakeVideo} */ (server.videos.get(videoId));
    const rec = await videoRecord(popup, videoId);
    const steps = await readSteps(popup, videoId);

    // A steps video: no media, no upload, no audio file left on this computer.
    expect(v.kind).toBe('steps');
    expect(v.media).toBeNull();
    expect(v.uploads.size).toBe(0);
    expect(await filesOf(popup, videoId)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^original\.|^audio\//)]));

    // Segments follow the active clock: the pause closed the first one, nothing is counted while
    // paused, and the next starts where the first ended.
    const parts = [...v.segments].sort((a, b) => a.n - b.n);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts[0]?.startMs).toBe(0);
    for (let i = 1; i < parts.length; i += 1) {
      expect(Math.abs((parts[i]?.startMs ?? 0) - ((parts[i - 1]?.startMs ?? 0) + (parts[i - 1]?.durationMs ?? 0)))).toBeLessThan(2);
    }
    const spoken = parts.reduce((sum, p) => sum + p.durationMs, 0);
    console.log(`narration clock: parts ${JSON.stringify(parts.map((p) => [p.startMs, p.durationMs]))}, spoken ${spoken} ms, record ${rec?.durationMs} ms, wall ${wallMs} ms, last step at ${JSON.stringify(steps.map((/** @type {Record<string, any>} */ st) => st['timestampMs']))}`);
    expect(spoken).toBeLessThan(wallMs - 4500);
    expect(Math.abs(spoken - (rec?.durationMs ?? 0))).toBeLessThan(60);
    const last = /** @type {Record<string, any>} */ (steps[steps.length - 1]);
    expect(last['timestampMs']).toBeGreaterThanOrEqual((parts[1]?.startMs ?? 0) - 50);
    expect(last['timestampMs']).toBeLessThanOrEqual((rec?.durationMs ?? 0) + 50);

    // The transcript on the server is the stitched, absolute-time one.
    const transcript = JSON.parse(/** @type {Buffer} */ (v.files.get('transcript.json')).toString('utf8'));
    expect(transcript.cues.map((/** @type {{ text: string }} */ c) => c.text)).toEqual(parts.map((p) => `Narration part ${p.n}`));
    expect(transcript.cues[1].startMs).toBe((parts[1]?.startMs ?? 0) + 500);
    expect(v.files.get('captions.vtt')?.toString('utf8')).toContain('Narration part 0');
    // The record of this computer knows about the narration (the review page shows the tab).
    expect(rec?.transcript?.wanted).toBe(true);
    expect(rec?.mimeType).toBeNull();
  } finally {
    await server.stop();
  }
});

test('narrated steps recorded while the server is unreachable are sent, with their transcript, when it is back', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(150_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    server.setOffline(true);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await page.bringToFront();
    await delay(1500);
    await page.locator('#note').click();
    await page.keyboard.type('Offline narration');
    await delay(1500);
    await page.locator('#login').click();
    await delay(2500);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
    expect((await videoRecord(popup, videoId))?.remote).toBeNull();
    expect(server.videos.size).toBe(0);

    server.setOffline(false);
    let jobs = '';
    await pollUntil(
      async () => {
        await ask(popup, 'sw', 'sw/kick', { videoId });
        jobs = await popup.evaluate(async () => JSON.stringify((await (await import(chrome.runtime.getURL('src/store/db.js'))).listJobs()).map((/** @type {any} */ j) => [j.type, j.state, j.error?.code])));
        const v = server.videos.get(videoId);
        return Boolean(v?.files.has('transcript.json') && v.files.has('pattern.json'));
      },
      {
        timeoutMs: 90_000,
        intervalMs: 1500,
        message: () => `the narrated steps and their transcript on the server (jobs ${jobs}, files ${JSON.stringify([...(server.videos.get(videoId)?.files.keys() ?? [])])}, segments ${server.videos.get(videoId)?.segments.length})`,
      },
    );
    const v = /** @type {import('./fake-server.mjs').FakeVideo} */ (server.videos.get(videoId));
    expect(v.kind).toBe('steps');
    expect(v.segments.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(/** @type {Buffer} */ (v.files.get('transcript.json')).toString('utf8')).cues.length).toBeGreaterThanOrEqual(1);
  } finally {
    await server.stop();
  }
});

test('narrated steps survive the document dying mid-capture: the parts that reached the disk become the transcript', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(120_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await page.bringToFront();
    await delay(1500);
    await page.locator('#note').click();
    await page.keyboard.type('Before the crash');
    await delay(1000);
    await page.locator('#login').click();
    await delay(1500);
    // A pause closes the open part, so one part is on the disk when the document goes away.
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'pause', reason: null });
    await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
    await delay(1500);
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await ask(popup, 'sw', 'sw/ensure-offscreen');
    const rec = await pollUntil(async () => {
      const r = await videoRecord(popup, videoId);
      return r?.state === 'recovered' ? r : null;
    }, { message: 'recovered record' });
    expect(rec.durationMs).toBeGreaterThan(2000);
    await pollUntil(
      async () => {
        await ask(popup, 'sw', 'sw/kick', { videoId });
        return server.videos.get(videoId)?.files.has('transcript.json');
      },
      { timeoutMs: 30_000, intervalMs: 1000, message: 'the transcript after recovery' },
    );
    const v = /** @type {import('./fake-server.mjs').FakeVideo} */ (server.videos.get(videoId));
    expect(v.segments.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(/** @type {Buffer} */ (v.files.get('transcript.json')).toString('utf8')).cues.length).toBeGreaterThanOrEqual(1);
  } finally {
    await server.stop();
  }
});

test('a part stored just before the document died, with its transcribe job never queued, is still transcribed after recovery', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(120_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await page.bringToFront();
    await delay(1500);
    await page.locator('#note').click();
    await page.keyboard.type('Before the crash');
    await delay(1000);
    await page.locator('#login').click();
    await delay(1500);
    // The server cannot be reached while the part closes, so its audio waits on the disk.
    server.setOffline(true);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'pause', reason: null });
    await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
    const stored = await pollUntil(
      () => popup.evaluate(async (id) => {
        const db = await import(chrome.runtime.getURL('src/store/db.js'));
        const parts = (await db.getSegments(id)).filter((/** @type {any} */ p) => p.state !== 'done');
        return parts.length > 0 ? parts.length : null;
      }, videoId),
      { message: 'a stored part' },
    );
    expect(stored).toBeGreaterThanOrEqual(1);
    // The document died between storing the part and queuing its `transcribe`.
    await popup.evaluate(async (id) => {
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      for (const job of await db.listJobs(id)) if (job.type === 'transcribe') await db.deleteJob(job.id);
    }, videoId);
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    server.setOffline(false);
    await ask(popup, 'sw', 'sw/ensure-offscreen');
    await pollUntil(async () => ((await videoRecord(popup, videoId))?.state === 'recovered' ? true : null), { message: 'recovered record' });
    await pollUntil(
      async () => {
        await ask(popup, 'sw', 'sw/kick', { videoId });
        return server.videos.get(videoId)?.files.has('transcript.json');
      },
      { timeoutMs: 30_000, intervalMs: 1000, message: 'the transcript after recovery' },
    );
    const v = /** @type {import('./fake-server.mjs').FakeVideo} */ (server.videos.get(videoId));
    expect(v.segments.length).toBeGreaterThanOrEqual(1);
  } finally {
    await server.stop();
  }
});

/** @param {import('@playwright/test').Page} popup */
const probeClosed = (popup) =>
  pollUntil(
    async () => {
      const state = /** @type {{ liveTracks: number, openContexts: number }} */ (await hook(popup, 'probeState'));
      return state.liveTracks === 0 && state.openContexts === 0;
    },
    { message: 'every microphone track ended and every audio context closed' },
  );

test('stopped while paused: the transcript is still sent (the last part finished before Stop)', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(90_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);
    const { sessionId, videoId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    await waitForRec(popup, (r) => r?.state === 'recording', 'recording');
    await page.bringToFront();
    await delay(1500);
    await page.locator('#note').click();
    await page.keyboard.type('Then I pause');
    await delay(1000);
    await page.locator('#login').click();
    await delay(1000);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'pause', reason: null });
    await waitForRec(popup, (r) => r?.state === 'paused', 'paused');
    // The part closed at the pause is transcribed while the recording is still "recording" on disk.
    await pollUntil(() => server.videos.get(videoId)?.segments.length, { timeoutMs: 20_000, message: 'the part on the server' });
    await delay(1000);
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'stop', reason: 'stopped' });
    await waitForRec(popup, (r) => r === null, 'idle');
    await pollUntil(
      async () => {
        await ask(popup, 'sw', 'sw/kick', { videoId });
        return server.videos.get(videoId)?.files.has('transcript.json');
      },
      { timeoutMs: 30_000, intervalMs: 1000, message: 'the transcript after Stop while paused' },
    );
    expect(server.videos.get(videoId)?.files.get('captions.vtt')?.toString('utf8')).toContain('Narration part 0');
    await probeClosed(popup);
  } finally {
    await server.stop();
  }
});

test('the microphone is closed after Stop, after Delete and after a cancel while it is still opening', async ({ context, extensionId, serviceWorker }) => {
  test.setTimeout(120_000);
  const server = await startFakeServer({ cues: true });
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    const url = `${server.origin}/pages/login.html`;
    await page.goto(url);
    const tabId = await tabIdOf(serviceWorker, url);
    const popup = await openSender(context, extensionId, 'popup');
    await configureServer(popup, server);

    await ask(popup, 'sw', 'sw/ensure-offscreen');
    for (const end of /** @type {const} */ (['stop', 'discard'])) {
      await hook(popup, 'probeReset');
      const { sessionId } = await ask(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
      await waitForRec(popup, (r) => r?.state === 'recording' && r.micOn === true, 'recording with the mic');
      expect((/** @type {{ liveTracks: number }} */ (await hook(popup, 'probeState'))).liveTracks).toBeGreaterThan(0);
      await delay(1000);
      await ask(popup, 'offscreen', 'off/command', { sessionId, command: end, reason: end === 'stop' ? 'stopped' : null });
      await waitForRec(popup, (r) => r === null, `idle after ${end}`);
      await probeClosed(popup);
    }

    // Cancelled while the microphone opens (it takes 1.5 s here): it must still be closed, and
    // nothing of the recording is kept.
    await hook(popup, 'probeReset');
    await hook(popup, 'probeDelay', 1500);
    const starting = message(popup, 'sw', 'sw/rec-start', { options: stepsOptions(), tabId, streamId: null });
    const { sessionId, videoId } = await pollUntil(
      async () => {
        const rec = /** @type {{ rec: { state: string, sessionId: string, videoId: string }|null }} */ (await hook(popup, 'state')).rec;
        return rec?.state === 'starting' ? rec : null;
      },
      { message: 'the capture to be starting' },
    );
    await ask(popup, 'offscreen', 'off/command', { sessionId, command: 'discard', reason: null });
    await starting;
    await hook(popup, 'probeDelay', 0);
    // The slow microphone arrived after the discard and was closed again.
    expect((/** @type {{ opened: number }} */ (await hook(popup, 'probeState'))).opened).toBe(1);
    await probeClosed(popup);
    expect(await videoRecord(popup, videoId)).toBeNull();
    expect(await recState(popup)).toBeNull();
  } finally {
    await server.stop();
  }
});
