// @ts-check
/**
 * Shared pieces for the net tests: a valid owner key, server replies in the documented shapes and
 * a fake `fetch` that records what it was asked.
 */

export const ORIGIN = 'https://shuttle.acme.workers.dev';
export const OWNER_KEY = `shk_${'A1b2C3d4E5'.repeat(4)}abc`;
export const VIDEO_ID = 'v_Tm90QVJlYWxWaWRlb0lkMDA';
export const UPLOAD_ID = 'u_Tm90QVJlYWxVcGxvYWRJZA';

/** @param {Record<string, any>} [over] @returns {Record<string, any>} A VideoInfo (contracts 10.2). */
export function videoInfo(over = {}) {
  return {
    id: VIDEO_ID, slug: 'Q2xhdWRlRm9sbG93c1N0ZXBz', link: `${ORIGIN}/v/Q2xhdWRlRm9sbG93c1N0ZXBz`, kind: 'video', title: 'Create an R2 bucket',
    status: 'ready', mimeType: 'video/mp4', bytes: 1000, durationMs: 177_000, width: 1920, height: 1080, hasPoster: true, hasTranscript: false,
    hasPattern: false, stepCount: 0, hasPassword: false, expiresAt: null, allowDownload: false, revoked: false, viewCount: 0,
    createdAt: '2026-12-13T15:04:11.000Z', updatedAt: '2026-12-13T15:04:11.000Z', ...over,
  };
}

export const HEALTH = { name: 'shuttle', version: '0.1.0', apiVersion: 1 };
export const ME = {
  apiVersion: 1,
  usage: { bytes: 5, videos: 1, capBytes: 9_000_000_000, maxVideoBytes: 4_000_000_000 },
  ai: { secondsToday: 0, dailySeconds: 12_600, resetAt: '2026-12-14T00:00:00.000Z' },
  limits: { partSize: 8_388_608, maxDurationMs: 7_200_000 },
};
export const SEGMENT = { n: 2, startMs: 60_000, durationMs: 30_000, language: 'en', text: 'hi', cues: [{ startMs: 60_000, endMs: 61_000, text: 'hi' }] };

/**
 * @param {unknown} body
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 * @returns {Response}
 */
export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** @param {string} code @param {number} status @param {Record<string, any>} [extra] @param {Record<string, string>} [headers] */
export function errorResponse(code, status, extra = {}, headers = {}) {
  return json({ error: { code, message: 'x', ...extra } }, status, headers);
}

/**
 * @typedef {{ url: string, init: RequestInit & { headers: Record<string, string> } }} Call
 * @param {(call: Call, n: number) => Response | Promise<Response>} handler
 * @returns {{ fetch: typeof fetch, calls: Call[] }}
 */
export function fakeFetch(handler) {
  /** @type {Call[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const f = async (input, init) => {
    const call = { url: String(input), init: /** @type {any} */ (init) };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { fetch: f, calls };
}
