// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasChanges } from '../../../src/lib/edits.js';
import { createServedCopy } from '../../../src/review/served-copy.js';

/** @typedef {import('../../../src/shared/types.js').VideoRecord} VideoRecord */

const NONE = { trimStartMs: 0, trimEndMs: null, cuts: [] };
const TRIM = { trimStartMs: 2000, trimEndMs: null, cuts: [] };
const CUT = { trimStartMs: 2000, trimEndMs: null, cuts: [{ startMs: 3000, endMs: 4000 }] };

/**
 * @param {{ remote?: boolean, status?: string, noticeShown?: boolean, removedAt?: string }} [o]
 */
function scene(o = {}) {
  /** @type {any} */
  let rec = {
    id: 'v_1', kind: 'video', mimeType: 'video/webm;codecs=vp9,opus', durationMs: 6000,
    edits: NONE, editsVersion: 0, finalEditsVersion: 0,
    cutNoticeShown: o.noticeShown ?? false,
    remote: o.remote === false ? null : { link: 'https://s.example/v/x', sentEditsVersion: 0, revoked: false },
  };
  /** @type {any[][]} */
  const calls = [];
  let n = 0;
  const api = {
    /** @param {string} id */
    getVideo: async (id) => (calls.push(['getVideo', id]), { status: o.status ?? 'ready', mediaRemovedAt: o.removedAt ?? null }),
    /** @param {string} id @param {any} body */
    startUpload: async (id, body) => (calls.push(['startUpload', id, body]), { uploadId: `u_${++n}` }),
    /** @param {string} id @param {string} uploadId */
    abortUpload: async (id, uploadId) => void calls.push(['abortUpload', id, uploadId]),
  };
  const db = {
    getVideo: async () => structuredClone(rec),
    /** @param {string} _id @param {(r: VideoRecord) => VideoRecord} fn */
    updateVideo: async (_id, fn) => (rec = fn(structuredClone(rec))),
  };
  const served = createServedCopy({ videoId: 'v_1', db, getApi: async () => api, hasChanges });
  return { served, calls, rec: () => rec };
}

test('T-15: the first trim of a shared video hides the link at once and asks for the notice once', async () => {
  const s = scene();
  assert.equal(await s.served.update(TRIM), 'notice');
  assert.deepEqual(s.calls, [['getVideo', 'v_1'], ['startUpload', 'v_1', { mimeType: 'video/webm', hidePrevious: true }]]);
  assert.deepEqual(s.rec().remote.hide, { uploadId: 'u_1', minVersion: 1 });
  assert.equal(s.rec().cutNoticeShown, true);
  // More changes while hidden: nothing new.
  assert.equal(await s.served.update(CUT), 'none');
  assert.equal(s.calls.length, 2);
});

test('T-15: undoing every edit shows the copy again; the next trim hides it without a second notice', async () => {
  const s = scene();
  await s.served.update(TRIM);
  assert.equal(await s.served.update(NONE), 'shown');
  assert.deepEqual(s.calls.at(-1), ['abortUpload', 'v_1', 'u_1']);
  assert.equal(s.rec().remote.hide, null);
  assert.equal(await s.served.update(CUT), 'hidden');
  assert.deepEqual(s.rec().remote.hide, { uploadId: 'u_2', minVersion: 1 });
});

test('T-15: while another upload already hides the copy (or none is served yet), only the wish is kept for the offscreen document', async () => {
  for (const status of ['processing', 'recording']) {
    const s = scene({ status, noticeShown: true });
    assert.equal(await s.served.update(TRIM), 'hidden');
    assert.deepEqual(s.calls, [['getVideo', 'v_1']]);
    assert.deepEqual(s.rec().remote.hide, { uploadId: null, minVersion: 1 });
    assert.equal(await s.served.update(NONE), 'shown');
    assert.equal(s.calls.length, 1, 'nothing to abort');
  }
});

test('T-15: a video without a link is left alone', async () => {
  const s = scene({ remote: false });
  assert.equal(await s.served.update(TRIM), 'none');
  assert.deepEqual(s.calls, []);
  assert.equal(s.rec().cutNoticeShown, false);
});

test('retention: a video the server removed opens no hiding upload; the page says once that edits stay here', async () => {
  const s = scene({ removedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(await s.served.update(TRIM), 'removed');
  assert.deepEqual(s.calls, [['getVideo', 'v_1']]);
  assert.equal(s.rec().remote.hide ?? null, null);
  assert.equal(s.rec().removedNoticeShown, true);
  // More edits: nothing is asked of the server again, and the notice is not repeated.
  assert.equal(await s.served.update(CUT), 'none');
  assert.equal(s.calls.length, 1);
});

test('retention: the notice for a removed video is said once per video, not once per page', async () => {
  const s = scene({ removedAt: '2026-01-01T00:00:00.000Z' });
  await s.served.update(TRIM);
  const again = createServedCopy({ videoId: 'v_1', db: { getVideo: async () => structuredClone(s.rec()), updateVideo: async (_i, fn) => fn(structuredClone(s.rec())) }, getApi: async () => ({ getVideo: async () => ({ status: 'ready', mediaRemovedAt: 'x' }), startUpload: async () => ({ uploadId: 'u' }), abortUpload: async () => undefined }), hasChanges });
  assert.equal(await again.update(TRIM), 'none');
});
