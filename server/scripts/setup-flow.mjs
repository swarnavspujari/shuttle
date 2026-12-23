// @ts-check
/**
 * The steps of npm run setup and npm run update, in order (contracts 10.9). Everything that
 * touches the outside world comes in through `deps`, so the tests run these with a fake wrangler
 * (test/setup-flow.test.js). scripts/setup.mjs passes the real ones.
 */
import {
  DATABASE_NAME,
  DEFAULT_CAP_BYTES,
  WRANGLER,
  computeStorageCap,
  describeStorageCap,
  formatAccountChoices,
  parseAccountChoice,
  parseAccounts,
  parseBucketNames,
  parseBucketSize,
  planAccount,
  readLocalCap,
  existingSecrets,
  needsLookup,
  newOwnerKey,
  newSecret,
  parseDatabaseId,
  parseWorkersDevUrl,
  planStorage,
  randomSuffix,
  readyMessage,
  renderLocalToml,
  secretsToCreate,
} from './setup-lib.mjs';

/**
 * @typedef {{ input?: string, quiet?: boolean, allowFail?: boolean }} RunOptions
 * @typedef {{
 *   wrangler: (args: string[], o?: RunOptions) => Promise<{ code: number, out: string }>,
 *   readLocal: () => string|null,
 *   writeLocal: (text: string) => void,
 *   template: () => string,
 *   copyDesign: () => Promise<void>,
 *   waitForHealth: (url: string, version: string|null) => Promise<void>,
 *   rand: (n: number) => Uint8Array,
 *   log: (line: string) => void,
 * }} Deps
 */

/**
 * Says which Cloudflare account wrangler will use, before anything is made or changed (npm run
 * setup and npm run update both start here). One account: used and named. Several: CLOUDFLARE_ACCOUNT_ID
 * names one, or the person picks (a typed number); with nobody to ask, it stops and says how. Returns
 * the account id to give every wrangler command as CLOUDFLARE_ACCOUNT_ID, or null when the list could
 * not be read (wrangler then picks its own).
 * @param {{ whoamiOut: string, envId?: string|null, ask?: ((question: string) => Promise<string>)|null,
 *   log: (line: string) => void }} o
 *   ask: null when nobody can answer (no terminal)
 * @returns {Promise<string|null>}
 */
export async function pickAccount({ whoamiOut, envId = null, ask = null, log }) {
  const plan = planAccount({ accounts: parseAccounts(whoamiOut), envId });
  if (plan.kind === 'unknown') {
    log("Could not read your Cloudflare account list, so wrangler picks the account. If that is the wrong one, run: npx wrangler whoami");
    return null;
  }
  if (plan.kind === 'env') {
    log(`Cloudflare account: ${plan.account.name} (${plan.account.id}), from CLOUDFLARE_ACCOUNT_ID.`);
    return plan.account.id;
  }
  if (plan.kind === 'one') {
    log(`Cloudflare account: ${plan.account.name} (${plan.account.id}).`);
    return plan.account.id;
  }
  const list = formatAccountChoices(plan.accounts);
  if (!ask) {
    throw new Error(
      `Your Cloudflare login has ${plan.accounts.length} accounts:\n${list}\n\n` +
        'Say which one to use by setting CLOUDFLARE_ACCOUNT_ID to its id, then run this again. ' +
        'In PowerShell: $env:CLOUDFLARE_ACCOUNT_ID="the-id"; npm run setup. In a Mac or Linux terminal: CLOUDFLARE_ACCOUNT_ID=the-id npm run setup',
    );
  }
  log(`Your Cloudflare login has ${plan.accounts.length} accounts:\n${list}`);
  for (let tries = 0; tries < 3; tries++) {
    const picked = parseAccountChoice(await ask('Which one should Shuttle use? Type its number: '), plan.accounts);
    if (picked) {
      log(`Cloudflare account: ${picked.name} (${picked.id}). To skip this question, set CLOUDFLARE_ACCOUNT_ID to that id.`);
      return picked.id;
    }
    log('That is not one of the numbers above.');
  }
  throw new Error('No account chosen. Nothing was changed.');
}

