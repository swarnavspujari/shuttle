// @ts-check
/**
 * Password gate (screens.md 12.3). The title of the video is never on this page. The password
 * field has no `name`, so the plaintext is never posted; viewer.js derives the key and posts
 * only `key=`.
 */
import { html } from '../html.js';
import { brandMark, documentHtml, htmlResponse, icon } from './layout.js';

export const GATE_ERRORS = Object.freeze({
  wrong: "That password isn't right. Check it and try again.",
  tooMany: 'Too many tries. Wait a minute, then try again.',
  locked: 'This video is locked for 15 minutes after too many wrong passwords.',
  format: "That password isn't right. Check it and try again.",
});

/**
 * @param {{ slug: string, salt: string|null, iterations: number, error?: keyof typeof GATE_ERRORS, retryAfter?: number, status?: number }} o
 *   `salt` null when the page is answered before any lookup (rate limited): viewer.js then
 *   reloads the page after the wait to get the salt again.
 */
export function gatePage({ slug, salt, iterations, error, retryAfter, status = 200 }) {
  const action = `/v/${slug}/unlock`;
  const message = error ? GATE_ERRORS[error] : null;
  const body = html`<main class="v-state">
  <div class="v-state-card n-card v-gate">
    <span class="v-state-art v-gate-lock">${icon('lock', 'v-icon-32')}</span>
    <h1 class="n-subtitle">This video needs a password</h1>
    <p class="v-state-text">Ask the person who sent you the link.</p>
    <noscript><p class="n-notice n-notice-info v-gate-noscript">This video needs JavaScript to check the password.</p></noscript>
    <form class="v-gate-form" method="post" action="${action}" data-gate hidden${salt ? html` data-salt="${salt}"` : ''} data-iterations="${iterations}"${retryAfter ? html` data-retry-after="${retryAfter}"` : ''}>
      <div class="n-field">
        <label class="n-label" for="gate-password">Password</label>
        <input class="n-input" id="gate-password" type="password" autocomplete="current-password" autofocus required${message ? html` aria-invalid="true" aria-describedby="gate-error"` : ''}>
        ${message ? html`<p class="n-error" id="gate-error" role="alert">${icon('warning')}<span>${message}</span></p>` : ''}
      </div>
      <input type="hidden" name="key" value="">
      <button class="n-btn n-btn-primary n-btn-lg n-btn-block" type="submit" data-gate-submit>Watch video</button>
    </form>
  </div>
  ${brandMark()}
</main>`;
  /** @type {Record<string, string>} */
  const headers = retryAfter ? { 'Retry-After': String(retryAfter) } : {};
  return htmlResponse(documentHtml({ title: 'Password needed', body, page: 'gate' }), status, headers);
}
