// @ts-check
/**
 * After Stop and after edits (sections 9.2 and 9.4), with the vendored mediabunny:
 *
 * - `tidy(videoId)`: MediaRecorder output may lack a duration and a seek index (always for WebM;
 *   for MP4 after a crash or a closed control window). It is remuxed to `final.*`, which plays and
 *   seeks everywhere: H.264 goes into MP4 (also when it was recorded in WebM), VP8 and VP9 stay in
 *   WebM. The video is copied, never re-encoded. Opus audio going into MP4 becomes AAC when this
 *   browser can encode AAC (Safari plays Opus in MP4 badly or not at all); otherwise it is copied.
 *   A truncated file is read up to its last complete fragment. A file with nothing to show (empty,
 *   or a video track with no packets) marks the video `failed`; a file that cannot be read stays
 *   as it is and the pass reports E_PREPARE_FAILED (the original is kept). If the AAC transcode
 *   throws, the pass is tried once more with the audio copied as it is.
 * - `render(videoId, signal)`: the edited video (trim, cuts), re-encoded by B5's
 *   `renderEdited()` (src/review/materialize.js) into `final.tmp`, then moved to `final.*`.
 * - `makePoster(videoId)`: `poster.webp`, 640 px wide, the picture 1.5 s in.
 * - `makeWaveform(videoId)`: `waveform.bin`, Float32 peaks, 100 per second of the original.
 * - `readMonoAudio(videoId, onBlock)`: the original's audio as mono blocks (transcript parts of a
 *   video recorded before a server was connected).
 */

import {
  ALL_FORMATS,
  AudioSampleSink,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
} from '../../vendor/mediabunny.js';
import { aacQualityFor } from '../lib/aac.js';
import { judgeOriginal } from '../lib/original-probe.js';
import { extensionOf, finalContainerFor, finalFileName } from '../lib/containers.js';
import { hasChanges, keptRanges } from '../lib/edits.js';
import { ERR, ShuttleError } from '../shared/protocol.js';
import * as db from '../store/db.js';
import * as opfs from '../store/opfs.js';
import { renderEdited } from '../review/materialize.js';
import { downmix, gapSamples } from './segments.js';

/** Files over this size are remuxed straight to disk (index at the end). */
const IN_MEMORY_MAX = 1024 * 1024 * 1024;
const POSTER_WIDTH = 640;
/**
 * A copy of the original's timeline that Chrome can seek in, for the review page. Chrome cannot
 * seek in H.264 recorded in WebM (no index, "PIPELINE_ERROR_DECODE"), so when a render replaces
 * the tidy output (`final.mp4`, the same timeline as the original), that file is kept as this one.
 */
export const PREVIEW_NAME = 'preview.mp4';
const PEAKS_PER_SECOND = 100;

/** @param {string} name @returns {'mp4'|'webm'} */
const extOf = (name) => (name.endsWith('.mp4') ? 'mp4' : 'webm');

/**
 * @param {unknown} cause
 * @returns {ShuttleError}
 */
function prepareFailed(cause) {
  const error = new ShuttleError(ERR.E_PREPARE_FAILED, "Couldn't prepare the video. Your original is safe.");
  error.cause = cause;
  return error;
}

/**
 * Marks a video whose original has nothing to show (`failed`, never `ready`): the review page
 * says so and offers Delete.
 * @param {string} videoId
 * @param {number} bytes
 * @returns {Promise<void>}
 */
async function markFailed(videoId, bytes) {
  await db.updateVideo(videoId, (r) => ({ ...r, state: 'failed', bytes }));
}

/**
 * The audio settings for the remux: Opus going into MP4 becomes AAC when this browser can encode
 * it; anything else is copied.
 * @param {import('../../vendor/mediabunny.js').InputAudioTrack|null} track
 * @param {'video/mp4'|'video/webm'} container The output container.
 * @returns {Promise<import('../../vendor/mediabunny.js').ConversionAudioOptions|undefined>}
 */
