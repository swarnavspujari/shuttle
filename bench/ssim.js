// @ts-check
/**
 * Shared SSIM math, timestamp schedule and text-crop specifications for the Shuttle recording
 * benchmark. Used both in Node (`bench/run.mjs`) and inside the temporary extension build copy
 * (`src/popup/bench-ssim.js`) for browser-side WebCodecs/mediabunny evaluation.
 */

/**
 * 66 monotonically sorted SOP timeline timestamps (seconds after the t=0 sync flip) spanning all
 * 5 phases of `bench/sop-fixture.html`:
 * - 0–12 s:  Page 1 dense 12 px table + smooth scroll + hover
 * - 12–27 s: Page change #1 -> Onboarding form typed character-by-character
 * - 27–35 s: 5 s modal animation + confirmation toast
 * - 35–40 s: Page change #2 -> SOP runbook + monospace JSON config + scroll
 * - 40–60 s: 20 s completely still screen (spanning two 10 s keyframe intervals)
 */
export const SAMPLE_TIMESTAMPS = Object.freeze([
  // Phase 1: static dense 12 px table (5 frames)
  0.5, 1.0, 1.5, 2.0, 2.5,
  // Phase 1: scroll & row hover (10 frames)
  3.5, 4.2, 5.0, 5.8, 6.5, 7.5, 8.3, 9.5, 10.5, 11.5,
  // Phase 2: page change #1 + form typing (15 frames)
  12.5, 13.2, 14.5, 15.5, 16.5, 17.5, 18.5, 19.5, 20.5, 21.5, 22.5, 23.5, 24.5, 25.5, 26.5,
  // Phase 3: 5 s modal animation + toast (10 frames)
  27.4, 28.0, 28.8, 29.5, 30.2, 31.0, 31.6, 32.5, 33.5, 34.5,
  // Phase 4: page change #2 + runbook scroll (6 frames)
  35.4, 36.2, 37.0, 37.8, 38.6, 39.4,
  // Phase 5: 20 s still screen across two keyframe intervals (20 frames)
  40.5, 41.5, 42.5, 43.5, 44.5, 45.5, 46.5, 47.5, 48.5, 49.5,
  50.5, 51.5, 52.5, 53.5, 54.5, 55.5, 56.5, 57.5, 58.5, 59.3,
]);

/**
 * True when timestamp `s` falls on a settled dense-text frame (no continuous scroll/modal motion).
 * Useful alongside full-timeline SSIM to separate compression blur from framerate temporal hold.
 * @param {number} s
 * @returns {boolean}
 */
export function isSettledTextTime(s) {
  return (
    s <= 2.8 ||
    (s >= 6.1 && s <= 6.9) ||
    (s >= 9.2 && s <= 11.8) ||
    (s >= 12.3 && s <= 13.4) ||
    (s >= 25.6 && s <= 26.8) ||
    (s >= 32.3 && s <= 34.8) ||
    s >= 38.5
  );
}

/**
 * Center of the 24x24 sync indicator square (`left: 12px; top: 12px;`) in 1920x1080 space.
 * Before t=0 the square is blue (#003cf0); from t=0 onward it is orange (#f03c00).
 */
export const SYNC_PROBE = Object.freeze({
  x: 24,
  y: 24,
  refWidth: 1920,
  refHeight: 1080,
});

/**
 * Three 480x240 small-text PNG crops saved per run in `bench/out/crops/` for visual inspection.
 * Coordinates are in 1920x1080 space and scaled proportionally for 1280x720 (`standard`).
 */
export const CROP_SPECS = Object.freeze([
  Object.freeze({
    name: 'crop1-table',
    timeS: 1.5,
    x: 260,
    y: 270,
    width: 480,
    height: 240,
    label: '12px Accounts table (Page 1)',
  }),
  Object.freeze({
    name: 'crop2-form',
    timeS: 25.8,
    x: 260,
    y: 170,
    width: 480,
    height: 240,
    label: '12-13px Typed onboarding form (Page 2)',
  }),
  Object.freeze({
    name: 'crop3-still-code',
    timeS: 55.0,
    x: 260,
    y: 180,
    width: 480,
    height: 240,
    label: '12px Runbook & JSON config (15s into still)',
  }),
]);

/**
 * Standard Wang et al. (2004) luma SSIM over 8x8 blocks (Rec. 709 luma, 8-bit L=255).
 * Returns a score in [0, 1], where 1.0 indicates pixel-identical luma.
 * @param {Uint8ClampedArray|Uint8Array} rgbaA
 * @param {Uint8ClampedArray|Uint8Array} rgbaB
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function computeLumaSSIM(rgbaA, rgbaB, width, height) {
  const C1 = 6.5025; // (0.01 * 255)^2
  const C2 = 58.5225; // (0.03 * 255)^2
  const blockSize = 8;
  const n = blockSize * blockSize;
  const maxX = width - blockSize;
  const maxY = height - blockSize;
  let ssimSum = 0;
  let blocks = 0;

  for (let by = 0; by <= maxY; by += blockSize) {
    for (let bx = 0; bx <= maxX; bx += blockSize) {
      let sumX = 0;
      let sumY = 0;
      let sumX2 = 0;
      let sumY2 = 0;
      let sumXY = 0;

      for (let dy = 0; dy < blockSize; dy += 1) {
        let idx = ((by + dy) * width + bx) * 4;
        for (let dx = 0; dx < blockSize; dx += 1) {
          const x = 0.2126 * rgbaA[idx] + 0.7152 * rgbaA[idx + 1] + 0.0722 * rgbaA[idx + 2];
          const y = 0.2126 * rgbaB[idx] + 0.7152 * rgbaB[idx + 1] + 0.0722 * rgbaB[idx + 2];
          sumX += x;
          sumY += y;
          sumX2 += x * x;
          sumY2 += y * y;
          sumXY += x * y;
          idx += 4;
        }
      }

      const meanX = sumX / n;
      const meanY = sumY / n;
      const varX = Math.max(0, sumX2 / n - meanX * meanX);
      const varY = Math.max(0, sumY2 / n - meanY * meanY);
      const covXY = sumXY / n - meanX * meanY;
      const num = (2 * meanX * meanY + C1) * (2 * covXY + C2);
      const den = (meanX * meanX + meanY * meanY + C1) * (varX + varY + C2);
      ssimSum += num / den;
      blocks += 1;
    }
  }

  return blocks > 0 ? ssimSum / blocks : 0;
}

/**
 * Arithmetic mean of a non-empty numeric array.
 * @param {readonly number[]} values
 * @returns {number}
 */
export function mean(values) {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/**
 * Linear-interpolated percentile `p` in [0, 1] (e.g. `0.05` for 5th percentile).
 * @param {readonly number[]} values
 * @param {number} p
 * @returns {number}
 */
export function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = Math.min(Math.max(p, 0), 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo] ?? 0;
  const frac = pos - lo;
  return (sorted[lo] ?? 0) * (1 - frac) + (sorted[hi] ?? 0) * frac;
}
