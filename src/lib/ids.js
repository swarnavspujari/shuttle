// @ts-check
/**
 * Ids and base64url (contracts 8.2). Randomness is injected: callers pass bytes from
 * `crypto.getRandomValues`.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VIDEO_ID = /^v_[A-Za-z0-9_-]{22}$/;

/**
 * Base64url without padding (RFC 4648 section 5).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64url(bytes) {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = (bytes[i] ?? 0) << 16;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63];
  }
  return out;
}

/**
 * @param {Uint8Array} bytes16 16 random bytes.
 * @returns {string} 'v_' + 22 base64url characters.
 */
export function newVideoId(bytes16) {
  if (bytes16.length !== 16) throw new RangeError('newVideoId needs 16 bytes');
  return `v_${base64url(bytes16)}`;
}

/**
 * @param {Uint8Array} bytes8 8 random bytes.
 * @returns {string} 's_' + the first 10 base64url characters.
 */
export function newStepId(bytes8) {
  if (bytes8.length !== 8) throw new RangeError('newStepId needs 8 bytes');
  return `s_${base64url(bytes8).slice(0, 10)}`;
}

/**
 * @param {unknown} s
 * @returns {boolean}
 */
export function isVideoId(s) {
  return typeof s === 'string' && VIDEO_ID.test(s);
}
