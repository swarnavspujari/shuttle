// @ts-check
/**
 * Where the recorder gets its server client: `getApi()` of `src/net/api.js` (section 16.7).
 * It works in the offscreen document too, which has no `chrome.storage` (the server address is
 * also kept in IndexedDB, see `src/net/server-config.js`).
 */

/** @typedef {import('../net/client.js').Api} Api */

export { getApi } from '../net/api.js';
