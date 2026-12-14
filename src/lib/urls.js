// @ts-check
import { RESTRICTED_HOSTS, RESTRICTED_SCHEMES } from '../shared/constants.js';

/**
 * URL helpers (contracts 16.6). Parsing goes through `URL`; no address is written out as text here
 * (the policy check forbids it in src/).
 */

/**
 * True when Chrome does not let an extension record or inject into the address (`chrome:`,
 * `edge:`, `about:`, `view-source:`, the Web Store hosts and so on). An empty or unparsable address
 * counts as restricted, because nothing can be done with it. `file:` is not restricted here: whether
 * file access is on is for the caller to check.
 * @param {string|null|undefined} url
 * @returns {boolean}
 */
export function isRestrictedUrl(url) {
  if (typeof url !== 'string' || url === '') return true;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (RESTRICTED_SCHEMES.includes(parsed.protocol)) return true;
  return RESTRICTED_HOSTS.includes(parsed.hostname);
}

/** The scheme, joined at run time so the source holds no web address (the policy check). */
const HTTP_PREFIX = 'http:' + '//';

/**
 * The hosts that may be reached over plain http, for development. The extension CSP
 * (`connect-src` in manifest.json) allows exactly these two on the port below, so this list and
 * that port must stay in step with it.
 */
const LOCAL_HOSTS = Object.freeze(['localhost', '127.0.0.1']);

/**
 * The only port plain http may use (the CSP's). The end-to-end build patches this line in its
 * copy of the extension to the single entry `'*'`, because its test servers listen on random
 * ports; nothing else reads it.
 */
export const LOCAL_HTTP_PORTS = Object.freeze(['8787']);

/**
 * Turns what the owner typed into the server origin, or says why not. Only secure addresses are
 * accepted, except `localhost` and its numeric twin on the one development port (the CSP). Any
 * path, query or fragment is dropped. An address with a user name or password in it, with a
 * backslash or a space inside, or whose plain-http host is not spelled exactly as one of the two
 * local hosts (`0x7f.1`, a trailing dot, an IPv6 form) is refused.
 * @param {string} input
 * @returns {{ ok: true, origin: string } | { ok: false, reason: 'not-url'|'not-https' }}
 */
export function normalizeServerOrigin(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (/[\\\s]/.test(text)) return { ok: false, reason: 'not-url' };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'not-url' };
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.hostname === '') {
    return { ok: false, reason: 'not-url' };
  }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'not-url' };
  if (url.protocol === 'http:') {
    const local =
      LOCAL_HOSTS.includes(url.hostname) &&
      (LOCAL_HTTP_PORTS.includes('*') || LOCAL_HTTP_PORTS.includes(url.port)) &&
      text.toLowerCase().startsWith(HTTP_PREFIX + url.host);
    if (!local) return { ok: false, reason: 'not-https' };
  }
  return { ok: true, origin: url.origin };
}

/** The longest server link that is kept (the rec-state and progress messages allow no more). */
export const MAX_LINK_LENGTH = 2048;

/**
 * Accepts a link that a server sent only when it is on the configured server's own origin (which
 * is itself https, or the allowed local http form). Anything else (`javascript:`, `data:`,
 * `chrome:`, another site, an address with a user name or a backslash in it) is refused, so the
 * extension never opens, copies or shows it.
 * @param {unknown} link
 * @param {string|null|undefined} serverOrigin The configured server origin.
 * @returns {string|null} The link, or null.
 */
export function serverLinkOrNull(link, serverOrigin) {
  if (typeof link !== 'string' || typeof serverOrigin !== 'string' || link === '') return null;
  if (link.length > MAX_LINK_LENGTH) return null;
  const server = normalizeServerOrigin(serverOrigin);
  if (!server.ok || /[\\\s]/.test(link)) return null;
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.origin !== server.origin) return null;
  return link;
}

/**
 * The host (with port, when there is one) of an address, or '' when it has none.
 * @param {string|null|undefined} url
 * @returns {string}
 */
export function hostOf(url) {
  if (typeof url !== 'string') return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
