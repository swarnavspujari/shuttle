// @ts-check
/** Daily clean-up at 03:17 UTC (contracts 10.8). */
import { utcDay } from './http.js';
import { refreshStatus } from './db.js';
import { abortUploadRow } from './handlers/api-uploads.js';

const DAY_MS = 24 * 3600 * 1000;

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
}
