// @ts-check
import { PASSWORD_ALPHABET, PASSWORD_LENGTH } from '../shared/constants.js';
import { base64url } from './ids.js';

/**
 * Link passwords (contracts 13.2). The slow key stretching runs here, in the browser; the server
 * only ever sees the derived key. `SubtleCrypto` and the random source are passed in.
 */

/**
 * @typedef {Object} LinkKey What the extension sends as `link.password` and `PATCH` `password`.
 * @property {string} salt base64url of 16 bytes
 * @property {number} iterations
 * @property {string} key base64url of 32 bytes
 */

/**
 * The form of a password that is hashed: Unicode NFC, white space and dashes removed, lower case.
 * "K7M2-X9QP-4TFA" and "k7m2x9qp4tfa" are the same password.
 * @param {string} p
 * @returns {string}
 */
export function normalizePassword(p) {
  return String(p).normalize('NFC').replace(/[\s-]/g, '').toLowerCase();
}

/**
 * @param {string} p
 * @returns {boolean} True when the normalized password has 8 to 128 characters.
 */
export function isValidPassword(p) {
  const n = Array.from(normalizePassword(p)).length;
  return n >= 8 && n <= 128;
}

/**
 * A new password of 12 characters from `PASSWORD_ALPHABET` (about 59 bits), by rejection
 * sampling, so every character is equally likely.
 * @param {(n: number) => Uint8Array} randomBytes Like `crypto.getRandomValues` on a new array.
 * @returns {string} Without dashes ("k7m2x9qp4tfa"); show it with `formatPassword`.
 */
export function generatePassword(randomBytes) {
  const size = PASSWORD_ALPHABET.length;
  const limit = 256 - (256 % size);
  let out = '';
  while (out.length < PASSWORD_LENGTH) {
    const bytes = randomBytes(PASSWORD_LENGTH * 2);
    if (bytes.length === 0) throw new RangeError('randomBytes returned no bytes');
    for (const b of bytes) {
      if (b < limit && out.length < PASSWORD_LENGTH) out += PASSWORD_ALPHABET[b % size];
    }
  }
  return out;
}

/**
 * Groups of four for people: "k7m2-x9qp-4tfa".
 * @param {string} p
 * @returns {string}
 */
export function formatPassword(p) {
  return (normalizePassword(p).match(/.{1,4}/gu) ?? []).join('-');
}

/**
 * PBKDF2-SHA256 of the normalized password: 32 bytes.
 * @param {string} password
 * @param {Uint8Array} saltBytes 16 random bytes made by the extension.
 * @param {number} iterations 600 000 in production (the server refuses other values).
 * @param {SubtleCrypto} subtle
 * @returns {Promise<LinkKey>}
 */
export async function deriveLinkKey(password, saltBytes, iterations, subtle) {
  if (!isValidPassword(password)) throw new RangeError('A password has 8 to 128 characters.');
  if (!Number.isInteger(iterations) || iterations < 1) throw new RangeError('iterations must be a positive integer');
  const material = await subtle.importKey(
    'raw',
    new TextEncoder().encode(normalizePassword(password)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(saltBytes), iterations },
    material,
    256,
  );
  return { salt: base64url(saltBytes), iterations, key: base64url(new Uint8Array(bits)) };
}
