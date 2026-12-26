// @ts-check
import { mapSpanToEdited, toEdited } from './edits.js';
import { writeInstruction } from './instructions.js';
import { cleanUrl, urlPattern } from './redact.js';
import { rankSelectors } from './selectors.js';
import { cleanLine, stripControl, truncate } from './text.js';
import { attachNarration, hidePrivateText, MAX_SAID } from './transcript.js';
import { hostOf } from './urls.js';

/**
 * The Pattern (pattern.json schema v1, docs/product/pattern-format.md section 1): building it from
 * recorded steps, writing it out, and checking one.
 *
 * @typedef {import('../shared/types.js').Selector} Selector
 * @typedef {import('../shared/types.js').RedactedKind} RedactedKind
 * @typedef {import('../shared/types.js').Edits} Edits
 * @typedef {import('../shared/types.js').Transcript} Transcript
 * @typedef {{ url: string, urlPattern: string, title: string }} PageInfo
 * @typedef {{ x: number, y: number, width: number, height: number }} Box
 * @typedef {Object} PatternTarget
 * @property {string} role
 * @property {string} name
 * @property {string} tag
 * @property {string|null} text
 * @property {string|null} label
 * @property {string|null} placeholder
 * @property {string|null} inputType
 * @property {Selector[]} selectors
 * @property {Box} bbox
 * @property {boolean} inShadowDom
 * @typedef {Object} PatternStep
 * @property {number} index
 * @property {string} id
 * @property {'click'|'type'|'select'|'check'|'uncheck'|'press'|'navigate'} action
 * @property {number} timestampMs
 * @property {number|null} videoMs
 * @property {PageInfo} page
 * @property {{ url: string, selectors: Selector[] }[]|null} frame
 * @property {PatternTarget|null} target
 * @property {string|null} value
 * @property {string|null} key
 * @property {boolean} redacted
 * @property {RedactedKind|null} redactedKind
 * @property {PageInfo|null} after
 * @property {string|null} screenshot
 * @property {string} instruction
 * @property {boolean} edited
 * @property {string|null} [section] A heading that starts a new section at this step (1 to 80
 *   characters). Author-set. A missing key is the same as null.
 * @property {string|null} [note] The author's tip or warning for this step (1 to 500 characters).
 * @property {string|null} [said] The narration spoken around this step (1 to 600 characters).
 * @typedef {Object} Pattern
 * @property {'shuttle.pattern'} schema
 * @property {1} schemaVersion
 * @property {string} id
 * @property {string} title
 * @property {string} goal
 * @property {{ type: 'bug', expected?: string|null, actual?: string|null }|null} [report] The
 *   recording is a bug report: what the author expected and what happened instead (1 to 1000
 *   characters each). A missing key means a guide.
 * @property {'video'|'steps'} kind
 * @property {string} createdAt
 * @property {{ app: 'Shuttle', version: string, browser: string }} recordedWith
 * @property {{ link: string|null, durationMs: number }|null} video
 * @property {string} startUrl
 * @property {string[]} origins
 * @property {{ width: number, height: number, devicePixelRatio: number }} viewport
 * @property {string[]} preconditions
 * @property {string} expectedResult
 * @property {PatternStep[]} steps
 * @property {{ step: number, kind: RedactedKind, field: string }[]} hiddenValues
 */

const ACTIONS = Object.freeze(['click', 'type', 'select', 'check', 'uncheck', 'press', 'navigate']);
const KINDS = Object.freeze(['password', 'card', 'code', 'secret', 'email', 'custom', 'private-field']);
const SELECTOR_KINDS = Object.freeze(['role', 'testid', 'label', 'id', 'text', 'css', 'xpath']);
const MAX_STEPS = 300;
const MAX_SECTION = 80;
const MAX_NOTE = 500;
/** The longest "What I expected" and "What happened instead". */
export const MAX_REPORT_TEXT = 1000;
const SIGN_IN = /log ?in|sign ?in|auth/i;

/** Field order of every object in pattern.json (pattern-format 1 and 5.1). */
const ORDER = Object.freeze({
  pattern: ['schema', 'schemaVersion', 'id', 'title', 'goal', 'report', 'kind', 'createdAt', 'recordedWith', 'video', 'startUrl', 'origins', 'viewport', 'preconditions', 'expectedResult', 'hiddenValues', 'steps'],
  report: ['type', 'expected', 'actual'],
  recordedWith: ['app', 'version', 'browser'],
  video: ['link', 'durationMs'],
  viewport: ['width', 'height', 'devicePixelRatio'],
  hiddenValue: ['step', 'kind', 'field'],
  step: ['index', 'id', 'action', 'timestampMs', 'videoMs', 'page', 'frame', 'target', 'value', 'key', 'redacted', 'redactedKind', 'after', 'screenshot', 'instruction', 'edited', 'section', 'note', 'said'],
  page: ['url', 'urlPattern', 'title'],
  frame: ['url', 'selectors'],
  target: ['role', 'name', 'tag', 'text', 'label', 'placeholder', 'inputType', 'selectors', 'bbox', 'inShadowDom'],
  bbox: ['x', 'y', 'width', 'height'],
  role: ['kind', 'role', 'name', 'matches', 'nth'],
  testid: ['kind', 'attribute', 'value', 'css', 'matches', 'nth'],
  label: ['kind', 'value', 'matches', 'nth'],
  id: ['kind', 'css', 'matches', 'nth'],
  text: ['kind', 'value', 'exact', 'matches', 'nth'],
  css: ['kind', 'css', 'matches', 'nth'],
  xpath: ['kind', 'xpath', 'matches', 'nth'],
});

