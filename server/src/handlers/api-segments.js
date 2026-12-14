// @ts-check
/** Transcript segments (contracts 10.6): WAV in, Whisper, cues with absolute times out. */
import { ApiError, iso, json, nextUtcMidnight, readBody, utcDay } from '../http.js';
import { rawSegmentKey } from '../storage.js';
import { BadRequest, baseType, isWav16kMono, parseIntStrict } from '../validate.js';
import { AiLimitError, transcribe } from '../ai.js';
import { logError } from '../log.js';
import { requireVideo } from './api-videos.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

const MAX_WAV_BYTES = 1_200_000;
const MAX_SEGMENT_MS = 35_000;

/** @param {number} now */
function aiLimitError(now) {
  return new ApiError('E_AI_LIMIT', undefined, { extra: { retryAt: iso(nextUtcMidnight(now)) } });
}

/** POST /api/videos/{id}/segments/{n}?startMs&durationMs. @param {RouteContext} rc */
export async function post(rc) {
  const { env, now, request, url } = rc;
  const v = await requireVideo(rc);
  const n = parseIntStrict(rc.params.n, 0, 999);
  if (n === null) throw new BadRequest('The segment number must be 0-999.');
  const startMs = parseIntStrict(url.searchParams.get('startMs'), 0, 8 * 3600 * 1000);
  if (startMs === null) throw new BadRequest('startMs must be a whole number of milliseconds.');
  const durationMs = parseIntStrict(url.searchParams.get('durationMs'), 1, MAX_SEGMENT_MS);
  if (durationMs === null) throw new BadRequest('durationMs must be 1-35000.');
  if (baseType(request.headers.get('Content-Type')) !== 'audio/wav') {
    throw new ApiError('E_UNSUPPORTED_TYPE', 'Send 16 kHz mono WAV (audio/wav).');
  }
  const wav = await readBody(request, MAX_WAV_BYTES);
  if (!isWav16kMono(wav)) throw new ApiError('E_UNSUPPORTED_TYPE', 'Send 16 kHz mono 16-bit WAV.');

  const day = utcDay(now);
  const seconds = Math.ceil(durationMs / 1000);
  // Reserve the seconds first with one conditional UPDATE (security review L2): parallel segments
  // cannot all pass the daily limit. Given back when the transcription or the write fails.
  const reserved = await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO ai_usage (day, seconds) VALUES (?, 0)').bind(day),
    env.DB.prepare('UPDATE ai_usage SET seconds = seconds + ? WHERE day = ? AND seconds + ? <= ?')
      .bind(seconds, day, seconds, Number(env.AI_DAILY_SECONDS || 12600)),
  ]);
  if (!(reserved[1].meta && reserved[1].meta.changes === 1)) throw aiLimitError(now);
  const giveBack = () =>
    env.DB.prepare('UPDATE ai_usage SET seconds = MAX(0, seconds - ?) WHERE day = ?').bind(seconds, day).run().catch(() => {});

  let result;
  try {
    result = await transcribe(env.AI, wav);
  } catch (e) {
    await giveBack();
    if (e instanceof AiLimitError) throw aiLimitError(now);
    logError('E_AI_FAILED', 'segment-post', e, v.id);
    throw new ApiError('E_AI_FAILED');
  }
  const cues = result.segments
    .map((s) => ({
      startMs: startMs + Math.max(0, Math.round(s.start * 1000)),
      endMs: startMs + Math.max(0, Math.round(s.end * 1000)),
      text: s.text.trim().slice(0, 2000),
    }))
    .filter((c) => c.text !== '')
    .map((c) => ({ ...c, endMs: Math.max(c.endMs, c.startMs) }));
  const segment = {
    n,
    startMs,
    durationMs,
    language: result.language,
    text: cues.length ? result.text.trim() : '',
    cues,
  };
  try {
    await env.BUCKET.put(rawSegmentKey(v.id, n), JSON.stringify(segment), {
      httpMetadata: { contentType: 'application/json' },
    });
    await env.DB.prepare(
      `INSERT INTO segments (video_id, n, start_ms, duration_ms, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (video_id, n) DO UPDATE SET start_ms = excluded.start_ms, duration_ms = excluded.duration_ms,
         created_at = excluded.created_at`,
    )
      .bind(v.id, n, startMs, durationMs, now)
      .run();
  } catch (e) {
    await giveBack();
    throw e;
  }
  return json(segment);
}

/** GET /api/videos/{id}/segments. @param {RouteContext} rc */
export async function list(rc) {
  const { env } = rc;
  const v = await requireVideo(rc);
  const rows = await env.DB.prepare('SELECT n FROM segments WHERE video_id = ? ORDER BY n').bind(v.id).all();
  const segments = [];
  for (const r of rows.results || []) {
    const obj = await env.BUCKET.get(rawSegmentKey(v.id, r.n));
    if (obj) segments.push(JSON.parse(await obj.text()));
  }
  return json({ segments });
}

const MAX_RANGES = 100;
const MAX_MS = 8 * 3600 * 1000;

/**
 * `ranges=startMs-endMs,…` from the query, or null for "all".
 * @param {string|null} raw
 * @returns {{ startMs: number, endMs: number }[]|null}
 */
function parseRanges(raw) {
  if (raw === null) return null;
  const parts = raw.split(',');
  if (raw === '' || parts.length > MAX_RANGES) throw new BadRequest(`ranges must be 1-${MAX_RANGES} startMs-endMs pairs.`);
  return parts.map((p) => {
    const m = /^(\d{1,8})-(\d{1,8})$/.exec(p);
    const startMs = m ? parseIntStrict(m[1], 0, MAX_MS) : null;
    const endMs = m ? parseIntStrict(m[2], 0, MAX_MS) : null;
    if (startMs === null || endMs === null || endMs <= startMs) throw new BadRequest('Each range must be startMs-endMs with endMs > startMs.');
    return { startMs, endMs };
  });
}

/**
 * DELETE /api/videos/{id}/segments[?ranges=startMs-endMs,…] (owner only): deletes the raw
 * transcript parts of the video (security review B: speech in a trimmed or cut part must not stay
 * on the server). With `ranges`, only the parts that overlap one of them; without, all.
 * @param {RouteContext} rc
 */
export async function remove(rc) {
  const { env, url } = rc;
  const v = await requireVideo(rc);
  const ranges = parseRanges(url.searchParams.get('ranges'));
  const rows = /** @type {{ n: number, start_ms: number, duration_ms: number }[]} */ (
    (await env.DB.prepare('SELECT n, start_ms, duration_ms FROM segments WHERE video_id = ?').bind(v.id).all()).results || []
  );
  const gone = rows.filter(
    (r) => ranges === null || ranges.some((g) => r.start_ms < g.endMs && r.start_ms + r.duration_ms > g.startMs),
  );
  for (const r of gone) {
    await env.BUCKET.delete(rawSegmentKey(v.id, r.n));
    await env.DB.prepare('DELETE FROM segments WHERE video_id = ? AND n = ?').bind(v.id, r.n).run();
  }
  return new Response(null, { status: 204 });
}
