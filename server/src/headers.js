// @ts-check
/** Security headers for every response (contracts 14.2). */

export const VIEWER_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; " +
  "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; " +
  "manifest-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";
export const FILE_CSP = "default-src 'none'; sandbox";

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=()';

/**
 * Response classes:
 * - `api`: /api/* JSON
 * - `html`: viewer and state pages, unlock responses
 * - `media`: video bytes and images from a video
 * - `text-file`: md, json, vtt files of a video
 * - `asset`: /assets/{version}/* static files
 * - `plain`: robots.txt, bare 4xx/5xx for sub-resources
 * @typedef {'api'|'html'|'media'|'text-file'|'asset'|'plain'} ResponseClass
 */

/**
 * Returns a new Response with the security headers applied. Never adds Access-Control-*.
 * @param {Response} response
 * @param {ResponseClass} kind
 * @param {URL} url the request URL
 */
export function withSecurityHeaders(response, kind, url) {
  const r = new Response(response.body, response);
  const h = r.headers;
  for (const name of [...h.keys()]) {
    if (name.toLowerCase().startsWith('access-control-')) h.delete(name);
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!local) h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  h.set('Permissions-Policy', PERMISSIONS_POLICY);
  h.set('X-Robots-Tag', 'noindex, nofollow');
  if (url.pathname.startsWith('/v/')) h.set('Vary', 'Cookie');

  switch (kind) {
    case 'api':
      h.set('Cache-Control', 'no-store');
      h.set('Content-Security-Policy', API_CSP);
      break;
    case 'html':
      h.set('Cache-Control', 'no-store');
      h.set('Content-Security-Policy', VIEWER_CSP);
      break;
    case 'media':
      h.set('Cache-Control', 'private, no-store');
      h.set('Content-Security-Policy', API_CSP);
      break;
    case 'text-file':
      h.set('Cache-Control', 'private, no-store');
      h.set('Content-Security-Policy', FILE_CSP);
      break;
    case 'asset':
      if (r.status === 200) h.set('Cache-Control', 'public, max-age=31536000, immutable');
      else h.set('Cache-Control', 'no-store');
      h.set('Content-Security-Policy', API_CSP);
      break;
    default:
      h.set('Cache-Control', 'no-store');
      h.set('Content-Security-Policy', API_CSP);
  }
  return r;
}
