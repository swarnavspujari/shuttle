// @ts-check
/**
 * The common gate for every `/v/{slug}…` route (contracts 10.7), split into steps so that
 * `/unlock` can put its own limiters between the slug check and the first D1 read.
 */
import { clientIp } from '../http.js';
import { getVideoBySlug } from '../db.js';
import { hasValidUnlock } from '../auth.js';
import { SLUG_RE } from '../validate.js';
import {
  almostReadyPage,
  notFoundPage,
  stoppedPage,
  tooManyRequestsPage,
  turnedOffPage,
} from '../viewer/states.js';
import { gatePage } from '../viewer/gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */
/** @typedef {import('../db.js').VideoRow} VideoRow */
/** @typedef {{ ok: true, video: VideoRow } | { ok: false, response: Response }} GateResult */

/** @param {number} status @param {Record<string, string>} [headers] */
const bare = (status, headers = {}) => new Response(null, { status, headers });

/**
 * True for a video the server removed (retention) and that has no media again: `media_removed_at`
 * is set and `media_key` is empty. A row recording anew into the same video has a `media_key` and is
 * an ordinary not-ready video until its upload completes. The column is missing on a 0.2 database.
 * @param {VideoRow} v
 */
export function isMediaRemoved(v) {
  return /** @type {any} */ (v).media_removed_at != null && !v.media_key;
}

/**
 * Steps 1-2: RL_PUBLIC by IP, then the slug format.
 * @param {RouteContext} rc
 * @param {boolean} isPage HTML route (pages) or sub-resource (bare status)
 * @returns {Promise<Response|null>}
 */
export async function publicPreChecks(rc, isPage) {
  const { success } = await rc.env.RL_PUBLIC.limit({ key: clientIp(rc.request) });
  if (!success) {
    return isPage
      ? tooManyRequestsPage()
      : new Response('Too many requests. Wait a minute, then try again.', {
          status: 429,
          headers: { 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' },
        });
  }
  if (!SLUG_RE.test(rc.params.slug)) return isPage ? notFoundPage() : bare(404);
  return null;
}

/**
 * Steps 3-4: look the slug up; retired → turned off; revoked → turned off; expired → stopped.
 * @param {RouteContext} rc
 * @param {boolean} isPage
 * @returns {Promise<GateResult>}
 */
export async function lookupLive(rc, isPage) {
  const { env, params, now } = rc;
  const video = await getVideoBySlug(env.DB, params.slug);
  if (!video) {
    const retired = await env.DB.prepare('SELECT 1 AS x FROM retired_slugs WHERE slug = ?').bind(params.slug).first();
    if (retired) return { ok: false, response: isPage ? turnedOffPage() : bare(410) };
    return { ok: false, response: isPage ? notFoundPage() : bare(404) };
  }
  if (video.revoked_at !== null) return { ok: false, response: isPage ? turnedOffPage() : bare(410) };
  if (video.expires_at !== null && video.expires_at <= now) {
    return { ok: false, response: isPage ? stoppedPage(video.expires_at) : bare(410) };
  }
  return { ok: true, video };
}

/**
 * Step 5: password set and no valid unlock cookie → gate page (200) or 401.
 * @param {RouteContext} rc
 * @param {VideoRow} video
 * @param {boolean} isPage
 * @returns {Promise<Response|null>}
 */
export async function passwordCheck(rc, video, isPage) {
  if (video.password_verifier === null) return null;
  const ok = await hasValidUnlock(rc.env.COOKIE_SECRET, rc.request.headers.get('Cookie'), {
    videoId: video.id,
    slug: video.slug,
    pv: video.password_version,
    nowMs: rc.now,
  });
  if (ok) return null;
  if (!isPage) return bare(401);
  return gatePage({
    slug: video.slug,
    salt: video.password_salt,
    iterations: video.password_iter || 600000,
  });
}

/**
 * The whole gate (steps 1-6) for a route.
 * @param {RouteContext} rc
 * @param {boolean} isPage
 * @returns {Promise<GateResult>}
 */
export async function gate(rc, isPage) {
  const pre = await publicPreChecks(rc, isPage);
  if (pre) return { ok: false, response: pre };
  const live = await lookupLive(rc, isPage);
  if (!live.ok) return live;
  const locked = await passwordCheck(rc, live.video, isPage);
  if (locked) return { ok: false, response: locked };
  // A video the server removed (retention) keeps its steps, so it stays viewable whatever its stored
  // status says. Not so while the owner records again into it (a new `media_key`): that is not ready.
  if (live.video.status !== 'ready' && !isMediaRemoved(live.video)) {
    return { ok: false, response: isPage ? almostReadyPage() : bare(503, { 'Retry-After': '15' }) };
  }
  return live;
}
