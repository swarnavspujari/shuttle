// @ts-check
/** D1 access for videos: rows, VideoInfo, status, storage totals. Bound parameters only. */
import { base64url, randomBytes } from './crypto.js';
import { iso } from './http.js';
/** @typedef {import('./types.js').D1Database} D1Database */

/**
 * @typedef {Object} VideoRow
 * @property {string} id
 * @property {string} slug
 * @property {'video'|'steps'} kind
 * @property {string} title
 * @property {'recording'|'processing'|'ready'} status
 * @property {string|null} media_key
 * @property {number} [media_hidden] 1 while a trim hides the shared copy (migration 0003)
 * @property {number} [media_final] 0 while the served file is the streamed live copy, 1 once it is the finished file (migration 0004; older rows are 1)
 * @property {string|null} media_type
 * @property {number} media_bytes
 * @property {number} files_bytes
 * @property {number} duration_ms
 * @property {number} width
 * @property {number} height
 * @property {number} has_poster
 * @property {number} has_transcript
 * @property {number} has_pattern
 * @property {number} step_count
 * @property {string|null} password_verifier
 * @property {string|null} password_salt
 * @property {number|null} password_iter
 * @property {number} password_version
 * @property {number|null} expires_at
 * @property {number|null} revoked_at
 * @property {number} allow_download
 * @property {number} view_count
 * @property {number} created_at
 * @property {number} updated_at
 */

/**
 * @param {D1Database} db
 * @param {string} id
 * @returns {Promise<VideoRow|null>}
 */
export async function getVideo(db, id) {
  return /** @type {VideoRow|null} */ (await db.prepare('SELECT * FROM videos WHERE id = ?').bind(id).first());
}

/**
 * @param {D1Database} db
 * @param {string} slug
 * @returns {Promise<VideoRow|null>}
 */
export async function getVideoBySlug(db, slug) {
  return /** @type {VideoRow|null} */ (
    await db.prepare('SELECT * FROM videos WHERE slug = ?').bind(slug).first()
  );
}

/**
 * The VideoInfo the API returns (contracts 10.2).
 * @param {VideoRow} v
 * @param {string} origin
 */
export function videoInfo(v, origin) {
  return {
    id: v.id,
    slug: v.slug,
    link: `${origin}/v/${v.slug}`,
    kind: v.kind,
    title: v.title,
    status: v.status,
    mimeType: v.media_type,
    bytes: v.media_bytes,
    durationMs: v.duration_ms,
    width: v.width,
    height: v.height,
    hasPoster: v.has_poster === 1,
    hasTranscript: v.has_transcript === 1,
    hasPattern: v.has_pattern === 1,
    stepCount: v.step_count,
    hasPassword: v.password_verifier !== null,
    expiresAt: iso(/** @type {number} */ (v.expires_at)),
    allowDownload: v.allow_download === 1,
    revoked: v.revoked_at !== null,
    viewCount: v.view_count,
    createdAt: iso(v.created_at),
    updatedAt: iso(v.updated_at),
  };
}

/**
 * Recomputes and stores `status` (10.2): recording = no complete media yet; processing = an open
 * upload with hidePrevious, or a steps video without pattern.json; ready otherwise.
 * @param {D1Database} db
 * @param {string} id
 * @param {number} now
 */
export async function refreshStatus(db, id, now) {
  const v = await getVideo(db, id);
  if (!v) return null;
  /** @type {VideoRow['status']} */
  let status;
  if (v.kind === 'steps') {
    status = v.has_pattern ? 'ready' : 'processing';
  } else {
    // Hidden by a trim until the trimmed file is in place (security review B): the flag wins over
    // an aborted or expired upload.
    const hiding =
      Number(/** @type {any} */ (v).media_hidden ?? 0) === 1 ||
      (await db
        .prepare("SELECT 1 AS x FROM uploads WHERE video_id = ? AND state = 'open' AND hide_previous = 1 LIMIT 1")
        .bind(id)
        .first());
    status = hiding ? 'processing' : v.media_key ? 'ready' : 'recording';
  }
  if (status !== v.status) {
    await db.prepare('UPDATE videos SET status = ?, updated_at = ? WHERE id = ?').bind(status, now, id).run();
    v.status = status;
  }
  return v;
}

