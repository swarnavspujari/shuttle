// @ts-check
/** Shared test helpers: an env with fakes, request helpers, and fixture builders. */
import { randomBytes, pbkdf2Sync, createHash } from 'node:crypto';
import { handle } from '../src/index.js';
import { FakeD1 } from './fakes/d1.js';
import { FakeR2 } from './fakes/r2.js';
import { FakeAI } from './fakes/ai.js';
import { FakeClock, FakeRateLimit } from './fakes/ratelimit.js';
import { FakeAssets } from './fakes/assets.js';

export const ORIGIN = 'https://shuttle.test';
export const IP = '203.0.113.7';

/** @param {number} n */
export const b64u = (n) => randomBytes(n).toString('base64url');
export const newVideoId = () => 'v_' + b64u(16);

/**
 * @param {{ minPartSize?: number, vars?: Record<string, string>, migrationsUpTo?: string }} [o] `migrationsUpTo`: run the
 *   migrations only up to this file (a database the newest migration was not applied to).
 */
export function makeEnv(o = {}) {
  const clock = new FakeClock();
  const env = {
    DB: new FakeD1({ upTo: o.migrationsUpTo }),
    BUCKET: new FakeR2({ minPartSize: o.minPartSize }),
    AI: new FakeAI(),
    ASSETS: new FakeAssets(),
    RL_API: new FakeRateLimit({ limit: 600, period: 60, clock }),
    RL_AUTH_FAIL: new FakeRateLimit({ limit: 10, period: 60, clock }),
    RL_UNLOCK: new FakeRateLimit({ limit: 5, period: 60, clock }),
    RL_UNLOCK_IP: new FakeRateLimit({ limit: 20, period: 60, clock }),
    RL_PUBLIC: new FakeRateLimit({ limit: 300, period: 60, clock }),
    APP_VERSION: '0.1.0',
    MAX_TOTAL_BYTES: '9000000000',
    MAX_VIDEO_BYTES: '4000000000',
    AI_DAILY_SECONDS: '12600',
    PASSWORD_ITERATIONS: '600000',
    OWNER_KEY: 'shk_' + b64u(32),
    COOKIE_SECRET: b64u(32),
      PASSWORD_PEPPER: b64u(32),
    ...(o.vars || {}),
  };
  return { env, clock };
}

/** @typedef {ReturnType<typeof makeEnv>['env']} TestEnv */

const ctx = { waitUntil() {}, passThroughOnException() {} };

/**
 * @param {TestEnv} env
 * @param {string} method
 * @param {string} path
 * @param {{ headers?: Record<string, string>, body?: any, json?: unknown, auth?: boolean|string, ip?: string, origin?: string }} [o]
 */
export async function call(env, method, path, o = {}) {
  /** @type {Record<string, string>} */
  const headers = { 'CF-Connecting-IP': o.ip || IP, ...(o.headers || {}) };
  if (o.auth === true || (o.auth === undefined && path.startsWith('/api/'))) headers.Authorization = `Bearer ${env.OWNER_KEY}`;
  else if (typeof o.auth === 'string') headers.Authorization = o.auth;
  let body = o.body;
  if (o.json !== undefined) {
    body = JSON.stringify(o.json);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }
  if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array) && !(body instanceof ReadableStream)) {
    throw new Error('test body must be a string, bytes or a stream');
  }
  if (body !== undefined && headers['Content-Length'] === undefined && !(body instanceof ReadableStream)) {
    headers['Content-Length'] = String(typeof body === 'string' ? Buffer.byteLength(body) : body.length);
  }
  /** @type {RequestInit & { duplex?: string }} */
  const init = { method, headers, body };
  if (body instanceof ReadableStream) init.duplex = 'half';
  return handle(new Request(ORIGIN + path, init), /** @type {any} */ (env), ctx);
}

/** @param {Response} res */
export async function bodyJson(res) {
  return JSON.parse(await res.text());
}

/**
 * Creates a video through the API.
 * @param {TestEnv} env
 * @param {Partial<{ id: string, title: string, kind: string, media: any, link: any }>} [over]
 */
export async function createVideo(env, over = {}) {
  const body = { id: newVideoId(), title: 'Create an R2 bucket', kind: 'video', media: { mimeType: 'video/mp4' }, ...over };
  const res = await call(env, 'POST', '/api/videos', { json: body });
  if (res.status !== 201) throw new Error(`create failed ${res.status} ${await res.text()}`);
  return /** @type {{ video: any, upload: { uploadId: string, partSize: number }|null }} */ (await bodyJson(res));
}

