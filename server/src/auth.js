// @ts-check
/** Owner key check (13.1) and the unlock cookie (13.3). */
import { base64url, fromBase64url, hmacSha256, sha256, timingSafeEqual, utf8 } from './crypto.js';
import { OWNER_KEY_RE } from './validate.js';

/**
 * Checks `Authorization: Bearer shk_…` against env.OWNER_KEY. A bad format fails before any
 * hashing. The compare is SHA-256(given) vs SHA-256(OWNER_KEY) with a constant-time equal.
 * @param {string|null} header
 * @param {string|undefined} ownerKey
 * @returns {Promise<boolean>}
 */
export async function checkOwnerKey(header, ownerKey) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = header.slice(7);
  if (!OWNER_KEY_RE.test(given)) return false;
  if (typeof ownerKey !== 'string' || !OWNER_KEY_RE.test(ownerKey)) return false;
  const [a, b] = await Promise.all([sha256(utf8(given)), sha256(utf8(ownerKey))]);
  return timingSafeEqual(a, b);
}

export const COOKIE_NAME = 'shuttle_unlock';
export const COOKIE_MAX_S = 43_200;
const COOKIE_RE = /^v1\.(\d{1,12})\.(\d{1,9})\.([A-Za-z0-9_-]{43})$/;

/**
 * @param {string} secret COOKIE_SECRET
 * @param {{ videoId: string, slug: string, pv: number, exp: number }} p
 */
async function cookieSig(secret, { videoId, slug, pv, exp }) {
  return hmacSha256(utf8(secret), utf8(`v1|${videoId}|${slug}|${pv}|${exp}`));
}

/**
 * Builds the cookie value `v1.{exp}.{pv}.{sig}`.
 * @param {string} secret
 * @param {{ videoId: string, slug: string, pv: number, exp: number }} p exp in epoch seconds
 */
export async function signCookie(secret, p) {
  return `v1.${p.exp}.${p.pv}.${base64url(await cookieSig(secret, p))}`;
}

/**
 * Max-Age for a new cookie: min(12 h, time until the link stops working).
 * @param {number|null} expiresAtMs
 * @param {number} nowMs
 */
export function cookieMaxAge(expiresAtMs, nowMs) {
  if (expiresAtMs === null) return COOKIE_MAX_S;
  return Math.max(0, Math.min(COOKIE_MAX_S, Math.floor((expiresAtMs - nowMs) / 1000)));
}

/**
 * The full Set-Cookie header for a fresh unlock.
 * @param {string} secret
 * @param {{ videoId: string, slug: string, pv: number, expiresAtMs: number|null, nowMs: number }} p
 */
export async function unlockCookieHeader(secret, { videoId, slug, pv, expiresAtMs, nowMs }) {
  const maxAge = cookieMaxAge(expiresAtMs, nowMs);
  const exp = Math.floor(nowMs / 1000) + maxAge;
  const value = await signCookie(secret, { videoId, slug, pv, exp });
  return `${COOKIE_NAME}=${value}; Path=/v/${slug}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/**
 * All values of a cookie name in a Cookie header.
 * @param {string|null} header
 * @param {string} name
 * @returns {string[]}
 */
export function readCookies(header, name) {
  if (!header) return [];
  /** @type {string[]} */
  const out = [];
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * True when one of the request's unlock cookies is valid for this video, slug and password
 * version and not expired.
 * @param {string|undefined} secret
 * @param {string|null} cookieHeader
 * @param {{ videoId: string, slug: string, pv: number, nowMs: number }} p
 */
export async function hasValidUnlock(secret, cookieHeader, { videoId, slug, pv, nowMs }) {
  if (typeof secret !== 'string' || secret.length < 16) return false;
  for (const value of readCookies(cookieHeader, COOKIE_NAME).slice(0, 4)) {
    const m = COOKIE_RE.exec(value);
    if (!m) continue;
    const exp = Number(m[1]);
    const cpv = Number(m[2]);
    if (exp * 1000 <= nowMs || cpv !== pv) continue;
    const given = fromBase64url(m[3]);
    if (!given) continue;
    const expected = await cookieSig(secret, { videoId, slug, pv, exp });
    if (timingSafeEqual(given, expected)) return true;
  }
  return false;
}
