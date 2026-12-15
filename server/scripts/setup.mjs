// @ts-check
/**
 * npm run setup: makes your Shuttle server in your Cloudflare account (contracts 10.9).
 *
 *   npm run setup                    everything (safe to run again)
 *   npm run setup -- --new-key       also make a new owner key (the old one stops working)
 *   npm run setup -- --rotate-cookie-key
 *                                    new cookie key: everyone who unlocked a link types the password again
 *   npm run setup -- --rotate-pepper new password pepper: every link password stops working and
 *                                    must be set again (asks you to type yes first)
 *   npm run setup -- --bucket=NAME   use this storage bucket (only when setup asks for it)
 *   npm run update                   apply new database changes, then publish the server again
 *
 * Secrets are made here, passed to wrangler on stdin (never as arguments) and never written to a
 * file. The owner key is printed once, at the end, when it is new.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { WRANGLER, confirmsRotation, isSignedOut, parseArgs, rotationWarnings, wranglerCommand } from './setup-lib.mjs';
import { pickAccount, runSetup, runUpdate } from './setup-flow.mjs';
import { diagnoseWrangler, formatProblem } from './setup-problems.mjs';

const SERVER = fileURLToPath(new URL('..', import.meta.url));
const TEMPLATE = join(SERVER, 'wrangler.toml');
const LOCAL = join(SERVER, 'wrangler.local.toml');
const rand = (/** @type {number} */ n) => new Uint8Array(randomBytes(n));
const WRANGLER_BIN = join(SERVER, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
/** The account every wrangler command uses (CLOUDFLARE_ACCOUNT_ID), once it is known. */
let accountId = /** @type {string|null} */ (null);

/**
 * Runs wrangler: the copy in server/node_modules under this Node, else npx (see wranglerCommand). Output is captured (and shown unless quiet); `input` goes to stdin.
 * @param {string[]} args
 * @param {{ input?: string, quiet?: boolean, interactive?: boolean, allowFail?: boolean }} [o]
 * @returns {Promise<{ code: number, out: string }>}
 */
function wrangler(args, o = {}) {
  return new Promise((resolve, reject) => {
    const how = wranglerCommand({
      platform: process.platform,
      nodePath: process.execPath,
      wranglerBin: existsSync(WRANGLER_BIN) ? WRANGLER_BIN : null,
      args,
    });
    /** @type {import('node:child_process').SpawnOptions} */
    const options = {
      cwd: SERVER,
      shell: how.shell,
      env: accountId ? { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId } : process.env,
      stdio: o.interactive ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    };
    // With shell: true the command is one string and no argument list (Node's DEP0190).
    const child = how.args.length ? spawn(how.command, how.args, options) : spawn(how.command, options);
    let out = '';
    if (!o.interactive) {
      /** @param {Buffer} d */
      const add = (d) => {
        out += d.toString();
        if (!o.quiet) process.stdout.write(d);
      };
      child.stdout?.on('data', add);
      child.stderr?.on('data', add);
      if (o.input !== undefined) child.stdin?.end(o.input);
      else child.stdin?.end();
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && !o.allowFail) {
        // An account problem (not signed in, storage off, no workers.dev address) gets plain words
        // and the place to click, instead of wrangler's own error.
        const problem = formatProblem(diagnoseWrangler(out));
        reject(new Error(problem || `wrangler ${args[0]} ${args[1] || ''} did not finish (exit ${code}).`));
      } else resolve({ code: code ?? 1, out });
    });
  });
}

/**
 * Signs in when needed, then says which Cloudflare account will be used (and asks when there are
 * several). Runs before anything is made or changed.
 */
async function signIn() {
  let who = await wrangler(WRANGLER.whoami, { quiet: true, allowFail: true });
  if (who.code !== 0 || isSignedOut(who.out) || /"loggedIn":\s*false/.test(who.out)) {
    console.log("You're not signed in to Cloudflare yet. A browser window will open: sign in, then click Allow.");
    try {
      await wrangler(['login'], { interactive: true });
    } catch {
      throw new Error(formatProblem(diagnoseWrangler(who.out || 'not authenticated')));
    }
    who = await wrangler(WRANGLER.whoami, { quiet: true, allowFail: true });
  }
  accountId = await pickAccount({
    whoamiOut: who.out,
    envId: process.env['CLOUDFLARE_ACCOUNT_ID'] || null,
    ask: process.stdin.isTTY ? askLine : null,
    log: (line) => console.log(line),
  });
}

/** @param {string} question */
async function askLine(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * Shows what a rotation does and asks for "yes". Returns false when cancelled.
 * @param {import('./setup-lib.mjs').SetupArgs} args
 */
async function confirmRotation(args) {
  const warnings = rotationWarnings(args);
  if (!warnings.length) return true;
  console.log(`\n${warnings.join('\n\n')}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return confirmsRotation(await rl.question('Type yes to go on, or anything else to stop: '));
  } finally {
    rl.close();
  }
}

/** @returns {Promise<void>} */
async function copyDesign() {
  if (!existsSync(join(SERVER, '..', 'src', 'ui', 'tokens.css'))) return; // server folder on its own
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(SERVER, 'scripts', 'sync-ui.mjs')], { stdio: 'inherit' });
    child.on('close', (code) => (code === 0 ? resolve(undefined) : reject(new Error('Copying the design files did not finish.'))));
  });
}

/** @param {string} url */
async function waitForHealth(url) {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${url}/api/health`, { cache: 'no-store' });
      if (res.ok && (await res.json()).name === 'shuttle') return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Your server at ${url} did not answer within 30 seconds. Try again in a minute.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('npm run setup [-- --new-key | --rotate-cookie-key | --rotate-pepper | --bucket=NAME]   ·   npm run update');
    return;
  }
  if (!(await confirmRotation(args))) {
    console.log('Stopped. Nothing was changed.');
    return;
  }
  await signIn();
  /** @type {import('./setup-flow.mjs').Deps} */
  const deps = {
    wrangler,
    readLocal: () => (existsSync(LOCAL) ? readFileSync(LOCAL, 'utf8') : null),
    writeLocal: (text) => writeFileSync(LOCAL, text),
    template: () => readFileSync(TEMPLATE, 'utf8'),
    copyDesign,
    waitForHealth,
    rand,
    log: (line) => console.log(line),
  };
  const done = args.deployOnly ? await runUpdate(deps, args) : await runSetup(deps, args);
  console.log(`\n${done}\n`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
