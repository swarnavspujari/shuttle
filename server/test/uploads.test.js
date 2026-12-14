// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, createVideo, readyVideo, putPart, bytesOf, bodyJson, sendMedia } from './helpers.js';

const MIB = 1024 * 1024;
const PART = 8 * MIB;

/** @param {any} env @param {string} id @param {string} uploadId @param {any[]} parts @param {number} bytes */
function complete(env, id, uploadId, parts, bytes) {
  return call(env, 'POST', `/api/videos/${id}/uploads/${uploadId}/complete`, {
    json: { parts, durationMs: 60000, width: 1280, height: 720, bytes, final: true },
  });
}

test('multipart flow with parts sent out of order and one re-sent; GET lists parts; complete → ready', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  const id = video.id;
  const uploadId = /** @type {any} */ (upload).uploadId;
  const data = bytesOf(2 * PART + 1234, 7);
  const chunks = [data.slice(0, PART), data.slice(PART, 2 * PART), data.slice(2 * PART)];
  /** @type {Record<number, string>} */
  const etags = {};
  for (const n of [3, 1, 2]) {
    const res = await putPart(env, id, uploadId, n, chunks[n - 1]);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.partNumber, n);
    etags[n] = j.etag;
  }
  // Re-sending part 2 replaces it (new etag, same size).
  const again = await bodyJson(await putPart(env, id, uploadId, 2, chunks[1]));
  assert.notEqual(again.etag, etags[2]);
  etags[2] = again.etag;

  const state = await (await call(env, 'GET', `/api/videos/${id}/uploads/${uploadId}`)).json();
  assert.equal(state.uploadId, uploadId);
  assert.equal(state.state, 'open');
  assert.deepEqual(state.parts, [
    { partNumber: 1, etag: etags[1], size: PART },
    { partNumber: 2, etag: etags[2], size: PART },
    { partNumber: 3, etag: etags[3], size: 1234 },
  ]);
  const me = await (await call(env, 'GET', '/api/me')).json();
  assert.equal(me.usage.bytes, data.length, 'open parts count toward storage');

  const res = await complete(env, id, uploadId, [1, 2, 3].map((n) => ({ partNumber: n, etag: etags[n] })), data.length);
  assert.equal(res.status, 200);
  const info = await res.json();
  assert.equal(info.status, 'ready');
  assert.equal(info.bytes, data.length);
  assert.equal(info.durationMs, 60000);
  assert.equal(info.width, 1280);
  const key = `videos/${id}/media/${uploadId}.mp4`;
  assert.deepEqual(env.BUCKET.objects.get(key)?.data, data);
  assert.equal(env.BUCKET.objects.get(key)?.httpMetadata.contentType, 'video/mp4');
  assert.equal((await (await call(env, 'GET', `/api/videos/${id}/uploads/${uploadId}`)).json()).state, 'complete');
  // Completed: no more parts, no second complete.
  assert.equal((await putPart(env, id, uploadId, 1, chunks[0])).status, 409);
  assert.equal((await complete(env, id, uploadId, [{ partNumber: 1, etag: etags[1] }], PART)).status, 409);
});

test('409 for missing parts, wrong etags, gaps, unlisted parts, non-uniform sizes, bytes mismatch', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  const id = video.id;
  const uploadId = /** @type {any} */ (upload).uploadId;
  const p1 = await bodyJson(await putPart(env, id, uploadId, 1, bytesOf(PART)));
  const p2 = await bodyJson(await putPart(env, id, uploadId, 2, bytesOf(100)));
  const p3 = await bodyJson(await putPart(env, id, uploadId, 3, bytesOf(200)));
  const cases = [
    [[{ partNumber: 1, etag: p1.etag }, { partNumber: 2, etag: p2.etag }], PART + 100], // part 3 not listed
    [[{ partNumber: 1, etag: p1.etag }, { partNumber: 3, etag: p3.etag }], PART + 200], // gap
    [[{ partNumber: 2, etag: p2.etag }, { partNumber: 1, etag: p1.etag }, { partNumber: 3, etag: p3.etag }], PART + 300], // order
    [[{ partNumber: 1, etag: 'nope' }, { partNumber: 2, etag: p2.etag }, { partNumber: 3, etag: p3.etag }], PART + 300], // etag
    [[{ partNumber: 1, etag: p1.etag }, { partNumber: 2, etag: p2.etag }, { partNumber: 3, etag: p3.etag }], PART + 300], // sizes 8M,100,200
  ];
  for (const [parts, bytes] of cases) {
    const res = await complete(env, id, uploadId, /** @type {any[]} */ (parts), Number(bytes));
    assert.equal(res.status, 409, JSON.stringify(parts).slice(0, 80));
    assert.equal((await res.json()).error.code, 'E_CONFLICT');
  }
  // Fix part 2 to full size: then only the bytes check is left.
  const p2b = await bodyJson(await putPart(env, id, uploadId, 2, bytesOf(PART)));
  const good = [{ partNumber: 1, etag: p1.etag }, { partNumber: 2, etag: p2b.etag }, { partNumber: 3, etag: p3.etag }];
  assert.equal((await complete(env, id, uploadId, good, 5)).status, 409);
  assert.equal((await complete(env, id, uploadId, good, 2 * PART + 200)).status, 200);
});

