// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VIDEO_ID_RE, SLUG_RE, UPLOAD_ID_RE, OWNER_KEY_RE, STEP_FILE_RE,
  fileRule, isWav16kMono, isWebp, checkPattern, checkTranscript, validLinkKey, validExpiry, validTitle,
  parseIntStrict, BadRequest, baseType,
} from '../src/validate.js';
import { fileKey, mediaKey, rawSegmentKey } from '../src/storage.js';
import { makeEnv, call, wav, webp, createVideo } from './helpers.js';

test('id, slug, upload id, owner key and step-file patterns', () => {
  assert.match('v_' + 'A'.repeat(22), VIDEO_ID_RE);
  for (const bad of ['v_' + 'A'.repeat(21), 'v_' + 'A'.repeat(23), 'x_' + 'A'.repeat(22), "v_AAAAAAAAAAAAAAAAAAAA'--", 'v_AAAAAAAAAAAAAAAAAAAA/.']) {
    assert.doesNotMatch(bad, VIDEO_ID_RE, bad);
  }
  assert.match('a'.repeat(22), SLUG_RE);
  assert.doesNotMatch('v_' + 'a'.repeat(22), SLUG_RE);
  assert.match('u_' + 'b'.repeat(22), UPLOAD_ID_RE);
  assert.match('shk_' + 'c'.repeat(43), OWNER_KEY_RE);
  assert.doesNotMatch('shk_' + 'c'.repeat(42), OWNER_KEY_RE);
  assert.match('steps/step-01.webp', STEP_FILE_RE);
  assert.match('steps/step-123.webp', STEP_FILE_RE);
  for (const bad of ['steps/step-1.webp', 'steps/step-1234.webp', 'steps/../ai.md', 'steps/step-01.webp/x', '../steps/step-01.webp']) {
    assert.doesNotMatch(bad, STEP_FILE_RE, bad);
  }
});

test('T-08 only allowlisted file names are accepted; R2 keys are built from validated parts', () => {
  for (const ok of ['poster.webp', 'captions.vtt', 'transcript.json', 'pattern.json', 'pattern.md', 'ai.md', 'steps/step-07.webp']) {
    assert.ok(fileRule(ok), ok);
  }
  for (const bad of ['../x', 'poster.png', 'POSTER.webp', 'files/ai.md', '', 'ai.md\0', 'toString', '__proto__', 'constructor', 'steps/step-01.webp\n']) {
    assert.equal(fileRule(bad), null, JSON.stringify(bad));
  }
  const id = 'v_' + 'Z'.repeat(22);
  assert.equal(fileKey(id, 'ai.md'), `videos/${id}/files/ai.md`);
  assert.equal(mediaKey(id, 'u_' + 'a'.repeat(22), 'video/webm'), `videos/${id}/media/u_${'a'.repeat(22)}.webm`);
  assert.equal(rawSegmentKey(id, 3), `videos/${id}/transcript-raw/3.json`);
});

test('T-08 SQL-looking ids never reach D1 (bad ids are 404 before any lookup)', async () => {
  const { env } = makeEnv();
  const before = env.DB.statements;
  for (const id of ["v_x' OR '1'='1", "v_AAAAAAAAAAAAAAAAAAAAA';DROP TABLE videos;--", '1 OR 1=1']) {
    const res = await call(env, 'GET', `/api/videos/${encodeURIComponent(id)}`);
    assert.equal(res.status, 404);
  }
  assert.equal(env.DB.statements, before);
  assert.ok(env.DB.get("SELECT name FROM sqlite_master WHERE name = 'videos'"));
});

test('WAV header check: 16 kHz mono 16-bit PCM only', () => {
  assert.equal(isWav16kMono(wav()), true);
  assert.equal(isWav16kMono(wav({ rate: 48000 })), false);
  assert.equal(isWav16kMono(wav({ channels: 2 })), false);
  assert.equal(isWav16kMono(wav({ bits: 8 })), false);
  assert.equal(isWav16kMono(new TextEncoder().encode('\x1aE\xdf\xa3 webm'.padEnd(64, ' '))), false);
  assert.equal(isWav16kMono(new Uint8Array(10)), false);
});

test('WebP magic bytes', () => {
  assert.equal(isWebp(webp()), true);
  assert.equal(isWebp(new TextEncoder().encode('RIFF....WAVE....')), false);
  assert.equal(isWebp(new Uint8Array(4)), false);
});

test('transcript.json shape', () => {
  const ok = { version: 1, language: 'en', durationMs: 1000, cues: [{ startMs: 0, endMs: 500, text: 'hi' }] };
  assert.deepEqual(checkTranscript(JSON.stringify(ok)), { language: 'en', cues: 1 });
  const bads = [
    '{', '[]', JSON.stringify({ ...ok, version: 2 }), JSON.stringify({ ...ok, language: 'x'.repeat(17) }),
    JSON.stringify({ ...ok, durationMs: 1.5 }), JSON.stringify({ ...ok, cues: [{ startMs: 0, endMs: 1, text: 'x'.repeat(2001) }] }),
    JSON.stringify({ ...ok, cues: [{ startMs: 5, endMs: 1, text: '' }] }),
    JSON.stringify({ ...ok, cues: Array.from({ length: 20001 }, () => ({ startMs: 0, endMs: 0, text: '' })) }),
  ];
  for (const b of bads) assert.throws(() => checkTranscript(b), BadRequest, b.slice(0, 60));
});

