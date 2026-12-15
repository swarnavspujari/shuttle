// @ts-check
/**
 * Media uploads through the R2 binding's multipart API (contracts 10.5). Part bodies are
 * streamed into R2, never buffered in the Worker.
 */
import { ApiError, json, readJson } from '../http.js';
import { caps, refreshStatus, releaseStorage, reserveStorage, storageTotals, videoInfo } from '../db.js';
import { newUploadId } from '../ids.js';
import { mediaKey } from '../storage.js';
import {
  BadRequest,
  MAX_COMPLETE_DURATION_MS,
  PART_SIZE,
  UPLOAD_ID_RE,
  baseType,
  isInt,
  onlyKeys,
  parseIntStrict,
  validBool,
  validMediaType,
} from '../validate.js';
import { requireVideo } from './api-videos.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */
/** @typedef {import('../types.js').Env} Env */
/** @typedef {{ id: string, video_id: string, r2_key: string, r2_upload_id: string, mime_type: string, hide_previous: number, state: string, created_at: number }} UploadRow */

/**
 * Aborts every open upload of a video (R2 multipart and the row).
 * @param {Env} env
 * @param {string} videoId
 * @param {number} _now
 * @param {string} [exceptId]
 */
export async function abortOpenUploads(env, videoId, _now, exceptId = '') {
  const rows = await env.DB.prepare("SELECT * FROM uploads WHERE video_id = ? AND state = 'open' AND id != ?")
    .bind(videoId, exceptId)
    .all();
  for (const u of /** @type {UploadRow[]} */ (rows.results || [])) {
    await abortUploadRow(env, u);
  }
}

/** @param {Env} env @param {UploadRow} u */
export async function abortUploadRow(env, u) {
  try {
    await env.BUCKET.resumeMultipartUpload(u.r2_key, u.r2_upload_id).abort();
  } catch {
    // Already gone in R2 (lifecycle rule or a previous abort): the row still closes.
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE uploads SET state = 'aborted' WHERE id = ?").bind(u.id),
    env.DB.prepare('DELETE FROM upload_parts WHERE upload_id = ?').bind(u.id),
  ]);
}

/**
 * Starts an upload: aborts the other open ones, creates the R2 multipart upload and the row.
 * @param {Env} env
 * @param {string} videoId
 * @param {'video/mp4'|'video/webm'} mimeType
 * @param {boolean} hidePrevious
 * @param {number} now
 */
