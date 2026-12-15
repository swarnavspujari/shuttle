// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeEnv, call, createVideo, readyVideo, newVideoId, linkKey, putFile, webp, ORIGIN, bodyJson,
} from './helpers.js';

const INFO_KEYS = [
  'id', 'slug', 'link', 'kind', 'title', 'status', 'mimeType', 'bytes', 'durationMs', 'width', 'height',
  'hasPoster', 'hasTranscript', 'hasPattern', 'stepCount', 'hasPassword', 'expiresAt', 'allowDownload',
  'revoked', 'keepMedia', 'mediaRemovedAt', 'viewCount', 'createdAt', 'updatedAt',
].sort();

test('POST /api/videos with media → 201 { video: VideoInfo, upload }', async () => {
  const { env } = makeEnv();
  const id = newVideoId();
  const res = await call(env, 'POST', '/api/videos', {
    json: { id, title: 'Demo', kind: 'video', media: { mimeType: 'video/webm' }, link: { password: null, expiresAt: null, allowDownload: true } },
  });
  assert.equal(res.status, 201);
  const { video, upload } = await res.json();
  assert.deepEqual(Object.keys(video).sort(), INFO_KEYS);
  assert.equal(video.id, id);
  assert.match(video.slug, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(video.link, `${ORIGIN}/v/${video.slug}`);
  assert.equal(video.status, 'recording');
  assert.equal(video.allowDownload, true);
  assert.equal(video.hasPassword, false);
  assert.match(upload.uploadId, /^u_[A-Za-z0-9_-]{22}$/);
  assert.equal(upload.partSize, 8388608);
  assert.equal(env.BUCKET.uploads.size, 1);
});

test('POST /api/videos for steps → processing, no upload; same id again → 409 with the video', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env, { kind: 'steps', media: null });
  assert.equal(video.status, 'processing');
  assert.equal(upload, null);
  const res = await call(env, 'POST', '/api/videos', { json: { id: video.id, title: 'Again', kind: 'steps' } });
  assert.equal(res.status, 409);
  const j = await res.json();
  assert.equal(j.error.code, 'E_CONFLICT');
  assert.equal(j.video.id, video.id);
  assert.equal(j.video.title, video.title);
});

test('POST /api/videos with a password and expiry stores the verifier and the date', async () => {
  const { env } = makeEnv();
  const k = linkKey('k7m2x9qp4tfa');
  const expiresAt = new Date(Date.now() + 7 * 864e5).toISOString();
  const { video } = await createVideo(env, { link: { password: k, expiresAt, allowDownload: false } });
  assert.equal(video.hasPassword, true);
  assert.equal(video.expiresAt, expiresAt);
  const row = env.DB.get('SELECT password_salt, password_iter, password_version FROM videos WHERE id = ?', video.id);
  assert.deepEqual(row, { password_salt: k.salt, password_iter: 600000, password_version: 1 });
});

test('GET /api/videos: newest first, cursor pagination, limit 1-100', async () => {
  const { env } = makeEnv();
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const { video } = await createVideo(env, { title: `Video ${i}` });
    ids.push(video.id);
    // Same millisecond is possible; spread created_at so the order is defined.
    env.DB.run('UPDATE videos SET created_at = ? WHERE id = ?', 1_000_000 + i, video.id);
  }
  const page1 = await (await call(env, 'GET', '/api/videos?limit=2')).json();
  assert.deepEqual(page1.videos.map((/** @type {any} */ v) => v.id), [ids[4], ids[3]]);
  assert.ok(page1.nextCursor);
  const page2 = await (await call(env, 'GET', `/api/videos?limit=2&cursor=${page1.nextCursor}`)).json();
  assert.deepEqual(page2.videos.map((/** @type {any} */ v) => v.id), [ids[2], ids[1]]);
  const page3 = await (await call(env, 'GET', `/api/videos?limit=2&cursor=${page2.nextCursor}`)).json();
  assert.deepEqual(page3.videos.map((/** @type {any} */ v) => v.id), [ids[0]]);
  assert.equal(page3.nextCursor, null);
  const all = await (await call(env, 'GET', '/api/videos')).json();
  assert.equal(all.videos.length, 5);
  for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'cursor=%25%25', 'cursor=bm90LWEtY3Vyc29y']) {
    assert.equal((await call(env, 'GET', `/api/videos?${bad}`)).status, 400, bad);
  }
});

test('GET /api/videos/{id} → VideoInfo; unknown or malformed → 404', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const res = await call(env, 'GET', `/api/videos/${v.id}`);
  assert.equal(res.status, 200);
  const info = await res.json();
  assert.equal(info.status, 'ready');
  assert.equal(info.bytes, 4096);
  assert.equal(info.mimeType, 'video/mp4');
  assert.equal(info.durationMs, 177000);
  assert.equal((await call(env, 'GET', `/api/videos/${newVideoId()}`)).status, 404);
  assert.equal((await call(env, 'GET', '/api/videos/nope')).status, 404);
});

