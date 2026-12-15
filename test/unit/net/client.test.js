// @ts-check
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { createApi } from '../../../src/net/api.js';
import { ERR } from '../../../src/shared/protocol.js';
import { errorResponse, fakeFetch, HEALTH, json, ME, ORIGIN, OWNER_KEY, SEGMENT, UPLOAD_ID, videoInfo, VIDEO_ID } from './fixtures.js';

/** @typedef {ReturnType<typeof createApi>} Api */

/** @param {typeof fetch} fetchImpl @param {Record<string, any>} [o] @returns {Api} */
const api = (fetchImpl, o = {}) => createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl, maxRetries: 0, sleep: async () => {}, ...o });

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

const CREATE_BODY = { id: VIDEO_ID, title: 't', kind: /** @type {const} */ ('video'), media: null, link: { password: null, expiresAt: null, allowDownload: false } };
const COMPLETE_BODY = { parts: [{ partNumber: 1, etag: 'e' }], durationMs: 1, width: 1, height: 1, bytes: 1, final: true };
const JSON_TYPE = 'application/json; charset=utf-8';

// ---------------------------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------------------------

/** @type {[string, (a: Api) => Promise<any>, string, string, () => Response][]} */
const CALLS = [
  ['health', (a) => a.health(), 'GET /api/health', '', () => json(HEALTH)],
  ['me', (a) => a.me(), 'GET /api/me', '', () => json(ME)],
  ['createVideo', (a) => a.createVideo({ ...CREATE_BODY, media: { mimeType: 'video/mp4' } }), 'POST /api/videos', JSON_TYPE, () => json({ video: videoInfo(), upload: { uploadId: UPLOAD_ID, partSize: 8_388_608 } }, 201)],
  ['listVideos', (a) => a.listVideos(), 'GET /api/videos', '', () => json({ videos: [videoInfo()], nextCursor: null })],
  ['getVideo', (a) => a.getVideo(VIDEO_ID), `GET /api/videos/${VIDEO_ID}`, '', () => json(videoInfo())],
  ['updateVideo', (a) => a.updateVideo(VIDEO_ID, { title: 'x' }), `PATCH /api/videos/${VIDEO_ID}`, JSON_TYPE, () => json(videoInfo())],
  ['getSettings', (a) => a.getSettings(), 'GET /api/settings', '', () => json({ removeMediaAfterDays: null })],
  ['setRemoveMediaAfterDays', (a) => a.setRemoveMediaAfterDays(90), 'PATCH /api/settings', JSON_TYPE, () => json({ removeMediaAfterDays: 90 })],
  ['previewRemoval', (a) => a.previewRemoval(30), 'GET /api/settings/preview?days=30', '', () => json({ removeMediaAfterDays: 30, videos: 2, bytes: 5 })],
  ['revoke', (a) => a.revoke(VIDEO_ID), `POST /api/videos/${VIDEO_ID}/revoke`, '', () => json(videoInfo({ revoked: true }))],
  ['newLink', (a) => a.newLink(VIDEO_ID), `POST /api/videos/${VIDEO_ID}/link`, '', () => json(videoInfo())],
  ['deleteVideo', (a) => a.deleteVideo(VIDEO_ID), `DELETE /api/videos/${VIDEO_ID}`, '', () => new Response(null, { status: 204 })],
  ['startUpload', (a) => a.startUpload(VIDEO_ID, { mimeType: 'video/mp4', hidePrevious: false }), `POST /api/videos/${VIDEO_ID}/uploads`, JSON_TYPE, () => json({ uploadId: UPLOAD_ID, partSize: 8_388_608 }, 201)],
  ['putPart', (a) => a.putPart(VIDEO_ID, UPLOAD_ID, 3, new Blob(['abc'])), `PUT /api/videos/${VIDEO_ID}/uploads/${UPLOAD_ID}/parts/3`, 'application/octet-stream', () => json({ partNumber: 3, etag: 'e3' })],
  ['getUpload', (a) => a.getUpload(VIDEO_ID, UPLOAD_ID), `GET /api/videos/${VIDEO_ID}/uploads/${UPLOAD_ID}`, '', () => json({ uploadId: UPLOAD_ID, state: 'open', parts: [] })],
  ['completeUpload', (a) => a.completeUpload(VIDEO_ID, UPLOAD_ID, COMPLETE_BODY), `POST /api/videos/${VIDEO_ID}/uploads/${UPLOAD_ID}/complete`, JSON_TYPE, () => json(videoInfo())],
  ['abortUpload', (a) => a.abortUpload(VIDEO_ID, UPLOAD_ID), `DELETE /api/videos/${VIDEO_ID}/uploads/${UPLOAD_ID}`, '', () => new Response(null, { status: 204 })],
  ['putFile', (a) => a.putFile(VIDEO_ID, 'steps/step-01.webp', new Blob(['x']), 'image/webp'), `PUT /api/videos/${VIDEO_ID}/files/steps/step-01.webp`, 'image/webp', () => json({ name: 'steps/step-01.webp', bytes: 1 })],
  ['deleteFile', (a) => a.deleteFile(VIDEO_ID, 'pattern.json'), `DELETE /api/videos/${VIDEO_ID}/files/pattern.json`, '', () => new Response(null, { status: 204 })],
  ['postSegment', (a) => a.postSegment(VIDEO_ID, 2, new Blob(['w']), { startMs: 60_000, durationMs: 30_000 }), `POST /api/videos/${VIDEO_ID}/segments/2?startMs=60000&durationMs=30000`, 'audio/wav', () => json(SEGMENT)],
  ['listSegments', (a) => a.listSegments(VIDEO_ID), `GET /api/videos/${VIDEO_ID}/segments`, '', () => json({ segments: [SEGMENT] })],
  ['deleteSegments', (a) => a.deleteSegments(VIDEO_ID, [{ startMs: 0, endMs: 3000 }, { startMs: 7000, endMs: 10000 }]), `DELETE /api/videos/${VIDEO_ID}/segments?ranges=0-3000,7000-10000`, '', () => new Response(null, { status: 204 })],
];

