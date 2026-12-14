// @ts-check
/** Random identifiers: 128-bit slugs and upload ids from crypto.getRandomValues (T-02, T-25). */
import { base64url, randomBytes } from './crypto.js';

/** @returns {string} 22 base64url chars (16 random bytes) */
export function newSlug() {
  return base64url(randomBytes(16));
}

/** @returns {string} 'u_' + 22 base64url chars */
export function newUploadId() {
  return 'u_' + base64url(randomBytes(16));
}
