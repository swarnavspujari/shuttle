// @ts-check
/**
 * Hand-written router: `match(method, path) → { handler, params, name } | { methodNotAllowed } | null`.
 * Path params match one segment (`:id`) or the rest of the path (`*name`). Params are not
 * validated here; handlers check them by regex before any lookup.
 */
import * as videos from './handlers/api-videos.js';
import * as settings from './handlers/api-settings.js';
import * as files from './handlers/api-files.js';
import * as uploads from './handlers/api-uploads.js';
import * as segments from './handlers/api-segments.js';
import * as viewer from './handlers/viewer-page.js';
import * as unlock from './handlers/viewer-unlock.js';
import * as media from './handlers/viewer-media.js';
import * as vfiles from './handlers/viewer-files.js';
import * as views from './handlers/viewer-view.js';
import * as assets from './handlers/assets.js';

/** @typedef {(rc: import('./types.js').RouteContext) => Promise<Response>} Handler */

/** @type {{ method: string, pattern: string, handler: Handler, name: string }[]} */
export const ROUTES = [
  { method: 'GET', pattern: '/api/health', handler: videos.health, name: 'health' },
  { method: 'GET', pattern: '/api/me', handler: videos.me, name: 'me' },
  { method: 'GET', pattern: '/api/settings', handler: settings.get, name: 'settings-get' },
  { method: 'PATCH', pattern: '/api/settings', handler: settings.patch, name: 'settings-patch' },
  { method: 'GET', pattern: '/api/settings/preview', handler: settings.preview, name: 'settings-preview' },
  { method: 'POST', pattern: '/api/videos', handler: videos.create, name: 'video-create' },
  { method: 'GET', pattern: '/api/videos', handler: videos.list, name: 'video-list' },
  { method: 'GET', pattern: '/api/videos/:id', handler: videos.get, name: 'video-get' },
  { method: 'PATCH', pattern: '/api/videos/:id', handler: videos.patch, name: 'video-patch' },
  { method: 'DELETE', pattern: '/api/videos/:id', handler: videos.remove, name: 'video-delete' },
  { method: 'POST', pattern: '/api/videos/:id/revoke', handler: videos.revoke, name: 'video-revoke' },
  { method: 'POST', pattern: '/api/videos/:id/link', handler: videos.newLink, name: 'video-link' },
  { method: 'PUT', pattern: '/api/videos/:id/files/*name', handler: files.put, name: 'file-put' },
  { method: 'DELETE', pattern: '/api/videos/:id/files/*name', handler: files.remove, name: 'file-delete' },
  { method: 'POST', pattern: '/api/videos/:id/uploads', handler: uploads.start, name: 'upload-start' },
  { method: 'PUT', pattern: '/api/videos/:id/uploads/:uploadId/parts/:n', handler: uploads.putPart, name: 'upload-part' },
  { method: 'GET', pattern: '/api/videos/:id/uploads/:uploadId', handler: uploads.get, name: 'upload-get' },
  { method: 'POST', pattern: '/api/videos/:id/uploads/:uploadId/complete', handler: uploads.complete, name: 'upload-complete' },
  { method: 'DELETE', pattern: '/api/videos/:id/uploads/:uploadId', handler: uploads.abort, name: 'upload-abort' },
  { method: 'POST', pattern: '/api/videos/:id/segments/:n', handler: segments.post, name: 'segment-post' },
  { method: 'GET', pattern: '/api/videos/:id/segments', handler: segments.list, name: 'segment-list' },
  { method: 'DELETE', pattern: '/api/videos/:id/segments', handler: segments.remove, name: 'segment-delete' },
  { method: 'GET', pattern: '/v/:slug', handler: viewer.page, name: 'viewer' },
  { method: 'POST', pattern: '/v/:slug/unlock', handler: unlock.unlock, name: 'unlock' },
  { method: 'GET', pattern: '/v/:slug/media', handler: media.media, name: 'media' },
  { method: 'GET', pattern: '/v/:slug/download', handler: media.download, name: 'download' },
  { method: 'POST', pattern: '/v/:slug/view', handler: views.view, name: 'view' },
  { method: 'GET', pattern: '/v/:slug/chapters.vtt', handler: vfiles.chapters, name: 'chapters' },
  { method: 'GET', pattern: '/v/:slug/*name', handler: vfiles.file, name: 'viewer-file' },
  { method: 'GET', pattern: '/assets/:version/*file', handler: assets.asset, name: 'asset' },
  { method: 'GET', pattern: '/robots.txt', handler: assets.robots, name: 'robots' },
];

/**
 * @param {string} pattern
 * @param {string[]} parts path segments
 * @returns {Record<string, string>|null}
 */
function matchPattern(pattern, parts) {
  const pp = pattern.split('/').slice(1);
  /** @type {Record<string, string>} */
  const params = {};
  for (let i = 0; i < pp.length; i++) {
    const seg = pp[i];
    if (seg.startsWith('*')) {
      const rest = parts.slice(i);
      if (rest.length === 0 || rest.some((s) => s === '')) return null;
      params[seg.slice(1)] = rest.join('/');
      return params;
    }
    if (i >= parts.length) return null;
    if (seg.startsWith(':')) {
      if (parts[i] === '') return null;
      params[seg.slice(1)] = parts[i];
    } else if (seg !== parts[i]) {
      return null;
    }
  }
  return pp.length === parts.length ? params : null;
}

/**
 * @param {string} method
 * @param {string} path URL pathname (still percent-encoded)
 * @returns {{ handler: Handler, params: Record<string, string>, name: string } | { methodNotAllowed: true, name: string } | null}
 */
export function match(method, path) {
  // `%2F` stays encoded inside one segment: the extension sends `steps%2Fstep-01.webp`
  // (encodeURIComponent on names, contracts 16.7); handlers decode and allowlist names.
  if (!path.startsWith('/') || path.includes('//')) return null;
  const parts = path.split('/').slice(1);
  let sawPath = false;
  let name = '';
  for (const r of ROUTES) {
    const params = matchPattern(r.pattern, parts);
    if (!params) continue;
    if (r.method === method) return { handler: r.handler, params, name: r.name };
    sawPath = true;
    name = name || r.name;
  }
  return sawPath ? { methodNotAllowed: true, name } : null;
}
