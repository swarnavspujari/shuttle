// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeOriginal, TINY_BYTES } from '../../../src/lib/original-probe.js';

const track = { codec: 'avc' };

test('a 0-byte original is empty, without reading it', async () => {
  const r = await judgeOriginal({
    size: 0,
    getTrack: async () => { throw new Error('must not read'); },
    getDurationS: async () => 1,
  });
  assert.deepEqual(r, { verdict: 'empty' });
});

test('a file that reads fine but has no video track, or no packets, is empty', async () => {
  assert.deepEqual(await judgeOriginal({ size: 10, getTrack: async () => null, getDurationS: async () => 1 }), { verdict: 'empty' });
  assert.deepEqual(await judgeOriginal({ size: 10, getTrack: async () => track, getDurationS: async () => null }), { verdict: 'empty' });
});

test('a read or parse error is not "nothing recorded": it rejects, so the original is kept', async () => {
  await assert.rejects(judgeOriginal({ size: 50_000, getTrack: async () => { throw new Error('parse'); }, getDurationS: async () => 1 }), /parse/);
  await assert.rejects(judgeOriginal({ size: 50_000, getTrack: async () => track, getDurationS: async () => { throw new Error('read'); } }), /read/);
});

test('a file with a video track that has packets is ok and hands the track back', async () => {
  const r = await judgeOriginal({ size: 10, getTrack: async () => track, getDurationS: async () => 0 });
  assert.deepEqual(r, { verdict: 'ok', track });
});

test('a file too small to hold a frame is empty even when it cannot be read', async () => {
  const parseError = async () => { throw new Error('parse'); };
  assert.deepEqual(await judgeOriginal({ size: 13, getTrack: parseError, getDurationS: async () => 1 }), { verdict: 'empty' });
  assert.deepEqual(await judgeOriginal({ size: TINY_BYTES - 1, getTrack: parseError, getDurationS: async () => 1 }), { verdict: 'empty' });
  await assert.rejects(judgeOriginal({ size: TINY_BYTES, getTrack: parseError, getDurationS: async () => 1 }), /parse/);
});
