// @ts-check
/**
 * Transcript segments (section 4.2): the mixed audio of the active recording time, cut into
 * 16 kHz mono 16-bit WAV files of at most 30 s. When 30 000 ms of samples are there, a segment closes
 * in the quietest quarter second of the last 6 s (`quietCut`), so a word is not split between two
 * calls of the transcriber; what comes after the cut starts the next segment. Without a pause in
 * there it closes at 30 s. It also closes at pause and at stop. The sample stream is cut, never restarted, so segments have no gap: the start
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

/** How far back from the limit a pause is looked for, and how long the pause must be. */
const SEARCH_MS = 6000;
const HOP_MS = 50;
const PAUSE_HOPS = 5;
/** A pause is at most this loud next to the louder sound around it (6 dB less than most of it). */
const PAUSE_RATIO = 0.5;

/**
 * Where to cut a full segment: the middle of its quietest 250 ms in the last `searchMs`, or its end
 * when nothing there is quiet (or all of it is).
 * @param {Float32Array} all The samples of the segment.
 * @param {number} sampleRate
 * @param {number} searchMs
 * @returns {number} The number of samples to keep (1 to `all.length`).
 */
export function quietCut(all, sampleRate, searchMs) {
  const hop = Math.round((sampleRate * HOP_MS) / 1000);
  const hops = Math.floor((sampleRate * searchMs) / 1000 / hop);
  const from = all.length - hops * hop;
  if (hops <= PAUSE_HOPS || from <= 0) return all.length;
  // Per hop, so each window's own mean can be taken off: a microphone with a constant offset must
  // not look loud in its pauses.
  /** @type {{ sum: number, squares: number }[]} */
  const parts = [];
  for (let h = 0; h < hops; h += 1) {
    let sum = 0;
    let squares = 0;
    for (let i = from + h * hop; i < from + (h + 1) * hop; i += 1) {
      const v = all[i] ?? 0;
      sum += v;
      squares += v * v;
    }
    parts.push({ sum, squares });
  }
  const size = PAUSE_HOPS * hop;
  /** @type {number[]} */
  const loudness = [];
  let at = 0;
  for (let h = 0; h + PAUSE_HOPS <= hops; h += 1) {
    let sum = 0;
    let squares = 0;
    for (const p of parts.slice(h, h + PAUSE_HOPS)) {
      sum += p.sum;
      squares += p.squares;
    }
    const rms = Math.sqrt(Math.max(0, squares / size - (sum / size) ** 2));
    loudness.push(rms);
    // `<=`: of equal ones the last, so segments stay long.
    if (rms <= (loudness[at] ?? Infinity)) at = h;
  }
  const loud = [...loudness].sort((a, b) => a - b)[Math.floor(loudness.length * 0.9)] ?? 0;
  if (loud < 1e-5 || (loudness[at] ?? 0) > loud * PAUSE_RATIO) return all.length;
  return from + at * hop + Math.round(size / 2);
}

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
  const searchMs = Math.min(SEARCH_MS, segmentMs / 2);
  /** @type {Promise<void>} */
  let writing = Promise.resolve();

  /**
   * Closes the open segment (if it has any samples) and queues its write.
   * @param {boolean} [full] It reached the limit: cut it at a pause, and go on with the rest.
   */
  function cut(full = false) {
    if (samples === 0) return writing;
    let all = new Float32Array(samples);
    let at = 0;
    for (const block of blocks) {
      all.set(block, at);
      at += block.length;
    }
    const keep = full ? quietCut(all, sampleRate, searchMs) : all.length;
    const rest = all.slice(keep);
    all = all.subarray(0, keep);
    const startMs = Math.round((closedSamples / sampleRate) * 1000);
    closedSamples += keep;
    // To the start of the next one, so rounding leaves no gap or overlap either.
    const durationMs = Math.round((closedSamples / sampleRate) * 1000) - startMs;
    const index = n;
    n += 1;
    blocks = rest.length > 0 ? [rest] : [];
    samples = rest.length;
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
        if (samples >= perSegment) void cut(true);
      }
    },
    /** Closes the open segment (pause, stop). @returns {Promise<void>} When all writes finished. */
    close: () => cut(),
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
