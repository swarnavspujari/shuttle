// @ts-check
/** GET /v/{slug}/media (Range) and /v/{slug}/download (contracts 10.7). */
import { parseRange } from '../range.js';
import { gate } from './viewer-gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/** @param {RouteContext} rc */
export async function media(rc) {
  const g = await gate(rc, false);
  if (!g.ok) return g.response;
  const v = g.video;
  // Removed by the retention rule (contracts 10.8): the Pattern, pictures and transcript stay, the video does not.
  if (v.media_removed_at || !v.media_key || v.media_bytes <= 0) return new Response(null, { status: 404 });
  const size = v.media_bytes;
  const range = parseRange(rc.request.headers.get('Range'), size);
  if (range.kind === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } });
  }
  const obj =
    range.kind === 'range'
      ? await rc.env.BUCKET.get(v.media_key, { range: { offset: range.offset, length: range.length } })
      : await rc.env.BUCKET.get(v.media_key);
  if (!obj) return new Response(null, { status: 404 });
  /** @type {Record<string, string>} */
  const headers = {
    'Content-Type': v.media_type || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'inline',
  };
  if (range.kind === 'range') {
    headers['Content-Range'] = `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`;
    headers['Content-Length'] = String(range.length);
    return new Response(obj.body, { status: 206, headers });
  }
  headers['Content-Length'] = String(size);
  return new Response(obj.body, { status: 200, headers });
}

/**
 * ASCII-only file name: letters, digits, space, `-_.,()` kept; everything else (quotes, `;`,
 * `\`, `/`, CR, LF, non-ASCII) becomes `_` or is dropped. Never empty.
 * @param {string} title
 */
export function asciiFileName(title) {
  const s = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 \-_.,()]/g, '_')
    .replace(/_+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 100);
  return s || 'video';
}

/**
 * RFC 5987 `filename*` value (attr-char only).
 * @param {string} s
 */
export function rfc5987(s) {
  return encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * @param {string} title
 * @param {string} ext
 */
export function contentDisposition(title, ext) {
  const clean = title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || 'video';
  return `attachment; filename="${asciiFileName(clean)}.${ext}"; filename*=UTF-8''${rfc5987(clean)}.${ext}`;
}

/** @param {RouteContext} rc */
export async function download(rc) {
  const g = await gate(rc, false);
  if (!g.ok) return g.response;
  const v = g.video;
  if (v.allow_download !== 1 || v.media_removed_at || !v.media_key) return new Response(null, { status: 404 });
  const obj = await rc.env.BUCKET.get(v.media_key);
  if (!obj) return new Response(null, { status: 404 });
  const ext = v.media_type === 'video/webm' ? 'webm' : 'mp4';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': v.media_type || 'application/octet-stream',
      'Content-Length': String(obj.size),
      'Content-Disposition': contentDisposition(v.title, ext),
    },
  });
}