test('T-14 / contracts 16.7: every call uses its path, method and the fixed request options', async () => {
  for (const [name, run, line, contentType, reply] of CALLS) {
    const { fetch, calls } = fakeFetch(() => reply());
    await run(api(fetch));
    assert.equal(calls.length, 1, name);
    const call = /** @type {import('./fixtures.js').Call} */ (calls[0]);
    assert.equal(`${call.init.method} ${call.url.slice(ORIGIN.length)}`, line, name);
    assert.ok(call.url.startsWith(`${ORIGIN}/api/`), name);
    assert.equal(call.init.credentials, 'omit', name);
    assert.equal(call.init.cache, 'no-store', name);
    assert.equal(call.init.redirect, 'error', name);
    assert.equal(call.init.referrerPolicy, 'no-referrer', name);
    assert.ok(call.init.signal instanceof AbortSignal, name);
    assert.equal(call.init.headers['Content-Type'] ?? '', contentType, name);
    assert.equal(call.init.headers['Authorization'], name === 'health' ? undefined : `Bearer ${OWNER_KEY}`, name);
  }
});

test('T-14 / S-08 AC4: the owner key is only in the Authorization header, never in a URL or a body', async () => {
  const { fetch, calls } = fakeFetch(() => errorResponse('E_BAD_REQUEST', 400));
  const a = api(fetch);
  for (const [, run] of CALLS) await run(a).catch(() => {});
  assert.ok(calls.length >= CALLS.length - 1);
  for (const c of calls) {
    assert.ok(!c.url.includes('shk_'), c.url);
    assert.ok(!String(c.init.body ?? '').includes('shk_'));
    const withKey = Object.entries(c.init.headers).filter(([, v]) => v.includes(OWNER_KEY));
    assert.ok(withKey.length <= 1 && (withKey[0]?.[0] ?? 'Authorization') === 'Authorization');
  }
});

test('T-20 origin lock: ids and names are percent-encoded, so no id can change the host or the path', async () => {
  const { fetch, calls } = fakeFetch((call) => (call.url.includes('?cursor') ? json({ videos: [], nextCursor: null }) : json(videoInfo())));
  const a = api(fetch);
  for (const id of ['a/../b?x=1', '//evil.example/x', 'x#frag', '..%2F..', 'a bé', '\\evil']) {
    await a.getVideo(id);
    const url = new URL(/** @type {import('./fixtures.js').Call} */ (calls.at(-1)).url);
    assert.equal(url.origin, ORIGIN, id);
    assert.equal(url.pathname.split('/').length, 4, id);
    assert.equal(url.search, '');
    assert.equal(url.hash, '');
    assert.equal(url.pathname, `/api/videos/${encodeURIComponent(id)}`);
  }
  await a.listVideos('c&d=1');
  assert.equal(/** @type {import('./fixtures.js').Call} */ (calls.at(-1)).url, `${ORIGIN}/api/videos?cursor=c%26d%3D1`);
});

test('T-20 origin lock: createApi refuses addresses that are not https (localhost may use http) before any request', () => {
  const { fetch, calls } = fakeFetch(() => json(HEALTH));
  for (const origin of ['http://shuttle.acme.workers.dev', 'ftp://x.test', 'shuttle.acme.workers.dev', '', 'https://u:p@x.test']) {
    assert.throws(() => createApi({ origin, ownerKey: OWNER_KEY, fetchImpl: fetch }), (e) => /** @type {any} */ (e).name === 'ShuttleError');
  }
  assert.doesNotThrow(() => createApi({ origin: 'http://localhost:8787', ownerKey: OWNER_KEY, fetchImpl: fetch }));
  assert.doesNotThrow(() => createApi({ origin: 'http://127.0.0.1:8787', ownerKey: OWNER_KEY, fetchImpl: fetch }));
  assert.equal(calls.length, 0);
  assert.throws(() => createApi({ origin: 'http://example.com', ownerKey: OWNER_KEY, fetchImpl: fetch }), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_REJECTED);
  assert.throws(() => createApi({ origin: 'nonsense', ownerKey: OWNER_KEY, fetchImpl: fetch }), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_NOT_SHUTTLE);
});

