// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, createVideo, wav, newVideoId, bodyJson } from './helpers.js';
import { utcDay } from '../src/http.js';

/** @param {any} env @param {string} id @param {number} n @param {Uint8Array} body @param {string} [q] @param {string} [type] */
function postSegment(env, id, n, body, q = 'startMs=0&durationMs=30000', type = 'audio/wav') {
  return call(env, 'POST', `/api/videos/${id}/segments/${n}?${q}`, { body, headers: { 'Content-Type': type } });
}

test('S-10 AC5: a 16 kHz mono WAV is transcribed; raw JSON stored; cue times absolute', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const res = await postSegment(env, video.id, 1, wav({ seconds: 2 }), 'startMs=30000&durationMs=30000');
  assert.equal(res.status, 200);
  const seg = await res.json();
  assert.deepEqual(seg, {
    n: 1,
    startMs: 30000,
    durationMs: 30000,
    language: 'en',
    text: 'So today I am going to show you. First, open the R2 page.',
    cues: [
      { startMs: 30000, endMs: 32400, text: 'So today I am going to show you.' },
      { startMs: 37000, endMs: 39800, text: 'First, open the R2 page.' },
    ],
  });
  const raw = env.BUCKET.objects.get(`videos/${video.id}/transcript-raw/1.json`);
  assert.ok(raw);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(raw.data)), seg);
  // The AI got base64 WAV with the documented options.
  const call0 = env.AI.calls[0];
  assert.equal(call0.model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(call0.input.task, 'transcribe');
  assert.equal(call0.input.vad_filter, true);
  assert.equal(Buffer.from(call0.input.audio, 'base64').subarray(0, 4).toString(), 'RIFF');
  assert.equal(env.DB.get('SELECT seconds FROM ai_usage WHERE day = ?', utcDay(Date.now())).seconds, 30);
});

test('S-10 AC5: a WebM body or a 48 kHz WAV gets 415; wrong type header 415', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Uint8Array(100)]);
  assert.equal((await postSegment(env, video.id, 0, webm)).status, 415);
  assert.equal((await postSegment(env, video.id, 0, webm, undefined, 'audio/webm')).status, 415);
  assert.equal((await postSegment(env, video.id, 0, wav({ rate: 48000 }))).status, 415);
  assert.equal((await postSegment(env, video.id, 0, wav({ channels: 2 }))).status, 415);
  assert.equal(env.AI.calls.length, 0);
});

test('segment params: n 0-999, durationMs ≤ 35000, startMs required, body ≤ 1.2 MB, unknown video 404', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  assert.equal((await postSegment(env, video.id, 1000, wav())).status, 400);
  assert.equal((await postSegment(env, video.id, 0, wav(), 'startMs=0&durationMs=35001')).status, 400);
  assert.equal((await postSegment(env, video.id, 0, wav(), 'durationMs=1000')).status, 400);
  assert.equal((await postSegment(env, video.id, 0, wav(), 'startMs=-5&durationMs=1000')).status, 400);
  assert.equal((await postSegment(env, video.id, 0, wav({ seconds: 38 }))).status, 413);
  assert.equal((await postSegment(env, newVideoId(), 0, wav())).status, 404);
});

test('S-10 AC6: a daily-limit AI error → 429 E_AI_LIMIT with retryAt = next 00:00 UTC', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  env.AI.setLimit(true);
  const res = await postSegment(env, video.id, 0, wav());
  assert.equal(res.status, 429);
  const j = await res.json();
  assert.equal(j.error.code, 'E_AI_LIMIT');
  const d = new Date();
  assert.equal(j.retryAt, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString());
});

test('T-16 AI budget: past AI_DAILY_SECONDS → 429 E_AI_LIMIT without calling the AI', async () => {
  const { env } = makeEnv({ vars: { AI_DAILY_SECONDS: '60' } });
  const { video } = await createVideo(env);
  assert.equal((await postSegment(env, video.id, 0, wav())).status, 200);
  assert.equal((await postSegment(env, video.id, 1, wav(), 'startMs=30000&durationMs=30000')).status, 200);
  const res = await postSegment(env, video.id, 2, wav(), 'startMs=60000&durationMs=1');
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'E_AI_LIMIT');
  assert.equal(env.AI.calls.length, 2);
});

test('other AI errors → 502 E_AI_FAILED; an empty result → { text: "", cues: [] }; a missing binding → 502', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  env.AI.mode = 'fail';
  const res = await postSegment(env, video.id, 0, wav());
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, 'E_AI_FAILED');
  env.AI.mode = 'empty';
  const empty = await bodyJson(await postSegment(env, video.id, 0, wav()));
  assert.equal(empty.text, '');
  assert.deepEqual(empty.cues, []);
  /** @type {any} */ (env).AI = undefined;
  assert.equal((await postSegment(env, video.id, 0, wav())).status, 502);
});

