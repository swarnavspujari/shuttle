// @ts-check
/** Pure parts of scripts/setup.mjs (the script itself talks to Cloudflare and is not run here). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseArgs, newOwnerKey, newSecret, secretsToCreate, parseSecretNames, isSignedOut, parseBucketNames,
  chooseBucket, randomSuffix, parseDatabaseId, findDatabaseId, renderLocalToml, readLocalToml,
  parseWorkersDevUrl, readyMessage, SECRET_NAMES, rotationWarnings, confirmsRotation, existingSecrets,
  needsLookup, planStorage, WRANGLER, LOCAL_CONFIG,
} from '../scripts/setup-lib.mjs';
import { OWNER_KEY_RE } from '../src/validate.js';

const TEMPLATE = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const UUID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';

test('parseArgs', () => {
  assert.deepEqual(parseArgs([]), {
    newKey: false, rotateCookieKey: false, rotatePepper: false, deployOnly: false, help: false, bucket: null,
  });
  assert.equal(parseArgs(['--rotate-cookie-key']).rotateCookieKey, true);
  assert.equal(parseArgs(['--rotate-pepper']).rotatePepper, true);
  assert.throws(() => parseArgs(['--deploy-only', '--rotate-pepper']), /does not change secrets/);
  assert.equal(parseArgs(['--new-key']).newKey, true);
  assert.equal(parseArgs(['--deploy-only', '--bucket=shuttle-videos-abc123']).bucket, 'shuttle-videos-abc123');
  assert.throws(() => parseArgs(['--bucket=Bad_Name']), /--bucket/);
  assert.throws(() => parseArgs(['--secrets-only']), /Unknown option/, 'the Deploy button route is gone');
  assert.throws(() => parseArgs(['--url=https://shuttle.me.workers.dev']), /Unknown option/);
  assert.throws(() => parseArgs(['--owner-key=shk_x']), /Unknown option/);
});

test('owner key and secrets: right format, from the random source given', () => {
  const zeros = (/** @type {number} */ n) => new Uint8Array(n);
  assert.equal(newOwnerKey(zeros), 'shk_' + 'A'.repeat(43));
  assert.match(newOwnerKey((n) => new Uint8Array(n).fill(255)), OWNER_KEY_RE);
  assert.equal(newSecret(zeros).length, 43);
});

test('only missing secrets are made; --new-key adds OWNER_KEY; the rotate options replace their secret', () => {
  assert.deepEqual([...SECRET_NAMES], ['OWNER_KEY', 'COOKIE_SECRET', 'PASSWORD_PEPPER'], 'no unused VIEW_SECRET');
  assert.deepEqual(secretsToCreate([]), [...SECRET_NAMES]);
  assert.deepEqual(secretsToCreate(['OWNER_KEY', 'COOKIE_SECRET']), ['PASSWORD_PEPPER']);
  assert.deepEqual(secretsToCreate([...SECRET_NAMES]), []);
  assert.deepEqual(secretsToCreate([...SECRET_NAMES], { newKey: true }), ['OWNER_KEY']);
  assert.deepEqual(secretsToCreate([...SECRET_NAMES], { rotateCookieKey: true }), ['COOKIE_SECRET']);
  assert.deepEqual(secretsToCreate([...SECRET_NAMES], { rotatePepper: true }), ['PASSWORD_PEPPER']);
  assert.deepEqual(secretsToCreate([...SECRET_NAMES, 'VIEW_SECRET'], { rotateCookieKey: true, rotatePepper: true }), ['COOKIE_SECRET', 'PASSWORD_PEPPER']);
  assert.deepEqual(parseSecretNames('[{"name":"OWNER_KEY","type":"secret_text"},{"name":"VIEW_SECRET","type":"secret_text"}]'), ['OWNER_KEY', 'VIEW_SECRET']);
  assert.deepEqual(parseSecretNames('⛅️ wrangler\n[]'), []);
  assert.equal(parseSecretNames('Worker not found'), null);
});

test('existing secrets: a new Worker has none; an unreadable answer stops instead of making a new owner key', () => {
  assert.deepEqual(existingSecrets({ code: 0, out: '[{"name":"OWNER_KEY","type":"secret_text"}]' }), ['OWNER_KEY']);
  assert.deepEqual(existingSecrets({ code: 1, out: '✘ [ERROR] Worker "shuttle" not found.\n\nIf this is a new Worker, run `wrangler deploy` first to create it.' }), []);
  assert.deepEqual(existingSecrets({ code: 1, out: 'This Worker does not exist on your account. [code: 10007]' }), []);
  assert.throws(() => existingSecrets({ code: 1, out: 'fetch failed' }), /none were changed/);
  assert.throws(() => existingSecrets({ code: 0, out: 'something else' }), /none were changed/);
});

