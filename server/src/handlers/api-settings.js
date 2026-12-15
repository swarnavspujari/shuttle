// @ts-check
/** Owner settings (contracts 10.3): the optional "remove videos after N days" rule. */
import { BadRequest, isPlainObject, onlyKeys, validRetentionDays } from '../validate.js';
import { ApiError, json, readJson } from '../http.js';
import { freeableMedia, getSettings, setRemoveMediaAfterDays } from '../db.js';

/** @typedef {import('../types.js').RouteContext} RouteContext */

/**
 * The settings, or "not found" while migration 0005 is not applied: the extension then hides the
 * setting, as it does for a 0.2 server.
 * @param {RouteContext} rc
 */
async function settingsOrNotFound(rc) {
  const settings = await getSettings(rc.env.DB);
  if (!settings) throw new ApiError('E_NOT_FOUND');
  return settings;
}

/** GET /api/settings. @param {RouteContext} rc */
export async function get(rc) {
  return json(await settingsOrNotFound(rc));
}

/** PATCH /api/settings. @param {RouteContext} rc */
export async function patch(rc) {
  const body = await readJson(rc.request);
  if (!isPlainObject(body)) throw new BadRequest('Send an object.');
  onlyKeys(body, ['removeMediaAfterDays'], 'the settings');
  if (!('removeMediaAfterDays' in body)) throw new BadRequest('Send removeMediaAfterDays.');
  const days = validRetentionDays(body.removeMediaAfterDays);
  await settingsOrNotFound(rc);
  await setRemoveMediaAfterDays(rc.env.DB, days, rc.now);
  return json(await settingsOrNotFound(rc));
}

/**
 * GET /api/settings/preview?days=30|90|365: what that rule would remove now, so the options page
 * can say "Would remove 12 videos, 3.1 GB" before the owner turns it on. Changes nothing.
 * @param {RouteContext} rc
 */
export async function preview(rc) {
  const raw = rc.url.searchParams.get('days');
  if (raw === null) throw new BadRequest('Send days: 30, 90 or 365.');
  const days = validRetentionDays(/^\d{1,3}$/.test(raw) ? Number(raw) : raw);
  await settingsOrNotFound(rc);
  const f = await freeableMedia(rc.env.DB, days, rc.now);
  return json({ removeMediaAfterDays: days, videos: f.videos, bytes: f.bytes });
}
