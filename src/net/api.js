// @ts-check
import { createApi } from './client.js';
import { loadServer } from './server-config.js';

/**
 * The server client (contracts 16.7). `createApi` builds a client for one address and key;
 * `getApi` builds one for the saved server.
 * @typedef {import('./client.js').Api} Api
 */

export { createApi };
export { uploadParts } from './upload.js';

/**
 * @returns {Promise<Api|null>} A client for the saved server, or null when none is set up.
 */
export async function getApi() {
  const server = await loadServer();
  return server ? createApi(server) : null;
}
