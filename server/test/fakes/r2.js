// @ts-check
/**
 * FakeR2: an in-memory R2 bucket with multipart semantics close to R2's: parts can arrive in any
 * order and be re-sent; complete() needs every listed part with its etag, every part but the last
 * at least `minPartSize` and all of the same size, and the last no larger.
 */
import { randomBytes } from 'node:crypto';

/** @param {any} value @returns {Promise<Uint8Array>} */
async function toBytes(value) {
  if (value === null || value === undefined) return new Uint8Array(0);
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value.getReader === 'function') {
    return new Uint8Array(await new Response(value).arrayBuffer());
  }
  throw new TypeError('FakeR2: unsupported body');
}

/**
 * @param {string} key
 * @param {{ data: Uint8Array, etag: string, httpMetadata: any, uploaded: Date }} o
 * @param {Uint8Array} [slice]
 */
function objectBody(key, o, slice) {
  const data = slice || o.data;
  return {
    key,
    size: o.data.length,
    etag: o.etag,
    httpEtag: `"${o.etag}"`,
    httpMetadata: { ...o.httpMetadata },
    uploaded: o.uploaded,
    body: new Blob([data]).stream(),
    bodyUsed: false,
    arrayBuffer: async () => data.slice().buffer,
    text: async () => new TextDecoder().decode(data),
    json: async () => JSON.parse(new TextDecoder().decode(data)),
  };
}

export class FakeR2 {
  /** @param {{ minPartSize?: number }} [o] */
  constructor({ minPartSize = 5 * 1024 * 1024 } = {}) {
    /** @type {Map<string, { data: Uint8Array, etag: string, httpMetadata: any, uploaded: Date }>} */
    this.objects = new Map();
    /** @type {Map<string, { key: string, httpMetadata: any, parts: Map<number, { data: Uint8Array, etag: string }>, state: 'open'|'complete'|'aborted' }>} */
    this.uploads = new Map();
    this.minPartSize = minPartSize;
    /** @type {string[]} */
    this.ops = [];
  }

  /** @param {string} key @param {any} value @param {{ httpMetadata?: any }} [opts] */
  async put(key, value, opts = {}) {
    this.ops.push(`put ${key}`);
    const data = await toBytes(value);
    const o = { data, etag: randomBytes(8).toString('hex'), httpMetadata: opts.httpMetadata || {}, uploaded: new Date() };
    this.objects.set(key, o);
    return { key, size: data.length, etag: o.etag, httpMetadata: o.httpMetadata };
  }

  /** @param {string} key @param {{ range?: { offset?: number, length?: number, suffix?: number } }} [opts] */
  async get(key, opts = {}) {
    this.ops.push(`get ${key}`);
    const o = this.objects.get(key);
    if (!o) return null;
    if (opts.range) {
      const { offset = 0, length, suffix } = opts.range;
      const start = suffix !== undefined ? Math.max(0, o.data.length - suffix) : offset;
      const end = suffix !== undefined ? o.data.length : length !== undefined ? start + length : o.data.length;
      return objectBody(key, o, o.data.slice(start, end));
    }
    return objectBody(key, o);
  }

  /** @param {string} key */
  async head(key) {
    const o = this.objects.get(key);
    return o ? { key, size: o.data.length, etag: o.etag, httpMetadata: { ...o.httpMetadata } } : null;
  }

  /** @param {string|string[]} keys */
  async delete(keys) {
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      this.ops.push(`delete ${k}`);
      this.objects.delete(k);
    }
  }

  /** @param {{ prefix?: string, limit?: number, cursor?: string }} [opts] */
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;
    return {
      objects: page.map((k) => ({ key: k, size: /** @type {any} */ (this.objects.get(k)).data.length })),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
      delimitedPrefixes: [],
    };
  }

  /** @param {string} key @param {{ httpMetadata?: any }} [opts] */
  async createMultipartUpload(key, opts = {}) {
    const uploadId = randomBytes(12).toString('hex');
    this.uploads.set(uploadId, { key, httpMetadata: opts.httpMetadata || {}, parts: new Map(), state: 'open' });
    this.ops.push(`create-multipart ${key}`);
    return this.resumeMultipartUpload(key, uploadId);
  }

  /** @param {string} key @param {string} uploadId */
  resumeMultipartUpload(key, uploadId) {
    const bucket = this;
    const open = () => {
      const u = bucket.uploads.get(uploadId);
      if (!u || u.key !== key || u.state !== 'open') throw new Error('NoSuchUpload: the multipart upload does not exist');
      return u;
    };
    return {
      key,
      uploadId,
      /** @param {number} n @param {any} body */
      async uploadPart(n, body) {
        const u = open();
        const data = await toBytes(body);
        const etag = randomBytes(8).toString('hex');
        u.parts.set(n, { data, etag });
        bucket.ops.push(`upload-part ${key} ${n}`);
        return { partNumber: n, etag };
      },
      /** @param {{ partNumber: number, etag: string }[]} parts */
      async complete(parts) {
        const u = open();
        const datas = parts.map((p) => {
          const got = u.parts.get(p.partNumber);
          if (!got || got.etag !== p.etag) throw new Error('InvalidPart: a part is missing or its etag differs');
          return got.data;
        });
        for (let i = 0; i < datas.length - 1; i++) {
          if (datas[i].length < bucket.minPartSize) throw new Error('EntityTooSmall: a part is smaller than the minimum');
          if (datas[i].length !== datas[0].length) throw new Error('InvalidPart: parts are not all the same size');
        }
        if (datas.length > 1 && datas[datas.length - 1].length > datas[0].length) {
          throw new Error('InvalidPart: the last part is larger than the others');
        }
        const total = datas.reduce((a, d) => a + d.length, 0);
        const data = new Uint8Array(total);
        let off = 0;
        for (const d of datas) {
          data.set(d, off);
          off += d.length;
        }
        u.state = 'complete';
        bucket.ops.push(`complete ${key}`);
        return bucket.put(key, data, { httpMetadata: u.httpMetadata });
      },
      async abort() {
        const u = bucket.uploads.get(uploadId);
        if (!u) throw new Error('NoSuchUpload');
        u.state = 'aborted';
        u.parts.clear();
        bucket.ops.push(`abort ${key}`);
      },
    };
  }

  /** Keys under a prefix, for assertions. @param {string} prefix */
  keys(prefix = '') {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}
