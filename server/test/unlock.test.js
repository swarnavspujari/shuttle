// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { makeEnv, call, readyVideo, linkKey, unlock, cookieFrom, b64u, IP } from './helpers.js';
import { LOCKOUT_FAILURES, LOCKOUT_FAILURES_ALL, LOCKOUT_WINDOW_MS, networkScope } from '../src/handlers/viewer-unlock.js';

const PASSWORD = 'k7m2-x9qp-4tfa';

/** A protected video. @param {any} env @param {any} [link] */
async function protectedVideo(env, link = {}) {
  const k = linkKey(PASSWORD);
  const v = await readyVideo(env, { link: { password: k, expiresAt: null, allowDownload: false, ...link } });
  return { ...v, k };
}

test('S-17 AC2: locked video without cookie → gate page without the title; /media → 401', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  const page = await call(env, 'GET', `/v/${v.slug}`);
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /<title>Password needed<\/title>/);
  assert.ok(!text.includes(v.video.title), 'title not shown before unlock');
  assert.match(text, /action="\/v\/[^"]+\/unlock"/);
  assert.match(text, new RegExp(`data-salt="${v.k.salt}"`));
  assert.match(text, /data-iterations="600000"/);
  assert.match(text, /<input class="n-input" id="gate-password" type="password" autocomplete="current-password" autofocus required>/);
  assert.match(text, /This video needs JavaScript to check the password\./);
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 401);
});

test('S-17 AC3: the key derived with pbkdf2Sync from data-salt → 303 + cookie; /media → 206 for a Range', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  const gate = await (await call(env, 'GET', `/v/${v.slug}`)).text();
  const salt = /data-salt="([^"]+)"/.exec(gate)?.[1];
  assert.ok(salt);
  const key = pbkdf2Sync('k7m2x9qp4tfa', Buffer.from(salt, 'base64url'), 600000, 32, 'sha256').toString('base64url');
  const res = await unlock(env, v.slug, key);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), `/v/${v.slug}`);
  const sc = res.headers.get('Set-Cookie') || '';
  assert.match(sc, /^shuttle_unlock=v1\.\d+\.1\.[A-Za-z0-9_-]{43}; /);
  for (const attr of [`Path=/v/${v.slug}`, 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=43200']) {
    assert.ok(sc.split('; ').includes(attr), attr);
  }
  const media = await call(env, 'GET', `/v/${v.slug}/media`, { headers: { Cookie: cookieFrom(res), Range: 'bytes=100-199' } });
  assert.equal(media.status, 206);
  const page = await call(env, 'GET', `/v/${v.slug}`, { headers: { Cookie: `other=1; ${cookieFrom(res)}` } });
  assert.match(await page.text(), /<h1 class="n-title v-title">Create an R2 bucket<\/h1>/);
});

test('cookie Max-Age never runs past the link end', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env, { expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  const res = await unlock(env, v.slug, v.k.key);
  const maxAge = Number(/Max-Age=(\d+)/.exec(res.headers.get('Set-Cookie') || '')?.[1]);
  assert.ok(maxAge <= 3600 && maxAge > 3590, String(maxAge));
});

test('S-17 AC4: wrong key → 401 gate with the error; the 6th try in 60 s → 429 without SHA-256 or any D1 read', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  for (let i = 1; i <= 5; i++) {
    const res = await unlock(env, v.slug, b64u(32));
    assert.equal(res.status, 401, `try ${i}`);
    const text = await res.text();
    assert.match(text, /role="alert"/);
    assert.match(text, /That password isn&#39;t right\. Check it and try again\./);
    assert.match(text, /aria-invalid="true"/);
  }
  const orig = crypto.subtle.digest;
  let digests = 0;
  crypto.subtle.digest = /** @type {any} */ (async (/** @type {any} */ a, /** @type {any} */ b) => {
    digests++;
    return orig.call(crypto.subtle, a, b);
  });
  const reads = env.DB.statements;
  try {
    const res = await unlock(env, v.slug, v.k.key);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('Retry-After'), '60');
    const text = await res.text();
    assert.match(text, /Too many tries\. Wait a minute, then try again\./);
    assert.match(text, /data-retry-after="60"/);
    assert.ok(!text.includes('data-salt'), 'answered before the lookup: no salt');
    assert.equal(digests, 0, 'no SHA-256');
    assert.equal(env.DB.statements, reads, 'no D1 read');
  } finally {
    crypto.subtle.digest = orig;
  }
});

test('RL_UNLOCK_IP: 20 tries a minute per IP across links', async () => {
  const { env } = makeEnv();
  const videos = [];
  for (let i = 0; i < 5; i++) videos.push(await protectedVideo(env));
  let n = 0;
  for (const v of videos) {
    for (let i = 0; i < 4; i++) {
      n++;
      assert.equal((await unlock(env, v.slug, b64u(32))).status, 401, `try ${n}`);
    }
  }
  assert.equal((await unlock(env, videos[0].slug, videos[0].k.key)).status, 429);
  assert.equal((await unlock(env, videos[0].slug, videos[0].k.key, { ip: '198.51.100.9' })).status, 303);
});

