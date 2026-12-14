// @ts-check
/**
 * Pure helpers for scripts/setup.mjs (tested in test/setup.test.js). No I/O here: randomness and
 * command output are passed in.
 */

export const SECRET_NAMES = Object.freeze(['OWNER_KEY', 'COOKIE_SECRET', 'PASSWORD_PEPPER']);
export const DEFAULT_BUCKET = 'shuttle-videos';
export const DATABASE_NAME = 'shuttle';
/** The config every wrangler command uses after setup or update has written it. */
export const LOCAL_CONFIG = 'wrangler.local.toml';

const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** Buckets that setup makes: `shuttle-videos` or `shuttle-videos-xxxxxx`. */
const SHUTTLE_BUCKET = /^shuttle-videos(?:-[a-z0-9]{6})?$/;

/**
 * @typedef {{ newKey: boolean, rotateCookieKey: boolean, rotatePepper: boolean, deployOnly: boolean,
 *   help: boolean, bucket: string|null }} SetupArgs
 */

/**
 * @param {string[]} argv process.argv.slice(2)
 * @returns {SetupArgs}
 */
export function parseArgs(argv) {
  const known = new Set(['--new-key', '--rotate-cookie-key', '--rotate-pepper', '--deploy-only', '--help', '-h']);
  let bucket = null;
  for (const a of argv) {
    if (a.startsWith('--bucket=')) {
      bucket = a.slice(9);
      if (!BUCKET_NAME.test(bucket)) throw new Error('--bucket must be the name of your storage bucket, like shuttle-videos');
    } else if (!known.has(a)) {
      throw new Error(`Unknown option ${a}. Options: --new-key, --rotate-cookie-key, --rotate-pepper, --bucket=…, --deploy-only.`);
    }
  }
  const deployOnly = argv.includes('--deploy-only');
  if (deployOnly && argv.some((a) => a === '--new-key' || a.startsWith('--rotate-'))) {
    throw new Error('--deploy-only does not change secrets. Run the new key or rotate option without it.');
  }
  return {
    newKey: argv.includes('--new-key'),
    rotateCookieKey: argv.includes('--rotate-cookie-key'),
    rotatePepper: argv.includes('--rotate-pepper'),
    deployOnly,
    help: argv.includes('--help') || argv.includes('-h'),
    bucket,
  };
}

/** @param {Uint8Array} bytes */
export function base64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

/** `shk_` + base64url(32 random bytes) (contracts 13.1). @param {(n: number) => Uint8Array} randomBytes */
export function newOwnerKey(randomBytes) {
  return 'shk_' + base64url(randomBytes(32));
}

/** base64url(32 random bytes). @param {(n: number) => Uint8Array} randomBytes */
export function newSecret(randomBytes) {
  return base64url(randomBytes(32));
}

/**
 * Which secrets to generate: the ones not set yet, plus the ones the options replace
 * (OWNER_KEY with --new-key, COOKIE_SECRET with --rotate-cookie-key, PASSWORD_PEPPER with
 * --rotate-pepper).
 * @param {string[]} existing names already set on the Worker
 * @param {{ newKey?: boolean, rotateCookieKey?: boolean, rotatePepper?: boolean }} [o]
 */
export function secretsToCreate(existing, o = {}) {
  const replace = new Set([
    ...(o.newKey ? ['OWNER_KEY'] : []),
    ...(o.rotateCookieKey ? ['COOKIE_SECRET'] : []),
    ...(o.rotatePepper ? ['PASSWORD_PEPPER'] : []),
  ]);
  return SECRET_NAMES.filter((n) => !existing.includes(n) || replace.has(n));
}

/**
 * What a rotation will do, in plain words, shown before anything changes. Empty when no
 * rotation was asked for.
 * @param {{ rotateCookieKey?: boolean, rotatePepper?: boolean }} o
 * @returns {string[]}
 */
export function rotationWarnings(o) {
  const out = [];
  if (o.rotateCookieKey) {
    out.push(
      'New cookie key: everyone who has unlocked a password-protected link will have to type the ' +
        'password again. Passwords themselves keep working.',
    );
  }
  if (o.rotatePepper) {
    out.push(
      'WARNING: New password pepper. Every link password you have set will STOP WORKING at once. ' +
        'Nobody can open a password-protected link until you set its password again in Shuttle ' +
        '(open the video, Share, Password). Links without a password are not affected. ' +
        'This cannot be undone.',
    );
  }
  return out;
}

/** The answer that lets a rotation go on (typed after the warning). @param {string} answer */
export function confirmsRotation(answer) {
  return answer.trim().toLowerCase() === 'yes';
}

/**
 * Names from `wrangler secret list --format json` (an array of { name, type }). Anything else → null.
 * @param {string} output
 * @returns {string[]|null}
 */
export function parseSecretNames(output) {
  const start = output.indexOf('[');
  if (start < 0) return null;
  try {
    const list = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1));
    return Array.isArray(list) ? list.map((s) => s && s.name).filter((n) => typeof n === 'string') : null;
  } catch {
    return null;
  }
}

