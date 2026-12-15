// @ts-check
/** Owner endpoints for videos (contracts 10.3). The API guard already checked the owner key. */
import { ApiError, json, readJson, nextUtcMidnight, utcDay, iso } from '../http.js';
import { caps, freeableMedia, getSettings, getVideo, refreshStatus, storageTotals, videoInfo } from '../db.js';
import { base64url, fromBase64url, utf8 } from '../crypto.js';
import { newSlug } from '../ids.js';
import { makeVerifier, pepperBytes } from '../password.js';
import { deleteVideoObjects } from '../storage.js';
import {
  BadRequest,
  MAX_DURATION_MS,
  PART_SIZE,
  VIDEO_ID_RE,
  isPlainObject,
  onlyKeys,
  validBool,
  validExpiry,
  validLinkKey,
  validMediaType,
  validTitle,
} from '../validate.js';
import { abortOpenUploads, createUpload } from './api-uploads.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */
/** @typedef {import('../types.js').Env} Env */

/**
 * The video named by `params.id`, or 404 (bad ids never reach D1).
 * @param {RouteContext} rc
 */
export async function requireVideo(rc) {
  const id = rc.params.id;
  if (!VIDEO_ID_RE.test(id)) throw new ApiError('E_NOT_FOUND');
  const v = await getVideo(rc.env.DB, id);
  if (!v) throw new ApiError('E_NOT_FOUND');
  return v;
}

/**
 * Columns for a password change: verifier, salt, iterations (null when removed).
 * @param {Env} env
 * @param {{ salt: string, iterations: number, key: string }|null} linkKey
 */
async function passwordColumns(env, linkKey) {
  if (linkKey === null) return { verifier: null, salt: null, iter: null };
  const pepper = pepperBytes(env.PASSWORD_PEPPER);
  if (!pepper) throw new ApiError('E_INTERNAL', 'The server has no password pepper set.');
  return { verifier: await makeVerifier(linkKey.key, pepper), salt: linkKey.salt, iter: linkKey.iterations };
}

/** @param {Env} env */
function aiDailySeconds(env) {
  return Number(env.AI_DAILY_SECONDS || 12600);
}

/** GET /api/health (no auth). @param {RouteContext} rc */
export async function health(rc) {
  return json({ name: 'shuttle', version: rc.env.APP_VERSION || '0.3.0', apiVersion: 1 });
}

/** GET /api/me. @param {RouteContext} rc */
export async function me(rc) {
  const { env, now } = rc;
  const totals = await storageTotals(env.DB);
  const ai = await env.DB.prepare('SELECT seconds FROM ai_usage WHERE day = ?').bind(utcDay(now)).first();
  const c = caps(env);
  // Null while migration 0005 is not applied: the rule is unavailable, and so is `freeableBytes`.
  const settings = await getSettings(env.DB);
  // Media bytes the current "remove videos after" rule would remove now (0 when the rule is off).
  const freeable = settings ? await freeableMedia(env.DB, settings.removeMediaAfterDays, now) : null;
  return json({
    apiVersion: 1,
    usage: {
      bytes: totals.bytes,
      videos: totals.videos,
      capBytes: c.total,
      maxVideoBytes: c.video,
      ...(freeable ? { freeableBytes: freeable.bytes } : {}),
    },
    ai: {
      secondsToday: ai ? ai.seconds : 0,
      dailySeconds: aiDailySeconds(env),
      resetAt: iso(nextUtcMidnight(now)),
    },
    limits: { partSize: PART_SIZE, maxDurationMs: MAX_DURATION_MS },
  });
}