test('T-04 / M1: 50 failures from one network lock out only that network; another network with the right key still unlocks', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  // The reviewer's PoC: an attacker with the link and a few addresses in one /24 (5 tries each,
  // so the per-IP limiters never trip) makes 50 wrong tries.
  let n = 0;
  for (let ip = 1; ip <= 11 && n < 50; ip++) {
    for (let i = 0; i < 5 && n < 50; i++, n++) {
      assert.equal((await unlock(env, v.slug, 'A'.repeat(43), { ip: `198.51.100.${ip}` })).status, 401, `try ${n}`);
    }
  }
  // A fresh address in the attacker's /24 is locked out, even with the right key.
  const locked = await unlock(env, v.slug, v.k.key, { ip: '198.51.100.200' });
  assert.equal(locked.status, 429);
  const text = await locked.text();
  assert.match(text, /This video is locked for 15 minutes after too many wrong passwords\./);
  const retry = Number(locked.headers.get('Retry-After'));
  assert.ok(retry > 0 && retry <= 900);
  // The people the link was sent to, on other networks, still get in.
  const legit = await unlock(env, v.slug, v.k.key, { ip: '203.0.113.9' });
  assert.equal(legit.status, 303);
  assert.match(legit.headers.get('Set-Cookie') || '', /^shuttle_unlock=/);
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '2001:db8:1::7' })).status, 303);
  // Rows hold a keyed hash of the network, never an address.
  const rows = env.DB.all('SELECT scope, count FROM unlock_failures ORDER BY scope');
  assert.deepEqual(rows.map((r) => r.count), [50, 50]);
  assert.equal(rows[0].scope, '*');
  assert.match(rows[1].scope, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(rows).includes('198.51'), 'no address in D1');
  // The next window opens it again for the attacker's network too.
  env.DB.run('UPDATE unlock_failures SET window_start = window_start - ?', LOCKOUT_WINDOW_MS);
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '198.51.100.201' })).status, 303);
});

test('T-04 / M1: IPv6 addresses in one /48 count as one network', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  for (let i = 0; i < LOCKOUT_FAILURES; i++) {
    const ip = `2001:db8:aa:${(i % 50).toString(16)}::${i}`;
    assert.equal((await unlock(env, v.slug, b64u(32), { ip })).status, 401, `try ${i}`);
  }
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '2001:db8:aa:ffff::1' })).status, 429);
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '2001:db8:bb::1' })).status, 303);
});

test('T-04 / M1 backstop: 500 failures across all networks in a window lock the video for everyone', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  // 500 wrong tries spread over 125 networks (4 each): no network reaches its own limit.
  for (let i = 0; i < LOCKOUT_FAILURES_ALL - 1; i++) {
    const res = await unlock(env, v.slug, b64u(32), { ip: `10.${Math.floor(i / 4 / 250)}.${Math.floor(i / 4) % 250}.${i % 4}` });
    assert.equal(res.status, 401, `try ${i}`);
  }
  assert.equal(env.DB.get("SELECT count FROM unlock_failures WHERE scope = '*'").count, LOCKOUT_FAILURES_ALL - 1);
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '192.0.2.1' })).status, 303, '499 do not lock');
  assert.equal((await unlock(env, v.slug, b64u(32), { ip: '192.0.2.2' })).status, 401, 'the 500th failure');
  const res = await unlock(env, v.slug, v.k.key, { ip: '203.0.113.50' });
  assert.equal(res.status, 429);
  assert.match(await res.text(), /This video is locked for 15 minutes after too many wrong passwords\./);
  // Other videos are not affected.
  const other = await protectedVideo(env);
  assert.equal((await unlock(env, other.slug, other.k.key, { ip: '203.0.113.51' })).status, 303);
});

test('T-04 / M1: the locked answer comes after the limiters; a rate-limited try reads nothing and counts nothing', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  for (let i = 0; i < 5; i++) await unlock(env, v.slug, b64u(32), { ip: '198.51.100.1' });
  const before = env.DB.get("SELECT count FROM unlock_failures WHERE scope = '*'").count;
  const reads = env.DB.statements;
  assert.equal((await unlock(env, v.slug, b64u(32), { ip: '198.51.100.1' })).status, 429);
  assert.equal(env.DB.statements, reads, 'no D1 statement');
  assert.equal(env.DB.get("SELECT count FROM unlock_failures WHERE scope = '*'").count, before);
});

test('networkScope: same /24 → same scope; other networks and other peppers differ; 32 hex', async () => {
  const p1 = new Uint8Array(32).fill(1);
  const p2 = new Uint8Array(32).fill(2);
  const a = await networkScope(p1, '198.51.100.1');
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(await networkScope(p1, '198.51.100.250'), a);
  assert.notEqual(await networkScope(p1, '198.51.101.1'), a);
  assert.notEqual(await networkScope(p2, '198.51.100.1'), a);
  assert.equal(await networkScope(p1, '2001:db8:1:2::1'), await networkScope(p1, '2001:db8:1:ffff::9'));
});

