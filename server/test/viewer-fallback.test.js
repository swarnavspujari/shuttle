// @ts-check
/**
 * The streamed live copy (H.264 in WebM) is not the finished file. The server remembers which one
 * the link serves (`media_final`, migration 0004), and the viewer shows "almost ready" instead of
 * a player that cannot start: the decision is pure functions in player.js (tested here), wired up
 * in viewer.js. The behaviour in a real browser is in e2e/viewer-player.spec.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, createVideo, sendMedia, bytesOf, putPart, bodyJson } from './helpers.js';
import { isChromium, playbackPlan, failurePlan, reloadOutcome, RELOAD_LIMIT } from '../public/assets/v1/player.js';

/** @param {any} env @param {string} id */
const flag = async (env, id) => (await env.DB.prepare('SELECT media_final AS f FROM videos WHERE id = ?').bind(id).first()).f;

/**
 * Sends a file and completes it with `final` as given (left out when undefined).
 * @param {any} env @param {string} id @param {string} uploadId @param {boolean|undefined} final
 */
async function complete(env, id, uploadId, final) {
  const data = bytesOf(2048);
  const part = await bodyJson(await putPart(env, id, uploadId, 1, data));
  const json = { parts: [{ partNumber: 1, etag: part.etag }], durationMs: 5000, width: 640, height: 360, bytes: data.length };
  if (final !== undefined) Object.assign(json, { final });
  const res = await call(env, 'POST', `/api/videos/${id}/uploads/${uploadId}/complete`, { json });
  assert.equal(res.status, 200);
}

test('migration 0004: the column defaults to final, so rows from before it are final', async () => {
  const { env } = makeEnv();
  const col = await env.DB.prepare("SELECT \"notnull\" AS nn, dflt_value AS d FROM pragma_table_info('videos') WHERE name = 'media_final'").first();
  assert.deepEqual({ ...col }, { nn: 1, d: '1' });
});

test('complete stores whether the file is the finished one; a later final upload replaces it', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env, { media: { mimeType: 'video/webm' } });
  await complete(env, video.id, /** @type {any} */ (upload).uploadId, false);
  assert.equal(await flag(env, video.id), 0, 'the streamed copy is not final');

  const second = await bodyJson(await call(env, 'POST', `/api/videos/${video.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: false } }));
  await complete(env, video.id, second.uploadId, true);
  assert.equal(await flag(env, video.id), 1, 'the remuxed file is final');
});

test('complete without a final flag counts as final (an older extension)', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env);
  await complete(env, video.id, /** @type {any} */ (upload).uploadId, undefined);
  assert.equal(await flag(env, video.id), 1);
});

test('the viewer page hands player.js the type and whether the file is final, with both cards hidden', async () => {
  const { env } = makeEnv();
  const { video, upload } = await createVideo(env, { media: { mimeType: 'video/webm' } });
  await sendMedia(env, video.id, /** @type {any} */ (upload).uploadId, bytesOf(2048)); // final: false
  let text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.match(text, /<div class="n-player v-player" data-player data-media-final="0" data-media-type="video\/webm">/);
  assert.match(text, /<div class="v-state-card n-card" data-fallback="processing" hidden>/);
  assert.match(text, /<div class="v-state-card n-card" data-fallback="error" hidden>/);
  assert.match(text, /This video is almost ready/);
  assert.doesNotMatch(text, /\sstyle=|\sonerror=|<script>/);

  const next = await bodyJson(await call(env, 'POST', `/api/videos/${video.id}/uploads`, { json: { mimeType: 'video/mp4', hidePrevious: false } }));
  await complete(env, video.id, next.uploadId, true);
  text = await (await call(env, 'GET', `/v/${video.slug}`)).text();
  assert.match(text, /data-media-final="1" data-media-type="video\/mp4"/);
});

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE = `${CHROME} Edg/131.0.0.0`;
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';

test('isChromium: Chrome and Edge yes; Safari, Firefox and every iPhone browser no', () => {
  assert.equal(isChromium(CHROME), true);
  assert.equal(isChromium(EDGE), true);
  assert.equal(isChromium('', [{ brand: 'Not A;Brand' }, { brand: 'Chromium' }]), true);
  assert.equal(isChromium(SAFARI), false);
  assert.equal(isChromium(FIREFOX), false);
  assert.equal(isChromium(IPHONE_CHROME), false);
});

/** @param {Partial<Parameters<typeof playbackPlan>[0]>} o */
const plan = (o) => playbackPlan({ final: false, mediaType: 'video/webm', canPlayType: () => 'probably', chromium: true, ...o });

test('playbackPlan: a finished file always gets the player', () => {
  assert.equal(plan({ final: true, canPlayType: () => '', chromium: false }), 'play');
  assert.equal(plan({ final: true, mediaType: null }), 'play');
});

test('playbackPlan: the streamed H.264 WebM plays in Chromium only, whatever canPlayType says', () => {
  assert.equal(plan({}), 'play');
  assert.equal(plan({ canPlayType: () => '' }), 'play', 'Chromium says no for H.264 in WebM but plays it');
  assert.equal(plan({ chromium: false }), 'processing', 'WebM with H.264 outside Chromium, even when it says probably');
  assert.equal(plan({ chromium: false, canPlayType: () => 'maybe' }), 'processing');
});

test('playbackPlan: an MP4 copy plays where canPlayType says H.264 in MP4 works', () => {
  /** @type {string[]} */
  const asked = [];
  plan({ mediaType: 'video/mp4', canPlayType: (t) => (asked.push(t), 'probably') });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^video\/mp4; codecs="avc1/);
  assert.equal(plan({ mediaType: 'video/mp4', chromium: false }), 'play');
  assert.equal(plan({ mediaType: 'video/mp4', canPlayType: () => '' }), 'processing');
  assert.equal(plan({ mediaType: 'audio/ogg' }), 'play', 'a type it does not know is left to the browser');
});

test('failurePlan: an error on a streamed copy waits for the finished file; on the finished file it says so', () => {
  assert.equal(failurePlan(false), 'processing');
  assert.equal(failurePlan(true), 'error');
});

test('reloadOutcome: "almost ready" reloads for 40 rounds, then Chromium tries the streamed copy and the rest show the error card', () => {
  assert.equal(RELOAD_LIMIT, 40);
  assert.equal(reloadOutcome({ reloads: 0, chromium: false }), 'reload');
  assert.equal(reloadOutcome({ reloads: 39, chromium: true }), 'reload');
  assert.equal(reloadOutcome({ reloads: 40, chromium: true }), 'try');
  assert.equal(reloadOutcome({ reloads: 41, chromium: true }), 'try');
  assert.equal(reloadOutcome({ reloads: 40, chromium: false }), 'error');
  assert.equal(reloadOutcome({ reloads: 3, chromium: false, limit: 3 }), 'error');
});
