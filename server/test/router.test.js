// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { match } from '../src/router.js';
import { makeEnv, call, readyVideo } from './helpers.js';

test('matches every route with its params', () => {
  const id = 'v_' + 'a'.repeat(22);
  const cases = [
    ['GET', '/api/health', 'health', {}],
    ['GET', '/api/me', 'me', {}],
    ['POST', '/api/videos', 'video-create', {}],
    ['GET', '/api/videos', 'video-list', {}],
    ['GET', `/api/videos/${id}`, 'video-get', { id }],
    ['PATCH', `/api/videos/${id}`, 'video-patch', { id }],
    ['DELETE', `/api/videos/${id}`, 'video-delete', { id }],
    ['POST', `/api/videos/${id}/revoke`, 'video-revoke', { id }],
    ['POST', `/api/videos/${id}/link`, 'video-link', { id }],
    ['PUT', `/api/videos/${id}/files/steps/step-01.webp`, 'file-put', { id, name: 'steps/step-01.webp' }],
    ['PUT', `/api/videos/${id}/files/steps%2Fstep-01.webp`, 'file-put', { id, name: 'steps%2Fstep-01.webp' }],
    ['DELETE', `/api/videos/${id}/files/ai.md`, 'file-delete', { id, name: 'ai.md' }],
    ['POST', `/api/videos/${id}/uploads`, 'upload-start', { id }],
    ['PUT', `/api/videos/${id}/uploads/u_x/parts/3`, 'upload-part', { id, uploadId: 'u_x', n: '3' }],
    ['GET', `/api/videos/${id}/uploads/u_x`, 'upload-get', { id, uploadId: 'u_x' }],
    ['POST', `/api/videos/${id}/uploads/u_x/complete`, 'upload-complete', { id, uploadId: 'u_x' }],
    ['DELETE', `/api/videos/${id}/uploads/u_x`, 'upload-abort', { id, uploadId: 'u_x' }],
    ['POST', `/api/videos/${id}/segments/0`, 'segment-post', { id, n: '0' }],
    ['GET', `/api/videos/${id}/segments`, 'segment-list', { id }],
    ['GET', '/v/abc', 'viewer', { slug: 'abc' }],
    ['POST', '/v/abc/unlock', 'unlock', { slug: 'abc' }],
    ['GET', '/v/abc/media', 'media', { slug: 'abc' }],
    ['GET', '/v/abc/download', 'download', { slug: 'abc' }],
    ['POST', '/v/abc/view', 'view', { slug: 'abc' }],
    ['GET', '/v/abc/steps/step-02.webp', 'viewer-file', { slug: 'abc', name: 'steps/step-02.webp' }],
    ['GET', '/assets/0123456789ab/icons/lock.svg', 'asset', { version: '0123456789ab', file: 'icons/lock.svg' }],
    ['GET', '/robots.txt', 'robots', {}],
  ];
  for (const [method, path, name, params] of cases) {
    const m = match(String(method), String(path));
    assert.ok(m && 'handler' in m, `${method} ${path}`);
    assert.equal(m.name, name, `${method} ${path}`);
    assert.deepEqual(m.params, params, `${method} ${path}`);
  }
});

test('wrong method → methodNotAllowed; unknown paths → null', () => {
  assert.deepEqual(match('OPTIONS', '/api/videos'), { methodNotAllowed: true, name: 'video-create' });
  assert.ok(match('DELETE', '/v/abc') && 'methodNotAllowed' in /** @type {any} */ (match('DELETE', '/v/abc')));
  assert.equal(match('GET', '/'), null);
  assert.equal(match('GET', '/v'), null);
  assert.equal(match('GET', '/v/'), null);
  assert.equal(match('GET', '/api//videos'), null);
  assert.equal(match('GET', '/v/abc/'), null);
  assert.equal(match('GET', '/nothing/here'), null);
});

test('T-01 rejects ids on /v routes: a video id in place of a slug is a 404 on every public route', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  for (const sub of ['', '/media', '/download', '/poster.webp', '/captions.vtt', '/transcript.json', '/pattern.json', '/pattern.md', '/ai.md', '/steps/step-01.webp']) {
    const res = await call(env, 'GET', `/v/${v.id}${sub}`);
    assert.equal(res.status, 404, sub);
  }
  // The slug works, so the 404 above is about the id, not the video.
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 200);
});

test('OPTIONS anywhere is 405 and never carries CORS headers', async () => {
  const { env } = makeEnv();
  for (const path of ['/api/videos', '/v/abcdefghijklmnopqrstuv', '/api/health']) {
    const res = await call(env, 'OPTIONS', path, { headers: { Origin: 'chrome-extension://abc' } });
    assert.equal(res.status, 405, path);
    for (const [k] of res.headers) assert.ok(!k.startsWith('access-control-'), k);
  }
});
