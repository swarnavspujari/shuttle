// @ts-check
/**
 * Multipart upload arithmetic (contracts 9.1). Part numbers start at 1.
 */

/**
 * Byte range of part `n` in the file: `[start, end)`. Pass `totalBytes` to cut the last part short.
 * @param {number} n 1-based part number.
 * @param {number} partSize
 * @param {number} [totalBytes]
 * @returns {{ start: number, end: number }}
 */
export function partRange(n, partSize, totalBytes) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('part numbers start at 1');
  const start = (n - 1) * partSize;
  const end = n * partSize;
  return { start, end: totalBytes === undefined ? end : Math.min(end, Math.max(start, totalBytes)) };
}

/**
 * How many parts a file of `bytes` has (the last one may be short).
 * @param {number} bytes
 * @param {number} partSize
 * @returns {number}
 */
export function partCount(bytes, partSize) {
  return bytes > 0 ? Math.ceil(bytes / partSize) : 0;
}

/**
 * How many full parts of a growing file can be sent now.
 * @param {number} bytes
 * @param {number} partSize
 * @returns {number}
 */
export function fullPartsAvailable(bytes, partSize) {
  return bytes > 0 ? Math.floor(bytes / partSize) : 0;
}
