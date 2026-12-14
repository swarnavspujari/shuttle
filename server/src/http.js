// @ts-check
/** Response helpers and the server error codes (contracts 6.3). */

/** HTTP status per server code. */
export const STATUS = Object.freeze({
  E_AUTH: 401,
  E_RATE_LIMITED: 429,
  E_BAD_REQUEST: 400,
  E_NOT_FOUND: 404,
  E_CONFLICT: 409,
  E_TOO_LARGE: 413,
  E_UNSUPPORTED_TYPE: 415,
  E_STORAGE_FULL: 507,
  E_AI_LIMIT: 429,
  E_AI_FAILED: 502,
  E_INTERNAL: 500,
});

const MESSAGES = Object.freeze({
  E_AUTH: 'The owner key is missing or wrong.',
  E_RATE_LIMITED: 'Too many requests. Wait a minute, then try again.',
  E_BAD_REQUEST: 'The request is not in the expected shape.',
  E_NOT_FOUND: 'Not found.',
  E_CONFLICT: 'That conflicts with what the server has.',
  E_TOO_LARGE: 'The body is too large.',
  E_UNSUPPORTED_TYPE: 'The body type is not accepted here.',
  E_STORAGE_FULL: 'Your server is full.',
  E_AI_LIMIT: "Your server reached today's free transcript limit.",
  E_AI_FAILED: "Part of the transcript couldn't be written.",
  E_INTERNAL: 'Something went wrong. Try again.',
});

/** An API error with a server code; thrown by handlers, turned into JSON by the router. */
export class ApiError extends Error {
  /**
   * @param {keyof typeof STATUS} code
   * @param {string} [message]
   * @param {{ status?: number, extra?: Record<string, unknown>, headers?: Record<string, string> }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message || MESSAGES[code]);
    this.name = 'ApiError';
    this.code = code;
    this.status = opts.status || STATUS[code];
    this.extra = opts.extra || {};
    this.headers = opts.headers || {};
  }
}

/**
 * @param {unknown} body
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

/** @param {ApiError} e */
export function errorJson(e) {
  return json({ error: { code: e.code, message: e.message }, ...e.extra }, e.status, e.headers);
}

/**
 * 429 for a limiter (6.3: body adds retryAfter seconds, header Retry-After).
 * @param {number} [seconds]
 */
export function rateLimited(seconds = 60) {
  return new ApiError('E_RATE_LIMITED', undefined, {
    extra: { retryAfter: seconds },
    headers: { 'Retry-After': String(seconds) },
  });
}

/**
 * Reads a request body up to `max` bytes. Throws E_TOO_LARGE past it (also when the declared
 * Content-Length is larger), so a client cannot make the Worker buffer more than `max`.
 * @param {Request} request
 * @param {number} max
 * @returns {Promise<Uint8Array>}
 */
export async function readBody(request, max) {
  const declared = request.headers.get('Content-Length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > max) {
    throw new ApiError('E_TOO_LARGE');
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new ApiError('E_TOO_LARGE');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * Parses a JSON request body (max 64 KiB) that must be an object.
 * @param {Request} request
 * @param {number} [max]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readJson(request, max = 64 * 1024) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new ApiError('E_UNSUPPORTED_TYPE', 'Send JSON (application/json).');
  const bytes = await readBody(request, max);
  let value;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError('E_BAD_REQUEST', 'The body is not valid JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError('E_BAD_REQUEST', 'The body must be a JSON object.');
  }
  return value;
}

/**
 * True for a POST made by this server's own page. The pages send `Referrer-Policy: no-referrer`,
 * and with that policy browsers send `Origin: null` even on same-origin form posts and fetches,
 * so `Origin: null` is accepted only together with `Sec-Fetch-Site: same-origin` (set by the
 * browser, not by page script). A cross-site page gets `Origin: null` + `cross-site`, or its own
 * origin: both refused.
 * @param {Request} request
 * @param {URL} url
 */
export function isSameOriginPost(request, url) {
  const origin = request.headers.get('Origin');
  if (origin === url.origin) return true;
  return (origin === null || origin === 'null') && request.headers.get('Sec-Fetch-Site') === 'same-origin';
}

/** Client IP as Cloudflare reports it (never stored or logged). @param {Request} request */
export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

/** @param {number} ms @returns {string|null} */
export function iso(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

/** @param {number} nowMs @returns {number} next 00:00 UTC */
export function nextUtcMidnight(nowMs) {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** @param {number} nowMs @returns {string} 'YYYY-MM-DD' (UTC) */
export function utcDay(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}
