// @ts-check
/**
 * T-03: the common gate runs on every /v/* route. Each sub-route is checked against expired,
 * revoked, retired, locked, processing and unknown states.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, readyVideo, putFile, webp, linkKey, unlock, cookieFrom, ORIGIN, createVideo } from './helpers.js';

const PATTERN = JSON.stringify({ schema: 'shuttle.pattern', schemaVersion: 1, steps: [{ instruction: 'Click.', screenshot: 'steps/step-01.webp' }] });
const SUBS = ['/media', '/download', '/poster.webp', '/captions.vtt', '/transcript.json', '/pattern.json', '/pattern.md', '/ai.md', '/steps/step-01.webp'];

/** A ready video with every file and download allowed. @param {any} env @param {any} [link] */
async function fullVideo(env, link) {
  const v = await readyVideo(env, { link: { password: null, expiresAt: null, allowDownload: true, ...(link || {}) } });
  await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
  await putFile(env, v.id, 'captions.vtt', 'WEBVTT\n', 'text/vtt');
  await putFile(env, v.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 1, cues: [] }), 'application/json');
  await putFile(env, v.id, 'pattern.json', PATTERN, 'application/json');
  await putFile(env, v.id, 'pattern.md', '# x', 'text/markdown');
  await putFile(env, v.id, 'ai.md', '# x', 'text/markdown');
  await putFile(env, v.id, 'steps/step-01.webp', webp(), 'image/webp');
  return v;
}

/** @param {any} env @param {string} slug @param {string} [cookie] */
async function statuses(env, slug, cookie) {
  /** @type {Record<string, number>} */
  const out = {};
  const headers = cookie ? { Cookie: cookie } : {};
  for (const sub of SUBS) out[sub] = (await call(env, 'GET', `/v/${slug}${sub}`, { headers })).status;
  out['POST /view'] = (await call(env, 'POST', `/v/${slug}/view`, { headers: { ...headers, Origin: ORIGIN } })).status;
  return out;
}

/** @param {number} status */
const all = (status) => Object.fromEntries([...SUBS, 'POST /view'].map((s) => [s, status]));

test('baseline: an open, ready video serves every sub-route', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  assert.deepEqual(await statuses(env, v.slug), { ...all(200), 'POST /view': 204 });
});

test('T-03 expired: page 410 "stopped working"; every sub-route 410', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  env.DB.run('UPDATE videos SET expires_at = ? WHERE id = ?', Date.now() - 1, v.id);
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 410);
  const text = await page.text();
  assert.match(text, /This link has stopped working/);
  assert.ok(!text.includes(v.video.title));
  assert.deepEqual(await statuses(env, v.slug), all(410));
});

test('T-03 revoked: page 410 "turned off"; every sub-route 410 (S-09 AC6)', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  await call(env, 'POST', `/api/videos/${v.id}/revoke`);
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 410);
  assert.match(await page.text(), /This link was turned off/);
  assert.deepEqual(await statuses(env, v.slug), all(410));
});

test('T-03 retired slug after "Make a new link": old 410 everywhere, new works (S-09 AC7)', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  const info = await (await call(env, 'POST', `/api/videos/${v.id}/link`)).json();
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 410);
  assert.match(await page.text(), /This link was turned off/);
  assert.deepEqual(await statuses(env, v.slug), all(410));
  assert.deepEqual(await statuses(env, info.slug), { ...all(200), 'POST /view': 204 });
});

test('T-03 locked (password, no cookie): page is the gate (200); every sub-route 401 with an empty body', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env, { password: linkKey('k7m2x9qp4tfa') });
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /This video needs a password/);
  assert.deepEqual(await statuses(env, v.slug), all(401));
  const media = await call(env, 'GET', `/v/${v.slug}/media`);
  assert.equal((await media.arrayBuffer()).byteLength, 0);
});

test('T-03 a valid cookie opens every sub-route; it stops working after revoke and expiry', async () => {
  const { env } = makeEnv();
  const k = linkKey('k7m2x9qp4tfa');
  const v = await fullVideo(env, { password: k });
  const cookie = cookieFrom(await unlock(env, v.slug, k.key));
  assert.deepEqual(await statuses(env, v.slug, cookie), { ...all(200), 'POST /view': 204 });
  env.DB.run('UPDATE videos SET expires_at = ? WHERE id = ?', Date.now() - 1, v.id);
  assert.deepEqual(await statuses(env, v.slug, cookie), all(410));
  env.DB.run('UPDATE videos SET expires_at = NULL, revoked_at = ? WHERE id = ?', Date.now(), v.id);
  assert.deepEqual(await statuses(env, v.slug, cookie), all(410));
});

test('T-03 processing / still sending: page "almost ready" (200); sub-routes 503 Retry-After 15', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  await call(env, 'POST', `/api/videos/${v.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: true } });
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /This video is almost ready/);
  assert.ok(!text.includes(v.video.title));
  assert.deepEqual(await statuses(env, v.slug), all(503));
  const r = await call(env, 'GET', `/v/${v.slug}/media`);
  assert.equal(r.headers.get('Retry-After'), '15');
  // A video that never finished sending is "recording": same answer.
  const { video } = await createVideo(env);
  assert.equal((await call(env, 'GET', `/v/${video.slug}/media`)).status, 503);
  assert.match(await (await call(env, 'GET', `/v/${video.slug}`)).text(), /almost ready/);
});

test('unknown or malformed slugs: 404 page and 404 sub-routes; download 404 unless allowed', async () => {
  const { env } = makeEnv();
  for (const slug of ['A'.repeat(22), 'short', 'A'.repeat(23), '%3Cscript%3E']) {
    const page = await call(env, 'GET', `/v/${slug}`);
    assert.equal(page.status, 404, slug);
    assert.match(await page.text(), /This link doesn&#39;t work/);
    assert.deepEqual(await statuses(env, slug), all(404));
  }
  const v = await readyVideo(env);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/download`)).status, 404);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/poster.webp`)).status, 404, 'absent file');
  assert.equal((await call(env, 'GET', `/v/${v.slug}/other.txt`)).status, 404);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/steps/../ai.md`)).status, 404);
});

test('T-02 RL_PUBLIC: 300 /v requests a minute per IP, then 429 page / 429 text', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  for (let i = 0; i < 300; i++) await call(env, 'GET', `/v/${v.slug}/media`, { headers: { Range: 'bytes=0-0' } });
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 429);
  assert.equal(page.headers.get('Retry-After'), '60');
  assert.match(page.headers.get('Content-Type') || '', /text\/html/);
  const sub = await call(env, 'GET', `/v/${v.slug}/media`);
  assert.equal(sub.status, 429);
  assert.match(sub.headers.get('Content-Type') || '', /text\/plain/);
  assert.equal((await call(env, 'GET', `/v/${v.slug}`, { ip: '198.51.100.20' })).status, 200);
});

test('no presigned or R2 URLs anywhere in viewer responses', async () => {
  const { env } = makeEnv();
  const v = await fullVideo(env);
  const text = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  assert.doesNotMatch(text, /r2\.dev|r2\.cloudflarestorage|X-Amz-|videos\//);
});
