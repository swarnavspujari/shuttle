// @ts-check
/**
 * Renders the edited video: the kept ranges of the original, joined, with everything else gone
 * from the file (contracts 9.4: "exact cuts, not keyframe-snapped").
 *
 * How: Mediabunny reads the original (MP4 or WebM from MediaRecorder), decodes it with WebCodecs,
 * drops the frames and audio inside cuts, moves the rest earlier by the removed time, and encodes
 * again with the same video codec at the source bitrate. H.264 goes into MP4 (also when it was
 * recorded in WebM), with AAC audio when this browser can encode it (Safari plays it; Opus in MP4
 * is the fallback), like the tidy pass (src/offscreen/prepare.js); VP8 and VP9 stay in WebM. Audio samples that straddle a cut are split at
 * the exact audio frame, so sound stays in sync after every cut.
 *
 * Why decode and encode instead of copying packets: a copy can only start at a key frame, and
 * MediaRecorder writes key frames seconds apart, so a copy would keep up to several seconds of a
 * part the person cut out. That content would then be in the sent file. Re-encoding only the
 * frames around each cut ("smart cut") would be faster, but MP4 allows one H.264 configuration per
 * track and the browser's encoder makes a different one than MediaRecorder did, so the joined
 * file would not play everywhere. WebCodecs uses the GPU encoder where there is one.
 *
 * Runs in any extension document with WebCodecs (the review page or the offscreen document).
 */

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from '../../vendor/mediabunny.js';
import { aacQualityFor } from '../lib/aac.js';
import { finalContainerFor } from '../lib/containers.js';
import { AUDIO_BPS } from '../shared/constants.js';
import { makeTimeMap, placeAudio, placeFrame } from './materialize-plan.js';

/** @typedef {{ startMs: number, endMs: number }} Range */
/** @typedef {import('../../vendor/mediabunny.js').AudioSample} AudioSample */
/** @typedef {import('../../vendor/mediabunny.js').VideoSample} VideoSample */
/** @typedef {import('../../vendor/mediabunny.js').StreamTargetChunk} StreamTargetChunk */

/**
 * @typedef {Object} RenderResult
 * @property {Blob|null} blob The file, or null when it was written to `writable`.
 * @property {'video/mp4'|'video/webm'} mimeType The container: MP4 for H.264 (`finalContainerFor`).
 * @property {number} durationMs Edited duration (sum of the kept ranges).
 */

/** Bounds for the video bitrate measured from the original. */
const MIN_VIDEO_BPS = 400_000;
const MAX_VIDEO_BPS = 20_000_000;

/**
 * @param {Blob} original The original recording (`original.mp4` or `original.webm`).
 * @param {Range[]} kept Kept ranges in original milliseconds (`keptRanges()` of the edits).
 * @param {{ signal?: AbortSignal, onProgress?: (fraction: number) => void,
 *   writable?: WritableStream<StreamTargetChunk> }} [options] `writable`: write the file there
 *   (for example an OPFS `createWritable()` stream, which takes positioned writes) instead of
 *   returning a Blob. Use it for long videos, which would not fit in memory.
 * @returns {Promise<RenderResult>}
 */
