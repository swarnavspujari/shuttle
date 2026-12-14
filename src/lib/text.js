// @ts-check
/**
 * Small text helpers shared by the pattern renderers (pattern-format 4: control and bidi
 * characters are removed from every page-derived string, and each string is cut to its length).
 * Pure: no DOM, no `chrome.*`.
 */

/**
 * Control characters (U+0000-U+001F except `\n`), U+007F-U+009F, zero-width and direction marks
 * (U+200B-U+200F), embedding and override marks (U+202A-U+202E) and isolates (U+2066-U+2069).
 */
const FORBIDDEN_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Removes the characters a page could use to hide text from a reader. Newlines stay.
 * @param {string} s
 * @returns {string}
 */
export function stripControl(s) {
  return String(s).replace(FORBIDDEN_CHARS, '');
}

/**
 * Cuts a string to at most `max` characters (code points). A cut string ends with "…" and is
 * still `max` characters long in total.
 * @param {string} s
 * @param {number} max
 * @returns {string}
 */
export function truncate(s, max) {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  if (max <= 1) return chars.slice(0, max).join('');
  return `${chars.slice(0, max - 1).join('')}\u2026`;
}

/**
 * Makes one line out of a page-derived string: control characters removed, every run of white
 * space (newlines included) becomes one space, ends trimmed, then cut to `max`.
 * @param {unknown} s
 * @param {number} [max]
 * @returns {string}
 */
export function cleanLine(s, max = Infinity) {
  if (typeof s !== 'string') return '';
  const line = stripControl(s).replace(/\s+/g, ' ').trim();
  return Number.isFinite(max) ? truncate(line, max) : line;
}
