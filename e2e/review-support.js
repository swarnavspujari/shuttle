// @ts-check
/**
 * Support for the review and library specs (B5).
 *
 * - `prepareBuild()` makes the shared test copy of the extension complete for these pages (it copies
 *   `vendor/`; the e2e build copies only `src/` and `icons/`).
 * - `recordTestVideo()` records a real video in the page: a canvas that changes color every
 *   second (with the second's number on it) and a 440 Hz tone, through MediaRecorder.
 * - `seedVideo()` puts a video into IndexedDB and OPFS the way the recorder leaves it.
 */

import { existsSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionDir } from './fixtures.js';

/** @typedef {import('@playwright/test').Page} Page */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

/** @type {Promise<void>|null} */
let prepared = null;

/** Completes the shared test copy once per worker process: it copies `vendor/` (the e2e build copies only `src/` and `icons/`). */
export function prepareBuild() {
  prepared ??= (async () => {
    const dir = extensionDir();
    if (!existsSync(path.join(dir, 'vendor', 'mediabunny.js'))) {
      await cp(path.join(REPO, 'vendor'), path.join(dir, 'vendor'), { recursive: true });
    }
  })();
  return prepared;
}

/** Chromium switches the review specs need. */
export const REVIEW_BROWSER_ARGS = [
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-ui-for-media-stream',
];

/** The colors of the test video, one per second (index = whole second of the original). */
export const SECOND_COLORS = [
  [230, 30, 30],
  [30, 200, 30],
  [30, 60, 230],
  [230, 210, 30],
  [210, 30, 210],
  [30, 210, 210],
  [240, 240, 240],
  [120, 60, 20],
];

/**
 * Records `seconds` of the test video in `page` (an extension page).
 * @param {Page} page
 * @param {{ seconds?: number, mimeType: string, width?: number, height?: number, steady?: boolean }} o
 *   `steady`: wait for the encoder before the colours start and keep each colour for a whole
 *   second of the page's time, however busy the machine (see below). The file's seconds then do
 *   not match the colours' numbers: the first colour lasts as long as the wait, so look the
 *   colours up in the file. Without it the colours follow the clock from `recorder.start()`, which
 *   on a busy machine puts the video up to a second ahead of the file's timeline, and skips a
 *   colour when the page stalls.
 * @returns {Promise<{ base64: string, mimeType: string, durationMs: number, width: number, height: number }>}
 */