/**
 * @param {any} obj
 * @param {readonly string[]} keys
 * @returns {any} A copy with the listed keys first, in order; any other keys follow.
 */
function ordered(obj, keys) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  for (const k of Object.keys(obj)) if (!(k in out)) out[k] = obj[k];
  return out;
}

/** @param {any} sel @returns {any} */
function orderSelector(sel) {
  const keys = /** @type {Record<string, readonly string[]>} */ (ORDER)[sel?.kind] ?? ORDER.css;
  return ordered(sel, keys);
}

/** @param {any} page @returns {any} */
function orderPage(page) {
  return page === null ? null : ordered(page, ORDER.page);
}

/**
 * @param {Pattern} p
 * @returns {any} The pattern with every object's keys in the documented order.
 */
function orderPattern(p) {
  const out = ordered(p, ORDER.pattern);
  if ('report' in out) out.report = ordered(p.report, ORDER.report);
  out.recordedWith = ordered(p.recordedWith, ORDER.recordedWith);
  out.video = p.video === null ? null : ordered(p.video, ORDER.video);
  out.viewport = ordered(p.viewport, ORDER.viewport);
  out.hiddenValues = (p.hiddenValues ?? []).map((/** @type {any} */ h) => ordered(h, ORDER.hiddenValue));
  out.steps = (p.steps ?? []).map((/** @type {any} */ s) => {
    const step = ordered(s, ORDER.step);
    step.page = orderPage(s.page);
    if ('after' in s) step.after = orderPage(s.after);
    if (Array.isArray(s.frame)) {
      step.frame = s.frame.map((/** @type {any} */ f) => {
        const frame = ordered(f, ORDER.frame);
        frame.selectors = (f.selectors ?? []).map(orderSelector);
        return frame;
      });
    }
    if (s.target) {
      const target = ordered(s.target, ORDER.target);
      target.selectors = (s.target.selectors ?? []).map(orderSelector);
      target.bbox = ordered(s.target.bbox, ORDER.bbox);
      step.target = target;
    }
    return step;
  });
  return out;
}

/**
 * The text of `pattern.json`: 2-space JSON, keys in the order of pattern-format 1, one newline at
 * the end.
 * @param {Pattern} p
 * @returns {string}
 */
export function serializePattern(p) {
  return `${JSON.stringify(orderPattern(p), null, 2)}\n`;
}

/**
 * The file name of a step's screenshot inside a Pattern folder.
 * @param {number} index 1-based position.
 * @returns {string} "steps/step-01.webp", "steps/step-123.webp".
 */
export function screenshotName(index) {
  return `steps/step-${String(index).padStart(2, '0')}.webp`;
}

/**
 * @param {string} url
 * @returns {string} The origin, or '' for addresses without one (about:blank, chrome://…).
 */
function originOf(url) {
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? '' : origin;
  } catch {
    return '';
  }
}

/**
 * Origins in order of first visit, from each step's page and the page after it.
 * @param {{ page?: { url?: string }|null, after?: { url?: string }|null }[]} steps
 * @returns {string[]}
 */
function originsOf(steps) {
  /** @type {string[]} */
  const list = [];
  for (const s of steps) {
    for (const url of [s.page?.url, s.after?.url]) {
      const origin = typeof url === 'string' ? originOf(url) : '';
      if (origin !== '' && !list.includes(origin)) list.push(origin);
    }
  }
  return list;
}

/**
 * The "before you start" list (pattern-format 1.5): for each origin the steps were on, whether the
 * user needs to sign in (a password step or a sign-in looking page) or is assumed to be signed in
 * (the first step there is not a `navigate`). At most 10 items.
 * @param {{ action?: string, redactedKind?: string|null, page?: { url?: string, title?: string } }[]} steps
 * @returns {string[]}
 */
export function autoPreconditions(steps) {
  /** @type {string[]} */
  const items = [];
  for (const origin of originsOf(steps.map((s) => ({ page: s.page })))) {
    const here = steps.filter((s) => originOf(s.page?.url ?? '') === origin);
    const host = hostOf(origin);
    const signIn = here.some(
      (s) => s.redactedKind === 'password' || SIGN_IN.test(s.page?.url ?? '') || SIGN_IN.test(s.page?.title ?? ''),
    );
    if (signIn) items.push(`The user can sign in to ${host}.`);
    else if (here[0]?.action !== 'navigate') items.push(`The user is signed in to ${host} if the site needs it.`);
  }
  return items.slice(0, 10);
}

/**
 * The "done when" sentence (pattern-format 1.5): the end state, never a repeat of the last step.
 * When the last step opens a page, that page; otherwise the page the last step was on.
 * @param {{ page?: { title?: string, url?: string, urlPattern?: string }|null,
 *   after?: { title?: string, url?: string, urlPattern?: string }|null }[]} steps
 * @returns {string} '' when there are no steps.
 */