/** @param {number} n */
export function bytesOf(n, seed = 1) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 0xff;
  return b;
}

/**
 * Sends one part.
 * @param {TestEnv} env @param {string} id @param {string} uploadId @param {number} n @param {Uint8Array} data
 */
export function putPart(env, id, uploadId, n, data) {
  return call(env, 'PUT', `/api/videos/${id}/uploads/${uploadId}/parts/${n}`, {
    body: data,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
}

/**
 * Sends `data` as one complete upload and completes it. Returns the VideoInfo.
 * @param {TestEnv} env @param {string} id @param {string} uploadId @param {Uint8Array} data
 */
export async function sendMedia(env, id, uploadId, data, partSize = 8 * 1024 * 1024) {
  const parts = [];
  for (let n = 1, off = 0; off < data.length; n++, off += partSize) {
    const res = await putPart(env, id, uploadId, n, data.slice(off, off + partSize));
    if (res.status !== 200) throw new Error(`part ${n} failed ${res.status} ${await res.text()}`);
    const p = await bodyJson(res);
    parts.push({ partNumber: p.partNumber, etag: p.etag });
  }
  const res = await call(env, 'POST', `/api/videos/${id}/uploads/${uploadId}/complete`, {
    json: { parts, durationMs: 177000, width: 1920, height: 1080, bytes: data.length, final: false },
  });
  if (res.status !== 200) throw new Error(`complete failed ${res.status} ${await res.text()}`);
  return bodyJson(res);
}

/**
 * A ready video with media; returns { id, slug, data }.
 * @param {TestEnv} env
 * @param {Partial<{ title: string, link: any }>} [over]
 */
export async function readyVideo(env, over = {}, size = 4096) {
  const { video, upload } = await createVideo(env, over);
  const data = bytesOf(size);
  await sendMedia(env, video.id, /** @type {any} */ (upload).uploadId, data);
  return { id: video.id, slug: video.slug, data, video };
}

/**
 * @param {TestEnv} env @param {string} id @param {string} name @param {string|Uint8Array} body @param {string} type
 */
export function putFile(env, id, name, body, type) {
  return call(env, 'PUT', `/api/videos/${id}/files/${name}`, { body, headers: { 'Content-Type': type } });
}

/** A minimal valid WebP header + payload. */
export function webp(n = 64) {
  const b = bytesOf(n);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  return b;
}

/**
 * A PCM WAV.
 * @param {{ rate?: number, channels?: number, bits?: number, seconds?: number }} [o]
 */
export function wav({ rate = 16000, channels = 1, bits = 16, seconds = 1 } = {}) {
  const dataLen = rate * channels * (bits / 8) * seconds;
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + dataLen, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE((rate * channels * bits) / 8, 28);
  b.writeUInt16LE((channels * bits) / 8, 32);
  b.writeUInt16LE(bits, 34);
  b.write('data', 36);
  b.writeUInt32LE(dataLen, 40);
  return new Uint8Array(b);
}

/**
 * A LinkKey for a password, derived like the browser does (PBKDF2-SHA256, 600,000 rounds).
 * Cached because each derivation takes a while.
 * @type {Map<string, { salt: string, iterations: number, key: string }>}
 */
const keyCache = new Map();
/** @param {string} password @param {string} [salt] */
export function linkKey(password, salt = b64u(16)) {
  const id = `${password}|${salt}`;
  let k = keyCache.get(id);
  if (!k) {
    const norm = password.normalize('NFC').replace(/[\s-]/g, '').toLowerCase();
    const key = pbkdf2Sync(norm, Buffer.from(salt, 'base64url'), 600000, 32, 'sha256').toString('base64url');
    k = { salt, iterations: 600000, key };
    keyCache.set(id, k);
  }
  return k;
}

/** The verifier the server should store. @param {string} keyB64 @param {string} pepperB64 */
export function expectedVerifier(keyB64, pepperB64) {
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from(keyB64, 'base64url'), Buffer.from(pepperB64, 'base64url')]))
    .digest('base64url');
}

/**
 * POSTs the unlock form like the gate page does.
 * @param {TestEnv} env @param {string} slug @param {string} key
 * @param {{ ip?: string, origin?: string|null }} [o]
 */
export function unlock(env, slug, key, o = {}) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (o.origin !== null) headers.Origin = o.origin || ORIGIN;
  return call(env, 'POST', `/v/${slug}/unlock`, { body: `key=${key}`, headers, ip: o.ip });
}

/** Cookie header value from a Set-Cookie. @param {Response} res */
export function cookieFrom(res) {
  const sc = res.headers.get('Set-Cookie') || '';
  return sc.split(';')[0];
}
