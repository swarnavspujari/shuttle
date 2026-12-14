// @ts-check
/**
 * POST /v/{slug}/unlock (contracts 10.7, 13.2). Order: RL_PUBLIC → slug format → same origin →
 * RL_UNLOCK (ip:slug) and RL_UNLOCK_IP (ip) → first D1 read → lockout → one SHA-256 compare.
 * Nothing is hashed and D1 is not read before the limiters.
 *
 * Lockout (security review M1): failures are counted per video and per network (IPv4 /24,
 * IPv6 /48), so someone guessing from one network locks out only that network, and the people
 * the link was sent to can still unlock. A much higher per-video count over every network is the
 * backstop against guessing spread over many networks. The network is stored only as a keyed
 * hash (HMAC with PASSWORD_PEPPER), never as an address.
 */
import { clientIp, isSameOriginPost, readBody } from '../http.js';
import { unlockCookieHeader } from '../auth.js';
import { hex, hmacSha256, utf8 } from '../crypto.js';
import { checkVerifier, pepperBytes } from '../password.js';
import { baseType } from '../validate.js';
import { ipPrefix } from '../views.js';
import { gatePage } from '../viewer/gate.js';
import { lookupLive, publicPreChecks } from './viewer-gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
/** Failures from one network for one video in a window before that network is locked out. */
export const LOCKOUT_FAILURES = 50;
/** Failures from all networks together for one video in a window before everyone is locked out. */
export const LOCKOUT_FAILURES_ALL = 500;
/** The `scope` of the per-video row that counts every network. */
export const ALL_NETWORKS = '*';

/**
 * The lockout scope of a client: 32 hex of HMAC(pepper, "unlock|" + network prefix).
 * @param {Uint8Array} pepper
 * @param {string} ip
 */
export async function networkScope(pepper, ip) {
  return hex(await hmacSha256(pepper, utf8(`unlock|${ipPrefix(ip)}`))).slice(0, 32);
}

/** @param {RouteContext} rc */
export async function unlock(rc) {
  const { env, request, url, now, params } = rc;
  const pre = await publicPreChecks(rc, true);
  if (pre) return pre;
  if (!isSameOriginPost(request, url)) {
    return new Response('This form only works on its own page.', {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const ip = clientIp(request);
  const perLink = await env.RL_UNLOCK.limit({ key: `${ip}:${params.slug}` });
  const perIp = await env.RL_UNLOCK_IP.limit({ key: ip });
  if (!perLink.success || !perIp.success) {
    return gatePage({ slug: params.slug, salt: null, iterations: 600000, error: 'tooMany', retryAfter: 60, status: 429 });
  }

  const live = await lookupLive(rc, true);
  if (!live.ok) return live.response;
  const v = live.video;
  if (v.password_verifier === null || v.password_salt === null) {
    return new Response(null, { status: 303, headers: { Location: `/v/${v.slug}` } });
  }
  const page = (/** @type {Parameters<typeof gatePage>[0]} */ o) =>
    gatePage({ slug: v.slug, salt: v.password_salt, iterations: v.password_iter || 600000, ...o });

  const pepper = pepperBytes(env.PASSWORD_PEPPER);
  if (!pepper) throw new Error('PASSWORD_PEPPER is not set');
  const scope = await networkScope(pepper, ip);
  const windowStart = Math.floor(now / LOCKOUT_WINDOW_MS) * LOCKOUT_WINDOW_MS;
  const rows = await env.DB.prepare(
    'SELECT scope, count FROM unlock_failures WHERE video_id = ? AND window_start = ? AND scope IN (?, ?)',
  )
    .bind(v.id, windowStart, ALL_NETWORKS, scope)
    .all();
  let mine = 0;
  let all = 0;
  for (const r of /** @type {{ scope: string, count: number }[]} */ (rows.results || [])) {
    if (r.scope === ALL_NETWORKS) all = r.count;
    else mine = r.count;
  }
  if (mine >= LOCKOUT_FAILURES || all >= LOCKOUT_FAILURES_ALL) {
    const retryAfter = Math.max(1, Math.ceil((windowStart + LOCKOUT_WINDOW_MS - now) / 1000));
    return page({ error: 'locked', retryAfter, status: 429 });
  }

  let key = null;
  if (baseType(request.headers.get('Content-Type')) === 'application/x-www-form-urlencoded') {
    try {
      const form = new URLSearchParams(new TextDecoder().decode(await readBody(request, 1024)));
      key = form.get('key');
    } catch {
      key = null;
    }
  }
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return page({ error: 'format', status: 400 });

  if (await checkVerifier(key, v.password_verifier, pepper)) {
    if (typeof env.COOKIE_SECRET !== 'string' || env.COOKIE_SECRET.length < 16) throw new Error('COOKIE_SECRET is not set');
    const cookie = await unlockCookieHeader(env.COOKIE_SECRET, {
      videoId: v.id,
      slug: v.slug,
      pv: v.password_version,
      expiresAtMs: v.expires_at,
      nowMs: now,
    });
    return new Response(null, { status: 303, headers: { Location: `/v/${v.slug}`, 'Set-Cookie': cookie } });
  }
  const bump = env.DB.prepare(
    `INSERT INTO unlock_failures (video_id, window_start, scope, count) VALUES (?, ?, ?, 1)
     ON CONFLICT (video_id, window_start, scope) DO UPDATE SET count = count + 1`,
  );
  await env.DB.batch([bump.bind(v.id, windowStart, scope), bump.bind(v.id, windowStart, ALL_NETWORKS)]);
  return page({ error: 'wrong', status: 401 });
}
