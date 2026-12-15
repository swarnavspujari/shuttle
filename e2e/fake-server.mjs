// @ts-check
/**
 * In-memory fake of the Shuttle server API (docs/contracts.md section 10) for the recorder e2e
 * specs, on node:http. It implements the routes the recorder uses (videos, media uploads,
 * segments) with the same shapes and status codes, records every request with its time, and can
 * go "offline" (refuse connections). It also serves the fixture pages the specs record.
 *
 * When builder B1's `server/test/node-host.js` lands, the specs can switch to it (same API).
 */

import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** B3's fixture pages (login form, bucket app, frames), served at /pages/{name}. */
const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');

/** @typedef {{ method: string, path: string, at: number, bytes: number }} RequestLog */
/**
 * @typedef {Object} FakeUpload
 * @property {string} id
 * @property {string} mimeType
 * @property {'open'|'complete'|'aborted'} state
 * @property {Map<number, Buffer>} parts
 */
/**
 * @typedef {Object} FakeVideo
 * @property {string} id
 * @property {string} slug
 * @property {string} title
 * @property {Map<string, FakeUpload>} uploads
 * @property {Buffer|null} media
 * @property {Record<string, any>|null} completeBody
 * @property {{ n: number, startMs: number, durationMs: number, bytes: number }[]} segments
 */

const VIDEO_ID = /^v_[A-Za-z0-9_-]{22}$/;