async function audioForRemux(track, container) {
  if (!track || container !== 'video/mp4' || track.codec === 'aac') return undefined;
  // The bitrate order (64, then 96 kbps for Chrome on Windows) is shared with the render.
  const quality = await aacQualityFor(track);
  return quality ? { codec: 'aac', quality } : undefined;
}

/**
 * Remuxes `original.*` to `final.*`: the video is copied, never re-encoded (H.264 into MP4).
 * @param {string} videoId
 * @returns {Promise<boolean>} True when `final.*` was written. False when there is nothing to
 *   remux; an empty or unreadable original marks the video `failed`.
 */
export async function tidy(videoId) {
  const rec = await db.getVideo(videoId);
  if (!rec || rec.kind !== 'video') return false;
  const original = await opfs.getFile(videoId, 'original');
  if (!original) return false;
  if (original.size === 0) {
    await markFailed(videoId, 0);
    return false;
  }
  const input = new Input({ source: new BlobSource(original), formats: ALL_FORMATS });
  try {
    // `failed` only when the file is empty or its video definitely has no packets. A read or
    // parse error is a failed preparation instead: the original stays sendable and saveable.
    const probe = await judgeOriginal({
      size: original.size,
      getTrack: () => input.getPrimaryVideoTrack(),
      getDurationS: (track) => track.computeDurationOrNull(),
    });
    if (probe.verdict === 'empty') {
      await markFailed(videoId, original.size);
      return false;
    }
    const videoTrack = probe.track;
    const container = finalContainerFor(extOf(original.name) === 'mp4' ? 'video/mp4' : 'video/webm', videoTrack.codec);
    const ext = extensionOf(container);
    const inMemory = original.size <= IN_MEMORY_MAX;
    const audioTrack = await input.getPrimaryAudioTrack().catch(() => null);
    const audio = await audioForRemux(audioTrack, container);

    /** @param {boolean} transcodeAudio False: the audio is copied as it is. */
    const remux = async (transcodeAudio) => {
      const writable = inMemory ? null : await opfs.openWritable(videoId, 'final.tmp');
      try {
        const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
        const format = ext === 'mp4' ? new Mp4OutputFormat({ fastStart: inMemory ? 'in-memory' : false }) : new WebMOutputFormat();
        const output = new Output({ format, target });
        const conversion = await Conversion.init({
          input, output, tracks: 'primary', showWarnings: false, ...(transcodeAudio && audio ? { audio } : {}),
        });
        if (!conversion.isValid) throw new Error('nothing to remux');
        await conversion.execute();
        if (target instanceof BufferTarget) {
          if (!target.buffer) throw new Error('empty output');
          await opfs.writeFile(videoId, 'final.tmp', new Blob([target.buffer], { type: container }));
        }
      } catch (error) {
        await writable?.abort().catch(() => undefined);
        throw error;
      }
    };
    try {
      await remux(true);
    } catch (error) {
      // The AAC transcode can fail where a plain copy works (an encoder that gives up midway):
      // try once more with the audio copied as it is, before giving up.
      if (!audio) throw error;
      await opfs.deleteFile(videoId, 'final.tmp').catch(() => undefined);
      await remux(false);
    }
    // A final file in the other container (from before an update) would be left behind.
    await opfs.deleteFile(videoId, `final.${ext === 'mp4' ? 'webm' : 'mp4'}`).catch(() => undefined);
    await opfs.moveFile(videoId, 'final.tmp', `final.${ext}`);
    const durationS = await input.computeDuration().catch(() => 0);
    await db.updateVideo(videoId, (r) => ({
      ...r,
      finalMimeType: container,
      finalEditsVersion: hasChanges(r.edits) ? r.finalEditsVersion : 0,
      // A recording cut short only knows its length to the second; the file knows better.
      durationMs: durationS > 0 && r.state === 'recovered' ? Math.round(durationS * 1000) : r.durationMs,
    }));
    return true;
  } catch (error) {
    await opfs.deleteFile(videoId, 'final.tmp').catch(() => undefined);
    throw prepareFailed(error);
  } finally {
    input.dispose();
  }
}

