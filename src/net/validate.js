// @ts-check
/**
 * Strict checks of every server response (contracts 10). A reply that does not have exactly the
 * documented fields with the documented types is refused: the caller maps `BadShape` to
 * `E_SERVER_NOT_SHUTTLE`. Unknown extra fields are ignored and not passed on.
 *
 * @typedef {import('../shared/types.js').VideoInfo} VideoInfo
 * @typedef {import('../shared/types.js').Usage} Usage
 * @typedef {import('../shared/types.js').TranscriptSegment} TranscriptSegment
 * @typedef {{ name: 'shuttle', version: string, apiVersion: number }} Health
 * @typedef {{ apiVersion: 1, usage: Usage,
 *   ai: { secondsToday: number, dailySeconds: number, resetAt: string|number },
 *   limits: { partSize: number, maxDurationMs: number } }} Me
 * @typedef {import('../shared/types.js').RetentionSettings} RetentionSettings
 * @typedef {import('../shared/types.js').RetentionPreview} RetentionPreview
 * @typedef {{ uploadId: string, partSize: number }} UploadStart
 * @typedef {{ uploadId: string, state: 'open'|'complete'|'aborted',
 *   parts: { partNumber: number, etag: string, size: number }[] }} UploadInfo
 */

import { serverLinkOrNull } from '../lib/urls.js';

/** The response does not have the documented shape. */
export class BadShape extends Error {
  /** @param {string} what */
  constructor(what) {
    super(what);
    this.name = 'BadShape';
  }
}

/**
 * @param {unknown} cond
 * @param {string} what
 * @returns {asserts cond}
 */
function need(cond, what) {
  if (!cond) throw new BadShape(what);
}

/** @param {unknown} v @param {string} what @returns {Record<string, any>} */
function obj(v, what) {
  need(typeof v === 'object' && v !== null && !Array.isArray(v), `${what} must be an object`);
  return /** @type {Record<string, any>} */ (v);
}
/** @param {unknown} v @param {string} what @returns {string} */
function str(v, what) {
  need(typeof v === 'string', `${what} must be a string`);
  return /** @type {string} */ (v);
}
/** @param {unknown} v @param {string} what @returns {number} */
function int(v, what) {
  need(typeof v === 'number' && Number.isInteger(v) && v >= 0, `${what} must be a whole number of at least 0`);
  return /** @type {number} */ (v);
}
/** @param {unknown} v @param {string} what @returns {boolean} */
function bool(v, what) {
  need(typeof v === 'boolean', `${what} must be true or false`);
  return /** @type {boolean} */ (v);
}
/** @param {unknown} v @param {string} what @returns {string|null} */
function strOrNull(v, what) {
  need(v === null || typeof v === 'string', `${what} must be a string or null`);
  return /** @type {string|null} */ (v);
}

/**
 * @param {unknown} v
 * @returns {Health}
 */
export function parseHealth(v) {
  const o = obj(v, 'health');
  need(o['name'] === 'shuttle', 'health.name must be "shuttle"');
  return { name: 'shuttle', version: str(o['version'], 'health.version'), apiVersion: int(o['apiVersion'], 'health.apiVersion') };
}

/**
 * @param {unknown} v
 * @returns {Usage}
 */
export function parseUsage(v) {
  const o = obj(v, 'usage');
  return {
    bytes: int(o['bytes'], 'usage.bytes'),
    videos: int(o['videos'], 'usage.videos'),
    capBytes: int(o['capBytes'], 'usage.capBytes'),
    maxVideoBytes: int(o['maxVideoBytes'], 'usage.maxVideoBytes'),
    // Only a server with the "remove videos after" rule (0.3) sends this.
    ...(o['freeableBytes'] === undefined ? {} : { freeableBytes: int(o['freeableBytes'], 'usage.freeableBytes') }),
  };
}

/**
 * @param {unknown} v
 * @returns {Me}
 */
