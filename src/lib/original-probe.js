// @ts-check
/**
 * Whether a recording's original has anything to show, decided without guessing: `empty` only when
 * the file is 0 bytes, or it was read fine and its video track definitely has no packets.
 * Anything that throws (a parse or read error) is not "nothing recorded": the caller keeps the
 * original and reports a failed preparation instead, so the person can still send or save it.
 * The one exception is a file too small to hold a single frame (under `TINY_BYTES`, such as the
 * bare WebM header a crash in the first second leaves): it is empty even when it cannot be read.
 */

/** No file this small can hold a codec header and one key frame. */
export const TINY_BYTES = 1024;

/**
 * @template T
 * @param {{ size: number, getTrack: () => Promise<T|null>, getDurationS: (track: T) => Promise<number|null> }} o
 *   `getTrack`: the primary video track, null when the file has none. `getDurationS`: its length,
 *   null when it has no packets. Both may reject.
 * @returns {Promise<{ verdict: 'empty' } | { verdict: 'ok', track: T }>} Rejects when a read fails.
 */
export async function judgeOriginal({ size, getTrack, getDurationS }) {
  if (size === 0) return { verdict: 'empty' };
  try {
    const track = await getTrack();
    if (track === null || track === undefined) return { verdict: 'empty' };
    const durationS = await getDurationS(track);
    if (durationS === null) return { verdict: 'empty' };
    return { verdict: 'ok', track };
  } catch (err) {
    if (size < TINY_BYTES) return { verdict: 'empty' };
    throw err;
  }
}
