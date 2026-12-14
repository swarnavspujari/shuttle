// @ts-check
/**
 * Transcript segments (section 4.2): the mixed audio of the active recording time, cut into
 * 16 kHz mono 16-bit WAV files of about 30 s. A segment closes after 30 000 ms of samples, at
 * pause and at stop. The sample stream is cut, never restarted, so segments have no gap: the start
 * of segment n is the summed length of segments 0…n-1 on the active clock.
 *
 * Samples are kept at the context rate and resampled once per segment (resampling block by block
 * would add an error at every block edge).
 */

import { PCM_SAMPLE_RATE, SEGMENT_MS } from '../shared/constants.js';
import { encodeWav, floatToInt16, resampleLinear } from '../shared/lib.js';

/**
 * @typedef {Object} SegmentSink
 * @property {(n: number, wav: Uint8Array, startMs: number, durationMs: number) => Promise<void>} write
 */

/**
 * @param {{ sampleRate: number, sink: SegmentSink, segmentMs?: number }} o
 */
export function createSegmenter({ sampleRate, sink, segmentMs = SEGMENT_MS }) {
  /** @type {Float32Array[]} */
  let blocks = [];
  let samples = 0;
  let n = 0;
  /** Samples in closed segments (the active clock position of the open segment, in samples). */
  let closedSamples = 0;
  const perSegment = Math.round((sampleRate * segmentMs) / 1000);
  /** @type {Promise<void>} */
  let writing = Promise.resolve();

  /** Closes the open segment (if it has any samples) and queues its write. */
  function close() {
    if (samples === 0) return writing;
    const all = new Float32Array(samples);
    let at = 0;
    for (const block of blocks) {
      all.set(block, at);
      at += block.length;
    }
    const startMs = Math.round((closedSamples / sampleRate) * 1000);
    const durationMs = Math.round((samples / sampleRate) * 1000);
    const index = n;
    n += 1;
    closedSamples += samples;
    blocks = [];
    samples = 0;
    const pcm = floatToInt16(resampleLinear(all, sampleRate, PCM_SAMPLE_RATE));
    const wav = encodeWav(pcm, PCM_SAMPLE_RATE);
    writing = writing.then(() => sink.write(index, wav, startMs, durationMs));
    return writing;
  }

  return {
    /** @param {Float32Array} block Mono samples at `sampleRate`. */
    push(block) {
      let offset = 0;
      while (offset < block.length) {
        const room = perSegment - samples;
        const take = Math.min(room, block.length - offset);
        blocks.push(block.subarray(offset, offset + take));
        samples += take;
        offset += take;
        if (samples >= perSegment) void close();
      }
    },
    /** Closes the open segment (pause, stop). @returns {Promise<void>} When all writes finished. */
    close,
    /** Drops what is buffered and starts again at segment 0 (start over). */
    reset() {
      blocks = [];
      samples = 0;
      n = 0;
      closedSamples = 0;
    },
    /** @returns {Promise<void>} Resolves when every queued write has finished. */
    idle() {
      return writing;
    },
    get count() {
      return n;
    },
  };
}

/** @typedef {ReturnType<typeof createSegmenter>} Segmenter */

/**
 * One mono block from the channels of decoded audio: the mean of the channels, sample by sample.
 * @param {Float32Array[]} planes One array per channel, all the same length.
 * @returns {Float32Array}
 */
export function downmix(planes) {
  const first = planes[0];
  if (!first) return new Float32Array(0);
  if (planes.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const plane of planes) {
    for (let i = 0; i < out.length; i += 1) out[i] = (out[i] ?? 0) + (plane[i] ?? 0);
  }
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i] ?? 0) / planes.length;
  return out;
}

/**
 * Silence to add before a decoded block so the samples stay on the file's clock: the block starts
 * at `timestampS`, and `pushed` samples came before it. A small overlap or a gap under 10 ms is
 * ignored (decoders round block times).
 * @param {number} timestampS
 * @param {number} sampleRate
 * @param {number} pushed
 * @returns {number} Samples of silence (0 or more).
 */
export function gapSamples(timestampS, sampleRate, pushed) {
  const at = Math.round(timestampS * sampleRate);
  const gap = at - pushed;
  return gap > sampleRate / 100 ? gap : 0;
}
