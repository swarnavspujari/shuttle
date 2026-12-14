// @ts-check
/**
 * npm run dev: your server on this computer with wrangler's local storage and database.
 * Uses wrangler.local.toml when setup made one, else the template. Makes local-only secrets in
 * .dev.vars (not committed) on first run and prints the local owner key.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const SERVER = fileURLToPath(new URL('..', import.meta.url));
const config = existsSync(join(SERVER, 'wrangler.local.toml')) ? 'wrangler.local.toml' : 'wrangler.toml';
const devVars = join(SERVER, '.dev.vars');

if (!existsSync(devVars)) {
  const b = (/** @type {number} */ n) => randomBytes(n).toString('base64url');
  const owner = 'shk_' + b(32);
  writeFileSync(
    devVars,
    `# Local-only secrets for npm run dev. Not your real server's secrets.\nOWNER_KEY=${owner}\nCOOKIE_SECRET=${b(32)}\nPASSWORD_PEPPER=${b(32)}\n`,
  );
  console.log(`Local owner key (this computer only): ${owner}`);
}

/** @param {string[]} args */
const run = (args) =>
  new Promise((resolve) => {
    const child = spawn('npx', ['wrangler', ...args], { cwd: SERVER, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('close', (code) => resolve(code));
  });

await run(['d1', 'migrations', 'apply', 'shuttle', '--local', '-c', config]);
await run(['dev', '-c', config, ...process.argv.slice(2)]);
