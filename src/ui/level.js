// @ts-check
/**
 * The maths behind the microphone meter: pure, so it is unit tested. Levels are dBFS (0 is the
 * loudest a sample can be, -60 and below is shown as empty).
 */

export const FLOOR_DB = -60;
/** Under this level for `SILENCE_MS` the popup says "We can't hear you" (screens.md 1.1). */
export const SILENCE_DB = -50;
export const SILENCE_MS = 3000;

/**
 * @param {number} rms Root mean square of the samples, 0 to 1.
 * @returns {number} dBFS, at least `FLOOR_DB`.
 */
export function rmsToDb(rms) {
  if (!(rms > 0)) return FLOOR_DB;
  return Math.max(FLOOR_DB, 20 * Math.log10(rms));
}

/**
 * Speech sits around -30 to -12 dBFS, so the bar scale is curved a little: quiet speech already
 * lights a third of the bars.
 * @param {number} db
 * @returns {number} 0 to 1.
 */
export function dbToFraction(db) {
  if (!Number.isFinite(db) || db <= FLOOR_DB) return 0;
  if (db >= 0) return 1;
  return Math.pow((db - FLOOR_DB) / -FLOOR_DB, 1.6);
}

/**
 * @param {number} fraction 0 to 1.
 * @returns {string} A word for the accessible value.
 */
export function levelWord(fraction) {
  if (fraction < 0.05) return 'No sound';
  if (fraction < 0.3) return 'Quiet';
  if (fraction < 0.85) return 'Good';
  return 'Loud';
}

/** Tells when the level has stayed under a threshold for long enough. */
export class SilenceWatch {
  /**
   * @param {number} [thresholdDb]
   * @param {number} [afterMs]
   */
  constructor(thresholdDb = SILENCE_DB, afterMs = SILENCE_MS) {
    this.thresholdDb = thresholdDb;
    this.afterMs = afterMs;
    /** @type {number|null} */
    this.quietSince = null;
  }

  /**
   * @param {number} db The latest level.
   * @param {number} nowMs Epoch ms (injected so tests need no clock).
   * @returns {boolean} True while it has been quiet for `afterMs` or longer.
   */
  update(db, nowMs) {
    if (db > this.thresholdDb) {
      this.quietSince = null;
      return false;
    }
    this.quietSince ??= nowMs;
    return nowMs - this.quietSince >= this.afterMs;
  }

  reset() {
    this.quietSince = null;
  }
}