test('transcript stitching: GET segments returns every part in order with absolute times', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  await postSegment(env, video.id, 1, wav(), 'startMs=30000&durationMs=30000');
  await postSegment(env, video.id, 0, wav(), 'startMs=0&durationMs=30000');
  env.AI.result.segments = [{ start: 1.5, end: 3, text: ' Last part.' }];
  await postSegment(env, video.id, 2, wav(), 'startMs=60000&durationMs=12000');
  const { segments } = await (await call(env, 'GET', `/api/videos/${video.id}/segments`)).json();
  assert.deepEqual(segments.map((/** @type {any} */ s) => s.n), [0, 1, 2]);
  assert.deepEqual(segments[0].cues[1], { startMs: 7000, endMs: 9800, text: 'First, open the R2 page.' });
  assert.deepEqual(segments[1].cues[0], { startMs: 30000, endMs: 32400, text: 'So today I am going to show you.' });
  assert.deepEqual(segments[2].cues, [{ startMs: 61500, endMs: 63000, text: 'Last part.' }]);
  const all = segments.flatMap((/** @type {any} */ s) => s.cues.map((/** @type {any} */ c) => c.startMs));
  assert.deepEqual(all, [...all].sort((a, b) => a - b));
  assert.equal((await call(env, 'GET', `/api/videos/${newVideoId()}/segments`)).status, 404);
});

test('L2: parallel segments cannot pass AI_DAILY_SECONDS together (reserved first in one conditional UPDATE)', async () => {
  const { env } = makeEnv({ vars: { AI_DAILY_SECONDS: '60' } });
  const { video } = await createVideo(env);
  // Whisper takes a real moment, so parallel requests overlap between check and charge.
  const run = env.AI.run.bind(env.AI);
  env.AI.run = /** @type {any} */ (async (/** @type {any} */ m, /** @type {any} */ i) => {
    await new Promise((r) => setTimeout(r, 15));
    return run(m, i);
  });
  const res = await Promise.all([0, 1, 2, 3].map((n) => postSegment(env, video.id, n, wav(), `startMs=${n * 30000}&durationMs=30000`)));
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 429, 429]);
  assert.equal(env.AI.calls.length, 2, 'the AI is called only for the reserved ones');
  assert.equal(env.DB.get('SELECT seconds FROM ai_usage').seconds, 60);
});

test('L2: a failed transcription gives its reserved seconds back', async () => {
  const { env } = makeEnv({ vars: { AI_DAILY_SECONDS: '30' } });
  const { video } = await createVideo(env);
  env.AI.mode = 'fail';
  assert.equal((await postSegment(env, video.id, 0, wav())).status, 502);
  env.AI.setLimit(true);
  assert.equal((await postSegment(env, video.id, 0, wav())).status, 429);
  assert.equal(env.DB.get('SELECT seconds FROM ai_usage').seconds, 0);
  env.AI.setLimit(false);
  env.AI.mode = 'ok';
  assert.equal((await postSegment(env, video.id, 0, wav())).status, 200);
  assert.equal(env.DB.get('SELECT seconds FROM ai_usage').seconds, 30);
});

test('review B: DELETE segments removes the raw transcript parts, all or those overlapping given ranges (owner only)', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  for (const n of [0, 1, 2]) assert.equal((await postSegment(env, video.id, n, wav({ seconds: 1 }), `startMs=${n * 30000}&durationMs=30000`)).status, 200);
  const key = (/** @type {number} */ n) => `videos/${video.id}/transcript-raw/${n}.json`;
  // No owner key: refused, nothing deleted.
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/segments`, { auth: false })).status, 401);
  assert.ok(env.BUCKET.objects.get(key(0)));
  for (const bad of ['', 'x', '5-5', '10-2', '1-2,'.repeat(101) + '1-2']) {
    assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/segments?ranges=${bad}`)).status, 400, bad);
  }
  // A cut from 35 s to 40 s touches only part 1 (30-60 s).
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/segments?ranges=35000-40000`)).status, 204);
  assert.ok(env.BUCKET.objects.get(key(0)));
  assert.equal(env.BUCKET.objects.get(key(1)), undefined);
  assert.ok(env.BUCKET.objects.get(key(2)));
  const { segments } = await (await call(env, 'GET', `/api/videos/${video.id}/segments`)).json();
  assert.deepEqual(segments.map((/** @type {any} */ s) => s.n), [0, 2]);
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/segments`)).status, 204);
  assert.equal(env.BUCKET.objects.get(key(0)), undefined);
  assert.equal(env.DB.get('SELECT COUNT(*) AS n FROM segments WHERE video_id = ?', video.id).n, 0);
  assert.equal((await call(env, 'DELETE', `/api/videos/${newVideoId()}/segments`)).status, 404);
});

