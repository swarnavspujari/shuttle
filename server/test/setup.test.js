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
