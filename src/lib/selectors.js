// @ts-check
import { HIDDEN, isGeneratedToken, redactText } from './redact.js';

/**
 * Selector ranking (pattern-format 1.4 and contracts 16.6). This file is web-accessible: the step
 * capture script imports it in the page, so it only imports `redact.js`. Pure functions on plain
 * data: the page script gathers the candidates and counts how many elements each one matched.
 *
 * @typedef {import('../shared/types.js').Selector} Selector
 * @typedef {import('../shared/types.js').SelectorCandidate} SelectorCandidate
 */

export { isGeneratedToken };

const RANK = Object.freeze({ role: 1, testid: 2, label: 3, id: 4, text: 5, css: 6, xpath: 7 });
const TEST_ID_ATTRIBUTES = Object.freeze(['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy']);
const MAX_TEXT = 80;
const MAX_NAME = 120;
const MAX_KEPT = 5;
const MAX_MATCHES = 5;

// ---- shared rules: begin (copied verbatim into src/page/steps-core.js; a test compares them) ----

/**
 * A CSS class name that is safe to build a selector on. False for the names CSS-in-JS tools and
 * CSS modules make up (`css-1a2b3c`, `sc-…`, `jsx-123`, `_a1b2c`, `Button__label___x1y2z`) and for
 * generated tokens.
 * @param {string} c
 * @returns {boolean}
 */
export function isStableClass(c) {
  const v = typeof c === 'string' ? c : '';
  if (v === '') return false;
  if (/^css-[a-z0-9]+$/i.test(v) || /^sc-/.test(v) || /^jsx-\d+$/.test(v)) return false;
  if (/^_[a-z0-9]{5,}$/i.test(v) || /^[a-zA-Z]+__[a-zA-Z]+___[a-zA-Z0-9]{5}$/.test(v)) return false;
  return !isGeneratedToken(v);
}

// ---- shared rules: end ----

/**
 * @param {string} s CSS identifier text with escapes.
 * @returns {string}
 */
function unescapeCss(s) {
  return s
    .replace(/\\([0-9a-fA-F]{1,6}) ?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16) || 0xfffd))
    .replace(/\\(.)/g, '$1');
}

/**
 * True when a CSS path uses an unstable class or id.
 * @param {string} css
 * @returns {boolean}
 */
function hasUnstableParts(css) {
  const bare = css.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/\[[^\]]*\]/g, '');
  for (const m of bare.matchAll(/\.((?:\\.|[\w-])+)/g)) {
    if (!isStableClass(unescapeCss(m[1] ?? ''))) return true;
  }
  for (const m of bare.matchAll(/#((?:\\[0-9a-fA-F]{1,6} ?|\\.|[\w-])+)/g)) {
    if (isGeneratedToken(unescapeCss(m[1] ?? ''))) return true;
  }
  return false;
}

/**
 * @param {unknown} v
 * @returns {string}
 */
const text = (v) => (typeof v === 'string' ? v : '');

/**
 * True when a value must not appear in a selector: it contains the `[hidden]` marker or any
 * private part (checked word by word, not only as a whole). Such a selector is dropped, never
 * shipped with the private part cut out.
 * @param {string} v
 * @param {{ hideEmails: boolean, words: string[] }} o
 * @returns {boolean}
 */
function leaks(v, o) {
  return v.includes(HIDDEN) || redactText(v, o).text !== v;
}

/**
 * True when a candidate (or a frame hop selector) carries a private value in its name, value,
 * CSS (including quoted attribute values such as `[value="…"]`) or XPath.
 * @param {Record<string, unknown>} c
 * @param {{ hideEmails?: boolean, words?: string[] }} [options]
 * @returns {boolean}
 */
export function candidateLeaks(c, { hideEmails = true, words = [] } = {}) {
  const o = { hideEmails, words };
  return ['name', 'value', 'css', 'xpath'].some((key) => {
    const v = c[key];
    if (typeof v !== 'string' || v === '') return false;
    if (leaks(v, o)) return true;
    for (const m of v.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g)) {
      if (leaks(m[1] ?? m[2] ?? '', o)) return true;
    }
    return false;
  });
}

/**
 * Shapes one candidate for the pattern (field order as in pattern-format 5.1), or null when it
 * must not be used.
 * @param {SelectorCandidate} c
 * @param {{ hideEmails: boolean, words: string[] }} o
 * @returns {Selector|null}
 */