export function autoExpectedResult(steps) {
  const last = steps[steps.length - 1];
  if (!last) return '';
  if (last.after) return truncate(`The ${pageName(last.after)} opens${addressNote(last.after)}.`, 300);
  const n = steps.length;
  return truncate(`After step ${n}, the ${pageName(last.page)}${addressNote(last.page)} is open and shows no error.`, 300);
}

/**
 * @param {{ title?: string }|null|undefined} page
 * @returns {string} `"Billing · Acme" page`, or `page` when the title is unknown.
 */
export function pageName(page) {
  const title = cleanLine(page?.title ?? '', 200);
  return title !== '' ? `"${title}" page` : 'page';
}

/** @param {{ url?: string, urlPattern?: string }|null|undefined} page @returns {string} */
function addressNote(page) {
  const address = cleanLine(page?.urlPattern || page?.url || '', 2048);
  return address !== '' ? ` (${address})` : '';
}

/**
 * @param {any} page
 * @returns {PageInfo}
 */
function pageOf(page) {
  const url = cleanUrl(String(page?.url ?? ''));
  // Worked out again from the address, so steps stored by an older version lose their hidden
  // parameters (`?email=*`) too.
  const stored = typeof page?.urlPattern === 'string' ? page.urlPattern : '';
  const pattern = url !== '' ? urlPattern(url) : stored;
  return { url, urlPattern: pattern.slice(0, 2048), title: cleanLine(page?.title ?? '', 200) };
}

/** @param {any} v @returns {number} */
const int = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);

/** @param {any} v @param {number} max @returns {string|null} */
const lineOrNull = (v, max) => {
  const s = cleanLine(v, max);
  return s === '' ? null : s;
};

/**
 * @param {any} t A recorded target (with `selectors`, or raw `candidates` that still need ranking).
 * @returns {PatternTarget}
 */
function targetOf(t) {
  const name = cleanLine(t.name ?? '', 120);
  const text = lineOrNull(t.text, 80);
  const selectors = Array.isArray(t.selectors) ? t.selectors : rankSelectors(Array.isArray(t.candidates) ? t.candidates : []);
  return {
    role: cleanLine(t.role ?? 'generic', 40) || 'generic',
    name,
    tag: cleanLine(t.tag ?? '', 40).toLowerCase(),
    text: text === name ? null : text,
    label: lineOrNull(t.label, 120),
    placeholder: lineOrNull(t.placeholder, 120),
    inputType: lineOrNull(t.inputType, 40),
    selectors: selectors.slice(0, 5),
    bbox: { x: int(t.bbox?.x), y: int(t.bbox?.y), width: int(t.bbox?.width), height: int(t.bbox?.height) },
    inShadowDom: Boolean(t.inShadowDom),
  };
}

/**
 * True when original time `ms` lies in a part that the edit list removes (before the trimmed
 * start, after the trimmed end, or inside a cut).
 * @param {number} ms
 * @param {Partial<Edits>|null|undefined} e
 * @returns {boolean}
 */
function isRemoved(ms, e) {
  if (!e) return false;
  if (ms < (e.trimStartMs ?? 0)) return true;
  if (typeof e.trimEndMs === 'number' && ms > e.trimEndMs) return true;
  return (e.cuts ?? []).some((c) => ms >= c.startMs && ms < c.endMs);
}

/**
 * The steps that stay in a video's Pattern: a step recorded inside a trimmed or cut part is left
 * out with what was cut (its address, value and picture are not published, T-15). Typing belongs to
 * the part where it was done (its last input): when only its beginning was cut, the video still
 * shows it.
 * @template {Record<string, any>} S
 * @param {{ kind: 'video'|'steps', edits?: Partial<Edits>|null }} video
 * @param {S[]} steps
 * @returns {S[]}
 */
export function keptSteps(video, steps) {
  if (video.kind !== 'video') return steps;
  return steps.filter((s) => !isRemoved(int(s['doneMs'] ?? s['timestampMs']), video.edits));
}

/** A picture this close to a removed part can show what the video shows inside it. */
const PICTURE_MARGIN_MS = 250;
/** How much older than its step a picture of 0.3.0 can be (it kept no `shotMs`). */
const OLD_PICTURE_MS = 1500;

/**
 * The picture of a step that may be published: null when it was taken inside a trimmed or cut part.
 * The picture has its own moment (`shotMs`): the one of a typed step is taken when the field is
 * left, which can be long after the typing. A step of 0.3.0 or before has no `shotMs`: its picture
 * was taken at some moment of the OLD_PICTURE_MS before the step's time.
 * @param {{ kind: 'video'|'steps', edits?: Partial<Edits>|null }} video
 * @param {Record<string, any>} step
 * @returns {string|null} Its `shotFile`.
 */
export function pictureOf(video, step) {
  const file = step['shotFile'] || null;
  if (!file || video.kind !== 'video') return file;
  const known = typeof step['shotMs'] === 'number';
  const at = known ? step['shotMs'] : int(step['timestampMs']);
  const from = Math.max(0, at - (known ? 0 : OLD_PICTURE_MS) - PICTURE_MARGIN_MS);
  const to = at + PICTURE_MARGIN_MS;
  const e = video.edits;
  return isRemoved(from, e) || isRemoved(to, e) || (e?.cuts ?? []).some((c) => c.startMs < to && c.endMs > from) ? null : file;
}