/**
 * The secrets the Worker already has, from the result of `wrangler secret list`. A Worker that
 * does not exist yet has none. Any other answer stops setup: guessing "none" would replace the
 * owner key without being asked.
 * @param {{ code: number, out: string }} result
 * @returns {string[]}
 */
export function existingSecrets({ code, out }) {
  if (code === 0) {
    const names = parseSecretNames(out);
    if (names) return names;
  } else if (/Worker "[^"]*" not found|\[code: 10007\]/i.test(out)) {
    return [];
  }
  throw new Error(
    'Could not read which secret keys your server already has, so none were changed. ' +
      'Run npm run setup again in a minute.',
  );
}

/** @param {string} output of `wrangler whoami` */
export function isSignedOut(output) {
  return /not authenticated|not logged in|wrangler login/i.test(output);
}

/**
 * Bucket names from `wrangler r2 bucket list` text output (`name:  …` lines).
 * @param {string} output
 */
export function parseBucketNames(output) {
  return [...output.matchAll(/^\s*name:\s*([a-z0-9][a-z0-9-]{1,62})\s*$/gim)].map((m) => m[1]);
}

/**
 * The bucket to use, in this order: the one named with --bucket; the one recorded in
 * wrangler.local.toml; when the account already has a Shuttle database (setup ran before, but
 * wrangler.local.toml is gone), the one Shuttle bucket in the account; else `shuttle-videos` when
 * free, else `shuttle-videos-xxxxxx`.
 * @param {{ recorded: string|null, existing: string[], suffix: string, override?: string|null,
 *   serverExists?: boolean }} o
 * @returns {{ name: string, create: boolean }}
 */
export function chooseBucket({ recorded, existing, suffix, override = null, serverExists = false }) {
  if (override) return { name: override, create: !existing.includes(override) };
  if (recorded) return { name: recorded, create: !existing.includes(recorded) };
  if (serverExists) {
    const ours = existing.filter((n) => SHUTTLE_BUCKET.test(n));
    if (ours.length === 1) return { name: ours[0], create: false };
    if (ours.length > 1) {
      throw new Error(
        `Your Cloudflare account has more than one Shuttle storage bucket: ${ours.join(', ')}. ` +
          'Say which one your server uses, like this: npm run setup -- --bucket=shuttle-videos',
      );
    }
  }
  if (!existing.includes(DEFAULT_BUCKET)) return { name: DEFAULT_BUCKET, create: true };
  if (!/^[a-z0-9]{6}$/.test(suffix)) throw new Error('suffix must be 6 lowercase letters or digits');
  return { name: `${DEFAULT_BUCKET}-${suffix}`, create: true };
}

/** @param {(n: number) => Uint8Array} randomBytes */
export function randomSuffix(randomBytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 6) {
    const b = randomBytes(1)[0];
    if (b < 252) out += alphabet[b % 36]; // rejection sampling: no bias
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * The database id in `wrangler d1 create` output (TOML or JSON snippet).
 * @param {string} output
 */
export function parseDatabaseId(output) {
  const m = /database_id["']?\s*[=:]\s*["']([0-9a-f-]{36})["']/i.exec(output);
  if (m && UUID.test(m[1])) return m[1].toLowerCase();
  return null;
}

/**
 * The id of the `shuttle` database in `wrangler d1 list --json` output.
 * @param {string} output
 * @param {string} [name]
 */
export function findDatabaseId(output, name = DATABASE_NAME) {
  const start = output.indexOf('[');
  if (start < 0) return null;
  try {
    const list = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1));
    const db = Array.isArray(list) ? list.find((d) => d && d.name === name) : null;
    const id = db && (db.uuid || db.database_id || db.id);
    return typeof id === 'string' && UUID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * wrangler.local.toml: the template with the real database id and bucket name.
 * @param {string} template wrangler.toml
 * @param {{ databaseId: string, bucketName: string }} o
 */
export function renderLocalToml(template, { databaseId, bucketName }) {
  if (!UUID.test(databaseId)) throw new Error('databaseId must be a UUID');
  if (!BUCKET_NAME.test(bucketName)) throw new Error('bad bucket name');
  const out = template
    .replace(/^database_id\s*=\s*"[^"]*"/m, `database_id = "${databaseId}"`)
    .replace(/^bucket_name\s*=\s*"[^"]*"/m, `bucket_name = "${bucketName}"`);
  if (!out.includes(databaseId) || !out.includes(`bucket_name = "${bucketName}"`)) {
    throw new Error('wrangler.toml does not have the expected database_id and bucket_name lines');
  }
  return `# Written by npm run setup. Not committed. Your own database id and bucket name.\n${out}`;
}

/**
 * The bucket and database id recorded in an existing wrangler.local.toml.
 * @param {string} toml
 */
export function readLocalToml(toml) {
  const db = /^database_id\s*=\s*"([^"]+)"/m.exec(toml);
  const bucket = /^bucket_name\s*=\s*"([^"]+)"/m.exec(toml);
  return {
    databaseId: db && UUID.test(db[1]) ? db[1] : null,
    bucketName: bucket ? bucket[1] : null,
  };
}

