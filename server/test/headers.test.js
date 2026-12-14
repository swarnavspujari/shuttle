// @ts-check
/** T-06, T-17, T-19: security headers on every route class. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, readyVideo, putFile, webp, linkKey, ORIGIN } from './helpers.js';
import { VIEWER_CSP, API_CSP, FILE_CSP, PERMISSIONS_POLICY, withSecurityHeaders } from '../src/headers.js';
import { ASSET_BASE } from '../src/viewer/layout.js';

const COMMON = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': PERMISSIONS_POLICY,
  'x-robots-tag': 'noindex, nofollow',
};

test('CSP snapshot', () => {
  assert.equal(VIEWER_CSP, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; manifest-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'");
  assert.equal(API_CSP, "default-src 'none'; frame-ancestors 'none'");
  assert.equal(FILE_CSP, "default-src 'none'; sandbox");
  assert.equal(PERMISSIONS_POLICY, 'camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=()');
});

test('T-17/T-19 headers on every route class', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env, { link: { allowDownload: true } });
  await putFile(env, v.id, 'poster.webp', webp(), 'image/webp');
  await putFile(env, v.id, 'ai.md', '# x', 'text/markdown');
  await putFile(env, v.id, 'captions.vtt', 'WEBVTT\n', 'text/vtt');
  await putFile(env, v.id, 'transcript.json', JSON.stringify({ version: 1, language: 'en', durationMs: 1, cues: [] }), 'application/json');
  const locked = await readyVideo(env, { link: { password: linkKey('k7m2x9qp4tfa') } });

  /** @type {[string, string, any, Record<string, string|null>][]} */
  const cases = [
    ['GET', '/api/health', {}, { 'cache-control': 'no-store', 'content-security-policy': API_CSP, vary: null }],
    ['GET', '/api/me', {}, { 'cache-control': 'no-store', 'content-security-policy': API_CSP }],
    ['GET', '/api/me', { auth: false }, { 'cache-control': 'no-store', 'content-security-policy': API_CSP }],
    ['GET', `/v/${v.slug}`, {}, { 'cache-control': 'no-store', 'content-security-policy': VIEWER_CSP, vary: 'Cookie' }],
    ['GET', `/v/${locked.slug}`, {}, { 'cache-control': 'no-store', 'content-security-policy': VIEWER_CSP, vary: 'Cookie' }],
    ['POST', `/v/${locked.slug}/unlock`, { body: 'key=x', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } }, { 'cache-control': 'no-store', vary: 'Cookie' }],
    ['GET', `/v/${v.slug}/media`, {}, { 'cache-control': 'private, no-store', vary: 'Cookie' }],
    ['GET', `/v/${v.slug}/media`, { headers: { Range: 'bytes=0-9' } }, { 'cache-control': 'private, no-store' }],
    ['GET', `/v/${locked.slug}/media`, {}, { 'cache-control': 'private, no-store' }],
    ['GET', `/v/${v.slug}/download`, {}, { 'cache-control': 'private, no-store' }],
    ['GET', `/v/${v.slug}/poster.webp`, {}, { 'cache-control': 'private, no-store', 'content-type': 'image/webp' }],
    ['GET', `/v/${v.slug}/ai.md`, {}, { 'cache-control': 'private, no-store', 'content-security-policy': FILE_CSP, 'content-type': 'text/markdown; charset=utf-8' }],
    ['GET', `/v/${v.slug}/captions.vtt`, {}, { 'content-security-policy': FILE_CSP, 'content-type': 'text/vtt; charset=utf-8' }],
    ['GET', `/v/${v.slug}/transcript.json`, {}, { 'content-security-policy': FILE_CSP, 'content-type': 'application/json; charset=utf-8' }],
    ['GET', `${ASSET_BASE}/viewer.js`, {}, { 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'text/javascript; charset=utf-8' }],
    ['GET', `${ASSET_BASE}/icons/lock.svg`, {}, { 'content-type': 'image/svg+xml' }],
    ['GET', '/robots.txt', {}, { 'cache-control': 'no-store' }],
    ['GET', '/', {}, { 'cache-control': 'no-store', 'content-security-policy': VIEWER_CSP }],
    ['OPTIONS', '/api/me', {}, { 'cache-control': 'no-store' }],
  ];
  for (const [method, path, o, extra] of cases) {
    const res = await call(env, method, path, o);
    const label = `${method} ${path} ${JSON.stringify(o).slice(0, 40)}`;
    for (const [k, want] of Object.entries({ ...COMMON, ...extra })) {
      assert.equal(res.headers.get(k), want, `${label}: ${k}`);
    }
    for (const [k] of res.headers) assert.ok(!k.startsWith('access-control-'), `${label}: ${k}`);
    assert.notEqual(res.headers.get('cache-control'), null, label);
    assert.notEqual(res.headers.get('content-security-policy'), null, label);
  }
});

test('HSTS is skipped only on plain-HTTP localhost', () => {
  const r = (/** @type {string} */ u) => withSecurityHeaders(new Response('x'), 'plain', new URL(u)).headers.get('strict-transport-security');
  assert.equal(r('https://shuttle.example.workers.dev/'), 'max-age=31536000; includeSubDomains');
  assert.equal(r(['http', '://localhost:8787/'].join('')), null);
  assert.equal(r(['http', '://127.0.0.1:8787/'].join('')), null);
  assert.equal(r('https://localhost/'), 'max-age=31536000; includeSubDomains');
});

test('headers from a handler cannot add CORS', () => {
  const res = withSecurityHeaders(new Response('x', { headers: { 'Access-Control-Allow-Origin': '*' } }), 'api', new URL('https://x.test/api/me'));
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});