/**
 * The time of a kept step in the edited video: when it began, or, when that was cut, the first
 * moment of it that stays.
 * @param {Record<string, any>} s
 * @param {Partial<Edits>|null|undefined} edits
 * @param {number} durationMs Length of the original.
 * @returns {number|null}
 */
export function stepVideoMs(s, edits, durationMs) {
  const from = int(s['timestampMs']);
  const done = int(s['doneMs'] ?? from);
  return toEdited(from, edits, durationMs) ?? mapSpanToEdited(from, done, edits, durationMs)?.startMs ?? toEdited(done, edits, durationMs);
}

/** A navigation this soon after a click, Enter or choice is what that step caused. */
const CAUSED_WITHIN_MS = 10_000;

/** @param {unknown} url @returns {string} The address without its fragment. */
const noHash = (url) => String(url ?? '').split('#')[0] ?? '';

/**
 * True when a step can open another page by itself: a click, a key press, typing that ends with a
 * key (Enter), a choice in a list or a box.
 * @param {Record<string, any>} s
 * @returns {boolean}
 */
function canOpenPage(s) {
  const action = s['action'];
  return ['click', 'press', 'select', 'check', 'uncheck'].includes(action) || (action === 'type' && typeof s['key'] === 'string' && s['key'] !== '');
}

/**
 * True when `nav` (a `navigate` step) is the page that `prev` opened: `prev` can open a page, the
 * address differs, it came within 10 s, and `prev` did not already lead somewhere else.
 * @param {Record<string, any>} prev
 * @param {Record<string, any>} nav
 * @returns {boolean}
 */
function openedBy(prev, nav) {
  if (nav['action'] !== 'navigate' || !canOpenPage(prev)) return false;
  const to = noHash(nav['page']?.url);
  if (to === '' || to === noHash(prev['page']?.url)) return false;
  if (prev['after'] && noHash(prev['after'].url) !== to) return false;
  const gap = int(nav['timestampMs']) - int(prev['leftMs'] ?? prev['timestampMs']);
  return gap >= 0 && gap <= CAUSED_WITHIN_MS;
}

/**
 * The kept steps paired with the page each one opened: a `navigate` caused by the step before it
 * (a click on a link, Enter in a form) is not a step of its own; it becomes that step's `opened`.
 * @template {Record<string, any>} S
 * @param {{ kind: 'video'|'steps', edits?: Partial<Edits>|null }} video
 * @param {S[]} steps
 * @returns {{ step: S, opened: Record<string, any>|null }[]}
 */
function pairSteps(video, steps) {
  /** @type {{ step: S, opened: Record<string, any>|null }[]} */
  const out = [];
  for (const s of keptSteps(video, steps)) {
    const prev = out[out.length - 1];
    if (prev && prev.opened === null && openedBy(prev.step, s)) {
      prev.opened = s['page'] ?? null;
      continue;
    }
    out.push({ step: s, opened: null });
  }
  return out.slice(0, MAX_STEPS);
}

/**
 * The steps of the Pattern, in order: the kept steps (`keptSteps`) without the navigations the
 * step before caused, at most 300. Position i is step i + 1 of the Pattern (and of its pictures),
 * so whoever names the screenshots uses this list. Stored step records are not changed.
 * @template {Record<string, any>} S
 * @param {{ kind: 'video'|'steps', edits?: Partial<Edits>|null }} video
 * @param {S[]} steps
 * @returns {S[]}
 */
export function patternSteps(video, steps) {
  return pairSteps(video, steps).map((p) => p.step);
}

/**
 * True for the steps taken to have opened the next step's page when no navigation was recorded
 * (the page script reports a page only once it settled, so a quick next action leaves none): a
 * click, or Enter. A box, a list choice or plain typing are not.
 * @param {Record<string, any>} s
 * @returns {boolean}
 */
function opensByNature(s) {
  if (s['action'] === 'click') return true;
  return (s['action'] === 'press' || s['action'] === 'type') && s['key'] === 'Enter';
}

/**
 * The page a step leads to, from what followed it: its recorded `after`, the navigation it
 * caused, or the next step being on another page (for a click or Enter).
 * @param {Record<string, any>} step
 * @param {Record<string, any>|null} opened
 * @param {Record<string, any>|undefined} next
 * @returns {Record<string, any>|null}
 */
function pageAfter(step, opened, next) {
  if (step['after']) return step['after'];
  if (opened) return opened;
  if (!next || next['action'] === 'navigate' || !opensByNature(step)) return null;
  const to = noHash(next['page']?.url);
  return to !== '' && to !== noHash(step['page']?.url) ? next['page'] : null;
}

/**
 * @param {unknown} v A section heading as stored.
 * @returns {string|null} One line of at most 80 characters, or null when empty.
 */
function sectionOf(v) {
  return lineOrNull(v, MAX_SECTION);
}