export async function createUpload(env, videoId, mimeType, hidePrevious, now) {
  await abortOpenUploads(env, videoId, now);
  const uploadId = newUploadId();
  const key = mediaKey(videoId, uploadId, mimeType);
  const mp = await env.BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: mimeType } });
  await env.DB.prepare(
    `INSERT INTO uploads (id, video_id, r2_key, r2_upload_id, mime_type, hide_previous, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
  )
    .bind(uploadId, videoId, key, mp.uploadId, mimeType, hidePrevious ? 1 : 0, now)
    .run();
  if (hidePrevious) {
    await env.DB.prepare('UPDATE videos SET media_hidden = 1, updated_at = ? WHERE id = ?').bind(now, videoId).run();
  }
  return { uploadId, partSize: PART_SIZE };
}

/**
 * The upload named in the path, for this video, or 404.
 * @param {RouteContext} rc
 * @param {string} videoId
 * @returns {Promise<UploadRow>}
 */
async function requireUpload(rc, videoId) {
  const uploadId = rc.params.uploadId;
  if (!UPLOAD_ID_RE.test(uploadId)) throw new ApiError('E_NOT_FOUND');
  const u = await rc.env.DB.prepare('SELECT * FROM uploads WHERE id = ? AND video_id = ?').bind(uploadId, videoId).first();
  if (!u) throw new ApiError('E_NOT_FOUND');
  return /** @type {UploadRow} */ (u);
}

/** POST /api/videos/{id}/uploads. @param {RouteContext} rc */
export async function start(rc) {
  const { env, now } = rc;
  const v = await requireVideo(rc);
  const body = await readJson(rc.request);
  onlyKeys(body, ['mimeType', 'hidePrevious'], 'the upload');
  const mimeType = validMediaType(body.mimeType);
  const hidePrevious = body.hidePrevious === undefined ? false : validBool(body.hidePrevious, 'hidePrevious');
  if (v.kind === 'steps') throw new BadRequest('A steps-only video has no media.');
  const totals = await storageTotals(env.DB);
  if (totals.bytes >= caps(env).total) throw new ApiError('E_STORAGE_FULL');
  const upload = await createUpload(env, v.id, mimeType, hidePrevious, now);
  await refreshStatus(env.DB, v.id, now);
  return json(upload, 201);
}

/** PUT /api/videos/{id}/uploads/{uploadId}/parts/{n}. @param {RouteContext} rc */
export async function putPart(rc) {
  const { env, request } = rc;
  const v = await requireVideo(rc);
  const u = await requireUpload(rc, v.id);
  const n = parseIntStrict(rc.params.n, 1, 10000);
  if (n === null) throw new BadRequest('The part number must be 1-10000.');
  if (u.state !== 'open') throw new ApiError('E_CONFLICT', 'This upload is not open.');
  if (baseType(request.headers.get('Content-Type')) !== 'application/octet-stream') {
    throw new ApiError('E_UNSUPPORTED_TYPE', 'Send parts as application/octet-stream.');
  }
  const lengthHeader = request.headers.get('Content-Length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader)) {
    throw new ApiError('E_BAD_REQUEST', 'Content-Length is required.', { status: 411 });
  }
  const size = Number(lengthHeader);
  if (size < 1) throw new BadRequest('A part cannot be empty.');
  if (size > PART_SIZE) throw new ApiError('E_TOO_LARGE', 'A part can be up to 8 MiB.');
  if (!request.body) throw new BadRequest('A part cannot be empty.');

  const old = /** @type {{ size: number }|null} */ (
    await env.DB.prepare('SELECT size FROM upload_parts WHERE upload_id = ? AND n = ?').bind(u.id, n).first()
  );
  const oldSize = old ? old.size : 0;
  // Reserve first (one conditional INSERT): parallel parts cannot all pass the cap check.
  // The video's current media does not count: the upload replaces it.
  const reservation = await reserveStorage(env.DB, {
    videoId: v.id, totalDelta: size - oldSize, videoDelta: size, countMedia: false,
    exceptPart: { uploadId: u.id, n }, caps: caps(env), now: rc.now,
  });
  if (!reservation) throw new ApiError('E_STORAGE_FULL');

  try {
    /** @type {ReadableStream} */
    let body = request.body;
    const FLS = /** @type {any} */ (globalThis).FixedLengthStream;
    if (typeof FLS === 'function') {
      // Workers: a stream of known length that also refuses a body longer or shorter than declared.
      body = request.body.pipeThrough(new FLS(size));
    }
    const part = await env.BUCKET.resumeMultipartUpload(u.r2_key, u.r2_upload_id).uploadPart(n, body);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO upload_parts (upload_id, n, etag, size) VALUES (?, ?, ?, ?)
         ON CONFLICT (upload_id, n) DO UPDATE SET etag = excluded.etag, size = excluded.size`,
      ).bind(u.id, n, part.etag, size),
      releaseStorage(env.DB, reservation),
    ]);
    return json({ partNumber: n, etag: part.etag });
  } catch (e) {
    await releaseStorage(env.DB, reservation).run().catch(() => {});
    throw e;
  }
}

/** GET /api/videos/{id}/uploads/{uploadId}. @param {RouteContext} rc */
export async function get(rc) {
  const v = await requireVideo(rc);
  const u = await requireUpload(rc, v.id);
  const parts = await rc.env.DB.prepare('SELECT n, etag, size FROM upload_parts WHERE upload_id = ? ORDER BY n')
    .bind(u.id)
    .all();
  return json({
    uploadId: u.id,
    state: u.state,
    parts: (parts.results || []).map((p) => ({ partNumber: p.n, etag: p.etag, size: p.size })),
  });
}

