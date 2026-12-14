// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call, createVideo, readyVideo, putFile, webp, newVideoId, bodyJson } from './helpers.js';

const PATTERN = readFileSync(new URL('./fixtures/pattern.json', import.meta.url), 'utf8');
const TRANSCRIPT = JSON.stringify({ version: 1, language: 'en', durationMs: 177000, cues: [{ startMs: 0, endMs: 2000, text: 'Hello.' }] });

test('PUT every allowed file → 200 { name, bytes }; flags and sizes follow', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  const files = [
    ['poster.webp', webp(100), 'image/webp'],
    ['captions.vtt', 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello.\n', 'text/vtt'],
    ['transcript.json', TRANSCRIPT, 'application/json'],
    ['pattern.json', PATTERN, 'application/json; charset=utf-8'],
    ['pattern.md', '# Create an R2 bucket\n', 'text/markdown'],
    ['ai.md', '# Pattern: Create an R2 bucket\n', 'text/markdown; charset=utf-8'],
    ['steps/step-01.webp', webp(200), 'image/webp'],
    ['steps%2Fstep-02.webp', webp(300), 'image/webp'],
  ];
  let total = 0;
  for (const [name, body, type] of files) {
    const res = await putFile(env, v.id, String(name), /** @type {any} */ (body), String(type));
    assert.equal(res.status, 200, String(name));
    const j = await res.json();
    const len = typeof body === 'string' ? Buffer.byteLength(body) : body.length;
    assert.deepEqual(j, { name: decodeURIComponent(String(name)), bytes: len });
    total += len;
  }
  const info = await (await call(env, 'GET', `/api/videos/${v.id}`)).json();
  assert.equal(info.hasPoster, true);
  assert.equal(info.hasTranscript, true);
  assert.equal(info.hasPattern, true);
  assert.equal(info.stepCount, 6);
  assert.equal(env.DB.get('SELECT files_bytes FROM videos WHERE id = ?', v.id).files_bytes, total);
  // R2 objects carry the server's type, at the documented keys.
  const obj = env.BUCKET.objects.get(`videos/${v.id}/files/steps/step-02.webp`);
  assert.equal(obj && obj.httpMetadata.contentType, 'image/webp');
  assert.equal(env.BUCKET.objects.get(`videos/${v.id}/files/ai.md`)?.httpMetadata.contentType, 'text/markdown');
  // Replacing a file replaces its bytes in the total.
  await putFile(env, v.id, 'ai.md', 'short', 'text/markdown');
  assert.equal(env.DB.get('SELECT files_bytes FROM videos WHERE id = ?', v.id).files_bytes, total - Buffer.byteLength('# Pattern: Create an R2 bucket\n') + 5);
});

test('415 when the request type does not match the table; 400 for bad content or names', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const id = video.id;
  const cases = [
    ['poster.webp', webp(), 'image/png', 415],
    ['poster.webp', webp(), '', 415],
    ['captions.vtt', 'WEBVTT', 'text/plain', 415],
    ['ai.md', 'x', 'text/html', 415],
    ['poster.webp', 'not a webp at all', 'image/webp', 400],
    ['captions.vtt', 'NOT VTT', 'text/vtt', 400],
    ['transcript.json', '{"version":2}', 'application/json', 400],
    ['pattern.json', '{"schema":"x"}', 'application/json', 400],
    ['ai.md', new Uint8Array([0xff, 0xfe, 0xfd]), 'text/markdown', 400],
    ['steps/step-1.webp', webp(), 'image/webp', 400],
    ['..%2Fmedia%2Fx.mp4', webp(), 'image/webp', 400],
    ['index.html', '<script>', 'text/html', 400],
  ];
  for (const [name, body, type, status] of cases) {
    const res = await putFile(env, id, String(name), /** @type {any} */ (body), String(type));
    assert.equal(res.status, status, `${name} ${type}`);
  }
  assert.deepEqual(env.BUCKET.keys(`videos/${id}/files/`), []);
});

test('413 past each file limit (before reading it all)', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env);
  const big = webp(512 * 1024 + 1);
  assert.equal((await putFile(env, video.id, 'poster.webp', big, 'image/webp')).status, 413);
  assert.equal((await putFile(env, video.id, 'poster.webp', webp(512 * 1024), 'image/webp')).status, 200);
  assert.equal((await putFile(env, video.id, 'steps/step-01.webp', webp(1024 * 1024 + 1), 'image/webp')).status, 413);
  // A lying Content-Length does not get past the cap either.
  const res = await call(env, 'PUT', `/api/videos/${video.id}/files/pattern.md`, {
    body: 'x'.repeat(1024 * 1024 + 10), headers: { 'Content-Type': 'text/markdown', 'Content-Length': '10' },
  });
  assert.equal(res.status, 413);
});

test('pattern.json for a steps video makes it ready; DELETE files resets flags; 404s', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null });
  assert.equal(video.status, 'processing');
  await putFile(env, video.id, 'pattern.json', PATTERN, 'application/json');
  let info = await (await call(env, 'GET', `/api/videos/${video.id}`)).json();
  assert.equal(info.status, 'ready');
  assert.equal(info.stepCount, 6);
  const res = await call(env, 'DELETE', `/api/videos/${video.id}/files/pattern.json`);
  assert.equal(res.status, 204);
  info = await (await call(env, 'GET', `/api/videos/${video.id}`)).json();
  assert.equal(info.hasPattern, false);
  assert.equal(info.stepCount, 0);
  assert.equal(info.status, 'processing');
  assert.equal(env.DB.get('SELECT files_bytes FROM videos WHERE id = ?', video.id).files_bytes, 0);
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/files/pattern.json`)).status, 404);
  assert.equal((await call(env, 'DELETE', `/api/videos/${video.id}/files/nope.txt`)).status, 400);
  assert.equal((await putFile(env, newVideoId(), 'ai.md', 'x', 'text/markdown')).status, 404);
});

test('steps-only video with pattern: PUT of a step screenshot by its encoded name', async () => {
  const { env } = makeEnv();
  const { video } = await createVideo(env, { kind: 'steps', media: null });
  const res = await putFile(env, video.id, encodeURIComponent('steps/step-12.webp'), webp(), 'image/webp');
  assert.equal(res.status, 200);
  assert.equal((await bodyJson(res)).name, 'steps/step-12.webp');
  assert.ok(env.BUCKET.objects.has(`videos/${video.id}/files/steps/step-12.webp`));
});
