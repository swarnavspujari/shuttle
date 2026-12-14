// @ts-check
/**
 * Time, size and date formatting (contracts 16.6). Pure: the current time is always an argument.
 */

const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const DAY_MS = 86_400_000;

/**
 * @param {unknown} ms
 * @returns {number} Whole seconds, never negative; 0 for anything that is not a finite number.
 */
function wholeSeconds(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return 0;
  return Math.floor(ms / 1000);
}

/** @param {number} n @returns {string} */
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * People-facing time: "2:57" under one hour, "1:02:03" from one hour.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  const s = wholeSeconds(ms);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
}

/**
 * Clock style with a padded minute: "02:14" under one hour, "1:02:14" from one hour.
 * @param {number} ms
 * @returns {string}
 */
export function formatClock(ms) {
  const s = wholeSeconds(ms);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${pad2(m)}:${pad2(s % 60)}`;
}

/**
 * WebVTT cue time: "00:00:30.000" (hours always shown, milliseconds kept).
 * @param {number} ms
 * @returns {string}
 */
export function formatVttTime(ms) {
  const total = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${String(total % 1000).padStart(3, '0')}`;
}

/**
 * Decimal sizes ("812 MB", "1.2 GB"): no decimals below 1 GB, one decimal from 1 GB. The server
 * cap of 9 GB is 9 000 000 000 bytes, so units are powers of 1000.
 * @param {number} n
 * @returns {string}
 */
export function formatBytes(n) {
  const bytes = typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/**
 * "13 Dec", or "13 Dec 2025" when the year is not the current one (local time zone). The order of
 * day and month follows `locale` (default: the browser's).
 * @param {number} epochMs
 * @param {number} nowMs
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDate(epochMs, nowMs, locale) {
  const date = new Date(epochMs);
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  /** @type {Intl.DateTimeFormatOptions} */
  const options = sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(locale, options).format(date);
}

/**
 * The fixed English date used inside pattern files: "13 Dec 2026", in UTC. Not locale dependent,
 * so a file reads the same wherever it was made.
 * @param {number|string} when Epoch ms or an ISO 8601 string.
 * @returns {string} "" when the value is not a date.
 */
export function formatLongDate(when) {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Next 00:00 UTC strictly after `nowMs` (when the server's daily transcript budget resets).
 * @param {number} nowMs
 * @returns {number} Epoch ms.
 */
export function nextUtcMidnight(nowMs) {
  return (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
}

/**
 * Link expiry from the preset in settings.
 * @param {'never'|'1d'|'7d'|'30d'} preset
 * @param {number} nowMs
 * @returns {string|null} ISO 8601 UTC, or null for "never".
 */
export function addExpiry(preset, nowMs) {
  const days = preset === '1d' ? 1 : preset === '7d' ? 7 : preset === '30d' ? 30 : 0;
  return days === 0 ? null : new Date(nowMs + days * DAY_MS).toISOString();
}
