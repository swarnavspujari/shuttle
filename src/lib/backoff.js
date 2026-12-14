// @ts-check
/**
 * Retry delay (contracts 9.1): min(60 s, 1 s x 2^attempts), plus up to 20% jitter on top.
 * @param {number} attempts Failed tries so far (0 for the first retry).
 * @param {number} random01 A number in [0, 1), injected.
 * @returns {number} Milliseconds, an integer.
 */
export function retryDelay(attempts, random01) {
  const tries = Math.max(0, Math.floor(attempts));
  const base = Math.min(60_000, 1000 * 2 ** Math.min(tries, 20));
  const jitter = Math.min(Math.max(random01, 0), 1) * 0.2;
  return Math.round(base * (1 + jitter));
}
