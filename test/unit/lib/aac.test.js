// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AAC_BITRATES, aacQualityFor, firstAacBitrate } from '../../../src/lib/aac.js';

test('the AAC bitrates are tried in order: 64 kbps, then 96 kbps', () => {
  assert.deepEqual([...AAC_BITRATES], [64_000, 96_000]);
});

test('firstAacBitrate takes the first bitrate the browser encodes, in order', async () => {
  /** @type {number[]} */
  const asked = [];
  const only = (/** @type {number[]} */ ok) => async (/** @type {number} */ bps) => {
    asked.push(bps);
    return ok.includes(bps);
  };
  assert.equal(await firstAacBitrate(only([64_000, 96_000])), 64_000);
  assert.deepEqual(asked, [64_000], 'stops at the first that works');
  asked.length = 0;
  assert.equal(await firstAacBitrate(only([96_000])), 96_000, 'Chrome on Windows: 64 is refused, 96 works');
  assert.deepEqual(asked, [64_000, 96_000]);
  assert.equal(await firstAacBitrate(only([])), null, 'neither: the caller falls back to Opus or a copy');
  assert.equal(await firstAacBitrate(async () => { throw new Error('boom'); }), null, 'a rejected probe counts as no');
});

test('aacQualityFor asks about the track (channels, rate) and returns a Quality for the bitrate found', async () => {
  /** @type {any[]} */
  const calls = [];
  const probe = /** @type {any} */ (async (/** @type {string} */ codec, /** @type {any} */ cfg) => {
    calls.push([codec, cfg.numberOfChannels, cfg.sampleRate]);
    return calls.length === 2; // 64 kbps refused, 96 accepted
  });
  const quality = await aacQualityFor({ numberOfChannels: 2, sampleRate: 48_000 }, probe);
  assert.ok(quality);
  assert.deepEqual(calls, [['aac', 2, 48_000], ['aac', 2, 48_000]]);
  assert.equal(await aacQualityFor({ numberOfChannels: 1, sampleRate: 48_000 }, /** @type {any} */ (async () => false)), null);
});
