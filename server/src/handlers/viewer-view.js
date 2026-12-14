// @ts-check
/** POST /v/{slug}/view: 204, counts a private view (13.4). Same-origin only. */
import { clientIp, isSameOriginPost } from '../http.js';
import { countView } from '../views.js';
import { gate } from './viewer-gate.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/** @param {RouteContext} rc */
export async function view(rc) {
  if (!isSameOriginPost(rc.request, rc.url)) return new Response(null, { status: 403 });
  const g = await gate(rc, false);
  if (!g.ok) return g.response;
  await countView(rc.env.DB, g.video.id, clientIp(rc.request), rc.now);
  return new Response(null, { status: 204 });
}
