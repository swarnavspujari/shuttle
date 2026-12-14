// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLiveUpload } from '../../../src/offscreen/live-upload.js';
import { ERR, ShuttleError } from '../../../src/shared/protocol.js';

/**
 * A fake API and parts store around a file of `bytes` bytes.
 * @param {{ failFirst?: number, failCode?: string }} [o]
 */
function harness(o = {}) {
  /** @type {{ n: number, size: number }[]} */
  const puts = [];
  /** @type {Record<string, any>[]} */
  const completes = [];
  /** @type {any[]} */
  const rows = [];
  /** @type {string[]} */
  const server = [];
  let failures = o.failFirst ?? 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const api = /** @type {any} */ ({
    async putPart(/** @type {string} */ _id, /** @type {string} */ _u, /** @type {number} */ n, /** @type {Blob} */ blob) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
      if (failures > 0) {
        failures -= 1;
        throw new ShuttleError(o.failCode ?? ERR.E_SERVER_UNREACHABLE, 'down');
      }
      puts.push({ n, size: blob.size });
      return { partNumber: n, etag: `e${n}` };
    },
    async completeUpload(/** @type {string} */ _id, /** @type {string} */ _u, /** @type {Record<string, any>} */ body) {
      completes.push(body);
      return { id: 'v' };
    },
    async abortUpload() {},
  });
  const deps = {
    api,
    videoId: 'v_x',
    uploadId: 'u_x',
    partSize: 10,
    readRange: async (/** @type {number} */ start, /** @type {number} */ end) => new Blob([new Uint8Array(end - start)]),
    putPart: async (/** @type {any} */ rec) => void rows.push(rec),
    listParts: async () => rows.slice(),
    deleteParts: async () => void rows.splice(0),
    onServer: (/** @type {string} */ s) => void server.push(s),
    sleep: async () => {},
    random: () => 0,
  };
  return { deps, puts, completes, rows, server, maxInFlight: () => maxInFlight };
}

test('sends full parts while recording, then the short last part and complete', async () => {
  const h = harness();
  const upload = createLiveUpload(h.deps);
  await upload.onSize(25);
  await upload.onSize(25);
  // Full parts only while recording.
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(h.puts.map((p) => p.n).sort(), [1, 2]);
  const info = await upload.finish(25, { durationMs: 1000, width: 2, height: 2 });
  assert.deepEqual(info, { id: 'v' });
  assert.deepEqual(h.puts.map((p) => [p.n, p.size]).sort(), [[1, 10], [2, 10], [3, 5]]);
  assert.deepEqual(h.completes[0], {
    parts: [{ partNumber: 1, etag: 'e1' }, { partNumber: 2, etag: 'e2' }, { partNumber: 3, etag: 'e3' }],
    durationMs: 1000,
    width: 2,
    height: 2,
    bytes: 25,
    final: false,
  });
  assert.equal(upload.sentBytes(), 25);
});

test('never has more than two parts in flight', async () => {
  const h = harness();
  const upload = createLiveUpload(h.deps);
  await upload.onSize(100);
  await upload.finish(100, { durationMs: 1, width: 1, height: 1 });
  assert.equal(h.puts.length, 10);
  assert.ok(h.maxInFlight() <= 2);
});

test('retries after a network error and reports offline, then sending', async () => {
  const h = harness({ failFirst: 2 });
  const upload = createLiveUpload(h.deps);
  await upload.finish(10, { durationMs: 1, width: 1, height: 1 });
  assert.deepEqual(h.puts.map((p) => p.n), [1]);
  assert.deepEqual(h.server, ['offline', 'offline', 'sending']);
});

test('stops for good on a refused owner key (no retries) and finish throws', async () => {
  const h = harness({ failFirst: 5, failCode: ERR.E_SERVER_AUTH });
  const upload = createLiveUpload(h.deps);
  await assert.rejects(upload.finish(10, { durationMs: 1, width: 1, height: 1 }), (e) => e instanceof ShuttleError && e.code === ERR.E_SERVER_AUTH);
  assert.deepEqual(h.server, ['auth']);
  assert.equal(h.puts.length, 0);
});

test('resumes from confirmed parts (after Stop or a crash) and resends a part that grew', async () => {
  const h = harness();
  h.rows.push({ videoId: 'v_x', uploadId: 'u_x', n: 1, etag: 'old1', size: 10 }, { videoId: 'v_x', uploadId: 'u_x', n: 2, etag: 'old2', size: 4 });
  const upload = createLiveUpload(h.deps);
  await upload.finish(20, { durationMs: 1, width: 1, height: 1 });
  // Part 1 is kept; part 2 was sent short and is sent again in full.
  assert.deepEqual(h.puts.map((p) => [p.n, p.size]), [[2, 10]]);
  assert.deepEqual(h.completes[0]?.['parts'], [{ partNumber: 1, etag: 'old1' }, { partNumber: 2, etag: 'e2' }]);
});

test('a job runs one try per part: a sleep that throws ends the upload with the error', async () => {
  const h = harness({ failFirst: 1 });
  const upload = createLiveUpload({
    ...h.deps,
    sleep: async () => {
      throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, 'later');
    },
  });
  await assert.rejects(upload.finish(10, { durationMs: 1, width: 1, height: 1 }), (e) => e instanceof ShuttleError && e.code === ERR.E_SERVER_UNREACHABLE);
});

test('abort tells the server and forgets the parts', async () => {
  const h = harness();
  const upload = createLiveUpload(h.deps);
  await upload.onSize(10);
  await new Promise((r) => setTimeout(r, 10));
  await upload.abort();
  assert.equal(h.rows.length, 0);
});
