// @ts-check
import { hiddenNoun, redactText } from './redact.js';
import { cleanLine, truncate } from './text.js';

/**
 * Writing step instructions and merging steps as they arrive (pattern-format 2). The instruction
 * is built from templates, never from free text on the page, so a page cannot put its own
 * sentences into a guide (threat T-23).
 *
 * @typedef {Record<string, any>} StepLike A pattern step, or a step record that has the same
 *   fields (`action`, `target`, `value`, `key`, `redacted`, `redactedKind`, `page`, `after`, ...).
 */

const MAX_NAME = 60;
const MAX_VALUE = 100;
const MAX_INSTRUCTION = 300;
const MERGE_LABEL_MS = 300;
/** Used for "at the top right of the page" when the step carries no viewport. */
const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 720 });

/** @type {Record<string, string>} */
const KIND_WORDS = {
  button: 'button',
  link: 'link',
  textbox: 'field',
  searchbox: 'field',
  checkbox: 'box',
  radio: 'option',
  combobox: 'list',
  listbox: 'list',
  tab: 'tab',
  menuitem: 'menu item',
  switch: 'switch',
  option: 'option',
};
const FIELD_ROLES = ['textbox', 'searchbox', 'combobox', 'spinbutton'];

/**
 * The word that follows a name in an instruction ("the "Save" button").
 * @param {string|null|undefined} role An ARIA role.
 * @returns {string} '' for roles that have no word (it is then left out).
 */
export function kindWord(role) {
  return KIND_WORDS[String(role ?? '')] ?? '';
}

/** @type {string[][]} */
const POSITIONS = [
  ['top left', 'top', 'top right'],
  ['left', 'middle', 'right'],
  ['bottom left', 'bottom', 'bottom right'],
];

/**
 * Where an element is on the page, in thirds, from the centre of its box.
 * @param {{ x: number, y: number, width: number, height: number }|null|undefined} bbox
 * @param {{ width: number, height: number }} viewport
 * @returns {string} "top left", "top", "top right", "left", "middle", "right", "bottom left",
 *   "bottom" or "bottom right".
 */
export function positionWord(bbox, viewport) {
  const vw = viewport.width > 0 ? viewport.width : DEFAULT_VIEWPORT.width;
  const vh = viewport.height > 0 ? viewport.height : DEFAULT_VIEWPORT.height;
  const cx = (bbox?.x ?? 0) + (bbox?.width ?? 0) / 2;
  const cy = (bbox?.y ?? 0) + (bbox?.height ?? 0) / 2;
  const third = (/** @type {number} */ v, /** @type {number} */ size) => (v < size / 3 ? 0 : v < (2 * size) / 3 ? 1 : 2);
  return /** @type {string[]} */ (POSITIONS[third(cy, vh)])[third(cx, vw)] ?? 'middle';
}

/**
 * The instruction for a step: "Click the "Create bucket" button.", "Type the password in the
 * "Password" field." and so on (pattern-format 2). Text from the page is made one line, stripped of
 * control characters and cut: names to 60, typed values to 100, the whole instruction to 300.
 * @param {StepLike} step
 * @param {{ width: number, height: number }} [viewport] Needed only for elements without a name
 *   ("the button at the top right of the page"). Falls back to `step.viewport`, then 1280 x 720.
 * @returns {string}
 */
export function writeInstruction(step, viewport) {
  const target = step['target'] ?? null;
  const name = truncate(cleanLine(target?.name ?? ''), MAX_NAME);
  const role = String(target?.role ?? '');
  const hidden = Boolean(step['redacted']) || (step['redactedKind'] ?? null) !== null;
  const noun = valueNoun(step['redactedKind'], target?.name || target?.label || target?.placeholder);
  const vp = viewport ?? step['viewport'] ?? DEFAULT_VIEWPORT;
  const where = () => `at the ${positionWord(target?.bbox, vp)} of the page`;
  const rawValue = step['value'];
  // Secrets inside the value never reach the instruction, even if a step slipped past the recorder.
  const value = typeof rawValue === 'string' ? truncate(cleanLine(redactText(rawValue, { hideEmails: false }).text), MAX_VALUE) : null;
  const fieldPhrase = () => (name !== '' ? `in the "${name}" field` : `in the field ${where()}`);
  const listPhrase = () => (name !== '' ? `in the "${name}" list` : `in the list ${where()}`);

  /** @type {string} */
  let s;
  switch (step['action']) {
    case 'click': {
      const word = kindWord(role);
      if (name !== '') s = word ? `Click the "${name}" ${word}.` : `Click the "${name}".`;
      else s = `Click the ${word || 'element'} ${where()}.`;
      break;
    }
    case 'type': {
      const then = step['key'] === 'Enter' ? ', then press Enter' : '';
      if (hidden) s = `Type the ${noun} ${fieldPhrase()}${then}.`;
      else if (value === null) s = `Type ${fieldPhrase()}${then}.`;
      else if (value === '') s = `Clear ${name !== '' ? `the "${name}" field` : `the field ${where()}`}${then}.`;
      else s = `Type "${value}" ${fieldPhrase()}${then}.`;
      break;
    }
    case 'select':
      if (hidden) s = `Choose the ${noun} ${listPhrase()}.`;
      else if (value === null || value === '') s = `Choose an option ${listPhrase()}.`;
      else s = `Choose "${value}" ${listPhrase()}.`;
      break;
    case 'check':
    case 'uncheck': {
      const on = step['action'] === 'check';
      if (role === 'switch') s = on ? `Turn on ${nameOrPlace(name, where)}.` : `Turn off ${nameOrPlace(name, where)}.`;
      else if (role === 'radio') s = `Choose the ${nameOrPlace(name, where)} option.`;
      else s = `${on ? 'Check' : 'Uncheck'} the ${nameOrPlace(name, where)} box.`;
      break;
    }
    case 'press': {
      const key = cleanLine(step['key'] ?? '', 30) || 'a key';
      const inField = target !== null && (FIELD_ROLES.includes(role) || ['input', 'textarea'].includes(String(target.tag ?? '')));
      s = inField && name !== '' ? `Press ${key} in the "${name}" field.` : `Press ${key}.`;
      break;
    }
    case 'navigate': {
      const page = step['page'] ?? {};
      const url = String(page.url ?? '');
      const pattern = String(page.urlPattern ?? '') || url;
      if (!hasHiddenParts(pattern) && !hasHiddenParts(url)) {
        s = `Go to ${truncate(cleanLine(url || pattern), 200)}.`;
        break;
      }
      // An address with hidden parts cannot be typed as it is: name the page instead (the AI text
      // asks the user for the address).
      const title = truncate(cleanLine(page.title ?? ''), MAX_NAME);
      const host = hostOfUrl(url || pattern);
      s = title !== '' ? `Open the "${title}" page.` : host !== '' ? `Open the page on ${host}.` : 'Open the next page.';
      break;
    }
    default:
      s = 'Do the next step.';
  }
  return truncate(s, MAX_INSTRUCTION);
}

