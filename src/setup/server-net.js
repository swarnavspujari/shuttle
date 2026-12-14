// @ts-check
/**
 * The page's door to `src/net/server-config.js` (B6, section 16.7 of docs/contracts.md). The
 * module is typed here, so a change to its signatures shows up in this one file.
 */

import * as net from '../net/server-config.js';

/** @typedef {import('../shared/types.js').Usage} Usage */

export const serverNet = /** @type {{
 *   connectServer(origin: string, ownerKey: string): Promise<Usage>,
 *   saveServer(origin: string, ownerKey: string): Promise<void>,
 *   clearServer(): Promise<void>,
 * }} */ (net);
