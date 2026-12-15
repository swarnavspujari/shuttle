// @ts-check
/** What the setup script says when wrangler fails for an account reason (pure: wrangler's text in, words out). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseWrangler, formatProblem } from '../scripts/setup-problems.mjs';

// Realistic wrangler output (wrangler 4.x), trimmed to the lines that matter.
const R2_NOT_ENABLED = [
  '',
  ' ⛅️ wrangler 4.171.0',
  '───────────────────',
  'Listing buckets...',
  '',
  '✘ [ERROR] A request to the Cloudflare API (/accounts/0123456789abcdef0123456789abcdef/r2/buckets) failed.',
  '',
  '  Please enable R2 through the Cloudflare Dashboard. [code: 10042]',
  '',
  '  If you think this is a bug, please open an issue at: https://github.com/cloudflare/workers-sdk/issues/new/choose',
  '',
].join('\n');

const NO_SUBDOMAIN = [
  ' ⛅️ wrangler 4.171.0',
  '───────────────────',
  'Total Upload: 412.51 KiB / gzip: 96.20 KiB',
  '',
  '✘ [ERROR] You need to register a workers.dev subdomain before publishing to workers.dev',
  '',
  '  Visit https://dash.cloudflare.com/0123456789abcdef0123456789abcdef/workers/onboarding to register a workers.dev subdomain.',
  '',
].join('\n');

const NO_SUBDOMAIN_PROMPT = [
  'Uploaded shuttle (3.12 sec)',
  'Looks like you have no workers.dev subdomain registered yet.',
  '? What would you like your workers.dev subdomain to be? It will be accessible at https://<SUBDOMAIN>.workers.dev',
].join('\n');

const NOT_LOGGED_IN = [
  ' ⛅️ wrangler 4.171.0',
  '───────────────────',
  'Getting User settings...',
  'You are not authenticated. Please run `wrangler login`.',
].join('\n');

const NON_INTERACTIVE = [
  '✘ [ERROR] In a non-interactive environment, it\'s necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work. Please go to https://developers.cloudflare.com/fundamentals/api/get-started/create-token/ for instructions on how to create an api token, and assign its value to CLOUDFLARE_API_TOKEN.',
].join('\n');

const SIGNED_IN = [
  ' ⛅️ wrangler 4.171.0',
  'Getting User settings...',
  '👋 You are logged in with an OAuth Token, associated with the email you@example.com.',
  '┌──────────────────┬──────────────────────────────────┐',
  '│ Account Name     │ Account ID                       │',
  '└──────────────────┴──────────────────────────────────┘',
].join('\n');

const DB_LIST = '[{"uuid":"0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0","name":"shuttle"}]';

test('R2 not switched on: finds code 10042 and says where to click in the dashboard', () => {
  const p = diagnoseWrangler(R2_NOT_ENABLED);
  assert.equal(p?.kind, 'r2-not-enabled');
  const text = formatProblem(p);
  assert.match(text, /storage/i);
  assert.match(text, /R2 Object Storage/);
  assert.match(text, /dash\.cloudflare\.com/);
  assert.match(text, /npm run setup/, 'tells them to run setup again afterwards');
  assert.doesNotMatch(text, /\b10042\b/, 'no error codes in the plain explanation');
});

test('R2: the message alone (no code) is enough', () => {
  assert.equal(diagnoseWrangler('Please enable R2 through the Cloudflare Dashboard.')?.kind, 'r2-not-enabled');
  assert.equal(diagnoseWrangler('something [code: 10042]')?.kind, 'r2-not-enabled');
});

test('no workers.dev subdomain: both the error and the prompt are found', () => {
  for (const out of [NO_SUBDOMAIN, NO_SUBDOMAIN_PROMPT]) {
    const p = diagnoseWrangler(out);
    assert.equal(p?.kind, 'no-subdomain');
    const text = formatProblem(p);
    assert.match(text, /Workers & Pages/);
    assert.match(text, /Subdomain/);
    assert.match(text, /npm run setup/);
  }
});

test('not signed in: whoami output and the non-interactive token error', () => {
  for (const out of [NOT_LOGGED_IN, NON_INTERACTIVE]) {
    const p = diagnoseWrangler(out);
    assert.equal(p?.kind, 'not-logged-in');
    const text = formatProblem(p);
    assert.match(text, /npx wrangler login/);
    assert.match(text, /Allow/);
  }
});

test('output with no account problem gives null (including a signed-in whoami and JSON lists)', () => {
  assert.equal(diagnoseWrangler(SIGNED_IN), null);
  assert.equal(diagnoseWrangler(DB_LIST), null);
  assert.equal(diagnoseWrangler(''), null);
  assert.equal(diagnoseWrangler('✘ [ERROR] Authentication error [code: 10000]'), null);
});

test('when several words match, the order of fixing is: sign in, then storage, then address', () => {
  assert.equal(diagnoseWrangler(`${NO_SUBDOMAIN}\n${R2_NOT_ENABLED}`)?.kind, 'r2-not-enabled');
  assert.equal(diagnoseWrangler(`${R2_NOT_ENABLED}\n${NOT_LOGGED_IN}`)?.kind, 'not-logged-in');
});

test('formatProblem(null) is empty, and every explanation is short plain words (no jargon)', () => {
  assert.equal(formatProblem(null), '');
  for (const out of [R2_NOT_ENABLED, NO_SUBDOMAIN, NOT_LOGGED_IN]) {
    const text = formatProblem(diagnoseWrangler(out));
    assert.ok(text.split('\n').length < 14, text);
    assert.doesNotMatch(text, /\b(R2 bucket|Worker|wrangler error|API token)\b/i);
  }
});

// The script itself, run against a pretend `npx wrangler` that prints what a fresh account prints.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {Record<string, { out: string, code: number }>} replies by wrangler's first two words
 * @param {Record<string, string>} [env] extra environment variables
 * @returns {{ code: number|null, text: string }}
 */