/**
 * Before a render replaces `final.*`: when the original is H.264 in WebM and `final.mp4` is its
 * tidy output, that file becomes `preview.mp4` (moved, not copied), so the review page keeps a
 * copy it can seek in. Kept until the video is deleted.
 * @param {string} videoId
 * @returns {Promise<void>}
 */
async function keepPreview(videoId) {
  const rec = await db.getVideo(videoId);
  // -1: the tidy pass wrote `final.mp4` after the first edit was saved (it keeps the version).
  if (!rec || rec.finalEditsVersion > 0 || rec.finalMimeType !== 'video/mp4') return;
  const original = await opfs.getFile(videoId, 'original');
  if (!original || extOf(original.name) !== 'webm') return;
  if (await opfs.getFile(videoId, PREVIEW_NAME)) return;
  if (!(await opfs.getFile(videoId, 'final.mp4'))) return;
  await opfs.moveFile(videoId, 'final.mp4', PREVIEW_NAME);
}

/**
 * Renders the latest edits into `final.*` (section 9.4). Without changes this is a tidy pass.
 * @param {string} videoId
 * @param {AbortSignal} signal Aborted when newer edits arrive.
 * @returns {Promise<{ version: number }>} The `editsVersion` that `final.*` now shows.
 */
export async function render(videoId, signal) {
  const rec = await db.getVideo(videoId);
  if (!rec) throw new ShuttleError(ERR.E_NOT_FOUND, 'This video is not on this computer.');
  const version = rec.editsVersion;
  if (!hasChanges(rec.edits)) {
    await tidy(videoId);
    await db.updateVideo(videoId, (r) => ({ ...r, finalEditsVersion: 0 }));
    return { version };
  }
  const original = await opfs.getFile(videoId, 'original');
  if (!original) throw new ShuttleError(ERR.E_NOT_FOUND, 'The original file is missing.');
  /** @type {'video/mp4'|'video/webm'} */
  let container;
  try {
    const kept = keptRanges(rec.edits, rec.durationMs);
    if (original.size <= IN_MEMORY_MAX) {
      // In memory, with the index at the start (plays at once from the link).
      const result = await renderEdited(original, kept, { signal });
      signal.throwIfAborted();
      if (!result.blob) throw new Error('empty output');
      container = result.mimeType;
      await opfs.writeFile(videoId, 'final.tmp', result.blob);
    } else {
      const writable = await opfs.openWritable(videoId, 'final.tmp');
      container = (await renderEdited(original, kept, { signal, writable })).mimeType;
    }
    signal.throwIfAborted();
    const ext = extensionOf(container);
    await keepPreview(videoId);
    await opfs.deleteFile(videoId, `final.${ext === 'mp4' ? 'webm' : 'mp4'}`).catch(() => undefined);
    await opfs.moveFile(videoId, 'final.tmp', `final.${ext}`);
  } catch (error) {
    await opfs.deleteFile(videoId, 'final.tmp').catch(() => undefined);
    if (signal.aborted) throw error;
    throw prepareFailed(error);
  }
  await db.updateVideo(videoId, (r) => ({ ...r, finalMimeType: container, finalEditsVersion: version }));
  return { version };
}

/**
 * The video file that shows the current edits: `final.*` when it is current, else the original.
 * @param {string} videoId
 * @returns {Promise<File|null>}
 */
export async function currentFile(videoId) {
  const rec = await db.getVideo(videoId);
  if (!rec) return null;
  if (rec.finalEditsVersion >= 0) {
    const final = await opfs.getFile(videoId, finalFileName(rec));
    if (final) return final;
  }
  return opfs.getFile(videoId, 'original');
}

/**
 * `poster.webp`: the picture on screen 1.5 s in (or near the end of a shorter video), 640 px wide.
 * A recorded tab only produces a frame when something changes, so the picture shown at exactly 1 s
 * is often still the first frame (a blank page, a timer at 00:00). 1.5 s is past the first change.
 * @param {string} videoId
 * @returns {Promise<Blob|null>}
 */
