// @ts-check
/**
 * Pure timing for rendering an edited video (contracts 9.4): which parts of each decoded frame
 * or audio sample survive the edit list, and where they land on the edited timeline.
 *
 * Times here are seconds (the unit of the media library). Kept ranges come in milliseconds of the
 * original timeline (the shape `keptRanges()` returns), sorted and not overlapping.
 */

/** @typedef {{ startMs: number, endMs: number }} Range */

/**
 * @typedef {Object} Placement One piece of a sample that is kept.
 * @property {number} fromS Original time where the piece starts (inside the sample).
 * @property {number} toS Original time where the piece ends.
 * @property {number} outS Edited time where the piece starts.
 */

/** A frame that overlaps a kept range by less than this is treated as outside it (float noise). */
const EPSILON_S = 1e-6;

/**
 * @param {Range[]} kept
 * @returns {{ startS: number, endS: number, durationS: number, ranges: { startS: number, endS: number, outS: number }[] }}
 */
export function makeTimeMap(kept) {
  if (kept.length === 0) throw new RangeError('Nothing is kept: an edit must keep at least 1 s.');
  /** @type {{ startS: number, endS: number, outS: number }[]} */
  const ranges = [];
  let out = 0;
  for (const range of kept) {
    const startS = range.startMs / 1000;
    const endS = range.endMs / 1000;
    if (!(endS > startS)) throw new RangeError('A kept range must have a positive length.');
    const last = ranges.at(-1);
    if (last && startS < last.endS) throw new RangeError('Kept ranges must be sorted and apart.');
    ranges.push({ startS, endS, outS: out });
    out += endS - startS;
  }
  return {
    startS: /** @type {number} */ (ranges[0]?.startS),
    endS: /** @type {number} */ (ranges.at(-1)?.endS),
    durationS: out,
    ranges,
  };
}

/**
 * The kept pieces of a sample that covers [timestampS, timestampS + durationS) on the original
 * timeline. A frame that starts before a kept range but is still on screen when it starts gives a
 * piece that starts exactly at the range start, so every edited instant shows the right frame.
 * @param {ReturnType<typeof makeTimeMap>} map
 * @param {number} timestampS
 * @param {number} durationS
 * @returns {Placement[]}
 */
export function placeSample(map, timestampS, durationS) {
  const endS = timestampS + Math.max(durationS, 0);
  /** @type {Placement[]} */
  const pieces = [];
  for (const range of map.ranges) {
    if (range.startS >= endS - EPSILON_S && durationS > 0) break;
    const fromS = Math.max(timestampS, range.startS);
    const toS = durationS > 0 ? Math.min(endS, range.endS) : fromS;
    const inside =
      durationS > 0
        ? toS - fromS > EPSILON_S
        : timestampS >= range.startS - EPSILON_S && timestampS < range.endS - EPSILON_S;
    if (inside) pieces.push({ fromS, toS, outS: range.outS + (fromS - range.startS) });
  }
  return pieces;
}

/**
 * Where a video frame goes. A frame keeps one image, so it gets at most one placement: the first
 * kept piece. (A frame that spans a whole cut, longer than the cut itself, shows on one side only.)
 * @param {ReturnType<typeof makeTimeMap>} map
 * @param {number} timestampS
 * @param {number} durationS
 * @returns {{ outS: number, durationS: number } | null}
 */
export function placeFrame(map, timestampS, durationS) {
  const piece = placeSample(map, timestampS, durationS)[0];
  if (!piece) return null;
  const whole = piece.fromS === timestampS && piece.toS === timestampS + durationS;
  return { outS: piece.outS, durationS: whole ? durationS : Math.max(piece.toS - piece.fromS, 0) };
}

/**
 * Frame indices for cutting an audio sample into its kept pieces.
 * @param {ReturnType<typeof makeTimeMap>} map
 * @param {number} timestampS
 * @param {number} frames Number of audio frames in the sample.
 * @param {number} sampleRate
 * @returns {{ startFrame: number, endFrame: number, outS: number }[]}
 */
export function placeAudio(map, timestampS, frames, sampleRate) {
  const pieces = placeSample(map, timestampS, frames / sampleRate);
  return pieces
    .map((piece) => {
      const startFrame = Math.max(0, Math.round((piece.fromS - timestampS) * sampleRate));
      const endFrame = Math.min(frames, Math.round((piece.toS - timestampS) * sampleRate));
      return { startFrame, endFrame, outS: piece.outS };
    })
    .filter((piece) => piece.endFrame > piece.startFrame);
}