export function parseMe(v) {
  const o = obj(v, 'me');
  need(o['apiVersion'] === 1, 'me.apiVersion must be 1');
  const ai = obj(o['ai'], 'me.ai');
  need(typeof ai['resetAt'] === 'string' || typeof ai['resetAt'] === 'number', 'me.ai.resetAt must be a string or number');
  const limits = obj(o['limits'], 'me.limits');
  return {
    apiVersion: 1,
    usage: parseUsage(o['usage']),
    ai: { secondsToday: int(ai['secondsToday'], 'me.ai.secondsToday'), dailySeconds: int(ai['dailySeconds'], 'me.ai.dailySeconds'), resetAt: ai['resetAt'] },
    limits: { partSize: int(limits['partSize'], 'me.limits.partSize'), maxDurationMs: int(limits['maxDurationMs'], 'me.limits.maxDurationMs') },
  };
}

/**
 * @param {unknown} v
 * @param {string} [serverOrigin] The configured server origin. A `link` that is not https (or the
 *   allowed local http form) on exactly this origin is not accepted: it becomes '' (no link), so
 *   a hostile server cannot make the extension open or copy `javascript:`, `data:`, `chrome:` or
 *   a look-alike address. Without an origin there is no link.
 * @returns {VideoInfo}
 */
export function parseVideoInfo(v, serverOrigin) {
  const o = obj(v, 'video');
  const kind = o['kind'];
  need(kind === 'video' || kind === 'steps', 'video.kind must be "video" or "steps"');
  const status = o['status'];
  need(status === 'recording' || status === 'processing' || status === 'ready', 'video.status must be recording, processing or ready');
  return {
    id: str(o['id'], 'video.id'),
    slug: str(o['slug'], 'video.slug'),
    link: serverLinkOrNull(str(o['link'], 'video.link'), serverOrigin) ?? '',
    kind,
    title: str(o['title'], 'video.title'),
    status,
    mimeType: strOrNull(o['mimeType'], 'video.mimeType'),
    bytes: int(o['bytes'], 'video.bytes'),
    durationMs: int(o['durationMs'], 'video.durationMs'),
    width: int(o['width'], 'video.width'),
    height: int(o['height'], 'video.height'),
    hasPoster: bool(o['hasPoster'], 'video.hasPoster'),
    hasTranscript: bool(o['hasTranscript'], 'video.hasTranscript'),
    hasPattern: bool(o['hasPattern'], 'video.hasPattern'),
    stepCount: int(o['stepCount'], 'video.stepCount'),
    hasPassword: bool(o['hasPassword'], 'video.hasPassword'),
    expiresAt: strOrNull(o['expiresAt'], 'video.expiresAt'),
    allowDownload: bool(o['allowDownload'], 'video.allowDownload'),
    revoked: bool(o['revoked'], 'video.revoked'),
    // Added by server 0.3: absent on 0.2, and then the pin and the "video removed" badge are not offered.
    ...(o['keepMedia'] === undefined ? {} : { keepMedia: bool(o['keepMedia'], 'video.keepMedia') }),
    ...(o['mediaRemovedAt'] === undefined ? {} : { mediaRemovedAt: strOrNull(o['mediaRemovedAt'], 'video.mediaRemovedAt') }),
    viewCount: int(o['viewCount'], 'video.viewCount'),
    createdAt: str(o['createdAt'], 'video.createdAt'),
    updatedAt: str(o['updatedAt'], 'video.updatedAt'),
  };
}

/**
 * The owner's "remove videos after" setting (contracts 10.3).
 * @param {unknown} v
 * @returns {RetentionSettings}
 */
export function parseSettings(v) {
  const o = obj(v, 'settings');
  return { removeMediaAfterDays: retentionDays(o['removeMediaAfterDays'], 'settings.removeMediaAfterDays') };
}

/**
 * What a rule would remove now (contracts 10.3, `GET /api/settings/preview`).
 * @param {unknown} v
 * @returns {RetentionPreview}
 */
export function parsePreview(v) {
  const o = obj(v, 'preview');
  return {
    removeMediaAfterDays: retentionDays(o['removeMediaAfterDays'], 'preview.removeMediaAfterDays'),
    videos: int(o['videos'], 'preview.videos'),
    bytes: int(o['bytes'], 'preview.bytes'),
  };
}

