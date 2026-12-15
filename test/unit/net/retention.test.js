// @ts-check
/** The "remove videos after" calls and fields (contracts 10.3): present on a 0.3 server, absent on 0.2. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApi } from '../../../src/net/api.js';
import { ERR } from '../../../src/shared/protocol.js';
import { parseUsage, parseVideoInfo } from '../../../src/net/validate.js';
import { errorResponse, fakeFetch, json, ME, ORIGIN, OWNER_KEY, videoInfo, VIDEO_ID } from './fixtures.js';

/** @param {typeof fetch} fetchImpl */
const api = (fetchImpl) => createApi({ origin: ORIGIN, ownerKey: OWNER_KEY, fetchImpl, maxRetries: 0, sleep: async () => {} });

test('getSettings: the rule on a 0.3 server; null on a 0.2 server (404), so the setting is hidden', async () => {
  const { fetch } = fakeFetch(() => json({ removeMediaAfterDays: 365 }));
  assert.deepEqual(await api(fetch).getSettings(), { removeMediaAfterDays: 365 });
  const old = fakeFetch(() => errorResponse('E_NOT_FOUND', 404));
  assert.equal(await api(old.fetch).getSettings(), null);
  const bad = fakeFetch(() => json({ removeMediaAfterDays: 7 }));
  await assert.rejects(api(bad.fetch).getSettings(), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_NOT_SHUTTLE);
  const auth = fakeFetch(() => errorResponse('E_AUTH', 401));
  await assert.rejects(api(auth.fetch).getSettings(), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_AUTH);
});

test('setRemoveMediaAfterDays sends only 30, 90, 365 or null', async () => {
  const { fetch, calls } = fakeFetch((c) => json({ removeMediaAfterDays: JSON.parse(String(c.init.body)).removeMediaAfterDays }));
  const a = api(fetch);
  for (const days of /** @type {const} */ ([30, 90, 365, null])) {
    assert.deepEqual(await a.setRemoveMediaAfterDays(days), { removeMediaAfterDays: days });
  }
  assert.deepEqual(calls.map((c) => c.init.body), ['{"removeMediaAfterDays":30}', '{"removeMediaAfterDays":90}', '{"removeMediaAfterDays":365}', '{"removeMediaAfterDays":null}']);
  await assert.rejects(a.setRemoveMediaAfterDays(/** @type {any} */ (7)), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_REJECTED);
  assert.equal(calls.length, 4);
});

test('previewRemoval reads videos and bytes; refuses other periods', async () => {
  const { fetch, calls } = fakeFetch(() => json({ removeMediaAfterDays: 90, videos: 4, bytes: 123 }));
  assert.deepEqual(await api(fetch).previewRemoval(90), { removeMediaAfterDays: 90, videos: 4, bytes: 123 });
  assert.equal(calls[0]?.url, `${ORIGIN}/api/settings/preview?days=90`);
  await assert.rejects(api(fetch).previewRemoval(/** @type {any} */ (1)), (e) => /** @type {any} */ (e).code === ERR.E_SERVER_REJECTED);
});

test('updateVideo accepts keepMedia', async () => {
  const { fetch, calls } = fakeFetch(() => json(videoInfo({ keepMedia: true, mediaRemovedAt: null })));
  const v = await api(fetch).updateVideo(VIDEO_ID, { keepMedia: true });
  assert.equal(v.keepMedia, true);
  assert.equal(calls[0]?.init.body, '{"keepMedia":true}');
});

test('VideoInfo and usage: the new fields are read when present and absent from a 0.2 reply', () => {
  const old = parseVideoInfo(videoInfo(), ORIGIN);
  assert.equal('keepMedia' in old, false);
  assert.equal('mediaRemovedAt' in old, false);
  const next = parseVideoInfo(videoInfo({ keepMedia: false, mediaRemovedAt: '2026-12-10T03:17:00.000Z' }), ORIGIN);
  assert.equal(next.keepMedia, false);
  assert.equal(next.mediaRemovedAt, '2026-12-10T03:17:00.000Z');
  assert.equal(parseVideoInfo(videoInfo({ keepMedia: true, mediaRemovedAt: null }), ORIGIN).mediaRemovedAt, null);
  assert.throws(() => parseVideoInfo(videoInfo({ keepMedia: 'yes' }), ORIGIN), { name: 'BadShape' });
  assert.throws(() => parseVideoInfo(videoInfo({ mediaRemovedAt: 5 }), ORIGIN), { name: 'BadShape' });
  assert.equal('freeableBytes' in parseUsage(ME.usage), false);
  assert.equal(parseUsage({ ...ME.usage, freeableBytes: 99 }).freeableBytes, 99);
  assert.throws(() => parseUsage({ ...ME.usage, freeableBytes: -1 }), { name: 'BadShape' });
});
