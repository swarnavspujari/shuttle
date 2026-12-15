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
 * @param {{ databaseId: string, bucketName: string, maxTotalBytes?: number|null }} o
 *   maxTotalBytes replaces the template's MAX_TOTAL_BYTES (the storage cap the Worker reads).
 */
export function renderLocalToml(template, { databaseId, bucketName, maxTotalBytes = null }) {
  if (!UUID.test(databaseId)) throw new Error('databaseId must be a UUID');
  if (!BUCKET_NAME.test(bucketName)) throw new Error('bad bucket name');
  let out = template
    .replace(/^database_id\s*=\s*"[^"]*"/m, `database_id = "${databaseId}"`)
    .replace(/^bucket_name\s*=\s*"[^"]*"/m, `bucket_name = "${bucketName}"`);
  if (!out.includes(databaseId) || !out.includes(`bucket_name = "${bucketName}"`)) {
    throw new Error('wrangler.toml does not have the expected database_id and bucket_name lines');
  }
  if (maxTotalBytes !== null) {
    if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0) throw new Error('maxTotalBytes must be a whole number of bytes');
    if (!/^MAX_TOTAL_BYTES\s*=\s*"[^"]*"/m.test(out)) throw new Error('wrangler.toml does not have a MAX_TOTAL_BYTES line');
    out = out.replace(/^MAX_TOTAL_BYTES\s*=\s*"[^"]*"/m, `MAX_TOTAL_BYTES = "${maxTotalBytes}"`);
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
 * The storage cap recorded in an existing wrangler.local.toml (MAX_TOTAL_BYTES), or null.
 * @param {string} toml
 */
export function readLocalCap(toml) {
  const cap = /^MAX_TOTAL_BYTES\s*=\s*"(\d{1,15})"/m.exec(toml);
  return cap ? Number(cap[1]) : null;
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
  /** @param {string} name */
  bucketInfo: (name) => ['r2', 'bucket', 'info', name, '--json'],
  whoami: ['whoami', '--json'],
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

// ---------------------------------------------------------------------------------------------
// Storage cap (issue #6): R2's free 10 GB is for the whole account, not per bucket.
// ---------------------------------------------------------------------------------------------

/** The free R2 storage of an account (Cloudflare counts a GB as 10^9 bytes). */
export const R2_FREE_BYTES = 10_000_000_000;
/** What Shuttle may use when it is the only bucket: 1 GB under the free allowance. */
export const DEFAULT_CAP_BYTES = 9_000_000_000;
/** Kept free for the sizes being a little old, rounded, or growing before the next run. */
export const CAP_MARGIN_BYTES = 1_000_000_000;

const SIZE_UNITS = /** @type {Record<string, number>} */ ({
  B: 1,
  KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15,
  KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4, PIB: 1024 ** 5,
});

/**
 * "1.23 GB", "980 kB", "0 B", "1,23 GB" (a comma as the decimal mark) → bytes, rounded up. A plain
 * number is taken as bytes. Anything else → null.
 * @param {unknown} value
 * @returns {number|null}
 */
export function parseSize(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : null;
  if (typeof value !== 'string') return null;
  const m = /^\s*([0-9][0-9.,]*)\s*([kKMGTP]?i?B)?\s*$/.exec(value);
  if (!m) return null;
  let num = m[1];
  if (num.includes(',') && num.includes('.')) num = num.replace(/,/g, '');
  else if ((num.match(/,/g) || []).length === 1 && !num.includes('.')) num = num.replace(',', '.');
  else num = num.replace(/,/g, '');
  const n = Number(num);
  const unit = SIZE_UNITS[(m[2] || 'B').toUpperCase()];
  if (!Number.isFinite(n) || !unit) return null;
  return Math.ceil(n * unit);
}

/**
 * The size of a bucket from `wrangler r2 bucket info NAME --json` (or its text form, `bucket_size: …`).
 * Null when it cannot be read.
 * @param {string} output
 * @returns {number|null}
 */
export function parseBucketSize(output) {
  const start = output.indexOf('{');
  if (start >= 0) {
    try {
      const info = JSON.parse(output.slice(start, output.lastIndexOf('}') + 1));
      if (info && typeof info === 'object' && 'bucket_size' in info) return parseSize(info.bucket_size);
    } catch {
      // fall through to the text form
    }
  }
  const m = /^\s*"?bucket_size"?\s*[:=]\s*"?([^"\r\n]+?)"?,?\s*$/im.exec(output);
  return m ? parseSize(m[1]) : null;
}

