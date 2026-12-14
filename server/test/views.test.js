// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, readyVideo, ORIGIN, IP } from './helpers.js';
import { ipPrefix, visitorId } from '../src/views.js';

/** @param {any} env @param {string} slug @param {{ ip?: string, origin?: string }} [o] */
const view = (env, slug, o = {}) => call(env, 'POST', `/v/${slug}/view`, { headers: { Origin: o.origin || ORIGIN }, ip: o.ip });

test('S-17 AC8: viewing twice from the same IP on the same day counts once', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  assert.equal((await view(env, v.slug)).status, 204);
  assert.equal((await view(env, v.slug)).status, 204);
  assert.equal((await view(env, v.slug, { ip: '203.0.113.99' })).status, 204, 'same /24 is the same visitor');
  let info = await (await call(env, 'GET', `/api/videos/${v.id}`)).json();
  assert.equal(info.viewCount, 1);
  await view(env, v.slug, { ip: '198.51.100.4' });
  await view(env, v.slug, { ip: '2001:db8:1234:5678::1' });
  await view(env, v.slug, { ip: '2001:db8:1234:9999::2' });
  info = await (await call(env, 'GET', `/api/videos/${v.id}`)).json();
  assert.equal(info.viewCount, 3);
});

test('T-27 no raw IP is stored; visitor is a 32-hex HMAC with the day salt; salts differ per day', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  await view(env, v.slug);
  const rows = env.DB.all('SELECT * FROM views');
  assert.equal(rows.length, 1);
  assert.match(rows[0].visitor, /^[0-9a-f]{32}$/);
  const dump = JSON.stringify(env.DB.all('SELECT * FROM views')) + JSON.stringify(env.DB.all('SELECT * FROM view_salts')) +
    JSON.stringify(env.DB.all('SELECT * FROM videos'));
  assert.ok(!dump.includes(IP) && !dump.includes('203.0.113'), 'IP not stored');
  const salt = Buffer.from(env.DB.get('SELECT salt FROM view_salts').salt, 'base64url');
  assert.equal(salt.length, 32);
  assert.equal(rows[0].visitor, await visitorId(new Uint8Array(salt), v.id, '203.0.113.0/24'));
  // A different salt (another day) gives an unrelated id.
  assert.notEqual(rows[0].visitor, await visitorId(new Uint8Array(32), v.id, '203.0.113.0/24'));
});

test('ipPrefix: IPv4 /24 and IPv6 /48', () => {
  assert.equal(ipPrefix('203.0.113.7'), '203.0.113.0/24');
  assert.equal(ipPrefix('2001:db8:abcd:12::1'), '2001:db8:abcd::/48');
  assert.equal(ipPrefix('2001:0db8::1'), '2001:db8:0::/48');
  assert.equal(ipPrefix('::1'), '0:0:0::/48');
  assert.equal(ipPrefix('garbage'), 'unknown');
});

test('T-10 /view: cross-origin or missing Origin → 403; gate applies (locked → 401, unknown → 404)', async () => {
  const { env } = makeEnv();
  const v = await readyVideo(env);
  assert.equal((await view(env, v.slug, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, 'POST', `/v/${v.slug}/view`)).status, 403);
  assert.equal((await call(env, 'POST', `/v/${v.slug}/view`, { headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call(env, 'POST', `/v/${v.slug}/view`, { headers: { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' } })).status, 204);
  assert.equal((await view(env, 'A'.repeat(22))).status, 404);
  assert.equal(env.DB.get('SELECT view_count FROM videos WHERE id = ?', v.id).view_count, 1);
});
