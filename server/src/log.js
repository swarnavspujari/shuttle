// @ts-check
/**
 * The only logging in the server (T-24): an error code, a route name, an optional video id and
 * the error's class name. Error messages are not logged at all: they can carry request data
 * (titles, keys, addresses). Never keys, passwords, cookies, IPs or titles.
 */

/**
 * @param {string} code
 * @param {string} route
 * @param {unknown} err
 * @param {string} [videoId]
 */
export function logError(code, route, err, videoId) {
  const name = err instanceof Error ? err.name : typeof err;
  console.error(JSON.stringify({ code, route, videoId: videoId || null, error: name }));
}
