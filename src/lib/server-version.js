// @ts-check
/**
 * Is the owner's server new enough for this extension? Pure (no `chrome.*`, no DOM).
 *
 * The server says its API version in `GET /api/health` and `GET /api/me` (`apiVersion`, contracts
 * section 10). The extension needs a server whose API is at least `MIN_SERVER_API` and no newer
 * than the one it was written for (`API_VERSION`). Raise `MIN_SERVER_API` only when the extension
 * starts to need something that older servers lack; until then a server that is a little behind
 * keeps working.
 */
import { API_VERSION } from '../shared/constants.js';

/** The oldest server API this extension works with. */
export const MIN_SERVER_API = 1;

/**
 * What to run to bring the server up to date, in the folder you cloned. Same lines as
 * "Update your server" in docs/guides/update.md (a unit test keeps them equal).
 * @type {readonly string[]}
 */
export const SERVER_UPDATE_COMMANDS = Object.freeze(['git pull', 'cd server && npm install && npm run update']);

/**
 * @param {unknown} apiVersion What the server reported.
 * @param {{ min?: number, mine?: number }} [o] Test overrides: the oldest API accepted and the extension's own.
 * @returns {'ok'|'older'|'newer'} `older`: the server needs an update. `newer`: this extension is the
 *   old one. A server that does not say a whole-number version is an old one.
 */
export function serverApiState(apiVersion, o = {}) {
  const min = o.min ?? MIN_SERVER_API;
  const mine = o.mine ?? API_VERSION;
  const n = typeof apiVersion === 'string' && /^\d+$/.test(apiVersion) ? Number(apiVersion) : apiVersion;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min) return 'older';
  return n > mine ? 'newer' : 'ok';
}

/**
 * @param {unknown} apiVersion What the server reported.
 * @returns {boolean} True when the server (not the extension) is the one to update.
 */
export function serverNeedsUpdate(apiVersion) {
  return serverApiState(apiVersion) === 'older';
}
