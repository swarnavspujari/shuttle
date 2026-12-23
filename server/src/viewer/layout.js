// @ts-check
/** The HTML document shell shared by every viewer page (screens.md 12). */
import { html, raw } from '../html.js';
import { ASSET_VERSION } from './asset-version.js';

/** Assets live under a content hash, so a changed file never meets an old cached copy. */
export const ASSET_BASE = `/assets/${ASSET_VERSION}`;

/**
 * @param {{ title: string, body: import('../html.js').SafeHtml, page: string, refreshMs?: number, head?: import('../html.js').SafeHtml }} o
 *   `page` names the page kind for viewer.js (`viewer`, `gate`, `state`, `almost-ready`); `head`
 *   adds elements to the head.
 */
export function documentHtml({ title, body, page, refreshMs, head }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
${head}<link rel="icon" href="${ASSET_BASE}/icons/logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="${ASSET_BASE}/tokens.css">
<link rel="stylesheet" href="${ASSET_BASE}/base.css">
<link rel="stylesheet" href="${ASSET_BASE}/shuttle.css">
<link rel="stylesheet" href="${ASSET_BASE}/viewer.css">
<script type="module" src="${ASSET_BASE}/viewer.js"></script>
</head>
<body data-page="${page}"${refreshMs ? html` data-refresh-ms="${refreshMs}"` : ''}>
${body}
<div class="n-vh" aria-live="polite" data-live="polite"></div>
<div class="n-vh" aria-live="assertive" data-live="assertive"></div>
<div class="n-toast-region" data-toasts></div>
</body>
</html>
`;
}

/**
 * An HTML response.
 * @param {import('../html.js').SafeHtml} doc
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
export function htmlResponse(doc, status = 200, headers = {}) {
  return new Response(doc.value, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "13 Dec 2026" (UTC). @param {number} ms */
export function formatDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "2:57" under an hour, "1:02:03" from an hour. @param {number} ms */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * An icon as the design system draws it (a mask on a span).
 * @param {string} name a fixed icon name from the server code, never user text
 * @param {string} [extra] extra classes
 */
export function icon(name, extra = '') {
  return html`<span class="n-icon n-i-${raw(name)}${extra ? ' ' : ''}${extra}" aria-hidden="true"></span>`;
}

/**
 * The Shuttle mark at the foot of the gate and state pages: the logo image (a mask of the glyph
 * drew badly at this size), same-origin, with its name for screen readers.
 */
export function brandMark() {
  return html`<img class="v-state-mark" src="${ASSET_BASE}/icons/logo-32.svg" alt="Shuttle" width="32" height="32">`;
}
