// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeWav, floatToInt16, isWav16kMono, resampleLinear } from '../../../src/lib/wav.js';

test('S-10 AC7: encodeWav of 30 s at 16 kHz is 960 044 bytes with a valid RIFF header', () => {
  const wav = encodeWav(new Int16Array(30 * 16_000), 16_000);
  assert.equal(wav.length, 960_044);
  const view = new DataView(wav.buffer);
  const tag = (/** @type {number} */ at) => String.fromCharCode(...wav.subarray(at, at + 4));
  assert.equal(tag(0), 'RIFF');
  assert.equal(view.getUint32(4, true), 960_036);
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint32(28, true), 32_000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(tag(36), 'data');
  assert.equal(view.getUint32(40, true), 960_000);
  assert.equal(isWav16kMono(wav), true);
});

test('encodeWav writes samples little endian', () => {
  const wav = encodeWav(Int16Array.of(1, -2, 32767, -32768), 16_000);
  assert.deepEqual([...wav.subarray(44)], [1, 0, 254, 255, 255, 127, 0, 128]);
});

test('isWav16kMono accepts a file with extra chunks and rejects other formats', () => {
  const good = encodeWav(new Int16Array(10), 16_000);
  assert.equal(isWav16kMono(encodeWav(new Int16Array(10), 48_000)), false);
  assert.equal(isWav16kMono(good.subarray(0, 43)), false);
  assert.equal(isWav16kMono(good.subarray(0, 50)), false, 'truncated data');
  const stereo = good.slice();
  new DataView(stereo.buffer).setUint16(22, 2, true);
  assert.equal(isWav16kMono(stereo), false);
  const eightBit = good.slice();
  new DataView(eightBit.buffer).setUint16(34, 8, true);
  assert.equal(isWav16kMono(eightBit), false);
  const float = good.slice();
  new DataView(float.buffer).setUint16(20, 3, true);
  assert.equal(isWav16kMono(float), false);
  const webm = good.slice();
  webm.set([0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(isWav16kMono(webm), false);
  const odd = good.slice();
  new DataView(odd.buffer).setUint32(40, 9, true);
  assert.equal(isWav16kMono(odd), false);
  // A LIST chunk between fmt and data is skipped.
  const list = new Uint8Array(good.length + 12);
  list.set(good.subarray(0, 36));
  list.set([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4], 36);
  list.set(good.subarray(36), 48);
  assert.equal(isWav16kMono(list), true);
  const noData = good.subarray(0, 36).slice();
  assert.equal(isWav16kMono(noData), false);
  const shortFmt = good.slice();
  new DataView(shortFmt.buffer).setUint32(16, 100_000, true);
  assert.equal(isWav16kMono(shortFmt), false);
});

test('floatToInt16 clips and scales', () => {
  assert.deepEqual([...floatToInt16(Float32Array.of(0, 1, -1, 2, -2, 0.5, -0.5))], [0, 32767, -32768, 32767, -32768, 16384, -16384]);
});

test('resampleLinear keeps a 440 Hz tone at 440 Hz +/- 1 Hz (48 kHz to 16 kHz, 44.1 kHz to 16 kHz)', () => {
  for (const from of [48_000, 44_100]) {
    const seconds = 2;
    const input = Float32Array.from({ length: from * seconds }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / from));
    const out = resampleLinear(input, from, 16_000);
    assert.equal(out.length, 16_000 * seconds);
    let crossings = 0;
    for (let i = 1; i < out.length; i++) if ((out[i - 1] ?? 0) < 0 && (out[i] ?? 0) >= 0) crossings++;
    assert.ok(Math.abs(crossings / seconds - 440) <= 1, `${from}: ${crossings / seconds} Hz`);
  }
});

test('resampleLinear: same rate copies, upsampling interpolates, bad rates throw', () => {
  const x = Float32Array.of(0, 1, 0);
  const same = resampleLinear(x, 16_000, 16_000);
  assert.deepEqual([...same], [0, 1, 0]);
  assert.notEqual(same, x);
  assert.deepEqual([...resampleLinear(Float32Array.of(0, 1), 1, 2)], [0, 0.5, 1, 1]);
  assert.equal(resampleLinear(new Float32Array(0), 48_000, 16_000).length, 0);
  assert.throws(() => resampleLinear(x, 0, 16_000), RangeError);
});
