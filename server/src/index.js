// @ts-check
/**
 * Shuttle server entry: `export default { fetch, scheduled }`. `handle()` is exported for tests
 * and the Node test host. Every response passes through `withSecurityHeaders()`.
 */
import { match } from './router.js';
import { withSecurityHeaders } from './headers.js';
import { ApiError, STATUS, clientIp, errorJson, json, rateLimited } from './http.js';
import { checkOwnerKey } from './auth.js';
import { BadRequest } from './validate.js';
import { notFoundPage, serverErrorPage } from './viewer/states.js';
import { runScheduled } from './cron.js';
import { logError } from './log.js';

/** @typedef {import('./types.js').Env} Env */
/** @typedef {import('./types.js').Ctx} Ctx */

/**
 * Order for /api/* except health (10.2): RL_API by IP → Origin check → owner key.
 * @param {Request} request
 * @param {Env} env
 * @returns {Promise<ApiError|null>}
 */
async function apiGuard(request, env) {
  const ip = clientIp(request);
  const { success } = await env.RL_API.limit({ key: ip });
  if (!success) return rateLimited(60);
  const origin = request.headers.get('Origin');
  if (origin && /^https?:/i.test(origin)) {
    return new ApiError('E_AUTH', 'Requests from web pages are not accepted.', { status: 403 });
  }
  if (await checkOwnerKey(request.headers.get('Authorization'), env.OWNER_KEY)) return null;
  const fail = await env.RL_AUTH_FAIL.limit({ key: ip });
  if (!fail.success) return rateLimited(60);
  return new ApiError('E_AUTH');
}

/**
 * @param {URL} url
 * @param {Response} response
 * @returns {import('./headers.js').ResponseClass}
 */
function classify(url, response) {
  const path = url.pathname;
  if (path.startsWith('/api/')) return 'api';
  const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type === 'text/html' || /^\/v\/[^/]+\/unlock$/.test(path)) return 'html';
  if (path.startsWith('/assets/')) return 'asset';
  if (path.startsWith('/v/')) {
    return type.startsWith('text/') || type === 'application/json' ? 'text-file' : 'media';
  }
  return 'plain';
}

/**
 * @param {Request} request
 * @param {Env} env
 * @param {Ctx} ctx
 * @returns {Promise<Response>}
 */
export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const isApi = url.pathname.startsWith('/api/');
  /** @type {Response} */
  let response;
  let routeName = 'none';
  try {
    const m = match(request.method, url.pathname);
    if (m) routeName = m.name;
    if (isApi && routeName !== 'health') {
      const denied = await apiGuard(request, env);
      if (denied) throw denied;
    }
    if (!m) {
      response = isApi ? errorJson(new ApiError('E_NOT_FOUND')) : notFoundPage();
    } else if ('methodNotAllowed' in m) {
      response = isApi
        ? json({ error: { code: 'E_BAD_REQUEST', message: 'That method is not allowed here.' } }, 405)
        : new Response(null, { status: 405 });
    } else {
      response = await m.handler({ request, env, ctx, url, params: m.params, now: Date.now() });
    }
  } catch (e) {
    if (e instanceof BadRequest) {
      response = errorJson(new ApiError('E_BAD_REQUEST', e.message));
    } else if (e instanceof ApiError) {
      if (e.code === 'E_INTERNAL') logError('E_INTERNAL', routeName, e);
      response = isApi ? errorJson(e) : new Response(null, { status: e.status || STATUS.E_INTERNAL });
    } else {
      logError('E_INTERNAL', routeName, e);
      response = isApi ? errorJson(new ApiError('E_INTERNAL')) : serverErrorPage();
    }
  }
  return withSecurityHeaders(response, classify(url, response), url);
}

export default {
  /** @param {Request} request @param {Env} env @param {Ctx} ctx */
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
  /** @param {unknown} _event @param {Env} env @param {Ctx} ctx */
  scheduled(_event, env, ctx) {
    ctx.waitUntil(runScheduled(env, Date.now()));
  },
};