export async function renderEdited(original, kept, options = {}) {
  const { signal, onProgress, writable } = options;
  signal?.throwIfAborted();
  const map = makeTimeMap(kept);
  const input = new Input({ source: new BlobSource(original), formats: ALL_FORMATS });
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!videoTrack) throw new Error('The original has no video track.');
    const original = (await input.getMimeType()).includes('mp4') ? 'video/mp4' : 'video/webm';
    const mimeType = finalContainerFor(original, videoTrack.codec);
    const isMp4 = mimeType === 'video/mp4';
    const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
    const format = isMp4
      // With `writable` the index goes at the end: 'reserve' needs packet counts known in
      // advance and failed on real recordings ("maximum packet count").
      ? new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' })
      : new WebMOutputFormat();
    const output = new Output({ format, target });

    const videoCodec = await getFirstEncodableVideoCodec(
      unique([videoTrack.codec, ...format.getSupportedVideoCodecs()]),
      { width: videoTrack.displayWidth, height: videoTrack.displayHeight },
    );
    if (!videoCodec) throw new Error('This browser cannot encode video.');
    const stats = await videoTrack.computePacketStats(120);
    // A whole number: the encoder refuses a fractional bitrate, and the average from the stats
    // is fractional for most real recordings ("Couldn't prepare the video").
    const videoBps = Math.round(clamp(stats.averageBitrate || 2_500_000, MIN_VIDEO_BPS, MAX_VIDEO_BPS));

    // AAC for MP4 at the first bitrate this browser encodes (64 kbps, else 96: Chrome on Windows
    // refuses 64); with neither, the usual order below ends in Opus.
    const aacQuality = audioTrack && isMp4 ? await aacQualityFor(audioTrack) : null;
    let audioQuality = new Quality({ bitrate: AUDIO_BPS });
    /** @type {import('../../vendor/mediabunny.js').AudioCodec|null} */
    let audioCodec = null;
    if (audioTrack && aacQuality) {
      audioQuality = aacQuality;
      audioCodec = 'aac';
    } else if (audioTrack) {
      audioCodec = await getFirstEncodableAudioCodec(
        unique([audioTrack.codec, ...format.getSupportedAudioCodecs()]),
        { numberOfChannels: audioTrack.numberOfChannels, sampleRate: audioTrack.sampleRate, quality: audioQuality },
      );
    }

    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      copy: false,
      video: {
        codec: videoCodec,
        quality: new Quality({ bitrate: videoBps }),
        forceTranscode: true,
        // One key frame every 2 s keeps seeking quick on the link page.
        keyFrameInterval: 2,
        process: (sample) => moveFrame(map, sample),
      },
      audio:
        audioTrack && audioCodec
          ? {
              codec: audioCodec,
              quality: audioQuality,
              forceTranscode: true,
              process: (sample) => moveAudio(map, sample),
            }
          : { discard: true },
    });
    if (!conversion.isValid) throw new Error('This video cannot be prepared in this browser.');
    if (onProgress) {
      conversion.onProgress = (fraction) => onProgress(Math.min(Math.max(fraction, 0), 1));
    }
    const abort = () => void conversion.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await conversion.execute();
    } catch (error) {
      if (error instanceof ConversionCanceledError) signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    signal?.throwIfAborted();
    const buffer = target instanceof BufferTarget ? target.buffer : null;
    return {
      blob: buffer ? new Blob([buffer], { type: mimeType }) : null,
      mimeType,
      durationMs: Math.round(map.durationS * 1000),
    };
  } finally {
    input.dispose();
  }
}

/**
 * @param {ReturnType<typeof makeTimeMap>} map
 * @param {VideoSample} sample
 * @returns {VideoSample|null}
 */
function moveFrame(map, sample) {
  const placed = placeFrame(map, sample.timestamp, sample.duration);
  if (!placed) {
    sample.close();
    return null;
  }
  sample.setTimestamp(placed.outS);
  sample.setDuration(placed.durationS);
  return sample;
}

/**
 * @param {ReturnType<typeof makeTimeMap>} map
 * @param {AudioSample} sample
 * @returns {AudioSample[]|null}
 */
function moveAudio(map, sample) {
  const pieces = placeAudio(map, sample.timestamp, sample.numberOfFrames, sample.sampleRate);
  if (pieces.length === 0) {
    sample.close();
    return null;
  }
  const whole = pieces.length === 1 && pieces[0]?.startFrame === 0 &&
    pieces[0]?.endFrame === sample.numberOfFrames;
  if (whole) {
    sample.setTimestamp(/** @type {{ outS: number }} */ (pieces[0]).outS);
    return [sample];
  }
  const out = pieces.map((piece) => {
    const part = sample.trim(piece.startFrame, piece.endFrame);
    part.setTimestamp(piece.outS);
    return part;
  });
  sample.close();
  return out;
}

/** @template T @param {(T|null)[]} list @returns {T[]} */
function unique(list) {
  return /** @type {T[]} */ ([...new Set(list)].filter((item) => item !== null));
}

/** @param {number} n @param {number} lo @param {number} hi @returns {number} */
function clamp(n, lo, hi) {
  return Math.min(Math.max(n, lo), hi);
}
