// @ts-check
/** GET /v/{slug}: the viewer page, or the gate / state page the common gate picks (10.7). */
import { fileKey } from '../storage.js';
import { htmlResponse } from '../viewer/layout.js';
import { shotSize, stepsFromPattern, transcriptFrom, viewerDocument, windowText } from '../viewer/page.js';
import { reportFrom } from '../viewer/report.js';
import { summaryFrom } from '../viewer/summary.js';
import { gate, isMediaRemoved } from './viewer-gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/**
 * @param {import('../types.js').R2Bucket} bucket
 * @param {string} key
 */
async function readJsonObject(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) return null;
  try {
    return JSON.parse(await obj.text());
  } catch {
    return null;
  }
}

/** @param {RouteContext} rc */
export async function page(rc) {
  const g = await gate(rc, true);
  if (!g.ok) return g.response;
  const v = g.video;
  const { env } = rc;
  const rows = await env.DB.prepare('SELECT name FROM files WHERE video_id = ?').bind(v.id).all();
  const files = new Set((rows.results || []).map((r) => String(r.name)));
  const [transcript, pattern] = await Promise.all([
    files.has('transcript.json') ? readJsonObject(env.BUCKET, fileKey(v.id, 'transcript.json')) : null,
    files.has('pattern.json') ? readJsonObject(env.BUCKET, fileKey(v.id, 'pattern.json')) : null,
  ]);
  const doc = viewerDocument({
    slug: v.slug,
    title: v.title,
    kind: v.kind,
    createdAt: v.created_at,
    durationMs: v.duration_ms,
    mediaType: v.media_type,
    // Rows from before migration 0004 have no value: they are final.
    mediaFinal: v.media_final !== 0,
    hasPoster: v.has_poster === 1,
    files,
    allowDownload: v.allow_download === 1,
    transcript: transcriptFrom(transcript),
    // A screenshot that was not sent (yet) is left out instead of showing a broken image.
    steps: stepsFromPattern(pattern).map((s) => (s.screenshot && !files.has(s.screenshot) ? { ...s, screenshot: null } : s)),
    shot: shotSize(pattern),
    // The column does not exist on a 0.2 database: undefined is "not removed".
    mediaRemoved: isMediaRemoved(v),
    window: windowText(pattern),
    report: reportFrom(pattern),
    summary: summaryFrom(pattern, v.title),
    link: `${new URL(rc.request.url).origin}/v/${v.slug}`,
  });
  return htmlResponse(doc);
}