/**
 * @param {unknown} v A note (or another text with line breaks) as stored.
 * @param {number} [max]
 * @returns {string|null} The note with control characters removed (line breaks stay), at most `max`
 *   characters, or null when empty.
 */
function noteOf(v, max = MAX_NOTE) {
  if (typeof v !== 'string') return null;
  const note = truncate(stripControl(v).trim(), max);
  return note === '' ? null : note;
}

/**
 * @param {{ bugReport?: { on: boolean }|null }} video
 * @returns {boolean} True when the author marked the recording as a bug report. It then has a
 *   Pattern also when it has no steps.
 */
export function isBugReport(video) {
  return video.bugReport?.on === true;
}

/**
 * What the author wrote about the whole recording besides its goal, for "did it change since it was
 * sent" (publish job). Empty for a recording that has neither.
 * @param {{ bugReport?: { on: boolean, expected: string, actual: string }|null, doneWhen?: string }} video
 * @returns {unknown[]}
 */
export function authorTexts(video) {
  if (video.bugReport?.on) return ['bug', video.bugReport.expected, video.bugReport.actual];
  return video.doneWhen ? ['done', video.doneWhen] : [];
}

/**
 * The Pattern's `report`, with private values hidden like a note's.
 * @param {{ expected: string, actual: string }} r As typed.
 * @param {{ hideEmails?: boolean, words?: string[] }} [redaction]
 * @returns {NonNullable<Pattern['report']>}
 */
function reportOf(r, redaction) {
  /** @type {NonNullable<Pattern['report']>} */
  const out = { type: 'bug' };
  for (const field of /** @type {const} */ (['expected', 'actual'])) {
    const text = noteOf(r[field], MAX_REPORT_TEXT);
    if (text !== null) out[field] = truncate(hidePrivateText(text, redaction), MAX_REPORT_TEXT);
  }
  return out;
}

/**
 * The heading of each kept step. A heading on a step that is left out (trimmed, cut, or a
 * navigation the step before caused) moves to the next kept step, unless that step has its own.
 * @param {Record<string, any>[]} all Every step in order, not deleted.
 * @param {Record<string, any>[]} kept The steps that stay.
 * @returns {Map<Record<string, any>, string>}
 */
function sectionsOf(all, kept) {
  const stay = new Set(kept);
  /** @type {Map<Record<string, any>, string>} */
  const out = new Map();
  /** @type {string|null} */
  let carried = null;
  for (const s of all) {
    const own = sectionOf(s['section']);
    if (!stay.has(s)) {
      if (own !== null) carried = own;
      continue;
    }
    const heading = own ?? carried;
    carried = null;
    if (heading !== null) out.set(s, heading);
  }
  return out;
}

/**
 * Builds the Pattern from a recorded video's steps.
 *
 * `steps` are in order and not deleted. Steps inside a trimmed or cut part are left out
 * (`keptSteps`), and so are navigations the step before caused (`patternSteps`): that step's
 * `after` is the page it opened. A step without a recorded `after` gets one from the next step when
 * it can open a page and the next step is on another page. A step may be a stored step record (it
 * has `shotFile`, no `index`) or a pattern step. `index` and `screenshot` are set here
 * (`steps/step-NN.webp` when the step has a picture that was not cut, `pictureOf`), `videoMs` is computed from the edit list,
 * `instruction` is written unless the author edited it, secret query values are removed from
 * addresses again, and a hidden value is never kept.
 * @param {{ video: { id: string, kind: 'video'|'steps', durationMs: number, edits?: Edits,
 *   viewport?: { width: number, height: number, devicePixelRatio: number }|null, doneWhen?: string,
 *   bugReport?: { on: boolean, expected: string, actual: string }|null },
 *   steps: Record<string, any>[], title: string, createdAt: string, appVersion: string,
 *   browser: string, link?: string|null, durationMs: number, goal?: string,
 *   transcript?: Transcript|null, redaction?: { hideEmails?: boolean, words?: string[] } }} input
 *   `durationMs` is the length after edits; `video.durationMs` is the original's. `transcript`
 *   is in edited time for a video (`mapTranscript`) and in the session clock for a Pattern without
 *   video; each step gets the narration around it as `said` (`attachNarration`), hidden the way
 *   a typed value is with the user's `redaction` settings. A step's `section` and `note` are the
 *   author's and are hidden the same way (the stored text stays as typed); the three keys are
 *   left out when empty. So are `video.doneWhen` (it replaces the automatic `expectedResult`) and the
 *   two texts of `video.bugReport`, which make `report`. A bug report has an empty `expectedResult`:
 *   where the steps end is the bug, not the result to reach.
 * @returns {Pattern}
 */
