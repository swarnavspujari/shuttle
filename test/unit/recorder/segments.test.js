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

const RATE = 16_000;
/**
 * Synthetic speech: words of noisy tone (120 to 400 ms) with short gaps (30 to 80 ms) inside a
 * sentence and a real pause between sentences. Every sample of a word is away from zero.
 * @param {number} ms @param {[number, number][]} pauses Start and end of the pauses, in ms.
 * @param {number} [noise] Level of the room.
 */
function speech(ms, pauses, noise = 0.002) {
  let seed = 7;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const out = new Float32Array((RATE * ms) / 1000);
  let t = 0;
  while (t < ms) {
    const end = t + 120 + random() * 280;
    for (let i = Math.round((t * RATE) / 1000); i < Math.min(out.length, (end * RATE) / 1000); i += 1) out[i] = 0.2 * Math.sin(i / 5) + 0.1 * (random() - 0.5);
    t = end + 30 + random() * 50;
  }
  for (const [a, b] of pauses) out.fill(0, (a * RATE) / 1000, (b * RATE) / 1000);
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i] ?? 0) + noise * (random() - 0.5);
  return out;
}

/** @param {Float32Array} audio @param {number} [block] */
async function cutAll(audio, block = 4096) {
  /** @type {{ n: number, wav: Uint8Array, startMs: number, durationMs: number }[]} */
  const parts = [];
  const seg = createSegmenter({ sampleRate: RATE, sink: { write: async (n, wav, startMs, durationMs) => void parts.push({ n, wav, startMs, durationMs }) } });
  for (let at = 0; at < audio.length; at += block) seg.push(audio.subarray(at, at + block));
  await seg.close();
  return parts;
}

/** @param {{ n: number, wav: Uint8Array, startMs: number, durationMs: number }[]} parts @param {Float32Array} audio */
function checkWhole(parts, audio) {
  let at = 0;
  let bytes = 0;
  parts.forEach((p, i) => {
    assert.equal(p.n, i);
    assert.equal(p.startMs, at, 'no gap and no overlap');
    assert.ok(p.durationMs > 0 && p.durationMs <= 30_000, `part ${i}: ${p.durationMs} ms`);
    assert.ok(p.wav.byteLength <= 1_200_000);
    at += p.durationMs;
    bytes += p.wav.byteLength - 44;
  });
  assert.equal(at, Math.round((audio.length / RATE) * 1000));
  assert.equal(bytes, audio.length * 2, 'every sample is in exactly one part');
  // The same samples in the same order.
  const joined = new Int16Array(audio.length);
  let o = 0;
  for (const p of parts) {
    const pcm = new Int16Array(p.wav.slice(44).buffer);
    joined.set(pcm, o);
    o += pcm.length;
  }
  for (let i = 0; i < audio.length; i += 97) assert.ok(Math.abs((joined[i] ?? 0) / 32_768 - (audio[i] ?? 0)) < 0.001, `sample ${i}`);
}

test('a full part ends in the pause near its limit, not inside a word', async () => {
  // Pauses at 26.4 s and, for the second part (which starts there), at 55 s.
  const audio = speech(70_000, [[26_200, 26_600], [54_800, 55_300]]);
  for (const block of [160, 4096, 200_000]) {
    const parts = await cutAll(audio, block);
    checkWhole(parts, audio);
    const ends = parts.map((p) => p.startMs + p.durationMs);
    assert.equal(parts.length, 3);
    assert.ok((ends[0] ?? 0) > 26_200 && (ends[0] ?? 0) < 26_600, `${ends[0]}`);
    assert.ok((ends[1] ?? 0) > 54_800 && (ends[1] ?? 0) < 55_300, `${ends[1]}`);
  }
});

test('of two pauses the quieter one is used; a pause before the last 6 s is not', async () => {
  const audio = speech(40_000, [[20_000, 21_000], [25_000, 25_400], [28_000, 28_400]]);
  for (let i = (25_000 * RATE) / 1000; i < (25_400 * RATE) / 1000; i += 1) audio[i] = 0.02 * Math.sin(i / 5);
  const parts = await cutAll(audio);
  checkWhole(parts, audio);
  const end = parts[0]?.durationMs ?? 0;
  assert.ok(end > 28_000 && end < 28_400, `${end}`);
});

test('with no pause, with a steady tone and in silence a part ends at exactly 30 s', async () => {
  const tone = new Float32Array(RATE * 65).map((_, i) => 0.3 * Math.sin(i / 7));
  for (const audio of [speech(65_000, []), tone, new Float32Array(RATE * 65), speech(65_000, [[0, 65_000]])]) {
    const parts = await cutAll(audio);
    checkWhole(parts, audio);
    assert.deepEqual(parts.map((p) => p.durationMs), [30_000, 30_000, 5000]);
  }
});

test('pause, stop and start over: the rest after a cut is not lost, and nothing of it comes back', async () => {
  /** @type {[number, number, number][]} */
  const parts = [];
  const seg = createSegmenter({ sampleRate: RATE, sink: { write: async (n, _wav, startMs, durationMs) => void parts.push([n, startMs, durationMs]) } });
  const audio = speech(31_000, [[27_000, 27_400]]);
  seg.push(audio);
  await seg.close();
  const [first, second] = parts;
  assert.ok(first && second);
  assert.equal(second[1], first[2]);
  assert.equal(first[2] + second[2], 31_000);
  // After a pause the clock goes on where it was.
  seg.push(audio.subarray(0, RATE));
  await seg.close();
  assert.deepEqual(parts[2], [2, 31_000, 1000]);
  seg.push(audio);
  seg.reset();
  await seg.idle();
  parts.length = 0;
  seg.push(audio.subarray(0, RATE));
  await seg.close();
  assert.deepEqual(parts, [[0, 0, 1000]]);
});

test('a pause is found in a noisy room, with a constant offset, and for a quiet talker', async () => {
  const pauses = /** @type {[number, number][]} */ ([[26_200, 26_600]]);
  const noisy = speech(40_000, pauses, 0.1);
  const offset = speech(40_000, pauses).map((v) => v + 0.05);
  const quiet = speech(40_000, pauses).map((v) => v * 0.01);
  for (const [name, audio] of /** @type {[string, Float32Array][]} */ ([['noise', noisy], ['offset', offset], ['quiet', quiet]])) {
    const parts = await cutAll(audio);
    checkWhole(parts, audio);
    const end = parts[0]?.durationMs ?? 0;
    assert.ok(end > 26_200 && end < 26_600, `${name}: ${end}`);
  }
});
