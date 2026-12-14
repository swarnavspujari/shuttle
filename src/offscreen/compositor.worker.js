// @ts-check
/**
 * The video path of every recording: passes the captured frames to the recorder with steady,
 * increasing timestamps, and in screen mode draws the camera bubble into them (section 4.1).
 *
 * Why every recording goes through here: MediaRecorder starts the video timeline at the first
 * frame it receives and ends it at the last one. A still tab or screen sends frames only when
 * something changes, so a recording of a still page would start late and end early, and the
 * picture would run ahead of the sound. Here the latest frame is repeated when nothing new came
 * for 100 ms, and one is sent at once when the recorder starts, resumes or stops (`kick`).
 *
 * Frame-driven, never timer-driven: reading either stream wakes the loop. An output frame is made
 * on every screen frame, and on a camera frame when no screen frame made one in the last 33 ms
 * (a still screen sends few frames, but the bubble must keep moving). Comparing with the last
 * screen-made frame, not the last frame of any kind, matters: camera frames arrive with jitter
 * (20 ms, then 46 ms), and a 33 ms gap to the previous camera-made frame would skip a third of
 * them. The latest camera frame is kept and the previous one closed at once. When the generator
 * cannot take more (`desiredSize <= 0`) the frame is dropped, never queued.
 *
 * Timestamps: the screen and the camera each count from their own capture start, so their
 * timestamps cannot be mixed. Every output frame is stamped with this worker's clock when it is
 * made (always greater than the one before), which is the timeline the recorder needs. (Stamping
 * camera-made frames from the screen's timestamps gave files shorter than the recorded time.)
 *
 * Messages in: `{ type: 'start', screen, camera, output, layout, maxWidth, maxHeight }` (streams
 * transferred; `camera` null outside screen mode), `{ type: 'layout', layout }`,
 * `{ type: 'kick', id }`, `{ type: 'stop' }`.
 * Messages out: `{ type: 'camera-lost' }`, `{ type: 'size', width, height }`, `{ type: 'ended' }`,
 * `{ type: 'kicked', id }`.
 */

import { bubbleRect } from '../shared/lib.js';

/** @typedef {{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right', size: 'S'|'M'|'L', hidden: boolean }} Layout */

const MIN_GAP_MS = 33;
/** The latest frame is repeated when no frame was sent for this long. */
const REPEAT_MS = 100;
const RING_PX = 2;

/** @type {VideoFrame|null} */
let screen = null;
/** @type {VideoFrame|null} */
let camera = null;
let cameraLive = false;
/** @type {Layout} */
let layout = { corner: 'bottom-left', size: 'M', hidden: false };
/** @type {WritableStreamDefaultWriter<VideoFrame>|null} */
let writer = null;
/** @type {OffscreenCanvas|null} */
let canvas = null;
/** @type {OffscreenCanvasRenderingContext2D|null} */
let ctx = null;
let maxWidth = 1920;
let maxHeight = 1080;
let lastScreenOutAt = -Infinity;
let lastOutAt = -Infinity;
/** @type {ReturnType<typeof setInterval>|null} */
let heartbeat = null;
let lastTimestamp = -1;
let stopped = false;

/**
 * @param {number} w
 * @param {number} h
 * @returns {{ width: number, height: number }} Size capped to the quality size, even numbers.
 */
function outputSize(w, h) {
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  const even = (/** @type {number} */ v) => Math.max(2, Math.round((v * scale) / 2) * 2);
  return { width: even(w), height: even(h) };
}

/** Draws the camera frame mirrored, cover-cropped, in a circle with a white ring. */
function drawBubble() {
  if (!ctx || !canvas || !camera) return;
  const { x, y, d } = bubbleRect(canvas.width, canvas.height, layout);
  const r = d / 2;
  const cw = camera.displayWidth;
  const ch = camera.displayHeight;
  const side = Math.min(cw, ch);
  const sx = (cw - side) / 2;
  const sy = (ch - side) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + r, y + r, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.translate(x + d, y);
  ctx.scale(-1, 1);
  ctx.drawImage(camera, sx, sy, side, side, 0, 0, d, d);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(x + r, y + r, r - RING_PX / 2, 0, Math.PI * 2);
  ctx.lineWidth = RING_PX;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
}

/**
 * Makes and writes one output frame.
 * @param {boolean} fromScreen True when a screen frame triggered it.
 */
function emit(fromScreen) {
  if (!screen || !writer || stopped) return;
  if ((writer.desiredSize ?? 1) <= 0) return; // backpressure: drop
  const now = performance.now();
  const ts = Math.max(lastTimestamp + 1, Math.round(now * 1000));
  const { width, height } = outputSize(screen.displayWidth, screen.displayHeight);
  // Every output frame is a new picture drawn here. Wrapping the captured frame instead
  // (`new VideoFrame(screen, { timestamp })`) loses repeated frames of a tab capture: the
  // recorder dropped them and a 3 s recording of a still tab came out 0.03 s long.
  if (!canvas || canvas.width !== width || canvas.height !== height) {
    canvas = new OffscreenCanvas(width, height);
    ctx = canvas.getContext('2d', { alpha: false });
    self.postMessage({ type: 'size', width, height });
  }
  ctx?.drawImage(screen, 0, 0, width, height);
  if (cameraLive && camera && !layout.hidden) drawBubble();
  const frame = new VideoFrame(canvas.transferToImageBitmap(), { timestamp: ts });
  lastTimestamp = ts;
  lastOutAt = now;
  if (fromScreen) lastScreenOutAt = now;
  writer.write(frame).catch(() => frame.close());
}

/** @param {ReadableStream<VideoFrame>} stream */
async function readScreen(stream) {
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done || stopped) {
      value?.close();
      break;
    }
    screen?.close();
    screen = value;
    emit(true);
  }
  self.postMessage({ type: 'ended' });
}

/** @param {ReadableStream<VideoFrame>} stream */
async function readCamera(stream) {
  const reader = stream.getReader();
  cameraLive = true;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || stopped) {
        value?.close();
        break;
      }
      camera?.close();
      camera = value;
      if (performance.now() - lastScreenOutAt >= MIN_GAP_MS) emit(false);
    }
  } catch {
    // The camera stream errored: same as unplugged.
  }
  cameraLive = false;
  camera?.close();
  camera = null;
  if (!stopped) self.postMessage({ type: 'camera-lost' });
}

self.onmessage = (event) => {
  const msg = /** @type {Record<string, any>} */ (event.data);
  if (msg['type'] === 'start') {
    maxWidth = msg['maxWidth'];
    maxHeight = msg['maxHeight'];
    layout = msg['layout'];
    writer = /** @type {WritableStream<VideoFrame>} */ (msg['output']).getWriter();
    void readScreen(msg['screen']);
    if (msg['camera']) void readCamera(msg['camera']);
    heartbeat = setInterval(() => {
      if (performance.now() - lastOutAt >= REPEAT_MS) emit(false);
    }, REPEAT_MS / 4);
  } else if (msg['type'] === 'kick') {
    emit(false);
    self.postMessage({ type: 'kicked', id: msg['id'] });
  } else if (msg['type'] === 'layout') {
    layout = msg['layout'];
  } else if (msg['type'] === 'stop') {
    stopped = true;
    if (heartbeat) clearInterval(heartbeat);
    screen?.close();
    camera?.close();
    screen = null;
    camera = null;
    writer?.close().catch(() => undefined);
  }
};
