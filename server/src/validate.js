// @ts-check
/** Request and file validation (contracts 10.2-10.6). Pure functions, no I/O. */

export const VIDEO_ID_RE = /^v_[A-Za-z0-9_-]{22}$/;
export const UPLOAD_ID_RE = /^u_[A-Za-z0-9_-]{22}$/;
export const SLUG_RE = /^[A-Za-z0-9_-]{22}$/;
export const STEP_FILE_RE = /^steps\/step-\d{2,3}\.webp$/;
export const OWNER_KEY_RE = /^shk_[A-Za-z0-9_-]{43}$/;
export const MEDIA_TYPES = Object.freeze(['video/mp4', 'video/webm']);
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_DURATION_MS = 7_200_000;
export const MAX_COMPLETE_DURATION_MS = 7_260_000;
export const PASSWORD_ITERATIONS = 600_000;
export const TEN_YEARS_MS = 10 * 365.25 * 24 * 3600 * 1000;

/** A request validation failure; the handler maps it to 400 `E_BAD_REQUEST`. */
export class BadRequest extends Error {
  /** @param {string} message plain words naming the field */
  constructor(message) {
    super(message);
    this.name = 'BadRequest';
  }
}

/** @typedef {{ type: string, max: number, flag?: 'has_poster'|'has_transcript'|'has_pattern', kind: 'webp'|'vtt'|'transcript'|'pattern'|'text' }} FileRule */

/** Allowed derived files (contracts 10.4). Steps images share one rule. */
export const FILE_RULES = /** @type {Record<string, FileRule>} */ ({
  'poster.webp': { type: 'image/webp', max: 512 * 1024, flag: 'has_poster', kind: 'webp' },
  'captions.vtt': { type: 'text/vtt', max: 2 * 1024 * 1024, kind: 'vtt' },
  'transcript.json': {
    type: 'application/json',
    max: 4 * 1024 * 1024,
    flag: 'has_transcript',
    kind: 'transcript',
  },
  'pattern.json': { type: 'application/json', max: 2 * 1024 * 1024, flag: 'has_pattern', kind: 'pattern' },
  'pattern.md': { type: 'text/markdown', max: 1024 * 1024, kind: 'text' },
  'ai.md': { type: 'text/markdown', max: 2 * 1024 * 1024, kind: 'text' },
});
const STEP_RULE = /** @type {FileRule} */ ({ type: 'image/webp', max: 1024 * 1024, kind: 'webp' });

/**
 * @param {string} name
 * @returns {FileRule|null}
 */
export function fileRule(name) {
  if (Object.prototype.hasOwnProperty.call(FILE_RULES, name)) return FILE_RULES[name];
  if (STEP_FILE_RE.test(name)) return STEP_RULE;
  return null;
}

/**
 * Media type without parameters, lowercased ("text/vtt; charset=utf-8" -> "text/vtt").
 * @param {string|null} header
 * @returns {string}
 */
export function baseType(header) {
  return (header || '').split(';')[0].trim().toLowerCase();
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {unknown} v @returns {v is number} */
export function isInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

/**
 * @param {Record<string, unknown>} obj
 * @param {readonly string[]} allowed
 * @param {string} what
 */
export function onlyKeys(obj, allowed, what) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new BadRequest(`Unknown field "${k.slice(0, 40)}" in ${what}.`);
  }
}

/** @param {unknown} v @returns {string} */
export function validTitle(v) {
  if (typeof v !== 'string' || v.length < 1 || v.length > 120 || v.trim() === '') {
    throw new BadRequest('title must be 1-120 characters.');
  }
  return v;
}

/**
 * `LinkKey` (13.2): { salt: b64url 16 bytes, iterations: 600000, key: b64url 32 bytes }.
 * @param {unknown} v
 * @returns {{ salt: string, iterations: number, key: string }|null}
 */
