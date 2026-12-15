// @ts-check
/**
 * State pages (screens.md 12.4-12.8): a centered 480 px card, the mono mark at the bottom, no
 * links, never the title of the video.
 */
import { html } from '../html.js';
import { brandMark, documentHtml, formatDate, htmlResponse, icon } from './layout.js';

/** The "almost ready" wording, shared by its page and by the card the viewer shows in place of a player that cannot start. */
export const ALMOST_READY = {
  heading: 'This video is almost ready',
  text: html`<span class="v-js-only" hidden>It's still on its way or being updated. This page will refresh by itself.</span><span class="v-no-js">It's still on its way or being updated. Try again in a minute.</span>`,
};

/**
 * The card of a state page. `extra` adds attributes (the viewer's hidden fallback cards).
 * @param {{ iconName: string, heading: string, text: import('../html.js').SafeHtml|string, extra?: import('../html.js').SafeHtml|string }} o
 */
export function stateCard({ iconName, heading, text, extra = '' }) {
  return html`<div class="v-state-card n-card"${extra}>
    <span class="v-state-art">${icon(iconName, 'n-icon-24')}</span>
    <h2 class="n-subtitle">${heading}</h2>
    <p class="v-state-text">${text}</p>
  </div>`;
}

/**
 * @param {{ title: string, iconName: string, heading: string, text: import('../html.js').SafeHtml|string, page?: string, refreshMs?: number }} o
 */
export function stateDocument({ title, iconName, heading, text, page = 'state', refreshMs }) {
  const body = html`<main class="v-state">
  <div class="v-state-card n-card">
    <span class="v-state-art">${icon(iconName, 'n-icon-24')}</span>
    <h1 class="n-subtitle">${heading}</h1>
    <p class="v-state-text">${text}</p>
  </div>
  ${brandMark()}
</main>`;
  return documentHtml({ title, body, page, refreshMs });
}

export function notFoundPage() {
  return htmlResponse(
    stateDocument({
      title: "This link doesn't work",
      iconName: 'link',
      heading: "This link doesn't work",
      text: "Check that you copied all of it. If it still doesn't work, ask the person who sent it.",
    }),
    404,
  );
}

export function turnedOffPage() {
  return htmlResponse(
    stateDocument({
      title: 'This link was turned off',
      iconName: 'link',
      heading: 'This link was turned off',
      text: 'The person who shared it turned it off. Ask them for a new link.',
    }),
    410,
  );
}

/** @param {number} expiresAt epoch ms */
export function stoppedPage(expiresAt) {
  return htmlResponse(
    stateDocument({
      title: 'This link has stopped working',
      iconName: 'calendar-expiry',
      heading: 'This link has stopped working',
      text: `It was set to stop working on ${formatDate(expiresAt)}. Ask the person who sent it for a new link.`,
    }),
    410,
  );
}

export function almostReadyPage() {
  return htmlResponse(
    stateDocument({
      title: ALMOST_READY.heading,
      iconName: 'timer',
      heading: ALMOST_READY.heading,
      text: ALMOST_READY.text,
      page: 'almost-ready',
      refreshMs: 15000,
    }),
    200,
  );
}

export function serverErrorPage() {
  return htmlResponse(
    stateDocument({
      title: "This video can't be shown right now",
      iconName: 'warning',
      heading: "This video can't be shown right now",
      text: 'Try again in a few minutes.',
    }),
    500,
  );
}

export function tooManyRequestsPage() {
  return htmlResponse(
    stateDocument({
      title: 'Too many requests',
      iconName: 'timer',
      heading: 'Too many requests from your network',
      text: 'Wait a minute, then try again.',
    }),
    429,
    { 'Retry-After': '60' },
  );
}
