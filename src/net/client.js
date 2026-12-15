// @ts-check
import { retryDelay } from '../lib/backoff.js';
import { nextUtcMidnight } from '../lib/time.js';
import { normalizeServerOrigin } from '../lib/urls.js';
import { serverApiState } from '../lib/server-version.js';
import { ERR } from '../shared/protocol.js';
import { netError } from './errors.js';
import {
  BadShape,
  parseCreated,
  parseFileResult,
  parseHealth,
  parseMe,
  parsePartResult,
  parsePreview,
  parseSegmentList,
  parseSettings,
  parseUploadInfo,
  parseUploadStart,
  parseVideoInfo,
  parseVideoList,
} from './validate.js';

/**
 * The client of "your server" (contracts 16.7 and 10). This folder holds the only network code of
 * the extension. Rules every request follows:
 * - the address is the configured origin plus a fixed path; ids and names are percent-encoded; any
 *   other origin is refused before `fetch` is called;
 * - the owner key travels only in the `Authorization: Bearer` header of requests to that origin;
 *   never in a URL, a body or a log;
 * - `credentials: 'omit'`, `cache: 'no-store'`, `redirect: 'error'`, `referrerPolicy:
 *   'no-referrer'`: a redirect is never followed, so the key cannot be sent anywhere else;
 * - every request has a timeout and a size limit on the reply, and every reply is checked against
 *   the documented shape (`validate.js`); anything else is `E_SERVER_NOT_SHUTTLE`;
 * - calls that are safe to repeat are retried up to twice with `retryDelay`; the others are not.
 *
 * @typedef {import('../shared/types.js').VideoInfo} VideoInfo
 * @typedef {import('../shared/types.js').VideoPatch} VideoPatch
 * @typedef {import('../shared/types.js').Usage} Usage
 * @typedef {import('../shared/types.js').TranscriptSegment} TranscriptSegment
 * @typedef {import('./validate.js').Health} Health
 * @typedef {import('./validate.js').Me} Me
 * @typedef {import('./validate.js').UploadInfo} UploadInfo
 * @typedef {import('../shared/types.js').RetentionDays} RetentionDays
 * @typedef {import('../shared/types.js').RetentionSettings} RetentionSettings
 * @typedef {import('../shared/types.js').RetentionPreview} RetentionPreview
 * @typedef {{ password: string|null, expiresAt: string|null, allowDownload: boolean }} LinkSettings
 * @typedef {{ id: string, title: string, kind: 'video'|'steps', media: { mimeType: 'video/mp4'|'video/webm' }|null,
 *   link: { password: import('../lib/password.js').LinkKey|null, expiresAt: string|null, allowDownload: boolean } }} CreateVideoBody
 * @typedef {{ durationMs: number, width: number, height: number, bytes: number, final: boolean,
 *   parts: { partNumber: number, etag: string }[] }} CompleteBody
 *
 * @typedef {Object} Api
 * @property {string} origin The normalized server origin this client talks to; a server link is
 *   only used when it is on this origin.
 * @property {() => Promise<Health>} health
 * @property {() => Promise<Me>} me
 * @property {(body: CreateVideoBody) => Promise<{ video: VideoInfo, upload: { uploadId: string, partSize: number }|null }>} createVideo
 *   A 409 for an id that exists answers with that video and `upload: null`.
 * @property {(cursor?: string|null) => Promise<{ videos: VideoInfo[], nextCursor: string|null }>} listVideos
 * @property {(id: string) => Promise<VideoInfo>} getVideo
 * @property {(id: string, patch: VideoPatch) => Promise<VideoInfo>} updateVideo
 * @property {() => Promise<RetentionSettings|null>} getSettings The "remove videos after" rule; null
 *   when the server does not have it (a 0.2 server answers 404), so the page hides the setting.
 * @property {(days: RetentionDays) => Promise<RetentionSettings>} setRemoveMediaAfterDays
 * @property {(days: 30|90|365) => Promise<RetentionPreview>} previewRemoval What that rule would
 *   remove now; changes nothing.
 * @property {(id: string) => Promise<VideoInfo>} revoke
 * @property {(id: string) => Promise<VideoInfo>} newLink
 * @property {(id: string) => Promise<void>} deleteVideo A 404 counts as done.
 * @property {(id: string, o: { mimeType: 'video/mp4'|'video/webm', hidePrevious: boolean }) => Promise<{ uploadId: string, partSize: number }>} startUpload
 * @property {(id: string, uploadId: string, n: number, blob: Blob, o?: { signal?: AbortSignal }) => Promise<{ partNumber: number, etag: string }>} putPart
 * @property {(id: string, uploadId: string) => Promise<UploadInfo>} getUpload
 * @property {(id: string, uploadId: string, body: CompleteBody) => Promise<VideoInfo>} completeUpload
 * @property {(id: string, uploadId: string) => Promise<void>} abortUpload
 * @property {(id: string, name: string, blob: Blob, type: string) => Promise<{ name: string, bytes: number }>} putFile
 * @property {(id: string, name: string) => Promise<void>} deleteFile
 * @property {(id: string, n: number, blob: Blob, o: { startMs: number, durationMs: number, signal?: AbortSignal }) => Promise<TranscriptSegment>} postSegment
 * @property {(id: string) => Promise<TranscriptSegment[]>} listSegments
 * @property {(id: string, ranges: { startMs: number, endMs: number }[]) => Promise<void>} deleteSegments
 */