/**
 * Works out the storage cap (issue #6): Cloudflare's free 10 GB is per account, so what other buckets
 * hold comes off Shuttle's share. If the list or the sizes cannot be read it says so and keeps the cap
 * the last run wrote (else 9 GB). Prints what it decided.
 * @param {Deps} deps
 * @param {{ bucketName: string, bucketList: string|null, recordedCap: number|null }} o
 * @returns {Promise<number>} MAX_TOTAL_BYTES
 */
async function decideStorageCap(deps, { bucketName, bucketList, recordedCap }) {
  const keep = recordedCap ?? DEFAULT_CAP_BYTES;
  let listOut = bucketList;
  if (listOut === null) {
    const listed = await deps.wrangler(WRANGLER.bucketList, { quiet: true, allowFail: true });
    listOut = listed.code === 0 ? listed.out : null;
  }
  const others = listOut === null ? null : parseBucketNames(listOut).filter((n) => n !== bucketName);
  if (others === null) {
    for (const line of describeStorageCap({ cap: keep, others: 0, unknown: [], lowered: false }, { checked: 0, failedAll: true, keptCap: keep })) deps.log(line);
    return keep;
  }
  /** @type {{ name: string, bytes: number|null }[]} */
  const sizes = [];
  for (const name of others) {
    const info = await deps.wrangler(WRANGLER.bucketInfo(name), { quiet: true, allowFail: true });
    sizes.push({ name, bytes: info.code === 0 ? parseBucketSize(info.out) : null });
  }
  const result = computeStorageCap({ sizes, fallback: keep });
  const failedAll = sizes.length > 0 && sizes.every((s) => s.bytes === null);
  for (const line of describeStorageCap(result, { checked: sizes.length, failedAll, keptCap: keep })) deps.log(line);
  return result.cap;
}

/**
 * Finds (setup: and makes) the bucket and database, then writes wrangler.local.toml from the
 * current wrangler.toml with their names. Rewriting it each time carries new settings in
 * wrangler.toml (after git pull) to the server.
 * @param {Deps} deps
 * @param {import('./setup-lib.mjs').SetupArgs} args
 * @param {'setup'|'update'} mode
 */
async function prepareConfig(deps, args, mode) {
  const local = deps.readLocal();
  let bucketList = null;
  let databaseList = null;
  if (needsLookup({ local, override: args.bucket, mode })) {
    bucketList = (await deps.wrangler(WRANGLER.bucketList, { quiet: true })).out;
    databaseList = (await deps.wrangler(WRANGLER.databaseList, { quiet: true })).out;
  }
  const plan = planStorage({ local, bucketList, databaseList, override: args.bucket, suffix: randomSuffix(deps.rand), mode });

  if (plan.createBucket) {
    deps.log(`Making your storage: ${plan.bucketName}`);
    await deps.wrangler(WRANGLER.bucketCreate(plan.bucketName));
  }
  if (mode === 'setup') {
    // Unfinished sends are cleaned up after a day, even if the server's daily clean-up never runs.
    await deps.wrangler(WRANGLER.bucketLifecycle(plan.bucketName), { quiet: true, allowFail: true });
  }
  let databaseId = plan.databaseId;
  if (plan.createDatabase) {
    deps.log('Making your database.');
    databaseId = parseDatabaseId((await deps.wrangler(WRANGLER.databaseCreate)).out);
    if (!databaseId) throw new Error('Could not read the new database id from wrangler.');
  }
  if (!databaseId) throw new Error(`No ${DATABASE_NAME} database.`); // planStorage makes this unreachable
  const maxTotalBytes = await decideStorageCap(deps, {
    bucketName: plan.bucketName,
    bucketList,
    recordedCap: local ? readLocalCap(local) : null,
  });
  deps.writeLocal(renderLocalToml(deps.template(), { databaseId, bucketName: plan.bucketName, maxTotalBytes }));
}

/**
 * Sets the secrets that are missing and the ones the options replace. Returns the new owner key,
 * or null when it was kept.
 * @param {Deps} deps
 * @param {import('./setup-lib.mjs').SetupArgs} args
 */
