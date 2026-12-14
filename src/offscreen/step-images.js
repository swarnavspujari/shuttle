// @ts-check
/**
 * Step screenshots (pattern-format 3.4), made here and never in the page:
 * 1. every private field rectangle (CSS px of the top page, inflated by 4 px) is pixelated with
 *    16 device-px blocks, then box-blurred; the original pixels are not kept;
 * 2. the target ring: 3 CSS px `#2357c4` with a 1 px white halo, 4 px outside the box, radius 6;
 * 3. scaled to at most 1 600 CSS px wide, WebP 0.82 (0.6 when over 1 MB).
 */

import { STEP_SHOT_MAX_WIDTH } from '../shared/constants.js';

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

const BLOCK = 16;
const BLUR_PX = 6;
const INFLATE = 4;
const RING = '#2357c4';
const MAX_BYTES = 1024 * 1024;

/**
 * Pixelates and blurs `rects` (device px) in place.
 * @param {OffscreenCanvas} canvas
 * @param {Rect[]} rects
 */
export function blurRects(canvas, rects) {
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  for (const r of rects) {
    const x = Math.max(0, Math.floor(r.x));
    const y = Math.max(0, Math.floor(r.y));
    const w = Math.min(canvas.width - x, Math.ceil(r.x + r.width) - x);
    const h = Math.min(canvas.height - y, Math.ceil(r.y + r.height) - y);
    if (w <= 0 || h <= 0) continue;
    const img = ctx.getImageData(x, y, w, h);
    const px = img.data;
    for (let by = 0; by < h; by += BLOCK) {
      for (let bx = 0; bx < w; bx += BLOCK) {
        const bw = Math.min(BLOCK, w - bx);
        const bh = Math.min(BLOCK, h - by);
        let rs = 0;
        let gs = 0;
        let bs = 0;
        for (let yy = 0; yy < bh; yy += 1) {
          for (let xx = 0; xx < bw; xx += 1) {
            const i = ((by + yy) * w + bx + xx) * 4;
            rs += px[i] ?? 0;
            gs += px[i + 1] ?? 0;
            bs += px[i + 2] ?? 0;
          }
        }
        const n = bw * bh;
        for (let yy = 0; yy < bh; yy += 1) {
          for (let xx = 0; xx < bw; xx += 1) {
            const i = ((by + yy) * w + bx + xx) * 4;
            px[i] = rs / n;
            px[i + 1] = gs / n;
            px[i + 2] = bs / n;
            px[i + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, x, y);
    const blurred = new OffscreenCanvas(w, h);
    const bctx = /** @type {OffscreenCanvasRenderingContext2D} */ (blurred.getContext('2d'));
    bctx.filter = `blur(${BLUR_PX / 2}px)`;
    bctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    ctx.drawImage(blurred, x, y);
  }
}

/**
 * @param {OffscreenCanvasRenderingContext2D} ctx
 * @param {number} x @param {number} y @param {number} w @param {number} h @param {number} r
 */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Blurs a tab capture at once, so the original pixels are not kept: the result is what later
 * steps may reuse.
 * @param {Blob} png The tab capture (device px).
 * @param {{ privateRects: Rect[], viewport: { width: number, height: number } }} o Rectangles in
 *   CSS px of the top page, worked out for this capture.
 * @returns {Promise<ImageBitmap>}
 */
export async function blurCapture(png, { privateRects, viewport }) {
  const bitmap = await createImageBitmap(png);
  const scale = bitmap.width / Math.max(1, viewport.width);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  blurRects(canvas, inflate(privateRects, scale));
  return canvas.transferToImageBitmap();
}

/**
 * @param {Rect[]} rects CSS px.
 * @param {number} scale Device px per CSS px.
 * @returns {Rect[]} Device px, 4 CSS px larger on every side.
 */
function inflate(rects, scale) {
  return rects.map((r) => ({
    x: (r.x - INFLATE) * scale,
    y: (r.y - INFLATE) * scale,
    width: (r.width + 2 * INFLATE) * scale,
    height: (r.height + 2 * INFLATE) * scale,
  }));
}

/**
 * Makes the stored screenshot of one step.
 * @param {Blob|ImageBitmap} source The tab capture (device px), or a capture `blurCapture` made
 *   (not closed here).
 * @param {{ privateRects: Rect[], ring: Rect|null, viewport: { width: number, height: number } }} o
 *   Rectangles in CSS px of the top page.
 * @returns {Promise<Blob>} WebP.
 */
export async function makeStepImage(source, { privateRects, ring, viewport }) {
  const bitmap = source instanceof Blob ? await createImageBitmap(source) : source;
  const width = bitmap.width;
  const scale = width / Math.max(1, viewport.width);
  const canvas = new OffscreenCanvas(width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(bitmap, 0, 0);
  if (source instanceof Blob) bitmap.close();
  blurRects(canvas, inflate(privateRects, scale));
  if (ring && ring.width > 0 && ring.height > 0) {
    const x = (ring.x - 4) * scale;
    const y = (ring.y - 4) * scale;
    const w = (ring.width + 8) * scale;
    const h = (ring.height + 8) * scale;
    roundRect(ctx, x, y, w, h, 6 * scale);
    ctx.lineWidth = 5 * scale;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    roundRect(ctx, x, y, w, h, 6 * scale);
    ctx.lineWidth = 3 * scale;
    ctx.strokeStyle = RING;
    ctx.stroke();
  }
  const cssWidth = width / scale;
  const factor = cssWidth > STEP_SHOT_MAX_WIDTH ? STEP_SHOT_MAX_WIDTH / cssWidth : 1;
  let out = canvas;
  if (factor < 1 || scale > 1) {
    // Stored at CSS size, at most 1 600 px wide.
    const k = Math.min(1, factor) / Math.max(1, scale);
    out = new OffscreenCanvas(Math.max(1, Math.round(canvas.width * k)), Math.max(1, Math.round(canvas.height * k)));
    /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d')).drawImage(canvas, 0, 0, out.width, out.height);
  }
  let blob = await out.convertToBlob({ type: 'image/webp', quality: 0.82 });
  if (blob.size > MAX_BYTES) blob = await out.convertToBlob({ type: 'image/webp', quality: 0.6 });
  return blob;
}
