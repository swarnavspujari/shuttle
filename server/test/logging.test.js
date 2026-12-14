// @ts-check
/** T-04c / T-24: no secrets or personal data in logs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, readyVideo, linkKey, unlock, b64u, wav, createVideo, IP } from './helpers.js';
import { logError } from '../src/log.js';

/** Captures everything written to the console while `fn` runs. @param {() => Promise<void>} fn */
async function captureLogs(fn) {
  /** @type {string[]} */
  const lines = [];
  const orig = { error: console.error, log: console.log, warn: console.warn, info: console.info, debug: console.debug };
  for (const k of /** @type {const} */ (['error', 'log', 'warn', 'info', 'debug'])) {
    console[k] = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  }
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
  }
  return lines.join('\n');
}

test('auth, unlock, AI and internal failures log no key, password key, cookie, IP or title', async () => {
  const { env } = makeEnv();
  const title = 'Board deck: confidential';
  const k = linkKey('k7m2x9qp4tfa');
  const wrongOwner = 'shk_' + b64u(32);
  let cookie = '';
  const logs = await captureLogs(async () => {
    const v = await readyVideo(env, { title, link: { password: k } });
    await call(env, 'GET', '/api/me', { auth: `Bearer ${wrongOwner}` });
    await call(env, 'GET', '/api/me', { headers: { Origin: 'https://evil.example' } });
    await unlock(env, v.slug, b64u(32));
    const ok = await unlock(env, v.slug, k.key);
    cookie = ok.headers.get('Set-Cookie') || '';
    await call(env, 'GET', `/v/${v.slug}/media`, { headers: { Cookie: 'shuttle_unlock=v1.1.1.forged' } });
    env.AI.mode = 'fail';
    const { video } = await createVideo(env);
    await call(env, 'POST', `/api/videos/${video.id}/segments/0?startMs=0&durationMs=1000`, { body: wav(), headers: { 'Content-Type': 'audio/wav' } });
    // An internal error whose message carries secrets.
    const orig = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (/** @type {string} */ sql) => {
      if (sql.startsWith('SELECT seconds FROM ai_usage')) throw new Error(`boom ${env.OWNER_KEY} ${k.key} ${IP} ${title}`);
      return orig(sql);
    };
    await call(env, 'GET', '/api/me');
    env.DB.prepare = orig;
  });
  assert.ok(logs.length > 0, 'something was logged');
  for (const secret of [env.OWNER_KEY, wrongOwner, k.key, k.salt, env.COOKIE_SECRET, env.PASSWORD_PEPPER, IP, title, cookie.split(';')[0].split('=')[1]]) {
    assert.ok(secret && !logs.includes(secret), `leaked: ${String(secret).slice(0, 12)}…`);
  }
  for (const line of logs.split('\n').filter(Boolean)) {
    const j = JSON.parse(line);
    assert.deepEqual(Object.keys(j).sort(), ['code', 'error', 'route', 'videoId']);
  }
});

test('logError writes the code, route, video id and error class only (no message)', () => {
  /** @type {string[]} */
  const out = [];
  const orig = console.error;
  console.error = (/** @type {string} */ s) => out.push(s);
  try {
    logError('E_INTERNAL', 'video-get', new TypeError(`x shk_${'a'.repeat(43)} 10.1.2.3 My title`), 'v_' + 'a'.repeat(22));
  } finally {
    console.error = orig;
  }
  assert.deepEqual(JSON.parse(out[0]), { code: 'E_INTERNAL', route: 'video-get', videoId: 'v_' + 'a'.repeat(22), error: 'TypeError' });
});
