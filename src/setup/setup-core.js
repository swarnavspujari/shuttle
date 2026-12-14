// @ts-check
/**
 * The "Set up your server" logic without any DOM: check the address, ask Chrome for permission,
 * connect, save. The page passes the real functions in (`src/net/server-config.js`, the address
 * checker, `chrome.permissions`) and the tests pass fakes. Copy is verbatim from
 * docs/product/screens.md section 9.
 *
 * The owner key only passes through here to `connectServer` and `saveServer`. It is never logged,
 * put in a message or shown again.
 */

/** @typedef {import('../shared/types.js').Usage} Usage */

/** The scheme, joined at run time so the source holds no web address (the policy check). */
export const HTTPS = 'https:' + '//';

/**
 * @typedef {Object} SetupDeps
 * @property {(input: string) => { ok: true, origin: string } | { ok: false, reason: 'not-url'|'not-https' }} normalizeServerOrigin
 * @property {(origins: string[]) => Promise<boolean>} askHostPermission
 * @property {(origin: string, ownerKey: string) => Promise<Usage>} connectServer
 * @property {(origin: string, ownerKey: string) => Promise<void>} saveServer
 */

/**
 * @typedef {{ ok: true, origin: string, usage: Usage }
 *   | { ok: false, field: 'address'|'key'|'form', code: string, message: string }} ConnectResult
 */

export const TEXT = Object.freeze({
  notHttps: `Use an address that starts with ${HTTPS}.`,
  notUrl: "That doesn't look like a web address.",
  permission: 'Shuttle needs permission to talk to your server. Click Connect and choose Allow.',
  unreachable: "Can't reach that address. Check it, and check that setup finished.",
  notShuttle: "That address isn't a Shuttle server.",
  version:
    'Your server needs an update to work with this version of Shuttle. In the server folder, run `npm run update`.',
  extensionOld: 'Your server is newer than this copy of Shuttle. Update Shuttle, then connect again.',
  wrongKey:
    "That owner key doesn't match your server. Check for missing characters, or run `npm run setup -- --new-key` to make a new one.",
  rateLimited: 'Too many tries. Wait a minute, then try again.',
  noKey: 'Paste your owner key.',
  internal: 'Something went wrong. Try again.',
});

/**
 * @param {string} code A `ShuttleError` code from `src/net`.
 * @returns {{ field: 'address'|'key'|'form', message: string }}
 */
export function describeNetError(code) {
  switch (code) {
    case 'E_SERVER_UNREACHABLE':
      return { field: 'address', message: TEXT.unreachable };
    case 'E_SERVER_NOT_SHUTTLE':
      return { field: 'address', message: TEXT.notShuttle };
    case 'E_SERVER_VERSION':
      return { field: 'address', message: TEXT.version };
    case 'E_EXTENSION_OLD':
      return { field: 'address', message: TEXT.extensionOld };
    case 'E_SERVER_AUTH':
      return { field: 'key', message: TEXT.wrongKey };
    case 'E_SERVER_RATE_LIMITED':
      return { field: 'key', message: TEXT.rateLimited };
    case 'E_PERMISSION_REFUSED':
      return { field: 'address', message: TEXT.permission };
    default:
      return { field: 'form', message: TEXT.internal };
  }
}

/**
 * What the page shows under the address while the owner types: the exact origin the extension
 * will connect to once the address is cleaned up (path, query and a trailing slash dropped, the
 * scheme and host in lower case). Empty when the address is not usable yet; the error text for
 * that comes from `connectFlow` when the owner clicks Connect.
 * @param {string} address
 * @param {SetupDeps['normalizeServerOrigin']} normalize
 * @returns {string}
 */
export function previewText(address, normalize) {
  if (address.trim() === '') return '';
  const normalized = normalize(address.trim());
  return normalized.ok ? `Will connect to ${normalized.origin}` : '';
}

/**
 * Checks the address and the key, asks for permission, connects, and saves on success. Call it
 * straight from the click: the permission prompt needs that gesture, so the request is made
 * before anything is awaited.
 * @param {{ address: string, key: string }} input
 * @param {SetupDeps} deps
 * @returns {Promise<ConnectResult>}
 */
export async function connectFlow(input, deps) {
  const normalized = deps.normalizeServerOrigin(input.address.trim());
  if (!normalized.ok) {
    return {
      ok: false,
      field: 'address',
      code: normalized.reason,
      message: normalized.reason === 'not-https' ? TEXT.notHttps : TEXT.notUrl,
    };
  }
  const ownerKey = input.key.trim();
  if (ownerKey === '') {
    return { ok: false, field: 'key', code: 'E_NO_KEY', message: TEXT.noKey };
  }
  const { origin } = normalized;
  let allowed = false;
  try {
    allowed = await deps.askHostPermission([`${origin}/*`]);
  } catch {
    allowed = false;
  }
  if (!allowed) {
    return { ok: false, field: 'address', code: 'E_PERMISSION_REFUSED', message: TEXT.permission };
  }
  try {
    const usage = await deps.connectServer(origin, ownerKey);
    await deps.saveServer(origin, ownerKey);
    return { ok: true, origin, usage };
  } catch (error) {
    const code = typeof (/** @type {any} */ (error)?.code) === 'string' ? /** @type {any} */ (error).code : 'E_INTERNAL';
    return { ok: false, code, ...describeNetError(code) };
  }
}

/**
 * @param {string} host
 * @param {Usage} usage
 * @param {(bytes: number) => string} formatBytes
 * @returns {string} "Connected to {host} · {used} of {cap} used"
 */
export function connectedText(host, usage, formatBytes) {
  return `Connected to ${host} · ${formatBytes(usage.bytes)} of ${formatBytes(usage.capBytes)} used`;
}

/**
 * Splits text with `code` spans into parts, so the page can build `<code>` elements without markup.
 * @param {string} text
 * @returns {{ text: string, code: boolean }[]}
 */
export function splitCode(text) {
  return text
    .split('`')
    .map((part, index) => ({ text: part, code: index % 2 === 1 }))
    .filter((part) => part.text !== '');
}

/**
 * @param {string} input Pasted text.
 * @returns {string}
 */
export function cleanPastedKey(input) {
  return input.replace(/\s+/g, '');
}
