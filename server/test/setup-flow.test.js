// @ts-check
/** scripts/setup-flow.mjs with a fake wrangler: which commands npm run setup and npm run update run, in which order. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickAccount, runSetup, runUpdate, waitForHealth } from '../scripts/setup-flow.mjs';
import { parseArgs, readLocalCap, readLocalToml, renderLocalToml } from '../scripts/setup-lib.mjs';

const TEMPLATE = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const DB_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const URL_OUT = 'Uploaded shuttle\n  https://shuttle.acme.workers.dev\n';
const ALL_SECRETS = '[{"name":"OWNER_KEY","type":"secret_text"},{"name":"COOKIE_SECRET","type":"secret_text"},{"name":"PASSWORD_PEPPER","type":"secret_text"}]';

/**
 * A fake account. `replies` answers by the start of the wrangler command; everything run is recorded.
 * @param {{ local?: string|null, replies?: Record<string, { code?: number, out?: string }>, healthError?: string }} [o]
 */
function fakeAccount({ local = null, replies = {}, healthError = '' } = {}) {
  /** @type {{ args: string[], input?: string }[]} */
  const calls = [];
  /** @type {string[]} */
  const events = [];
  /** @type {string[]} */
  const logs = [];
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
    waitForHealth: async (url, version) => {
      events.push(`health ${url} ${version}`);
      if (healthError) throw new Error(healthError);
    },
    rand: (n) => new Uint8Array(n).fill(7),
    log: (line) => {
      logs.push(line);
    },
  };
  const commands = () => calls.map((c) => c.args.join(' '));
  return { deps, calls, events, state, commands, logs };
}

const localFile = (bucketName = 'shuttle-videos') => renderLocalToml(TEMPLATE, { databaseId: DB_ID, bucketName });
const indexOf = (/** @type {string[]} */ list, /** @type {string} */ prefix) => list.findIndex((c) => c.startsWith(prefix));