export function buildPattern({ video, steps, title, createdAt, appVersion, browser, link = null, durationMs, goal, transcript = null, redaction }) {
  const cleanTitle = cleanLine(title, 120) || 'Untitled';
  const viewport = video.viewport ?? steps.find((s) => s['viewport'])?.['viewport'] ?? { width: 1280, height: 720, devicePixelRatio: 1 };
  const vp = { width: int(viewport.width), height: int(viewport.height), devicePixelRatio: Number(viewport.devicePixelRatio) || 1 };

  const pairs = pairSteps(video, steps);
  const headings = sectionsOf(steps, pairs.map((p) => p.step));
  /** @type {PatternStep[]} */
  const built = pairs.map(({ step: s, opened }, i) => {
    const index = i + 1;
    const redactedKind = KINDS.includes(s['redactedKind']) ? s['redactedKind'] : null;
    const redacted = Boolean(s['redacted']) || redactedKind !== null;
    const page = pageOf(s['page']);
    const next = pageAfter(s, opened, pairs[i + 1]?.step);
    const after = next ? pageOf(next) : null;
    /** @type {PatternStep} */
    const step = {
      index,
      id: String(s['id'] ?? ''),
      action: s['action'],
      timestampMs: int(s['timestampMs']),
      videoMs: video.kind === 'video' ? stepVideoMs(s, video.edits, video.durationMs) : null,
      page,
      frame: Array.isArray(s['frame'])
        ? s['frame'].map((/** @type {any} */ f) => ({ url: cleanUrl(String(f.url ?? '')), selectors: Array.isArray(f.selectors) ? f.selectors.slice(0, 5) : [] }))
        : null,
      target: s['target'] ? targetOf(s['target']) : null,
      value: redacted || typeof s['value'] !== 'string' ? null : truncate(stripValue(s['value']), 500),
      key: lineOrNull(s['key'], 30),
      redacted,
      redactedKind: redacted ? redactedKind ?? 'private-field' : null,
      after,
      screenshot: (s['shotFile'] ? pictureOf(video, s) : s['screenshot']) ? screenshotName(index) : null,
      instruction: '',
      edited: Boolean(s['edited']),
    };
    // Only an instruction the author wrote is kept; the others are written again, so a stored
    // one from an older version (or from before its step lost a caused navigation) is not reused.
    const written = s['edited'] && typeof s['instruction'] === 'string' ? cleanLine(s['instruction'], 300) : '';
    step.instruction = written !== '' ? written : writeInstruction(step, vp);
    // What the author typed stays as typed in the stored step; what is published is hidden the way
    // a typed value is (emails with the setting, cards, codes, the user's words).
    const section = headings.get(s) ?? null;
    if (section !== null) step.section = truncate(hidePrivateText(section, redaction), MAX_SECTION);
    const note = noteOf(s['note']);
    if (note !== null) step.note = truncate(hidePrivateText(note, redaction), MAX_NOTE);
    return step;
  });

  // The narration around each step (a transcript that is not complete yet gives fewer cues).
  if (transcript && transcript.cues.length > 0) {
    const { said } = attachNarration(built, transcript.cues, redaction);
    for (const [i, text] of said.entries()) {
      const step = built[i];
      if (step && text !== null) step.said = text;
    }
  }

  /** @type {Pattern['hiddenValues']} */
  const hiddenValues = built
    .filter((s) => s.redacted && s.redactedKind !== null)
    .map((s) => ({
      step: s.index,
      kind: /** @type {RedactedKind} */ (s.redactedKind),
      field: s.target?.name || s.target?.label || s.target?.placeholder || 'field',
    }));

  const doneWhen = cleanLine(video.doneWhen, 300);
  const report = video.bugReport?.on ? reportOf(video.bugReport, redaction) : null;
  return {
    schema: 'shuttle.pattern',
    schemaVersion: 1,
    id: video.id,
    title: cleanTitle,
    goal: truncate(cleanLine(goal ?? '', 300) || cleanTitle, 300),
    ...(report ? { report } : {}),
    kind: video.kind,
    createdAt,
    recordedWith: { app: 'Shuttle', version: appVersion, browser },
    video: video.kind === 'video' ? { link: link ?? null, durationMs: int(durationMs) } : null,
    startUrl: built[0]?.page.url ?? '',
    origins: originsOf(built),
    viewport: vp,
    preconditions: autoPreconditions(built),
    expectedResult: report ? '' : doneWhen !== '' ? truncate(hidePrivateText(doneWhen, redaction), 300) : autoExpectedResult(built),
    hiddenValues,
    steps: built,
  };
}

/**
 * A typed value keeps its line breaks but loses control and direction characters.
 * @param {string} v
 * @returns {string}
 */