export function validLinkKey(v) {
  if (v === null) return null;
  if (!isPlainObject(v)) throw new BadRequest('password must be an object or null.');
  onlyKeys(v, ['salt', 'iterations', 'key'], 'password');
  if (v.iterations !== PASSWORD_ITERATIONS) throw new BadRequest('password.iterations must be 600000.');
  if (typeof v.salt !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(v.salt)) {
    throw new BadRequest('password.salt must be 16 bytes in base64url.');
  }
  if (typeof v.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(v.key)) {
    throw new BadRequest('password.key must be 32 bytes in base64url.');
  }
  return { salt: v.salt, iterations: v.iterations, key: v.key };
}

/**
 * ISO 8601 UTC date in (now, now + 10 years], or null.
 * @param {unknown} v
 * @param {number} now
 * @returns {number|null} epoch ms
 */
export function validExpiry(v, now) {
  if (v === null) return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    throw new BadRequest('expiresAt must be an ISO 8601 date or null.');
  }
  const ms = Date.parse(v);
  if (!Number.isFinite(ms) || ms <= now || ms > now + TEN_YEARS_MS) {
    throw new BadRequest('expiresAt must be in the future and within 10 years.');
  }
  return ms;
}

/** Values the "remove videos after" rule accepts (null = never). */
export const RETENTION_DAYS = /** @type {const} */ ([30, 90, 365]);

/** @param {unknown} v @returns {30|90|365|null} */
export function validRetentionDays(v) {
  if (v === null) return null;
  if (typeof v !== 'number' || !RETENTION_DAYS.includes(/** @type {any} */ (v))) {
    throw new BadRequest('removeMediaAfterDays must be 30, 90, 365 or null.');
  }
  return /** @type {30|90|365} */ (v);
}

/** @param {unknown} v @param {string} field @returns {boolean} */
export function validBool(v, field) {
  if (typeof v !== 'boolean') throw new BadRequest(`${field} must be true or false.`);
  return v;
}

/** @param {unknown} v @returns {'video/mp4'|'video/webm'} */
export function validMediaType(v) {
  if (typeof v !== 'string' || !MEDIA_TYPES.includes(v)) {
    throw new BadRequest('mimeType must be video/mp4 or video/webm.');
  }
  return /** @type {'video/mp4'|'video/webm'} */ (v);
}

/**
 * Integer from a decimal string with bounds, or null.
 * @param {string|null|undefined} s
 * @param {number} min
 * @param {number} max
 * @returns {number|null}
 */
export function parseIntStrict(s, min, max) {
  if (typeof s !== 'string' || !/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

// ---------------------------------------------------------------------------------------------
// File content checks

/** @param {Uint8Array} b */
export function isWebp(b) {
  return (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  );
}

/**
 * Header check of a 16 kHz mono 16-bit PCM WAV (RIFF/WAVE with a `fmt ` chunk).
 * @param {Uint8Array} b
 */
export function isWav16kMono(b) {
  if (b.length < 44) return false;
  const tag = (/** @type {number} */ o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return false;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = 12;
  while (off + 8 <= b.length) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') {
      if (size < 16 || off + 8 + 16 > b.length) return false;
      const format = dv.getUint16(off + 8, true);
      const channels = dv.getUint16(off + 10, true);
      const rate = dv.getUint32(off + 12, true);
      const bits = dv.getUint16(off + 22, true);
      return format === 1 && channels === 1 && rate === 16000 && bits === 16;
    }
    off += 8 + size + (size % 2);
  }
  return false;
}

/**
 * @param {Uint8Array} b
 * @returns {string|null} the text, or null when not valid UTF-8
 */
export function decodeUtf8(b) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return null;
  }
}

/** @param {string} text @returns {unknown} */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest('The file is not valid JSON.');
  }
}

/**
 * Checks a transcript.json body (contracts 10.4).
 * @param {string} text
 * @returns {{ language: string, cues: number }}
 */