const KB = 1024;
const MAX_JSON_BYTES = 1024 * KB;
const MAX_LIST_BYTES = 4096 * KB;
const MAX_SEGMENTS_BYTES = 16 * 1024 * KB;
const MAX_ERROR_BYTES = 64 * KB;
const PART_TIMEOUT_MS = 120_000;
const SEGMENT_TIMEOUT_MS = 60_000;
const FILE_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
/** A 429 is waited out inside the call only when the server asks for this little or less. */
const MAX_INLINE_WAIT_MS = 5000;
const OWNER_KEY = /^shk_[A-Za-z0-9_-]{43}$/;
const FILE_NAME = /^(?:poster\.webp|captions\.vtt|transcript\.json|pattern\.json|pattern\.md|ai\.md|steps\/step-\d{2,3}\.webp)$/;
/** Content type each derived file must be sent as (contracts 10.4). */
const FILE_TYPES = Object.freeze({
  'poster.webp': 'image/webp',
  'captions.vtt': 'text/vtt',
  'transcript.json': 'application/json',
  'pattern.json': 'application/json',
  'pattern.md': 'text/markdown',
  'ai.md': 'text/markdown',
});
const PATCH_KEYS = Object.freeze(['title', 'password', 'expiresAt', 'allowDownload', 'keepMedia']);

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      done();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      done();
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @param {unknown} e
 * @returns {boolean} True when a rejected `fetch` was a refused redirect.
 */
function looksLikeRedirect(e) {
  const text = `${e instanceof Error ? e.message : ''} ${e instanceof Error && e.cause instanceof Error ? e.cause.message : ''}`;
  return /redirect/i.test(text);
}

/**
 * Reads a reply body as text, refusing more than `maxBytes`.
 * @param {Response} res
 * @param {number} maxBytes
 * @returns {Promise<string>}
 * @throws {import('./errors.js').NetError} `E_SERVER_NOT_SHUTTLE` when the reply is larger.
 */
async function readText(res, maxBytes) {
  const tooBig = () => netError(ERR.E_SERVER_NOT_SHUTTLE, "That address sent back more than a Shuttle server would.", { status: res.status });
  const declared = Number(res.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooBig();
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).length > maxBytes) throw tooBig();
    return text;
  }
  const reader = res.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder('utf-8').decode(all);
}

/**
 * @param {string} text
 * @returns {any} The parsed JSON, or undefined when it is not JSON.
 */
function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * @typedef {Object} Spec
 * @property {string} method
 * @property {string} path Fixed path with encoded ids, starting with /api/.
 * @property {boolean} [auth] Default true.
 * @property {BodyInit|null} [body]
 * @property {string} [contentType]
 * @property {number} [timeoutMs]
 * @property {AbortSignal} [signal]
 * @property {boolean} [retry] Safe to repeat (default false).
 * @property {number} [maxBytes]
 * @property {number[]} [accept] Statuses that are answers, not errors (default 200, 201, 204).
 */

/**
 * @param {{ origin: string, ownerKey: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *   now?: () => number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   random?: () => number, maxRetries?: number }} options
 * @returns {Api}
 */
