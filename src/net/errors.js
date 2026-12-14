// @ts-check
import { ShuttleError } from '../shared/protocol.js';

/**
 * Typed errors of the server client. Every failure is a `ShuttleError` (contracts 6.1 and 6.2);
 * the extra fields below say what the server answered.
 *
 * @typedef {ShuttleError & { status?: number, serverCode?: string, retryAt?: number|undefined }} NetError
 */

/**
 * @param {string} code One of ERR.
 * @param {string} message Plain English.
 * @param {{ status?: number, serverCode?: string, retryAt?: number }} [extra]
 * @returns {NetError}
 */
export function netError(code, message, extra = {}) {
  /** @type {NetError} */
  const e = new ShuttleError(code, message);
  if (extra.status !== undefined) e.status = extra.status;
  if (extra.serverCode !== undefined) e.serverCode = extra.serverCode;
  if (extra.retryAt !== undefined) e.retryAt = extra.retryAt;
  return e;
}