test('narration: a steps-only video takes segments and the stitched transcript files', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null });
  const res = await postSegment(env, video.id, 0, wav({ seconds: 2 }), 'startMs=0&durationMs=30000');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).cues.length, 2);
  assert.equal((await call(env, 'GET', `/api/videos/${video.id}/segments`)).status, 200);
  const put = (/** @type {string} */ name, /** @type {string} */ body, /** @type {string} */ type) =>
    call(env, 'PUT', `/api/videos/${video.id}/files/${name}`, { body, headers: { 'Content-Type': type } });
  const transcript = { version: 1, language: 'en', durationMs: 30000, cues: [{ startMs: 0, endMs: 2400, text: 'So today I am going to show you.' }] };
  assert.equal((await put('transcript.json', JSON.stringify(transcript), 'application/json')).status, 200);
  assert.equal((await put('captions.vtt', 'WEBVTT\n\n00:00.000 --> 00:02.400\nSo today I am going to show you.\n', 'text/vtt')).status, 200);
  const info = await (await call(env, 'GET', `/api/videos/${video.id}`)).json();
  assert.equal(info.kind, 'steps');
  assert.equal(info.hasTranscript, true);
  assert.equal(env.DB.get('SELECT status FROM videos WHERE id = ?', video.id).status, 'processing', 'still waits for its pattern');
});

/**
 * Words as Whisper large v3 turbo gives them on Workers AI: a leading space starts a new word.
 * @param {string} list `word@start-end` items (a leading `_` stands for the space).
 */
const wordsOf = (list) =>
  list.trim().split(/\s+/).map((item) => {
    const m = /** @type {RegExpExecArray} */ (/^(.+)@([\d.]+)-([\d.]+)$/.exec(item));
    return { word: m[1].replace(/^_/, ' '), start: Number(m[2]), end: Number(m[3]) };
  });
/** @param {any[]} segments @returns {Promise<any>} */
async function cuesFor(segments) {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  env.AI.result = { ...env.AI.result, text: segments.map((s) => s.text).join('').trim(), segments };
  const seg = await (await postSegment(env, video.id, 0, wav(), 'startMs=30000&durationMs=30000')).json();
  // The shape a 0.2 or 0.3.0 extension reads: nothing else is added.
  assert.deepEqual(Object.keys(seg), ['n', 'startMs', 'durationMs', 'language', 'text', 'cues']);
  for (const c of seg.cues) assert.deepEqual(Object.keys(c), ['startMs', 'endMs', 'text']);
  return seg.cues.map((/** @type {any} */ c) => [c.startMs, c.endMs, c.text]);
}

test('one Whisper segment with several sentences is split at pauses and sentence ends (a real answer)', async () => {
  // Recorded from Workers AI: "Next" was spoken 3.3 s after "Falcon.", in one segment.
  const words = wordsOf(`_Welcome.@0.24-0.96 _In@1.6-2.26 _this@2.26-2.46 _video@2.46-2.78 _I@2.78-3.04 _create@3.04-3.38
    _a@3.38-3.54 _storage@3.54-3.9 _bucket@3.9-4.26 _called@4.26-4.7 _Blue@4.7-4.98 _Falcon.@4.98-5.44 _Next@8.71-9.37
    _I@9.37-9.59 _open@9.59-9.91 _the@9.91-10.07 _settings@10.07-10.41 _to@10.41-10.67 _check@10.67-10.93 _the@10.93-11.11 _region.@11.11-11.41`);
  const text = ' Welcome. In this video I create a storage bucket called Blue Falcon. Next I open the settings to check the region.';
  assert.deepEqual(await cuesFor([{ start: 0.24, end: 11.41, text, words }]), [
    [30240, 30960, 'Welcome.'],
    [31600, 35440, 'In this video I create a storage bucket called Blue Falcon.'],
    [38710, 41410, 'Next I open the settings to check the region.'],
  ]);
});

test('a pause without punctuation splits; an address, a number or an abbreviation does not', async () => {
  assert.deepEqual(await cuesFor([{ start: 0, end: 6, text: ' open the menu then wait', words: wordsOf('_open@0-0.4 _the@0.4-0.6 _menu@0.6-1 _then@3-3.4 _wait@3.4-4') }]), [
    [30000, 31000, 'open the menu'],
    [33000, 34000, 'then wait'],
  ]);
  const joined = ' Write to jane at example.com or ask Dr. Smith.';
  assert.deepEqual(
    await cuesFor([{ start: 0, end: 9, text: joined, words: wordsOf('_Write@0-1 _to@1-2 _jane@2-3 _at@3-4 _example@4-5 .com@5-6 _or@6-6.5 _ask@6.5-7 _Dr.@7-7.5 _Smith.@8-9') }]),
    [[30000, 39000, joined.trim()]],
  );
});

test('a segment without usable words stays one cue', async () => {
  const s = { start: 1, end: 9, text: ' One. Two.' };
  const whole = [[31000, 39000, 'One. Two.']];
  assert.deepEqual(await cuesFor([s]), whole);
  assert.deepEqual(await cuesFor([{ ...s, words: [] }]), whole);
  assert.deepEqual(await cuesFor([{ ...s, words: [{ word: ' One.', start: 1 }, null] }]), whole);
  assert.deepEqual(await cuesFor([{ ...s, words: wordsOf('_One.@5-6 _Two.@1-2') }]), whole);
  assert.deepEqual(await cuesFor([{ ...s, words: wordsOf('_One.@1-2') }]), whole);
});