function shape(c, o) {
  if (candidateLeaks(/** @type {Record<string, unknown>} */ (c), o)) return null;
  const matches = Number.isInteger(c.matches) ? /** @type {number} */ (c.matches) : 1;
  /** @type {Selector} */
  let out;
  switch (c.kind) {
    case 'role': {
      const name = text(c.name).trim();
      const role = text(c.role).trim();
      if (name === '' || role === '' || leaks(name, o)) return null;
      out = { kind: 'role', role, name: name.length > MAX_NAME ? name.slice(0, MAX_NAME) : name };
      break;
    }
    case 'testid': {
      const value = text(c.value);
      const attribute = text(c.attribute);
      if (!TEST_ID_ATTRIBUTES.includes(attribute) || value === '' || isGeneratedToken(value) || leaks(value, o)) return null;
      const css = text(c.css) || `[${attribute}="${value.replace(/["\\]/g, '\\$&')}"]`;
      out = { kind: 'testid', attribute, value, css };
      break;
    }
    case 'label': {
      const value = text(c.value).trim();
      if (value === '' || leaks(value, o)) return null;
      out = { kind: 'label', value };
      break;
    }
    case 'id': {
      const css = text(c.css);
      if (!css.startsWith('#') || css.length < 2 || isGeneratedToken(unescapeCss(css.slice(1)))) return null;
      if (leaks(unescapeCss(css.slice(1)), o)) return null;
      out = { kind: 'id', css };
      break;
    }
    case 'text': {
      const value = text(c.value).trim();
      if (value === '' || value.length > MAX_TEXT || leaks(value, o)) return null;
      out = { kind: 'text', value, exact: true };
      break;
    }
    case 'css': {
      const css = text(c.css).trim();
      if (css === '' || css.includes('[hidden]') || hasUnstableParts(css)) return null;
      out = { kind: 'css', css };
      break;
    }
    case 'xpath': {
      const xpath = text(c.xpath).trim();
      if (!xpath.startsWith('/')) return null;
      out = { kind: 'xpath', xpath };
      break;
    }
    default:
      return null;
  }
  out.matches = matches;
  if (matches > 1) out.nth = Number.isInteger(c.nth) ? /** @type {number} */ (c.nth) : 0;
  return out;
}

/**
 * Ranks the candidates the page script built. Rules (pattern-format 1.4): unusable ones are
 * dropped (empty names, text over 80 characters, generated ids, unstable classes, anything that
 * contains a hidden value); the rest go unique ones first, by rank (role, test id, label, id, text,
 * css), then those that match 2 to 5 elements, by rank; those matching more than 5 are dropped.
 * At most 5 are kept: the best 4 and the absolute `xpath`, which is always last.
 * @param {SelectorCandidate[]} cands
 * @param {{ hideEmails?: boolean, words?: string[] }} [options] Same options as `classifyValue`.
 * @returns {Selector[]}
 */
export function rankSelectors(cands, { hideEmails = true, words = [] } = {}) {
  const o = { hideEmails, words };
  /** @type {Selector[]} */
  const usable = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const c of cands) {
    const s = shape(c, o);
    if (!s || (s.matches ?? 0) < 1) continue;
    const key = selectorText(s);
    if (seen.has(key)) continue;
    seen.add(key);
    usable.push(s);
  }
  const rank = (/** @type {Selector} */ s) => RANK[s.kind];
  const xpath = usable
    .filter((s) => s.kind === 'xpath')
    .sort((a, b) => (a.matches ?? 1) - (b.matches ?? 1))[0];
  const others = usable.filter((s) => s.kind !== 'xpath' && (s.matches ?? 1) <= MAX_MATCHES);
  const unique = others.filter((s) => s.matches === 1).sort((a, b) => rank(a) - rank(b));
  const several = others
    .filter((s) => (s.matches ?? 1) > 1)
    .sort((a, b) => rank(a) - rank(b) || (a.matches ?? 0) - (b.matches ?? 0));
  const ordered = [...unique, ...several].slice(0, xpath ? MAX_KEPT - 1 : MAX_KEPT);
  return xpath ? [...ordered, xpath] : ordered;
}

/**
 * @param {string} s
 * @returns {string} Backslashes and double quotes escaped, for use inside "…".
 */
function quoted(s) {
  return s.replace(/[\\"]/g, '\\$&');
}

/**
 * The text form of a selector, as written in pattern.md and the AI text (and as Playwright reads
 * it): `role=button[name="Create bucket"]`, `css=#bucket-name`, `text="Log in"`, `label="Email"`,
 * `xpath=/html/body/…`.
 * @param {Selector} sel
 * @returns {string}
 */
export function selectorText(sel) {
  switch (sel.kind) {
    case 'role':
      return `role=${sel.role ?? ''}[name="${quoted(sel.name ?? '')}"]`;
    case 'text':
      return `text="${quoted(sel.value ?? '')}"`;
    case 'label':
      return `label="${quoted(sel.value ?? '')}"`;
    case 'xpath':
      return `xpath=${sel.xpath ?? ''}`;
    default:
      return `css=${sel.css ?? ''}`;
  }
}
