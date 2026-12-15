// @ts-check
/** Daily clean-up at 03:17 UTC (contracts 10.8). */
import { utcDay } from './http.js';
import { getSettings, refreshStatus, removableMedia } from './db.js';
import { logError } from './log.js';
import { abortUploadRow } from './handlers/api-uploads.js';

const DAY_MS = 24 * 3600 * 1000;
/**
 * D1 queries the retention pass may use in one run (Workers Free: 50 per invocation, and the rest
 * of the clean-up uses about 6 plus a few for each stale upload).
 */
export const RETENTION_QUERY_BUDGET = 30;

/**
 * @param {import('./types.js').Env} env
 * @param {number} now
 */
export async function runScheduled(env, now) {
  const today = utcDay(now);
  const weekAgo = utcDay(now - 7 * DAY_MS);
  // Views and salts from before today: yesterday's visitors cannot be linked to today's.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM views WHERE day < ?').bind(today),
    env.DB.prepare('DELETE FROM view_salts WHERE day < ?').bind(today),
    env.DB.prepare('DELETE FROM unlock_failures WHERE window_start < ?').bind(now - DAY_MS),
    env.DB.prepare('DELETE FROM ai_usage WHERE day < ?').bind(weekAgo),
    // Reservations left by a request that never finished (a crash between reserve and release).
    env.DB.prepare('DELETE FROM storage_reservations WHERE created_at < ?').bind(now - DAY_MS),
  ]);
  const stale = await env.DB.prepare("SELECT * FROM uploads WHERE state = 'open' AND created_at < ?")
    .bind(now - DAY_MS)
    .all();
  for (const u of /** @type {any[]} */ (stale.results || [])) {
    await abortUploadRow(env, u);
    await refreshStatus(env.DB, u.video_id, now);
  }
  try {
    await removeOldMedia(env, now);
  } catch (e) {
    logError('E_INTERNAL', 'cron-retention', e);
  }
}

/**
 * The retention rule (contracts 10.8): with "remove videos after N days" set, removes the media
 * of unpinned videos created more than N days ago and records it on the row. Only the one media
 * object the row names is deleted: the Pattern, step pictures, transcript and poster stay, and
 * the status stays `ready`.
 *
 * Workers Free allows 50 D1 queries per invocation, and the rest of this run uses some. So the
 * pass has a budget (RETENTION_QUERY_BUDGET): 2 queries for the setting and the candidates, then
 * 1 per video (one guarded UPDATE), which is 28 videos a run, oldest first; the next run goes on.
 *
 * Order per video: the UPDATE comes first and only succeeds while the video still has the media
 * key that was selected, is not pinned and has no open upload, so an upload that completes, a
 * pin or a new upload between the SELECT and now wins. Only after `changes = 1` is the object
 * deleted. Idempotent: a removed video has no `media_key` and is not selected again. If the
 * object delete fails the row is already marked removed; the failure is logged with the video id
 * and the object is not retried (it is outside storage accounting, the owner can delete it in R2).
 * @param {import('./types.js').Env} env
 * @param {number} now
 * @returns {Promise<number>} videos removed
 */
export async function removeOldMedia(env, now) {
  let queries = 0;
  const days = (await getSettings(env.DB))?.removeMediaAfterDays ?? null;
  queries++;
  if (days === null) return 0;
  const limit = RETENTION_QUERY_BUDGET - queries - 1; // one for the SELECT below
  const rows = await removableMedia(env.DB, days, now, limit);
  queries++;
  let handled = 0;
  for (const v of rows) {
    if (queries >= RETENTION_QUERY_BUDGET) break;
    try {
      queries++;
      const res = await env.DB.prepare(
        `UPDATE videos SET media_key = NULL, media_bytes = 0, media_hidden = 0, media_removed_at = ?,
           status = 'ready', updated_at = ?
         WHERE id = ? AND media_key = ? AND keep_media = 0
           AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.video_id = ? AND u.state = 'open')`,
      )
        .bind(now, now, v.id, v.media_key, v.id)
        .run();
      if (res.meta.changes !== 1) continue; // it changed since the SELECT: leave it alone
      handled++;
      await env.BUCKET.delete(v.media_key);
    } catch (e) {
      // One video that fails must not stop the others (a failed UPDATE changes nothing and is
      // tried again next run; a failed delete leaves an object no row points at).
      logError('E_INTERNAL', 'cron-retention', e, v.id);
    }
  }
  return handled;
}
