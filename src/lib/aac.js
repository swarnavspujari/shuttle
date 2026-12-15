// @ts-check
/**
 * Which AAC bitrate this browser can encode, for the tidy pass (src/offscreen/prepare.js) and the
 * render of trimmed videos (src/review/materialize.js), so both ask in the same order.
 * Chrome's AAC encoder on Windows takes 96 kbps and up, not the 64 kbps the recording uses.
 */

import { Quality, canEncodeAudio } from '../../vendor/mediabunny.js';
import { AUDIO_BPS } from '../shared/constants.js';

/** The lowest AAC bitrate every Chrome encodes (Windows: 96, 128, 160 and 192 kbps only). */
export const AAC_MIN_BPS = 96_000;
/** The bitrates to try, in order: the recording's own, then the lowest one Windows takes. */
export const AAC_BITRATES = Object.freeze([AUDIO_BPS, AAC_MIN_BPS]);

/**
 * The first bitrate of `AAC_BITRATES` that `canEncode` accepts, or null (the caller then falls
 * back to Opus, or copies the audio).
 * @param {(bitrate: number) => Promise<boolean>} canEncode A rejection counts as "no".
 * @returns {Promise<number|null>}
 */
export async function firstAacBitrate(canEncode) {
  for (const bitrate of AAC_BITRATES) {
    if (await canEncode(bitrate).catch(() => false)) return bitrate;
  }
  return null;
}

/**
 * The AAC quality to encode `track` with, or null when this browser cannot encode AAC for it.
 * @param {{ numberOfChannels: number, sampleRate: number }} track
 * @param {typeof canEncodeAudio} [probe] Replaced in tests.
 * @returns {Promise<Quality|null>}
 */
export async function aacQualityFor(track, probe = canEncodeAudio) {
  const bitrate = await firstAacBitrate((bps) =>
    probe('aac', { numberOfChannels: track.numberOfChannels, sampleRate: track.sampleRate, quality: new Quality({ bitrate: bps }) }),
  );
  return bitrate === null ? null : new Quality({ bitrate });
}