/** @param {unknown} v @param {string} what @returns {import('../shared/types.js').RetentionDays} */
function retentionDays(v, what) {
  need(v === null || v === 30 || v === 90 || v === 365, `${what} must be 30, 90, 365 or null`);
  return /** @type {import('../shared/types.js').RetentionDays} */ (v);
}

/**
 * @param {unknown} v
 * @returns {UploadStart}
 */
export function parseUploadStart(v) {
  const o = obj(v, 'upload');
  const partSize = int(o['partSize'], 'upload.partSize');
  need(partSize > 0, 'upload.partSize must be above 0');
  return { uploadId: str(o['uploadId'], 'upload.uploadId'), partSize };
}

/**
 * @param {unknown} v
 * @param {string} [serverOrigin]
 * @returns {{ video: VideoInfo, upload: UploadStart|null }}
 */
export function parseCreated(v, serverOrigin) {
  const o = obj(v, 'response');
  return { video: parseVideoInfo(o['video'], serverOrigin), upload: o['upload'] === null || o['upload'] === undefined ? null : parseUploadStart(o['upload']) };
}

/**
 * @param {unknown} v
 * @param {string} [serverOrigin]
 * @returns {{ videos: VideoInfo[], nextCursor: string|null }}
 */
export function parseVideoList(v, serverOrigin) {
  const o = obj(v, 'response');
  need(Array.isArray(o['videos']), 'videos must be an array');
  return { videos: o['videos'].map((/** @type {unknown} */ x) => parseVideoInfo(x, serverOrigin)), nextCursor: strOrNull(o['nextCursor'], 'nextCursor') };
}

/**
 * @param {unknown} v
 * @returns {{ partNumber: number, etag: string }}
 */
export function parsePartResult(v) {
  const o = obj(v, 'part');
  return { partNumber: int(o['partNumber'], 'part.partNumber'), etag: str(o['etag'], 'part.etag') };
}

/**
 * @param {unknown} v
 * @returns {UploadInfo}
 */
export function parseUploadInfo(v) {
  const o = obj(v, 'upload');
  const state = o['state'];
  need(state === 'open' || state === 'complete' || state === 'aborted', 'upload.state must be open, complete or aborted');
  need(Array.isArray(o['parts']), 'upload.parts must be an array');
  return {
    uploadId: str(o['uploadId'], 'upload.uploadId'),
    state,
    parts: o['parts'].map((/** @type {unknown} */ p) => {
      const part = obj(p, 'upload.parts[]');
      return { partNumber: int(part['partNumber'], 'part.partNumber'), etag: str(part['etag'], 'part.etag'), size: int(part['size'], 'part.size') };
    }),
  };
}

/**
 * @param {unknown} v
 * @returns {{ name: string, bytes: number }}
 */
export function parseFileResult(v) {
  const o = obj(v, 'file');
  return { name: str(o['name'], 'file.name'), bytes: int(o['bytes'], 'file.bytes') };
}

/**
 * @param {unknown} v
 * @returns {TranscriptSegment}
 */
export function parseSegment(v) {
  const o = obj(v, 'segment');
  need(Array.isArray(o['cues']), 'segment.cues must be an array');
  return {
    n: int(o['n'], 'segment.n'),
    startMs: int(o['startMs'], 'segment.startMs'),
    durationMs: int(o['durationMs'], 'segment.durationMs'),
    language: str(o['language'], 'segment.language'),
    text: str(o['text'], 'segment.text'),
    cues: o['cues'].map((/** @type {unknown} */ c) => {
      const cue = obj(c, 'segment.cues[]');
      return { startMs: int(cue['startMs'], 'cue.startMs'), endMs: int(cue['endMs'], 'cue.endMs'), text: str(cue['text'], 'cue.text') };
    }),
  };
}

/**
 * @param {unknown} v
 * @returns {{ segments: TranscriptSegment[] }}
 */
export function parseSegmentList(v) {
  const o = obj(v, 'response');
  need(Array.isArray(o['segments']), 'segments must be an array');
  return { segments: o['segments'].map(parseSegment) };
}
