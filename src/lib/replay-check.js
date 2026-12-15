// @ts-check
/**
 * Pure rules of "Check steps" and of the replay exports (docs/product/pattern-format.md 1.4 and
 * 6, docs/contracts.md 5.5): how a Pattern's `urlPattern` is matched against an address, what the
 * check asks of the page for one step, how the answers of the page's frames are combined into one
 * result, and the plain-text report.
 */

/** @typedef {import('./pattern.js').PatternStep} PatternStep */
/** @typedef {import('./pattern.js').Pattern} Pattern */

/**
 * One ranked way to find an element, as stored in a Pattern (pattern-format 1.4).
 * @typedef {Object} CheckSelector
 * @property {string} kind
 * @property {string} [role]
 * @property {string} [name]
 * @property {string} [attribute]
 * @property {string} [value]
 * @property {string} [css]
 * @property {string} [xpath]
 * @property {boolean} [exact]
 * @property {number} [matches]
 * @property {number} [nth]
 */

/**
 * What the check asks of the page for one step (message `sw/check-step`).
 * @typedef {Object} CheckStep
 * @property {string} urlPattern Of the page the step starts on.
 * @property {string[]|null} frame Address of each frame from the top page down, or null.
 * @property {string|null} role Role of the target, to tell a structural match from a wrong one.
 * @property {string|null} name Accessible name of the target, for the same purpose.
 * @property {CheckSelector[]} selectors Ranked; empty for a step with no target.
 */

/**
 * @typedef {'ok'|'page-mismatch'|'missing'|'ambiguous'} CheckStatus
 */

/**
 * @typedef {Object} CheckResult
 * @property {CheckStatus} status
 * @property {number|null} rank 1-based position of the selector that matched (ok, ambiguous).
 * @property {string|null} kind Kind of that selector.
 * @property {number} matches How many elements it matched.
 * @property {boolean} [offscreen] The element was found but is out of view, so it was not outlined.
 */

/**
 * What one frame of the page reports (the page script's `find`).
 * @typedef {Object} FrameFinding
 * @property {number} frameId
 * @property {string} href The frame's address.
 * @property {number} depth How many frames above it (0 for the top page).
 * @property {number[]} counts Per selector: how many elements it matched (0 when it cannot run).
 */

/**
 * The match pattern of an address's origin (scheme, host and "/*"), for asking the browser for access.
 * @param {string} address
 * @returns {string|null} Null for anything but a web address.
 */