export async function makePoster(videoId) {
  const file = await currentFile(videoId);
  if (!file) return null;
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const height = Math.max(2, Math.round((POSTER_WIDTH * track.displayHeight) / Math.max(1, track.displayWidth)));
    const sink = new CanvasSink(track, { width: POSTER_WIDTH, height, fit: 'fill' });
    const start = await track.getFirstTimestamp();
    const end = await track.computeDuration();
    const wrapped = (await sink.getCanvas(Math.min(start + 1.5, Math.max(start, end - 0.05)))) ?? (await sink.getCanvas(start));
    if (!wrapped) return null;
    const out = new OffscreenCanvas(POSTER_WIDTH, height);
    /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d')).drawImage(wrapped.canvas, 0, 0, POSTER_WIDTH, height);
    let blob = await out.convertToBlob({ type: 'image/webp', quality: 0.8 });
    if (blob.size > 500 * 1024) blob = await out.convertToBlob({ type: 'image/webp', quality: 0.5 });
    await opfs.writeFile(videoId, 'poster.webp', blob);
    return blob;
  } finally {
    input.dispose();
  }
}

/**
 * `waveform.bin`: the loudest absolute sample in each 10 ms of the original (Float32, 100 a second).
 * @param {string} videoId
 * @returns {Promise<boolean>}
 */
export async function makeWaveform(videoId) {
  const original = await opfs.getFile(videoId, 'original');
  if (!original) return false;
  const input = new Input({ source: new BlobSource(original), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return false;
    const duration = await input.computeDuration();
    const peaks = new Float32Array(Math.max(1, Math.ceil(duration * PEAKS_PER_SECOND)));
    const sink = new AudioSampleSink(track);
    for await (const sample of sink.samples()) {
      const frames = sample.numberOfFrames;
      const data = new Float32Array(frames);
      sample.copyTo(data, { planeIndex: 0, format: 'f32-planar' });
      const rate = sample.sampleRate;
      const t0 = sample.timestamp;
      for (let i = 0; i < frames; i += 1) {
        const slot = Math.floor((t0 + i / rate) * PEAKS_PER_SECOND);
        if (slot < 0 || slot >= peaks.length) continue;
        const v = Math.abs(data[i] ?? 0);
        if (v > (peaks[slot] ?? 0)) peaks[slot] = v;
      }
      sample.close();
    }
    await opfs.writeFile(videoId, 'waveform.bin', new Blob([peaks.buffer]));
    return true;
  } finally {
    input.dispose();
  }
}

/**
 * Decodes the audio of `original.*` and hands it over as mono blocks in file order, with silence
 * where the track has a gap, so a sample's position is its time in the file.
 * @param {string} videoId
 * @param {(block: Float32Array, sampleRate: number) => void} onBlock
 * @param {() => boolean} [stop] Checked between blocks: true ends the reading early.
 * @returns {Promise<boolean>} False when the file has no audio.
 */
export async function readMonoAudio(videoId, onBlock, stop = () => false) {
  const original = await opfs.getFile(videoId, 'original');
  if (!original) return false;
  const input = new Input({ source: new BlobSource(original), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return false;
    const sink = new AudioSampleSink(track);
    let rate = 0;
    let pushed = 0;
    for await (const sample of sink.samples()) {
      try {
        if (stop()) break;
        rate ||= sample.sampleRate;
        // A track that changes its rate midway is read at its first rate (it does not happen with
        // the files Chrome records).
        if (sample.sampleRate !== rate) continue;
        const frames = sample.numberOfFrames;
        /** @type {Float32Array[]} */
        const planes = [];
        for (let c = 0; c < sample.numberOfChannels; c += 1) {
          const plane = new Float32Array(frames);
          sample.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
          planes.push(plane);
        }
        const gap = gapSamples(sample.timestamp, rate, pushed);
        if (gap > 0) {
          onBlock(new Float32Array(gap), rate);
          pushed += gap;
        }
        onBlock(downmix(planes), rate);
        pushed += frames;
      } finally {
        sample.close();
      }
    }
    return rate > 0;
  } finally {
    input.dispose();
  }
}
