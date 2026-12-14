// @ts-check
/**
 * Link-password verifier (13.2). The browser runs PBKDF2-SHA256 (600,000 rounds) and sends the
 * 32-byte derived key; the server stores only base64url(SHA-256(key ‖ PASSWORD_PEPPER)) and
 * checks one SHA-256 with a constant-time compare. No stretching happens on the server.
 */
import { base64url, fromBase64url, sha256, timingSafeEqual, utf8 } from './crypto.js';

/**
 * The pepper bytes: base64url of 32 random bytes as setup makes it; any other string is used as
 * its UTF-8 bytes. Missing or short → null (the server refuses to store or check passwords).
 * @param {string|undefined} pepper
 * @returns {Uint8Array|null}
 */
export function pepperBytes(pepper) {
  if (typeof pepper !== 'string' || pepper.length < 16) return null;
  return fromBase64url(pepper) || utf8(pepper);
}

/**
 * @param {Uint8Array} keyBytes 32 bytes
 * @param {Uint8Array} pepper
 * @returns {Promise<Uint8Array>}
 */
async function digest(keyBytes, pepper) {
  const buf = new Uint8Array(keyBytes.length + pepper.length);
  buf.set(keyBytes, 0);
  buf.set(pepper, keyBytes.length);
  return sha256(buf);
}

/**
 * @param {string} keyB64 base64url of the 32-byte derived key
 * @param {Uint8Array} pepper
 * @returns {Promise<string>} the verifier to store
 */
export async function makeVerifier(keyB64, pepper) {
  const key = fromBase64url(keyB64);
  if (!key || key.length !== 32) throw new Error('bad key');
  return base64url(await digest(key, pepper));
}

/**
 * @param {string} keyB64 the key the browser posted
 * @param {string} verifierB64 stored verifier
 * @param {Uint8Array} pepper
 * @returns {Promise<boolean>}
 */
export async function checkVerifier(keyB64, verifierB64, pepper) {
  const key = fromBase64url(keyB64);
  const stored = fromBase64url(verifierB64);
  if (!key || key.length !== 32 || !stored || stored.length !== 32) return false;
  return timingSafeEqual(await digest(key, pepper), stored);
}