export function originPattern(address) {
  try {
    const u = new URL(address);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || /[*[\]]/.test(u.host)) return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

/**
 * The origins a check of this Pattern may need to read: every site it visits, and every frame.
 * @param {Pattern} pattern
 * @returns {string[]} Match patterns, each once, in order of first use.
 */
export function originsToCheck(pattern) {
  const out = new Set();
  const add = (/** @type {string|null|undefined} */ address) => {
    const p = address ? originPattern(address) : null;
    if (p) out.add(p);
  };
  for (const origin of pattern.origins) add(origin);
  add(pattern.startUrl);
  for (const step of pattern.steps) {
    add(step.page.url);
    add(step.after?.url);
    for (const hop of step.frame ?? []) add(hop.url);
  }
  return [...out];
}

/** @param {string} s @returns {string} */
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');

/** Parts of an address that stand for "anything here". */
const WILD = new Set(['*', '[hidden]', '%5Bhidden%5D', '%5bhidden%5d']);

/**
 * The regular expression (as source text) that an address must match to fit a `urlPattern`
 * (pattern-format 1.5): the same scheme, host and path, where `*` (and `[hidden]`) stands for one
 * path segment; every query parameter of the pattern present in the address (`*` for any value;
 * other parameters allowed); a fragment and a trailing slash do not matter.
 * @param {string} pattern
 * @returns {string}
 */
export function urlPatternSource(pattern) {
  const noFragment = pattern.split('#')[0] ?? '';
  const q = noFragment.indexOf('?');
  let base = q >= 0 ? noFragment.slice(0, q) : noFragment;
  const query = q >= 0 ? noFragment.slice(q + 1) : '';
  // A trailing slash is optional, except in a bare address with a path of just "/", where it is the path itself.
  if (base.endsWith('/') && !/^[a-z][a-z0-9+.-]*:\/\/[^/]*\/$/i.test(base)) base = base.slice(0, -1);
  const origin = /^([a-z][a-z0-9+.-]*:\/\/[^/]*)(.*)$/i.exec(base);
  const head = origin ? origin[1] ?? '' : '';
  const path = origin ? origin[2] ?? '' : base;
  const segments = path.split('/').map((seg, i) => (i > 0 && WILD.has(seg) ? '[^/?#]+' : escapeRegExp(seg)));
  let source = `^${escapeRegExp(head)}${segments.join('/')}`;
  if (!path.endsWith('/')) source += '/?';
  for (const part of query.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const key = eq >= 0 ? part.slice(0, eq) : part;
    const value = eq >= 0 ? part.slice(eq + 1) : null;
    const v = value === null ? '(?:=[^&#]*)?' : WILD.has(value) ? '=[^&#]*' : `=${escapeRegExp(value)}`;
    source += `(?=[^#]*[?&]${escapeRegExp(key)}${v}(?:[&#]|$))`;
  }
  return `${source}(?:[?#].*)?$`;
}

/**
 * @param {string} url The address of a page.
 * @param {string} pattern A Pattern's `urlPattern` (or a cleaned address).
 * @returns {boolean}
 */
export function urlMatches(url, pattern) {
  if (pattern === '') return false;
  try {
    return new RegExp(urlPatternSource(pattern)).test(url);
  } catch {
    return false;
  }
}

/**
 * What to ask the page for one step.
 * @param {PatternStep} step
 * @returns {CheckStep}
 */
export function checkStepOf(step) {
  return {
    urlPattern: step.page.urlPattern || step.page.url,
    frame: step.frame ? step.frame.map((hop) => hop.url) : null,
    role: step.target?.role ?? null,
    name: step.target?.name ?? null,
    selectors: step.target ? step.target.selectors.slice(0, 5) : [],
  };
}

/**
 * Combines what the frames of a page report into one result: the frame that holds the target (the
 * top page, or the frame at the recorded depth whose address fits the last recorded one), then the
 * first selector that matches exactly one element there.
 * @param {CheckStep} spec
 * @param {FrameFinding[]} frames
 * @returns {{ result: CheckResult, frameId: number|null }}
 */
export function combineFindings(spec, frames) {
  const hops = spec.frame?.length ?? 0;
  const last = spec.frame ? spec.frame[hops - 1] ?? '' : '';
  const inFrame = frames.filter((f) => f.depth === hops && (hops === 0 || urlMatches(f.href, last)));
  const total = (/** @type {number} */ i) => inFrame.reduce((sum, f) => sum + (f.counts[i] ?? 0), 0);
  for (let i = 0; i < spec.selectors.length; i += 1) {
    if (total(i) !== 1) continue;
    const holder = inFrame.find((f) => (f.counts[i] ?? 0) === 1);
    return {
      result: { status: 'ok', rank: i + 1, kind: spec.selectors[i]?.kind ?? null, matches: 1 },
      frameId: holder?.frameId ?? null,
    };
  }
  for (let i = 0; i < spec.selectors.length; i += 1) {
    const n = total(i);
    if (n > 1) {
      return { result: { status: 'ambiguous', rank: i + 1, kind: spec.selectors[i]?.kind ?? null, matches: n }, frameId: null };
    }
  }
  return { result: { status: 'missing', rank: null, kind: null, matches: 0 }, frameId: null };
}

/** How a person reads "found by ..." for each kind of selector (no technical words). */
const FOUND_BY = /** @type {Record<string, string>} */ ({
  role: 'its name and kind',
  testid: 'its test name',
  label: 'its label',
  id: 'its id',
  text: 'its text',
  css: 'where it sits in the page',
  xpath: 'where it sits in the page',
});

/**
 * One line about a step's result, for the panel and the report.
 * @param {{ status: CheckStatus|'skipped'|'pending', rank: number|null, kind: string|null, matches: number, offscreen?: boolean }} r
 * @returns {string}
 */
export function describeResult(r) {
  switch (r.status) {
    case 'ok': {
      const by = r.kind ? FOUND_BY[r.kind] : undefined;
      const how = by ? `Found by ${by}` : 'Found';
      const text = r.rank !== null && r.rank > 1 ? `${how}. The first way no longer works.` : `${how}.`;
      return r.offscreen ? `${text} It is out of view: scroll to it yourself.` : text;
    }
    case 'missing':
      return 'Not found. The page may have changed.';
    case 'ambiguous':
      return `${r.matches} matches. It is no longer one clear element.`;
    case 'page-mismatch':
      return 'Not on this page. Open the page for this step, then Continue.';
    case 'skipped':
      return 'Skipped.';
    default:
      return 'Not checked.';
  }
}

/** @typedef {{ index: number, instruction: string, status: CheckStatus|'skipped'|'pending', rank: number|null, kind: string|null, matches: number, offscreen?: boolean }} StepReport */

/**
 * The plain-text report that "Copy report" puts on the clipboard.
 * @param {{ title: string, checkedAt: string, steps: StepReport[] }} o
 * @returns {string}
 */
export function reportText(o) {
  const done = o.steps.filter((s) => s.status === 'ok' || s.status === 'missing' || s.status === 'ambiguous');
  /** @type {Record<string, number>} */
  const counts = {};
  for (const s of o.steps) counts[s.status] = (counts[s.status] ?? 0) + 1;
  const parts = ['ok', 'missing', 'ambiguous', 'page-mismatch', 'skipped', 'pending']
    .filter((k) => (counts[k] ?? 0) > 0)
    .map((k) => `${counts[k]} ${k === 'page-mismatch' ? 'on another page' : k === 'pending' ? 'not checked' : k}`);
  const lines = [
    `Shuttle check: ${o.title}`,
    `Checked ${done.length} of ${o.steps.length} steps on ${o.checkedAt}: ${parts.join(', ') || 'nothing checked'}.`,
    'Nothing was clicked, typed or changed on the page.',
    '',
  ];
  for (const s of o.steps) {
    const status = s.status === 'page-mismatch' ? 'other page' : s.status === 'pending' ? 'not checked' : s.status;
    lines.push(`${s.index}. ${status}: ${s.instruction}`);
    if (s.status !== 'ok' && s.status !== 'pending') lines.push(`   ${describeResult(s)}`);
    else if (s.status === 'ok' && ((s.rank ?? 1) > 1 || s.offscreen)) lines.push(`   ${describeResult(s)}`);
  }
  return `${lines.join('\n')}\n`;
}
