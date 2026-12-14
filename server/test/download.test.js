// @ts-check
/** T-08: header injection in Content-Disposition. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asciiFileName, contentDisposition, rfc5987 } from '../src/handlers/viewer-media.js';
import { makeEnv, call, readyVideo } from './helpers.js';

test('download file names: ASCII-safe filename plus RFC 5987 filename*', () => {
  assert.equal(asciiFileName('Create an R2 bucket'), 'Create an R2 bucket');
  assert.equal(asciiFileName('Démo "final"; v2'), 'Demo _final_ v2');
  assert.equal(asciiFileName('a/b\\c'), 'a_b_c');
  assert.equal(asciiFileName('日本語'), 'video');
  assert.equal(asciiFileName('...'), 'video');
  assert.equal(rfc5987("it's (x)*"), 'it%27s%20%28x%29%2A');
  const h = contentDisposition('Q4 "plan"\r\nSet-Cookie: x=1; evil', 'mp4');
  assert.ok(!/[\r\n]/.test(h));
  assert.equal(h, `attachment; filename="Q4 _plan_ Set-Cookie_ x_1_ evil.mp4"; filename*=UTF-8''Q4%20%22plan%22%20%20Set-Cookie%3A%20x%3D1%3B%20evil.mp4`);
});

test('T-08 a title with "\\r\\n; survives as one safe header', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env, { title: 'Q4 "plan"\r\n;Set-Cookie: a=b', link: { allowDownload: true } });
  const res = await call(env, 'GET', `/v/${v.slug}/download`);
  assert.equal(res.status, 200);
  const cd = res.headers.get('Content-Disposition') || '';
  assert.match(cd, /^attachment; filename="[ -~]+\.mp4"; filename\*=UTF-8''[A-Za-z0-9%._~!#$&+^`|-]+\.mp4$/);
  assert.equal(res.headers.get('Set-Cookie'), null);
});

test('webm media downloads with .webm', async () => {
  const { env } = makeEnv();
  const { createVideo, sendMedia, bytesOf } = await import('./helpers.js');
  const { video, upload } = await createVideo(env, { media: { mimeType: 'video/webm' }, title: 'Clip', link: { allowDownload: true } });
  await sendMedia(env, video.id, /** @type {any} */ (upload).uploadId, bytesOf(100));
  const res = await call(env, 'GET', `/v/${video.slug}/download`);
  assert.equal(res.headers.get('Content-Type'), 'video/webm');
  assert.match(res.headers.get('Content-Disposition') || '', /filename="Clip\.webm"/);
});