export function createApi({ origin, ownerKey, fetchImpl, timeoutMs = 10_000, now = Date.now, sleep = defaultSleep, random = Math.random, maxRetries = MAX_RETRIES }) {
  const normalized = normalizeServerOrigin(origin);
  if (!normalized.ok) {
    throw netError(
      normalized.reason === 'not-https' ? ERR.E_SERVER_REJECTED : ERR.E_SERVER_NOT_SHUTTLE,
      normalized.reason === 'not-https' ? 'Use a secure address (https).' : "That address isn't a Shuttle server.",
    );
  }
  const base = normalized.origin;
  /** @type {typeof fetch} */
  const doFetch = fetchImpl ?? ((input, init) => fetch(input, init));

  /**
   * One attempt.
   * @param {Spec} spec
   * @returns {Promise<{ status: number, json: any, headers: Headers }>}
   */
  async function once(spec) {
    const url = `${base}${spec.path}`;
    if (!spec.path.startsWith('/api/') || new URL(url).origin !== base) {
      throw netError(ERR.E_SERVER_REJECTED, 'Shuttle only talks to your own server.');
    }
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/json' };
    if (spec.auth !== false) {
      if (!OWNER_KEY.test(ownerKey)) throw netError(ERR.E_SERVER_AUTH, "Your server didn't accept the owner key.");
      headers['Authorization'] = `Bearer ${ownerKey}`;
    }
    if (spec.contentType) headers['Content-Type'] = spec.contentType;

    const external = spec.signal;
    if (external?.aborted) throw new DOMException('Aborted', 'AbortError');
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, spec.timeoutMs ?? timeoutMs);
    const onAbort = () => controller.abort();
    external?.addEventListener('abort', onAbort, { once: true });
    try {
      /** @type {Response} */
      let res;
      try {
        res = await doFetch(url, {
          method: spec.method,
          headers,
          body: spec.body ?? null,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
      } catch (e) {
        throw failure(e, external, timedOut);
      }
      let text;
      try {
        const accepted = (spec.accept ?? [200, 201, 204]).includes(res.status);
        text = res.status === 204 ? '' : await readText(res, accepted ? (spec.maxBytes ?? MAX_JSON_BYTES) : MAX_ERROR_BYTES);
      } catch (e) {
        if (e instanceof Error && e.name === 'ShuttleError') throw e;
        throw failure(e, external, timedOut);
      }
      return interpret(spec, res, text);
    } finally {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * @param {unknown} e A rejected fetch or body read.
   * @param {AbortSignal|undefined} external
   * @param {boolean} timedOut
   * @returns {Error}
   */
  function failure(e, external, timedOut) {
    if (external?.aborted) return new DOMException('Aborted', 'AbortError');
    if (timedOut) return netError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server: it took too long to answer.");
    if (looksLikeRedirect(e)) return netError(ERR.E_SERVER_NOT_SHUTTLE, "That address sent Shuttle somewhere else, so Shuttle stopped.");
    return netError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server.");
  }

  /**
   * @param {Spec} spec
   * @param {Response} res
   * @param {string} text
   * @returns {{ status: number, json: any, headers: Headers }}
   */
  function interpret(spec, res, text) {
    const status = res.status;
    const json = text === '' ? undefined : tryJson(text);
    if ((spec.accept ?? [200, 201, 204]).includes(status)) {
      if (status !== 204 && status !== 404 && json === undefined) {
        throw netError(ERR.E_SERVER_NOT_SHUTTLE, "That address isn't a Shuttle server.", { status });
      }
      return { status, json, headers: res.headers };
    }
    const serverCode = typeof json?.error?.code === 'string' ? String(json.error.code).slice(0, 40) : undefined;
    const extra = { status, ...(serverCode ? { serverCode } : {}) };
    if (status >= 300 && status < 400) {
      throw netError(ERR.E_SERVER_NOT_SHUTTLE, 'That address sent Shuttle somewhere else, so Shuttle stopped.', extra);
    }
    if (status === 401 || status === 403) throw netError(ERR.E_SERVER_AUTH, "Your server didn't accept the owner key.", extra);
    if (status === 404 && spec.path === '/api/health') {
      throw netError(ERR.E_SERVER_VERSION, 'Your server needs an update to work with this version of Shuttle.', extra);
    }
    if (status === 429) {
      const seconds = retryAfterSeconds(res.headers, json);
      if (serverCode === 'E_AI_LIMIT') {
        return failWith(netError(ERR.E_AI_LIMIT, "Your server reached today's free transcript limit.", { ...extra, retryAt: retryAtOf(json, now()) }));
      }
      return failWith(netError(ERR.E_SERVER_RATE_LIMITED, 'Your server is busy. Try again in a moment.', { ...extra, retryAt: now() + seconds * 1000 }));
    }
    if (status === 507) throw netError(ERR.E_SERVER_FULL, 'Your server is full.', extra);
    if (status === 502 && serverCode === 'E_AI_FAILED') throw netError(ERR.E_AI_FAILED, "The transcript couldn't be written.", extra);
    if (status >= 500) throw netError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server.", extra);
    if (status === 409) throw netError(ERR.E_SERVER_CONFLICT, 'Your server has a newer state of this video.', extra);
    throw netError(ERR.E_SERVER_REJECTED, 'Your server refused the request.', extra);
  }

  /** @param {Error} e @returns {never} */
  function failWith(e) {
    throw e;
  }

  /**
   * Runs a request; repeats it when it is safe and the failure may pass.
   * @param {Spec} spec
   * @returns {Promise<{ status: number, json: any, headers: Headers }>}
   */
  async function request(spec) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(spec);
      } catch (e) {
        if (!spec.retry || attempt >= maxRetries) throw e;
        const err = /** @type {import('./errors.js').NetError} */ (e);
        let wait;
        if (err.code === ERR.E_SERVER_UNREACHABLE) {
          wait = retryDelay(attempt, random());
        } else if (err.code === ERR.E_SERVER_RATE_LIMITED && err.retryAt !== undefined && err.retryAt - now() <= MAX_INLINE_WAIT_MS) {
          wait = Math.max(err.retryAt - now(), retryDelay(0, random()) / 2);
        } else {
          throw e;
        }
        await sleep(wait, spec.signal);
      }
    }
  }

  /**
   * @template T
   * @param {(v: unknown) => T} parse
   * @param {unknown} json
   * @param {number} status
   * @returns {T}
   */
  function shaped(parse, json, status) {
    try {
      return parse(json);
    } catch (e) {
      if (e instanceof BadShape) throw netError(ERR.E_SERVER_NOT_SHUTTLE, "That address isn't a Shuttle server.", { status });
      throw e;
    }
  }

  /** The parsers that read a video link only accept one on this server's own origin. */
  const parseVideo = (/** @type {unknown} */ v) => parseVideoInfo(v, base);
  const parseVideos = (/** @type {unknown} */ v) => parseVideoList(v, base);
  const parseCreatedHere = (/** @type {unknown} */ v) => parseCreated(v, base);

  /** @param {string} s @returns {string} */
  const enc = encodeURIComponent;
  /** @param {string} id @returns {string} */
  const video = (id) => `/api/videos/${enc(id)}`;
  /** @param {unknown} body @returns {Pick<Spec, 'body' | 'contentType'>} */
  const json = (body) => ({ body: JSON.stringify(body), contentType: 'application/json; charset=utf-8' });

  /**
   * Throws when the server's API is one this extension cannot use: an older server needs an
   * update (`E_SERVER_VERSION`); a newer one needs this extension updated (`E_EXTENSION_OLD`).
   * @param {unknown} apiVersion
   * @param {number} status
   */
  const versionCheck = (apiVersion, status) => {
    const state = serverApiState(apiVersion);
    if (state === 'older') throw netError(ERR.E_SERVER_VERSION, 'Your server needs an update to work with this version of Shuttle.', { status });
    if (state === 'newer') throw netError(ERR.E_EXTENSION_OLD, 'Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links.', { status });
  };

  /** @type {Api} */
  const api = {
    origin: base,
    async health() {
      const r = await request({ method: 'GET', path: '/api/health', auth: false, retry: true });
      let health;
      try {
        health = parseHealth(r.json);
      } catch (e) {
        if (e instanceof BadShape) {
          // A Shuttle server that is too old to say its API version is a version problem.
          if (r.json?.name === 'shuttle') throw netError(ERR.E_SERVER_VERSION, 'Your server needs an update to work with this version of Shuttle.', { status: r.status });
          throw netError(ERR.E_SERVER_NOT_SHUTTLE, "That address isn't a Shuttle server.", { status: r.status });
        }
        throw e;
      }
      versionCheck(health.apiVersion, r.status);
      return health;
    },

    async me() {
      const r = await request({ method: 'GET', path: '/api/me', retry: true });
      if (r.json?.apiVersion !== undefined) versionCheck(r.json.apiVersion, r.status);
      return shaped(parseMe, r.json, r.status);
    },

    async createVideo(body) {
      const r = await request({ method: 'POST', path: '/api/videos', ...json(body), retry: true, accept: [200, 201, 409] });
      if (r.status === 409) {
        const existing = r.json?.video;
        if (existing === undefined) throw netError(ERR.E_SERVER_CONFLICT, 'Your server has a newer state of this video.', { status: 409 });
        return { video: shaped(parseVideo, existing, 409), upload: null };
      }
      return shaped(parseCreatedHere, r.json, r.status);
    },

    async listVideos(cursor) {
      const query = cursor ? `?cursor=${enc(cursor)}` : '';
      const r = await request({ method: 'GET', path: `/api/videos${query}`, retry: true, maxBytes: MAX_LIST_BYTES });
      return shaped(parseVideos, r.json, r.status);
    },

    async getVideo(id) {
      const r = await request({ method: 'GET', path: video(id), retry: true });
      return shaped(parseVideo, r.json, r.status);
    },

    async updateVideo(id, patch) {
      const keys = Object.keys(patch);
      if (keys.length === 0 || !keys.every((k) => PATCH_KEYS.includes(k))) {
        throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server to change something it cannot.');
      }
      const r = await request({ method: 'PATCH', path: video(id), ...json(patch), retry: true });
      return shaped(parseVideo, r.json, r.status);
    },

    async getSettings() {
      const r = await request({ method: 'GET', path: '/api/settings', retry: true, accept: [200, 404] });
      if (r.status === 404) return null;
      return shaped(parseSettings, r.json, r.status);
    },

    async setRemoveMediaAfterDays(days) {
      if (days !== null && days !== 30 && days !== 90 && days !== 365) {
        throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server for a setting it does not have.');
      }
      const r = await request({ method: 'PATCH', path: '/api/settings', ...json({ removeMediaAfterDays: days }), retry: true });
      return shaped(parseSettings, r.json, r.status);
    },

    async previewRemoval(days) {
      if (days !== 30 && days !== 90 && days !== 365) {
        throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server for a setting it does not have.');
      }
      const r = await request({ method: 'GET', path: `/api/settings/preview?days=${days}`, retry: true });
      return shaped(parsePreview, r.json, r.status);
    },

    async revoke(id) {
      const r = await request({ method: 'POST', path: `${video(id)}/revoke`, retry: true });
      return shaped(parseVideo, r.json, r.status);
    },

    async newLink(id) {
      const r = await request({ method: 'POST', path: `${video(id)}/link` });
      return shaped(parseVideo, r.json, r.status);
    },

    async deleteVideo(id) {
      await request({ method: 'DELETE', path: video(id), retry: true, accept: [204, 404] });
    },

    async startUpload(id, { mimeType, hidePrevious }) {
      const r = await request({ method: 'POST', path: `${video(id)}/uploads`, ...json({ mimeType, hidePrevious }) });
      return shaped(parseUploadStart, r.json, r.status);
    },

    async putPart(id, uploadId, n, blob, { signal } = {}) {
      if (!Number.isInteger(n) || n < 1 || n > 10_000) throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked for a part number that does not exist.');
      /** @type {Spec} */
      const spec = {
        method: 'PUT',
        path: `${video(id)}/uploads/${enc(uploadId)}/parts/${n}`,
        body: blob,
        contentType: 'application/octet-stream',
        timeoutMs: PART_TIMEOUT_MS,
        retry: true,
      };
      if (signal) spec.signal = signal;
      const r = await request(spec);
      const part = shaped(parsePartResult, r.json, r.status);
      if (part.partNumber !== n) throw netError(ERR.E_SERVER_NOT_SHUTTLE, "That address isn't a Shuttle server.", { status: r.status });
      return part;
    },

    async getUpload(id, uploadId) {
      const r = await request({ method: 'GET', path: `${video(id)}/uploads/${enc(uploadId)}`, retry: true });
      return shaped(parseUploadInfo, r.json, r.status);
    },

    async completeUpload(id, uploadId, body) {
      const r = await request({ method: 'POST', path: `${video(id)}/uploads/${enc(uploadId)}/complete`, ...json(body) });
      return shaped(parseVideo, r.json, r.status);
    },

    async abortUpload(id, uploadId) {
      await request({ method: 'DELETE', path: `${video(id)}/uploads/${enc(uploadId)}`, retry: true, accept: [204, 404] });
    },

    async putFile(id, name, blob, type) {
      const wanted = FILE_NAME.test(name) ? (name.startsWith('steps/') ? 'image/webp' : FILE_TYPES[/** @type {keyof typeof FILE_TYPES} */ (name)]) : undefined;
      if (wanted === undefined || type.split(';')[0]?.trim().toLowerCase() !== wanted) {
        throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server to store a file it does not accept.');
      }
      const r = await request({
        method: 'PUT',
        path: `${video(id)}/files/${name.split('/').map(enc).join('/')}`,
        body: blob,
        contentType: type,
        timeoutMs: Math.max(timeoutMs, FILE_TIMEOUT_MS),
        retry: true,
      });
      return shaped(parseFileResult, r.json, r.status);
    },

    async deleteFile(id, name) {
      if (!FILE_NAME.test(name)) throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server to remove a file it does not have.');
      await request({ method: 'DELETE', path: `${video(id)}/files/${name.split('/').map(enc).join('/')}`, retry: true, accept: [204, 404] });
    },

    async postSegment(id, n, blob, { startMs, durationMs, signal }) {
      if (!Number.isInteger(n) || n < 0 || n > 999 || !Number.isInteger(startMs) || startMs < 0 || !Number.isInteger(durationMs) || durationMs < 0 || durationMs > 35_000) {
        throw netError(ERR.E_SERVER_REJECTED, 'Shuttle asked your server to transcribe a part it cannot.');
      }
      /** @type {Spec} */
      const spec = {
        method: 'POST',
        path: `${video(id)}/segments/${n}?startMs=${startMs}&durationMs=${durationMs}`,
        body: blob,
        contentType: 'audio/wav',
        timeoutMs: SEGMENT_TIMEOUT_MS,
      };
      if (signal) spec.signal = signal;
      const r = await request(spec);
      return shaped(parseSegmentResult(n), r.json, r.status);
    },

    async listSegments(id) {
      const r = await request({ method: 'GET', path: `${video(id)}/segments`, retry: true, maxBytes: MAX_SEGMENTS_BYTES });
      return shaped(parseSegmentList, r.json, r.status).segments;
    },

    async deleteSegments(id, ranges) {
      const ok = ranges.filter((g) => Number.isInteger(g.startMs) && Number.isInteger(g.endMs) && g.startMs >= 0 && g.endMs > g.startMs);
      // At most 100 ranges per request (server limit).
      for (let i = 0; i < ok.length; i += 100) {
        const q = ok.slice(i, i + 100).map((g) => `${g.startMs}-${g.endMs}`).join(',');
        await request({ method: 'DELETE', path: `${video(id)}/segments?ranges=${q}`, retry: true, accept: [204, 404] });
      }
    },
  };
  return api;
}

