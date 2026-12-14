// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runScheduled } from '../src/cron.js';
import { makeEnv, call, createVideo, readyVideo, putPart, bytesOf } from './helpers.js';
import { utcDay } from '../src/http.js';

const DAY = 864e5;

test('T-16 cron: deletes old views, salts, unlock failures, AI usage; aborts uploads open > 24 h', async () => {
  const { env } = makeEnv();
  const now = Date.now();
  const v = await readyVideo(env);
  const stale = await createVideo(env);
  const staleUpload = /** @type {any} */ (stale.upload).uploadId;
  await putPart(env, stale.video.id, staleUpload, 1, bytesOf(10));
  env.DB.run('UPDATE uploads SET created_at = ? WHERE id = ?', now - DAY - 1000, staleUpload);
  const fresh = await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: true } });
  const freshUpload = (await fresh.json()).uploadId;

  const today = utcDay(now);
  const yesterday = utcDay(now - DAY);
  env.DB.run('INSERT INTO view_salts (day, salt) VALUES (?, ?), (?, ?)', yesterday, 'a', today, 'b');
  env.DB.run('INSERT INTO views (video_id, day, visitor) VALUES (?, ?, ?), (?, ?, ?)', v.id, yesterday, 'x', v.id, today, 'y');
  env.DB.run('INSERT INTO unlock_failures (video_id, window_start, count) VALUES (?, ?, 3), (?, ?, 4)', v.id, now - 2 * DAY, v.id, now - 60000);
  env.DB.run('INSERT INTO ai_usage (day, seconds) VALUES (?, 10), (?, 20), (?, 30)', utcDay(now - 8 * DAY), utcDay(now - 6 * DAY), today);

  await runScheduled(/** @type {any} */ (env), now);

  assert.deepEqual(env.DB.all('SELECT day FROM view_salts').map((r) => r.day), [today]);
  assert.deepEqual(env.DB.all('SELECT visitor FROM views').map((r) => r.visitor), ['y']);
  assert.deepEqual(env.DB.all('SELECT count FROM unlock_failures').map((r) => r.count), [4]);
  assert.deepEqual(env.DB.all('SELECT seconds FROM ai_usage ORDER BY day').map((r) => r.seconds), [20, 30]);
  assert.equal(env.DB.get('SELECT state FROM uploads WHERE id = ?', staleUpload).state, 'aborted');
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM upload_parts WHERE upload_id = ?', staleUpload).n, 0);
  assert.equal(env.DB.get('SELECT state FROM uploads WHERE id = ?', freshUpload).state, 'open');
  assert.equal(env.BUCKET.uploads.get(env.DB.get('SELECT r2_upload_id FROM uploads WHERE id = ?', staleUpload).r2_upload_id)?.state, 'aborted');
});

test('review B: the daily clean-up aborting a stale hiding upload never shows the untrimmed copy again', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const res = await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: true } });
  const { uploadId } = await res.json();
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', v.id).status, 'processing');
  env.DB.run('UPDATE uploads SET created_at = ? WHERE id = ?', Date.now() - 2 * DAY, uploadId);
  /** @type {Promise<unknown>[]} */
  const waits = [];
  worker.scheduled({}, /** @type {any} */ (env), { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(env.DB.get('SELECT state FROM uploads WHERE id = ?', uploadId).state, 'aborted');
  // Still hidden: the link keeps showing "almost ready", not the copy from before the trim.
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', v.id).status, 'processing');
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 503);
  // A new upload that is not hiding, aborted later, does not bring it back either.
  const next = await (await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4' } })).json();
  env.DB.run('UPDATE uploads SET created_at = ? WHERE id = ?', Date.now() - 2 * DAY, next.uploadId);
  await runScheduled(/** @type {any} */ (env), Date.now());
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', v.id).status, 'processing');
});

test('review B: the owner taking the trim back (aborting the hiding upload) shows the copy again', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const { uploadId } = await (await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: true } })).json();
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', v.id).status, 'processing');
  assert.equal((await call(env, 'DELETE', `/api/videos/${v.id}/uploads/${uploadId}`)).status, 204);
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', v.id).status, 'ready');
});