test('T-14: a path on the configured address is dropped, requests go to the origin only', async () => {
  const { fetch, calls } = fakeFetch(() => json(HEALTH));
  await createApi({ origin: `${ORIGIN}/some/path/`, ownerKey: OWNER_KEY, fetchImpl: fetch }).health();
  assert.equal(calls[0]?.url, `${ORIGIN}/api/health`);
});

test('T-14: a key that is not an owner key is refused before a request, health still works', async () => {
  const { fetch, calls } = fakeFetch(() => json(HEALTH));
  for (const ownerKey of ['', 'shk_short', `shk_${'A'.repeat(43)}\r\nX: y`, 'Bearer abc']) {
    const a = createApi({ origin: ORIGIN, ownerKey, fetchImpl: fetch });
    await rejectsWith(() => a.me(), ERR.E_SERVER_AUTH);
    await a.health();
  }
  assert.equal(calls.length, 4);
});

// ---------------------------------------------------------------------------------------------
// Timeouts and aborting
// ---------------------------------------------------------------------------------------------

/**
 * Starts a call whose fetch never answers, moves the clock to just before and then to the limit,
 * and checks the request was cancelled exactly at the limit.
 * @param {(a: Api) => Promise<any>} run
 * @param {number} limitMs
 */
async function timesOutAfter(run, limitMs) {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    /** @type {AbortSignal|undefined} */
    let signal;
    const { fetch } = fakeFetch(
      (call) =>
        new Promise((_, reject) => {
          signal = /** @type {AbortSignal} */ (call.init.signal);
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const pending = run(api(fetch)).then(
      () => assert.fail('should have timed out'),
      (e) => e,
    );
    await new Promise((r) => setImmediate(r));
    mock.timers.tick(limitMs - 1);
    assert.equal(signal?.aborted, false, `not before ${limitMs} ms`);
    mock.timers.tick(1);
    const e = await pending;
    assert.equal(e.code, ERR.E_SERVER_UNREACHABLE);
    assert.equal(signal?.aborted, true);
  } finally {
    mock.timers.reset();
  }
}

test('contracts 16.7 timeouts: 10 s default, 120 s per part, 60 s per segment, 30 s per file', async () => {
  await timesOutAfter((a) => a.me(), 10_000);
  await timesOutAfter((a) => a.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x'])), 120_000);
  await timesOutAfter((a) => a.postSegment(VIDEO_ID, 0, new Blob(['x']), { startMs: 0, durationMs: 1000 }), 60_000);
  await timesOutAfter((a) => a.putFile(VIDEO_ID, 'ai.md', new Blob(['x']), 'text/markdown'), 30_000);
});

test('contracts 16.7: the timeoutMs option sets the default', async () => {
  const { fetch } = fakeFetch((call) => new Promise((_, reject) => /** @type {AbortSignal} */ (call.init.signal).addEventListener('abort', () => reject(new Error('x')))));
  await rejectsWith(() => createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: fetch, timeoutMs: 20, maxRetries: 0 }).me(), ERR.E_SERVER_UNREACHABLE);
});

test('a caller abort is an AbortError, not a server error, and is not retried', async () => {
  const ctl = new AbortController();
  const { fetch, calls } = fakeFetch((call) => new Promise((_, reject) => /** @type {AbortSignal} */ (call.init.signal).addEventListener('abort', () => reject(new Error('x')))));
  const a = api(fetch, { maxRetries: 3 });
  const pending = a.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x']), { signal: ctl.signal });
  await new Promise((r) => setImmediate(r));
  ctl.abort();
  await assert.rejects(pending, (e) => /** @type {any} */ (e).name === 'AbortError');
  assert.equal(calls.length, 1);
  await assert.rejects(a.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x']), { signal: ctl.signal }), (e) => /** @type {any} */ (e).name === 'AbortError');
  assert.equal(calls.length, 1, 'no request with a signal that is already aborted');
});

test('a caller abort while waiting to retry stops the wait', async () => {
  const ctl = new AbortController();
  const { fetch, calls } = fakeFetch(() => new Response('down', { status: 503 }));
  const a = api(fetch, { maxRetries: 3, sleep: (/** @type {number} */ _ms, /** @type {AbortSignal|undefined} */ signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) });
  const pending = a.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x']), { signal: ctl.signal });
  await new Promise((r) => setImmediate(r));
  ctl.abort();
  await assert.rejects(pending, (e) => /** @type {any} */ (e).name === 'AbortError');
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------------------------------------
// Status -> code
// ---------------------------------------------------------------------------------------------

test('contracts 6.2 / 6.3: every status maps to its code', async () => {
  const NOW = 1_800_000_000_000;
  /** @type {[string, () => Response, string, Record<string, any>][]} */
  const rows = [
    ['401 E_AUTH', () => errorResponse('E_AUTH', 401), ERR.E_SERVER_AUTH, { status: 401, serverCode: 'E_AUTH' }],
    ['403 E_AUTH (Origin check)', () => errorResponse('E_AUTH', 403), ERR.E_SERVER_AUTH, { status: 403 }],
    ['401 without a body', () => new Response('nope', { status: 401 }), ERR.E_SERVER_AUTH, { status: 401 }],
    ['400 E_BAD_REQUEST', () => errorResponse('E_BAD_REQUEST', 400), ERR.E_SERVER_REJECTED, { status: 400, serverCode: 'E_BAD_REQUEST' }],
    ['404 E_NOT_FOUND', () => errorResponse('E_NOT_FOUND', 404), ERR.E_SERVER_REJECTED, { status: 404, serverCode: 'E_NOT_FOUND' }],
    ['409 E_CONFLICT', () => errorResponse('E_CONFLICT', 409), ERR.E_SERVER_CONFLICT, { status: 409 }],
    ['411', () => new Response('', { status: 411 }), ERR.E_SERVER_REJECTED, { status: 411 }],
    ['413 E_TOO_LARGE', () => errorResponse('E_TOO_LARGE', 413), ERR.E_SERVER_REJECTED, { status: 413, serverCode: 'E_TOO_LARGE' }],
    ['415 E_UNSUPPORTED_TYPE', () => errorResponse('E_UNSUPPORTED_TYPE', 415), ERR.E_SERVER_REJECTED, { status: 415 }],
    ['429 E_RATE_LIMITED, Retry-After header', () => errorResponse('E_RATE_LIMITED', 429, { retryAfter: 99 }, { 'Retry-After': '30' }), ERR.E_SERVER_RATE_LIMITED, { status: 429, retryAt: NOW + 30_000 }],
    ['429 E_RATE_LIMITED, body retryAfter only', () => errorResponse('E_RATE_LIMITED', 429, { retryAfter: 12 }), ERR.E_SERVER_RATE_LIMITED, { retryAt: NOW + 12_000 }],
    ['429 without any hint waits 60 s', () => new Response('', { status: 429 }), ERR.E_SERVER_RATE_LIMITED, { retryAt: NOW + 60_000 }],
    ['429 E_AI_LIMIT, retryAt as epoch ms', () => errorResponse('E_AI_LIMIT', 429, { retryAt: NOW + 5000 }), ERR.E_AI_LIMIT, { retryAt: NOW + 5000 }],
    ['429 E_AI_LIMIT, retryAt as ISO text', () => errorResponse('E_AI_LIMIT', 429, { retryAt: '2027-01-15T00:00:00.000Z' }), ERR.E_AI_LIMIT, { retryAt: Date.UTC(2027, 0, 15) }],
    ['429 E_AI_LIMIT without retryAt is the next 00:00 UTC', () => errorResponse('E_AI_LIMIT', 429), ERR.E_AI_LIMIT, { retryAt: (Math.floor(NOW / 86_400_000) + 1) * 86_400_000 }],
    ['500 E_INTERNAL', () => errorResponse('E_INTERNAL', 500), ERR.E_SERVER_UNREACHABLE, { status: 500 }],
    ['503 page', () => new Response('<html>', { status: 503 }), ERR.E_SERVER_UNREACHABLE, { status: 503 }],
    ['502 E_AI_FAILED', () => errorResponse('E_AI_FAILED', 502), ERR.E_AI_FAILED, { status: 502 }],
    ['502 from a proxy', () => new Response('bad gateway', { status: 502 }), ERR.E_SERVER_UNREACHABLE, { status: 502 }],
    ['507 E_STORAGE_FULL', () => errorResponse('E_STORAGE_FULL', 507), ERR.E_SERVER_FULL, { status: 507 }],
    ['302', () => new Response('', { status: 302, headers: { Location: 'https://elsewhere.test/' } }), ERR.E_SERVER_NOT_SHUTTLE, { status: 302 }],
  ];
  for (const [name, reply, code, extra] of rows) {
    const { fetch } = fakeFetch(reply);
    const e = await rejectsWith(() => api(fetch, { now: () => NOW }).getVideo(VIDEO_ID), code).catch((err) => {
      throw new Error(`${name}: ${err.message}`);
    });
    for (const [k, v] of Object.entries(extra)) assert.equal(e[k], v, `${name}: ${k}`);
  }
});

test('contracts 6.2: 404 on /api/health is E_SERVER_VERSION, a thrown fetch is E_SERVER_UNREACHABLE', async () => {
  await rejectsWith(() => api(fakeFetch(() => errorResponse('E_NOT_FOUND', 404)).fetch).health(), ERR.E_SERVER_VERSION);
  await rejectsWith(() => api(fakeFetch(() => Promise.reject(new TypeError('Failed to fetch'))).fetch).me(), ERR.E_SERVER_UNREACHABLE);
});

test('a fetch that fails with "redirect" in its message is a refused redirect, not a network problem', async () => {
  const f = fakeFetch(() => Promise.reject(new TypeError('fetch failed', { cause: new Error('unexpected redirect') })));
  await rejectsWith(() => api(f.fetch, { maxRetries: 2 }).me(), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(f.calls.length, 1);
});

test('contracts 6.2: delete and abort calls treat 404 as done, other calls report it', async () => {
  const { fetch } = fakeFetch(() => errorResponse('E_NOT_FOUND', 404));
  const a = api(fetch);
  await a.deleteVideo(VIDEO_ID);
  await a.abortUpload(VIDEO_ID, UPLOAD_ID);
  await a.deleteFile(VIDEO_ID, 'pattern.json');
  await rejectsWith(() => a.getVideo(VIDEO_ID), ERR.E_SERVER_REJECTED);
});

test('contracts 9.6: createVideo for an id that exists (409) returns that video without an upload', async () => {
  const existing = videoInfo({ status: 'recording' });
  const { fetch } = fakeFetch(() => json({ error: { code: 'E_CONFLICT', message: 'x' }, video: existing }, 409));
  assert.deepEqual(await api(fetch).createVideo(CREATE_BODY), { video: existing, upload: null });
  await rejectsWith(() => api(fakeFetch(() => errorResponse('E_CONFLICT', 409)).fetch).createVideo(CREATE_BODY), ERR.E_SERVER_CONFLICT);
  await rejectsWith(() => api(fakeFetch(() => json({ error: { code: 'E_CONFLICT', message: 'x' }, video: { id: 5 } }, 409)).fetch).createVideo(CREATE_BODY), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal((await api(fakeFetch(() => json({ video: videoInfo(), upload: null }, 201)).fetch).createVideo(CREATE_BODY)).upload, null);
});

// ---------------------------------------------------------------------------------------------
// Retry policy
// ---------------------------------------------------------------------------------------------

test('contracts 9.1 / 16.7: calls that are safe to repeat retry twice with backoff, then give up', async () => {
  /** @type {number[]} */
  const waits = [];
  const sleep = async (/** @type {number} */ ms) => void waits.push(ms);
  let n = 0;
  const flaky = fakeFetch(() => (++n < 3 ? new Response('down', { status: 503 }) : json(videoInfo())));
  const info = await api(flaky.fetch, { maxRetries: 2, sleep, random: () => 0 }).getVideo(VIDEO_ID);
  assert.equal(info.id, VIDEO_ID);
  assert.equal(flaky.calls.length, 3);
  assert.deepEqual(waits, [1000, 2000]);

  waits.length = 0;
  const down = fakeFetch(() => new Response('down', { status: 503 }));
  await rejectsWith(() => api(down.fetch, { maxRetries: 2, sleep, random: () => 0.5 }).getVideo(VIDEO_ID), ERR.E_SERVER_UNREACHABLE);
  assert.equal(down.calls.length, 3);
  assert.deepEqual(waits, [1100, 2200]);
});

test('retry: a network error is retried for putPart, putFile, deleteVideo, updateVideo and createVideo', async () => {
  /** @type {[(a: Api) => Promise<any>, Response][]} */
  const cases = [
    [(a) => a.putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x'])), json({ partNumber: 1, etag: 'e' })],
    [(a) => a.putFile(VIDEO_ID, 'ai.md', new Blob(['x']), 'text/markdown'), json({ name: 'ai.md', bytes: 1 })],
    [(a) => a.deleteVideo(VIDEO_ID), new Response(null, { status: 204 })],
    [(a) => a.updateVideo(VIDEO_ID, { allowDownload: true }), json(videoInfo())],
    [(a) => a.createVideo(CREATE_BODY), json({ video: videoInfo(), upload: null }, 201)],
  ];
  for (const [run, reply] of cases) {
    const { fetch, calls } = fakeFetch((_, n) => {
      if (n === 1) throw new TypeError('terminated');
      return reply;
    });
    await run(api(fetch, { maxRetries: 2 }));
    assert.equal(calls.length, 2);
  }
});

test('retry: calls that are not safe to repeat are tried once (startUpload, completeUpload, newLink, postSegment)', async () => {
  /** @type {((a: Api) => Promise<any>)[]} */
  const runs = [
    (a) => a.startUpload(VIDEO_ID, { mimeType: 'video/mp4', hidePrevious: false }),
    (a) => a.completeUpload(VIDEO_ID, UPLOAD_ID, COMPLETE_BODY),
    (a) => a.newLink(VIDEO_ID),
    (a) => a.postSegment(VIDEO_ID, 0, new Blob(['x']), { startMs: 0, durationMs: 1000 }),
  ];
  for (const run of runs) {
    const { fetch, calls } = fakeFetch(() => new Response('down', { status: 503 }));
    await rejectsWith(() => run(api(fetch, { maxRetries: 2 })), ERR.E_SERVER_UNREACHABLE);
    assert.equal(calls.length, 1);
  }
});

test('retry: 4xx answers, auth failures, the AI limit and malformed replies are never retried', async () => {
  for (const reply of [() => errorResponse('E_BAD_REQUEST', 400), () => errorResponse('E_AUTH', 401), () => errorResponse('E_AI_LIMIT', 429), () => errorResponse('E_STORAGE_FULL', 507), () => json({ nope: 1 }), () => new Response('x', { status: 200 })]) {
    const { fetch, calls } = fakeFetch(reply);
    await api(fetch, { maxRetries: 2 }).getVideo(VIDEO_ID).catch(() => {});
    assert.equal(calls.length, 1);
  }
});

test('429 with a short Retry-After is waited out inside the call, a long one is reported with retryAt', async () => {
  /** @type {number[]} */
  const waits = [];
  let n = 0;
  const short = fakeFetch(() => (++n === 1 ? errorResponse('E_RATE_LIMITED', 429, {}, { 'Retry-After': '2' }) : json(videoInfo())));
  await api(short.fetch, { maxRetries: 2, sleep: async (/** @type {number} */ ms) => void waits.push(ms), now: () => 1000 }).getVideo(VIDEO_ID);
  assert.equal(short.calls.length, 2);
  assert.deepEqual(waits, [2000]);

  const long = fakeFetch(() => errorResponse('E_RATE_LIMITED', 429, {}, { 'Retry-After': '60' }));
  const e = await rejectsWith(() => api(long.fetch, { maxRetries: 2, now: () => 1000 }).getVideo(VIDEO_ID), ERR.E_SERVER_RATE_LIMITED);
  assert.equal(e.retryAt, 61_000);
  assert.equal(long.calls.length, 1);
});

// ---------------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------------

test('contracts 16.7: a reply that is not JSON, or has the wrong shape, is E_SERVER_NOT_SHUTTLE', async () => {
  /** @type {(a: Api) => Promise<any>} */
  const getVideo = (a) => a.getVideo(VIDEO_ID);
  /** @type {(a: Api) => Promise<any>} */
  const me = (a) => a.me();
  /** @type {(a: Api) => Promise<any>} */
  const list = (a) => a.listVideos();
  /** @type {(a: Api) => Promise<any>} */
  const upload = (a) => a.startUpload(VIDEO_ID, { mimeType: 'video/mp4', hidePrevious: false });
  /** @type {(a: Api) => Promise<any>} */
  const part = (a) => a.putPart(VIDEO_ID, UPLOAD_ID, 3, new Blob(['x']));
  /** @type {(a: Api) => Promise<any>} */
  const getUpload = (a) => a.getUpload(VIDEO_ID, UPLOAD_ID);
  /** @type {(a: Api) => Promise<any>} */
  const segment = (a) => a.postSegment(VIDEO_ID, 2, new Blob(['x']), { startMs: 0, durationMs: 1 });
  /** @type {[string, (a: Api) => Promise<any>, () => Response][]} */
  const bad = [
    ['html', me, () => new Response('<html>hi</html>', { status: 200 })],
    ['empty 200', me, () => new Response('', { status: 200 })],
    ['truncated json', me, () => new Response('{"apiVersion":1,', { status: 200 })],
    ['array', getVideo, () => json([])],
    ['null', getVideo, () => json(null)],
    ['video missing slug', getVideo, () => json({ ...videoInfo(), slug: undefined })],
    ['video bytes as text', getVideo, () => json(videoInfo({ bytes: '5' }))],
    ['video negative bytes', getVideo, () => json(videoInfo({ bytes: -1 }))],
    ['video kind', getVideo, () => json(videoInfo({ kind: 'audio' }))],
    ['video status', getVideo, () => json(videoInfo({ status: 'weird' }))],
    ['video flag', getVideo, () => json(videoInfo({ revoked: 'no' }))],
    ['video expiresAt', getVideo, () => json(videoInfo({ expiresAt: 5 }))],
    ['list without videos', list, () => json({ nextCursor: null })],
    ['list item', list, () => json({ videos: [{}], nextCursor: null })],
    ['list cursor', list, () => json({ videos: [], nextCursor: 5 })],
    ['me usage', me, () => json({ ...ME, usage: { bytes: 1 } })],
    ['me ai', me, () => json({ ...ME, ai: { secondsToday: 1, dailySeconds: 1, resetAt: null } })],
    ['me limits', me, () => json({ ...ME, limits: null })],
    ['health name', (a) => a.health(), () => json({ ...HEALTH, name: 'nginx' })],
    ['health list', (a) => a.health(), () => json([HEALTH])],
    ['upload without id', upload, () => json({ partSize: 1 }, 201)],
    ['upload part size 0', upload, () => json({ uploadId: 'u', partSize: 0 }, 201)],
    ['part number mismatch', part, () => json({ partNumber: 4, etag: 'e' })],
    ['part without etag', part, () => json({ partNumber: 3 })],
    ['upload state', getUpload, () => json({ uploadId: 'u', state: 'x', parts: [] })],
    ['upload parts', getUpload, () => json({ uploadId: 'u', state: 'open', parts: [{ partNumber: 1 }] })],
    ['upload parts type', getUpload, () => json({ uploadId: 'u', state: 'open', parts: 'x' })],
    ['file result', (a) => a.putFile(VIDEO_ID, 'ai.md', new Blob(['x']), 'text/markdown'), () => json({ name: 'ai.md' })],
    ['segment number', segment, () => json({ ...SEGMENT, n: 3 })],
    ['segment cues', segment, () => json({ ...SEGMENT, cues: [{ startMs: 1 }] })],
    ['segment cues type', segment, () => json({ ...SEGMENT, cues: null })],
    ['segment list', (a) => a.listSegments(VIDEO_ID), () => json({ segments: {} })],
    ['create without video', (a) => a.createVideo(CREATE_BODY), () => json({ upload: null }, 201)],
  ];
  for (const [name, run, reply] of bad) {
    await rejectsWith(() => run(api(fakeFetch(reply).fetch)), ERR.E_SERVER_NOT_SHUTTLE).catch((e) => {
      throw new Error(`${name}: ${e.message}`);
    });
  }
});

test('contracts 6.2: health says E_SERVER_VERSION for another apiVersion, or for a Shuttle server that says none', async () => {
  await rejectsWith(() => api(fakeFetch(() => json({ ...HEALTH, apiVersion: 0 })).fetch).health(), ERR.E_SERVER_VERSION);
  // A newer server: the extension is the one to update.
  await rejectsWith(() => api(fakeFetch(() => json({ ...HEALTH, apiVersion: 2 })).fetch).health(), ERR.E_EXTENSION_OLD);
  await rejectsWith(() => api(fakeFetch(() => json({ name: 'shuttle', version: '0.0.1' })).fetch).health(), ERR.E_SERVER_VERSION);
  await rejectsWith(() => api(fakeFetch(() => json({ ...ME, apiVersion: 0 })).fetch).me(), ERR.E_SERVER_VERSION);
  await rejectsWith(() => api(fakeFetch(() => json({ ...ME, apiVersion: 2 })).fetch).me(), ERR.E_EXTENSION_OLD);
  assert.deepEqual(await api(fakeFetch(() => json({ ...HEALTH, extra: 'ignored' })).fetch).health(), HEALTH);
});

test('replies: unknown extra fields are not passed on', async () => {
  const v = await api(fakeFetch(() => json({ ...videoInfo(), secret: 'x' })).fetch).getVideo(VIDEO_ID);
  assert.ok(!('secret' in v));
  assert.deepEqual(v, videoInfo());
});

test('replies: success values of every call', async () => {
  const a = (/** @type {() => Response} */ r) => api(fakeFetch(r).fetch);
  assert.deepEqual(await a(() => json(ME)).me(), ME);
  assert.deepEqual(await a(() => json({ videos: [videoInfo()], nextCursor: 'abc' })).listVideos('x'), { videos: [videoInfo()], nextCursor: 'abc' });
  const created = { video: videoInfo(), upload: { uploadId: UPLOAD_ID, partSize: 8_388_608 } };
  assert.deepEqual(await a(() => json(created, 201)).createVideo({ ...CREATE_BODY, media: { mimeType: 'video/mp4' } }), created);
  assert.equal((await a(() => json(videoInfo({ revoked: true }))).revoke(VIDEO_ID)).revoked, true);
  const info = { uploadId: UPLOAD_ID, state: 'open', parts: [{ partNumber: 1, etag: 'e', size: 5 }] };
  assert.deepEqual(await a(() => json(info)).getUpload(VIDEO_ID, UPLOAD_ID), info);
  assert.deepEqual(await a(() => json({ segments: [SEGMENT] })).listSegments(VIDEO_ID), [SEGMENT]);
  assert.deepEqual(await a(() => json(SEGMENT)).postSegment(VIDEO_ID, 2, new Blob(['x']), { startMs: 60_000, durationMs: 30_000 }), SEGMENT);
  assert.deepEqual(await a(() => json({ name: 'ai.md', bytes: 4 })).putFile(VIDEO_ID, 'ai.md', new Blob(['x']), 'text/markdown; charset=utf-8'), { name: 'ai.md', bytes: 4 });
  assert.equal(await a(() => new Response(null, { status: 204 })).deleteVideo(VIDEO_ID), undefined);
});

/**
 * A reply whose body comes in chunks and reports when it was cancelled.
 * @param {Uint8Array[]} chunks
 * @param {Record<string, string>} [headers]
 * @param {number} [status]
 * @returns {{ response: Response, cancelled: () => boolean }}
 */
function streamed(chunks, headers = {}, status = 200) {
  let cancelled = false;
  let i = 0;
  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks[i++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { response: new Response(body, { status, headers }), cancelled: () => cancelled };
}

test('replies: more than the size limit is refused, by Content-Length or while reading, and the stream is stopped', async () => {
  const declared = streamed([new Uint8Array(10)], { 'content-length': String(5 * 1024 * 1024) });
  await rejectsWith(() => api(fakeFetch(() => declared.response).fetch).me(), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(declared.cancelled(), true);

  const big = streamed(Array.from({ length: 20 }, () => new Uint8Array(100 * 1024).fill(0x20)));
  await rejectsWith(() => api(fakeFetch(() => big.response).fetch).me(), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(big.cancelled(), true);

  // The list calls may be larger than a single object.
  const text = { videos: Array.from({ length: 100 }, () => videoInfo({ title: 'x'.repeat(2000) })), nextCursor: null };
  assert.ok(JSON.stringify(text).length > 200_000);
  assert.equal((await api(fakeFetch(() => json(text)).fetch).listVideos()).videos.length, 100);
});

test('replies: an error body larger than 64 KiB is not read in full', async () => {
  const big = streamed(Array.from({ length: 20 }, () => new Uint8Array(100 * 1024).fill(0x20)), {}, 500);
  await rejectsWith(() => api(fakeFetch(() => big.response).fetch).me(), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(big.cancelled(), true);
});

test('replies: a fetch implementation without a body stream still gets the size limit', async () => {
  const noStream = { status: 200, headers: new Headers(), body: null, text: async () => 'x'.repeat(2 * 1024 * 1024) };
  await rejectsWith(() => api(fakeFetch(() => /** @type {any} */ (noStream)).fetch).me(), ERR.E_SERVER_NOT_SHUTTLE);
  const small = { status: 200, headers: new Headers(), body: null, text: async () => JSON.stringify(ME) };
  assert.deepEqual(await api(fakeFetch(() => /** @type {any} */ (small)).fetch).me(), ME);
});

test('a reply that breaks off while it is being read is E_SERVER_UNREACHABLE', async () => {
  const body = new ReadableStream({
    pull() {
      throw new TypeError('terminated');
    },
  });
  await rejectsWith(() => api(fakeFetch(() => new Response(body, { status: 200 })).fetch).me(), ERR.E_SERVER_UNREACHABLE);
});

// ---------------------------------------------------------------------------------------------
// Arguments checked before a request
// ---------------------------------------------------------------------------------------------

test('arguments the server would refuse are refused before a request', async () => {
  const { fetch, calls } = fakeFetch(() => json(videoInfo()));
  const a = api(fetch);
  await rejectsWith(() => a.updateVideo(VIDEO_ID, {}), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.updateVideo(VIDEO_ID, /** @type {any} */ ({ slug: 'x' })), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putFile(VIDEO_ID, 'evil.sh', new Blob(['x']), 'text/plain'), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putFile(VIDEO_ID, '../pattern.json', new Blob(['x']), 'application/json'), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putFile(VIDEO_ID, 'steps/step-1.webp', new Blob(['x']), 'image/webp'), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putFile(VIDEO_ID, 'pattern.json', new Blob(['x']), 'text/html'), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.deleteFile(VIDEO_ID, 'nope.txt'), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putPart(VIDEO_ID, UPLOAD_ID, 0, new Blob(['x'])), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.putPart(VIDEO_ID, UPLOAD_ID, 10_001, new Blob(['x'])), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.postSegment(VIDEO_ID, 1000, new Blob(['x']), { startMs: 0, durationMs: 1 }), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.postSegment(VIDEO_ID, 1, new Blob(['x']), { startMs: 0, durationMs: 35_001 }), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => a.postSegment(VIDEO_ID, 1, new Blob(['x']), { startMs: -1, durationMs: 1 }), ERR.E_SERVER_REJECTED);
  assert.equal(calls.length, 0);
});

test('contracts 10.4: each derived file is sent with the type the server expects', async () => {
  const files = /** @type {[string, string][]} */ ([
    ['poster.webp', 'image/webp'], ['captions.vtt', 'text/vtt'], ['transcript.json', 'application/json'],
    ['pattern.json', 'application/json'], ['pattern.md', 'text/markdown'], ['ai.md', 'text/markdown'], ['steps/step-123.webp', 'image/webp'],
  ]);
  for (const [name, type] of files) {
    const f = fakeFetch(() => json({ name, bytes: 1 }));
    await api(f.fetch).putFile(VIDEO_ID, name, new Blob(['x']), `${type}; charset=utf-8`);
    assert.equal(f.calls[0]?.init.headers['Content-Type'], `${type}; charset=utf-8`);
    assert.ok(f.calls[0]?.url.endsWith(`/files/${name}`));
  }
});

test('the built-in wait uses a timer, and a caller abort cuts it short', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let n = 0;
    const flaky = fakeFetch(() => (++n === 1 ? new Response('down', { status: 503 }) : json(videoInfo())));
    const done = createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: flaky.fetch, random: () => 0 }).getVideo(VIDEO_ID);
    await new Promise((r) => setImmediate(r));
    assert.equal(flaky.calls.length, 1);
    mock.timers.tick(999);
    await new Promise((r) => setImmediate(r));
    assert.equal(flaky.calls.length, 1);
    mock.timers.tick(1);
    assert.equal((await done).id, VIDEO_ID);
    assert.equal(flaky.calls.length, 2);

    const ctl = new AbortController();
    const down = fakeFetch(() => new Response('down', { status: 503 }));
    const waiting = createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: down.fetch, random: () => 0 }).putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x']), { signal: ctl.signal });
    await new Promise((r) => setImmediate(r));
    ctl.abort();
    await assert.rejects(waiting, (e) => /** @type {any} */ (e).name === 'AbortError');
    assert.equal(down.calls.length, 1);
    const early = new AbortController();
    early.abort();
    await assert.rejects(createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl: down.fetch }).putPart(VIDEO_ID, UPLOAD_ID, 1, new Blob(['x']), { signal: early.signal }), (e) => /** @type {any} */ (e).name === 'AbortError');
  } finally {
    mock.timers.reset();
  }
});
