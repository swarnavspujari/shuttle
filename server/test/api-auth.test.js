// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, b64u } from './helpers.js';
import { checkOwnerKey } from '../src/auth.js';

const OWNER_ROUTES = [
  ['GET', '/api/me'],
  ['POST', '/api/videos'],
  ['GET', '/api/videos'],
  ['GET', `/api/videos/v_${'a'.repeat(22)}`],
  ['PATCH', `/api/videos/v_${'a'.repeat(22)}`],
  ['DELETE', `/api/videos/v_${'a'.repeat(22)}`],
  ['POST', `/api/videos/v_${'a'.repeat(22)}/revoke`],
  ['POST', `/api/videos/v_${'a'.repeat(22)}/link`],
  ['PUT', `/api/videos/v_${'a'.repeat(22)}/files/ai.md`],
  ['DELETE', `/api/videos/v_${'a'.repeat(22)}/files/ai.md`],
  ['POST', `/api/videos/v_${'a'.repeat(22)}/uploads`],
  ['PUT', `/api/videos/v_${'a'.repeat(22)}/uploads/u_${'a'.repeat(22)}/parts/1`],
  ['GET', `/api/videos/v_${'a'.repeat(22)}/uploads/u_${'a'.repeat(22)}`],
  ['POST', `/api/videos/v_${'a'.repeat(22)}/uploads/u_${'a'.repeat(22)}/complete`],
  ['DELETE', `/api/videos/v_${'a'.repeat(22)}/uploads/u_${'a'.repeat(22)}`],
  ['POST', `/api/videos/v_${'a'.repeat(22)}/segments/0`],
  ['GET', `/api/videos/v_${'a'.repeat(22)}/segments`],
  ['GET', '/api/does-not-exist'],
];

test('GET /api/health needs no key and no Origin check', async () => {
  const { env } = makeEnv();
  const res = await call(env, 'GET', '/api/health', { auth: false, headers: { Origin: 'https://evil.example' } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: 'shuttle', version: '0.1.0', apiVersion: 1 });
  assert.equal(env.RL_API.calls.length, 0);
});

test('every owner route: no key, wrong key, bad format → 401 E_AUTH', async () => {
  const { env } = makeEnv();
  for (const [method, path] of OWNER_ROUTES) {
    for (const auth of [false, `Bearer shk_${b64u(32)}`, 'Bearer nope', `Basic ${env.OWNER_KEY}`, env.OWNER_KEY, `Bearer ${env.OWNER_KEY}x`, `Bearer  ${env.OWNER_KEY}`]) {
      env.RL_AUTH_FAIL.reset();
      const res = await call(env, method, path, { auth });
      assert.equal(res.status, 401, `${method} ${path} ${auth}`);
      const j = await res.json();
      assert.equal(j.error.code, 'E_AUTH');
    }
  }
});

test('the right key passes (unknown video → 404, unknown route → 404)', async () => {
  const { env } = makeEnv();
  assert.equal((await call(env, 'GET', '/api/me')).status, 200);
  assert.equal((await call(env, 'GET', `/api/videos/v_${'a'.repeat(22)}`)).status, 404);
  const res = await call(env, 'GET', '/api/nothing');
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, 'E_NOT_FOUND');
});

test('S-08 AC5: wrong key → 401; the 11th wrong attempt from one IP within 60 s → 429 E_RATE_LIMITED', async () => {
  const { env, clock } = makeEnv();
  const wrong = `Bearer shk_${b64u(32)}`;
  for (let i = 1; i <= 10; i++) {
    const res = await call(env, 'GET', '/api/me', { auth: wrong });
    assert.equal(res.status, 401, `attempt ${i}`);
  }
  const res = await call(env, 'GET', '/api/me', { auth: wrong });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '60');
  const j = await res.json();
  assert.equal(j.error.code, 'E_RATE_LIMITED');
  assert.equal(j.retryAfter, 60);
  // Another IP is not affected; after the window the first IP gets 401 again.
  assert.equal((await call(env, 'GET', '/api/me', { auth: wrong, ip: '198.51.100.1' })).status, 401);
  clock.advance(61_000);
  assert.equal((await call(env, 'GET', '/api/me', { auth: wrong })).status, 401);
});

test('RL_API: 600 requests a minute per IP, then 429', async () => {
  const { env } = makeEnv();
  for (let i = 0; i < 600; i++) assert.equal((await call(env, 'GET', '/api/me')).status, 200);
  const res = await call(env, 'GET', '/api/me');
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'E_RATE_LIMITED');
});

test('T-09 web Origin rejected: any http(s) Origin → 403 E_AUTH even with the right key', async () => {
  const { env } = makeEnv();
  for (const origin of ['https://evil.example', ['http', '://localhost:3000'].join(''), 'https://shuttle.test', 'HTTPS://X']) {
    const res = await call(env, 'GET', '/api/me', { headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
    assert.equal((await res.json()).error.code, 'E_AUTH');
  }
  const ext = await call(env, 'GET', '/api/me', { headers: { Origin: 'chrome-extension://abcdefghijklmnop' } });
  assert.equal(ext.status, 200);
});

test('T-09 no ACAO header on any API response', async () => {
  const { env } = makeEnv();
  for (const [method, path] of [['GET', '/api/me'], ['GET', '/api/health'], ['POST', '/api/videos'], ['OPTIONS', '/api/me']]) {
    const res = await call(env, method, path, { headers: { Origin: 'chrome-extension://abc' } });
    for (const [k] of res.headers) assert.ok(!k.startsWith('access-control-'), `${path} ${k}`);
  }
});

test('owner key compare: format first, then SHA-256 digests, constant-time', async () => {
  const key = 'shk_' + b64u(32);
  assert.equal(await checkOwnerKey(`Bearer ${key}`, key), true);
  assert.equal(await checkOwnerKey(`Bearer ${key.slice(0, -1)}A`, key), key.endsWith('A') ? true : false);
  assert.equal(await checkOwnerKey(`Bearer ${key}`, undefined), false);
  assert.equal(await checkOwnerKey(`Bearer ${key}`, 'short'), false);
  assert.equal(await checkOwnerKey(null, key), false);
  // A bad format never reaches SHA-256.
  const orig = crypto.subtle.digest;
  let digests = 0;
  crypto.subtle.digest = /** @type {any} */ (async (/** @type {any} */ a, /** @type {any} */ b) => {
    digests++;
    return orig.call(crypto.subtle, a, b);
  });
  try {
    assert.equal(await checkOwnerKey('Bearer shk_tooshort', key), false);
    assert.equal(digests, 0);
    await checkOwnerKey(`Bearer shk_${b64u(32)}`, key);
    assert.equal(digests, 2);
  } finally {
    crypto.subtle.digest = orig;
  }
});
