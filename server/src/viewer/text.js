// @ts-check
/** Cleaning recorded (untrusted) text before it goes on a page. Escaping is html.js's job. */

/** Characters that must never reach the page from recorded text (bidi and control). */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g;

/** @param {unknown} s @param {number} max */
export function cleanText(s, max) {
  return typeof s === 'string' ? s.replace(CONTROL, '').slice(0, max) : '';
}

/** One line: cleaned, white space collapsed, trimmed. @param {unknown} s @param {number} max */
export function cleanLine(s, max) {
  return cleanText(s, max).replace(/\s+/g, ' ').trim();
}