/**
 * @param {number} n The segment number that was sent.
 * @returns {(v: unknown) => TranscriptSegment}
 */
function parseSegmentResult(n) {
  return (v) => {
    const seg = parseSegmentList({ segments: [v] }).segments[0];
    if (!seg || seg.n !== n) throw new BadShape('segment.n must match the part that was sent');
    return seg;
  };
}

/**
 * @param {Headers} headers
 * @param {any} json
 * @returns {number} Seconds to wait: from `Retry-After`, else the body's `retryAfter`, else 60.
 */
function retryAfterSeconds(headers, json) {
  const raw = headers.get('retry-after');
  const header = raw === null || raw.trim() === '' ? Number.NaN : Number(raw);
  if (Number.isFinite(header) && header >= 0) return Math.ceil(header);
  const body = Number(json?.error?.retryAfter ?? json?.retryAfter);
  return Number.isFinite(body) && body >= 0 ? Math.ceil(body) : 60;
}

/**
 * @param {any} json
 * @param {number} nowMs
 * @returns {number} When the daily transcript budget resets (epoch ms): the body's `retryAt`
 *   (epoch ms or ISO text), else the next 00:00 UTC.
 */
function retryAtOf(json, nowMs) {
  const raw = json?.error?.retryAt ?? json?.retryAt;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return nextUtcMidnight(nowMs);
}
