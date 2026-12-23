// @ts-check
/**
 * The summary at the top of the share page (screens.md 12.1): what the recording is for, what
 * finished looks like, what to have ready, where it starts, and what it was recorded with. It is
 * read from the stored Pattern; a line with nothing to say is left out, and so is the whole block
 * when no line is left. Every value is untrusted text.
 */
import { html } from '../html.js';
import { formatDate, icon } from './layout.js';
import { cleanLine } from './text.js';

/**
 * @typedef {{ href: string|null, short: string, full: string }} StartAddress `href` is null when the
 *   address has hidden parts, so it cannot be opened as written.
 * @typedef {{ goal: string, doneWhen: string, before: string[], start: StartAddress|null, recorded: string }} Summary
 */

/** The longest path shown on screen; the host is never cut, so a long one cannot pose as another site. */
const MAX_PATH = 48;
/** The most values named under "Before you start"; the steps say the rest. */
const MAX_VALUES = 6;

/** What a hidden value is called (pattern-format.md 2). */
const VALUE_NOUNS = new Map([
  ['password', 'password'], ['card', 'card number'], ['code', 'code'], ['secret', 'secret value'],
  ['email', 'email address'],
]);

/** @param {string} s for comparing a goal with a title: case, spaces and the end mark do not count */
const plain = (s) => s.toLowerCase().replace(/[\s.!]+$/, '');

/** "a", "a and b", "a, b and c". @param {string[]} items */
const listText = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/**
 * The start address, for http and https only (anything else is left out, never linked or shown).
 * @param {unknown} value
 * @returns {StartAddress|null}
 */
