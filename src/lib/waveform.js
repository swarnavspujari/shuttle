// @ts-check
/**
 * Waveform drawing for the Timeline (contracts 16.6).
 */

/** @param {number} n @returns {string} */
const num = (n) => String(Math.round(n * 100) / 100);

/**
 * SVG path data for a mirrored waveform: one vertical line per column, centred, as tall as the
 * loudest peak in that column. Stroke it; do not fill it.
 * @param {Float32Array} peaks Values from 0 (silent) to 1 (full scale).
 * @param {number} width
 * @param {number} height
 * @returns {string} Path data ("M0 20H100" when there is nothing to draw).
 */
export function peaksToPath(peaks, width, height) {
  const mid = height / 2;
  if (peaks.length === 0 || !(width > 0) || !(height > 0)) return `M0 ${num(mid)}H${num(Math.max(width, 0))}`;
  const columns = Math.max(1, Math.min(Math.floor(width), peaks.length));
  const perColumn = peaks.length / columns;
  const parts = [];
  for (let c = 0; c < columns; c++) {
    const from = Math.floor(c * perColumn);
    const to = Math.max(from + 1, Math.floor((c + 1) * perColumn));
    let peak = 0;
    for (let i = from; i < to && i < peaks.length; i++) peak = Math.max(peak, Math.abs(peaks[i] ?? 0));
    const half = Math.max(0.5, Math.min(1, peak) * mid);
    const x = (c + 0.5) * (width / columns);
    parts.push(`M${num(x)} ${num(mid - half)}V${num(mid + half)}`);
  }
  return parts.join('');
}