test('sign-in detection and bucket choice', () => {
  assert.equal(isSignedOut('You are not authenticated. Please run `wrangler login`.'), true);
  assert.equal(isSignedOut('👋 You are logged in with an OAuth Token, associated with the email a@b.c.'), false);
  const list = 'Listing buckets...\nname:           shuttle-videos\ncreation_date:  2026-01-01\n\nname:           other\n';
  assert.deepEqual(parseBucketNames(list), ['shuttle-videos', 'other']);
  assert.deepEqual(chooseBucket({ recorded: null, existing: [], suffix: 'abc123' }), { name: 'shuttle-videos', create: true });
  assert.deepEqual(chooseBucket({ recorded: null, existing: ['shuttle-videos'], suffix: 'abc123' }), { name: 'shuttle-videos-abc123', create: true });
  assert.deepEqual(chooseBucket({ recorded: 'shuttle-videos-x1y2z3', existing: ['shuttle-videos-x1y2z3'], suffix: 'abc123' }), { name: 'shuttle-videos-x1y2z3', create: false });
  // Setup ran before (the database exists) but wrangler.local.toml is gone: reuse the one Shuttle bucket.
  assert.deepEqual(chooseBucket({ recorded: null, existing: ['other', 'shuttle-videos'], suffix: 'abc123', serverExists: true }), { name: 'shuttle-videos', create: false });
  assert.deepEqual(chooseBucket({ recorded: null, existing: ['shuttle-videos-x1y2z3'], suffix: 'abc123', serverExists: true }), { name: 'shuttle-videos-x1y2z3', create: false });
  assert.throws(() => chooseBucket({ recorded: null, existing: ['shuttle-videos', 'shuttle-videos-x1y2z3'], suffix: 'abc123', serverExists: true }), /--bucket=/);
  assert.deepEqual(chooseBucket({ recorded: 'shuttle-videos', existing: ['shuttle-videos-x1y2z3'], suffix: 'abc123', override: 'shuttle-videos-x1y2z3' }), { name: 'shuttle-videos-x1y2z3', create: false });
  let i = 0;
  const s = randomSuffix(() => new Uint8Array([[255, 0, 35, 36, 1, 2, 3][i++ % 7]]));
  assert.equal(s, 'a9abcd', '255 is rejected (no modulo bias), then 0→a, 35→9, 36→a, 1→b, 2→c, 3→d');
});

test('database id parsing from create and list output', () => {
  assert.equal(parseDatabaseId(`✅ Successfully created DB 'shuttle'\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "shuttle"\ndatabase_id = "${UUID}"`), UUID);
  assert.equal(parseDatabaseId(`{ "d1_databases": [{ "binding": "DB", "database_name": "shuttle", "database_id": "${UUID}" }] }`), UUID);
  assert.equal(parseDatabaseId('nothing here'), null);
  assert.equal(findDatabaseId(`[{"uuid":"${UUID}","name":"shuttle"},{"uuid":"11111111-2222-3333-4444-555555555555","name":"other"}]`), UUID);
  assert.equal(findDatabaseId('[]'), null);
});

test('wrangler.local.toml = the template with the real id and bucket; read back', () => {
  const out = renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos-abc123' });
  assert.match(out, new RegExp(`^database_id = "${UUID}"$`, 'm'));
  assert.match(out, /^bucket_name = "shuttle-videos-abc123"/m);
  assert.ok(!out.includes('REPLACED_BY_SETUP'));
  assert.ok(out.includes('[[ratelimits]]') && out.includes('crons = ["17 3 * * *"]'));
  assert.doesNotMatch(out, /OWNER_KEY\s*=|shk_/, 'no secrets in the file');
  assert.deepEqual(readLocalToml(out), { databaseId: UUID, bucketName: 'shuttle-videos-abc123' });
  assert.throws(() => renderLocalToml(TEMPLATE, { databaseId: 'x', bucketName: 'b' }));
  assert.throws(() => renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'Bad_Name' }));
});

