// @ts-check
/**
 * Sending messages (sections 1.1 and 5 of docs/contracts.md). This file only sends. Receivers
 * live in `src/sw/`, `src/offscreen/` and the page scripts, and each starts with `routeCheck`.
 */

import { ERR, MSG, ShuttleError, TARGET, makeMessage } from './protocol.js';

/**
 * Sends one message and returns the data of the reply.
 * @param {'sw'|'offscreen'|'page'} target One of TARGET.
 * @param {string} type One of MSG.
 * @param {Record<string, unknown>} [fields]
 * @param {{ tabId?: number, frameId?: number }} [to] Required for target 'page': which tab (and
 *   frame) gets the message. The service worker sends these with `chrome.tabs.sendMessage`.
 * @returns {Promise<Record<string, unknown>>} The reply without `ok`.
 * @throws {ShuttleError} With the code of the reply when it is `{ ok: false }`, or `E_INTERNAL`
 *   when nobody answered.
 */
export async function send(target, type, fields = {}, to = {}) {
  const message = makeMessage(target, type, fields);
  /** @type {unknown} */
  let reply;
  try {
    if (target === TARGET.PAGE) {
      if (typeof to.tabId !== 'number') {
        throw new ShuttleError(ERR.E_INTERNAL, 'A page message needs a tab.');
      }
      reply = await chrome.tabs.sendMessage(
        to.tabId,
        message,
        typeof to.frameId === 'number' ? { frameId: to.frameId } : {},
      );
    } else {
      reply = await chrome.runtime.sendMessage(message);
    }
  } catch (error) {
    if (error instanceof ShuttleError) throw error;
    throw new ShuttleError(ERR.E_INTERNAL, 'Something went wrong. Try again.');
  }
  if (typeof reply !== 'object' || reply === null) {
    throw new ShuttleError(ERR.E_INTERNAL, 'Something went wrong. Try again.');
  }
  const { ok, error, ...data } = /** @type {Record<string, any>} */ (reply);
  if (ok !== true) {
    const code = typeof error?.code === 'string' ? error.code : ERR.E_INTERNAL;
    const text = typeof error?.message === 'string' ? error.message : 'Something went wrong.';
    throw new ShuttleError(code, text);
  }
  return data;
}

/**
 * Asks the service worker to make sure the offscreen document exists. Pages call this before
 * they send a message to the offscreen document. (The service worker creates the document
 * itself in `src/sw/offscreen.js`.)
 * @returns {Promise<void>}
 */
export async function ensureOffscreen() {
  await send(TARGET.SW, MSG.ENSURE_OFFSCREEN);
}
