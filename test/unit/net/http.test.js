// @ts-check
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { patchLocalPorts } from '../../../e2e/build-extension.mjs';
import { ERR } from '../../../src/shared/protocol.js';
import { HEALTH, ME, OWNER_KEY, UPLOAD_ID, videoInfo, VIDEO_ID } from './fixtures.js';

/**
 * The client against a real HTTP server on localhost (`node:http`, in this test file only), so
 * the real `fetch`, real sockets and real streams are in play.
 */

/**
 * These servers listen on random local ports, which the real address check refuses (plain http is
 * allowed only on the one development port of the CSP). So the client under test comes from a
 * copy of `src/` whose `LOCAL_HTTP_PORTS` line is widened, the same patch the end-to-end build
 * makes. The copy lives below the temporary folder and is removed when the run ends.
 */
const copyDir = await mkdtemp(path.join(os.tmpdir(), 'shuttle-unit-'));
await cp(new URL('../../../src', import.meta.url), path.join(copyDir, 'src'), { recursive: true });
const urlsCopy = path.join(copyDir, 'src', 'lib', 'urls.js');
await writeFile(urlsCopy, patchLocalPorts(await readFile(urlsCopy, 'utf8')));
const { createApi, uploadParts } = /** @type {typeof import('../../../src/net/api.js')} */ (
  await import(pathToFileURL(path.join(copyDir, 'src', 'net', 'api.js')).href)
);

/** @typedef {import('node:http').IncomingMessage} Req */
/** @typedef {import('node:http').ServerResponse} Res */

/** @type {(() => Promise<void>)[]} */
const cleanups = [];
after(async () => {
  for (const c of cleanups) await c();
  await rm(copyDir, { recursive: true, force: true });
});

/**
 * @param {(req: Req, res: Res, n: number) => void | Promise<void>} handler
 * @returns {Promise<{ origin: string, requests: { method: string, url: string, headers: Req['headers'] }[] }>}
 */
async function startServer(handler) {
  /** @type {{ method: string, url: string, headers: Req['headers'] }[]} */
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    Promise.resolve(handler(req, res, requests.length)).catch(() => res.destroy());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

/** @param {Res} res @param {number} status @param {unknown} body @param {Record<string, string>} [headers] */
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

/** @param {Req} req @returns {Promise<Buffer>} */
async function readBody(req) {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const c of req) chunks.push(/** @type {Buffer} */ (c));
  return Buffer.concat(chunks);
}

/** @param {string} origin @param {Record<string, any>} [o] */
const client = (origin, o = {}) => createApi({ origin, ownerKey: OWNER_KEY, maxRetries: 0, sleep: async () => {}, ...o });

/** @param {() => Promise<any>} run @param {string} code @returns {Promise<any>} */
async function rejectsWith(run, code) {
  try {
    await run();
  } catch (e) {
    assert.equal(/** @type {any} */ (e).code, code, `expected ${code}, got ${/** @type {any} */ (e).code}: ${/** @type {any} */ (e).message}`);
    return e;
  }
  assert.fail(`expected ${code}`);
}