test('T-10 cross-origin POST /unlock → 403 before any limiter or lookup', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  const reads = env.DB.statements;
  for (const origin of ['https://evil.example', 'null', 'https://shuttle.test.evil.example']) {
    const res = await unlock(env, v.slug, v.k.key, { origin });
    assert.equal(res.status, 403, origin);
    assert.equal(res.headers.get('Set-Cookie'), null);
  }
  assert.equal((await unlock(env, v.slug, v.k.key, { origin: null })).status, 403, 'no Origin');
  // Origin: null (what browsers send under Referrer-Policy: no-referrer) needs Sec-Fetch-Site: same-origin.
  for (const site of ['cross-site', 'same-site', 'none', undefined]) {
    const res = await call(env, 'POST', `/v/${v.slug}/unlock`, {
      body: `key=${v.k.key}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'null', ...(site ? { 'Sec-Fetch-Site': site } : {}) },
    });
    assert.equal(res.status, 403, String(site));
  }
  assert.equal(env.RL_UNLOCK.calls.length, 0);
  assert.equal(env.DB.statements, reads);
});

test('a same-origin form post under no-referrer (Origin: null + Sec-Fetch-Site: same-origin) unlocks', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  const res = await call(env, 'POST', `/v/${v.slug}/unlock`, {
    body: `key=${v.k.key}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'null', 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('Set-Cookie') || '', /^shuttle_unlock=/);
});

test('bad body → 400 gate page (not counted); no password → 303; revoked/unknown → state pages', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  for (const body of ['key=short', 'password=hunter2', '', `key=${'x'.repeat(43)}&key=y`]) {
    const res = await call(env, 'POST', `/v/${v.slug}/unlock`, {
      body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://shuttle.test' }, ip: `192.0.2.${body.length}`,
    });
    assert.ok([400, 401].includes(res.status), body);
  }
  const wrongType = await call(env, 'POST', `/v/${v.slug}/unlock`, {
    body: JSON.stringify({ key: v.k.key }), headers: { 'Content-Type': 'application/json', Origin: 'https://shuttle.test' }, ip: '192.0.2.200',
  });
  assert.equal(wrongType.status, 400);
  const tooBig = await call(env, 'POST', `/v/${v.slug}/unlock`, {
    body: `key=${v.k.key}&pad=${'x'.repeat(2000)}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://shuttle.test' }, ip: '192.0.2.201',
  });
  assert.equal(tooBig.status, 400);
  const open = await readyVideo(env);
  const r = await unlock(env, open.slug, b64u(32), { ip: '192.0.2.202' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Set-Cookie'), null);
  await call(env, 'POST', `/api/videos/${v.id}/revoke`);
  const revoked = await unlock(env, v.slug, v.k.key, { ip: '192.0.2.203' });
  assert.equal(revoked.status, 410);
  assert.equal((await unlock(env, 'B'.repeat(22), v.k.key, { ip: '192.0.2.204' })).status, 404);
});

test('T-04c the key is not stored in D1 and never logged', async () => {
  const { env } = makeEnv();
  const logs = [];
  const orig = { error: console.error, log: console.log, warn: console.warn, info: console.info };
  console.error = console.log = console.warn = console.info = (...a) => logs.push(a.join(' '));
  try {
    const v = await protectedVideo(env);
    await unlock(env, v.slug, b64u(32));
    await unlock(env, v.slug, v.k.key);
    const dump = JSON.stringify(env.DB.all('SELECT * FROM videos')) + JSON.stringify(env.DB.all('SELECT * FROM unlock_failures'));
    assert.ok(!dump.includes(v.k.key), 'key not in D1');
    assert.ok(!logs.join('\n').includes(v.k.key), 'key not in logs');
  } finally {
    Object.assign(console, orig);
  }
});

test('S-09 AC5: a cookie issued before a password change is rejected after it', async () => {
  const { env } = makeEnv();
  const v = await protectedVideo(env);
  const cookie = cookieFrom(await unlock(env, v.slug, v.k.key));
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`, { headers: { Cookie: cookie } })).status, 200);
  const k2 = linkKey('n3w-pa55-w0rd');
  await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { password: k2 } });
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`, { headers: { Cookie: cookie } })).status, 401);
  const page = await (await call(env, 'GET', `/v/${v.slug}`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /This video needs a password/);
  assert.match(page, new RegExp(`data-salt="${k2.salt}"`), 'a new password has a new salt');
  assert.equal((await unlock(env, v.slug, v.k.key, { ip: '192.0.2.77' })).status, 401, 'old key no longer works');
  assert.equal((await unlock(env, v.slug, k2.key, { ip: '192.0.2.78' })).status, 303);
  // Removing the password opens the link; a new link invalidates cookies for the old slug.
  await call(env, 'PATCH', `/api/videos/${v.id}`, { json: { password: null } });
  assert.equal((await call(env, 'GET', `/v/${v.slug}/media`)).status, 200);
});

test('IP is never part of a log line on auth failures', async () => {
  const { env } = makeEnv();
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  try {
    await call(env, 'GET', '/api/me', { auth: 'Bearer shk_' + 'x'.repeat(43) });
  } finally {
    console.error = orig;
  }
  assert.ok(!logs.join('\n').includes(IP));
});
