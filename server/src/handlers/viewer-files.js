// @ts-check
/** GET /v/{slug}/{file}: poster, captions, transcript, pattern files, step screenshots (10.7). */
import { fileKey } from '../storage.js';
import { fileRule } from '../validate.js';
import { chaptersFrom, chaptersVtt } from '../viewer/chapters.js';
import { stepsFromPattern } from '../viewer/page.js';
import { gate, isMediaRemoved } from './viewer-gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/** @param {RouteContext} rc */
export async function file(rc) {
  let name;
  try {
    name = decodeURIComponent(rc.params.name);
  } catch {
    name = '';
  }
  const rule = fileRule(name);
  const g = await gate(rc, false);
  if (!g.ok) return g.response;
  if (!rule) return new Response(null, { status: 404 });
  const obj = await rc.env.BUCKET.get(fileKey(g.video.id, name));
  if (!obj) return new Response(null, { status: 404 });
  const text = rule.type.startsWith('text/') || rule.type === 'application/json';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': text ? `${rule.type}; charset=utf-8` : rule.type,
      'Content-Length': String(obj.size),
      'Content-Disposition': 'inline',
    },
  });
}

/**
 * GET /v/{slug}/chapters.vtt: the chapters of a video link, made from pattern.json on request
 * (nothing is stored). 404 when the link has no video, the video was removed, or no section has a
 * time. Same gate and headers as the other text files.
 * @param {RouteContext} rc
 */
export async function chapters(rc) {
  const g = await gate(rc, false);
  if (!g.ok) return g.response;
  const v = g.video;
  if (v.kind !== 'video' || isMediaRemoved(v)) return new Response(null, { status: 404 });
  const obj = await rc.env.BUCKET.get(fileKey(v.id, 'pattern.json'));
  if (!obj) return new Response(null, { status: 404 });
  let pattern;
  try {
    pattern = JSON.parse(await obj.text());
  } catch {
    return new Response(null, { status: 404 });
  }
  const list = chaptersFrom(stepsFromPattern(pattern), v.duration_ms);
  if (list.length === 0) return new Response(null, { status: 404 });
  const body = chaptersVtt(list);
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/vtt; charset=utf-8',
      'Content-Length': String(new TextEncoder().encode(body).length),
      'Content-Disposition': 'inline',
    },
  });
}
