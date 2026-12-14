// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApi } from '../../../src/net/api.js';
import { createServerConfig } from '../../../src/net/server-config.js';
import { ERR } from '../../../src/shared/protocol.js';
import { errorResponse, fakeFetch, HEALTH, json, ME, ORIGIN, OWNER_KEY } from './fixtures.js';

/**
 * A fake browser: storage, the secrets store and permissions, plus a log of every write so tests
 * can see where the owner key went.
 * @param {(call: import('./fixtures.js').Call, n: number) => Response | Promise<Response>} [handler]
 */
function setup(handler = (call) => (call.url.endsWith('/health') ? json(HEALTH) : json(ME))) {
  /** @type {Map<string, any>} */
  const storage = new Map();
  /** @type {Map<string, string>} */
  const secrets = new Map();
  /** @type {string[]} */
  const removedPermissions = [];
  /** @type {[string, any][]} */
  const storageWrites = [];
  const f = fakeFetch(handler);
  let time = 1000;
  const config = createServerConfig({
    storageGet: async (key) => storage.get(key),
    storageSet: async (key, value) => void (storage.set(key, value), storageWrites.push([key, value])),
    storageRemove: async (key) => void storage.delete(key),
    getSecret: async (name) => secrets.get(name) ?? null,
    setSecret: async (name, value) => void secrets.set(name, value),
    deleteSecret: async (name) => void secrets.delete(name),
    removePermission: async (origin) => (removedPermissions.push(origin), true),
    makeApi: ({ origin, ownerKey }) => createApi({ origin, ownerKey, fetchImpl: f.fetch, maxRetries: 0, sleep: async () => {} }),
    now: () => (time += 1),
  });
  return { config, storage, secrets, removedPermissions, storageWrites, calls: f.calls };
}

/** @param {() => Promise<any>} run @param {string} code */
async function rejectsWith(run, code) {
  await assert.rejects(run, (e) => {
    assert.equal(/** @type {any} */ (e).code, code);
    return true;
  });
}

test('S-08 AC1 / contracts 7.1: saveServer puts the address in storage and the key only in the secrets store', async () => {
  const t = setup();
  await t.config.saveServer(`${ORIGIN}/`, OWNER_KEY);
  assert.deepEqual(t.storage.get('server'), { origin: ORIGIN, connectedAt: 1001 });
  assert.equal(t.secrets.get('ownerKey'), OWNER_KEY);
  assert.ok(t.storageWrites.every(([, value]) => !JSON.stringify(value).includes('shk_')), 'no key in chrome.storage');
  assert.deepEqual(await t.config.loadServer(), { origin: ORIGIN, ownerKey: OWNER_KEY });
  await rejectsWith(() => t.config.saveServer('http://example.com', OWNER_KEY), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => t.config.saveServer('nonsense', OWNER_KEY), ERR.E_SERVER_NOT_SHUTTLE);
});

test('loadServer is null without an address, without a key, or with an address that is not valid any more', async () => {
  const t = setup();
  assert.equal(await t.config.loadServer(), null);
  t.storage.set('server', { origin: ORIGIN, connectedAt: 1 });
  assert.equal(await t.config.loadServer(), null);
  t.secrets.set('ownerKey', OWNER_KEY);
  assert.deepEqual(await t.config.loadServer(), { origin: ORIGIN, ownerKey: OWNER_KEY });
  t.storage.set('server', { origin: 'http://example.com', connectedAt: 1 });
  assert.equal(await t.config.loadServer(), null);
  t.storage.set('server', 'garbage');
  assert.equal(await t.config.loadServer(), null);
});

test('S-08 AC6: clearServer removes the address, the status, the key and the permission for the origin', async () => {
  const t = setup();
  await t.config.saveServer(ORIGIN, OWNER_KEY);
  t.storage.set('serverStatus', { ok: true });
  await t.config.clearServer();
  assert.equal(t.storage.has('server'), false);
  assert.equal(t.storage.has('serverStatus'), false);
  assert.equal(t.secrets.has('ownerKey'), false);
  assert.deepEqual(t.removedPermissions, [ORIGIN]);
  await t.config.clearServer();
  assert.deepEqual(t.removedPermissions, [ORIGIN], 'nothing more to remove');
});

