// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSegmenter } from '../../../src/offscreen/segments.js';

test('cuts the audio into segments with no gap and writes 16 kHz mono WAV', async () => {
  /** @type {{ n: number, wav: Uint8Array, startMs: number, durationMs: number }[]} */
  const written = [];
  const seg = createSegmenter({
    sampleRate: 48_000,
    segmentMs: 1000,
    sink: { write: async (n, wav, startMs, durationMs) => void written.push({ n, wav, startMs, durationMs }) },
  });
  // 2.5 s of a 440 Hz tone in blocks of 4096 samples.
  const total = 48_000 * 2.5;
  for (let at = 0; at < total; at += 4096) {
    const block = new Float32Array(Math.min(4096, total - at));
    for (let i = 0; i < block.length; i += 1) block[i] = 0.5 * Math.sin((2 * Math.PI * 440 * (at + i)) / 48_000);
    seg.push(block);
  }
  await seg.idle();
  assert.deepEqual(written.map((w) => [w.n, w.startMs, w.durationMs]), [[0, 0, 1000], [1, 1000, 1000]]);
  await seg.close();
  assert.deepEqual(written.map((w) => [w.n, w.startMs, w.durationMs]).at(-1), [2, 2000, 500]);
  const wav = /** @type {Uint8Array} */ (written[0]?.wav);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(wav.byteLength, 44 + 16_000 * 2);
  assert.equal(seg.count, 3);
});

test('closing with nothing buffered writes nothing; reset starts again at 0', async () => {
  /** @type {number[]} */
  const ns = [];
  const seg = createSegmenter({ sampleRate: 16_000, segmentMs: 1000, sink: { write: async (n) => void ns.push(n) } });
  await seg.close();
  assert.deepEqual(ns, []);
  seg.push(new Float32Array(8000));
  seg.reset();
  seg.push(new Float32Array(8000));
  await seg.close();
  assert.deepEqual(ns, [0]);
});

test('downmix averages the channels; one channel is passed through', async () => {
  const { downmix } = await import('../../../src/offscreen/segments.js');
  const left = new Float32Array([1, 0.5, -1]);
  const right = new Float32Array([0, 0.5, 1]);
  assert.deepEqual([...downmix([left, right])], [0.5, 0.5, 0]);
  assert.equal(downmix([left]), left);
  assert.equal(downmix([]).length, 0);
});

test('gapSamples fills a gap in the decoded audio with silence, and ignores tiny ones', async () => {
  const { gapSamples } = await import('../../../src/offscreen/segments.js');
  // Audio that starts 0.5 s into the file.
  assert.equal(gapSamples(0.5, 48_000, 0), 24_000);
  // Blocks that follow each other (rounding, a 5 ms jitter, an overlap): no silence.
  assert.equal(gapSamples(1, 48_000, 48_000), 0);
  assert.equal(gapSamples(1.005, 48_000, 48_000), 0);
  assert.equal(gapSamples(0.9, 48_000, 48_000), 0);
  // A 100 ms hole.
  assert.equal(gapSamples(1.1, 48_000, 48_000), 4800);
});