function stripValue(v) {
  return v.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {boolean} */
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
/** @param {unknown} v @param {number} min @param {number} max @returns {boolean} */
const isStr = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;

/**
 * @param {unknown} sel
 * @param {string} where
 * @param {string[]} errors
 */
function checkSelector(sel, where, errors) {
  if (!isObj(sel) || !SELECTOR_KINDS.includes(sel['kind'])) {
    errors.push(`${where}: kind must be one of ${SELECTOR_KINDS.join(', ')}`);
    return;
  }
  /** @type {Record<string, string[]>} */
  const required = {
    role: ['role', 'name'],
    testid: ['attribute', 'value', 'css'],
    label: ['value'],
    id: ['css'],
    text: ['value'],
    css: ['css'],
    xpath: ['xpath'],
  };
  for (const field of required[sel['kind']] ?? []) {
    if (!isStr(sel[field], 1, 2048)) errors.push(`${where}.${field} must be a non-empty string`);
  }
  if (sel['kind'] === 'text' && sel['exact'] !== true) errors.push(`${where}.exact must be true`);
  if (!isInt(sel['matches']) || sel['matches'] < 1) errors.push(`${where}.matches must be a whole number of at least 1`);
  if (sel['matches'] > 1 && (!isInt(sel['nth']) || sel['nth'] < 0 || sel['nth'] >= sel['matches'])) {
    errors.push(`${where}.nth must be a position below matches`);
  }
}

/**
 * @param {unknown} page
 * @param {string} where
 * @param {string[]} errors
 */
function checkPage(page, where, errors) {
  if (!isObj(page)) {
    errors.push(`${where} must be an object`);
    return;
  }
  if (!isStr(page['url'], 0, 2048)) errors.push(`${where}.url must be a string of at most 2048 characters`);
  if (!isStr(page['urlPattern'], 0, 2048)) errors.push(`${where}.urlPattern must be a string`);
  if (typeof page['title'] !== 'string') errors.push(`${where}.title must be a string`);
}

/**
 * @param {unknown} t
 * @param {string} where
 * @param {string[]} errors
 */
function checkTarget(t, where, errors) {
  if (!isObj(t)) {
    errors.push(`${where} must be null or an object`);
    return;
  }
  if (!isStr(t['role'], 1, 40)) errors.push(`${where}.role must be a string`);
  if (!isStr(t['name'], 0, 120)) errors.push(`${where}.name must be a string of at most 120 characters`);
  if (!isStr(t['tag'], 1, 40)) errors.push(`${where}.tag must be a string`);
  if (t['text'] !== null && !isStr(t['text'], 0, 80)) errors.push(`${where}.text must be null or at most 80 characters`);
  for (const f of ['label', 'placeholder', 'inputType']) {
    if (t[f] !== null && typeof t[f] !== 'string') errors.push(`${where}.${f} must be null or a string`);
  }
  if (!Array.isArray(t['selectors']) || t['selectors'].length < 1 || t['selectors'].length > 5) {
    errors.push(`${where}.selectors must have 1 to 5 items`);
  } else {
    t['selectors'].forEach((s, i) => checkSelector(s, `${where}.selectors[${i}]`, errors));
  }
  const b = t['bbox'];
  if (!isObj(b) || !['x', 'y', 'width', 'height'].every((k) => isInt(b[k]))) {
    errors.push(`${where}.bbox must have whole-number x, y, width and height`);
  }
  if (typeof t['inShadowDom'] !== 'boolean') errors.push(`${where}.inShadowDom must be true or false`);
}

/**
 * @param {unknown} s
 * @param {number} i
 * @param {string[]} errors
 */
function checkStep(s, i, errors) {
  const where = `steps[${i}]`;
  if (!isObj(s)) {
    errors.push(`${where} must be an object`);
    return;
  }
  if (s['index'] !== i + 1) errors.push(`${where}.index must be ${i + 1}`);
  if (typeof s['id'] !== 'string' || !/^s_[A-Za-z0-9_-]{1,32}$/.test(s['id'])) errors.push(`${where}.id must be "s_" and base64url characters`);
  if (!ACTIONS.includes(s['action'])) errors.push(`${where}.action must be one of ${ACTIONS.join(', ')}`);
  if (!isInt(s['timestampMs']) || s['timestampMs'] < 0) errors.push(`${where}.timestampMs must be a whole number of at least 0`);
  if (s['videoMs'] !== null && (!isInt(s['videoMs']) || s['videoMs'] < 0)) errors.push(`${where}.videoMs must be null or a whole number of at least 0`);
  checkPage(s['page'], `${where}.page`, errors);
  if (s['after'] !== null) checkPage(s['after'], `${where}.after`, errors);
  if (s['frame'] !== null) {
    if (!Array.isArray(s['frame'])) {
      errors.push(`${where}.frame must be null or an array`);
    } else {
      s['frame'].forEach((f, j) => {
        if (!isObj(f) || typeof f['url'] !== 'string' || !Array.isArray(f['selectors'])) {
          errors.push(`${where}.frame[${j}] needs a url and selectors`);
        } else {
          f['selectors'].forEach((sel, k) => checkSelector(sel, `${where}.frame[${j}].selectors[${k}]`, errors));
        }
      });
    }
  }
  if (s['target'] !== null) checkTarget(s['target'], `${where}.target`, errors);
  if (s['value'] !== null && !isStr(s['value'], 0, 500)) errors.push(`${where}.value must be null or a string of at most 500 characters`);
  if (s['key'] !== null && typeof s['key'] !== 'string') errors.push(`${where}.key must be null or a string`);
  if (typeof s['redacted'] !== 'boolean') errors.push(`${where}.redacted must be true or false`);
  if (s['redactedKind'] !== null && !KINDS.includes(s['redactedKind'])) errors.push(`${where}.redactedKind must be null or one of ${KINDS.join(', ')}`);
  if (s['redacted'] === true && (s['redactedKind'] === null || s['value'] !== null)) {
    errors.push(`${where}: a hidden value needs a redactedKind and a null value`);
  }
  if (s['redacted'] === false && s['redactedKind'] !== null) errors.push(`${where}: redactedKind needs redacted to be true`);
  if (s['screenshot'] !== null && !(typeof s['screenshot'] === 'string' && /^steps\/step-\d{2,3}\.webp$/.test(s['screenshot']))) {
    errors.push(`${where}.screenshot must be null or steps/step-NN.webp`);
  }
  if (!isStr(s['instruction'], 1, 300)) errors.push(`${where}.instruction must be 1 to 300 characters`);
  if (typeof s['edited'] !== 'boolean') errors.push(`${where}.edited must be true or false`);
  // Optional (pattern-format 1.2): a missing key is the same as null.
  for (const [field, max] of /** @type {const} */ ([['section', MAX_SECTION], ['note', MAX_NOTE], ['said', MAX_SAID]])) {
    const v = s[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length < 1 || Array.from(v).length > max) {
      errors.push(`${where}.${field} must be null or 1 to ${max} characters`);
    }
  }
}

/**
 * Checks an object against schema v1: types, lengths, ranges, enum values, the `index` sequence
 * and the screenshot path format.
 * @param {unknown} obj
 * @returns {{ ok: true } | { ok: false, errors: string[] }}
 */
export function validatePattern(obj) {
  if (!isObj(obj)) return { ok: false, errors: ['pattern must be an object'] };
  /** @type {string[]} */
  const errors = [];
  if (obj['schema'] !== 'shuttle.pattern') errors.push('schema must be "shuttle.pattern"');
  if (obj['schemaVersion'] !== 1) errors.push('schemaVersion must be 1');
  if (typeof obj['id'] !== 'string' || !/^v_[A-Za-z0-9_-]{1,64}$/.test(obj['id'])) errors.push('id must be "v_" and base64url characters');
  if (!isStr(obj['title'], 1, 120)) errors.push('title must be 1 to 120 characters');
  if (!isStr(obj['goal'], 0, 300)) errors.push('goal must be at most 300 characters');
  // Optional: a missing key is the same as null. A type this version does not know is not an error.
  const report = obj['report'];
  if (report !== undefined && report !== null) {
    if (!isObj(report) || !isStr(report['type'], 1, 40)) errors.push('report must be null or { type: "bug", expected, actual }');
    else {
      for (const field of ['expected', 'actual']) {
        const text = report[field];
        if (text === undefined || text === null) continue;
        if (typeof text !== 'string' || text.length < 1 || Array.from(text).length > MAX_REPORT_TEXT) {
          errors.push(`report.${field} must be null or 1 to ${MAX_REPORT_TEXT} characters`);
        }
      }
    }
  }
  if (obj['kind'] !== 'video' && obj['kind'] !== 'steps') errors.push('kind must be "video" or "steps"');
  if (typeof obj['createdAt'] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(obj['createdAt']) || Number.isNaN(Date.parse(obj['createdAt']))) {
    errors.push('createdAt must be an ISO 8601 UTC time');
  }
  const rw = obj['recordedWith'];
  if (!isObj(rw) || rw['app'] !== 'Shuttle' || !isStr(rw['version'], 1, 40) || !isStr(rw['browser'], 0, 80)) {
    errors.push('recordedWith must be { app: "Shuttle", version, browser }');
  }
  const v = obj['video'];
  if (v === null) {
    if (obj['kind'] === 'video') errors.push('video must be an object when kind is "video"');
  } else if (!isObj(v) || !(v['link'] === null || isStr(v['link'], 1, 2048)) || !isInt(v['durationMs']) || v['durationMs'] < 0) {
    errors.push('video must be null or { link: string|null, durationMs: whole number }');
  } else if (obj['kind'] === 'steps') {
    errors.push('video must be null when kind is "steps"');
  }
  if (!isStr(obj['startUrl'], 0, 2048)) errors.push('startUrl must be a string of at most 2048 characters');
  if (!Array.isArray(obj['origins']) || !obj['origins'].every((o) => typeof o === 'string')) errors.push('origins must be an array of strings');
  const vp = obj['viewport'];
  if (!isObj(vp) || !(vp['width'] > 0) || !(vp['height'] > 0) || !(vp['devicePixelRatio'] > 0)) {
    errors.push('viewport must have positive width, height and devicePixelRatio');
  }
  const pre = obj['preconditions'];
  if (!Array.isArray(pre) || pre.length > 10 || !pre.every((p) => isStr(p, 1, 200))) {
    errors.push('preconditions must be at most 10 strings of at most 200 characters');
  }
  if (!isStr(obj['expectedResult'], 0, 300)) errors.push('expectedResult must be at most 300 characters');
  const steps = obj['steps'];
  if (!Array.isArray(steps) || steps.length > MAX_STEPS) {
    errors.push(`steps must be an array of at most ${MAX_STEPS} items`);
  } else {
    steps.forEach((s, i) => checkStep(s, i, errors));
  }
  const hv = obj['hiddenValues'];
  if (!Array.isArray(hv)) {
    errors.push('hiddenValues must be an array');
  } else {
    hv.forEach((h, i) => {
      if (!isObj(h) || !isInt(h['step']) || h['step'] < 1 || !KINDS.includes(h['kind']) || typeof h['field'] !== 'string') {
        errors.push(`hiddenValues[${i}] must be { step, kind, field }`);
      }
    });
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
