// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runScheduled, removeOldMedia, RETENTION_QUERY_BUDGET } from '../src/cron.js';
import { storageTotals } from '../src/db.js';
import {
  makeEnv, call, createVideo, readyVideo, putFile, webp, bodyJson, newVideoId, bytesOf, sendMedia,
} from './helpers.js';

const DAY = 864e5;
const PATTERN = readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8');
const migration = (/** @type {string} */ n) => readFileSync(fileURLToPath(new URL(`../migrations/${n}`, import.meta.url)), 'utf8');

/** @param {any} env @param {string} id @param {number} ageDays */
const age = (env, id, ageDays) =>
  env.DB.run('UPDATE videos SET created_at = ? WHERE id = ?', Date.now() - ageDays * DAY, id);
/** @param {any} env @param {number|null} days */
const setRule = (env, days) => call(env, 'PATCH', '/api/settings', { json: { removeMediaAfterDays: days } });
/** @param {any} env */
const row = (env, /** @type {string} */ id) => env.DB.get('SELECT * FROM videos WHERE id = ?', id);

test('migration 0005 applies to a 0004 database with rows and keeps them', () => {
  const db = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_unlock_scope_and_reservations.sql', '0003_media_hidden.sql', '0004_media_final.sql']) {
    db.exec(migration(f));
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO videos (id, slug, kind, title, status, media_key, media_type, media_bytes, created_at, updated_at)
     VALUES (?, ?, 'video', 'Old', 'ready', 'videos/x/media/u.mp4', 'video/mp4', 1234, ?, ?)`,
  ).run('v_' + 'a'.repeat(22), 's'.repeat(22), now, now);
  db.exec(migration('0005_retention.sql'));
  const v = /** @type {any} */ (db.prepare('SELECT * FROM videos').get());
  assert.equal(v.keep_media, 0);
  assert.equal(v.media_removed_at, null);
  assert.equal(v.media_bytes, 1234);
  assert.equal(v.media_key, 'videos/x/media/u.mp4');
  const s = /** @type {any} */ (db.prepare('SELECT * FROM owner_settings').get());
  assert.equal(s.id, 1);
  assert.equal(s.remove_media_after_days, null);
  assert.throws(() => db.exec('INSERT INTO owner_settings (id, remove_media_after_days, updated_at) VALUES (2, 30, 0)'));
  assert.throws(() => db.exec('UPDATE owner_settings SET remove_media_after_days = 7'));
});

test('GET/PATCH /api/settings: default never; only 30, 90, 365 or null', async () => {
  const { env } = makeEnv();
  assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings')), { removeMediaAfterDays: null });
  for (const d of [30, 90, 365]) {
    const res = await setRule(env, d);
    assert.equal(res.status, 200);
    assert.deepEqual(await bodyJson(res), { removeMediaAfterDays: d });
    assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings')), { removeMediaAfterDays: d });
  }
  assert.deepEqual(await bodyJson(await setRule(env, null)), { removeMediaAfterDays: null });
  for (const bad of [7, 0, -30, '30', 30.5, true, [30], {}]) {
    assert.equal((await setRule(env, /** @type {any} */ (bad))).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(env, 'PATCH', '/api/settings', { json: {} })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/settings', { json: { removeMediaAfterDays: 30, extra: 1 } })).status, 400);
  assert.equal((await call(env, 'PATCH', '/api/settings', { json: { removeMediaAfterDays: 30 }, auth: false })).status, 401);
  assert.equal((await call(env, 'GET', '/api/settings', { auth: false })).status, 401);
  assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings')), { removeMediaAfterDays: null });
});

test('GET /api/settings/preview counts what the rule would remove; changes nothing', async () => {
  const { env } = makeEnv();
  const a = await readyVideo(env, {}, 1000);
  const b = await readyVideo(env, {}, 2000);
  const c = await readyVideo(env, {}, 4000);
  age(env, a.id, 40);
  age(env, b.id, 100);
  const p30 = await bodyJson(await call(env, 'GET', '/api/settings/preview?days=30'));
  assert.deepEqual(p30, { removeMediaAfterDays: 30, videos: 2, bytes: 3000 });
  assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings/preview?days=90')), { removeMediaAfterDays: 90, videos: 1, bytes: 2000 });
  assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings/preview?days=365')), { removeMediaAfterDays: 365, videos: 0, bytes: 0 });
  for (const q of ['', '?days=7', '?days=abc', '?days=']) {
    assert.equal((await call(env, 'GET', '/api/settings/preview' + q)).status, 400, q);
  }
  assert.equal(row(env, a.id).media_bytes, 1000);
  assert.equal(row(env, c.id).media_removed_at, null);
  assert.deepEqual(await bodyJson(await call(env, 'GET', '/api/settings')), { removeMediaAfterDays: null });
});

test('GET /api/me usage.freeableBytes follows the rule (0 when never)', async () => {
  const { env } = makeEnv();
  const a = await readyVideo(env, {}, 1000);
  await readyVideo(env, {}, 500);
  age(env, a.id, 400);
  assert.equal((await bodyJson(await call(env, 'GET', '/api/me'))).usage.freeableBytes, 0);
  await setRule(env, 365);
  assert.equal((await bodyJson(await call(env, 'GET', '/api/me'))).usage.freeableBytes, 1000);
  await setRule(env, 30);
  assert.equal((await bodyJson(await call(env, 'GET', '/api/me'))).usage.freeableBytes, 1000);
});

test('VideoInfo has keepMedia and mediaRemovedAt; PATCH keepMedia; PATCH without it still works', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const info = await bodyJson(await call(env, 'GET', `/api/videos/${v.id}`));
  assert.equal(info.keepMedia, false);
  assert.equal(info.mediaRemovedAt, null);
  // A 0.2 extension never sends keepMedia.
  const t = await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { title: 'Renamed' } });
  assert.equal(t.status, 200);
  assert.equal((await bodyJson(t)).keepMedia, false);
  const p = await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { keepMedia: true } });
  assert.equal(p.status, 200);
  assert.equal((await bodyJson(p)).keepMedia, true);
  assert.equal((await bodyJson(await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { keepMedia: false, title: 'X' } }))).keepMedia, false);
  for (const bad of ['yes', 1, null]) {
    assert.equal((await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { keepMedia: bad } })).status, 400);
  }
  const list = await bodyJson(await call(env, 'GET', '/api/videos'));
  assert.equal(list.videos[0].keepMedia, false);
});

test('cron: nothing happens while the rule is off (the default)', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  age(env, v.id, 1000);
  await runScheduled(/** @type {any} */ (env), Date.now());
  assert.ok(row(env, v.id).media_key);
  assert.equal(env.BUCKET.objects.size > 0, true);
});

test('cron removes only the right videos: pinned, recent, open upload, already removed, files stay', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const mk = async (/** @type {number} */ days) => {
    const v = await readyVideo(env, {}, 3000);
    await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
    await putFile(env, v.id, 'poster.webp', webp(100), 'image/webp');
    await putFile(env, v.id, 'steps/step-01.webp', webp(200), 'image/webp');
    age(env, v.id, days);
    return v;
  };
  const old = await mk(45);
  const recent = await mk(10);
  const pinned = await mk(200);
  await call(env, 'PATCH', `/api/videos/${pinned.id}`, { json: { keepMedia: true } });
  const busy = await mk(100);
  const open = await call(env, 'POST', `/api/videos/${busy.id}/uploads`, { json: { mimeType: 'video/mp4' } });
  assert.equal(open.status, 201);
  const revoked = await mk(80);
  await call(env, 'POST', `/api/videos/${revoked.id}/revoke`);
  const expired = await mk(80);
  env.DB.run('UPDATE videos SET expires_at = ? WHERE id = ?', Date.now() - 40 * DAY, expired.id);
  const steps = await createVideo(env, { kind: 'steps', media: null });
  await putFile(env, steps.video.id, 'pattern.json', PATTERN, 'application/json');
  age(env, steps.video.id, 300);

  const before = (await storageTotals(env.DB)).bytes;
  const filesBefore = [...env.BUCKET.objects.keys()].filter((k) => k.includes('/files/')).sort();
  const now = Date.now();
  await runScheduled(/** @type {any} */ (env), now);

  for (const gone of [old, revoked, expired]) {
    const r = row(env, gone.id);
    assert.equal(r.media_key, null, gone.id);
    assert.equal(r.media_bytes, 0);
    assert.equal(r.media_removed_at, now);
    assert.equal(r.status, 'ready');
    assert.equal([...env.BUCKET.objects.keys()].filter((k) => k.startsWith(`videos/${gone.id}/media/`)).length, 0);
  }
  for (const kept of [recent, pinned, busy]) {
    const r = row(env, kept.id);
    assert.ok(r.media_key, kept.id);
    assert.equal(r.media_bytes, 3000);
    assert.equal(r.media_removed_at, null);
    assert.equal(env.BUCKET.objects.has(r.media_key), true);
  }
  assert.equal(row(env, steps.video.id).media_removed_at, null);
  // Files (Pattern, pictures, poster) are untouched.
  assert.deepEqual([...env.BUCKET.objects.keys()].filter((k) => k.includes('/files/')).sort(), filesBefore);
  assert.equal((await storageTotals(env.DB)).bytes, before - 3 * 3000);
  assert.equal(row(env, old.id).has_pattern, 1);

  // Idempotent: a second run changes nothing.
  const snapshot = JSON.stringify(env.DB.all('SELECT * FROM videos ORDER BY id'));
  const opsBefore = env.BUCKET.ops.length;
  await runScheduled(/** @type {any} */ (env), now + 1000);
  assert.equal(env.BUCKET.ops.length, opsBefore, 'the second run makes no R2 call');
  assert.equal(JSON.stringify(env.DB.all('SELECT * FROM videos ORDER BY id')), snapshot);

  // The API says so, and the public routes answer 404 for the media but still serve the files.
  const info = await bodyJson(await call(env, 'GET', `/api/videos/${old.id}`));
  assert.equal(info.status, 'ready');
  assert.equal(info.bytes, 0);
  assert.equal(info.mediaRemovedAt, new Date(now).toISOString());
  assert.equal(info.keepMedia, false);
  env.DB.run('UPDATE videos SET allow_download = 1 WHERE id = ?', old.id);
  assert.equal((await call(env, 'GET', `/v/${old.slug}/media`)).status, 404);
  assert.equal((await call(env, 'GET', `/v/${old.slug}/download`)).status, 404);
  assert.equal((await call(env, 'GET', `/v/${old.slug}/poster.webp`)).status, 200);
  assert.equal((await call(env, 'GET', `/v/${old.slug}/steps%2Fstep-01.webp`)).status, 200);
  assert.equal((await call(env, 'GET', `/v/${recent.slug}/media`)).status, 200);
  // The viewer row U6 reads carries the column.
  assert.equal(env.DB.get('SELECT media_removed_at FROM videos WHERE slug = ?', old.slug).media_removed_at, now);
});

test('cron: a trim-hidden video that is removed is not left "processing"; refreshStatus keeps ready', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const v = await readyVideo(env);
  env.DB.run('UPDATE videos SET media_hidden = 1, status = ? WHERE id = ?', 'processing', v.id);
  age(env, v.id, 60);
  await runScheduled(/** @type {any} */ (env), Date.now());
  assert.equal(row(env, v.id).status, 'ready');
  // A later upload that is aborted must not flip it to recording.
  const { uploadId } = await bodyJson(await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4' } }));
  assert.equal(row(env, v.id).status, 'ready');
  assert.equal((await call(env, 'DELETE', `/api/videos/${v.id}/uploads/${uploadId}`)).status, 204);
  assert.equal(row(env, v.id).status, 'ready');
});

test('a new upload after removal brings the video back and clears mediaRemovedAt', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const v = await readyVideo(env);
  age(env, v.id, 60);
  await runScheduled(/** @type {any} */ (env), Date.now());
  assert.ok(row(env, v.id).media_removed_at);
  const up = await bodyJson(await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4' } }));
  const info = await sendMedia(env, v.id, up.uploadId, bytesOf(2048));
  assert.equal(info.mediaRemovedAt, null);
  assert.equal(info.bytes, 2048);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 200);
});

/** @param {any} env @param {number} n */
function backlog(env, n, now = Date.now()) {
  /** @type {{ id: string, slug: string }[]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    const id = newVideoId();
    const slug = String(env.DB.get('SELECT COUNT(*) AS n FROM videos').n).padStart(22, 's');
    env.DB.run(
      `INSERT INTO videos (id, slug, kind, title, status, media_key, media_type, media_bytes, created_at, updated_at)
       VALUES (?, ?, 'video', 't', 'ready', ?, 'video/mp4', 10, ?, ?)`,
      id, slug, `videos/${id}/media/u_x.mp4`, now - (100 + n - i) * DAY, now,
    );
    env.BUCKET.objects.set(`videos/${id}/media/u_x.mp4`, { data: new Uint8Array(10), etag: 'e', httpMetadata: {}, uploaded: new Date() });
    out.push({ id, slug });
  }
  return out;
}

test('cron stays inside its D1 query budget: a big backlog is removed over several runs, oldest first', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const now = Date.now();
  const total = 100;
  backlog(env, total, now);
  const perRun = RETENTION_QUERY_BUDGET - 2;
  let runs = 0;
  for (; runs < 10; runs++) {
    const before = env.DB.statements;
    const full = runs === 0;
    if (full) await runScheduled(/** @type {any} */ (env), now + runs);
    else await removeOldMedia(/** @type {any} */ (env), now + runs);
    const used = env.DB.statements - before;
    // The pass uses at most its budget; the whole first run (clean-up included) stays under 50.
    assert.ok(used <= (full ? 49 : RETENTION_QUERY_BUDGET), `run ${runs} used ${used} queries`);
    const left = env.DB.get('SELECT COUNT(*) AS n FROM videos WHERE media_removed_at IS NULL').n;
    assert.equal(left, Math.max(0, total - perRun * (runs + 1)), `after run ${runs}`);
    if (left === 0) break;
  }
  assert.equal(runs + 1, Math.ceil(total / perRun));
  // Oldest first: the first video was removed in the first run.
  assert.ok(env.DB.get('SELECT media_removed_at FROM videos WHERE slug = ?', String(0).padStart(22, 's')).media_removed_at);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM videos WHERE status != ?', 'ready').n, 0);
  // Every object went with its row.
  assert.equal([...env.BUCKET.objects.keys()].filter((k) => k.includes('/media/')).length, 0);
});

/** Runs `fn` right before the pass's guarded UPDATE: the moment between selecting a video and removing it. */
function beforeRemoval(/** @type {any} */ env, /** @type {() => void} */ fn) {
  const orig = env.DB.prepare.bind(env.DB);
  let done = false;
  env.DB.prepare = (/** @type {string} */ sql) => {
    if (!done && sql.includes('SET media_key = NULL')) {
      done = true;
      fn();
    }
    return orig(sql);
  };
}

test('race: an upload that completes between selection and removal keeps its new media', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const [v] = backlog(env, 1);
  const newKey = `videos/${v.id}/media/u_new.mp4`;
  beforeRemoval(env, () => {
    env.BUCKET.objects.set(newKey, { data: new Uint8Array(99), etag: 'n', httpMetadata: {}, uploaded: new Date() });
    env.DB.run('UPDATE videos SET media_key = ?, media_bytes = 99 WHERE id = ?', newKey, v.id);
  });
  const handled = await removeOldMedia(/** @type {any} */ (env), Date.now());
  assert.equal(handled, 0);
  assert.equal(row(env, v.id).media_key, newKey);
  assert.equal(row(env, v.id).media_removed_at, null);
  assert.equal(env.BUCKET.objects.has(newKey), true);
  assert.equal(env.BUCKET.ops.filter((o) => o.startsWith('delete')).length, 0);
});

test('race: a pin or a new upload between selection and removal stops the removal', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  const [a, b] = backlog(env, 2);
  beforeRemoval(env, () => env.DB.run('UPDATE videos SET keep_media = 1 WHERE id = ?', a.id));
  assert.equal(await removeOldMedia(/** @type {any} */ (env), Date.now()), 1); // only b
  assert.equal(row(env, a.id).media_removed_at, null);
  assert.equal(env.BUCKET.objects.has(`videos/${a.id}/media/u_x.mp4`), true);
  assert.ok(row(env, b.id).media_removed_at);
  // An upload that opens in between.
  const [c] = backlog(env, 1);
  beforeRemoval(env, () =>
    env.DB.run("INSERT INTO uploads (id, video_id, r2_key, r2_upload_id, mime_type, hide_previous, state, created_at) VALUES (?, ?, 'k', 'x', 'video/mp4', 0, 'open', 0)", 'u_' + 'b'.repeat(22), c.id),
  );
  assert.equal(await removeOldMedia(/** @type {any} */ (env), Date.now()), 0);
  assert.equal(row(env, c.id).media_removed_at, null);
  assert.equal(env.BUCKET.objects.has(`videos/${c.id}/media/u_x.mp4`), true);
});

test('a failing R2 delete is logged and does not stop the other videos', async () => {
  const { env } = makeEnv();
  await setRule(env, 30);
  backlog(env, 3);
  const del = env.BUCKET.delete.bind(env.BUCKET);
  let n = 0;
  env.BUCKET.delete = async (/** @type {any} */ k) => {
    if (n++ === 0) throw new Error('boom');
    return del(k);
  };
  const log = console.error;
  console.error = () => {};
  try {
    assert.equal(await removeOldMedia(/** @type {any} */ (env), Date.now()), 3);
  } finally {
    console.error = log;
  }
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM videos WHERE media_removed_at IS NOT NULL').n, 3);
});

test('measurement: R2 bytes per SOP-minute before and after the rule runs', async () => {
  const { env } = makeEnv();
  const MB = 1_000_000;
  const MIN_MEDIA = 7 * MB; // measured: about 7 MB of H.264 per minute (6-10 MB/min)
  const STEPS_PER_MIN = 10;
  const videos = [];
  for (let i = 0; i < 3; i++) {
    const v = await readyVideo(env, {}, MIN_MEDIA);
    env.DB.run('UPDATE videos SET duration_ms = 60000 WHERE id = ?', v.id);
    await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
    await putFile(env, v.id, 'poster.webp', webp(30_000), 'image/webp');
    await putFile(env, v.id, 'transcript.json', JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: 'x'.repeat(5000) }] }), 'application/json');
    for (let s = 1; s <= STEPS_PER_MIN; s++) {
      await putFile(env, v.id, `steps/step-${String(s).padStart(2, '0')}.webp`, webp(40_000), 'image/webp');
    }
    age(env, v.id, 120);
    videos.push(v);
  }
  const minutes = 3;
  const total = async () => (await storageTotals(env.DB)).bytes;
  const r2 = () => [...env.BUCKET.objects.values()].reduce((a, o) => a + o.data.length, 0);
  const beforeBytes = await total();
  const beforeR2 = r2();
  assert.equal(beforeBytes, beforeR2);
  await setRule(env, 90);
  await runScheduled(/** @type {any} */ (env), Date.now());
  const afterBytes = await total();
  const afterR2 = r2();
  assert.equal(afterBytes, afterR2);
  const steps = minutes * STEPS_PER_MIN;
  console.log(
    `measurement: before ${(beforeR2 / minutes / MB).toFixed(2)} MB per SOP-minute, after ${(afterR2 / minutes / MB).toFixed(3)} MB per SOP-minute ` +
      `(${(afterR2 / steps / 1000).toFixed(1)} KB per step kept; ${(beforeR2 / MB).toFixed(1)} MB -> ${(afterR2 / MB).toFixed(2)} MB total, ${(100 * (1 - afterR2 / beforeR2)).toFixed(1)}% freed)`,
  );
  assert.equal(beforeR2 - afterR2, 3 * MIN_MEDIA);
  assert.ok(afterR2 / minutes < 0.6 * MB);
  assert.equal(videos.length, 3);
});

// ---- a 0.3 Worker on a database without migration 0005 (the owner updated the Worker only) ----

const UNMIGRATED = { migrationsUpTo: '0004_media_final.sql' };

test('unmigrated D1 (0004 only): settings are "not found", /api/me works without freeableBytes', async () => {
  const { env } = makeEnv(UNMIGRATED);
  for (const [method, path, json] of /** @type {[string, string, any][]} */ ([
    ['GET', '/api/settings', undefined],
    ['PATCH', '/api/settings', { removeMediaAfterDays: 30 }],
    ['GET', '/api/settings/preview?days=30', undefined],
  ])) {
    const res = await call(env, method, path, { json });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal((await bodyJson(res)).error.code, 'E_NOT_FOUND');
  }
  const me = await call(env, 'GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal('freeableBytes' in (await bodyJson(me)).usage, false);
});

test('unmigrated D1 (0004 only): VideoInfo has no keepMedia and no mediaRemovedAt; uploads still complete', async () => {
  const { env } = makeEnv(UNMIGRATED);
  const { video, upload } = await createVideo(env);
  assert.equal('keepMedia' in video, false);
  assert.equal('mediaRemovedAt' in video, false);
  const done = await sendMedia(env, video.id, /** @type {any} */ (upload).uploadId, bytesOf(4096));
  assert.equal(done.status, 'ready');
  assert.equal('keepMedia' in done, false);
  const got = await bodyJson(await call(env, 'GET', `/api/videos/${video.id}`));
  assert.equal(got.status, 'ready');
  assert.equal('keepMedia' in got, false);
  const list = await bodyJson(await call(env, 'GET', '/api/videos'));
  assert.equal('keepMedia' in list.videos[0], false);
  // The pin does not exist yet: a clear refusal, not a 500.
  assert.equal((await call(env, 'PATCH', `/api/videos/${video.id}`, { json: { keepMedia: true } })).status, 400);
  // Trim flow (a hiding upload) and the daily clean-up are unaffected.
  assert.equal(await removeOldMedia(env, Date.now()), 0);
  await runScheduled(env, Date.now());
});

test('migrated D1: VideoInfo still has keepMedia and mediaRemovedAt', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  assert.equal(video.keepMedia, false);
  assert.equal(video.mediaRemovedAt, null);
});