test('success: health, me, create, start upload, send a part, complete, over real HTTP', async () => {
  /** @type {Buffer} */
  let part = Buffer.alloc(0);
  const { origin, requests } = await startServer(async (req, res) => {
    const url = req.url ?? '';
    if (url === '/api/health') return send(res, 200, HEALTH);
    if (url === '/api/me') return send(res, 200, ME);
    if (url === '/api/videos' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString());
      return send(res, 201, { video: videoInfo({ id: body.id }), upload: { uploadId: UPLOAD_ID, partSize: 8_388_608 } });
    }
    if (url.endsWith('/parts/1')) {
      part = await readBody(req);
      return send(res, 200, { partNumber: 1, etag: 'etag-1' });
    }
    if (url.endsWith('/complete')) return send(res, 200, videoInfo());
    return send(res, 404, { error: { code: 'E_NOT_FOUND', message: 'x' } });
  });
  const api = client(origin);
  assert.deepEqual(await api.health(), HEALTH);
  assert.equal((await api.me()).usage.videos, 1);
  const created = await api.createVideo({ id: VIDEO_ID, title: 'T', kind: 'video', media: { mimeType: 'video/mp4' }, link: { password: null, expiresAt: null, allowDownload: false } });
  assert.equal(created.upload?.uploadId, UPLOAD_ID);
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
  assert.deepEqual(await api.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob([bytes])), { partNumber: 1, etag: 'etag-1' });
  assert.deepEqual(new Uint8Array(part), bytes);
  const done = await api.completeUpload(VIDEO_ID, UPLOAD_ID, { parts: [{ partNumber: 1, etag: 'etag-1' }], durationMs: 1, width: 1, height: 1, bytes: 5000, final: true });
  assert.equal(done.status, 'ready');

  const partRequest = /** @type {NonNullable<typeof requests[number]>} */ (requests.find((r) => r.url.endsWith('/parts/1')));
  assert.equal(partRequest.headers['authorization'], `Bearer ${OWNER_KEY}`);
  assert.equal(partRequest.headers['content-type'], 'application/octet-stream');
  assert.equal(partRequest.headers['content-length'], '5000');
  assert.equal(partRequest.headers['cookie'], undefined);
  assert.equal(partRequest.headers['referer'], undefined);
  assert.equal(requests.find((r) => r.url === '/api/health')?.headers['authorization'], undefined);
  assert.ok(requests.every((r) => !r.url.includes('shk_')));
});

test('401: a wrong owner key is E_SERVER_AUTH and is asked once', async () => {
  const { origin, requests } = await startServer((_, res) => send(res, 401, { error: { code: 'E_AUTH', message: 'no' } }));
  const e = await rejectsWith(() => client(origin, { maxRetries: 2 }).me(), ERR.E_SERVER_AUTH);
  assert.equal(e.status, 401);
  assert.equal(requests.length, 1);
});

test('404: an unknown video is E_SERVER_REJECTED with the server code, a missing health route is E_SERVER_VERSION', async () => {
  const { origin } = await startServer((_, res) => send(res, 404, { error: { code: 'E_NOT_FOUND', message: 'gone' } }));
  const e = await rejectsWith(() => client(origin).getVideo(VIDEO_ID), ERR.E_SERVER_REJECTED);
  assert.deepEqual([e.status, e.serverCode], [404, 'E_NOT_FOUND']);
  await rejectsWith(() => client(origin).health(), ERR.E_SERVER_VERSION);
  await client(origin).deleteVideo(VIDEO_ID);
});

test('413: a part that is too large is E_SERVER_REJECTED and is not retried', async () => {
  const { origin, requests } = await startServer(async (req, res) => {
    await readBody(req);
    send(res, 413, { error: { code: 'E_TOO_LARGE', message: 'big' } });
  });
  const e = await rejectsWith(() => client(origin, { maxRetries: 2 }).putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob([new Uint8Array(1000)])), ERR.E_SERVER_REJECTED);
  assert.equal(e.status, 413);
  assert.equal(requests.length, 1);
});

test('429 with Retry-After: a short wait is taken inside the call, a long one comes back as retryAt', async () => {
  /** @type {number[]} */
  const waits = [];
  const { origin, requests } = await startServer((_, res, n) => (n === 1 ? send(res, 429, { error: { code: 'E_RATE_LIMITED', message: 'slow', retryAfter: 1 } }, { 'Retry-After': '1' }) : send(res, 200, videoInfo())));
  const video = await client(origin, { maxRetries: 2, sleep: async (/** @type {number} */ ms) => void waits.push(ms) }).getVideo(VIDEO_ID);
  assert.equal(video.id, VIDEO_ID);
  assert.equal(requests.length, 2);
  assert.equal(waits.length, 1);
  assert.ok((waits[0] ?? 0) > 800 && (waits[0] ?? 0) <= 1000, `waited ${waits[0]} ms`);

  const slow = await startServer((_, res) => send(res, 429, { error: { code: 'E_RATE_LIMITED', message: 'slow', retryAfter: 90 } }, { 'Retry-After': '90' }));
  const before = Date.now();
  const e = await rejectsWith(() => client(slow.origin, { maxRetries: 2 }).me(), ERR.E_SERVER_RATE_LIMITED);
  assert.ok(e.retryAt >= before + 90_000 && e.retryAt <= Date.now() + 90_000);
  assert.equal(slow.requests.length, 1);
});

