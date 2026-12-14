// @ts-check
/**
 * GET /assets/{version}/{file} from the static assets binding, and /robots.txt (10.7).
 * `version` is the content hash in src/viewer/asset-version.js; any other version (including the
 * old fixed `v1`) is a 404, because the files are cached for a year as immutable.
 */
import { ASSET_VERSION } from '../viewer/asset-version.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

export const ASSET_RE = /^(viewer\.js|player\.js|viewer\.css|tokens\.css|base\.css|shuttle\.css|icons\/[a-z0-9-]+\.svg)$/;

const TYPES = /** @type {Record<string, string>} */ ({
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
});

/** @param {RouteContext} rc */
export async function asset(rc) {
  const file = rc.params.file;
  if (rc.params.version !== ASSET_VERSION || !ASSET_RE.test(file) || !rc.env.ASSETS) {
    return new Response(null, { status: 404 });
  }
  // Only the allowlisted path is ever asked for; nothing from the request but the file name.
  // The files sit in public/assets/v1 on disk whatever the version in the address.
  const res = await rc.env.ASSETS.fetch(new Request(new URL(`/assets/v1/${file}`, rc.url.origin)));
  if (res.status !== 200) return new Response(null, { status: 404 });
  const ext = /** @type {string} */ (file.split('.').pop());
  return new Response(res.body, { status: 200, headers: { 'Content-Type': TYPES[ext] } });
}

/** @param {RouteContext} _rc */
export async function robots(_rc) {
  return new Response('User-agent: *\nDisallow: /\n', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