test('update: applies pending database changes before it publishes, with the local config', async () => {
  const a = fakeAccount({ local: localFile() });
  const done = await runUpdate(a.deps, parseArgs(['--deploy-only']));
  assert.equal(done, 'Your server is updated: https://shuttle.acme.workers.dev');
  assert.deepEqual(a.commands(), [
    'r2 bucket list', // only to work out the storage cap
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
  for (const c of a.commands()) assert.doesNotMatch(c, /create|secret|lifecycle|d1 list/);
  assert.deepEqual(readLocalToml(a.state.local ?? ''), { databaseId: DB_ID, bucketName: 'shuttle-videos-abc123' });
});

test('update: wrangler.local.toml is written again from the new wrangler.toml (new settings reach the server)', async () => {
  const old = localFile().replace('APP_VERSION = "0.3.1"', 'APP_VERSION = "0.0.9"');
  const a = fakeAccount({ local: old });
  await runUpdate(a.deps, parseArgs(['--deploy-only']));
  assert.match(a.state.local ?? '', /APP_VERSION = "0\.3\.1"/);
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

// ---- storage cap (issue #6) -------------------------------------------------------------------

const GB = 1e9;
/** Bucket list plus `bucket info` answers for other buckets: { name: 'size text' | null (fails) }. */
function withOthers(/** @type {Record<string, string|null>} */ others, /** @type {Record<string, { code?: number, out?: string }>} */ extra = {}) {
  /** @type {Record<string, { code?: number, out?: string }>} */
  const replies = { 'r2 bucket list': { out: ['shuttle-videos', ...Object.keys(others)].map((n) => `name: ${n}\n`).join('') }, ...extra };
  for (const [name, size] of Object.entries(others)) {
    replies[`r2 bucket info ${name} --json`] =
      size === null ? { code: 1, out: '✘ [ERROR] nope' } : { out: JSON.stringify({ name, object_count: '1', bucket_size: size }) };
  }
  return replies;
}

test('setup: other buckets lower the cap so Shuttle plus the others stay under 10 GB, and it says so', async () => {
  const a = fakeAccount({ replies: withOthers({ photos: '4 GB', backups: '500 MB' }) });
  await runSetup(a.deps, parseArgs([]));
  assert.equal(readLocalCap(a.state.local ?? ''), 4.5 * GB); // 10 - 1 spare - 4.5 elsewhere
  assert.match(a.state.local ?? '', /^MAX_TOTAL_BYTES = "4500000000"/m);
  const said = a.logs.join('\n');
  assert.match(said, /hold 4\.5 GB/);
  assert.match(said, /cap is 4\.5 GB \(not 9\.0 GB\)/);
  assert.ok(a.commands().includes('r2 bucket info photos --json'));
  assert.ok(!a.commands().some((c) => c.includes('info shuttle-videos')), "Shuttle's own bucket is not counted");
});

test('setup: no other buckets keep 9 GB; a small one costs one 100 MB step', async () => {
  const none = fakeAccount();
  await runSetup(none.deps, parseArgs([]));
  assert.equal(readLocalCap(none.state.local ?? ''), 9 * GB);
  assert.match(none.logs.join('\n'), /No other storage buckets/);
  const small = fakeAccount({ replies: withOthers({ notes: '12.3 MB' }) });
  await runSetup(small.deps, parseArgs([]));
  // Rounded down to a whole 100 MB step, so the 1 GB spare stays whole even for a small bucket.
  assert.equal(readLocalCap(small.state.local ?? ''), 8.9 * GB);
  assert.match(small.logs.join('\n'), /storage cap is 8\.9 GB/);
});

test('setup: other buckets that fill the account give a cap of 0 and a plain warning', async () => {
  const a = fakeAccount({ replies: withOthers({ big: '9.5 GB' }) });
  await runSetup(a.deps, parseArgs([]));
  assert.equal(readLocalCap(a.state.local ?? ''), 0);
  assert.match(a.logs.join('\n'), /no room for Shuttle/);
});

test('setup: a bucket whose size cannot be read is named; the readable ones still lower the cap', async () => {
  const a = fakeAccount({ replies: withOthers({ photos: '2 GB', mystery: null }) });
  await runSetup(a.deps, parseArgs([]));
  assert.equal(readLocalCap(a.state.local ?? ''), 7 * GB);
  assert.match(a.logs.join('\n'), /Could not read the size of: mystery/);
});

test('setup: when no size can be read the default 9 GB stays, with a warning, and setup goes on', async () => {
  const a = fakeAccount({ replies: withOthers({ photos: null }) });
  const done = await runSetup(a.deps, parseArgs([]));
  assert.equal(readLocalCap(a.state.local ?? ''), 9 * GB);
  assert.match(a.logs.join('\n'), /Could not read the size of the other storage buckets/);
  assert.match(done, /Shuttle server is ready/);
});

test('update: works the cap out again from the account, and keeps the last cap when the list cannot be read', async () => {
  const lowered = renderLocalToml(TEMPLATE, { databaseId: DB_ID, bucketName: 'shuttle-videos', maxTotalBytes: 5 * GB });
  const grew = fakeAccount({ local: lowered, replies: withOthers({ photos: '1 GB' }) });
  await runUpdate(grew.deps, parseArgs(['--deploy-only']));
  assert.equal(readLocalCap(grew.state.local ?? ''), 8 * GB, 'a bucket that shrank gives room back');

  const broken = fakeAccount({ local: lowered, replies: { 'r2 bucket list': { code: 1, out: '✘ [ERROR] boom' } } });
  const done = await runUpdate(broken.deps, parseArgs(['--deploy-only']));
  assert.equal(readLocalCap(broken.state.local ?? ''), 5 * GB, 'the earlier, lower cap is kept');
  assert.match(broken.logs.join('\n'), /stays at 5\.0 GB/);
  assert.match(done, /updated/);
});

// ---- which account (issue #8) -----------------------------------------------------------------

const A1 = { name: 'Personal', id: 'a'.repeat(32) };
const A2 = { name: 'Work', id: 'b'.repeat(32) };
const whoJson = (/** @type {{name:string,id:string}[]} */ accounts) => JSON.stringify({ loggedIn: true, authType: 'OAuth Token', email: 'me@example.com', accounts });

test('account: one account is named and used', async () => {
  /** @type {string[]} */ const lines = [];
  const id = await pickAccount({ whoamiOut: whoJson([A1]), log: (l) => lines.push(l) });
  assert.equal(id, A1.id);
  assert.match(lines.join('\n'), /Cloudflare account: Personal/);
});

test('account: several accounts and nobody to ask stops and says to set CLOUDFLARE_ACCOUNT_ID', async () => {
  await assert.rejects(
    pickAccount({ whoamiOut: whoJson([A1, A2]), log: () => {} }),
    (/** @type {Error} */ e) => /2 accounts/.test(e.message) && /CLOUDFLARE_ACCOUNT_ID/.test(e.message) && e.message.includes('Work') && e.message.includes(A2.id),
  );
});

test('account: several accounts and a person at the terminal: asks by number, asks again on a bad answer', async () => {
  const answers = ['9', 'x', '2'];
  /** @type {string[]} */ const lines = [];
  const id = await pickAccount({ whoamiOut: whoJson([A1, A2]), ask: async () => answers.shift() ?? '', log: (l) => lines.push(l) });
  assert.equal(id, A2.id);
  assert.match(lines.join('\n'), /1\. Personal/);
  await assert.rejects(pickAccount({ whoamiOut: whoJson([A1, A2]), ask: async () => 'no', log: () => {} }), /No account chosen/);
});

test('account: CLOUDFLARE_ACCOUNT_ID picks one without a question; an id that is not yours is refused', async () => {
  const id = await pickAccount({ whoamiOut: whoJson([A1, A2]), envId: A2.id.toUpperCase(), log: () => {} });
  assert.equal(id, A2.id);
  await assert.rejects(pickAccount({ whoamiOut: whoJson([A1, A2]), envId: 'c'.repeat(32), log: () => {} }), /not one of the accounts/);
  await assert.rejects(pickAccount({ whoamiOut: whoJson([A1]), envId: 'nope', log: () => {} }), /32-character/);
});

test('account: a whoami that cannot be read leaves the choice to wrangler, with a note', async () => {
  /** @type {string[]} */ const lines = [];
  assert.equal(await pickAccount({ whoamiOut: 'something unexpected', log: (l) => lines.push(l) }), null);
  assert.match(lines.join('\n'), /npx wrangler whoami/);
});

// ---- the version that answers after a deploy ----

/** @param {(string|null)[]} versions What /api/health says, call by call (null: no answer); the last one repeats. */
function healthOf(versions) {
  let calls = 0;
  const get = /** @type {any} */ (async (/** @type {string} */ url) => {
    assert.equal(url, 'https://shuttle.acme.workers.dev/api/health');
    const version = versions[Math.min(calls, versions.length - 1)];
    calls += 1;
    if (version === null) throw new Error('offline');
    return Response.json({ name: 'shuttle', version, apiVersion: 1 });
  });
  return { get, calls: () => calls };
}
const SITE = 'https://shuttle.acme.workers.dev';

test('setup and update wait for the version they published', async () => {
  const version = /APP_VERSION = "([^"]+)"/.exec(TEMPLATE)?.[1];
  for (const run of [runSetup, runUpdate]) {
    const a = fakeAccount({ local: localFile() });
    await run(a.deps, parseArgs([]));
    assert.ok(a.events.includes(`health ${SITE} ${version}`), a.events.join('\n'));
  }
});

test('waitForHealth: an answer from the version before does not count', async () => {
  const h = healthOf([null, '0.3.0', '0.3.0', '0.3.1']);
  await waitForHealth(SITE, '0.3.1', { fetch: h.get, waitMs: 5000, everyMs: 1 });
  assert.equal(h.calls(), 4);
});

test('waitForHealth: stops after a while and says which version answers', async () => {
  await assert.rejects(waitForHealth(SITE, '0.3.1', { fetch: healthOf(['0.3.0']).get, waitMs: 30, everyMs: 5 }), /Version 0\.3\.1 was published, but .* still answers with version 0\.3\.0/);
  await assert.rejects(waitForHealth(SITE, '0.3.1', { fetch: healthOf([null]).get, waitMs: 30, everyMs: 5 }), /did not answer within/);
});

test('setup: a new owner key is still shown when the new version does not answer in time', async () => {
  const a = fakeAccount({ local: localFile(), healthError: 'still the old version' });
  await assert.rejects(runSetup(a.deps, parseArgs(['--new-key'])), /still the old version/);
  assert.ok(a.logs.some((l) => /Owner key:\s+shk_/i.test(l)), 'the key is printed');
});
