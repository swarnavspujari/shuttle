// @ts-check
/** Derived documents of a video (contracts 10.4). The server sets Content-Type from the table. */
import { ApiError, json, readBody } from '../http.js';
import { caps, refreshStatus, releaseStorage, reserveStorage } from '../db.js';
import { fileKey } from '../storage.js';
import {
  BadRequest,
  baseType,
  checkPattern,
  checkTranscript,
  decodeUtf8,
  fileRule,
  isWebp,
} from '../validate.js';
import { requireVideo } from './api-videos.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/**
 * Validated file name from the path (`steps/step-01.webp` keeps its slash).
 * @param {RouteContext} rc
 */
function requireName(rc) {
  let name;
  try {
    name = decodeURIComponent(rc.params.name);
  } catch {
    throw new BadRequest('That file name is not allowed.');
  }
  const rule = fileRule(name);
  if (!rule) throw new BadRequest('That file name is not allowed.');
  return { name, rule };
}

/** PUT /api/videos/{id}/files/{name}. @param {RouteContext} rc */
export async function put(rc) {
  const { env, now, request } = rc;
  const v = await requireVideo(rc);
  const { name, rule } = requireName(rc);
  if (baseType(request.headers.get('Content-Type')) !== rule.type) {
    throw new ApiError('E_UNSUPPORTED_TYPE', `Send ${name} as ${rule.type}.`);
  }
  const bytes = await readBody(request, rule.max);
  /** @type {Record<string, number>} */
  const flags = {};
  if (rule.kind === 'webp') {
    if (!isWebp(bytes)) throw new BadRequest(`${name} is not a WebP image.`);
  } else {
    const text = decodeUtf8(bytes);
    if (text === null) throw new BadRequest(`${name} is not UTF-8 text.`);
    if (rule.kind === 'vtt' && !/^﻿?WEBVTT(?:[ \t\r\n]|$)/.test(text)) {
      throw new BadRequest('captions.vtt must start with WEBVTT.');
    }
    if (rule.kind === 'transcript') checkTranscript(text);
    if (rule.kind === 'pattern') flags.step_count = checkPattern(text).stepCount;
  }
  if (rule.flag) flags[rule.flag] = 1;

  const old = /** @type {{ bytes: number }|null} */ (
    await env.DB.prepare('SELECT bytes FROM files WHERE video_id = ? AND name = ?').bind(v.id, name).first()
  );
  const oldBytes = old ? old.bytes : 0;
  // Reserve first (one conditional INSERT), then write, then turn the reservation into the row.
  const delta = bytes.length - oldBytes;
  const reservation = await reserveStorage(env.DB, {
    videoId: v.id, totalDelta: delta, videoDelta: delta, countMedia: true, caps: caps(env), now,
  });
  if (!reservation) throw new ApiError('E_STORAGE_FULL');

  try {
    await env.BUCKET.put(fileKey(v.id, name), bytes, { httpMetadata: { contentType: rule.type } });
    // Flag columns come from the fixed FILE_RULES table, never from the request.
    const sets = Object.keys(flags).map((k) => `${k} = ?`);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO files (video_id, name, bytes) VALUES (?, ?, ?)
         ON CONFLICT (video_id, name) DO UPDATE SET bytes = excluded.bytes`,
      ).bind(v.id, name, bytes.length),
      env.DB.prepare(
        `UPDATE videos SET files_bytes = files_bytes - ? + ?, ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?`,
      ).bind(oldBytes, bytes.length, ...Object.values(flags), now, v.id),
      releaseStorage(env.DB, reservation),
    ]);
  } catch (e) {
    await releaseStorage(env.DB, reservation).run().catch(() => {});
    throw e;
  }
  await refreshStatus(env.DB, v.id, now);
  return json({ name, bytes: bytes.length });
}

/** DELETE /api/videos/{id}/files/{name}. @param {RouteContext} rc */
export async function remove(rc) {
  const { env, now } = rc;
  const v = await requireVideo(rc);
  const { name, rule } = requireName(rc);
  const old = /** @type {{ bytes: number }|null} */ (
    await env.DB.prepare('SELECT bytes FROM files WHERE video_id = ? AND name = ?').bind(v.id, name).first()
  );
  if (!old) throw new ApiError('E_NOT_FOUND');
  await env.BUCKET.delete(fileKey(v.id, name));
  const sets = ['files_bytes = files_bytes - ?', 'updated_at = ?'];
  if (rule.flag) sets.push(`${rule.flag} = 0`);
  if (rule.kind === 'pattern') sets.push('step_count = 0');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM files WHERE video_id = ? AND name = ?').bind(v.id, name),
    env.DB.prepare(`UPDATE videos SET ${sets.join(', ')} WHERE id = ?`).bind(old.bytes, now, v.id),
  ]);
  await refreshStatus(env.DB, v.id, now);
  return new Response(null, { status: 204 });
}
