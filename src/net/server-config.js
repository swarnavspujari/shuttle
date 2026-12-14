// @ts-check
import { normalizeServerOrigin } from '../lib/urls.js';
import { serverApiState } from '../lib/server-version.js';
import { ERR, ShuttleError } from '../shared/protocol.js';
import * as store from '../store/db.js';
import { createApi } from './client.js';
import { netError } from './errors.js';

/**
 * Where the server address and owner key live, and the checks around them (contracts 7.1, 16.7).
 * The address is in `chrome.storage.local.server`; the owner key is in the extension's own
 * IndexedDB (`secrets`), where web pages and content scripts cannot reach it. Only this folder
 * reads the key.
 *
 * @typedef {import('../shared/types.js').ServerStatus} ServerStatus
 * @typedef {import('../shared/types.js').Usage} Usage
 * @typedef {import('./client.js').Api} Api
 *
 * @typedef {Object} ServerDeps Everything that touches the browser; tests pass fakes.
 * @property {(key: string) => Promise<any>} storageGet
 * @property {(key: string, value: any) => Promise<void>} storageSet
 * @property {(key: string) => Promise<void>} storageRemove
 * @property {(name: string) => Promise<string|null>} getSecret
 * @property {(name: string, value: string) => Promise<void>} setSecret
 * @property {(name: string) => Promise<void>} deleteSecret
 * @property {(origin: string) => Promise<boolean>} removePermission
 * @property {(o: { origin: string, ownerKey: string }) => Api} makeApi
 * @property {() => number} now
 */

/**
 * The secret functions come from `src/store/db.js`. They are read through the module object so
 * this file still loads when a copy of the store does not have them yet.
 * @type {Record<string, any>}
 */
const storeApi = store;

/** IndexedDB copy of the server address: the offscreen document has no `chrome.storage`. */
const ORIGIN_SECRET = 'serverOrigin';

/** @returns {ServerDeps} */
function browserDeps() {
  return {
    storageGet: async (key) => {
      // The offscreen document (which sends the recordings) has chrome.runtime only.
      if (!globalThis.chrome?.storage?.local) {
        if (key !== 'server') return undefined;
        const origin = await storeApi['getSecret'](ORIGIN_SECRET);
        return typeof origin === 'string' ? { origin } : undefined;
      }
      return (await chrome.storage.local.get(key))[key];
    },
    storageSet: (key, value) => chrome.storage.local.set({ [key]: value }),
    storageRemove: (key) => chrome.storage.local.remove(key),
    getSecret: async (name) => {
      const found = await storeApi['getSecret'](name);
      return typeof found === 'string' ? found : (found?.value ?? null);
    },
    setSecret: (name, value) => storeApi['setSecret'](name, value),
    deleteSecret: (name) => storeApi['deleteSecret'](name),
    removePermission: (origin) => chrome.permissions.remove({ origins: [`${origin}/*`] }),
    makeApi: createApi,
    now: Date.now,
  };
}

/**
 * @param {Partial<ServerDeps>} [overrides]
 * @returns {{ loadServer: () => Promise<{ origin: string, ownerKey: string }|null>,
 *   saveServer: (origin: string, ownerKey: string) => Promise<void>,
 *   clearServer: () => Promise<void>,
 *   checkServer: () => Promise<ServerStatus>,
 *   connectServer: (origin: string, ownerKey: string) => Promise<Usage> }}
 */
export function createServerConfig(overrides = {}) {
  /** @type {ServerDeps} */
  const deps = { ...browserDeps(), ...overrides };

  async function loadServer() {
    const saved = await deps.storageGet('server');
    if (!saved || typeof saved.origin !== 'string') return null;
    const origin = normalizeServerOrigin(saved.origin);
    const ownerKey = await deps.getSecret('ownerKey');
    if (!origin.ok || !ownerKey) return null;
    return { origin: origin.origin, ownerKey };
  }

  /**
   * @param {string} origin
   * @param {string} ownerKey
   */
  async function saveServer(origin, ownerKey) {
    const normalized = normalizeServerOrigin(origin);
    if (!normalized.ok) throw originError(normalized.reason);
    await deps.setSecret('ownerKey', ownerKey);
    await deps.setSecret(ORIGIN_SECRET, normalized.origin);
    await deps.storageSet('server', { origin: normalized.origin, connectedAt: deps.now() });
  }

  async function clearServer() {
    const saved = await deps.storageGet('server');
    await deps.storageRemove('server');
    await deps.storageRemove('serverStatus');
    await deps.deleteSecret('ownerKey');
    await deps.deleteSecret(ORIGIN_SECRET);
    if (saved && typeof saved.origin === 'string') await deps.removePermission(saved.origin).catch(() => false);
  }

  /**
   * @param {string} origin
   * @param {string} ownerKey
   * @returns {Promise<Usage>}
   */
  async function connectServer(origin, ownerKey) {
    const normalized = normalizeServerOrigin(origin);
    if (!normalized.ok) throw originError(normalized.reason);
    const api = deps.makeApi({ origin: normalized.origin, ownerKey });
    await api.health();
    const me = await api.me();
    const state = serverApiState(me.apiVersion);
    if (state === 'older') throw netError(ERR.E_SERVER_VERSION, 'Your server needs an update to work with this version of Shuttle.');
    if (state === 'newer') throw netError(ERR.E_EXTENSION_OLD, 'Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links.');
    return me.usage;
  }

  /** @returns {Promise<ServerStatus>} */
  async function checkServer() {
    const checkedAt = deps.now();
    /** @type {ServerStatus} */
    let status;
    const server = await loadServer();
    if (!server) {
      status = { ok: false, code: null, usage: null, checkedAt };
    } else {
      try {
        const usage = await connectServer(server.origin, server.ownerKey);
        status = { ok: true, code: null, usage, checkedAt };
      } catch (e) {
        status = { ok: false, code: e instanceof ShuttleError ? e.code : ERR.E_INTERNAL, usage: null, checkedAt };
      }
    }
    await deps.storageSet('serverStatus', status);
    return status;
  }

  return { loadServer, saveServer, clearServer, checkServer, connectServer };
}

/**
 * @param {'not-url'|'not-https'} reason
 * @returns {ShuttleError}
 */
function originError(reason) {
  return reason === 'not-https'
    ? netError(ERR.E_SERVER_REJECTED, 'Use a secure address (https).')
    : netError(ERR.E_SERVER_NOT_SHUTTLE, "That address isn't a Shuttle server.");
}

const config = createServerConfig();

/** @returns {Promise<{ origin: string, ownerKey: string }|null>} The saved server, or null. */
export const loadServer = () => config.loadServer();
/**
 * Saves the address (`chrome.storage.local.server`) and the key (IndexedDB `secrets`).
 * @param {string} origin
 * @param {string} ownerKey
 * @returns {Promise<void>}
 */
export const saveServer = (origin, ownerKey) => config.saveServer(origin, ownerKey);
/** Forgets the server: address, key, status, and the browser permission for the address. @returns {Promise<void>} */
export const clearServer = () => config.clearServer();
/** Asks the saved server for its health and usage and stores the answer. @returns {Promise<ServerStatus>} */
export const checkServer = () => config.checkServer();
/**
 * Checks an address and key (health, version, then `me`) without storing anything.
 * @param {string} origin
 * @param {string} ownerKey
 * @returns {Promise<Usage>}
 * @throws {ShuttleError} `E_SERVER_*` codes (contracts 6.2).
 */
export const connectServer = (origin, ownerKey) => config.connectServer(origin, ownerKey);
