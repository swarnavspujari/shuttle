// @ts-check
/**
 * Film frames for the timeline: one picture every 10% of the video, read from the local file.
 */

import { ALL_FORMATS, BlobSource, CanvasSink, Input } from '../../vendor/mediabunny.js';

/**
 * @param {Blob} file
 * @param {number} durationMs
 * @param {number} [count]
 * @returns {Promise<HTMLCanvasElement[]>} Empty when the file cannot be read.
 */
export async function filmFrames(file, durationMs, count = 10) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const sink = new CanvasSink(track, { width: 192, height: 108, fit: 'cover' });
    const step = durationMs / count;
    const times = Array.from({ length: count }, (_, i) => (i * step + step / 2) / 1000);
    /** @type {HTMLCanvasElement[]} */
    const out = [];
    for await (const wrapped of sink.canvasesAtTimestamps(times)) {
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 108;
      if (wrapped) canvas.getContext('2d')?.drawImage(wrapped.canvas, 0, 0);
      out.push(canvas);
    }
    return out;
  } catch {
    return [];
  } finally {
    input.dispose();
  }
}
