// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getApi, uploadParts } from '../../../src/net/api.js';
import { ERR, ShuttleError } from '../../../src/shared/protocol.js';
import { UPLOAD_ID, VIDEO_ID } from './fixtures.js';

/**
 * A fake of the part of the API that `uploadParts` uses.
 * @param {{ state?: 'open'|'complete'|'aborted', parts?: { partNumber: number, etag: string, size: number }[], failOn?: number[], delay?: boolean }} [o]
 */
function fakeApi({ state = 'open', parts = [], failOn = [], delay = false } = {}) {
  /** @type {number[]} */
  const sent = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const api = /** @type {import('../../../src/net/client.js').Api} */ (/** @type {unknown} */ ({
    getUpload: async () => ({ uploadId: UPLOAD_ID, state, parts }),
    putPart: async (/** @type {string} */ _id, /** @type {string} */ _u, /** @type {number} */ n, /** @type {Blob} */ blob) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (delay) await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (failOn.includes(n)) throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, 'down');
      sent.push(n);
      return { partNumber: n, etag: `new-${n}-${blob.size}` };
    },
  }));
  return { api, sent, maxInFlight: () => maxInFlight };
}

/** @param {number} total */
const reader = (total) => {
  /** @type {number[]} */
  const reads = [];
  return {
    reads,
    readPart: async (/** @type {number} */ n, /** @type {number} */ start, /** @type {number} */ end) => {
      reads.push(n);
      return new Blob([new Uint8Array(Math.min(end, total) - start)]);
    },
  };
};

test('contracts 9.1: every part is sent when the server has none, the result is ascending', async () => {
  const f = fakeApi({ delay: true });
  const r = reader(2500);
  const parts = await uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 2500, partSize: 1000, readPart: r.readPart, concurrency: 2 });
  assert.deepEqual(parts, [{ partNumber: 1, etag: 'new-1-1000' }, { partNumber: 2, etag: 'new-2-1000' }, { partNumber: 3, etag: 'new-3-500' }]);
  assert.deepEqual([...f.sent].sort(), ['1', '2', '3'].map(Number));
  assert.ok(f.maxInFlight() <= 2);
  assert.equal(f.maxInFlight(), 2);
});

test('resume: parts the server has with the right size are kept, a part with the wrong size is sent again', async () => {
  const f = fakeApi({ parts: [{ partNumber: 1, etag: 'old-1', size: 1000 }, { partNumber: 2, etag: 'old-2', size: 400 }, { partNumber: 3, etag: 'old-3', size: 500 }] });
  const r = reader(2500);
  const progress = /** @type {number[]} */ ([]);
  const parts = await uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 2500, partSize: 1000, readPart: r.readPart, concurrency: 1, onProgress: (p) => progress.push(p.sentBytes) });
  assert.deepEqual(f.sent, [2]);
  assert.deepEqual(r.reads, [2]);
  assert.deepEqual(parts.map((p) => p.etag), ['old-1', 'new-2-1000', 'old-3']);
  assert.deepEqual(progress, [1500, 2500]);
});

test('resume: nothing to send when the server has everything', async () => {
  const f = fakeApi({ parts: [{ partNumber: 1, etag: 'a', size: 10 }] });
  const r = reader(10);
  assert.deepEqual(await uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 10, partSize: 1000, readPart: r.readPart }), [{ partNumber: 1, etag: 'a' }]);
  assert.deepEqual(f.sent, []);
  assert.deepEqual(await uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 0, partSize: 1000, readPart: r.readPart }), []);
});

test('a failed part stops the others from starting and the error is the part\'s own', async () => {
  const f = fakeApi({ failOn: [2] });
  const r = reader(5000);
  await assert.rejects(
    uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 5000, partSize: 1000, readPart: r.readPart, concurrency: 1 }),
    (e) => /** @type {any} */ (e).code === ERR.E_SERVER_UNREACHABLE,
  );
  assert.deepEqual(f.sent, [1]);
  assert.deepEqual(r.reads, [1, 2]);
});

test('an upload that is not open is refused, and a part of the wrong size is not sent', async () => {
  const r = reader(1000);
  for (const state of /** @type {const} */ (['complete', 'aborted'])) {
    await assert.rejects(
      uploadParts(fakeApi({ state }).api, VIDEO_ID, UPLOAD_ID, { totalBytes: 1000, partSize: 1000, readPart: r.readPart }),
      (e) => /** @type {any} */ (e).code === ERR.E_SERVER_REJECTED,
    );
  }
  const f = fakeApi();
  await assert.rejects(
    uploadParts(f.api, VIDEO_ID, UPLOAD_ID, { totalBytes: 1000, partSize: 1000, readPart: async () => new Blob([new Uint8Array(999)]) }),
    (e) => /** @type {any} */ (e).code === ERR.E_SERVER_REJECTED,
  );
  assert.deepEqual(f.sent, []);
});

test('the signal reaches putPart', async () => {
  const ctl = new AbortController();
  /** @type {AbortSignal|undefined} */
  let seen;
  const api = /** @type {import('../../../src/net/client.js').Api} */ (/** @type {unknown} */ ({
    getUpload: async () => ({ uploadId: UPLOAD_ID, state: 'open', parts: [] }),
    putPart: async (/** @type {string} */ _a, /** @type {string} */ _b, /** @type {number} */ n, /** @type {Blob} */ _c, /** @type {{ signal?: AbortSignal }} */ o) => {
      seen = o.signal;
      return { partNumber: n, etag: 'e' };
    },
  }));
  await uploadParts(api, VIDEO_ID, UPLOAD_ID, { totalBytes: 10, partSize: 1000, readPart: async () => new Blob([new Uint8Array(10)]), signal: ctl.signal });
  assert.equal(seen, ctl.signal);
});

test('contracts 16.7: getApi is null when no server is saved (no browser storage here)', async () => {
  const saved = /** @type {any} */ (globalThis).chrome;
  /** @type {any} */ (globalThis).chrome = { storage: { local: { get: async () => ({}) } } };
  try {
    assert.equal(await getApi(), null);
  } finally {
    /** @type {any} */ (globalThis).chrome = saved;
  }
});