test('pattern.json shape', () => {
  const step = { instruction: 'Click "Save".', screenshot: 'steps/step-01.webp' };
  assert.deepEqual(checkPattern(JSON.stringify({ schema: 'shuttle.pattern', schemaVersion: 1, steps: [step, { ...step, screenshot: null }] })), { stepCount: 2 });
  const bads = [
    { schema: 'other', schemaVersion: 1, steps: [] },
    { schema: 'shuttle.pattern', schemaVersion: 2, steps: [] },
    { schema: 'shuttle.pattern', schemaVersion: 1, steps: Array(301).fill(step) },
    { schema: 'shuttle.pattern', schemaVersion: 1, steps: [{ ...step, instruction: 'x'.repeat(301) }] },
    { schema: 'shuttle.pattern', schemaVersion: 1, steps: [{ ...step, screenshot: '../../etc/passwd' }] },
    { schema: 'shuttle.pattern', schemaVersion: 1, steps: [{ ...step, screenshot: 'https://evil.example/x.webp' }] },
  ];
  for (const b of bads) assert.throws(() => checkPattern(JSON.stringify(b)), BadRequest);
});

test('pattern.json author fields: section, note, said', () => {
  const pattern = (/** @type {object} */ extra) => JSON.stringify({
    schema: 'shuttle.pattern', schemaVersion: 1,
    steps: [{ instruction: 'Click "Save".', screenshot: null, ...extra }],
  });
  // Old Patterns (no keys), null and the longest allowed values are accepted.
  for (const extra of [{}, { section: null, note: null, said: null }, { section: 'S'.repeat(80), note: 'n'.repeat(500), said: 's'.repeat(600) },
    { note: 'two\nlines', said: '\u{1F600}'.repeat(600) }]) {
    assert.deepEqual(checkPattern(pattern(extra)), { stepCount: 1 });
  }
  const bads = [
    { section: 5 }, { note: ['x'] }, { said: {} }, { section: true },
    { section: 'S'.repeat(81) }, { note: 'n'.repeat(501) }, { said: 's'.repeat(601) },
    { section: '' }, { note: '' }, { said: '' },
  ];
  for (const extra of bads) assert.throws(() => checkPattern(pattern(extra)), BadRequest, JSON.stringify(extra).slice(0, 40));
});

test('LinkKey, expiry, title, ints, media types', () => {
  const key = { salt: 'A'.repeat(22), iterations: 600000, key: 'B'.repeat(43) };
  assert.deepEqual(validLinkKey(key), key);
  assert.equal(validLinkKey(null), null);
  assert.throws(() => validLinkKey({ ...key, iterations: 100000 }), BadRequest);
  assert.throws(() => validLinkKey({ ...key, key: 'B'.repeat(42) }), BadRequest);
  assert.throws(() => validLinkKey({ ...key, salt: 'A'.repeat(21) }), BadRequest);
  assert.throws(() => validLinkKey({ ...key, password: 'plain' }), BadRequest);
  const now = Date.now();
  assert.equal(validExpiry(new Date(now + 1000).toISOString(), now), now + 1000);
  assert.throws(() => validExpiry(new Date(now - 1).toISOString(), now), BadRequest);
  assert.throws(() => validExpiry(new Date(now + 11 * 365 * 864e5).toISOString(), now), BadRequest);
  assert.throws(() => validExpiry('tomorrow', now), BadRequest);
  assert.equal(validTitle('x'.repeat(120)), 'x'.repeat(120));
  assert.throws(() => validTitle(''), BadRequest);
  assert.throws(() => validTitle('   '), BadRequest);
  assert.throws(() => validTitle('x'.repeat(121)), BadRequest);
  assert.equal(parseIntStrict('42', 0, 100), 42);
  assert.equal(parseIntStrict('-1', 0, 100), null);
  assert.equal(parseIntStrict('1e3', 0, 10000), null);
  assert.equal(parseIntStrict('101', 0, 100), null);
  assert.equal(baseType('Text/VTT; charset=utf-8'), 'text/vtt');
});

test('POST /api/videos rejects unknown keys and bad shapes with 400 E_BAD_REQUEST naming the field', async () => {
  const { env } = makeEnv();
  const base = { id: 'v_' + 'q'.repeat(22), title: 'T', kind: 'video', media: null };
  for (const [body, word] of [
    [{ ...base, extra: 1 }, 'extra'],
    [{ ...base, id: 'v_short' }, 'id'],
    [{ ...base, kind: 'audio' }, 'kind'],
    [{ ...base, title: '' }, 'title'],
    [{ ...base, media: { mimeType: 'video/ogg' } }, 'mimeType'],
    [{ ...base, kind: 'steps', media: { mimeType: 'video/mp4' } }, 'media'],
    [{ ...base, link: { password: { salt: 'x', iterations: 1, key: 'y' } } }, 'password'],
  ]) {
    const res = await call(env, 'POST', '/api/videos', { json: body });
    assert.equal(res.status, 400, JSON.stringify(body));
    const j = await res.json();
    assert.equal(j.error.code, 'E_BAD_REQUEST');
    assert.match(j.error.message, new RegExp(String(word), 'i'));
  }
  const notJson = await call(env, 'POST', '/api/videos', { body: '{', headers: { 'Content-Type': 'application/json' } });
  assert.equal(notJson.status, 400);
  const wrongType = await call(env, 'POST', '/api/videos', { body: '{}', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(wrongType.status, 415);
  const huge = await call(env, 'POST', '/api/videos', { body: '{"a":"' + 'x'.repeat(70000) + '"}', headers: { 'Content-Type': 'application/json' } });
  assert.equal(huge.status, 413);
  await createVideo(env);
});
