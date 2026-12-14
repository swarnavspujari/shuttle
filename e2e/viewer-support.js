// @ts-check
/**
 * Helpers for the viewer page in a real browser (no extension): the server's test host, a small
 * real WebM made by the browser's own screen recording, and a published video with a transcript,
 * captions and steps. Used by `viewer-player.spec.js` and `viewer-shots.mjs`.
 */

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pbkdf2Sync, randomBytes } from 'node:crypto';

/**
 * The server's test host, loaded by URL so the extension's type check does not pull in the
 * server code (it has its own checks in server/).
 * @returns {Promise<any>}
 */
export async function startServer() {
  const { startTestServer } = await import(String(new URL('../server/test/node-host.js', import.meta.url)));
  return startTestServer({ port: 0 });
}

/**
 * Records a seekable WebM (VP8, 480 x 270) by screen-recording an animated page: every second
 * the page shows a new number and colour, so each second of the file is different. Playwright's
 * recorder writes the file with its length and seek points, which MediaRecorder does not.
 * @param {import('@playwright/test').Browser} browser
 * @param {number} seconds
 * @returns {Promise<Buffer>}
 */
export async function recordWebm(browser, seconds) {
  const dir = await mkdtemp(join(tmpdir(), 'shuttle-webm-'));
  try {
    const context = await browser.newContext({
      viewport: { width: 480, height: 270 },
      recordVideo: { dir, size: { width: 480, height: 270 } },
    });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><body style="margin:0;font:700 96px system-ui;display:grid;place-items:center;height:100vh;color:#fff">
      <div id="n">0</div>
      <script>
        const t0 = performance.now();
        const colors = ['#2a55a8', '#1d7a4d', '#9a3b2e', '#6b4bb0', '#8a6d00', '#00718a', '#a8376b', '#3d4852'];
        (function tick() {
          const s = Math.floor((performance.now() - t0) / 1000);
          document.getElementById('n').textContent = String(s);
          document.body.style.background = colors[s % colors.length];
          requestAnimationFrame(tick);
        })();
      </script></body>`);
    await page.waitForTimeout(seconds * 1000);
    await context.close();
    const file = (await readdir(dir)).find((f) => f.endsWith('.webm'));
    if (!file) throw new Error('Playwright wrote no video');
    return await readFile(join(dir, file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A tiny captions file for the first seconds. */
export const CAPTIONS_VTT = `WEBVTT

00:00.000 --> 00:02.500
So today I am going to show you.

00:02.500 --> 00:05.000
First, open the R2 page.
`;

/**
 * Publishes a video through the server's API, like the extension does, and returns its link.
 * @param {{ origin: string, ownerKey: string }} server
 * @param {{ webm: Buffer, durationMs: number, title?: string, password?: string, captions?: boolean, steps?: boolean, allowDownload?: boolean }} o
 * @returns {Promise<{ link: string, slug: string, id: string, password: string|null }>}
 */
export async function publishVideo(server, o) {
  const auth = { Authorization: `Bearer ${server.ownerKey}` };
  const id = `v_${randomBytes(16).toString('base64url')}`;
  /** @type {Record<string, any>} */
  const link = {};
  if (o.password) {
    const salt = randomBytes(16).toString('base64url');
    const norm = o.password.normalize('NFC').replace(/[\s-]/g, '').toLowerCase();
    const key = pbkdf2Sync(norm, Buffer.from(salt, 'base64url'), 600000, 32, 'sha256').toString('base64url');
    link['password'] = { salt, iterations: 600000, key };
  }
  if (o.allowDownload) link['allowDownload'] = true;
  const created = await api(server, 'POST', '/api/videos', {
    id,
    title: o.title ?? 'Update the default card in Acme Admin',
    kind: 'video',
    media: { mimeType: 'video/webm' },
    ...(Object.keys(link).length ? { link } : {}),
  });
  const { video, upload } = /** @type {{ video: { slug: string }, upload: { uploadId: string } }} */ (created);
  const part = await fetch(`${server.origin}/api/videos/${id}/uploads/${upload.uploadId}/parts/1`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(o.webm),
  });
  if (part.status !== 200) throw new Error(`part failed ${part.status}`);
  const etag = /** @type {{ etag: string }} */ (await part.json()).etag;
  await api(server, 'POST', `/api/videos/${id}/uploads/${upload.uploadId}/complete`, {
    parts: [{ partNumber: 1, etag }],
    durationMs: o.durationMs,
    width: 480,
    height: 270,
    bytes: o.webm.length,
    final: false,
  });

  /** @param {string} name @param {string} body @param {string} type */
  const put = async (name, body, type) => {
    const r = await fetch(`${server.origin}/api/videos/${id}/files/${name}`, { method: 'PUT', headers: { ...auth, 'Content-Type': type }, body });
    if (r.status !== 200) throw new Error(`${name} failed ${r.status} ${await r.text()}`);
  };
  const cues = [
    { startMs: 0, endMs: 2500, text: 'So today I am going to show you.' },
    { startMs: 2500, endMs: 5000, text: 'First, open the R2 page.' },
    { startMs: 5000, endMs: 7000, text: 'Then choose Create bucket.' },
  ];
  await put('transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: o.durationMs, cues }), 'application/json');
  if (o.captions !== false) await put('captions.vtt', CAPTIONS_VTT, 'text/vtt');
  if (o.steps !== false) {
    const pattern = JSON.parse(await readFile(new URL('../server/test/fixtures/pattern.json', import.meta.url), 'utf8'));
    pattern.title = o.title ?? pattern.title;
    // Step times inside the short test video: 0:01, 0:02, 0:03, ...
    pattern.steps.forEach((/** @type {{ videoMs: number }} */ step, /** @type {number} */ i) => {
      step.videoMs = (i + 1) * 1000;
    });
    await put('pattern.json', JSON.stringify(pattern), 'application/json');
    await put('pattern.md', '# Steps\n', 'text/markdown');
    await put('ai.md', await readFile(new URL('../server/test/fixtures/ai.md', import.meta.url), 'utf8'), 'text/markdown');
  }
  return { link: `${server.origin}/v/${video.slug}`, slug: video.slug, id, password: o.password ?? null };
}

/**
 * @param {{ origin: string, ownerKey: string }} server
 * @param {string} method @param {string} path @param {unknown} body
 * @returns {Promise<unknown>}
 */
async function api(server, method, path, body) {
  const r = await fetch(`${server.origin}${path}`, {
    method,
    headers: { Authorization: `Bearer ${server.ownerKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${await r.text()}`);
  return r.json();
}