/**
 * Bytes stored on the server: media + files of every video, plus received parts of open uploads,
 * plus bytes reserved by requests still writing to R2.
 * @param {D1Database} db
 * @returns {Promise<{ bytes: number, videos: number }>}
 */
export async function storageTotals(db) {
  const row = /** @type {{ stored: number, videos: number, open: number }} */ (
    await db
      .prepare(
        `SELECT
           (SELECT COALESCE(SUM(media_bytes + files_bytes), 0) FROM videos) AS stored,
           (SELECT COUNT(*) FROM videos) AS videos,
           (SELECT COALESCE(SUM(p.size), 0) FROM upload_parts p JOIN uploads u ON u.id = p.upload_id
              WHERE u.state = 'open') AS open,
           (SELECT COALESCE(SUM(bytes), 0) FROM storage_reservations) AS reserved`,
      )
      .first()
  );
  return { bytes: row.stored + row.open + row.reserved, videos: row.videos };
}

/**
 * Reserves storage before a write to R2 (security review L2). One conditional INSERT checks both
 * caps against what is stored, open-upload parts and other reservations, and records the bytes;
 * D1 runs one statement at a time, so two requests cannot both pass a check that only one fits.
 * Returns the reservation id, or null when a cap would be passed. The caller deletes the
 * reservation with its final write (`releaseStorage`), or at once when the write fails.
 * @param {D1Database} db
 * @param {{ videoId: string, totalDelta: number, videoDelta: number, countMedia: boolean,
 *   exceptPart?: { uploadId: string, n: number }|null, caps: { total: number, video: number }, now: number }} o
 *   totalDelta: change to the total; videoDelta: bytes added to the video's own count;
 *   countMedia: whether the video's current media counts against its cap (not while it is
 *   being replaced by an upload); exceptPart: the open-upload part this write replaces.
 * @returns {Promise<string|null>}
 */
export async function reserveStorage(db, o) {
  const id = 'r_' + base64url(randomBytes(16));
  const except = o.exceptPart || { uploadId: '', n: -1 };
  const res = await db
    .prepare(
      `INSERT INTO storage_reservations (id, video_id, bytes, created_at)
       SELECT ?, ?, ?, ?
       WHERE (SELECT COALESCE(SUM(media_bytes + files_bytes), 0) FROM videos)
           + (SELECT COALESCE(SUM(p.size), 0) FROM upload_parts p JOIN uploads u ON u.id = p.upload_id
                WHERE u.state = 'open')
           + (SELECT COALESCE(SUM(bytes), 0) FROM storage_reservations)
           + ? <= ?
         AND (SELECT CASE WHEN ? THEN media_bytes ELSE 0 END + files_bytes FROM videos WHERE id = ?)
           + (SELECT COALESCE(SUM(p.size), 0) FROM upload_parts p JOIN uploads u ON u.id = p.upload_id
                WHERE u.video_id = ? AND u.state = 'open' AND NOT (p.upload_id = ? AND p.n = ?))
           + (SELECT COALESCE(SUM(bytes), 0) FROM storage_reservations WHERE video_id = ?)
           + ? <= ?`,
    )
    .bind(
      id, o.videoId, Math.max(0, o.totalDelta), o.now,
      o.totalDelta, o.caps.total,
      o.countMedia ? 1 : 0, o.videoId,
      o.videoId, except.uploadId, except.n,
      o.videoId,
      o.videoDelta, o.caps.video,
    )
    .run();
  return res.meta && res.meta.changes === 1 ? id : null;
}

/**
 * The statement that ends a reservation (put it in the batch of the final write).
 * @param {D1Database} db
 * @param {string} id
 */
export function releaseStorage(db, id) {
  return db.prepare('DELETE FROM storage_reservations WHERE id = ?').bind(id);
}

/** @param {{ MAX_TOTAL_BYTES?: string, MAX_VIDEO_BYTES?: string }} env */
export function caps(env) {
  return {
    total: Number(env.MAX_TOTAL_BYTES || 9_000_000_000),
    video: Number(env.MAX_VIDEO_BYTES || 4_000_000_000),
  };
}