function runSetupWith(replies, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shuttle-fake-npx-'));
  try {
    writeFileSync(join(dir, 'fake.mjs'), `const a = process.argv.slice(3).join(' ');
const replies = ${JSON.stringify(replies)};
const hit = Object.keys(replies).find((k) => a.startsWith(k));
if (!hit) { process.stdout.write('{}'); process.exit(0); }
process.stdout.write(replies[hit].out);
process.exit(replies[hit].code);
`);
    writeFileSync(join(dir, 'npx.cmd'), '@node "%~dp0fake.mjs" npx %*\r\n');
    writeFileSync(join(dir, 'npx'), '#!/bin/sh\nexec node "$(dirname "$0")/fake.mjs" npx "$@"\n');
    chmodSync(join(dir, 'npx'), 0o755);
    // Run a copy of the scripts in a folder of their own, so the run cannot write into this repository
    // (wrangler.local.toml, the copied design files).
    const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
    mkdirSync(join(dir, 'server', 'scripts'), { recursive: true });
    for (const f of readdirSync(scripts)) copyFileSync(join(scripts, f), join(dir, 'server', 'scripts', f));
    copyFileSync(fileURLToPath(new URL('../wrangler.toml', import.meta.url)), join(dir, 'server', 'wrangler.toml'));
    const r = spawnSync(process.execPath, [join(dir, 'server', 'scripts', 'setup.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: '', ...env, PATH: `${dir}${process.platform === 'win32' ? ';' : ':'}${process.env['PATH'] ?? process.env['Path'] ?? ''}` },
      timeout: 30_000,
    });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the script: storage off in the account stops with the dashboard steps, not a bare wrangler error', () => {
  const r = runSetupWith({
    whoami: { out: SIGNED_IN, code: 0 },
    'wrangler whoami': { out: SIGNED_IN, code: 0 },
    'wrangler r2 bucket list': { out: R2_NOT_ENABLED, code: 1 },
  });
  assert.equal(r.code, 1);
  assert.match(r.text, /doesn't have storage turned on yet/);
  assert.match(r.text, /Storage & databases/);
  assert.doesNotMatch(r.text, /did not finish/);
});

test('the script: no workers.dev address stops with the dashboard steps', () => {
  const r = runSetupWith({
    'wrangler whoami': { out: SIGNED_IN, code: 0 },
    'wrangler r2 bucket list': { out: 'name: shuttle-videos\n', code: 0 },
    'wrangler d1 list': { out: DB_LIST, code: 0 },
    'wrangler d1 migrations': { out: 'ok', code: 0 },
    'wrangler secret list': { out: '[{"name":"OWNER_KEY"},{"name":"COOKIE_SECRET"},{"name":"PASSWORD_PEPPER"}]', code: 0 },
    'wrangler deploy': { out: NO_SUBDOMAIN, code: 1 },
  });
  assert.equal(r.code, 1);
  assert.match(r.text, /doesn't have a workers\.dev address yet/);
  assert.match(r.text, /Workers & Pages/);
});

test('the script: not signed in and the login fails says how to sign in', () => {
  const r = runSetupWith({
    'wrangler whoami': { out: NOT_LOGGED_IN, code: 1 },
    'wrangler login': { out: '', code: 1 },
  });
  assert.equal(r.code, 1);
  assert.match(r.text, /npx wrangler login/);
});

test('the script: a login with several accounts and no answer stops before anything is made, and names them', () => {
  const two = JSON.stringify({ loggedIn: true, accounts: [{ name: 'Personal', id: 'a'.repeat(32) }, { name: 'Work', id: 'b'.repeat(32) }] });
  const r = runSetupWith({ 'wrangler whoami': { out: two, code: 0 } });
  assert.equal(r.code, 1);
  assert.match(r.text, /2 accounts/);
  assert.match(r.text, /Work/);
  assert.match(r.text, /CLOUDFLARE_ACCOUNT_ID/);
  assert.doesNotMatch(r.text, /Making your/);
});

test('the script: CLOUDFLARE_ACCOUNT_ID picks the account, is printed first and is passed on to wrangler', () => {
  const two = JSON.stringify({ loggedIn: true, accounts: [{ name: 'Personal', id: 'a'.repeat(32) }, { name: 'Work', id: 'b'.repeat(32) }] });
  const r = runSetupWith(
    {
      'wrangler whoami': { out: two, code: 0 },
      'wrangler r2 bucket list': { out: R2_NOT_ENABLED, code: 1 }, // stops the run once past the account step
    },
    { CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32) },
  );
  assert.match(r.text, /Cloudflare account: Work \(b{32}\), from CLOUDFLARE_ACCOUNT_ID/);
  assert.match(r.text, /doesn't have storage turned on yet/);
  assert.doesNotMatch(r.text, /DEP0190/);
});