/** POST /api/videos. @param {RouteContext} rc */
export async function create(rc) {
  const { env, now, url } = rc;
  const body = await readJson(rc.request);
  onlyKeys(body, ['id', 'title', 'kind', 'media', 'link'], 'the video');
  if (typeof body.id !== 'string' || !VIDEO_ID_RE.test(body.id)) throw new BadRequest('id must be v_ and 22 base64url characters.');
  const title = validTitle(body.title);
  if (body.kind !== 'video' && body.kind !== 'steps') throw new BadRequest('kind must be "video" or "steps".');
  /** @type {'video/mp4'|'video/webm'|null} */
  let mediaType = null;
  if (body.media !== undefined && body.media !== null) {
    if (!isPlainObject(body.media)) throw new BadRequest('media must be an object or null.');
    onlyKeys(body.media, ['mimeType'], 'media');
    if (body.kind === 'steps') throw new BadRequest('A steps-only video has no media.');
    mediaType = validMediaType(body.media.mimeType);
  }
  let linkKey = null;
  let expiresAt = null;
  let allowDownload = false;
  if (body.link !== undefined && body.link !== null) {
    if (!isPlainObject(body.link)) throw new BadRequest('link must be an object.');
    onlyKeys(body.link, ['password', 'expiresAt', 'allowDownload'], 'link');
    if (body.link.password !== undefined) linkKey = validLinkKey(body.link.password);
    if (body.link.expiresAt !== undefined) expiresAt = validExpiry(body.link.expiresAt, now);
    if (body.link.allowDownload !== undefined) allowDownload = validBool(body.link.allowDownload, 'link.allowDownload');
  }

  const existing = await getVideo(env.DB, body.id);
  if (existing) {
    throw new ApiError('E_CONFLICT', 'A video with this id already exists.', {
      extra: { video: videoInfo(existing, url.origin) },
    });
  }
  const totals = await storageTotals(env.DB);
  if (totals.bytes >= caps(env).total) throw new ApiError('E_STORAGE_FULL');

  const pw = await passwordColumns(env, linkKey);
  const status = body.kind === 'steps' ? 'processing' : 'recording';
  let inserted = false;
  for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
    try {
      await env.DB.prepare(
        `INSERT INTO videos (id, slug, kind, title, status, password_verifier, password_salt, password_iter,
           password_version, expires_at, allow_download, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(body.id, newSlug(), body.kind, title, status, pw.verifier, pw.salt, pw.iter, pw.verifier ? 1 : 0,
          expiresAt, allowDownload ? 1 : 0, now, now)
        .run();
      inserted = true;
    } catch (e) {
      // A second create with the same id raced us: answer like the 409 above.
      const again = await getVideo(env.DB, body.id);
      if (again) {
        throw new ApiError('E_CONFLICT', 'A video with this id already exists.', {
          extra: { video: videoInfo(again, url.origin) },
        });
      }
      if (attempt === 2) throw e; // slug collision three times: not plausible, surface it
    }
  }
  let upload = null;
  if (mediaType) upload = await createUpload(env, body.id, mediaType, false, now);
  const v = await refreshStatus(env.DB, body.id, now);
  return json({ video: videoInfo(/** @type {any} */ (v), url.origin), upload }, 201);
}

/** GET /api/videos?cursor&limit. @param {RouteContext} rc */
export async function list(rc) {
  const { env, url } = rc;
  const limitParam = url.searchParams.get('limit');
  let limit = 50;
  if (limitParam !== null) {
    if (!/^\d{1,3}$/.test(limitParam) || Number(limitParam) < 1 || Number(limitParam) > 100) {
      throw new BadRequest('limit must be 1-100.');
    }
    limit = Number(limitParam);
  }
  const cursor = url.searchParams.get('cursor');
  let rows;
  if (cursor !== null) {
    const bytes = fromBase64url(cursor);
    const m = bytes ? /^(\d{1,16}),(v_[A-Za-z0-9_-]{22})$/.exec(new TextDecoder().decode(bytes)) : null;
    if (!m) throw new BadRequest('cursor is not one this server made.');
    const at = Number(m[1]);
    rows = await env.DB.prepare(
      `SELECT * FROM videos WHERE created_at < ? OR (created_at = ? AND id < ?)
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
      .bind(at, at, m[2], limit + 1)
      .all();
  } else {
    rows = await env.DB.prepare('SELECT * FROM videos ORDER BY created_at DESC, id DESC LIMIT ?').bind(limit + 1).all();
  }
  const results = /** @type {any[]} */ (rows.results || []);
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = results.length > limit && last ? base64url(utf8(`${last.created_at},${last.id}`)) : null;
  return json({ videos: page.map((v) => videoInfo(v, url.origin)), nextCursor });
}

/** GET /api/videos/{id}. @param {RouteContext} rc */
export async function get(rc) {
  const v = await requireVideo(rc);
  return json(videoInfo(v, rc.url.origin));
}

/** PATCH /api/videos/{id}. @param {RouteContext} rc */
export async function patch(rc) {
  const { env, now, url } = rc;
  const v = await requireVideo(rc);
  const body = await readJson(rc.request);
  onlyKeys(body, ['title', 'password', 'expiresAt', 'allowDownload', 'keepMedia'], 'the change');
  if (Object.keys(body).length === 0) {
    throw new BadRequest('Send at least one of title, password, expiresAt, allowDownload, keepMedia.');
  }
  /** @type {string[]} */
  const sets = [];
  /** @type {unknown[]} */
  const values = [];
  if (body.title !== undefined) {
    sets.push('title = ?');
    values.push(validTitle(body.title));
  }
  if (body.password !== undefined) {
    const pw = await passwordColumns(env, validLinkKey(body.password));
    sets.push('password_verifier = ?', 'password_salt = ?', 'password_iter = ?', 'password_version = password_version + 1');
    values.push(pw.verifier, pw.salt, pw.iter);
  }
  if (body.expiresAt !== undefined) {
    sets.push('expires_at = ?');
    values.push(validExpiry(body.expiresAt, now));
  }
  if (body.allowDownload !== undefined) {
    sets.push('allow_download = ?');
    values.push(validBool(body.allowDownload, 'allowDownload') ? 1 : 0);
  }
  if (body.keepMedia !== undefined) {
    // Migration 0005 is not applied (the row has no such column): the pin does not exist yet.
    if (v.keep_media === undefined) throw new BadRequest('This server cannot keep videos yet. Update your server.');
    sets.push('keep_media = ?');
    values.push(validBool(body.keepMedia, 'keepMedia') ? 1 : 0);
  }
  sets.push('updated_at = ?');
  values.push(now, v.id);
  // Column names come from the fixed list above; every value is bound.
  await env.DB.prepare(`UPDATE videos SET ${sets.join(', ')} WHERE id = ?`).bind(...values).run();
  const updated = await getVideo(env.DB, v.id);
  return json(videoInfo(/** @type {any} */ (updated), url.origin));
}

/** POST /api/videos/{id}/revoke. @param {RouteContext} rc */
export async function revoke(rc) {
  const { env, now, url } = rc;
  const v = await requireVideo(rc);
  await env.DB.prepare('UPDATE videos SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?')
    .bind(now, now, v.id)
    .run();
  return json(videoInfo(/** @type {any} */ (await getVideo(env.DB, v.id)), url.origin));
}

/** POST /api/videos/{id}/link: a new slug; the old one is retired (shows "turned off"). @param {RouteContext} rc */
export async function newLink(rc) {
  const { env, now, url } = rc;
  const v = await requireVideo(rc);
  const slug = newSlug();
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO retired_slugs (slug, video_id, retired_at) VALUES (?, ?, ?)').bind(v.slug, v.id, now),
    env.DB.prepare('UPDATE videos SET slug = ?, revoked_at = NULL, updated_at = ? WHERE id = ?').bind(slug, now, v.id),
  ]);
  return json(videoInfo(/** @type {any} */ (await getVideo(env.DB, v.id)), url.origin));
}

/** DELETE /api/videos/{id}: open uploads aborted, every R2 object and every row removed. @param {RouteContext} rc */
export async function remove(rc) {
  const { env, now } = rc;
  const v = await requireVideo(rc);
  await abortOpenUploads(env, v.id, now);
  await deleteVideoObjects(env.BUCKET, v.id);
  const id = v.id;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM upload_parts WHERE upload_id IN (SELECT id FROM uploads WHERE video_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM uploads WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM files WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM segments WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM views WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM unlock_failures WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM storage_reservations WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM retired_slugs WHERE video_id = ?').bind(id),
    env.DB.prepare('DELETE FROM videos WHERE id = ?').bind(id),
  ]);
  return new Response(null, { status: 204 });
}
