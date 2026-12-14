// @ts-check
/** GET /v/{slug}/{file}: poster, captions, transcript, pattern files, step screenshots (10.7). */
import { fileKey } from '../storage.js';
import { fileRule } from '../validate.js';
import { gate } from './viewer-gate.js';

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
