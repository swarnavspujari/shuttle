// @ts-check
/**
 * Helpers for the recorder specs (`e2e/record-*.spec.js`). They drive the extension with the same
 * messages the popup, the control window and the frames send, from inert pages of the test copy
 * whose sender kind is "popup" or "recorder" (see e2e/build-extension.mjs), and inspect what was
 * stored in the extension's IndexedDB and origin private file system.
 */

import { pollUntil } from './util.js';

/** @typedef {import('@playwright/test').BrowserContext} BrowserContext */
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('./fake-server.mjs').FakeServer} FakeServer */

/**
 * @param {BrowserContext} context
 * @param {string} extensionId
 * @param {'popup'|'recorder'} kind
 * @returns {Promise<Page>} An inert extension page that sends as `kind`.
 */
export async function openSender(context, extensionId, kind) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/${kind}/e2e-blank.html`);
  return page;
}

/**
 * Sends one protocol message and returns the raw reply.
 * @param {Page} page
 * @param {'sw'|'offscreen'} target
 * @param {string} type
 * @param {Record<string, unknown>} [fields]
 * @returns {Promise<Record<string, any>>}
 */
export function message(page, target, type, fields = {}) {
  return page.evaluate(
    ({ target, type, fields }) => chrome.runtime.sendMessage({ ...fields, v: 1, target, type }),
    { target, type, fields },
  );
}

/**
 * Sends a message and fails the test on an error reply.
 * @param {Page} page
 * @param {'sw'|'offscreen'} target
 * @param {string} type
 * @param {Record<string, unknown>} [fields]
 * @returns {Promise<Record<string, any>>}
 */
export async function ask(page, target, type, fields = {}) {
  const reply = await message(page, target, type, fields);
  if (!reply || reply['ok'] !== true) throw new Error(`${type} failed: ${JSON.stringify(reply)}`);
  return reply;
}

/**
 * Calls a test hook in the offscreen document (e2e/copy/src/offscreen/e2e-hooks.js).
 * @param {Page} page
 * @param {string} name
 * @param {...unknown} args
 * @returns {Promise<unknown>}
 */
export async function hook(page, name, ...args) {
  const reply = await page.evaluate(
    ({ name, args }) => chrome.runtime.sendMessage({ shuttleTestHook: name, args }),
    { name, args },
  );
  if (!reply || reply.ok !== true) throw new Error(`hook ${name} failed: ${JSON.stringify(reply)}`);
  return reply.result;
}

/**
 * @param {Page} page
 * @returns {Promise<Record<string, any>|null>} `rec` from chrome.storage.session.
 */
export async function recState(page) {
  return page.evaluate(async () => (await chrome.storage.session.get('rec'))['rec'] ?? null);
}

/**
 * Waits until `rec` passes `test`.
 * @param {Page} page
 * @param {(rec: Record<string, any>|null) => boolean} test
 * @param {string} what
 * @param {number} [timeoutMs]
 * @returns {Promise<Record<string, any>|null>}
 */
export async function waitForRec(page, test, what, timeoutMs = 10_000) {
  /** @type {Record<string, any>|null} */
  let last = null;
  await pollUntil(
    async () => {
      last = await recState(page);
      return test(last);
    },
    { timeoutMs, message: () => `rec: ${what} (last ${JSON.stringify(last)})` },
  );
  return last;
}

/**
 * Stores the fake server as the configured server, as setup would (origin and owner key).
 * @param {Page} page An extension page.
 * @param {FakeServer} server
 */
export async function configureServer(page, server) {
  await page.evaluate(
    async ({ origin, key }) => {
      await chrome.storage.local.set({ server: { origin, connectedAt: Date.now() } });
      const db = await import(chrome.runtime.getURL('src/store/db.js'));
      await db.setSecret('ownerKey', key);
      await db.setSecret('serverOrigin', origin);
    },
    { origin: server.origin, key: server.ownerKey },
  );
}

/**
 * @param {Page} page
 * @param {string} videoId
 * @returns {Promise<Record<string, any>|null>} The VideoRecord.
 */
export function videoRecord(page, videoId) {
  return page.evaluate(async (id) => {
    const db = await import(chrome.runtime.getURL('src/store/db.js'));
    return db.getVideo(id);
  }, videoId);
}

/**
 * The tab id of the first tab whose URL starts with `prefix`.
 * @param {import('@playwright/test').Worker} serviceWorker
 * @param {string} prefix
 * @returns {Promise<number>}
 */
export async function tabIdOf(serviceWorker, prefix) {
  return pollUntil(
    () =>
      serviceWorker.evaluate(async (p) => {
        const tabs = await chrome.tabs.query({});
        return tabs.find((t) => (t.url ?? '').startsWith(p))?.id ?? null;
      }, prefix),
    { message: `a tab at ${prefix}` },
  );
}

/**
 * @typedef {Object} MediaReport
 * @property {string} name
 * @property {number} size
 * @property {number} durationS Duration the player reports (after a seek to the end when the file
 *   has no duration in its header).
 * @property {boolean} headerDuration True when the duration was known without seeking to the end.
 * @property {boolean} seeked True when a seek to the middle landed within 0.5 s.
 * @property {number} width
 * @property {number} height
 * @property {number} audioRmsDb RMS of the decoded audio in dBFS (-Infinity: no audio).
 * @property {number} audioDurationS
 * @property {number} decodedFrames Frames decoded while playing the whole file (when asked).
 * @property {string} codec The video codec (mediabunny's name: `avc`, `vp9`, …).
 * @property {string} audioCodec The audio codec (`aac`, `opus`, …; empty: no audio track).
 * @property {boolean} remuxed True when the player was given an MP4 copy of the file: Chrome
 *   cannot seek in H.264 recorded in WebM (no index), so such a file is copied into MP4 first,
 *   packet for packet, like the tidy pass does.
 * @property {number[][]} samples RGB at the asked points, per asked time.
 * @property {string} sha256
 */

/**
 * Loads a stored file of a video in a `<video>` element of an extension page and reports what it
 * contains. `size` and `sha256` are of the stored file.
 * @param {Page} page An extension page.
 * @param {string} videoId
 * @param {{ file?: string, times?: number[], points?: [number, number][], play?: boolean }} [o]
 *   `points` are fractions of the frame size; `times` seconds; `play` plays the file through to
 *   count decoded frames.
 * @returns {Promise<MediaReport>}
 */
export function inspectMedia(page, videoId, o = {}) {
  return page.evaluate(
    async ({ videoId, file, times, points, play }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('videos')).getDirectoryHandle(videoId);
      /** @type {File|null} */
      let data = null;
      for (const name of file ? [file] : ['original.mp4', 'original.webm']) {
        try {
          data = await (await dir.getFileHandle(name)).getFile();
          break;
        } catch {
          // Try the next name.
        }
      }
      if (!data) throw new Error('no media file');
      const bytes = await data.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');

      const mb = await import(chrome.runtime.getURL('vendor/mediabunny.js'));
      /** @type {Blob} */
      let playable = data;
      let codec = '';
      let audioCodec = '';
      let remuxed = false;
      {
        const input = new mb.Input({ source: new mb.BlobSource(data), formats: mb.ALL_FORMATS });
        const track = await input.getPrimaryVideoTrack();
        codec = track?.codec ?? '';
        audioCodec = (await input.getPrimaryAudioTrack())?.codec ?? '';
        if (codec === 'avc' && data.name.endsWith('.webm')) {
          const target = new mb.BufferTarget();
          const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
          const conversion = await mb.Conversion.init({ input, output, tracks: 'primary', showWarnings: false });
          await conversion.execute();
          playable = new Blob([target.buffer], { type: 'video/mp4' });
          remuxed = true;
        }
        input.dispose();
      }

      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(playable);
      document.body.append(video);
      /** @param {string} name @param {number} [ms] */
      const once = (name, ms = 5000) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timeout waiting for ${name}`)), ms);
          video.addEventListener(name, () => (clearTimeout(timer), resolve(undefined)), { once: true });
          video.addEventListener('error', () => (clearTimeout(timer), reject(new Error(`video error ${video.error?.message}`))), { once: true });
        });
      await once('loadedmetadata');
      const headerDuration = Number.isFinite(video.duration);
      if (!headerDuration) {
        video.currentTime = 1e6;
        await once('seeked');
        video.currentTime = 0;
        await once('seeked');
      }
      const durationS = video.duration;
      const middle = durationS / 2;
      video.currentTime = middle;
      await once('seeked');
      const seeked = Math.abs(video.currentTime - middle) < 0.5;

      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
      /** @type {number[][]} */
      const samples = [];
      for (const t of times) {
        video.currentTime = t;
        await once('seeked');
        await Promise.race([
          new Promise((r) => video.requestVideoFrameCallback(() => r(undefined))),
          new Promise((r) => setTimeout(r, 300)),
        ]);
        ctx.drawImage(video, 0, 0);
        for (const [fx, fy] of points) {
          const x = Math.min(canvas.width - 1, Math.round(fx * canvas.width));
          const y = Math.min(canvas.height - 1, Math.round(fy * canvas.height));
          const px = ctx.getImageData(x, y, 1, 1).data;
          samples.push([px[0] ?? 0, px[1] ?? 0, px[2] ?? 0]);
        }
      }

      let decodedFrames = 0;
      if (play) {
        video.currentTime = 0;
        await once('seeked');
        const before = video.getVideoPlaybackQuality().totalVideoFrames;
        await video.play();
        await once('ended', (durationS + 5) * 1000);
        decodedFrames = video.getVideoPlaybackQuality().totalVideoFrames - before;
      }

      let audioRmsDb = -Infinity;
      let audioDurationS = 0;
      try {
        const audio = await new AudioContext().decodeAudioData(bytes.slice(0));
        const ch = audio.getChannelData(0);
        let sum = 0;
        for (const s of ch) sum += s * s;
        const rms = Math.sqrt(sum / Math.max(1, ch.length));
        audioRmsDb = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
        audioDurationS = audio.duration;
      } catch {
        // No decodable audio track.
      }
      return {
        name: data.name,
        size: data.size,
        durationS,
        headerDuration,
        seeked,
        width: video.videoWidth,
        height: video.videoHeight,
        audioRmsDb,
        audioDurationS,
        decodedFrames,
        samples,
        sha256,
        codec,
        audioCodec,
        remuxed,
      };
    },
    { videoId, file: o.file ?? null, times: o.times ?? [], points: o.points ?? [], play: o.play ?? false },
  );
}

/**
 * Stops the extension's service worker the way Chrome stops an idle worker, and waits until
 * DevTools reports it stopped.
 * @param {BrowserContext} context
 * @param {Page} page An extension page (the DevTools session is opened on it).
 * @returns {Promise<void>}
 */
export async function stopServiceWorker(context, page) {
  const cdp = await context.newCDPSession(page);
  let stopped = false;
  cdp.on('ServiceWorker.workerVersionUpdated', (event) => {
    if (event.versions.some((v) => v.scriptURL.endsWith('/src/sw/service-worker.js') && v.runningStatus === 'stopped')) {
      stopped = true;
    }
  });
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await pollUntil(() => stopped, { message: 'the service worker to stop' });
  await cdp.detach();
}

/** @returns {Record<string, unknown>} RecOptions for a tab recording without camera or mic. */
export function tabOptions(overrides = {}) {
  return {
    kind: 'video',
    source: 'tab',
    camera: false,
    cameraDeviceId: null,
    mic: false,
    micDeviceId: null,
    tabAudio: true,
    captureSteps: false,
    quality: 'standard',
    countdown: false,
    keepHere: false,
    ...overrides,
  };
}