test('S-08: connectServer checks health, version and me, returns usage and stores nothing', async () => {
  const t = setup();
  const usage = await t.config.connectServer(ORIGIN, OWNER_KEY);
  assert.deepEqual(usage, ME.usage);
  assert.deepEqual(t.calls.map((c) => c.url), [`${ORIGIN}/api/health`, `${ORIGIN}/api/me`]);
  assert.equal(t.storageWrites.length, 0);
  assert.equal(t.secrets.size, 0);
});

test('S-08 AC3: an address that is not https is refused without a request (localhost may use http)', async () => {
  const t = setup();
  await rejectsWith(() => t.config.connectServer('http://example.com', OWNER_KEY), ERR.E_SERVER_REJECTED);
  await rejectsWith(() => t.config.connectServer('example', OWNER_KEY), ERR.E_SERVER_NOT_SHUTTLE);
  assert.equal(t.calls.length, 0);
  await t.config.connectServer('http://localhost:8787', OWNER_KEY);
  assert.equal(t.calls[0]?.url, 'http://localhost:8787/api/health');
});

test('S-08 edge states: wrong key, not a Shuttle server, old server, unreachable', async () => {
  await rejectsWith(() => setup((c) => (c.url.endsWith('/health') ? json(HEALTH) : errorResponse('E_AUTH', 401))).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_AUTH);
  await rejectsWith(() => setup(() => new Response('<html>', { status: 200 })).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_NOT_SHUTTLE);
  await rejectsWith(() => setup(() => json({ name: 'shuttle', version: '0.0.1', apiVersion: 0 })).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_VERSION);
  await rejectsWith(() => setup((c) => (c.url.endsWith('/health') ? json(HEALTH) : json({ ...ME, apiVersion: 0 }))).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_VERSION);
  // A newer server never says it needs an update: the extension does.
  await rejectsWith(() => setup(() => json({ name: 'shuttle', version: '0.9.0', apiVersion: 2 })).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_EXTENSION_OLD);
  await rejectsWith(() => setup((c) => (c.url.endsWith('/health') ? json(HEALTH) : json({ ...ME, apiVersion: 2 }))).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_EXTENSION_OLD);
  await rejectsWith(() => setup(() => Promise.reject(new TypeError('Failed to fetch'))).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_UNREACHABLE);
  await rejectsWith(() => setup((c) => (c.url.endsWith('/health') ? errorResponse('E_NOT_FOUND', 404) : json(ME))).config.connectServer(ORIGIN, OWNER_KEY), ERR.E_SERVER_VERSION);
});

test('contracts 16.7: checkServer writes serverStatus with usage when all is well', async () => {
  const t = setup();
  await t.config.saveServer(ORIGIN, OWNER_KEY);
  const status = await t.config.checkServer();
  assert.deepEqual(status, { ok: true, code: null, usage: ME.usage, checkedAt: status.checkedAt });
  assert.deepEqual(t.storage.get('serverStatus'), status);
});

test('contracts 16.7: checkServer writes the error code when the server does not answer well, or when none is set up', async () => {
  const none = setup();
  assert.deepEqual(await none.config.checkServer(), { ok: false, code: null, usage: null, checkedAt: none.storage.get('serverStatus').checkedAt });
  assert.equal(none.calls.length, 0);

  const auth = setup((c) => (c.url.endsWith('/health') ? json(HEALTH) : errorResponse('E_AUTH', 401)));
  await auth.config.saveServer(ORIGIN, OWNER_KEY);
  assert.equal((await auth.config.checkServer()).code, ERR.E_SERVER_AUTH);
  assert.equal(auth.storage.get('serverStatus').ok, false);

  const down = setup(() => Promise.reject(new TypeError('Failed to fetch')));
  await down.config.saveServer(ORIGIN, OWNER_KEY);
  assert.equal((await down.config.checkServer()).code, ERR.E_SERVER_UNREACHABLE);

  const odd = createServerConfig({
    storageGet: async (k) => (k === 'server' ? { origin: ORIGIN } : undefined),
    storageSet: async () => {},
    getSecret: async () => OWNER_KEY,
    makeApi: () => {
      throw new Error('boom');
    },
  });
  assert.equal((await odd.checkServer()).code, ERR.E_INTERNAL);
});