test('429 E_AI_LIMIT on a segment: E_AI_LIMIT with the time the budget comes back', async () => {
  const resetAt = Date.UTC(2027, 0, 2);
  const { origin } = await startServer(async (req, res) => {
    await readBody(req);
    send(res, 429, { error: { code: 'E_AI_LIMIT', message: 'limit', retryAt: resetAt } });
  });
  const e = await rejectsWith(() => client(origin).postSegment(VIDEO_ID, 0, new Blob([new Uint8Array(100)]), { startMs: 0, durationMs: 1000 }), ERR.E_AI_LIMIT);
  assert.equal(e.retryAt, resetAt);
});

test('network drop mid-part: the retry inside the call sends the whole part again', async () => {
  let dropped = 0;
  /** @type {number[]} */
  const sizes = [];
  const { origin } = await startServer(async (req, res) => {
    if (dropped === 0) {
      dropped++;
      await new Promise((resolve) => req.once('data', resolve));
      req.socket.destroy();
      return;
    }
    sizes.push((await readBody(req)).length);
    send(res, 200, { partNumber: 1, etag: 'e1' });
  });
  const part = await client(origin, { maxRetries: 2 }).putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob([new Uint8Array(3_000_000)]));
  assert.equal(part.etag, 'e1');
  assert.deepEqual(sizes, [3_000_000]);
  assert.equal(dropped, 1);
});

test('network drop mid-part, then resume: parts the server already has are not sent again (contracts 9.1)', async () => {
  const PART = 1000;
  const TOTAL = 2500;
  /** @type {Map<number, number>} */
  const have = new Map();
  /** @type {string[]} */
  const log = [];
  let dropNext = true;
  const { origin } = await startServer(async (req, res) => {
    const url = req.url ?? '';
    const m = /\/parts\/(\d+)$/.exec(url);
    if (req.method === 'PUT' && m) {
      const n = Number(m[1]);
      if (n === 2 && dropNext) {
        dropNext = false;
        log.push('drop 2');
        await new Promise((resolve) => req.once('data', resolve));
        req.socket.destroy();
        return;
      }
      have.set(n, (await readBody(req)).length);
      log.push(`put ${n}`);
      return send(res, 200, { partNumber: n, etag: `etag-${n}` });
    }
    if (req.method === 'GET' && url.includes('/uploads/')) {
      return send(res, 200, { uploadId: UPLOAD_ID, state: 'open', parts: [...have].map(([partNumber, size]) => ({ partNumber, etag: `etag-${partNumber}`, size })) });
    }
    return send(res, 404, { error: { code: 'E_NOT_FOUND', message: 'x' } });
  });
  const file = Uint8Array.from({ length: TOTAL }, (_, i) => i % 256);
  /** @param {number} _n @param {number} start @param {number} end */
  const readPart = async (_n, start, end) => new Blob([file.subarray(start, end)]);
  const api = client(origin);

  await rejectsWith(() => uploadParts(api, VIDEO_ID, UPLOAD_ID, { totalBytes: TOTAL, partSize: PART, readPart, concurrency: 1 }), ERR.E_SERVER_UNREACHABLE);
  assert.deepEqual(log, ['put 1', 'drop 2']);

  /** @type {number[]} */
  const progress = [];
  const parts = await uploadParts(api, VIDEO_ID, UPLOAD_ID, { totalBytes: TOTAL, partSize: PART, readPart, concurrency: 1, onProgress: (p) => progress.push(p.sentBytes) });
  assert.deepEqual(log, ['put 1', 'drop 2', 'put 2', 'put 3']);
  assert.deepEqual(parts, [{ partNumber: 1, etag: 'etag-1' }, { partNumber: 2, etag: 'etag-2' }, { partNumber: 3, etag: 'etag-3' }]);
  assert.deepEqual(progress, [1000, 2000, 2500]);
  assert.deepEqual([...have], [[1, 1000], [2, 1000], [3, 500]]);
});