export function checkTranscript(text) {
  const t = parseJson(text);
  if (!isPlainObject(t)) throw new BadRequest('transcript.json must be an object.');
  if (t.version !== 1) throw new BadRequest('transcript.json version must be 1.');
  if (typeof t.language !== 'string' || t.language.length > 16) {
    throw new BadRequest('transcript.json language must be a string of up to 16 characters.');
  }
  if (!isInt(t.durationMs) || t.durationMs < 0) throw new BadRequest('transcript.json durationMs must be an integer.');
  if (!Array.isArray(t.cues) || t.cues.length > 20000) {
    throw new BadRequest('transcript.json cues must be a list of up to 20000 items.');
  }
  for (const c of t.cues) {
    if (
      !isPlainObject(c) ||
      !isInt(c.startMs) ||
      !isInt(c.endMs) ||
      c.startMs < 0 ||
      c.endMs < c.startMs ||
      typeof c.text !== 'string' ||
      c.text.length > 2000
    ) {
      throw new BadRequest('transcript.json has a cue that is not { startMs, endMs, text }.');
    }
  }
  return { language: t.language, cues: t.cues.length };
}

/** Optional text fields of a Pattern step and their longest length (pattern-format 1.2). */
const STEP_TEXT_LIMITS = /** @type {const} */ ([['section', 80], ['note', 500], ['said', 600]]);

/** The longest "What I expected" and "What happened instead" of a bug report (pattern-format 1.1). */
const REPORT_TEXT_LIMIT = 1000;

/**
 * Checks a pattern.json body (contracts 10.4: the server's copy of the size and shape checks).
 * @param {string} text
 * @returns {{ stepCount: number }}
 */
export function checkPattern(text) {
  const p = parseJson(text);
  if (!isPlainObject(p)) throw new BadRequest('pattern.json must be an object.');
  if (p.schema !== 'shuttle.pattern') throw new BadRequest('pattern.json schema must be "shuttle.pattern".');
  if (p.schemaVersion !== 1) throw new BadRequest('pattern.json schemaVersion must be 1.');
  if (!Array.isArray(p.steps) || p.steps.length > 300) {
    throw new BadRequest('pattern.json steps must be a list of up to 300 items.');
  }
  // Optional, null or missing means a guide. A type this version does not know is stored as it is.
  if (p.report !== null && p.report !== undefined) {
    if (!isPlainObject(p.report) || typeof p.report.type !== 'string' || p.report.type.length < 1 || p.report.type.length > 40) {
      throw new BadRequest('pattern.json report must be null or an object with a type.');
    }
    for (const field of ['expected', 'actual']) {
      const v = p.report[field];
      if (v === null || v === undefined) continue;
      if (typeof v !== 'string' || v.length < 1 || Array.from(v).length > REPORT_TEXT_LIMIT) {
        throw new BadRequest(`pattern.json report ${field} must be null or a string of 1 to ${REPORT_TEXT_LIMIT} characters.`);
      }
    }
  }
  for (const s of p.steps) {
    if (!isPlainObject(s)) throw new BadRequest('pattern.json has a step that is not an object.');
    if (typeof s.instruction !== 'string' || s.instruction.length > 300) {
      throw new BadRequest('pattern.json step instruction must be up to 300 characters.');
    }
    if (s.screenshot !== null && s.screenshot !== undefined && !(typeof s.screenshot === 'string' && STEP_FILE_RE.test(s.screenshot))) {
      throw new BadRequest('pattern.json step screenshot must be null or steps/step-NN.webp.');
    }
    // Author notes, section headings and narration (pattern-format 1.2): optional, null or missing
    // means none. Lengths count characters (code points), as the extension cuts them.
    for (const [field, max] of STEP_TEXT_LIMITS) {
      const v = s[field];
      if (v === null || v === undefined) continue;
      if (typeof v !== 'string' || v.length < 1 || Array.from(v).length > max) {
        throw new BadRequest(`pattern.json step ${field} must be null or a string of 1 to ${max} characters.`);
      }
    }
  }
  return { stepCount: p.steps.length };
}
