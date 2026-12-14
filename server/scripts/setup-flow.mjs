// @ts-check
/**
 * The steps of npm run setup and npm run update, in order (contracts 10.9). Everything that
 * touches the outside world comes in through `deps`, so the tests run these with a fake wrangler
 * (test/setup-flow.test.js). scripts/setup.mjs passes the real ones.
 */
import {
  DATABASE_NAME,
  WRANGLER,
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
 *   waitForHealth: (url: string) => Promise<void>,
 *   rand: (n: number) => Uint8Array,
 *   log: (line: string) => void,
 * }} Deps
 */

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
  deps.writeLocal(renderLocalToml(deps.template(), { databaseId, bucketName: plan.bucketName }));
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
  await deps.waitForHealth(url);
  return url;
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
  const url = await publish(deps);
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