export async function recordTestVideo(page, o) {
  return page.evaluate(
    async ({ seconds, mimeType, width, height, colors, steady }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
      const stream = canvas.captureStream(30);
      const audio = new AudioContext();
      await audio.resume();
      const osc = audio.createOscillator();
      osc.frequency.value = 440;
      const gain = audio.createGain();
      gain.gain.value = 0.3;
      const dest = audio.createMediaStreamDestination();
      osc.connect(gain).connect(dest);
      osc.start();
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_000_000 });
      /** @type {Blob[]} */
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      // Colour `second`, `t` ms into it.
      const draw = (/** @type {number} */ second, /** @type {number} */ t) => {
        const [r, g, b] = /** @type {number[]} */ (colors[Math.min(second, colors.length - 1)]);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = 'rgba(0,0,0,0.8)';
        ctx.font = `bold ${Math.round(height / 4)}px sans-serif`;
        ctx.fillText(`${second}.${Math.floor(t / 100)}`, 20, height - 20);
      };
      draw(0, 0);
      const recordingStarted = performance.now();
      if (steady) {
        // The encoder takes a while to hand over its first frame (up to 3 s on a busy machine, MP4
        // most), and the file's timeline starts there, not at `recorder.start()`. So the colours
        // only start to change once data has come out: until then the first colour is held.
        let warm = true;
        recorder.addEventListener('dataavailable', (e) => { if (e.data.size > 0) warm = false; });
        recorder.start(100);
        const warmUntil = performance.now() + 5000;
        // A canvas stream sends a frame only when the canvas is painted: keep painting.
        await new Promise((resolve) => {
          const hold = () => {
            draw(0, 0);
            if (!warm || performance.now() > warmUntil) resolve(undefined);
            else requestAnimationFrame(hold);
          };
          requestAnimationFrame(hold);
        });
        // Each colour is shown for a second, counted from when it was first painted, so a stalled
        // page makes a colour longer and never skips one.
        let second = 0;
        let since = performance.now();
        await new Promise((resolve) => {
          const tick = () => {
            const now = performance.now();
            if (now - since >= 1000) {
              second += 1;
              since = now;
            }
            if (second >= seconds) {
              resolve(undefined);
              return;
            }
            draw(second, now - since);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      } else {
        const started = performance.now();
        recorder.start(1000);
        await new Promise((resolve) => {
          const tick = () => {
            const t = performance.now() - started;
            draw(Math.floor(t / 1000), t % 1000);
            if (t >= seconds * 1000) resolve(undefined);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.stop();
      await stopped;
      osc.stop();
      await audio.close();
      for (const track of stream.getTracks()) track.stop();
      const blob = new Blob(chunks, { type: mimeType.split(';')[0] });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      // `durationMs`: the colours' seconds; with `steady` the whole recording, which is longer.
      return { base64: btoa(binary), mimeType: blob.type, durationMs: steady ? Math.round(performance.now() - recordingStarted) : seconds * 1000, width, height };
    },
    {
      seconds: o.seconds ?? 6,
      mimeType: o.mimeType,
      width: o.width ?? 640,
      height: o.height ?? 360,
      colors: SECOND_COLORS,
      steady: o.steady ?? false,
    },
  );
}

/**
 * The first MediaRecorder type of `types` that this Chromium supports.
 * @param {Page} page
 * @param {string[]} types
 * @returns {Promise<string|null>}
 */
export async function supportedRecorderType(page, types) {
  return page.evaluate((list) => list.find((t) => MediaRecorder.isTypeSupported(t)) ?? null, types);
}

/** A video id in the contract format (`v_` + 22 base64url characters). */
export function testVideoId(n = 1) {
  return `v_${String(n).padStart(4, '0')}AAAAAAAAAAAAAAAAAA`.slice(0, 24);
}

/**
 * A complete VideoRecord (contracts 8.3) with test defaults.
 * @param {Record<string, any>} over
 * @returns {Record<string, any>}
 */
export function videoRecord(over) {
  return {
    id: testVideoId(1),
    kind: 'video',
    source: 'tab',
    title: 'Create an R2 bucket',
    titleEdited: false,
    createdAt: Date.now() - 60_000,
    state: 'ready',
    stopReason: 'stopped',
    warnings: [],
    mimeType: 'video/webm',
    durationMs: 6000,
    width: 640,
    height: 360,
    bytes: 0,
    edits: { trimStartMs: 0, trimEndMs: null, cuts: [] },
    editsVersion: 0,
    finalEditsVersion: 0,
    viewport: { width: 1440, height: 900, devicePixelRatio: 1 },
    remote: null,
    transcript: { wanted: true, done: 0, total: 0, state: 'none' },
    patternVersion: 0,
    sentPatternVersion: 0,
    ...over,
  };
}

/**
 * Writes records and files the way the recorder leaves them. Runs in an extension page.
 * @param {Page} page
 * @param {{ video: Record<string, any>, files?: Record<string, string>, steps?: Record<string, any>[],
 *   segments?: Record<string, any>[], shots?: { file: string, label: string, color: string }[] }} seed
 *   `files`: OPFS name → base64. `shots`: step screenshots drawn in the page.
 */
export async function seedVideo(page, seed) {
  await page.evaluate(async (s) => {
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    /** @param {string} store @param {any} value */
    const put = (store, value) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(value);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    await put('videos', s.video);
    for (const step of s.steps ?? []) await put('steps', step);
    for (const seg of s.segments ?? []) await put('segments', seg);
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('videos', { create: true });
    dir = await dir.getDirectoryHandle(s.video.id, { create: true });
    /** @param {string} name @param {Blob} blob */
    const write = async (name, blob) => {
      let d = dir;
      const parts = name.split('/');
      for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
      const w = await (await d.getFileHandle(/** @type {string} */ (parts.at(-1)), { create: true })).createWritable();
      await w.write(blob);
      await w.close();
    };
    for (const [name, b64] of Object.entries(s.files ?? {})) {
      await write(name, new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    }
    for (const shot of s.shots ?? []) {
      const c = new OffscreenCanvas(1440, 900);
      const g = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
      g.fillStyle = '#f3f4f6';
      g.fillRect(0, 0, 1440, 900);
      g.fillStyle = '#1f2937';
      g.fillRect(0, 0, 1440, 64);
      g.fillStyle = '#ffffff';
      g.font = 'bold 28px sans-serif';
      g.fillText('Cloud dashboard', 32, 42);
      g.fillStyle = '#ffffff';
      g.fillRect(260, 140, 920, 620);
      g.strokeStyle = '#d1d5db';
      g.strokeRect(260, 140, 920, 620);
      g.fillStyle = '#111827';
      g.font = 'bold 36px sans-serif';
      g.fillText(shot.label, 300, 210);
      g.fillStyle = '#6b7280';
      g.font = '24px sans-serif';
      g.fillText('Region: Western Europe · Storage class: Standard', 300, 270);
      g.fillStyle = '#111827';
      g.font = 'bold 30px sans-serif';
      g.fillText('Customer: Jane Example', 560, 462);
      g.fillStyle = shot.color;
      g.fillRect(300, 640, 240, 64);
      g.strokeStyle = '#2357c4';
      g.lineWidth = 6;
      g.strokeRect(292, 632, 256, 80);
      await write(shot.file, await c.convertToBlob({ type: 'image/webp', quality: 0.9 }));
    }
  }, seed);
}

/**
 * Reads a video record from IndexedDB.
 * @param {Page} page
 * @param {string} id
 * @returns {Promise<Record<string, any>|null>}
 */
export async function readVideo(page, id) {
  return page.evaluate(async (videoId) => {
    const { openDb } = await import(chrome.runtime.getURL('src/store/db.js'));
    const db = await openDb();
    return new Promise((resolve) => {
      const r = db.transaction('videos').objectStore('videos').get(videoId);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => resolve(null);
    });
  }, id);
}

/**
 * Renders the whole original again as a stand-in for the tidy pass (B2), so `final.*` is a
 * seekable file on the same timeline.
 * @param {Page} page
 * @param {string} base64
 * @param {string} mimeType
 * @param {{ startMs: number, endMs: number }[]} kept
 * @returns {Promise<{ base64: string, size: number, durationMs: number }>}
 */
export async function renderInPage(page, base64, mimeType, kept) {
  return page.evaluate(async ({ b64, type, ranges }) => {
    const { renderEdited } = await import(chrome.runtime.getURL('src/review/materialize.js'));
    const original = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
    const out = await renderEdited(original, ranges);
    const bytes = new Uint8Array(await out.blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(binary), size: bytes.length, durationMs: out.durationMs };
  }, { b64: base64, type: mimeType, ranges: kept });
}

/** The origin of the fake server in these specs. */
export const FAKE_ORIGIN = 'https://shuttle.example.workers.dev';

/** The owner key the specs save for the fake server (the shape the real client checks). */
export const FAKE_OWNER_KEY = `shk_${'A'.repeat(43)}`;

/**
 * @typedef {Object} FakeServerState
 * @property {boolean} offline Connections are refused.
 * @property {Record<string, any>} videos VideoInfo by id.
 * @property {{ method: string, path: string, body: any }[]} requests
 * @property {{ removeMediaAfterDays: number|null, preview: Record<string, { videos: number, bytes: number }>, previewDelayMs?: number }} [settings]
 *   Set it to pretend to be a 0.3 server with the "remove videos after" rule; without it
 *   `/api/settings` answers 404, like a 0.2 server.
 */

/** @type {WeakMap<import('@playwright/test').BrowserContext, FakeServerState>} */
const fakeServers = new WeakMap();

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, accept',
  'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
};

/**
 * Connects a fake server: the real `src/net` client talks to `FAKE_ORIGIN`, and the browser
 * context answers those requests from `videos` (routes: health, me, list, get, PATCH, revoke,
 * new link, delete). The address and key are saved the way the setup page saves them.
 * @param {Page} page An extension page.
 * @param {Record<string, any>[]} videos VideoInfo objects.
 * @param {{ offline?: boolean }} [o]
 */
export async function connectFakeServer(page, videos, o = {}) {
  const context = page.context();
  /** @type {FakeServerState} */
  const state = { offline: !!o.offline, videos: Object.fromEntries(videos.map((v) => [v.id, v])), requests: [] };
  const first = !fakeServers.has(context);
  fakeServers.set(context, state);
  if (first) {
    await context.route(`${FAKE_ORIGIN}/**`, async (route) => {
      const st = /** @type {FakeServerState} */ (fakeServers.get(context));
      const req = route.request();
      if (st.offline) return route.abort('connectionrefused');
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const url = new URL(req.url());
      const method = req.method();
      const parts = url.pathname.split('/').slice(3); // after /api/videos
      /** @type {any} */
      let body = null;
      try {
        body = req.postData() ? JSON.parse(/** @type {string} */ (req.postData())) : null;
      } catch {
        body = null;
      }
      /** @param {number} status @param {unknown} json */
      const send = (status, json) =>
        route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: json === undefined ? '' : JSON.stringify(json) });
      if (url.pathname === '/api/health') return send(200, { name: 'shuttle', version: '0.1.0', apiVersion: 1 });
      if (url.pathname === '/api/me') {
        return send(200, {
          apiVersion: 1,
          usage: { bytes: 0, videos: Object.keys(st.videos).length, capBytes: 9_000_000_000, maxVideoBytes: 4_000_000_000 },
          ai: { secondsToday: 0, dailySeconds: 10_800, resetAt: new Date(Date.now() + 86_400_000).toISOString() },
          limits: { partSize: 8_388_608, maxDurationMs: 7_200_000 },
        });
      }
      if (url.pathname === '/api/settings' || url.pathname === '/api/settings/preview') {
        if (!st.settings) return send(404, { error: { code: 'E_NOT_FOUND', message: 'Not found' } });
        st.requests.push({ method, path: url.pathname + url.search, body });
        if (url.pathname === '/api/settings/preview') {
          const days = url.searchParams.get('days') ?? '';
          if (st.settings.previewDelayMs) await new Promise((done) => setTimeout(done, st.settings?.previewDelayMs));
          return send(200, { removeMediaAfterDays: Number(days), ...(st.settings.preview[days] ?? { videos: 0, bytes: 0 }) });
        }
        if (method === 'PATCH') st.settings.removeMediaAfterDays = body.removeMediaAfterDays;
        return send(200, { removeMediaAfterDays: st.settings.removeMediaAfterDays });
      }
      if (!url.pathname.startsWith('/api/videos')) return send(404, { error: { code: 'E_NOT_FOUND', message: 'Not found' } });
      st.requests.push({ method, path: url.pathname, body });
      if (parts.length === 0 && method === 'GET') {
        const list = Object.values(st.videos).sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1));
        return send(200, { videos: list, nextCursor: null });
      }
      const id = decodeURIComponent(parts[0] ?? '');
      const v = st.videos[id];
      if (method === 'DELETE') {
        delete st.videos[id];
        return route.fulfill({ status: 204, headers: CORS });
      }
      if (!v) return send(404, { error: { code: 'E_NOT_FOUND', message: 'Not found' } });
      if (parts.length === 1 && method === 'GET') return send(200, v);
      if (parts.length === 1 && method === 'PATCH') {
        if (body && 'title' in body) v.title = body.title;
        if (body && 'password' in body) v.hasPassword = body.password !== null;
        if (body && 'expiresAt' in body) v.expiresAt = body.expiresAt;
        if (body && 'allowDownload' in body) v.allowDownload = body.allowDownload;
        if (body && 'keepMedia' in body) v.keepMedia = body.keepMedia;
        return send(200, v);
      }
      if (parts[1] === 'revoke' && method === 'POST') {
        v.revoked = true;
        return send(200, v);
      }
      if (parts[1] === 'link' && method === 'POST') {
        v.slug = Array.from({ length: 22 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[(Math.random() * 64) | 0]).join('');
        v.link = `${FAKE_ORIGIN}/v/${v.slug}`;
        v.revoked = false;
        return send(200, v);
      }
      return send(404, { error: { code: 'E_NOT_FOUND', message: 'Not found' } });
    });
  }
  await page.evaluate(async ({ origin, key }) => {
    const { saveServer } = await import(chrome.runtime.getURL('src/net/server-config.js'));
    await saveServer(origin, key);
  }, { origin: FAKE_ORIGIN, key: FAKE_OWNER_KEY });
}

/**
 * Makes the fake server refuse connections (or answer again).
 * @param {Page} page
 * @param {boolean} offline
 */
export function setFakeServerOffline(page, offline) {
  /** @type {FakeServerState} */ (fakeServers.get(page.context())).offline = offline;
}

/**
 * What the fake server holds and has been asked.
 * @param {Page} page
 * @returns {Promise<FakeServerState>}
 */
export async function fakeServerState(page) {
  return /** @type {FakeServerState} */ (fakeServers.get(page.context()));
}

/**
 * VideoInfo for the fake server, matching a local record.
 * @param {Record<string, any>} video
 * @param {Record<string, any>} [over]
 */
export function videoInfo(video, over = {}) {
  const slug = 'Q2xhdWRlRm9sbG93c1N0ZX';
  return {
    id: video.id, slug, link: `${FAKE_ORIGIN}/v/${slug}`, kind: video.kind, title: video.title,
    status: 'ready', mimeType: video.mimeType, bytes: 1000, durationMs: video.durationMs,
    width: video.width, height: video.height, hasPoster: true, hasTranscript: true, hasPattern: false,
    stepCount: 0, hasPassword: false, expiresAt: null, allowDownload: false, revoked: false,
    viewCount: 12, createdAt: new Date(video.createdAt).toISOString(), updatedAt: new Date().toISOString(),
    ...over,
  };
}

/**
 * The `remote` field of a local record for a video on the fake server.
 * @param {Record<string, any>} info VideoInfo.
 */
export function remoteOf(info) {
  return {
    origin: FAKE_ORIGIN, slug: info.slug, link: info.link, liveUploadId: null, finalUploadId: null,
    sentEditsVersion: 0, hasPassword: info.hasPassword, expiresAt: info.expiresAt,
    allowDownload: info.allowDownload, revoked: info.revoked, viewCount: info.viewCount,
  };
}

/**
 * Transcript segments (contracts 8.3) with one cue per line, `everyMs` apart.
 * @param {string} videoId
 * @param {string[]} lines
 * @param {number} everyMs
 */
export function segmentsFor(videoId, lines, everyMs) {
  const cues = lines.map((text, i) => ({ startMs: i * everyMs, endMs: (i + 1) * everyMs - 100, text }));
  return [{
    videoId, n: 0, startMs: 0, durationMs: lines.length * everyMs, state: 'done',
    result: { n: 0, startMs: 0, durationMs: lines.length * everyMs, language: 'en', text: lines.join(' '), cues },
  }];
}

/**
 * Step records (contracts 8.3) for a short "create a bucket" Pattern.
 * @param {string} videoId
 * @param {number} spacingMs
 */
export function stepsFor(videoId, spacingMs) {
  const page = (/** @type {string} */ path, /** @type {string} */ title) => ({
    url: `https://dash.cloudflare.com/8f2c41d9e0a7b3c5/${path}`, urlPattern: `https://dash.cloudflare.com/*/${path}`, title,
  });
  const target = (/** @type {string} */ role, /** @type {string} */ name) => ({
    role, name, tag: role === 'textbox' ? 'input' : 'button', text: null, label: null, placeholder: null,
    inputType: null, selectors: [{ kind: 'role', role, name, matches: 1 }], bbox: { x: 300, y: 640, width: 240, height: 64 }, inShadowDom: false,
  });
  const base = [
    { action: 'click', page: page('home', 'Overview | Cloudflare'), target: target('link', 'R2 Object Storage'), instruction: 'Click the "R2 Object Storage" link.' },
    { action: 'click', page: page('r2/overview', 'R2 | Cloudflare'), target: target('button', 'Create bucket'), instruction: 'Click the "Create bucket" button.' },
    { action: 'type', page: page('r2/new', 'Create bucket | Cloudflare'), target: target('textbox', 'Bucket name'), value: 'team-videos', instruction: 'Type "team-videos" in the "Bucket name" field.' },
    { action: 'type', page: page('r2/new', 'Create bucket | Cloudflare'), target: target('textbox', 'Billing email'), value: null, redacted: true, redactedKind: 'email', instruction: 'Type the email address in the "Billing email" field.' },
    { action: 'click', page: page('r2/new', 'Create bucket | Cloudflare'), target: target('button', 'Create'), instruction: 'Click the "Create" button.' },
  ];
  return base.map((s, i) => ({
    id: `s_step${i + 1}abcde`.slice(0, 12), videoId, order: i + 1, timestampMs: 500 + i * spacingMs,
    frame: null, value: null, key: null, redacted: false, redactedKind: null, after: null, edited: false,
    shotFile: `s_step${i + 1}abcde`.slice(0, 12) + '.webp', deleted: false, ...s,
  }));
}

/**
 * Stands in for the offscreen document in the review and library specs, which test the pages and
 * not the recording pipeline: it answers `sw/ensure-offscreen`, `sw/kick` and `sw/retry`, and does
 * `sw/delete-video` (local records and files). Every message is kept in `globalThis.reviewMessages`
 * of the worker. (The real service worker answers these too; the first answer wins.)
 * @param {import('@playwright/test').Worker} worker
 */
export async function installFakeBackground(worker) {
  await worker.evaluate(() => {
    const g = /** @type {any} */ (globalThis);
    if (g.reviewFake) return;
    g.reviewFake = true;
    g.reviewMessages = [];
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      g.reviewMessages.push(msg);
      if (msg?.type === 'sw/delete-video') {
        void (async () => {
          const id = msg.videoId;
          const db = await new Promise((res, rej) => {
            const r = indexedDB.open('shuttle', 1);
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
          });
          await new Promise((res) => {
            const tx = /** @type {IDBDatabase} */ (db).transaction(['videos', 'steps', 'segments'], 'readwrite');
            tx.objectStore('videos').delete(id);
            tx.oncomplete = res;
            tx.onerror = res;
          });
          try {
            const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('videos');
            await root.removeEntry(id, { recursive: true });
          } catch {
            // no local files
          }
          reply({ ok: true });
        })();
        return true;
      }
      if (['sw/ensure-offscreen', 'sw/kick', 'sw/retry'].includes(msg?.type)) {
        reply({ ok: true });
        return false;
      }
      return false;
    });
  });
}

