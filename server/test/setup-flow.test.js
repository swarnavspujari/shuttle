// @ts-check
/** scripts/setup-flow.mjs with a fake wrangler: which commands npm run setup and npm run update run, in which order. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runSetup, runUpdate } from '../scripts/setup-flow.mjs';
import { parseArgs, readLocalToml, renderLocalToml } from '../scripts/setup-lib.mjs';

const TEMPLATE = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const DB_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const URL_OUT = 'Uploaded shuttle\n  https://shuttle.acme.workers.dev\n';
const ALL_SECRETS = '[{"name":"OWNER_KEY","type":"secret_text"},{"name":"COOKIE_SECRET","type":"secret_text"},{"name":"PASSWORD_PEPPER","type":"secret_text"}]';

/**
 * A fake account. `replies` answers by the start of the wrangler command; everything run is recorded.
 * @param {{ local?: string|null, replies?: Record<string, { code?: number, out?: string }> }} [o]
 */
function fakeAccount({ local = null, replies = {} } = {}) {
  /** @type {{ args: string[], input?: string }[]} */
  const calls = [];
  /** @type {string[]} */
  const events = [];
  const state = { local };
  const defaults = {
    'r2 bucket list': { out: 'name: shuttle-videos\n' },
    'd1 list --json': { out: `[{"uuid":"${DB_ID}","name":"shuttle"}]` },
    'secret list': { out: ALL_SECRETS },
    deploy: { out: URL_OUT },
  };
  /** @type {Record<string, { code?: number, out?: string }>} */
  const all = { ...defaults, ...replies };
  /** @type {import('../scripts/setup-flow.mjs').Deps} */
  const deps = {
    async wrangler(args, o = {}) {
      calls.push({ args, input: o.input });
      events.push(`wrangler ${args.join(' ')}`);
      const key = Object.keys(all).find((k) => args.join(' ').startsWith(k));
      const r = { code: 0, out: '', ...(key ? all[key] : {}) };
      if (r.code !== 0 && !o.allowFail) throw new Error(`wrangler ${args[0]} failed`);
      return { code: r.code, out: r.out };
    },
    readLocal: () => state.local,
    writeLocal: (text) => {
      state.local = text;
      events.push('write wrangler.local.toml');
    },
    template: () => TEMPLATE,
    copyDesign: async () => {
      events.push('copy design');
    },
    waitForHealth: async (url) => {
      events.push(`health ${url}`);
    },
    rand: (n) => new Uint8Array(n).fill(7),
    log: () => {},
  };
  const commands = () => calls.map((c) => c.args.join(' '));
  return { deps, calls, events, state, commands };
}

const localFile = (bucketName = 'shuttle-videos') => renderLocalToml(TEMPLATE, { databaseId: DB_ID, bucketName });
const indexOf = (/** @type {string[]} */ list, /** @type {string} */ prefix) => list.findIndex((c) => c.startsWith(prefix));

test('update: applies pending database changes before it publishes, with the local config', async () => {
  const a = fakeAccount({ local: localFile() });
  const done = await runUpdate(a.deps, parseArgs(['--deploy-only']));
  assert.equal(done, 'Your server is updated: https://shuttle.acme.workers.dev');
  assert.deepEqual(a.commands(), [
    'd1 migrations apply shuttle --remote --force -c wrangler.local.toml',
    'deploy -c wrangler.local.toml',
  ]);
  const ev = a.events;
  assert.ok(ev.indexOf('write wrangler.local.toml') < indexOf(ev, 'wrangler d1 migrations apply'));
  assert.ok(indexOf(ev, 'wrangler d1 migrations apply') < indexOf(ev, 'wrangler deploy'), 'migrations come before deploy');
  assert.ok(indexOf(ev, 'wrangler deploy') < indexOf(ev, 'health'));
});

test('update: makes no storage, database or secret, and keeps the recorded names', async () => {
  const a = fakeAccount({ local: localFile('shuttle-videos-abc123') });
  await runUpdate(a.deps, parseArgs(['--deploy-only']));
  for (const c of a.commands()) assert.doesNotMatch(c, /create|secret|lifecycle|list/);
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos-abc123' });
});

test('update: wrangler.local.toml is written again from the new wrangler.toml (new settings reach the server)', async () => {
  const old = localFile().replace('APP_VERSION = "0.1.0"', 'APP_VERSION = "0.0.9"');
  const a = fakeAccount({ local: old });
  await runUpdate(a.deps, parseArgs(['--deploy-only']));
  assert.match(a.state.local ?? '', /APP_VERSION = "0\.1\.0"/);
  assert.match(a.state.local ?? '', new RegExp(`database_id = "${DB_ID}"`));
});

