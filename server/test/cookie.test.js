// @ts-check
/** T-05: forged, replayed or stale unlock cookies. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signCookie, hasValidUnlock, readCookies, cookieMaxAge, unlockCookieHeader } from '../src/auth.js';
import { makeEnv, call, readyVideo, linkKey, unlock, cookieFrom, b64u } from './helpers.js';

const SECRET = b64u(32);
const NOW = Date.UTC(2026, 11, 13, 12);
const BASE = { videoId: 'v_' + 'a'.repeat(22), slug: 'S'.repeat(22), pv: 3 };

/** @param {string} value @param {Partial<typeof BASE>} [over] */
const check = (value, over = {}) =>
  hasValidUnlock(SECRET, `shuttle_unlock=${value}`, { ...BASE, ...over, nowMs: NOW });

test('a fresh cookie verifies for its video, slug and password version', async () => {
  const exp = NOW / 1000 + 3600;
  const v = await signCookie(SECRET, { ...BASE, exp });
  assert.match(v, /^v1\.\d+\.3\.[A-Za-z0-9_-]{43}$/);
  assert.equal(await check(v), true);
});

test('tampering with each field, or the wrong secret, fails', async () => {
  const exp = NOW / 1000 + 3600;
  const v = await signCookie(SECRET, { ...BASE, exp });
  const [ver, e, pv, sig] = v.split('.');
  const flip = (/** @type {string} */ s) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  for (const bad of [
    `v2.${e}.${pv}.${sig}`,
    `${ver}.${Number(e) + 1}.${pv}.${sig}`,
    `${ver}.${e}.4.${sig}`,
    `${ver}.${e}.${pv}.${flip(sig)}`,
    `${ver}.${e}.${pv}.${sig}x`,
    `${ver}.${e}.${pv}`,
    '',
    'v1..3.' + sig,
  ]) {
    assert.equal(await check(bad), false, bad);
  }
  assert.equal(await hasValidUnlock(b64u(32), `shuttle_unlock=${v}`, { ...BASE, nowMs: NOW }), false, 'other secret');
  assert.equal(await hasValidUnlock(undefined, `shuttle_unlock=${v}`, { ...BASE, nowMs: NOW }), false, 'no secret');
});

test('expired, wrong password version, other slug, other video: all rejected', async () => {
  const past = await signCookie(SECRET, { ...BASE, exp: NOW / 1000 - 1 });
  assert.equal(await check(past), false, 'expired');
  const v = await signCookie(SECRET, { ...BASE, exp: NOW / 1000 + 60 });
  assert.equal(await check(v, { pv: 4 }), false, 'password changed');
  assert.equal(await check(v, { slug: 'T'.repeat(22) }), false, 'new link');
  assert.equal(await check(v, { videoId: 'v_' + 'b'.repeat(22) }), false, 'other video');
});

test('readCookies, Max-Age, header attributes', async () => {
  assert.deepEqual(readCookies('a=1; shuttle_unlock=x; b=2; shuttle_unlock=y', 'shuttle_unlock'), ['x', 'y']);
  assert.deepEqual(readCookies(null, 'x'), []);
  assert.equal(cookieMaxAge(null, NOW), 43200);
  assert.equal(cookieMaxAge(NOW + 600_000, NOW), 600);
  assert.equal(cookieMaxAge(NOW - 1, NOW), 0);
  const h = await unlockCookieHeader(SECRET, { ...BASE, expiresAtMs: null, nowMs: NOW });
  assert.match(h, new RegExp(`^shuttle_unlock=v1\\.${NOW / 1000 + 43200}\\.3\\.[A-Za-z0-9_-]{43}; Path=/v/${BASE.slug}; HttpOnly; Secure; SameSite=Lax; Max-Age=43200$`));
});

test('T-05 handler: a cookie for one video does not open another; forged cookies do not open anything', async () => {
  const { env } = makeEnv();
  const k = linkKey('k7m2x9qp4tfa');
  const a = await readyVideo(env, { link: { password: k } });
  const b = await readyVideo(env, { link: { password: k } });
  const cookieA = cookieFrom(await unlock(env, a.slug, k.key));
  assert.equal((await call(env, 'GET', `/v/${a.slug}/media`, { headers: { Cookie: cookieA } })).status, 200);
  assert.equal((await call(env, 'GET', `/v/${b.slug}/media`, { headers: { Cookie: cookieA } })).status, 401);
  const forged = `shuttle_unlock=${await signCookie(b64u(32), { videoId: b.id, slug: b.slug, pv: 1, exp: Math.floor(Date.now() / 1000) + 600 })}`;
  assert.equal((await call(env, 'GET', `/v/${b.slug}/media`, { headers: { Cookie: forged } })).status, 401);
  // A new link: the old cookie does not carry over to the new slug.
  const info = await (await call(env, 'POST', `/api/videos/${a.id}/link`)).json();
  assert.equal((await call(env, 'GET', `/v/${info.slug}/media`, { headers: { Cookie: cookieA } })).status, 401);
});