/**
 * Messages the fake background received.
 * @param {import('@playwright/test').Worker} worker
 * @returns {Promise<Record<string, any>[]>}
 */
export async function backgroundMessages(worker) {
  return worker.evaluate(() => /** @type {any} */ (globalThis).reviewMessages ?? []);
}

/** @type {Map<string, Promise<{ type: string, original: string, final: string, finalSize: number }>>} */
const recorded = new Map();

/**
 * A 6 s test recording and its tidy stand-in, made once per worker process.
 * @param {Page} page An extension page.
 * @returns {Promise<{ type: string, ext: 'mp4'|'webm', original: string, final: string, finalSize: number }>}
 */
export async function testRecording(page) {
  const type = await supportedRecorderType(page, [
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
  ]);
  if (!type) throw new Error('MediaRecorder cannot record here');
  if (!recorded.has(type)) {
    recorded.set(type, (async () => {
      const rec = await recordTestVideo(page, { mimeType: type, seconds: 6 });
      const fin = await renderInPage(page, rec.base64, rec.mimeType, [{ startMs: 0, endMs: 6000 }]);
      return { type: rec.mimeType, original: rec.base64, final: fin.base64, finalSize: fin.size };
    })());
  }
  const r = await /** @type {Promise<{ type: string, original: string, final: string, finalSize: number }>} */ (recorded.get(type));
  return { ...r, ext: r.type.includes('mp4') ? 'mp4' : 'webm' };
}