test('a reply that is not JSON, or is cut off, is E_SERVER_NOT_SHUTTLE or E_SERVER_UNREACHABLE', async () => {
  const html = await startServer((_, res) => send(res, 200, '<!doctype html><title>Welcome to nginx</title>', { 'content-type': 'text/html' }));
  await rejectsWith(() => client(html.origin).me(), ERR.E_SERVER_NOT_SHUTTLE);
  const truncated = await startServer((_, res) => send(res, 200, '{"apiVersion":1,"usage":'));
  await rejectsWith(() => client(truncated.origin).me(), ERR.E_SERVER_NOT_SHUTTLE);
  const notShuttle = await startServer((_, res) => send(res, 200, { name: 'something else' }));
  await rejectsWith(() => client(notShuttle.origin).health(), ERR.E_SERVER_NOT_SHUTTLE);
  const cut = await startServer((_, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
    res.write('{"apiVersion":');
    setTimeout(() => res.destroy(), 20);
  });
  await rejectsWith(() => client(cut.origin).me(), ERR.E_SERVER_UNREACHABLE);
});

test('an oversize reply is refused: declared length, and a stream that never stops', async () => {
  const declared = await startServer((_, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(3 * 1024 * 1024) });
    res.write(' '.repeat(1000));
    setTimeout(() => res.destroy(), 200);
  });
  await rejectsWith(() => client(declared.origin).me(), ERR.E_SERVER_NOT_SHUTTLE);

  let sent = 0;
  const endless = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const timer = setInterval(() => {
      sent += 64 * 1024;
      res.write(' '.repeat(64 * 1024));
    }, 1);
    req.socket.on('close', () => clearInterval(timer));
  });
  await rejectsWith(() => client(endless.origin).me(), ERR.E_SERVER_NOT_SHUTTLE);
  assert.ok(sent < 64 * 1024 * 200, `the client stopped reading (${sent} bytes were sent)`);
});

test('T-20: a redirect is refused, never followed, and the owner key goes nowhere else', async () => {
  const target = await startServer((_, res) => send(res, 200, ME));
  for (const status of [301, 302, 307, 308]) {
    const redirecting = await startServer((req, res) => {
      res.writeHead(status, { Location: `${target.origin}/api/me` });
      res.end();
      req.resume();
    });
    await rejectsWith(() => client(redirecting.origin, { maxRetries: 2 }).me(), ERR.E_SERVER_NOT_SHUTTLE);
    assert.equal(redirecting.requests.length, 1, `status ${status}: tried once`);
  }
  assert.equal(target.requests.length, 0, 'the redirect target was never contacted');
  const put = await startServer(async (req, res) => {
    await readBody(req);
    res.writeHead(307, { Location: `${target.origin}/x` });
    res.end();
  });
  await rejectsWith(() => client(put.origin).putFile(VIDEO_ID, 'ai.md', new Blob(['hi']), 'text/markdown'), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(target.requests.length, 0);
});

test('timeouts on a real socket: a server that never answers is E_SERVER_UNREACHABLE', async () => {
  const { origin } = await startServer(() => undefined);
  const started = Date.now();
  await rejectsWith(() => createApi({ origin, ownerKey: OWNER_KEY, timeoutMs: 150, maxRetries: 0 }).me(), ERR.E_SERVER_UNREACHABLE);
  assert.ok(Date.now() - started < 3000);
});

test('a server that is not listening is E_SERVER_UNREACHABLE after the retries', async () => {
  const { origin } = await startServer(() => undefined);
  const dead = origin.replace(/:\d+$/, ':1');
  /** @type {number[]} */
  const waits = [];
  await rejectsWith(() => client(dead, { maxRetries: 2, sleep: async (/** @type {number} */ ms) => void waits.push(ms), random: () => 0 }).health(), ERR.E_SERVER_UNREACHABLE);
  assert.deepEqual(waits, [1000, 2000]);
});