/**
 * Where the cap goes, from how much the other buckets hold. `sizes` has one entry per other bucket,
 * null for one whose size could not be read. Without a number for every bucket the cap can only be
 * an estimate, so it is lowered by what is known and `unknown` lists the rest.
 * @param {{ sizes: { name: string, bytes: number|null }[], fallback?: number }} o
 *   fallback: the cap to keep when no other bucket could be read (default 9 GB)
 * @returns {{ cap: number, others: number, unknown: string[], lowered: boolean }}
 */
export function computeStorageCap({ sizes, fallback = DEFAULT_CAP_BYTES }) {
  const unknown = sizes.filter((s) => s.bytes === null).map((s) => s.name);
  const known = sizes.filter((s) => s.bytes !== null);
  const others = known.reduce((sum, s) => sum + /** @type {number} */ (s.bytes), 0);
  if (sizes.length > 0 && known.length === 0) return { cap: fallback, others: 0, unknown, lowered: false };
  const room = Math.max(0, R2_FREE_BYTES - CAP_MARGIN_BYTES - others);
  // Whole 100 MB steps, rounded down so the 1 GB margin is never eaten.
  const cap = Math.floor(Math.min(DEFAULT_CAP_BYTES, room) / 1e8) * 1e8;
  return { cap, others, unknown, lowered: cap < DEFAULT_CAP_BYTES };
}

