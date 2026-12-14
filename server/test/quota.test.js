// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, createVideo, putPart, putFile, bytesOf, newVideoId, bodyJson } from './helpers.js';

test('T-16 507 E_STORAGE_FULL when a part would pass MAX_TOTAL_BYTES', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '1000', MAX_VIDEO_BYTES: '100000' } });
  const { video, upload } = await createVideo(env);
  const uploadId = /** @type {any} */ (upload).uploadId;
  assert.equal((await putPart(env, video.id, uploadId, 1, bytesOf(600))).status, 200);
  const res = await putPart(env, video.id, uploadId, 2, bytesOf(500));
  assert.equal(res.status, 507);
  assert.equal((await res.json()).error.code, 'E_STORAGE_FULL');
  // Re-sending part 1 at the same size replaces it, so it still fits.
  assert.equal((await putPart(env, video.id, uploadId, 1, bytesOf(600))).status, 200);
});

test('T-16 507 when a part would pass MAX_VIDEO_BYTES for that video', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '100000', MAX_VIDEO_BYTES: '1000' } });
  const { video, upload } = await createVideo(env);
  const uploadId = /** @type {any} */ (upload).uploadId;
  await putPart(env, video.id, uploadId, 1, bytesOf(900));
  assert.equal((await putPart(env, video.id, uploadId, 2, bytesOf(200))).status, 507);
  // Another video has its own allowance.
  const other = await createVideo(env);
  assert.equal((await putPart(env, other.video.id, /** @type {any} */ (other.upload).uploadId, 1, bytesOf(900))).status, 200);
});

test('T-16 507 for files at the cap, and for new videos and uploads when the server is full', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '1000' } });
  const { video, upload } = await createVideo(env);
  assert.equal((await putFile(env, video.id, 'ai.md', 'x'.repeat(900), 'text/markdown')).status, 200);
  assert.equal((await putFile(env, video.id, 'pattern.md', 'x'.repeat(200), 'text/markdown')).status, 507);
  assert.equal((await putFile(env, video.id, 'ai.md', 'x'.repeat(950), 'text/markdown')).status, 200, 'replacing counts the old size out');
  await putFile(env, video.id, 'pattern.md', 'x'.repeat(50), 'text/markdown');
  const me = await (await call(env, 'GET', '/api/me')).json();
  assert.equal(me.usage.bytes, 1000);
  const res = await call(env, 'POST', '/api/videos', { json: { id: newVideoId(), title: 'More', kind: 'steps' } });
  assert.equal(res.status, 507);
  assert.equal((await call(env, 'POST', `/api/videos/${video.id}/uploads`, { json: { mimeType: 'video/mp4' } })).status, 507);
  assert.equal((await putPart(env, video.id, /** @type {any} */ (upload).uploadId, 1, bytesOf(1))).status, 507);
  // Deleting frees the space.
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}`)).status, 204);
  assert.equal((await call(env, 'POST', '/api/videos', { json: { id: newVideoId(), title: 'More', kind: 'steps' } })).status, 201);
  assert.equal((await bodyJson(await call(env, 'GET', '/api/me'))).usage.bytes, 0);
});

/**
 * Makes R2 writes take a real moment, as they do on Cloudflare, so parallel requests overlap
 * between their cap check and their write.
 * @param {any} env
 */
function slowR2(env) {
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const put = env.BUCKET.put.bind(env.BUCKET);
  env.BUCKET.put = async (/** @type {any[]} */ ...a) => (await wait(), put(...a));
  const resume = env.BUCKET.resumeMultipartUpload.bind(env.BUCKET);
  env.BUCKET.resumeMultipartUpload = (/** @type {any[]} */ ...a) => {
    const u = resume(...a);
    const part = u.uploadPart.bind(u);
    return { ...u, uploadPart: async (/** @type {any[]} */ ...b) => (await wait(), part(...b)) };
  };
}

test('L2: parallel parts cannot pass MAX_TOTAL_BYTES together (reserved first in one conditional INSERT)', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '1000', MAX_VIDEO_BYTES: '100000' } });
  const { video, upload } = await createVideo(env);
  const uploadId = /** @type {any} */ (upload).uploadId;
  slowR2(env);
  const res = await Promise.all([1, 2, 3, 4, 5].map((n) => putPart(env, video.id, uploadId, n, bytesOf(300, n))));
  const codes = res.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 200, 200, 507, 507]);
  assert.equal(env.DB.get('SELECT COALESCE(SUM(size), 0) AS b FROM upload_parts').b, 900);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM storage_reservations').n, 0, 'every reservation released');
  assert.equal((await bodyJson(await call(env, 'GET', '/api/me'))).usage.bytes, 900);
});

test('L2: parallel parts cannot pass MAX_VIDEO_BYTES for one video together', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '100000', MAX_VIDEO_BYTES: '1000' } });
  const { video, upload } = await createVideo(env);
  const uploadId = /** @type {any} */ (upload).uploadId;
  slowR2(env);
  const res = await Promise.all([1, 2, 3, 4].map((n) => putPart(env, video.id, uploadId, n, bytesOf(400, n))));
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 507, 507]);
});

test('L2: parallel file writes cannot pass MAX_TOTAL_BYTES together', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '1000' } });
  const { video } = await createVideo(env);
  slowR2(env);
  const res = await Promise.all([
    putFile(env, video.id, 'ai.md', 'x'.repeat(600), 'text/markdown'),
    putFile(env, video.id, 'pattern.md', 'y'.repeat(600), 'text/markdown'),
  ]);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 507]);
  assert.equal(env.DB.get('SELECT COALESCE(SUM(bytes), 0) AS b FROM files').b, 600);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM storage_reservations').n, 0);
});

test('L2: a failed R2 write gives its reservation back; stale reservations are cleaned up by the cron', async () => {
  const { env } = makeEnv({ vars: { MAX_TOTAL_BYTES: '1000' } });
  const { video, upload } = await createVideo(env);
  const put = env.BUCKET.put.bind(env.BUCKET);
  env.BUCKET.put = /** @type {any} */ (async () => {
    throw new Error('R2 down');
  });
  assert.equal((await putFile(env, video.id, 'ai.md', 'x'.repeat(900), 'text/markdown')).status, 500);
  env.BUCKET.put = put;
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM storage_reservations').n, 0);
  assert.equal((await putFile(env, video.id, 'ai.md', 'x'.repeat(900), 'text/markdown')).status, 200);
  // A reservation left behind by a crash counts until the daily clean-up removes it.
  const now = Date.now();
  env.DB.run('INSERT INTO storage_reservations (id, video_id, bytes, created_at) VALUES (?, ?, ?, ?)', 'r_stale', video.id, 100, now - 2 * 86400_000);
  assert.equal((await putPart(env, video.id, /** @type {any} */ (upload).uploadId, 1, bytesOf(1))).status, 507);
  const { runScheduled } = await import('../src/cron.js');
  await runScheduled(/** @type {any} */ (env), now);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM storage_reservations').n, 0);
  assert.equal((await putPart(env, video.id, /** @type {any} */ (upload).uploadId, 1, bytesOf(1))).status, 200);
});
