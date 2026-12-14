// @ts-check
/**
 * Private view counting (13.4): a daily random salt, an HMAC of the video id and the visitor's
 * network prefix (IPv4 /24, IPv6 /48), one row per visitor per day. No IP, user agent or
 * cookie is stored, and salts and rows are deleted after a day.
 */
import { base64url, fromBase64url, hex, hmacSha256, randomBytes, utf8 } from './crypto.js';
import { utcDay } from './http.js';

/**
 * Network prefix of an IP: "a.b.c.0/24" or the first three hextets + "::/48".
 * @param {string} ip
 */
export function ipPrefix(ip) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (ip.includes(':')) {
    const [head, tail = ''] = ip.toLowerCase().split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
    return `${full.slice(0, 3).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/48`;
  }
  return 'unknown';
}

/**
 * The day's salt, created on first use.
 * @param {import('./types.js').D1Database} db
 * @param {string} day
 */
export async function daySalt(db, day) {
  await db.prepare('INSERT OR IGNORE INTO view_salts (day, salt) VALUES (?, ?)').bind(day, base64url(randomBytes(32))).run();
  const row = await db.prepare('SELECT salt FROM view_salts WHERE day = ?').bind(day).first();
  return /** @type {Uint8Array} */ (fromBase64url(row.salt));
}

/**
 * @param {Uint8Array} salt
 * @param {string} videoId
 * @param {string} prefix
 */
export async function visitorId(salt, videoId, prefix) {
  return hex(await hmacSha256(salt, utf8(`${videoId}|${prefix}`))).slice(0, 32);
}

/**
 * Counts a view; returns true when this visitor was new today for this video.
 * @param {import('./types.js').D1Database} db
 * @param {string} videoId
 * @param {string} ip
 * @param {number} now
 */
export async function countView(db, videoId, ip, now) {
  const day = utcDay(now);
  const salt = await daySalt(db, day);
  const visitor = await visitorId(salt, videoId, ipPrefix(ip));
  const res = await db.prepare('INSERT OR IGNORE INTO views (video_id, day, visitor) VALUES (?, ?, ?)')
    .bind(videoId, day, visitor)
    .run();
  if (res.meta && res.meta.changes === 1) {
    await db.prepare('UPDATE videos SET view_count = view_count + 1 WHERE id = ?').bind(videoId).run();
    return true;
  }
  return false;
}