/** @param {number} bytes e.g. 5800000000 → "5.8 GB" */
export function formatGB(bytes) {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/**
 * The lines setup prints about the cap it decided on.
 * @param {ReturnType<typeof computeStorageCap>} r
 * @param {{ checked: number, failedAll?: boolean, keptCap?: number|null }} ctx
 *   checked: how many other buckets there are; failedAll: the list or every size could not be read
 * @returns {string[]}
 */
export function describeStorageCap(r, { checked, failedAll = false, keptCap = null }) {
  if (failedAll) {
    const kept = keptCap ?? DEFAULT_CAP_BYTES;
    return [
      `Could not read the size of the other storage buckets in this account, so Shuttle's storage cap stays at ${formatGB(kept)}.`,
      `Cloudflare's free 10 GB is for the whole account: if other buckets hold more than ${formatGB(R2_FREE_BYTES - kept)}, Shuttle can pass it.`,
      'Run npm run update again to retry.',
    ];
  }
  const lines = [];
  if (checked === 0) {
    lines.push(`No other storage buckets in this account: Shuttle's storage cap is ${formatGB(r.cap)}, under Cloudflare's free 10 GB.`);
  } else if (!r.lowered) {
    lines.push(`Other storage buckets in this account hold ${formatGB(r.others)}. Shuttle's storage cap stays at ${formatGB(r.cap)}, under Cloudflare's free 10 GB.`);
  } else if (r.cap === 0) {
    lines.push(
      `Other storage buckets in this account hold ${formatGB(r.others)}, which leaves no room for Shuttle under Cloudflare's free 10 GB. ` +
        "Shuttle's storage cap is 0: no new video will be sent to your server until you free space or pay for more R2.",
    );
  } else {
    lines.push(
      `Other storage buckets in this account hold ${formatGB(r.others)}. Cloudflare's free 10 GB is for the whole account, ` +
        `so Shuttle's storage cap is ${formatGB(r.cap)} (not ${formatGB(DEFAULT_CAP_BYTES)}), keeping 1 GB spare.`,
    );
  }
  if (r.unknown.length) {
    lines.push(`Could not read the size of: ${r.unknown.join(', ')}. They are not counted, so the cap may be too high.`);
  }
  if (checked > 0) lines.push('Run npm run update after you add a lot to your other buckets, and the cap is worked out again.');
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Which Cloudflare account (issue #8).
// ---------------------------------------------------------------------------------------------

/**
 * The accounts in `wrangler whoami --json` output ({ accounts: [{ id, name }] }) or, failing that,
 * in the table `wrangler whoami` prints (`│ Account Name │ Account ID │` rows).
 * @param {string} output
 * @returns {{ name: string, id: string }[]}
 */
export function parseAccounts(output) {
  const start = output.indexOf('{');
  if (start >= 0) {
    try {
      const who = JSON.parse(output.slice(start, output.lastIndexOf('}') + 1));
      if (who && Array.isArray(who.accounts)) {
        return who.accounts
          .filter((/** @type {any} */ a) => a && typeof a.id === 'string' && /^[0-9a-f]{32}$/i.test(a.id))
          .map((/** @type {any} */ a) => ({ name: typeof a.name === 'string' ? a.name : a.id, id: a.id.toLowerCase() }));
      }
    } catch {
      // fall through to the table
    }
  }
  const rows = [...output.matchAll(/^\s*[│|]\s*(.+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]?\s*$/gim)];
  return rows.map((m) => ({ name: m[1], id: m[2].toLowerCase() }));
}

/**
 * Decides which account wrangler will use.
 *  - env: CLOUDFLARE_ACCOUNT_ID is set → that one (an id that is not one of the accounts is an error)
 *  - one: the only account
 *  - choose: several, none named → the person has to pick (a prompt, or the environment variable)
 *  - unknown: the list could not be read → wrangler's own choice stands
 * @param {{ accounts: { name: string, id: string }[], envId?: string|null }} o
 * @returns {{ kind: 'env'|'one'|'unknown', account: { name: string, id: string }|null }
 *   | { kind: 'choose', accounts: { name: string, id: string }[] }}
 */
export function planAccount({ accounts, envId = null }) {
  const wanted = envId ? envId.trim().toLowerCase() : '';
  if (wanted) {
    if (!/^[0-9a-f]{32}$/.test(wanted)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be the 32-character account id (Cloudflare dashboard > the account\'s ... menu > Copy account ID).');
    if (accounts.length && !accounts.some((a) => a.id === wanted)) {
      throw new Error(
        `CLOUDFLARE_ACCOUNT_ID is ${wanted}, which is not one of the accounts you can use here:\n` +
          accounts.map((a) => `  ${a.name}  ${a.id}`).join('\n'),
      );
    }
    return { kind: 'env', account: accounts.find((a) => a.id === wanted) || { name: wanted, id: wanted } };
  }
  if (accounts.length === 1) return { kind: 'one', account: accounts[0] };
  if (accounts.length > 1) return { kind: 'choose', accounts };
  return { kind: 'unknown', account: null };
}

/** @param {{ name: string, id: string }[]} accounts */
export function formatAccountChoices(accounts) {
  return accounts.map((a, i) => `  ${i + 1}. ${a.name}  (${a.id})`).join('\n');
}

/**
 * The account a typed answer names: its number in the list, or its id. Null for anything else.
 * @param {string} answer
 * @param {{ name: string, id: string }[]} accounts
 */
export function parseAccountChoice(answer, accounts) {
  const a = answer.trim().toLowerCase();
  if (/^\d{1,3}$/.test(a)) return accounts[Number(a) - 1] || null;
  return accounts.find((x) => x.id === a) || null;
}

// ---------------------------------------------------------------------------------------------
// Running wrangler without `shell: true` plus an argument list (Node's DEP0190).
// ---------------------------------------------------------------------------------------------

/**
 * One argument for a Windows command line (cmd.exe). Plain words stay as they are; anything else
 * is wrapped in double quotes. Characters cmd.exe would act on inside quotes are refused, so an odd
 * argument stops here instead of running something else.
 * @param {string} arg
 */
export function quoteArg(arg) {
  if (/^[A-Za-z0-9_@+=:,./\\-]+$/.test(arg)) return arg;
  if (/["\r\n%^&|<>!]/.test(arg)) throw new Error(`Cannot pass this argument to wrangler safely: ${JSON.stringify(arg)}`);
  return `"${arg}"`;
}

/**
 * How to start wrangler. The wrangler in server/node_modules runs straight under this Node (no shell,
 * so no .cmd file and no quoting problem on Windows). Without it (setup run before npm install),
 * `npx wrangler` runs as ONE command string through the shell on Windows, and as a plain spawn
 * elsewhere. Never an argument list together with `shell: true`.
 * @param {{ platform: string, nodePath: string, wranglerBin: string|null, args: string[] }} o
 *   wranglerBin: the path of wrangler's bin/wrangler.js when it exists
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
export function wranglerCommand({ platform, nodePath, wranglerBin, args }) {
  if (wranglerBin) return { command: nodePath, args: [wranglerBin, ...args], shell: false };
  if (platform === 'win32') return { command: ['npx', 'wrangler', ...args].map(quoteArg).join(' '), args: [], shell: true };
  return { command: 'npx', args: ['wrangler', ...args], shell: false };
}
