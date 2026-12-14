// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTimeMap, placeAudio, placeFrame } from '../../../src/review/materialize-plan.js';

// Trim the first second of 6 s and cut 3-4 s: kept [1, 3] and [4, 6], edited 4 s.
const map = makeTimeMap([
  { startMs: 1000, endMs: 3000 },
  { startMs: 4000, endMs: 6000 },
]);

test('the time map adds up the kept ranges', () => {
  assert.equal(map.durationS, 4);
  assert.equal(map.startS, 1);
  assert.equal(map.endS, 6);
});

test('frames in removed parts are dropped, later frames move earlier', () => {
  assert.equal(placeFrame(map, 0.5, 1 / 30), null);
  assert.equal(placeFrame(map, 3.5, 1 / 30), null);
  assert.deepEqual(placeFrame(map, 1.5, 0.04), { outS: 0.5, durationS: 0.04 });
  const after = placeFrame(map, 4.5, 0.04);
  assert.ok(after && Math.abs(after.outS - 2.5) < 1e-9);
});

test('a frame still on screen when a kept range starts covers that start exactly', () => {
  const p = placeFrame(map, 3.99, 0.04);
  assert.ok(p);
  assert.ok(Math.abs(p.outS - 2) < 1e-9, 'starts at the join');
  assert.ok(Math.abs(p.durationS - 0.03) < 1e-9);
  const q = placeFrame(map, 2.98, 0.04);
  assert.ok(q && Math.abs(q.durationS - 0.02) < 1e-9, 'cut at the start of the cut');
});

test('audio samples are split at the exact frame of a cut', () => {
  // 48 kHz, 1024 frames starting 10 ms before the cut at 3 s.
  const pieces = placeAudio(map, 2.99, 1024, 48_000);
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0]?.startFrame, 0);
  assert.equal(pieces[0]?.endFrame, 480);
  assert.ok(Math.abs((pieces[0]?.outS ?? 0) - 1.99) < 1e-9);
  const across = placeAudio(map, 3.995, 1024, 48_000);
  assert.equal(across.length, 1);
  assert.equal(across[0]?.startFrame, 240);
  assert.ok(Math.abs((across[0]?.outS ?? -1) - 2) < 1e-9);
  assert.deepEqual(placeAudio(map, 3.2, 1024, 48_000), []);
});

test('bad kept lists are refused', () => {
  assert.throws(() => makeTimeMap([]));
  assert.throws(() => makeTimeMap([{ startMs: 5, endMs: 5 }]));
  assert.throws(() => makeTimeMap([{ startMs: 4000, endMs: 5000 }, { startMs: 1000, endMs: 2000 }]));
});