/**
 * Seeds the standard review scene and opens the review page.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} extensionId
 * @param {{ server?: boolean, offline?: boolean, steps?: boolean, transcript?: boolean,
 *   video?: Record<string, any>, info?: Record<string, any>, query?: string }} [o]
 */
export async function openReviewScene(context, extensionId, o = {}) {
  await prepareBuild();
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.goto(`chrome-extension://${extensionId}/src/library/library.html`);
  const rec = await testRecording(page);
  const video = videoRecord({ mimeType: rec.type, durationMs: 6000, bytes: 1_200_000, ...(o.video ?? {}) });
  const steps = o.steps ? stepsFor(video.id, 1000) : [];
  if (o.server) {
    const info = videoInfo(video, o.info ?? {});
    video['remote'] = remoteOf(info);
    await connectFakeServer(page, [info], { offline: o.offline });
  }
  await seedVideo(page, {
    video,
    files: { [`original.${rec.ext}`]: rec.original, [`final.${rec.ext}`]: rec.final },
    steps,
    segments: o.transcript === false ? [] : segmentsFor(video.id, TRANSCRIPT_LINES, 1000),
    shots: steps.map((s, i) => ({ file: `steps/${s['shotFile']}`, label: String(s['instruction']), color: SHOT_COLORS[i] ?? '#000000' })),
  });
  await page.goto(`chrome-extension://${extensionId}/src/review/review.html?id=${video.id}${o.query ?? ''}`);
  await page.waitForSelector('html[data-ready]');
  return { page, video, rec };
}