async function setSecrets(deps, args) {
  const listed = await deps.wrangler(WRANGLER.secretList, { quiet: true, allowFail: true });
  const create = secretsToCreate(existingSecrets(listed), args);
  let ownerKey = null;
  for (const name of create) {
    const value = name === 'OWNER_KEY' ? newOwnerKey(deps.rand) : newSecret(deps.rand);
    if (name === 'OWNER_KEY') ownerKey = value;
    // On stdin, never as an argument; never written to a file.
    await deps.wrangler(WRANGLER.secretPut(name), { input: `${value}\n`, quiet: true });
    deps.log(`Set ${name}.`);
  }
  return ownerKey;
}

/**
 * Copies the design files, publishes the server and waits for it to answer.
 * @param {Deps} deps
 * @returns {Promise<string>} the workers.dev address
 */
async function publish(deps) {
  await deps.copyDesign();
  const res = await deps.wrangler(WRANGLER.deploy);
  const url = parseWorkersDevUrl(res.out);
  if (!url) throw new Error('Could not read your server address from wrangler. Look for a workers.dev address above.');
  await deps.waitForHealth(url, /^APP_VERSION\s*=\s*"([^"]+)"/m.exec(deps.readLocal() ?? '')?.[1] ?? null);
  return url;
}

/**
 * Waits until the server answers with the version just published: for some seconds after a deploy
 * Cloudflare can still answer with the one before.
 * @param {string} url
 * @param {string|null} version Null when it is not known: any Shuttle answer counts.
 * @param {{ fetch?: typeof fetch, waitMs?: number, everyMs?: number }} [o]
 * @returns {Promise<void>}
 */
export async function waitForHealth(url, version, { fetch: get = fetch, waitMs = 60_000, everyMs = 1500 } = {}) {
  const until = Date.now() + waitMs;
  /** @type {string|null} */
  let seen = null;
  do {
    try {
      const res = await get(`${url}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      const body = res.ok ? await res.json() : null;
      if (body?.name === 'shuttle') {
        seen = String(body.version);
        if (version === null || seen === version) return;
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, everyMs));
  } while (Date.now() < until);
  const seconds = Math.round(waitMs / 1000);
  if (seen === null) throw new Error(`Your server at ${url} did not answer within ${seconds} seconds. Try again in a minute.`);
  throw new Error(
    `Version ${version} was published, but your server at ${url} still answers with version ${seen} after ${seconds} seconds. Open ${url}/api/health in a minute: if it still says ${seen}, run this command again.`,
  );
}

/**
 * npm run setup: storage, database, database tables, secrets, publish. Safe to run again: what
 * exists is kept, and the owner key is only replaced with --new-key.
 * @param {Deps} deps
 * @param {import('./setup-lib.mjs').SetupArgs} args
 * @returns {Promise<string>} the text to print at the end
 */
export async function runSetup(deps, args) {
  await prepareConfig(deps, args, 'setup');
  await deps.wrangler(WRANGLER.migrate);
  const ownerKey = await setSecrets(deps, args);
  /** @type {string} */
  let url;
  try {
    url = await publish(deps);
  } catch (e) {
    // The server already has the new key, and it is shown only once: not lost with the error.
    if (ownerKey) deps.log(`Owner key:      ${ownerKey}   (shown once; keep it secret)`);
    throw e;
  }
  return readyMessage(url, ownerKey);
}

/**
 * npm run update: writes wrangler.local.toml again from the new wrangler.toml, adds the database
 * changes the new version needs (only the ones not applied yet), then publishes. Makes no storage,
 * database or secret.
 * @param {Deps} deps
 * @param {import('./setup-lib.mjs').SetupArgs} args
 * @returns {Promise<string>} the text to print at the end
 */
export async function runUpdate(deps, args) {
  await prepareConfig(deps, args, 'update');
  await deps.wrangler(WRANGLER.migrate);
  const url = await publish(deps);
  return `Your server is updated: ${url}`;
}