export function startAddress(value) {
  // Cut, it would be another address.
  if (typeof value !== 'string' || value.length > 2048) return null;
  /** @type {URL} */
  let url;
  try {
    url = new URL(cleanLine(value, 2048));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.username = '';
  url.password = '';
  const path = url.pathname === '/' ? '' : url.pathname;
  const cut = path.length > MAX_PATH || url.search !== '' || url.hash !== '';
  return {
    href: /\[hidden\]|%5Bhidden%5D/i.test(url.href) ? null : url.href,
    short: `${url.protocol === 'http:' ? `${url.protocol}//` : ''}${url.host}${path.slice(0, MAX_PATH)}${cut ? '…' : ''}`,
    full: url.href,
  };
}

/**
 * The preconditions, said to the reader. The recorder writes them about "the user", one per site:
 * those are joined into one line for each kind.
 * @param {unknown} list
 * @returns {string[]}
 */
function preconditionLines(list) {
  /** @type {string[]} */
  const canSignIn = [];
  /** @type {string[]} */
  const signedIn = [];
  /** @type {string[]} */
  const other = [];
  for (const item of Array.isArray(list) ? list.slice(0, 10) : []) {
    const line = cleanLine(item, 200);
    const can = /^The user can sign in to (\S+)\.$/.exec(line);
    const is = /^The user is signed in to (\S+) if the site needs it\.$/.exec(line);
    if (can) canSignIn.push(can[1]);
    else if (is) signedIn.push(is[1]);
    else if (line) other.push(line);
  }
  return [
    ...(canSignIn.length ? [`You need a login for ${listText(canSignIn)}.`] : []),
    ...(signedIn.length ? [`Sign in to ${listText(signedIn)} if the site needs it.`] : []),
    ...other,
  ];
}

/**
 * "Have ready: the email address for "Email" (step 1) and …": names and kinds, never a value.
 * @param {unknown} list
 * @returns {string[]}
 */
function valueLines(list) {
  /** @type {Map<string, Set<number>>} */
  const values = new Map();
  for (const h of Array.isArray(list) ? list.slice(0, 300) : []) {
    if (!h || typeof h !== 'object') continue;
    const field = cleanLine(h.field, 120);
    let noun = VALUE_NOUNS.get(h.kind) ?? 'private value';
    if (h.kind === 'card' && !/card|number|\bno\b|\bpan\b/i.test(field)) noun = 'card details';
    const name = `the ${noun}${field ? ` for "${field}"` : ''}`;
    const steps = values.get(name) ?? new Set();
    if (Number.isSafeInteger(h.step) && h.step > 0) steps.add(h.step);
    values.set(name, steps);
  }
  if (values.size === 0) return [];
  const names = [...values].slice(0, MAX_VALUES).map(([name, steps]) => {
    const at = [...steps].map(String);
    return at.length === 0 ? name : `${name} (${at.length === 1 ? 'step' : 'steps'} ${listText(at)})`;
  });
  const more = values.size - names.length;
  if (more > 0) names.push(`${more} more (the steps say which)`);
  return [`Have ready: ${listText(names)}.`];
}

/** "13 Dec 2026 · Chrome 131 · 1440 x 900 window · Shuttle 0.3.0"; '' when only the date is known. @param {any} p */
function recordedLine(p) {
  const by = p.recordedWith && typeof p.recordedWith === 'object' ? p.recordedWith : {};
  const vp = p.viewport && typeof p.viewport === 'object' ? p.viewport : {};
  const browser = cleanLine(by.browser, 60);
  const version = cleanLine(by.version, 20);
  // 1280 x 720 at 1 is also what the recorder writes when it has no window size, so it is not stated.
  const unknown = vp.width === 1280 && vp.height === 720 && vp.devicePixelRatio === 1;
  const size = !unknown && [vp.width, vp.height].every((n) => typeof n === 'number' && n >= 1 && n < 100000);
  const parts = [browser, size ? `${Math.round(vp.width)} x ${Math.round(vp.height)} window` : '', version ? `Shuttle ${version}` : ''].filter(Boolean);
  if (parts.length === 0) return '';
  const at = typeof p.createdAt === 'string' ? Date.parse(p.createdAt) : NaN;
  return [...(Number.isFinite(at) ? [formatDate(at)] : []), ...parts].join(' · ');
}

/**
 * @param {any} pattern parsed pattern.json, or null
 * @param {string} title the title on the page: a goal that only repeats it is left out
 * @returns {Summary|null} null when there is no Pattern or it has nothing to say
 */
export function summaryFrom(pattern, title) {
  if (!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) return null;
  const goal = cleanLine(pattern.goal, 300);
  const repeats = [title, pattern.title].some((t) => plain(cleanLine(t, 300)) === plain(goal));
  const s = {
    goal: repeats ? '' : goal,
    doneWhen: cleanLine(pattern.expectedResult, 300),
    before: [...preconditionLines(pattern.preconditions), ...valueLines(pattern.hiddenValues)],
    start: startAddress(pattern.startUrl),
    recorded: recordedLine(pattern),
  };
  return s.goal || s.doneWhen || s.before.length || s.start || s.recorded ? s : null;
}

/** @param {StartAddress} a */
function startHtml(a) {
  const text = html`<span class="v-screen-only">${a.short}</span><span class="v-print-only">${a.full}</span>`;
  if (!a.href) return html`<span title="${a.full}">${text}</span>`;
  return html`<a class="v-start" href="${a.href}" title="${a.full}" target="_blank" rel="noopener noreferrer">${text}${icon('external', 'v-screen-only')}<span class="n-vh v-screen-only"> (opens in a new tab)</span></a>`;
}

/** @param {Summary|null|undefined} s */
export function summaryHtml(s) {
  if (!s) return '';
  /** @param {string} label @param {unknown} value @param {string} [cls] */
  const row = (label, value, cls = '') => html`
      <div class="v-sum-row${cls}"><dt>${label}</dt><dd>${value}</dd></div>`;
  return html`
  <section class="v-summary" aria-label="Summary">
    <dl class="v-sum">${s.goal ? row('Goal', s.goal, ' v-goal') : ''}${s.doneWhen ? row('Done when', s.doneWhen) : ''}${
      s.before.length ? row('Before you start', s.before.length === 1 ? s.before[0] : html`<ul>${s.before.map((b) => html`<li>${b}</li>`)}</ul>`) : ''
    }${s.start ? row('Start at', startHtml(s.start)) : ''}${s.recorded ? row('Recorded', s.recorded, ' v-sum-quiet') : ''}
    </dl>
  </section>`;
}