export const TRANSCRIPT_LINES = [
  'So today I am going to show you how to make a bucket.',
  'First, open the R2 page from the sidebar.',
  'Then click Create bucket at the top.',
  'Give it a name, for example team-videos.',
  'Add the billing email and press Create.',
  'That is it. The bucket is ready.',
];
const SHOT_COLORS = ['#f97316', '#2563eb', '#16a34a', '#9333ea', '#dc2626'];

/**
 * Three local videos (one steps-only) and one that is only on the server.
 * @param {import('@playwright/test').Page} page
 * @param {{ offline?: boolean }} [o]
 */
export async function seedLibrary(page, o = {}) {
  const now = Date.now();
  const a = videoRecord({ id: testVideoId(1), title: 'Create an R2 bucket', createdAt: now - 1 * 3600_000, durationMs: 177_000, bytes: 48_000_000 });
  const b = videoRecord({ id: testVideoId(2), title: 'Weekly update', createdAt: now - 26 * 3600_000, durationMs: 724_000, bytes: 210_000_000 });
  const c = videoRecord({ id: testVideoId(3), kind: 'steps', source: null, title: 'Steps on pay.example.com 12 Dec', createdAt: now - 50 * 3600_000, durationMs: 0, mimeType: null, finalEditsVersion: -1 });
  const infoA = videoInfo(a, { viewCount: 12, hasPassword: true, expiresAt: new Date(now + 7 * 86_400_000).toISOString() });
  a['remote'] = remoteOf(infoA);
  const d = { ...videoInfo(videoRecord({ id: testVideoId(4), title: 'Old demo', createdAt: now - 400 * 86_400_000, durationMs: 95_000 }), { slug: 'T2xkRGVtb0xpbmtTbHVnMD', viewCount: 3 }) };
  d.link = `${d.link.slice(0, d.link.lastIndexOf('/'))}/T2xkRGVtb0xpbmtTbHVnMD`;
  await connectFakeServer(page, [infoA, d], { offline: o.offline });
  const poster = (/** @type {string} */ label, /** @type {string} */ color) => [{ file: 'poster.webp', label, color }];
  await seedVideo(page, { video: a, shots: poster('Create bucket', '#f97316') });
  await seedVideo(page, {
    video: b,
    segments: segmentsFor(b.id, ['This week we moved every recording into the new bucket.', 'Next week: the viewer page.'], 3000),
    shots: poster('Weekly update', '#16a34a'),
  });
  await seedVideo(page, { video: c, steps: stepsFor(c.id, 1000).slice(0, 3), shots: poster('Payments settings', '#9333ea') });
  return { a, b, c, d };
}