test('PATCH /api/videos/{id}: title, password, expiry, download; unknown or empty → 400', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const k = linkKey('k7m2x9qp4tfa');
  let res = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { title: 'Renamed', password: k, allowDownload: true } });
  assert.equal(res.status, 200);
  let info = await res.json();
  assert.equal(info.title, 'Renamed');
  assert.equal(info.hasPassword, true);
  assert.equal(info.allowDownload, true);
  const pv1 = env.DB.get('SELECT password_version FROM videos WHERE id = ?', video.id).password_version;
  res = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { password: null, expiresAt: null } });
  info = await res.json();
  assert.equal(info.hasPassword, false);
  const row = env.DB.get('SELECT password_version, password_verifier, password_salt FROM videos WHERE id = ?', video.id);
  assert.equal(row.password_version, pv1 + 1);
  assert.equal(row.password_verifier, null);
  assert.equal(row.password_salt, null);
  for (const body of [{}, { nope: 1 }, { title: '' }, { expiresAt: '2000-01-01T00:00:00Z' }, { allowDownload: 'yes' }]) {
    const r = await call(env, 'PATCH', `/api/videos/${video.id}`, { json: body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal((await call(env, 'PATCH', `/api/videos/${newVideoId()}`, { json: { title: 'x' } })).status, 404);
});

test('POST revoke → revoked: true; POST link → new slug, old slug retired, revoked cleared', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  let res = await call(env, 'POST', `/api/videos/${v.id}/revoke`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revoked, true);
  res = await call(env, 'POST', `/api/videos/${v.id}/link`);
  const info = await res.json();
  assert.notEqual(info.slug, v.slug);
  assert.equal(info.revoked, false);
  assert.equal(info.link, `${ORIGIN}/v/${info.slug}`);
  assert.ok(env.DB.get('SELECT 1 AS x FROM retired_slugs WHERE slug = ?', v.slug));
  assert.equal((await call(env, 'POST', `/api/videos/${newVideoId()}/revoke`)).status, 404);
  assert.equal((await call(env, 'POST', `/api/videos/${newVideoId()}/link`)).status, 404);
});

test('S-16 AC5 DELETE removes every R2 object, every row, and the link shows "This link doesn\'t work"', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
  await putFile(env, v.id, 'steps/step-01.webp', webp(), 'image/webp');
  await putFile(env, v.id, 'ai.md', '# Pattern', 'text/markdown');
  await call(env, 'POST', `/api/videos/${v.id}/link`); // a retired slug too
  const open = await bodyJson(await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: false } }));
  await call(env, 'PUT', `/api/videos/${v.id}/uploads/${open.uploadId}/parts/1`, { body: new Uint8Array(10), headers: { 'Content-Type': 'application/octet-stream' } });
  const other = await readyVideo(env);
  assert.ok(env.BUCKET.keys(`videos/${v.id}/`).length >= 4);

  const res = await call(env, 'DELETE', `/api/videos/${v.id}`);
  assert.equal(res.status, 204);
  assert.deepEqual(env.BUCKET.keys(`videos/${v.id}/`), []);
  for (const t of ['videos', 'uploads', 'files', 'segments', 'views', 'unlock_failures', 'retired_slugs']) {
    const col = t === 'videos' ? 'id' : 'video_id';
    assert.equal(env.DB.get(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?`, v.id).n, 0, t);
  }
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM upload_parts').n, 0);
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 404);
  assert.match(await page.text(), /This link doesn&#39;t work/);
  // The other video is untouched.
  assert.ok(env.BUCKET.keys(`videos/${other.id}/`).length > 0);
  assert.equal((await call(env, 'GET', `/v/${other.slug}/media`)).status, 200);
  assert.equal((await call(env, 'DELETE', `/api/videos/${v.id}`)).status, 404);
});

test('GET /api/me reports usage, AI budget and limits', async () => {
  const { env } = makeEnv();
  await readyVideo(env, {}, 5000);
  const me = await (await call(env, 'GET', '/api/me')).json();
  assert.equal(me.apiVersion, 1);
  assert.deepEqual(me.usage, { bytes: 5000, videos: 1, capBytes: 9_000_000_000, maxVideoBytes: 4_000_000_000, freeableBytes: 0 });
  assert.equal(me.ai.secondsToday, 0);
  assert.equal(me.ai.dailySeconds, 12600);
  assert.match(me.ai.resetAt, /T00:00:00\.000Z$/);
  assert.deepEqual(me.limits, { partSize: 8388608, maxDurationMs: 7200000 });
});

test('T-01 IDOR: owner routes only touch the video in the path; viewer routes only by slug', async () => {
  const { env } = makeEnv();
  const a = await readyVideo(env);
  const b = await readyVideo(env);
  const up = await bodyJson(await call(env, 'POST', `/api/videos/${a.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: false } }));
  // a's upload through b's path → 404
  assert.equal((await call(env, 'GET', `/api/videos/${b.id}/uploads/${up.uploadId}`)).status, 404);
  assert.equal((await call(env, 'PUT', `/api/videos/${b.id}/uploads/${up.uploadId}/parts/1`, { body: new Uint8Array(5), headers: { 'Content-Type': 'application/octet-stream' } })).status, 404);
  assert.equal((await call(env, 'DELETE', `/api/videos/${b.id}/uploads/${up.uploadId}`)).status, 404);
  assert.equal((await call(env, 'POST', `/api/videos/${b.id}/uploads/${up.uploadId}/complete`, { json: { parts: [], durationMs: 0, width: 0, height: 0, bytes: 0 } })).status, 404);
  // b's viewer page never shows a's media
  const page = await (await call(env, 'GET', `/v/${b.slug}`)).text();
  assert.ok(!page.includes(a.slug));
  assert.ok(!page.includes(a.id) && !page.includes(b.id));
});