test('update without wrangler.local.toml (a fresh clone): finds the database and bucket by name', async () => {
  const a = fakeAccount({
    local: null,
    replies: { 'r2 bucket list': { out: 'name: other\nname: shuttle-videos-x1y2z3\n' } },
  });
  await runUpdate(a.deps, parseArgs(['--deploy-only']));
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos-x1y2z3' });
  assert.ok(indexOf(a.commands(), 'd1 migrations apply') < indexOf(a.commands(), 'deploy'));
});

test('update with no server in the account stops before anything is published', async () => {
  const a = fakeAccount({ local: null, replies: { 'd1 list --json': { out: '[]' } } });
  await assert.rejects(runUpdate(a.deps, parseArgs(['--deploy-only'])), /Run npm run setup/);
  assert.equal(a.state.local, null);
  assert.equal(indexOf(a.commands(), 'deploy'), -1);
  assert.equal(indexOf(a.commands(), 'd1 migrations'), -1);
});

test('update: a failed database change stops before deploy', async () => {
  const a = fakeAccount({ local: localFile(), replies: { 'd1 migrations apply': { code: 1 } } });
  await assert.rejects(runUpdate(a.deps, parseArgs(['--deploy-only'])));
  assert.equal(indexOf(a.commands(), 'deploy'), -1);
});

test('setup on a new account: makes storage, database, tables and all three secrets, then publishes', async () => {
  const a = fakeAccount({
    replies: {
      'r2 bucket list': { out: '' },
      'd1 list --json': { out: '[]' },
      'd1 create': { out: `database_id = "${DB_ID}"` },
      'secret list': { code: 1, out: '✘ [ERROR] Worker "shuttle" not found.' },
    },
  });
  const done = await runSetup(a.deps, parseArgs([]));
  const c = a.commands();
  assert.ok(c.includes('r2 bucket create shuttle-videos'));
  assert.ok(c.includes('d1 create shuttle'));
  assert.deepEqual(a.calls.filter((x) => x.args[1] === 'put').map((x) => x.args[2]), ['OWNER_KEY', 'COOKIE_SECRET', 'PASSWORD_PEPPER']);
  assert.ok(indexOf(c, 'd1 create') < indexOf(c, 'd1 migrations apply'));
  assert.ok(indexOf(c, 'd1 migrations apply') < indexOf(c, 'deploy'));
  assert.match(done, /Owner key:      shk_\S+   \(shown once/);
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos' });
});

test('setup run again: reuses the bucket, database and secrets, and keeps the owner key', async () => {
  const a = fakeAccount({ local: localFile() });
  const done = await runSetup(a.deps, parseArgs([]));
  for (const c of a.commands()) assert.doesNotMatch(c, /create|secret put/, c);
  assert.ok(a.commands().includes('d1 migrations apply shuttle --remote --force -c wrangler.local.toml'), 'pending database changes are applied');
  assert.match(done, /Owner key:      \(unchanged/);
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos' });
});

test('setup run again without wrangler.local.toml: finds the server by name and makes nothing new', async () => {
  const a = fakeAccount({ local: null });
  await runSetup(a.deps, parseArgs([]));
  for (const c of a.commands()) assert.doesNotMatch(c, /create|secret put/, c);
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos' });
});

test('setup: when the secret list cannot be read, the owner key is not replaced', async () => {
  const a = fakeAccount({ local: localFile(), replies: { 'secret list': { code: 1, out: 'fetch failed' } } });
  await assert.rejects(runSetup(a.deps, parseArgs([])), /none were changed/);
  assert.equal(indexOf(a.commands(), 'secret put'), -1);
  assert.equal(indexOf(a.commands(), 'deploy'), -1);
});

test('setup --new-key replaces only the owner key, on stdin, never in an argument or a file', async () => {
  const a = fakeAccount({ local: localFile() });
  const done = await runSetup(a.deps, parseArgs(['--new-key']));
  const puts = a.calls.filter((x) => x.args[1] === 'put');
  assert.deepEqual(puts.map((x) => x.args[2]), ['OWNER_KEY']);
  const key = (puts[0].input ?? '').trim();
  assert.match(key, /^shk_/);
  assert.ok(done.includes(key));
  for (const c of a.calls) assert.ok(!c.args.join(' ').includes(key), 'not an argument');
  assert.ok(!(a.state.local ?? '').includes(key), 'not in wrangler.local.toml');
});