/**
 * The words for a hidden value (pattern-format 2), true to its field: a card value in a field that
 * is not the card number (expiry, name on card) is "card details", never "the card number".
 * @param {import('../shared/types.js').RedactedKind|null|undefined} kind
 * @param {string|null|undefined} field The field's name or label.
 * @returns {string}
 */
export function valueNoun(kind, field) {
  if (kind === 'card' && !/card|number|\bno\b|\bpan\b/i.test(String(field ?? ''))) return 'card details';
  return hiddenNoun(kind);
}

/**
 * True when an address has parts that were hidden or stand for "differs between accounts" (`*` in
 * a URL pattern, `[hidden]` from `cleanUrl`), so it cannot be opened as written.
 * @param {string} address
 * @returns {boolean}
 */
export function hasHiddenParts(address) {
  return /\*|\[hidden\]|%5Bhidden%5D/i.test(String(address ?? ''));
}

/** @param {string} url @returns {string} The host, or '' when the address has none. */
function hostOfUrl(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * @param {string} name
 * @param {() => string} where
 * @returns {string} `"name"`, or a place when there is no name.
 */
function nameOrPlace(name, where) {
  return name !== '' ? `"${name}"` : `control ${where()}`;
}

/**
 * Two targets are the same field when their absolute paths match, or when role, name, tag and
 * position match.
 * @param {StepLike} a
 * @param {StepLike} b
 * @returns {boolean}
 */
function sameField(a, b) {
  const ta = a['target'];
  const tb = b['target'];
  if (!ta || !tb) return false;
  if (JSON.stringify(a['frame'] ?? null) !== JSON.stringify(b['frame'] ?? null)) return false;
  /** @param {StepLike} t */
  const xpath = (t) => (Array.isArray(t.selectors) ? t.selectors.find((/** @type {any} */ s) => s.kind === 'xpath')?.xpath : undefined);
  const xa = xpath(ta);
  const xb = xpath(tb);
  if (xa !== undefined && xb !== undefined) return xa === xb;
  return (
    ta.role === tb.role &&
    ta.name === tb.name &&
    ta.tag === tb.tag &&
    ta.bbox?.x === tb.bbox?.x &&
    ta.bbox?.y === tb.bbox?.y
  );
}

/**
 * Adds a step to the list, or folds it into the one before (pattern-format 2, "Merging rules"):
 * a `press` of Enter right after typing in the same field becomes `key: "Enter"` on the `type`
 * step; two `type` steps on the same field keep the last value; a click on a label followed within
 * 300 ms by a check or uncheck of its control keeps only the check; a `navigate` to the address the
 * previous step already led to is dropped. Nothing is changed in place.
 * @param {StepLike[]} steps
 * @param {StepLike} incoming
 * @returns {{ steps: StepLike[], merged: boolean }}
 */
export function mergeSteps(steps, incoming) {
  const last = steps[steps.length - 1];
  const head = steps.slice(0, -1);
  if (last) {
    const action = incoming['action'];
    if (last['action'] === 'type' && action === 'press' && incoming['key'] === 'Enter' && sameField(last, incoming)) {
      /** @type {StepLike} */
      const next = { ...last, key: 'Enter', after: incoming['after'] ?? last['after'] ?? null };
      if (!last['edited']) next['instruction'] = writeInstruction(next);
      return { steps: [...head, next], merged: true };
    }
    if (last['action'] === 'type' && action === 'type' && (last['key'] ?? null) === null && sameField(last, incoming)) {
      /** @type {StepLike} */
      const next = {
        ...incoming,
        index: last['index'],
        id: last['id'],
        timestampMs: last['timestampMs'],
        videoMs: last['videoMs'] ?? null,
      };
      if (last['edited']) {
        next['instruction'] = last['instruction'];
        next['edited'] = true;
      }
      return { steps: [...head, next], merged: true };
    }
    const gap = Number(incoming['timestampMs']) - Number(last['timestampMs']);
    if (
      last['action'] === 'click' &&
      last['target']?.tag === 'label' &&
      (action === 'check' || action === 'uncheck') &&
      gap >= 0 &&
      gap <= MERGE_LABEL_MS
    ) {
      return { steps: [...head, { ...incoming, index: last['index'] }], merged: true };
    }
    if (action === 'navigate' && last['after']?.url !== undefined && last['after'].url === incoming['page']?.url) {
      return { steps: [...steps], merged: true };
    }
  }
  return { steps: [...steps, { ...incoming, index: steps.length + 1 }], merged: false };
}