test('workers.dev address and the final message', () => {
  assert.equal(parseWorkersDevUrl('Uploaded shuttle\nDeployed shuttle triggers\n  https://shuttle.acme.workers.dev\n  schedule: 17 3 * * *'), 'https://shuttle.acme.workers.dev');
  assert.equal(parseWorkersDevUrl('no address'), null);
  const key = 'shk_' + 'k'.repeat(43);
  assert.equal(readyMessage('https://shuttle.acme.workers.dev', key),
    'Shuttle server is ready.\nServer address: https://shuttle.acme.workers.dev\n' +
    `Owner key:      ${key}   (shown once; keep it secret)\nPaste both into Shuttle > Set up your server.`);
  assert.match(readyMessage('https://x.workers.dev', null), /unchanged/);
});

test('rotation warnings say plainly what stops working; only "yes" goes on', () => {
  assert.deepEqual(rotationWarnings({}), []);
  const [cookie] = rotationWarnings({ rotateCookieKey: true });
  assert.match(cookie, /type the password again/);
  assert.match(cookie, /Passwords themselves keep working/);
  const [pepper] = rotationWarnings({ rotatePepper: true });
  assert.match(pepper, /^WARNING/);
  assert.match(pepper, /Every link password you have set will STOP WORKING/);
  assert.match(pepper, /set its password again/);
  assert.match(pepper, /cannot be undone/);
  assert.equal(rotationWarnings({ rotateCookieKey: true, rotatePepper: true }).length, 2);
  assert.equal(confirmsRotation('yes'), true);
  assert.equal(confirmsRotation(' YES \n'), true);
  for (const a of ['', 'y', 'no', 'yes please']) assert.equal(confirmsRotation(a), false, a);
});