/** POST /api/videos/{id}/uploads/{uploadId}/complete. @param {RouteContext} rc */
export async function complete(rc) {
  const { env, now, url } = rc;
  const v = await requireVideo(rc);
  const u = await requireUpload(rc, v.id);
  const body = await readJson(rc.request, 1024 * 1024);
  onlyKeys(body, ['parts', 'durationMs', 'width', 'height', 'bytes', 'final'], 'the completion');
  if (!Array.isArray(body.parts) || body.parts.length < 1 || body.parts.length > 10000) {
    throw new BadRequest('parts must list the parts sent.');
  }
  /** @type {{ partNumber: number, etag: string }[]} */
  const parts = [];
  for (const p of body.parts) {
    if (typeof p !== 'object' || p === null || !isInt(p.partNumber) || typeof p.etag !== 'string' || p.etag.length > 200) {
      throw new BadRequest('Each part must be { partNumber, etag }.');
    }
    parts.push({ partNumber: p.partNumber, etag: p.etag });
  }
  const d = body.durationMs;
  if (!isInt(d) || d < 0 || d > MAX_COMPLETE_DURATION_MS) throw new BadRequest('durationMs must be 0-7260000.');
  for (const k of /** @type {const} */ (['width', 'height', 'bytes'])) {
    if (!isInt(body[k]) || /** @type {number} */ (body[k]) < 0) throw new BadRequest(`${k} must be a whole number.`);
  }
  if (body.final !== undefined) validBool(body.final, 'final');
  if (u.state !== 'open') throw new ApiError('E_CONFLICT', 'This upload is not open.');

  const received = /** @type {{ n: number, etag: string, size: number }[]} */ (
    (await env.DB.prepare('SELECT n, etag, size FROM upload_parts WHERE upload_id = ? ORDER BY n').bind(u.id).all())
      .results || []
  );
  const byN = new Map(received.map((r) => [r.n, r]));
  for (let i = 0; i < parts.length; i++) {
    const r = byN.get(parts[i].partNumber);
    if (parts[i].partNumber !== i + 1 || !r || r.etag !== parts[i].etag) {
      throw new ApiError('E_CONFLICT', 'Some parts are missing or out of order.');
    }
  }
  if (received.length !== parts.length) throw new ApiError('E_CONFLICT', 'The server has parts that are not listed.');
  const sizes = parts.map((p) => /** @type {{ size: number }} */ (byN.get(p.partNumber)).size);
  const first = sizes[0];
  if (sizes.slice(0, -1).some((s) => s !== first) || sizes[sizes.length - 1] > first) {
    throw new ApiError('E_CONFLICT', 'Every part but the last must have the same size.');
  }
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total !== body.bytes) throw new ApiError('E_CONFLICT', 'bytes does not match the parts sent.');

  const obj = await env.BUCKET.resumeMultipartUpload(u.r2_key, u.r2_upload_id).complete(parts);
  const previous = v.media_key;
  // A video the retention rule removed has media again; `media_removed_at` (migration 0005) is
  // only there on a migrated database, and the upload completes without it on an older one.
  // The SQL text is never built from pieces (policy T-08): two statements, one per schema.
  const media = v.media_removed_at === undefined
    ? env.DB.prepare(
        `UPDATE videos SET media_key = ?, media_type = ?, media_bytes = ?, duration_ms = ?, width = ?, height = ?,
           media_hidden = 0, media_final = ?, updated_at = ? WHERE id = ?`,
      )
    : env.DB.prepare(
        `UPDATE videos SET media_key = ?, media_type = ?, media_bytes = ?, duration_ms = ?, width = ?, height = ?,
           media_hidden = 0, media_final = ?, media_removed_at = NULL, updated_at = ? WHERE id = ?`,
      );
  await env.DB.batch([
    media.bind(u.r2_key, u.mime_type, obj.size, d, body.width, body.height, body.final === false ? 0 : 1, now, v.id),
    env.DB.prepare("UPDATE uploads SET state = 'complete' WHERE id = ?").bind(u.id),
    env.DB.prepare('DELETE FROM upload_parts WHERE upload_id = ?').bind(u.id),
  ]);
  // The previous media object (live copy or untrimmed version) is deleted at once (T-15).
  if (previous && previous !== u.r2_key) await env.BUCKET.delete(previous);
  const updated = await refreshStatus(env.DB, v.id, now);
  return json(videoInfo(/** @type {any} */ (updated), url.origin));
}

/** DELETE /api/videos/{id}/uploads/{uploadId}. @param {RouteContext} rc */
export async function abort(rc) {
  const { env, now } = rc;
  const v = await requireVideo(rc);
  const u = await requireUpload(rc, v.id);
  if (u.state === 'open') {
    await abortUploadRow(env, u);
    // The owner took the trim back: the link may show the copy it had before.
    if (u.hide_previous === 1) {
      await env.DB.prepare('UPDATE videos SET media_hidden = 0, updated_at = ? WHERE id = ?').bind(now, v.id).run();
    }
  }
  await refreshStatus(env.DB, v.id, now);
  return new Response(null, { status: 204 });
}