/** A page that moves (a color-cycling canvas) and makes sound (a quiet 440 Hz tone, -29 dBFS RMS). */
const TAB_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Shuttle fixture</title>
<style>html,body{margin:0;background:#fff}canvas{display:block}</style></head><body>
<canvas id="c" width="640" height="360"></canvas>
<script>
const c = document.getElementById('c').getContext('2d');
let i = 0;
setInterval(() => { c.fillStyle = 'hsl(' + ((i++ * 7) % 360) + ',80%,50%)'; c.fillRect(0, 0, 640, 360);
  c.fillStyle = '#000'; c.font = '48px sans-serif'; c.fillText(String(i), 20, 60); }, 33);
const ctx = new AudioContext();
const osc = ctx.createOscillator(); osc.frequency.value = 440;
const gain = ctx.createGain(); gain.gain.value = 0.05;
osc.connect(gain).connect(ctx.destination); osc.start();
window.audioState = () => ctx.state;
window.resumeAudio = () => ctx.resume();
addEventListener('pointerdown', () => ctx.resume());
</script></body></html>`;

/** A page where nothing moves and nothing plays. */
const STILL_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Still fixture</title></head>
<body style="margin:0;background:#fff"><h1 style="font:48px sans-serif;margin:40px">Nothing moves here.</h1></body></html>`;

/** A plain white page: what the screen specs share (the camera bubble must show on it). */
const BLANK_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Blank fixture</title></head>
<body style="margin:0;background:#fff"></body></html>`;

/**
 * @param {{ partSize?: number }} [options] `partSize` the server tells the client (default
 *   256 KiB, so short test recordings span several parts).
 */
export async function startFakeServer({ partSize = 256 * 1024 } = {}) {
  const ownerKey = `shk_${crypto.randomBytes(32).toString('base64url').slice(0, 43)}`;
  /** @type {Map<string, FakeVideo>} */
  const videos = new Map();
  /** @type {RequestLog[]} */
  const requests = [];
  let offline = false;
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();

  /**
   * @param {http.ServerResponse} res
   * @param {number} status
   * @param {unknown} [body]
   */
  function json(res, status, body) {
    if (body === undefined) {
      res.writeHead(status);
      res.end();
      return;
    }
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(text);
  }

  /** @param {http.ServerResponse} res @param {number} status @param {string} code */
  function fail(res, status, code) {
    json(res, status, { error: { code, message: code } });
  }

  /** @param {http.IncomingMessage} req @returns {Promise<Buffer>} */
  function body(req) {
    return new Promise((resolve, reject) => {
      /** @type {Buffer[]} */
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  /** @param {FakeVideo} v @param {string} origin */
  function info(v, origin) {
    return {
      id: v.id,
      slug: v.slug,
      link: `${origin}/v/${v.slug}`,
      kind: 'video',
      title: v.title,
      status: v.media ? 'ready' : 'recording',
      mimeType: 'video/mp4',
      bytes: v.media?.length ?? 0,
      durationMs: v.completeBody?.['durationMs'] ?? 0,
      width: v.completeBody?.['width'] ?? 0,
      height: v.completeBody?.['height'] ?? 0,
      hasPoster: false,
      hasTranscript: false,
      hasPattern: false,
      stepCount: 0,
      hasPassword: false,
      expiresAt: null,
      allowDownload: false,
      revoked: false,
      viewCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /** @param {FakeVideo} v @param {string} mimeType */
  function newUpload(v, mimeType) {
    for (const u of v.uploads.values()) if (u.state === 'open') u.state = 'aborted';
    const id = `u_${crypto.randomBytes(16).toString('base64url')}`;
    v.uploads.set(id, { id, mimeType, state: 'open', parts: new Map() });
    return { uploadId: id, partSize };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    // A browser that closes while it sends a part (the end of a test, while the final file is
    // still on its way) resets the connection: that request is over, and nothing else is wrong.
    // Unhandled, the rejection ("aborted") failed whichever test was running.
    const data = await body(req).catch(() => null);
    if (data === null) return;
    requests.push({ method, path, at: Date.now(), bytes: data.length });
    const origin = `http://${req.headers.host}`;

    if (method === 'GET' && path === '/fixture/tab.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(TAB_PAGE);
      return;
    }
    if (method === 'GET' && /^\/pages\/[\w-]+\.(html|js)$/.test(path)) {
      const name = path.slice('/pages/'.length);
      try {
        const body = await readFile(`${PAGES}/${name}`, 'utf8');
        res.writeHead(200, { 'content-type': `${name.endsWith('.js') ? 'text/javascript' : 'text/html'}; charset=utf-8` });
        res.end(body.replaceAll('{{CROSS_ORIGIN}}', origin));
      } catch {
        fail(res, 404, 'E_NOT_FOUND');
      }
      return;
    }
    if (method === 'GET' && path === '/fixture/blank.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(BLANK_PAGE);
      return;
    }
    if (method === 'GET' && path === '/fixture/still.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(STILL_PAGE);
      return;
    }
    if (method === 'GET' && path === '/api/health') {
      json(res, 200, { name: 'shuttle', version: '0.1.0', apiVersion: 1 });
      return;
    }
    if (!path.startsWith('/api/')) {
      fail(res, 404, 'E_NOT_FOUND');
      return;
    }
    if (req.headers.authorization !== `Bearer ${ownerKey}`) {
      fail(res, 401, 'E_AUTH');
      return;
    }
    const parts = path.split('/').slice(2); // ['videos', id, ...]
    if (parts[0] !== 'videos') {
      fail(res, 404, 'E_NOT_FOUND');
      return;
    }
    if (parts.length === 1 && method === 'POST') {
      const b = JSON.parse(data.toString('utf8'));
      if (!VIDEO_ID.test(b.id)) return fail(res, 400, 'E_BAD_REQUEST');
      if (videos.has(b.id)) return json(res, 409, { error: { code: 'E_CONFLICT', message: 'exists' }, video: info(/** @type {FakeVideo} */ (videos.get(b.id)), origin) });
      /** @type {FakeVideo} */
      const v = { id: b.id, slug: crypto.randomBytes(16).toString('base64url'), title: b.title, uploads: new Map(), media: null, completeBody: null, segments: [] };
      videos.set(v.id, v);
      const upload = b.media ? newUpload(v, b.media.mimeType) : null;
      return json(res, 201, { video: info(v, origin), upload });
    }
    const v = videos.get(parts[1] ?? '');
    if (!v) return fail(res, 404, 'E_NOT_FOUND');
    if (parts.length === 2 && method === 'GET') return json(res, 200, info(v, origin));
    if (parts.length === 2 && method === 'DELETE') {
      videos.delete(v.id);
      return json(res, 204);
    }
    if (parts[2] === 'uploads') {
      if (parts.length === 3 && method === 'POST') {
        const b = JSON.parse(data.toString('utf8'));
        return json(res, 201, newUpload(v, b.mimeType));
      }
      const u = v.uploads.get(parts[3] ?? '');
      if (!u) return fail(res, 404, 'E_NOT_FOUND');
      if (parts.length === 4 && method === 'DELETE') {
        u.state = 'aborted';
        return json(res, 204);
      }
      if (parts[4] === 'parts' && method === 'PUT') {
        if (u.state !== 'open') return fail(res, 409, 'E_CONFLICT');
        const n = Number(parts[5]);
        if (!Number.isInteger(n) || n < 1 || data.length === 0 || data.length > partSize) return fail(res, 400, 'E_BAD_REQUEST');
        u.parts.set(n, data);
        return json(res, 200, { partNumber: n, etag: crypto.createHash('md5').update(data).digest('hex') });
      }
      if (parts[4] === 'complete' && method === 'POST') {
        if (u.state !== 'open') return fail(res, 409, 'E_CONFLICT');
        const b = JSON.parse(data.toString('utf8'));
        const numbers = b.parts.map((/** @type {any} */ p) => p.partNumber);
        const sizes = numbers.map((/** @type {number} */ n) => u.parts.get(n)?.length ?? -1);
        if (sizes.includes(-1)) return fail(res, 409, 'E_CONFLICT');
        // R2 rule: every part but the last has the same size.
        if (sizes.slice(0, -1).some((/** @type {number} */ s) => s !== partSize)) return fail(res, 409, 'E_CONFLICT');
        u.state = 'complete';
        v.media = Buffer.concat(numbers.map((/** @type {number} */ n) => /** @type {Buffer} */ (u.parts.get(n))));
        v.completeBody = b;
        return json(res, 200, info(v, origin));
      }
    }
    if (parts[2] === 'segments' && method === 'POST') {
      const n = Number(parts[3]);
      const startMs = Number(url.searchParams.get('startMs'));
      const durationMs = Number(url.searchParams.get('durationMs'));
      const ok = data.subarray(0, 4).toString('latin1') === 'RIFF' && data.readUInt32LE(24) === 16000 && data.readUInt16LE(22) === 1;
      if (!ok) return fail(res, 415, 'E_UNSUPPORTED_TYPE');
      v.segments.push({ n, startMs, durationMs, bytes: data.length });
      return json(res, 200, { n, startMs, durationMs, language: 'en', text: '', cues: [] });
    }
    return fail(res, 404, 'E_NOT_FOUND');
  });

  server.on('connection', (socket) => {
    if (offline) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    ownerKey,
    partSize,
    videos,
    requests,
    /** @param {boolean} value Refuse every connection while true. */
    setOffline(value) {
      offline = value;
      if (value) for (const socket of sockets) socket.destroy();
    },
    stop() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof startFakeServer>>} FakeServer */