test('setup.mjs asks before rotating and passes every option to the secret step', () => {
  const src = readFileSync(new URL('../scripts/setup.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(!\(await confirmRotation\(args\)\)\)/);
  const flow = readFileSync(new URL('../scripts/setup-flow.mjs', import.meta.url), 'utf8');
  assert.match(flow, /secretsToCreate\(existingSecrets\(listed\), args\)/);
  // The confirmation comes before anything talks to Cloudflare.
  assert.ok(src.indexOf('await confirmRotation(args)') < src.indexOf('await signIn()'));
});

test('config: wrangler.local.toml is preferred; update looks names up only when it is missing', () => {
  const local = renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos-abc123' });
  assert.equal(needsLookup({ local, mode: 'update' }), false);
  assert.equal(needsLookup({ local: null, mode: 'update' }), true);
  assert.equal(needsLookup({ local: TEMPLATE, mode: 'update' }), true, 'the template has no real database id');
  assert.equal(needsLookup({ local, mode: 'update', override: 'shuttle-videos' }), true);
  assert.equal(needsLookup({ local, mode: 'setup' }), true, 'setup checks the bucket is still there');

  // The local file wins over what the account lists.
  const dbs = JSON.stringify([{ uuid: '11111111-2222-3333-4444-555555555555', name: 'shuttle' }]);
  assert.deepEqual(planStorage({ local, bucketList: null, databaseList: null, suffix: 'zzzzzz', mode: 'update' }),
    { databaseId: UUID, bucketName: 'shuttle-videos-abc123', createBucket: false, createDatabase: false });
  assert.deepEqual(planStorage({ local, bucketList: 'name: shuttle-videos-abc123\nname: shuttle-videos\n', databaseList: dbs, suffix: 'zzzzzz', mode: 'setup' }),
    { databaseId: UUID, bucketName: 'shuttle-videos-abc123', createBucket: false, createDatabase: false });
  // No local file (a fresh clone): found by name in the account.
  assert.deepEqual(planStorage({ local: null, bucketList: 'name: shuttle-videos-x1y2z3\n', databaseList: `[{"uuid":"${UUID}","name":"shuttle"}]`, suffix: 'zzzzzz', mode: 'update' }),
    { databaseId: UUID, bucketName: 'shuttle-videos-x1y2z3', createBucket: false, createDatabase: false });
  // Update never makes anything.
  assert.throws(() => planStorage({ local: null, bucketList: '', databaseList: '[]', suffix: 'zzzzzz', mode: 'update' }), /Run npm run setup/);
  assert.throws(() => planStorage({ local: null, bucketList: '', databaseList: `[{"uuid":"${UUID}","name":"shuttle"}]`, suffix: 'zzzzzz', mode: 'update' }), /not in this Cloudflare account/);
  // A new account: setup makes both.
  assert.deepEqual(planStorage({ local: null, bucketList: '', databaseList: '[]', suffix: 'zzzzzz', mode: 'setup' }),
    { databaseId: null, bucketName: 'shuttle-videos', createBucket: true, createDatabase: true });
});

test('every wrangler step after the config uses wrangler.local.toml; migrations cannot be skipped by a missing terminal', () => {
  assert.equal(LOCAL_CONFIG, 'wrangler.local.toml');
  for (const args of [WRANGLER.migrate, WRANGLER.secretList, WRANGLER.secretPut('OWNER_KEY'), WRANGLER.deploy]) {
    assert.deepEqual(args.slice(-2), ['-c', 'wrangler.local.toml']);
  }
  assert.deepEqual(WRANGLER.migrate, ['d1', 'migrations', 'apply', 'shuttle', '--remote', '--force', '-c', 'wrangler.local.toml']);
});

// ---- storage cap, account and spawn helpers ----------------------------------------------------

import {
  computeStorageCap, formatAccountChoices, parseAccountChoice, parseAccounts, parseBucketSize, parseSize,
  quoteArg, readLocalCap, wranglerCommand,
} from '../scripts/setup-lib.mjs';

test('parseSize: what wrangler prints, with decimal and binary units, a comma as decimal mark, and junk', () => {
  assert.equal(parseSize('0 B'), 0);
  assert.equal(parseSize('1.23 GB'), 1_230_000_000);
  assert.equal(parseSize('980 kB'), 980_000);
  assert.equal(parseSize('12.3 MB'), 12_300_000);
  assert.equal(parseSize('1,23 GB'), 1_230_000_000);
  assert.equal(parseSize('1,234.5 MB'), 1_234_500_000);
  assert.equal(parseSize('2 GiB'), 2 * 1024 ** 3);
  assert.equal(parseSize('1.5 TB'), 1_500_000_000_000);
  assert.equal(parseSize(4096), 4096);
  for (const bad of ['', 'big', '-1 GB', '1 XB', null, undefined, {}, NaN]) assert.equal(parseSize(bad), null, String(bad));
});

test('parseBucketSize: JSON from r2 bucket info --json, the text form, and nonsense', () => {
  assert.equal(parseBucketSize('{"name":"a","object_count":"1,234","bucket_size":"4.56 GB"}'), 4_560_000_000);
  assert.equal(parseBucketSize('{"bucket_size": 1000}'), 1000);
  assert.equal(parseBucketSize(' ⛅️ wrangler 4.171.0\n{\n  "bucket_size": "0 B"\n}\n'), 0);
  assert.equal(parseBucketSize("Getting info for 'a'...\nname:  a\nobject_count:  3\nbucket_size:  980 kB\n"), 980_000);
  assert.equal(parseBucketSize('{"name":"a"}'), null);
  assert.equal(parseBucketSize('✘ [ERROR] not found'), null);
  assert.equal(parseBucketSize(''), null);
});

test('computeStorageCap: 10 GB free, minus 1 GB spare, minus the others; never above 9 GB, never below 0', () => {
  const sz = (/** @type {(number|null)[]} */ ...bytes) => bytes.map((b, i) => ({ name: `b${i}`, bytes: b }));
  assert.equal(computeStorageCap({ sizes: [] }).cap, 9e9);
  assert.equal(computeStorageCap({ sizes: sz(0, 0) }).cap, 9e9);
  assert.equal(computeStorageCap({ sizes: sz(0, 1e6) }).cap, 8.9e9, 'floor: even 1 MB of others costs one 100 MB step, so the margin stays whole');
  assert.deepEqual(computeStorageCap({ sizes: sz(4e9) }), { cap: 5e9, others: 4e9, unknown: [], lowered: true });
  assert.equal(computeStorageCap({ sizes: sz(4_040_000_000) }).cap, 4_900_000_000, 'rounded down to 100 MB, never up');
  assert.equal(computeStorageCap({ sizes: sz(4_001_000_000) }).cap, 4_900_000_000, 'floor, not round: the 1 GB margin is never eaten');
  assert.equal(computeStorageCap({ sizes: sz(4_100_000_001) }).cap, 4_800_000_000);
  assert.equal(computeStorageCap({ sizes: sz(9.5e9, 3e9) }).cap, 0);
  assert.deepEqual(computeStorageCap({ sizes: sz(2e9, null) }).unknown, ['b1']);
  assert.equal(computeStorageCap({ sizes: sz(2e9, null) }).cap, 7e9);
  assert.equal(computeStorageCap({ sizes: sz(null, null), fallback: 6e9 }).cap, 6e9, 'nothing readable: keep what was');
});

test('renderLocalToml writes the cap into MAX_TOTAL_BYTES and readLocalCap reads it back; the template stays 9 GB', () => {
  const out = renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos', maxTotalBytes: 4_500_000_000 });
  assert.match(out, /^MAX_TOTAL_BYTES = "4500000000"/m);
  assert.equal(readLocalCap(out), 4_500_000_000);
  assert.match(out, /^MAX_VIDEO_BYTES = "4000000000"/m, 'other settings are untouched');
  assert.equal(readLocalCap(renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos' })), 9_000_000_000);
  assert.match(TEMPLATE, /^MAX_TOTAL_BYTES = "9000000000"/m);
  assert.throws(() => renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos', maxTotalBytes: -1 }), /whole number/);
  assert.throws(() => renderLocalToml(TEMPLATE, { databaseId: UUID, bucketName: 'shuttle-videos', maxTotalBytes: 1.5 }), /whole number/);
  assert.throws(() => renderLocalToml('database_id = "x"', { databaseId: UUID, bucketName: 'shuttle-videos', maxTotalBytes: 5 }));
});

test('parseAccounts: whoami --json, the text table, and nothing readable', () => {
  const a = 'a'.repeat(32);
  const b = 'B'.repeat(32);
  assert.deepEqual(parseAccounts(JSON.stringify({ loggedIn: true, accounts: [{ name: 'Me', id: a }, { name: 'Co', id: b }, { name: 'bad', id: 'x' }] })), [
    { name: 'Me', id: a },
    { name: 'Co', id: b.toLowerCase() },
  ]);
  const table = `Getting User settings...\n┌────┬────┐\n│ Account Name │ Account ID │\n├────┼────┤\n│ Me's Account │ ${a} │\n│ Work │ ${a.replace(/a/g, 'c')} │\n└────┴────┘`;
  assert.deepEqual(parseAccounts(table).map((x) => x.name), ["Me's Account", 'Work']);
  assert.deepEqual(parseAccounts('You are not authenticated.'), []);
  assert.deepEqual(parseAccounts('{"loggedIn":false}'), []);
  const list = [{ name: 'One', id: a }, { name: 'Two', id: b.toLowerCase() }];
  assert.match(formatAccountChoices(list), /1\. One {2}\(a+\)\n {2}2\. Two/);
  assert.equal(parseAccountChoice(' 2 ', list), list[1]);
  assert.equal(parseAccountChoice(a, list), list[0]);
  assert.equal(parseAccountChoice('3', list), null);
  assert.equal(parseAccountChoice('', list), null);
});

test('wranglerCommand: never an argument list together with a shell (Node DEP0190)', () => {
  const args = ['secret', 'put', 'OWNER_KEY', '-c', 'wrangler.local.toml'];
  const own = wranglerCommand({ platform: 'win32', nodePath: 'C:\\Program Files\\nodejs\\node.exe', wranglerBin: 'C:\\s\\wrangler.js', args });
  assert.deepEqual(own, { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\s\\wrangler.js', ...args], shell: false });
  const win = wranglerCommand({ platform: 'win32', nodePath: 'node', wranglerBin: null, args });
  assert.deepEqual(win, { command: 'npx wrangler secret put OWNER_KEY -c wrangler.local.toml', args: [], shell: true });
  const mac = wranglerCommand({ platform: 'darwin', nodePath: 'node', wranglerBin: null, args });
  assert.deepEqual(mac, { command: 'npx', args: ['wrangler', ...args], shell: false });
  for (const c of [own, win, mac]) assert.ok(!(c.shell && c.args.length), 'shell: true only with one command string');
});

test('quoteArg: plain words as they are, spaces quoted, anything cmd.exe would act on refused', () => {
  assert.equal(quoteArg('--bucket=shuttle-videos'), '--bucket=shuttle-videos');
  assert.equal(quoteArg('C:\\a\\b.toml'), 'C:\\a\\b.toml');
  assert.equal(quoteArg('two words'), '"two words"');
  for (const bad of ['a&b', 'a|b', 'a"b', '%PATH%', 'a^b', 'a>b', 'a\nb']) assert.throws(() => quoteArg(bad), /Cannot pass/, bad);
});

test('setup.mjs starts wrangler through wranglerCommand and never passes an argument list with shell: true', () => {
  const src = readFileSync(new URL('../scripts/setup.mjs', import.meta.url), 'utf8');
  assert.match(src, /wranglerCommand\(/);
  assert.doesNotMatch(src, /shell:\s*process\.platform/);
  assert.match(src, /CLOUDFLARE_ACCOUNT_ID: accountId/);
  // The account is named before anything else talks to Cloudflare for real.
  assert.ok(src.indexOf('await signIn()') < src.indexOf('runSetup(deps, args)'));
});
