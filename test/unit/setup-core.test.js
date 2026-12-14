// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HTTPS,
  TEXT,
  cleanPastedKey,
  connectFlow,
  connectedText,
  describeNetError,
  previewText,
  splitCode,
} from '../../src/setup/setup-core.js';

const USAGE = { bytes: 0, videos: 0, capBytes: 9_000_000_000, maxVideoBytes: 4_000_000_000 };

/** A stand-in for normalizeServerOrigin from src/lib/urls.js (same contract). */
function normalize(/** @type {string} */ input) {
  let u;
  try {
    u = new URL(input);
  } catch {
    return /** @type {const} */ ({ ok: false, reason: 'not-url' });
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
    return /** @type {const} */ ({ ok: false, reason: 'not-https' });
  }
  return /** @type {const} */ ({ ok: true, origin: u.origin });
}

/** @param {Record<string, unknown>} [over] */
function deps(over = {}) {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    deps: /** @type {import('../../src/setup/setup-core.js').SetupDeps} */ ({
      normalizeServerOrigin: normalize,
      askHostPermission: async (origins) => {
        calls.push(`permission ${origins.join(',')}`);
        return true;
      },
      connectServer: async (origin) => {
        calls.push(`connect ${origin}`);
        return USAGE;
      },
      saveServer: async (origin) => {
        calls.push(`save ${origin}`);
      },
      ...over,
    }),
  };
}

test('connects: permission, then connect, then save, in that order', async () => {
  const { calls, deps: d } = deps();
  const result = await connectFlow({ address: ' https://shuttle.acme.workers.dev/ ', key: 'shk_abc' }, d);
  assert.deepEqual(result, { ok: true, origin: 'https://shuttle.acme.workers.dev', usage: USAGE });
  assert.deepEqual(calls, [
    'permission https://shuttle.acme.workers.dev/*',
    'connect https://shuttle.acme.workers.dev',
    'save https://shuttle.acme.workers.dev',
  ]);
});

test('S-08 AC3: http://example.com is rejected before any request; localhost is accepted', async () => {
  const bad = deps();
  const refused = await connectFlow({ address: 'http://example.com', key: 'k' }, bad.deps);
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.message, 'Use an address that starts with https://.');
  assert.equal(!refused.ok && refused.field, 'address');
  assert.deepEqual(bad.calls, [], 'no permission request and no network');

  const local = deps();
  const ok = await connectFlow({ address: 'http://localhost:8787', key: 'k' }, local.deps);
  assert.equal(ok.ok, true);
});

test('a text that is not a web address', async () => {
  const { calls, deps: d } = deps();
  const result = await connectFlow({ address: 'not a url', key: 'k' }, d);
  assert.equal(!result.ok && result.message, "That doesn't look like a web address.");
  assert.deepEqual(calls, []);
});

test('an empty key is asked for, on the key field', async () => {
  const { calls, deps: d } = deps();
  const result = await connectFlow({ address: 'https://a.example', key: '   ' }, d);
  assert.equal(!result.ok && result.field, 'key');
  assert.equal(!result.ok && result.message, 'Paste your owner key.');
  assert.deepEqual(calls, []);
});

test('permission refused stops before the network', async () => {
  const { calls, deps: d } = deps({ askHostPermission: async () => false });
  const result = await connectFlow({ address: 'https://a.example', key: 'k' }, d);
  assert.equal(!result.ok && result.message, 'Shuttle needs permission to talk to your server. Click Connect and choose Allow.');
  assert.equal(!result.ok && result.field, 'address');
  assert.deepEqual(calls, []);
});

test('S-08 AC2: a wrong key shows the wrong-key text on the key field and saves nothing', async () => {
  /** @type {string[]} */
  const saved = [];
  const { deps: d } = deps({
    connectServer: async () => {
      throw Object.assign(new Error('x'), { code: 'E_SERVER_AUTH' });
    },
    saveServer: async (/** @type {string} */ o) => {
      saved.push(o);
    },
  });
  const result = await connectFlow({ address: 'https://a.example', key: 'bad' }, d);
  assert.equal(!result.ok && result.field, 'key');
  assert.equal(
    !result.ok && result.message,
    "That owner key doesn't match your server. Check for missing characters, or run `npm run setup -- --new-key` to make a new one.",
  );
  assert.deepEqual(saved, []);
});

test('every server error code lands on the right field with the spec text', () => {
  assert.deepEqual(describeNetError('E_SERVER_UNREACHABLE'), { field: 'address', message: "Can't reach that address. Check it, and check that setup finished." });
  assert.deepEqual(describeNetError('E_SERVER_NOT_SHUTTLE'), { field: 'address', message: "That address isn't a Shuttle server." });
  assert.equal(describeNetError('E_SERVER_VERSION').field, 'address');
  assert.equal(describeNetError('E_SERVER_VERSION').message, TEXT.version);
  assert.equal(describeNetError('E_EXTENSION_OLD').field, 'address');
  assert.equal(describeNetError('E_EXTENSION_OLD').message, TEXT.extensionOld);
  assert.ok(!TEXT.extensionOld.includes('server needs an update'));
  assert.deepEqual(describeNetError('E_SERVER_RATE_LIMITED'), { field: 'key', message: 'Too many tries. Wait a minute, then try again.' });
  assert.equal(describeNetError('E_SURPRISE').field, 'form');
});

test('the owner key is not part of any error text or result', async () => {
  const secret = 'shk_SUPERSECRETVALUE';
  const { deps: d } = deps({
    connectServer: async () => {
      throw Object.assign(new Error(`failed with ${secret}`), { code: 'E_SERVER_UNREACHABLE' });
    },
  });
  const result = await connectFlow({ address: 'https://a.example', key: secret }, d);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('connectedText, splitCode, cleanPastedKey, HTTPS', () => {
  assert.equal(connectedText('shuttle.acme.workers.dev', USAGE, (n) => `${(n / 1e9).toFixed(1)} GB`), 'Connected to shuttle.acme.workers.dev · 0.0 GB of 9.0 GB used');
  assert.deepEqual(splitCode('run `npm run update`.'), [
    { text: 'run ', code: false },
    { text: 'npm run update', code: true },
    { text: '.', code: false },
  ]);
  assert.equal(cleanPastedKey(' shk_ab\ncd \n'), 'shk_abcd');
  assert.equal(HTTPS, 'https://');
});

test('previewText: shows the origin Connect will use after the address is cleaned up', () => {
  assert.equal(previewText(' https://X.example/path?q#f ', normalize), 'Will connect to https://x.example');
  assert.equal(previewText('http://localhost:8787/', normalize), 'Will connect to http://localhost:8787');
  assert.equal(previewText('', normalize), '');
  assert.equal(previewText('not a url', normalize), '');
});
