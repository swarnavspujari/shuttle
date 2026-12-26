// @ts-check
/**
 * A bug report's two texts, first on the share page (screens.md 12.1): what the author expected and
 * what happened instead, from the stored Pattern (`report`, pattern-format.md 1.1). Untrusted text.
 */
import { html } from '../html.js';
import { cleanText } from './text.js';

/** @typedef {{ expected: string, actual: string }} Report '' for a text that was not written. */

/**
 * @param {any} pattern parsed pattern.json, or null
 * @returns {Report|null} null when the recording is a guide (or of a type this version does not know)
 */
export function reportFrom(pattern) {
  const r = pattern && typeof pattern === 'object' ? pattern.report : null;
  if (!r || typeof r !== 'object' || r.type !== 'bug') return null;
  return { expected: cleanText(r.expected, 2000).trim(), actual: cleanText(r.actual, 2000).trim() };
}

/** @param {Report|null|undefined} r */
export function reportHtml(r) {
  if (!r) return '';
  /** @param {string} label @param {string} text */
  const part = (label, text) => (text ? html`
      <div><dt>${label}</dt><dd>${text}</dd></div>` : '');
  return html`
  <section class="v-report" aria-labelledby="h-report">
    <h2 class="n-badge n-badge-warn" id="h-report">Bug report</h2>${r.expected || r.actual ? html`
    <dl>${part('What I expected', r.expected)}${part('What happened instead', r.actual)}
    </dl>` : ''}
  </section>`;
}