/**
 * Whether the bucket and database have to be looked up in the account. Setup always looks (it
 * makes what is missing). Update trusts a complete wrangler.local.toml and only looks when that
 * file is missing or incomplete (a fresh clone of the code) or --bucket was given.
 * @param {{ local: string|null, override?: string|null, mode: 'setup'|'update' }} o
 */
export function needsLookup({ local, override = null, mode }) {
  if (mode === 'setup' || override) return true;
  const recorded = local ? readLocalToml(local) : null;
  return !(recorded && recorded.databaseId && recorded.bucketName);
}

/**
 * The database id and bucket name the server uses, and what setup still has to make.
 * Prefers wrangler.local.toml; else finds the `shuttle` database and the Shuttle bucket in the
 * account by name. Update makes nothing: when something is missing it stops and says what to run.
 * @param {{ local: string|null, bucketList: string|null, databaseList: string|null,
 *   override?: string|null, suffix: string, mode: 'setup'|'update' }} o
 *   bucketList and databaseList are wrangler's output, or null when they were not read.
 * @returns {{ databaseId: string|null, bucketName: string, createBucket: boolean, createDatabase: boolean }}
 */
export function planStorage({ local, bucketList, databaseList, override = null, suffix, mode }) {
  const recorded = local ? readLocalToml(local) : { databaseId: null, bucketName: null };
  if (bucketList === null) {
    if (mode === 'setup' || override || !recorded.databaseId || !recorded.bucketName) {
      throw new Error('planStorage: the bucket list is needed here');
    }
    return { databaseId: recorded.databaseId, bucketName: recorded.bucketName, createBucket: false, createDatabase: false };
  }
  const databaseId = recorded.databaseId || (databaseList === null ? null : findDatabaseId(databaseList));
  const bucket = chooseBucket({
    recorded: recorded.bucketName,
    existing: parseBucketNames(bucketList),
    suffix,
    override,
    serverExists: Boolean(databaseId),
  });
  const plan = { databaseId, bucketName: bucket.name, createBucket: bucket.create, createDatabase: !databaseId };
  if (mode === 'update') {
    if (plan.createDatabase) {
      throw new Error(
        'There is no Shuttle server in this Cloudflare account yet (no database called shuttle). ' +
          'Run npm run setup to make one. If you have a server, check that you are signed in to the ' +
          'right account: npx wrangler whoami',
      );
    }
    if (plan.createBucket) {
      throw new Error(
        `Your server's storage bucket ${plan.bucketName} is not in this Cloudflare account. ` +
          'Check that you are signed in to the right account (npx wrangler whoami), or name the ' +
          'bucket: npm run update -- --bucket=NAME',
      );
    }
  }
  return plan;
}

/** wrangler arguments for each step. Every step after the config is written uses wrangler.local.toml. */
export const WRANGLER = Object.freeze({
  bucketList: ['r2', 'bucket', 'list'],
  databaseList: ['d1', 'list', '--json'],
  /** @param {string} name */
  bucketCreate: (name) => ['r2', 'bucket', 'create', name],
  /** @param {string} name */
  bucketLifecycle: (name) => ['r2', 'bucket', 'lifecycle', 'add', name, 'abort-unfinished-sends', '--abort-multipart-days', '1', '--force'],
  databaseCreate: ['d1', 'create', DATABASE_NAME],
  // Applies only the migrations the database does not have yet; --force so a missing terminal
  // can never answer "no" to wrangler's question and skip them without an error.
  migrate: ['d1', 'migrations', 'apply', DATABASE_NAME, '--remote', '--force', '-c', LOCAL_CONFIG],
  secretList: ['secret', 'list', '--format', 'json', '-c', LOCAL_CONFIG],
  /** @param {string} name */
  secretPut: (name) => ['secret', 'put', name, '-c', LOCAL_CONFIG],
  deploy: ['deploy', '-c', LOCAL_CONFIG],
});

/**
 * The workers.dev address in `wrangler deploy` output.
 * @param {string} output
 */
export function parseWorkersDevUrl(output) {
  const m = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev\b/i.exec(output);
  return m ? m[0].toLowerCase() : null;
}

/**
 * The text printed once at the end (contracts 10.9).
 * @param {string} url
 * @param {string|null} ownerKey null when the key was kept
 */
export function readyMessage(url, ownerKey) {
  const key = ownerKey
    ? `${ownerKey}   (shown once; keep it secret)`
    : '(unchanged; run npm run setup -- --new-key to make a new one)';
  return [
    'Shuttle server is ready.',
    `Server address: ${url}`,
    `Owner key:      ${key}`,
    'Paste both into Shuttle > Set up your server.',
  ].join('\n');
}