test('part validation: 411 without Content-Length, 413 over 8 MiB, 415 wrong type, 400 bad n or empty, 404 unknown upload', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  const id = video.id;
  const uploadId = /** @type {any} */ (upload).uploadId;
  const url = `/api/videos/${id}/uploads/${uploadId}/parts/1`;
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(5)); c.close(); } });
  assert.equal((await call(env, 'PUT', url, { body: stream, headers: { 'Content-Type': 'application/octet-stream' } })).status, 411);
  assert.equal((await call(env, 'PUT', url, { body: new Uint8Array(5), headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(PART + 1) } })).status, 413);
  assert.equal((await call(env, 'PUT', url, { body: new Uint8Array(5), headers: { 'Content-Type': 'video/mp4' } })).status, 415);
  assert.equal((await call(env, 'PUT', url, { body: new Uint8Array(0), headers: { 'Content-Type': 'application/octet-stream' } })).status, 400);
  for (const n of ['0', '10001', 'x', '-1']) {
    assert.equal((await putPart(env, id, uploadId, /** @type {any} */ (n), new Uint8Array(5))).status, 400, n);
  }
  assert.equal((await putPart(env, id, 'u_' + 'z'.repeat(22), 1, new Uint8Array(5))).status, 404);
  assert.equal((await putPart(env, id, 'bad', 1, new Uint8Array(5))).status, 404);
});

test('POST uploads aborts the other open upload; DELETE aborts; aborted upload is 409 for parts', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  const id = video.id;
  const first = /** @type {any} */ (upload).uploadId;
  await putPart(env, id, first, 1, bytesOf(10));
  const res = await call(env, 'POST', `/api/videos/${id}/uploads`, { json: { mimeType: 'video/webm', hidePrevious: false } });
  assert.equal(res.status, 201);
  const second = (await res.json()).uploadId;
  assert.equal((await (await call(env, 'GET', `/api/videos/${id}/uploads/${first}`)).json()).state, 'aborted');
  assert.equal((await putPart(env, id, first, 1, bytesOf(10))).status, 409);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM upload_parts WHERE upload_id = ?', first).n, 0);

  await putPart(env, id, second, 1, bytesOf(10));
  assert.equal((await call(env, 'DELETE', `/api/videos/${id}/uploads/${second}`)).status, 204);
  const st = await (await call(env, 'GET', `/api/videos/${id}/uploads/${second}`)).json();
  assert.equal(st.state, 'aborted');
  assert.deepEqual(st.parts, []);
  assert.equal((await (await call(env, 'GET', `/api/videos/${id}`)).json()).status, 'recording');
  assert.equal((await call(env, 'POST', `/api/videos/${id}/uploads`, { json: { mimeType: 'video/ogg' } })).status, 400);
  assert.equal((await call(env, 'POST', `/api/videos/${id}/uploads`, { json: { mimeType: 'video/mp4', extra: 1 } })).status, 400);
  const steps = await createVideo(env, { kind: 'steps', media: null });
  assert.equal((await call(env, 'POST', `/api/videos/${steps.video.id}/uploads`, { json: { mimeType: 'video/mp4' } })).status, 400);
});

test('T-15 hidePrevious → processing (viewer sees "almost ready"); complete deletes the previous media object', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const oldKey = env.DB.get('SELECT media_key FROM videos WHERE id = ?', v.id).media_key;
  assert.ok(env.BUCKET.objects.has(oldKey));
  const res = await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: true } });
  const { uploadId } = await res.json();
  assert.equal((await (await call(env, 'GET', `/api/videos/${v.id}`)).json()).status, 'processing');
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /This video is almost ready/);
  const media = await call(env, 'GET', `/v/${v.slug}/media`);
  assert.equal(media.status, 503, 'the untrimmed copy is hidden at once');
  assert.equal(media.headers.get('Retry-After'), '15');

  const trimmed = bytesOf(3000, 9);
  const info = await sendMedia(env, v.id, uploadId, trimmed);
  assert.equal(info.status, 'ready');
  assert.equal(env.BUCKET.objects.has(oldKey), false, 'previous object deleted');
  assert.deepEqual(env.BUCKET.keys(`videos/${v.id}/media/`), [`videos/${v.id}/media/${uploadId}.mp4`]);
  const full = await call(env, 'GET', `/v/${v.slug}/media`);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), trimmed);
});

test('a plain re-send (hidePrevious false) keeps the live copy playing until complete', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const { uploadId } = await bodyJson(await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: false } }));
  assert.equal((await (await call(env, 'GET', `/api/videos/${v.id}`)).json()).status, 'ready');
  assert.deepEqual(new Uint8Array(await (await call(env, 'GET', `/v/${v.slug}/media`)).arrayBuffer()), v.data);
  await sendMedia(env, v.id, uploadId, bytesOf(500, 3));
  assert.equal((await (await call(env, 'GET', `/v/${v.slug}/media`)).arrayBuffer()).byteLength, 500);
});

test('complete body validation → 400', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  const uploadId = /** @type {any} */ (upload).uploadId;
  const p = await bodyJson(await putPart(env, video.id, uploadId, 1, bytesOf(10)));
  const base = { parts: [{ partNumber: 1, etag: p.etag }], durationMs: 1000, width: 1, height: 1, bytes: 10, final: false };
  for (const body of [
    { ...base, parts: [] }, { ...base, parts: 'x' }, { ...base, durationMs: 7_260_001 }, { ...base, durationMs: -1 },
    { ...base, width: 1.5 }, { ...base, bytes: '10' }, { ...base, final: 'no' }, { ...base, extra: true },
    { ...base, parts: [{ partNumber: '1', etag: p.etag }] },
  ]) {
    const res = await call(env, 'POST', `/api/videos/${video.id}/uploads/${uploadId}/complete`, { json: body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
  }
});
