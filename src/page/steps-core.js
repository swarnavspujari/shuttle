// @ts-check
/**
 * The DOM side of step capture (docs/contracts.md 5.4, docs/product/pattern-format.md 1 and 3,
 * user stories S-11 and S-12). Loaded by `steps.js` into the isolated world of every frame of
 * the recorded tab, only while a session captures steps.
 *
 * The page is hostile: its strings are data, never markup; events with `isTrusted === false` are
 * ignored; private values are replaced here, before any message leaves the page. Nothing is
 * added to the page's DOM.
 */


/** @typedef {import('../shared/types.js').StepEvent} StepEvent */
/** @typedef {import('../shared/types.js').TargetInfo} TargetInfo */
/** @typedef {import('../shared/types.js').SelectorCandidate} SelectorCandidate */
/** @typedef {import('../shared/types.js').Rect} Rect */
/** @typedef {import('../shared/types.js').RedactedKind} RedactedKind */
/** @typedef {{ url: string, selectors: SelectorCandidate[] }} FrameHop */
/** @typedef {{ x: number, y: number, path: FrameHop[], viewport: StepEvent['viewport'] }} FrameInfo */

/**
 * @typedef {Object} CaptureOptions
 * @property {string} sessionId
 * @property {boolean} hideEmails
 * @property {string[]} words
 * @property {{ from: number, to: number }[]} [pauses] The pauses of the recording so far (epoch ms); one
 *   that is not over ends now.
 * @property {(event: StepEvent, page: { view: string, ownPage: boolean }) => Promise<boolean>} send
 *   Sends `sw/step-event`. `view`: the page the step was made on (`viewId`). `ownPage`: a picture was
 *   asked for before this step, because it can open another page: only a picture of `view` will do.
 * @property {(node: EventTarget) => boolean} [isOwnUi] True for Shuttle's own host element.
 * @property {() => Promise<void>} [beforeShot] Called before an event is sent.
 * @property {() => void} [afterShot] Called after the reply.
 * @property {(r: TopState) => void} [left] Top frame: the page goes away right after `preShot`; its
 *   last state, for the check of that picture.
 * @property {(r: TopState) => void} [preShot] Top frame:
 *   called at `pointerdown` and at a key that can open another page (Enter in a text field; Enter or
 *   Space on a link or submit button), with the page's blur worked out now, so the picture is taken
 *   before that page opens.
 */

// ---------------------------------------------------------------------------------------------
// Rules from src/lib/redact.js and src/lib/selectors.js (pattern-format 1.4 rule 2, 3.1-3.3)
//
// This module has no imports on purpose. The service worker loads it into the page's isolated
// world with `import(chrome.runtime.getURL(...))`, and because the web-accessible resources use
// `use_dynamic_url`, Chrome refuses every static import *inside* it (the nested request counts
// as the page's). So the few pure rules it needs are copied here, with the same signatures as
// contracts.md 16.6. They are verbatim copies; test/unit/steps-core-parity.test.js fails when
// they drift from src/lib.
// ---------------------------------------------------------------------------------------------

/** From src/shared/constants.js. */
const NAVIGATE_SETTLE_MS = 1500;
/**
 * @typedef {Object} FieldInfo Plain data about a form field (pattern-format 3.1).
 * @property {string} tag
 * @property {string} type
 * @property {string} autocomplete
 * @property {string} name
 * @property {string} id
 * @property {string} label
 * @property {string} placeholder
 * @property {string} ariaLabel
 * @property {string[]} attributes Attribute names.
 * @property {string[]} classes
 */

// ---- shared rules: begin (copied verbatim into src/page/steps-core.js; a test compares them) ----

/** Field names, ids, labels and query keys that hold something private (matched after `normalizeName`). */
const PRIVATE_NAME =
  /pass(word|code|phrase)?|\bpw\b|pwd|secret|token|api ?key|otp|2fa|mfa|\bcvv2?\b|\bcvc2?\b|\bcsc\b|\bssn\b|\bsin\b|social (security|insurance)|tax ?id|\btin\b|\biban\b|routing|\bpin\b|card ?(number|num|no\b)|\bcc\b|\bcc ?(num|no\b)|\bexp\b|expir(y|ation)|security code|card code|card verification|verification|recovery|seed (phrase|words?)|mnemonic|private key|account ?(number|num|no\b)|\bacct\b/;
const CARD_NAME = /card ?(number|num|no\b)|\bcc ?(num|no\b)|\bcc number\b|\bexp\b|expir(y|ation)|\bcc exp/;
const CODE_NAME = /otp|2fa|mfa|\bpin\b|verification/;
/** One-time, verification, security and PIN codes (matched after `normalizeName`). */
const CODE_FIELD_NAME =
  /otp|\bpin\b|verification|one ?time|security code|\bcvc2?\b|\bcvv2?\b|\bcsc\b|2fa|mfa|confirmation code|auth(entication)? code|passcode|sms code|login code|sign ?in code|card code/;
/** Codes that are not secret: postal and phone codes, promotions. */
const PUBLIC_CODE_NAME = /\bzip\b|postal|post ?code|country code|area code|dial(ing)? code|promo|coupon|discount|voucher|referral|gift card code/;
const PRIVATE_ATTRIBUTES = ['data-private', 'data-sensitive', 'data-shuttle-hide'];
const PRIVATE_CLASSES = ['rr-mask', 'rr-block', 'fs-exclude', 'fs-mask', 'ph-no-capture', 'sentry-mask'];
const CARD_AUTOCOMPLETE = ['cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year'];
const PASSWORD_AUTOCOMPLETE = ['current-password', 'new-password'];

/** The marker that replaces a hidden value or the hidden part of a text. */
export const HIDDEN = '[hidden]';

/** @param {unknown} v @returns {string} */
const str = (v) => (typeof v === 'string' ? v : '');

/**
 * @param {string[]|undefined|null} words
 * @returns {string[]} The user's extra words, trimmed, lower case, without empty ones.
 */
function cleanWords(words) {
  return (Array.isArray(words) ? words : []).map((w) => str(w).trim().toLowerCase()).filter((w) => w !== '');
}

/**
 * A field or key name in plain lower-case words: camelCase is split, `_ - . : / [ ] ( )` become
 * spaces (`cardNo` → `card no`, `security_code` → `security code`, `cc-number` → `cc number`).
 * @param {unknown} s
 * @returns {string}
 */
export function normalizeName(s) {
  if (typeof s !== 'string' || s === '') return '';
  return s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-.:/[\]()]+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} name Raw name, id, label or key.
 * @returns {boolean} True when the name says the value is private.
 */
export function isPrivateName(name) {
  return PRIVATE_NAME.test(normalizeName(name));
}

/**
 * Decides whether a form field holds something private, by its type, autocomplete hint, names,
 * marker attributes and classes, and the user's extra words.
 * @param {FieldInfo} info
 * @param {string[]} [words] The user's "also hide fields that match" words (case-insensitive).
 * @returns {RedactedKind|null} Why it is private, or null.
 */
export function isPrivateField(info, words = []) {
  if (str(info.type).toLowerCase() === 'password') return 'password';

  const tokens = str(info.autocomplete).toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.some((t) => CARD_AUTOCOMPLETE.includes(t))) return 'card';
  if (tokens.includes('one-time-code')) return 'code';
  if (tokens.some((t) => PASSWORD_AUTOCOMPLETE.includes(t))) return 'password';

  const attributes = (info.attributes ?? []).map((a) => str(a).toLowerCase());
  const classes = (info.classes ?? []).map((c) => str(c).toLowerCase());
  if (attributes.some((a) => PRIVATE_ATTRIBUTES.includes(a)) || classes.some((c) => PRIVATE_CLASSES.includes(c))) {
    return 'private-field';
  }

  const labels = [info.name, info.id, info.label, info.placeholder, info.ariaLabel].map(str);
  const extra = cleanWords(words);
  if (
    extra.length > 0 &&
    labels.some((l) => extra.some((w) => l.toLowerCase().includes(w) || normalizeName(l).includes(normalizeName(w))))
  ) {
    return 'custom';
  }

  if (labels.every((l) => l === '')) return null;
  const text = labels.map(normalizeName).join(' / ');
  if (PRIVATE_NAME.test(text)) {
    if (CARD_NAME.test(text)) return 'card';
    return CODE_NAME.test(text) ? 'code' : 'private-field';
  }
  return null;
}

/**
 * Luhn check of a card number.
 * @param {string} digits Digits only.
 * @returns {boolean}
 */
export function isLuhn(digits) {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const SECRET_PREFIXES = [
  'sk-',
  'sk_live_',
  'sk_test_',
  'rk_live_',
  'rk_test_',
  'pk_live_',
  'whsec_',
  'AKIA',
  'ASIA',
  'ghp_',
  'gho_',
  'ghs_',
  'ghu_',
  'ghr_',
  'github_pat_',
  'xoxb-',
  'xoxp-',
  'AIza',
  'glpat-',
  'npm_',
  'shk_',
  '-----BEGIN',
];
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/;
const LONG_TOKEN = /^[A-Za-z0-9_-]{32,}$/;
const LONG_HEX = /^[0-9a-fA-F]{32,}$/;
const MIXED_TOKEN = /^[A-Za-z0-9_\-+/=]{20,}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SLACK_TOKEN = /^xox[a-z]-/;
const SSN = /^\d{3}-\d{2}-\d{4}$/;
const SHORT_CODE = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]{4,10}$/;

/**
 * Decides whether a typed or pasted value, taken as a whole, is private.
 * @param {string|null|undefined} value
 * @param {{ hideEmails?: boolean, words?: string[], fieldName?: string|null }} [options]
 *   `fieldName` is the field's name or label, used for short codes.
 * @returns {RedactedKind|null}
 */
export function classifyValue(value, { hideEmails = true, words = [], fieldName = '' } = {}) {
  const v = str(value).trim();
  if (v === '') return null;

  const digits = v.replace(/[\s.-]/g, '');
  if (/^\d{13,19}$/.test(digits) && isLuhn(digits)) return 'card';
  const field = normalizeName(fieldName);
  const isCodeField = CODE_FIELD_NAME.test(field) && !PUBLIC_CODE_NAME.test(field);
  if (/^\d{3,8}$/.test(digits) && isCodeField) return 'code';
  if (SHORT_CODE.test(v) && isCodeField) return 'code';
  if (JWT.test(v) || SLACK_TOKEN.test(v) || SECRET_PREFIXES.some((p) => v.startsWith(p))) return 'secret';
  if (LONG_HEX.test(v) || (LONG_TOKEN.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v))) return 'secret';
  if (MIXED_TOKEN.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v)) return 'secret';
  if (SSN.test(v)) return 'secret';
  if (hideEmails && EMAIL.test(v)) return 'email';
  const lower = v.toLowerCase();
  if (cleanWords(words).some((w) => lower.includes(w))) return 'custom';
  return null;
}

const JWT_ANY = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const CARD_ANY = /(?<!\d)\d(?:[ .-]?\d){12,18}(?!\d)/g;
const EMAIL_ANY = /[^\s@,;:"'<>()[\]{}]+@[^\s@,;:"'<>()[\]{}]+\.[^\s@,;:"'<>()[\]{}]+/g;
const AUTH_SCHEME = /\b(Bearer|Basic|Token)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const CARD_CODE = /\b(cvc2?|cvv2?|csc|cid|security code|pin)(\s*[:=#]?\s*)(\d{3,6})\b/gi;
const KEY_VALUE = /([A-Za-z][\w.-]{0,40})(\s*[:=]\s*)("?)([^\s"',;&]+)/g;
const SEED_RUN = /\b[a-z]{3,8}(?:[ \t\n]+[a-z]{3,8}){11,}\b/g;
/** Common English words that are not in the BIP-39 list: a run that has one is prose, not a seed phrase. */
const NOT_SEED = new Set(
  'the and for you that this with from have are was were your our they them their there then than what when which will would could should been into please thank thanks very she his her its but not can has had how why who here some does did get'.split(' '),
);
const TOKEN_SPLIT = /([\s=:,;"'`()<>{}[\]]+)/;

/**
 * Hides the private parts of a text and keeps the rest: a value that is private as a whole
 * becomes `[hidden]`; otherwise card numbers (Luhn, with spaces, dots or dashes), the digits
 * after "CVC"/"CVV"/"PIN", JWTs, the token after "Bearer", the value of `name=value` or
 * `name: value` pairs whose name is private, seed phrases (12 or more short lower-case words),
 * email addresses (with `hideEmails`) and every word that `classifyValue` finds private are
 * replaced by `[hidden]`.
 * @param {string|null|undefined} value
 * @param {{ hideEmails?: boolean, words?: string[], fieldName?: string|null }} [options]
 * @returns {{ text: string, kind: RedactedKind|null }} `kind` is set when the whole value is
 *   private (then `text` is `[hidden]`).
 */
export function redactText(value, { hideEmails = true, words = [], fieldName = '' } = {}) {
  const s = str(value);
  const whole = classifyValue(s, { hideEmails, words, fieldName });
  if (whole !== null) return { text: HIDDEN, kind: whole };
  let out = s
    .replace(JWT_ANY, HIDDEN)
    .replace(AUTH_SCHEME, (_m, scheme, gap) => `${scheme}${gap}${HIDDEN}`)
    .replace(CARD_ANY, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 && isLuhn(digits) ? HIDDEN : m;
    })
    .replace(CARD_CODE, (_m, name, gap) => `${name}${gap}${HIDDEN}`);
  if (hideEmails) out = out.replace(EMAIL_ANY, HIDDEN);
  out = out.replace(KEY_VALUE, (m, key, gap, quote, val) =>
    val !== HIDDEN && PRIVATE_NAME.test(normalizeName(key)) ? `${key}${gap}${quote}${HIDDEN}` : m,
  );
  out = out.replace(SEED_RUN, (run) => (run.split(/\s+/).some((w) => NOT_SEED.has(w)) ? run : HIDDEN));
  const o = { hideEmails, words: [], fieldName: '' };
  out = out
    .split(TOKEN_SPLIT)
    .map((part, i) => (i % 2 === 0 && part !== '' && part !== 'hidden' && classifyValue(part, o) !== null ? HIDDEN : part))
    .join('');
  return { text: out, kind: null };
}

/** Query keys whose value is always hidden (matched after `normalizeName`). */
const SECRET_QUERY_KEY =
  /token|key|secret|sig|signature|code|auth|session|password|otp|jwt|access|refresh|pass|pwd|ticket|e ?mail|nonce|credential|saml|assertion|ssn|(^| )(sid|pw|pin)( |$)/;
/** A path segment after one of these words is hidden when it looks like a token. */
const SENSITIVE_PATH =
  /reset|pass|magic|token|verif|confirm|invit|activat|unsubscribe|auth|callback|login|sign ?in|recover|share|download|secret|otp|key/;
const MAX_URL = 2048;

/**
 * Decodes percent-encoding (and `+`) up to three times; text that cannot be decoded stays as it is.
 * @param {string} s
 * @returns {string}
 */
function decodeDeep(s) {
  let v = s;
  for (let i = 0; i < 3; i += 1) {
    let next;
    try {
      next = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      return v;
    }
    if (next === v) return v;
    v = next;
  }
  return v;
}

/**
 * @param {string} key A raw query key.
 * @returns {boolean}
 */
function isSecretKey(key) {
  return SECRET_QUERY_KEY.test(normalizeName(decodeDeep(key)));
}

/**
 * @param {string} raw A raw (encoded) query value.
 * @returns {boolean} True when the value, or a link or query inside it, carries something private.
 */
function isSecretQueryValue(raw) {
  const v = decodeDeep(raw);
  if (v === '') return false;
  if (redactText(v).text !== v) return true;
  for (const m of v.matchAll(/(?:^|[?&#;\s])([A-Za-z0-9_.-]{1,64})=/g)) {
    if (isSecretKey(m[1] ?? '')) return true;
  }
  return false;
}

/**
 * @param {string} raw A raw path segment.
 * @param {string} prev The raw segment before it.
 * @returns {boolean} True when the segment looks like a secret (a token, key, JWT, email, card
 *   number, a long random-looking string, or an id-like string after "reset", "magic", "invite"…).
 */
function isSecretSegment(raw, prev) {
  if (raw === '' || raw === HIDDEN) return false;
  const v = decodeDeep(raw);
  const sensitive = SENSITIVE_PATH.test(normalizeName(decodeDeep(prev)));
  // A bare hex id (an account or record id, as in dash.cloudflare.com/<account>/…) stays, unless
  // it follows a word such as "reset" or "invite"; urlPattern turns it into `*`.
  if (!sensitive && /^[0-9a-f]{32,40}$/i.test(v)) return false;
  if (redactText(v).text !== v) return true;
  if (!sensitive) return false;
  if (/^v?\d+(\.\d+)*$/.test(v)) return false;
  return v.length >= 8 && (/\d/.test(v) || v.length >= 16);
}

/**
 * A fragment that is only a short in-page anchor (`#section-2`); everything else is dropped.
 * @param {string} hash With the leading `#`.
 * @returns {boolean}
 */
function isPlainAnchor(hash) {
  const v = hash.slice(1);
  return /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(v) && !isGeneratedToken(v) && classifyValue(v) === null;
}

/**
 * The fragment as it may be kept: a short plain anchor (`#section-2`) as it is; a hash route
 * (`#/path`, `#!/path`) with its token-like segments hidden and anything after `?` dropped;
 * anything else (`#access_token=…`, `#code=…`, keys and other secret-shaped values) dropped.
 * @param {string} hash With the leading `#`.
 * @returns {string} '' when nothing is kept.
 */
function cleanFragment(hash) {
  if (hash.length <= 1) return '';
  if (isPlainAnchor(hash)) return hash;
  const route = /^#(!?\/)([^?]*)/.exec(hash);
  if (!route) return '';
  const path = route[2] ?? '';
  if (path.includes('=') || path.includes('&')) return '';
  const segments = path.split('/');
  const cleaned = segments.map((seg, i) => (isSecretSegment(seg, segments[i - 1] ?? '') ? HIDDEN : seg));
  return `#${route[1]}${cleaned.join('/')}`;
}

/**
 * Removes what a link could leak: the `user:password@` part; path segments that look like a
 * secret (`[hidden]`); every query parameter with a private-looking key or a value that is or
 * contains a secret, also when encoded inside another value (left out whole: `?email=[hidden]`
 * tells a reader nothing and reads like a value to fill in; the other parameters are kept as they
 * are); and the fragment, unless it is a short plain anchor or a hash route (`cleanFragment`).
 * Anything that is not a valid address becomes ''.
 * @param {string} url
 * @returns {string} At most 2048 characters.
 */
export function cleanUrl(url) {
  let u;
  try {
    u = new URL(str(url));
  } catch {
    return '';
  }
  const search = u.search;
  const hash = u.hash;
  u.username = '';
  u.password = '';
  u.search = '';
  u.hash = '';
  const segments = u.pathname.split('/');
  const cleaned = segments.map((seg, i) => (isSecretSegment(seg, segments[i - 1] ?? '') ? HIDDEN : seg));
  if (cleaned.some((seg, i) => seg !== segments[i])) u.pathname = cleaned.join('/');
  let out = u.href;
  if (search.length > 1) {
    const parts = search
      .slice(1)
      .split('&')
      .filter((part) => {
        const eq = part.indexOf('=');
        const value = eq < 0 ? part : part.slice(eq + 1);
        if (decodeDeep(value) === HIDDEN) return false;
        if (eq < 0) return !isSecretQueryValue(part);
        if (eq === part.length - 1) return true;
        return !isSecretKey(part.slice(0, eq)) && !isSecretQueryValue(value);
      });
    if (parts.length > 0) out += `?${parts.join('&')}`;
  }
  out += cleanFragment(hash);
  return out.slice(0, MAX_URL);
}

/**
 * True for ids and class names a framework made up at build or run time: they change between
 * visits, so a selector built on them would break. Matches 8 or more characters with 3 or more
 * digits mixed with letters, `:r1:` and `radix-` ids, `ember123`, UUIDs, and anything that ends in
 * a run of 4 or more digits.
 * @param {string} s
 * @returns {boolean}
 */
export function isGeneratedToken(s) {
  const v = str(s);
  if (v === '') return false;
  if (/^:[A-Za-z0-9]+:$/.test(v) || /^radix-/i.test(v) || /^ember\d+$/i.test(v)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return true;
  if (/\d{4,}$/.test(v)) return true;
  const digits = (v.match(/\d/g) ?? []).length;
  return v.length >= 8 && digits >= 3 && /[A-Za-z]/.test(v);
}

/** At most this many characters of a typed value are kept (after hiding). */
export const MAX_TYPED = 80;

/**
 * A typed value as it may be stored: private as a whole gives `{ value: null, kind }`; otherwise
 * the private parts are hidden and the text is cut to `MAX_TYPED` characters.
 * @param {string|null|undefined} value
 * @param {{ hideEmails?: boolean, words?: string[], fieldName?: string|null }} [options]
 * @returns {{ value: string|null, kind: RedactedKind|null }}
 */
export function redactTyped(value, options = {}) {
  if (value === null || value === undefined) return { value: null, kind: null };
  const { text, kind } = redactText(value, options);
  if (kind !== null) return { value: null, kind };
  return { value: text.length > MAX_TYPED ? `${text.slice(0, MAX_TYPED - 1)}…` : text, kind: null };
}

// ---- shared rules: end ----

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

const MAX_NAME = 120;
const MAX_TEXT = 80;
const MAX_CANDIDATES = 20;
const MAX_RECTS = 500;
/** Time budget of one pass over the page for private fields; over it, the step gets no picture. */
const RECTS_BUDGET_MS = 250;
const DRAG_PX = 8;
const FRAME_REPLY_MS = 300;
const MSG_KEY = 'shuttleSteps';

/** Settings of the running capture (the rules need them in every helper). */
const config = { hideEmails: true, words: /** @type {string[]} */ ([]) };

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/** @param {string|null|undefined} s @returns {string} */
const collapse = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {string} s
 * @param {number} max
 * @returns {string}
 */
function cap(s, max) {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Replaces private values inside page text with "[hidden]".
 * @param {string} s
 * @returns {string}
 */
function hideText(s) {
  if (s === '') return s;
  return redactText(s, { hideEmails: config.hideEmails, words: config.words }).text;
}

/**
 * Fields that were `type=password` at any time while capturing: a "show password" toggle that
 * turns one into a text field does not make it public.
 * @type {WeakSet<Element>}
 */
const wasPassword = new WeakSet();
/** @type {MutationObserver|null} */
let typeWatch = null;

/** @param {Document|ShadowRoot} root */
function notePasswords(root) {
  for (const el of root.querySelectorAll('input[type="password" i]')) wasPassword.add(el);
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
function isHiddenNode(el) {
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true;
  const tag = el.localName;
  return tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript';
}

/**
 * Text of a node's content, as the accessible-name rules read it (simplified).
 * @param {Node} node
 * @param {number} [depth]
 * @returns {string}
 */
function contentText(node, depth = 0) {
  if (depth > 30) return '';
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (!(node instanceof Element) && !(node instanceof DocumentFragment)) return '';
  if (node instanceof Element) {
    if (isHiddenNode(node)) return '';
    const label = node.getAttribute('aria-label');
    if (depth > 0 && label && collapse(label) !== '') return ` ${label} `;
    if (node.localName === 'img') return ` ${node.getAttribute('alt') ?? ''} `;
    if (node.localName === 'slot') {
      const assigned = /** @type {HTMLSlotElement} */ (node).assignedNodes({ flatten: true });
      if (assigned.length > 0) return assigned.map((n) => contentText(n, depth + 1)).join('');
    }
    if (node.shadowRoot) return contentText(node.shadowRoot, depth + 1);
  }
  let out = '';
  for (const child of node.childNodes) out += contentText(child, depth + 1);
  if (node instanceof Element && depth > 0) {
    const display = node.localName;
    if (/^(div|p|li|br|h[1-6]|tr|td|th|section|article|header|footer)$/.test(display)) {
      out = ` ${out} `;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Roles and names
// ---------------------------------------------------------------------------------------------

/** @type {Readonly<Record<string, string>>} */
const INPUT_ROLES = Object.freeze({
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  number: 'spinbutton',
  search: 'searchbox',
  hidden: 'generic',
  file: 'button',
  color: 'button',
});

/** Input types whose value is typed (a change gives a `type` step). */
const TEXT_TYPES = new Set([
  'text', 'email', 'search', 'tel', 'url', 'password', 'number', 'date', 'time',
  'datetime-local', 'month', 'week',
]);

/** Roles whose name comes from their content. */
const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'heading', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab',
  'treeitem', 'cell', 'gridcell', 'columnheader', 'rowheader', 'checkbox', 'radio', 'switch',
  'tooltip', 'row',
]);

/**
 * @param {Element} el
 * @returns {string} Lowercase input type ('' for non-inputs).
 */
function inputType(el) {
  if (el.localName !== 'input') return '';
  return (el.getAttribute('type') ?? 'text').toLowerCase().trim() || 'text';
}

/**
 * The ARIA role, explicit or implicit.
 * @param {Element} el
 * @returns {string}
 */
export function roleOf(el) {
  const explicit = collapse(el.getAttribute('role')).split(' ')[0];
  if (explicit) return explicit.toLowerCase();
  switch (el.localName) {
    case 'a':
    case 'area':
      return el.hasAttribute('href') ? 'link' : 'generic';
    case 'button':
    case 'summary':
      return 'button';
    case 'input': {
      const t = inputType(el);
      if (t === 'checkbox' && el.hasAttribute('switch')) return 'switch';
      if (el.hasAttribute('list') && TEXT_TYPES.has(t)) return 'combobox';
      return INPUT_ROLES[t] ?? 'textbox';
    }
    case 'textarea':
      return 'textbox';
    case 'select': {
      const s = /** @type {HTMLSelectElement} */ (el);
      return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
    }
    case 'option':
      return 'option';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return 'heading';
    case 'img':
      return 'img';
    case 'dialog':
      return 'dialog';
    default:
      return el instanceof HTMLElement && el.isContentEditable ? 'textbox' : 'generic';
  }
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
function isFormControl(el) {
  return ['input', 'select', 'textarea', 'button', 'meter', 'progress', 'output'].includes(
    el.localName,
  );
}

/**
 * The text of the `<label>`s of a form control, without the control's own value.
 * @param {Element} el
 * @returns {string}
 */
function labelText(el) {
  const labels = /** @type {HTMLInputElement} */ (el).labels;
  if (!labels || labels.length === 0) return '';
  return collapse(
    [...labels]
      .map((label) => {
        let text = '';
        for (const child of label.childNodes) {
          if (child instanceof Element && isFormControl(child)) continue;
          text += contentText(child, 1);
        }
        return text;
      })
      .join(' '),
  );
}

/**
 * Accessible name (simplified accname, pattern-format 1.3), whitespace collapsed, private values
 * hidden, at most 120 characters.
 * @param {Element} el
 * @returns {string}
 */
export function accessibleName(el) {
  return cap(hideText(rawName(el)), MAX_NAME);
}

/**
 * @param {Element} el
 * @returns {string}
 */
function rawName(el) {
  const root = /** @type {Document|ShadowRoot} */ (el.getRootNode());
  const ids = collapse(el.getAttribute('aria-labelledby'));
  if (ids) {
    const text = collapse(
      ids
        .split(' ')
        .map((id) => root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))
        .map((n) => (n ? contentText(n, 1) : ''))
        .join(' '),
    );
    if (text) return text;
  }
  const aria = collapse(el.getAttribute('aria-label'));
  if (aria) return aria;
  const role = roleOf(el);
  const type = inputType(el);
  if (isFormControl(el) && el.localName !== 'button') {
    const label = labelText(el);
    if (label) return label;
    if (type === 'submit' || type === 'button' || type === 'reset') {
      const value = collapse(el.getAttribute('value'));
      if (value) return value;
      if (type === 'submit') return 'Submit';
      if (type === 'reset') return 'Reset';
    }
    if (type === 'image') {
      const alt = collapse(el.getAttribute('alt'));
      if (alt) return alt;
    }
  }
  if (NAME_FROM_CONTENT.has(role) && !(el.localName === 'input')) {
    const text = collapse(contentText(el));
    if (text) return text;
  }
  const title = collapse(el.getAttribute('title'));
  if (title) return title;
  if (el.localName === 'img') return collapse(el.getAttribute('alt'));
  return collapse(el.getAttribute('placeholder'));
}

/**
 * Visible own text (null for fields, so typed text never leaks).
 * @param {Element} el
 * @returns {string}
 */
function ownText(el) {
  if (isFormControl(el) && el.localName !== 'button') return '';
  if (el instanceof HTMLElement && el.isContentEditable) return '';
  return collapse(contentText(el));
}

// ---------------------------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------------------------

/**
 * Plain data about a field for `isPrivateField` (pattern-format 3.1).
 * @param {Element} el
 * @param {Map<Element, string>} [labels] Label texts by control, from `labelMap` (one pass over
 *   the page instead of one `.labels` walk per field).
 * @returns {FieldInfo}
 */
export function fieldInfo(el, labels) {
  const type = inputType(el) || (el.getAttribute('type') ?? '');
  if (type === 'password') wasPassword.add(el);
  return {
    tag: el.localName,
    type: wasPassword.has(el) ? 'password' : type,
    autocomplete: el.getAttribute('autocomplete') ?? '',
    name: el.getAttribute('name') ?? '',
    id: el.id ?? '',
    label: labels ? labels.get(el) ?? '' : labelText(el),
    placeholder: el.getAttribute('placeholder') ?? '',
    ariaLabel: el.getAttribute('aria-label') ?? '',
    attributes: el.getAttributeNames(),
    classes: [...el.classList],
  };
}

/**
 * @param {Element} el
 * @returns {boolean} True for a field that takes typed text.
 */
function isTextField(el) {
  if (el.localName === 'textarea') return true;
  if (el.localName === 'input') return TEXT_TYPES.has(inputType(el));
  return false;
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
function isField(el) {
  return (
    el.localName === 'input' ||
    el.localName === 'textarea' ||
    el.localName === 'select' ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

/**
 * The private kind of a field from its markup, or of its current value.
 * @param {Element} el
 * @param {Map<Element, string>} [labels]
 * @returns {RedactedKind|null}
 */
function privateKindOf(el, labels) {
  const info = fieldInfo(el, labels);
  const kind = isPrivateField(info, config.words);
  if (kind !== null) return kind;
  if (veiled().has(el) && /** @type {HTMLInputElement} */ (el).value !== '') return 'private-field';
  if (el.localName === 'input' || el.localName === 'textarea') {
    const value = /** @type {HTMLInputElement} */ (el).value;
    return classifyValue(value, { hideEmails: config.hideEmails, words: config.words, fieldName: fieldNameOf(info) });
  }
  return null;
}

/** @param {FieldInfo} info @returns {string} */
function fieldNameOf(info) {
  return `${info.name} ${info.id} ${info.label} ${info.placeholder} ${info.ariaLabel} ${info.autocomplete}`;
}

/**
 * The text of every `<label>` by the control it labels, for one document (open shadow roots
 * included), in a single pass.
 * @param {Element[]} all Every element of the document (`deepElements`).
 * @returns {Map<Element, string>}
 */
function labelMap(all) {
  /** @type {Map<Element, string[]>} */
  const parts = new Map();
  for (const el of all) {
    if (el.localName !== 'label') continue;
    const control = /** @type {HTMLLabelElement} */ (el).control;
    if (!control) continue;
    let text = '';
    for (const child of el.childNodes) {
      if (child instanceof Element && isFormControl(child)) continue;
      text += contentText(child, 1);
    }
    const list = parts.get(control) ?? [];
    list.push(text);
    parts.set(control, list);
  }
  /** @type {Map<Element, string>} */
  const out = new Map();
  for (const [control, list] of parts) out.set(control, collapse(list.join(' ')));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Deep queries (document plus open shadow roots; Shuttle's closed root is never entered)
// ---------------------------------------------------------------------------------------------

/**
 * @param {Document|ShadowRoot|Element} root
 * @param {Element[]} [out]
 * @returns {Element[]} Every element in document order, entering open shadow roots.
 */
function deepElements(root, out = []) {
  for (const el of root.querySelectorAll('*')) {
    out.push(el);
    if (el.shadowRoot) deepElements(el.shadowRoot, out);
  }
  return out;
}

/**
 * Runs a CSS path whose shadow boundaries are written as ` >>> `.
 * @param {Document} doc
 * @param {string} css
 * @returns {Element[]}
 */
function deepQuery(doc, css) {
  /** @type {(Document|ShadowRoot)[]} */
  let roots = [doc];
  const parts = css.split(' >>> ');
  /** @type {Element[]} */
  let found = [];
  for (let i = 0; i < parts.length; i += 1) {
    found = [];
    for (const root of roots) {
      try {
        found.push(...root.querySelectorAll(/** @type {string} */ (parts[i])));
      } catch {
        return [];
      }
    }
    roots = found.map((el) => el.shadowRoot).filter((r) => r !== null);
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Selector candidates (pattern-format 1.4; ranking happens later in src/lib/selectors.js)
// ---------------------------------------------------------------------------------------------

const TEST_ID_ATTRIBUTES = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];

/**
 * @param {Element} el
 * @returns {string}
 */
function cssStep(el) {
  let step = CSS.escape(el.localName);
  const classes = [...el.classList].filter(isStableClass).slice(0, 3);
  step += classes.map((c) => `.${CSS.escape(c)}`).join('');
  const parent = el.parentElement ?? el.parentNode;
  if (parent) {
    const same = [...parent.children].filter((c) => c.localName === el.localName);
    if (same.length > 1) step += `:nth-of-type(${same.indexOf(el) + 1})`;
  }
  return step;
}

/**
 * A CSS path inside the element's own root, up to five levels, until it is unique there.
 * @param {Element} el
 * @returns {string}
 */
function cssInRoot(el) {
  const root = /** @type {Document|ShadowRoot} */ (el.getRootNode());
  /** @type {string[]} */
  const parts = [cssStep(el)];
  let current = el;
  for (let level = 1; level < 5; level += 1) {
    try {
      if (root.querySelectorAll(parts.join(' > ')).length === 1) break;
    } catch {
      break;
    }
    const parent = current.parentElement;
    if (!parent) break;
    current = parent;
    parts.unshift(cssStep(current));
  }
  return parts.join(' > ');
}

/**
 * A CSS path from the document, with shadow boundaries as ` >>> `.
 * @param {Element} el
 * @returns {string}
 */
function cssPath(el) {
  /** @type {string[]} */
  const chain = [];
  /** @type {Element|null} */
  let current = el;
  for (let depth = 0; current && depth < 10; depth += 1) {
    chain.unshift(cssInRoot(current));
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : null;
  }
  return chain.join(' >>> ');
}

/**
 * Absolute, index-based XPath in the element's document.
 * @param {Element} el
 * @returns {string}
 */
function xpathOf(el) {
  /** @type {string[]} */
  const parts = [];
  /** @type {Element|null} */
  let current = el;
  while (current) {
    /** @type {Element|null} */
    const parent = current.parentElement;
    const name = current.localName;
    if (!parent) {
      parts.unshift(name);
      break;
    }
    const same = [...parent.children].filter((c) => c.localName === name);
    parts.unshift(same.length > 1 ? `${name}[${same.indexOf(current) + 1}]` : name);
    current = parent;
  }
  return `/${parts.join('/')}`;
}

/**
 * @param {Element} el
 * @param {Element[]} matched In document order.
 * @param {SelectorCandidate} cand
 * @returns {SelectorCandidate}
 */
function withMatches(el, matched, cand) {
  const out = { ...cand, matches: matched.length };
  if (matched.length > 1) {
    const nth = matched.indexOf(el);
    if (nth >= 0) out.nth = nth;
  }
  return out;
}

/**
 * @param {SelectorCandidate} cand
 * @returns {boolean} True when a value inside the candidate is private.
 */
function hasHiddenValue(cand) {
  const o = { hideEmails: config.hideEmails, words: config.words };
  return ['name', 'value', 'css', 'xpath'].some((key) => {
    const v = /** @type {Record<string, unknown>} */ (cand)[key];
    if (typeof v !== 'string') return false;
    if (v.includes(HIDDEN) || redactText(v, o).text !== v) return true;
    // Attribute values inside CSS, e.g. [data-testid="..."] or [value='...'].
    for (const m of v.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g)) {
      const inner = m[1] ?? m[2] ?? '';
      if (redactText(inner, o).text !== inner) return true;
    }
    return false;
  });
}

/**
 * Every selector candidate for an element, with how many elements each matches in the
 * element's document (open shadow roots included).
 * @param {Element} el
 * @returns {SelectorCandidate[]}
 */
export function collectCandidates(el) {
  const doc = el.ownerDocument;
  const all = deepElements(doc);
  /** @type {SelectorCandidate[]} */
  const out = [];
  const role = roleOf(el);
  const name = accessibleName(el);

  if (name && role !== 'generic' && role !== 'presentation' && role !== 'none') {
    const matched = all.filter((e) => roleOf(e) === role && accessibleName(e) === name);
    out.push(withMatches(el, matched, { kind: 'role', role, name }));
  }

  for (const attribute of TEST_ID_ATTRIBUTES) {
    const value = el.getAttribute(attribute);
    if (!value || isGeneratedToken(value)) continue;
    const css = `[${attribute}="${CSS.escape(value)}"]`;
    out.push(withMatches(el, deepQuery(doc, css), { kind: 'testid', attribute, value, css }));
    break;
  }

  if (isFormControl(el) && el.localName !== 'button') {
    const label = labelText(el);
    if (label && hideText(label) === label) {
      const labels = labelMap(all);
      const matched = all.filter((e) => isFormControl(e) && labels.get(e) === label);
      out.push(withMatches(el, matched, { kind: 'label', value: label }));
    }
  }

  if (el.id && !isGeneratedToken(el.id)) {
    const css = `#${CSS.escape(el.id)}`;
    const root = /** @type {Document|ShadowRoot} */ (el.getRootNode());
    out.push(withMatches(el, [...root.querySelectorAll(css)], { kind: 'id', css }));
  }

  const text = ownText(el);
  // A text with a private part is dropped, never shipped with the part cut out.
  if (text && text.length <= MAX_TEXT && hideText(text) === text) {
    const matched = all.filter((e) => {
      if (!(e.textContent ?? '').includes(text.slice(0, 20))) return false;
      if (ownText(e) !== text) return false;
      // Innermost only: no child element with the same text.
      return ![...e.children].some((c) => ownText(c) === text);
    });
    out.push(withMatches(el, matched, { kind: 'text', value: text, exact: true }));
  }

  const css = cssPath(el);
  out.push(withMatches(el, deepQuery(doc, css), { kind: 'css', css }));

  if (!(el.getRootNode() instanceof ShadowRoot)) {
    out.push({ kind: 'xpath', xpath: xpathOf(el), matches: 1 });
  }

  return out.filter((c) => !hasHiddenValue(c)).slice(0, MAX_CANDIDATES);
}

/**
 * @param {DOMRect|Rect} r
 * @param {number} [dx]
 * @param {number} [dy]
 * @returns {Rect} Whole CSS px.
 */
function toRect(r, dx = 0, dy = 0) {
  return {
    x: Math.round(r.x + dx),
    y: Math.round(r.y + dy),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

/**
 * What the step is about (pattern-format 1.3). `bbox` is in the element's own frame; the
 * caller moves it to top-frame coordinates.
 * @param {Element} el
 * @returns {TargetInfo}
 */
export function describeTarget(el) {
  const name = accessibleName(el);
  const text = cap(hideText(ownText(el)), MAX_TEXT);
  const label = isFormControl(el) ? hideText(labelText(el)) : '';
  const placeholder = hideText(collapse(el.getAttribute('placeholder')));
  const type = inputType(el);
  return {
    role: roleOf(el),
    name,
    tag: el.localName,
    text: text && text !== name ? text : null,
    label: label || null,
    placeholder: placeholder || null,
    inputType: type || null,
    bbox: toRect(el.getBoundingClientRect()),
    inShadowDom: el.getRootNode() instanceof ShadowRoot,
    candidates: collectCandidates(el),
  };
}

/**
 * The rectangles of all private fields visible in the viewport of this document (same-origin
 * frames included), in this document's viewport coordinates.
 * @param {Document} doc
 * @param {number} [dx]
 * @param {number} [dy]
 * @param {number} [depth]
 * @returns {Rect[]}
 */
export function privateRects(doc, dx = 0, dy = 0, depth = 0) {
  return scanPrivate(doc, dx, dy, depth, performance.now() + RECTS_BUDGET_MS).rects;
}

/**
 * What the blur of a picture depends on. A picture is safe to keep only when this is the same before
 * and after it was taken (pattern-format 3.4).
 * @typedef {{ rects: Rect[], viewport: StepEvent['viewport'], view: string, changes: number }} TopState
 */

/** Elements that can be private or hold something private. */
const FIELDS = 'input, textarea, select, iframe, frame, [contenteditable]';
/** A change this recent may not be on the screen yet. */
const SETTLE_MS = 100;
/** How long `settle` waits for a page that keeps changing. */
const SETTLE_MAX_MS = 300;
/** Changes seen so far: a field or frame added or removed, or a private one (or a frame) moved. */
let changes = 0;
/** When the page last scrolled, changed its address, or `changes` went up (`performance.now()`). */
let changedAt = -Infinity;
/** How long the private fields are looked at in every frame after a blur was worked out, or after a restyle. */
const WATCH_MS = 3000;
/**
 * The private fields and frames of the page (shown or not) and where they were when last looked at.
 * null: not known (no complete scan yet), then every restyle around any field counts.
 * @type {{ els: Element[], at: string }|null}
 */
let guarded = null;
let watchUntil = -Infinity;
let watching = false;
let viewToken = '';
let viewCount = 0;
let viewHref = '';

/**
 * @returns {string} The page on screen: this document and how many times its address changed. The
 *   address itself (it may hold secrets) is not in it.
 */
export function viewId() {
  if (viewToken === '') {
    viewToken = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    viewHref = location.href;
  } else if (location.href !== viewHref) {
    viewHref = location.href;
    viewCount += 1;
    changedAt = performance.now();
  }
  return `${viewToken}:${viewCount}`;
}

function changed() {
  changes += 1;
  changedAt = performance.now();
}

/**
 * Where private fields and frames are on the screen, as `scanPrivate` would say (a frame also: where
 * its content starts).
 * @param {Element[]} els
 * @returns {string}
 */
function placesOf(els) {
  let out = '';
  for (const el of els) {
    const view = el.ownerDocument.defaultView;
    const r = el.getBoundingClientRect();
    if (!view || r.width <= 0 || r.height <= 0 || r.right <= 0 || r.bottom <= 0 || r.left >= view.innerWidth || r.top >= view.innerHeight) {
      out += '-;';
      continue;
    }
    const { x, y, width, height } = toRect(r);
    out += `${x},${y},${width},${height}`;
    if (el.localName === 'iframe' || el.localName === 'frame') {
      const box = contentBox(/** @type {HTMLIFrameElement} */ (el));
      // Only for a same-origin frame: another one is blurred as a whole anyway.
      const turned = /** @type {HTMLIFrameElement} */ (el).contentDocument !== null && !isUpright(el);
      out += `,${Math.round(box.x)},${Math.round(box.y)}${turned ? ',turned' : ''}`;
    }
    out += ';';
  }
  return out;
}

/** Looks where the private fields are now; a move counts as a change. */
function lookAgain() {
  if (!guarded) return;
  const at = placesOf(guarded.els);
  if (at === guarded.at) return;
  guarded.at = at;
  changed();
}

/**
 * Looks at the private fields in every frame for a while: a transition or an animation moves them
 * without any change of the page, and what moves them may be outside of them.
 */
function watch() {
  if (!guarded || guarded.els.length === 0) return;
  watchUntil = performance.now() + WATCH_MS;
  if (watching) return;
  watching = true;
  const next = () => {
    watching = active !== null && performance.now() < watchUntil;
    if (!watching) return;
    lookAgain();
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

/**
 * @param {Node} outer
 * @param {Element} el
 * @returns {boolean} True when `el` is `outer` or inside it, also through open shadow roots and
 *   same-origin frames.
 */
function holds(outer, el) {
  /** @type {Element|null} */
  let at = el;
  while (at) {
    if (outer.contains(at)) return true;
    const root = at.getRootNode();
    at = root instanceof ShadowRoot ? root.host : (root.ownerDocument ?? /** @type {Document} */ (root)).defaultView?.frameElement ?? null;
  }
  return false;
}

/**
 * A field or frame that comes or goes always counts. A restyle counts only when it is of an element
 * that is, or holds, a private field or a frame, and only when it moved one (shown and hidden count
 * as moved). That is as safe as counting every restyle: this runs after the script that made the
 * change and before the page is painted, so every painted state it leads to was looked at here, and
 * what a restyle sets going later (a transition) is looked at in every frame by `watch`. When nobody
 * was watching (WATCH_MS went by), or the private fields are not known, it counts as before.
 * @param {MutationRecord[]} records
 */
function onMutations(records) {
  /** Restyled elements, each once. @type {Set<Element>} */
  const restyled = new Set();
  for (const r of records) {
    if (r.type === 'attributes') {
      const el = r.target;
      if (!(el instanceof Element)) continue;
      if (r.attributeName === 'type') {
        if (r.oldValue?.toLowerCase() === 'password') wasPassword.add(el);
        if (el.matches(FIELDS)) changed();
      } else if (!guarded) {
        if (el.matches(FIELDS) || el.querySelector(FIELDS) !== null) changed();
      } else {
        restyled.add(el);
      }
      continue;
    }
    for (const n of [...r.addedNodes, ...r.removedNodes]) {
      if (!(n instanceof Element) || !(n.matches(FIELDS) || n.querySelector(FIELDS) !== null)) continue;
      changed();
      if (guarded && n.isConnected) guard(n);
    }
  }
  const els = guarded?.els ?? [];
  if (![...restyled].some((el) => els.some((g) => holds(el, g)))) return;
  if (!watching) changes += 1;
  lookAgain();
  watch();
}

/** Adds the private fields and frames of an element that was just added. @param {Element} added */
function guard(added) {
  if (!guarded) return;
  const known = new Set(guarded.els);
  for (const el of [added, ...deepElements(added)]) {
    const isFrame = el.localName === 'iframe' || el.localName === 'frame';
    if (isFrame || (isField(el) && privateKindOf(el) !== null)) known.add(el);
  }
  guarded.els = [...known].filter((el) => el.isConnected);
  guarded.at = placesOf(guarded.els);
}

/**
 * Zoomed in with a pinch: the capture shows a part of the window enlarged, while every rectangle is
 * of the whole window. (The browser's own zoom, Ctrl and +, changes the window's size in CSS px.)
 */
function isPinched() {
  const v = window.visualViewport;
  return v !== null && (Math.abs(v.scale - 1) > 0.001 || Math.abs(v.offsetLeft) > 0.5 || Math.abs(v.offsetTop) > 0.5);
}

/** @param {Event} e */
function onScroll(e) {
  // A part of the page that scrolls by itself matters only when it moves a private field.
  if (e.target instanceof Element && guarded) {
    const el = e.target;
    if (guarded.els.some((g) => holds(el, g))) lookAgain();
    return;
  }
  changedAt = performance.now();
}

/** @returns {boolean} True when nothing that matters to the blur changed in the last 100 ms. */
const isSettled = () => performance.now() - changedAt >= SETTLE_MS;

/**
 * `topRects` for a picture taken after the answer: waits (at most 300 ms) until the page has not
 * changed for a moment, works the blur out, and answers once that state is painted.
 * @returns {Promise<ReturnType<typeof topRects>>}
 */
export async function settledTopRects() {
  const frame = () => new Promise((resolve) => {
    requestAnimationFrame(resolve);
    setTimeout(resolve, SETTLE_MS); // A tab that is not shown has no frames.
  });
  const end = performance.now() + SETTLE_MAX_MS;
  while (!isSettled() && performance.now() < end) await frame();
  const r = topRects();
  await frame();
  await frame();
  return r;
}

/**
 * The private-field rectangles of the top page, worked out now: this document, every same-origin
 * frame inside it, and every frame of another origin as one whole rectangle. `complete` is false
 * when the page was too big to finish within the time budget, or is zoomed in with a pinch (the step
 * then gets no picture).
 * @param {number} [budgetMs]
 * @returns {TopState & { complete: boolean, visible: boolean }}
 */
export function topRects(budgetMs = RECTS_BUDGET_MS) {
  onMutations(typeWatch?.takeRecords() ?? []);
  const view = viewId();
  const r = scanPrivate(document, 0, 0, 0, performance.now() + budgetMs);
  // Not after Stop: an answer still on its way must not keep the page's elements.
  guarded = active !== null && r.complete ? { els: r.els, at: placesOf(r.els) } : null;
  watch();
  return { rects: r.rects, complete: r.complete && !isPinched(), visible: document.visibilityState === 'visible', viewport: ownViewport(), view, changes };
}

/**
 * @param {Document} doc
 * @param {number} dx
 * @param {number} dy
 * @param {number} depth
 * @param {number} deadline `performance.now()` value to stop at.
 * @returns {{ rects: Rect[], els: Element[], complete: boolean }} `els`: every private field and
 *   frame, shown or not.
 */
function scanPrivate(doc, dx, dy, depth, deadline) {
  /** @type {Rect[]} */
  const out = [];
  /** @type {Element[]} */
  const els = [];
  let complete = true;
  const view = doc.defaultView;
  const width = view?.innerWidth ?? 0;
  const height = view?.innerHeight ?? 0;
  const all = deepElements(doc);
  const labels = labelMap(all);
  let n = 0;
  for (const el of all) {
    if (out.length > MAX_RECTS) break;
    n += 1;
    if ((n & 255) === 0 && performance.now() > deadline) {
      complete = false;
      break;
    }
    // Elements without attributes cannot be marked private (fast path for big pages).
    const field = isField(el);
    const marked = /** @type {RedactedKind|null} */ (
      field ? privateKindOf(el, labels) : el.attributes.length === 0 ? null : isPrivateField(fieldInfo(el, labels), config.words)
    );
    if (marked !== null) {
      els.push(el);
      const r = el.getBoundingClientRect();
      const visible =
        r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height;
      if (visible) out.push(toRect(r, dx, dy));
    }
    if (el.localName === 'iframe' || el.localName === 'frame') {
      els.push(el);
      /** @type {Document|null} */
      let inner = null;
      try {
        // Nested deeper than this: not looked into, so covered as a whole.
        inner = depth < 5 ? /** @type {HTMLIFrameElement} */ (el).contentDocument : null;
      } catch {
        inner = null;
      }
      if (inner && isUpright(el)) {
        const box = contentBox(/** @type {HTMLIFrameElement} */ (el));
        const r = scanPrivate(inner, dx + box.x, dy + box.y, depth + 1, deadline);
        out.push(...r.rects);
        els.push(...r.els);
        if (!r.complete) complete = false;
      } else {
        // A frame of another site: its fields cannot be seen from here, so the whole frame is
        // treated as private in this screenshot (never leak what might be in it). The same for a
        // frame that is scaled or turned: where its fields are on the screen is not known.
        const r = el.getBoundingClientRect();
        const visible = r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height;
        if (visible) out.push(toRect(r, dx, dy));
      }
    }
  }
  // More private fields than a picture can have blurred: not complete.
  return { rects: out.slice(0, MAX_RECTS), els, complete: complete && out.length <= MAX_RECTS };
}

/**
 * @param {Element} frame
 * @returns {boolean} True when a frame's content is on the screen as it is in the frame, only moved:
 *   neither the frame nor anything around it is scaled, turned, mirrored or zoomed.
 */
function isUpright(frame) {
  const box = frame.getBoundingClientRect();
  const { offsetWidth, offsetHeight } = /** @type {HTMLElement} */ (frame);
  if (Math.abs(box.width - offsetWidth) > 1 || Math.abs(box.height - offsetHeight) > 1) return false;
  // Half a turn, a mirror image or a square on its side has the same size.
  /** @type {Element|null} */
  let el = frame;
  while (el) {
    const s = getComputedStyle(el);
    if ((s.rotate || 'none') !== 'none' || (s.scale || 'none') !== 'none' || (s.offsetPath || 'none') !== 'none') return false;
    if (Number(s.getPropertyValue('zoom') || 1) !== 1) return false;
    if (s.transform !== 'none') {
      const m = new DOMMatrixReadOnly(s.transform);
      if (!m.is2D || m.a !== 1 || m.b !== 0 || m.c !== 0 || m.d !== 1) return false;
    }
    const root = el.getRootNode();
    el = el.assignedSlot ?? el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return true;
}

/**
 * The position of a frame's content in its parent's viewport.
 * @param {HTMLIFrameElement} frame
 * @returns {{ x: number, y: number }}
 */
function contentBox(frame) {
  const r = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  return {
    x: r.left + frame.clientLeft + parseFloat(style.paddingLeft || '0'),
    y: r.top + frame.clientTop + parseFloat(style.paddingTop || '0'),
  };
}

// ---------------------------------------------------------------------------------------------
// Frames: where this frame sits in the top page (asked from the parent's steps script)
// ---------------------------------------------------------------------------------------------

/** @returns {StepEvent['viewport']} */
function ownViewport() {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  };
}

let frameRequestId = 0;

/** @param {unknown} v @param {number} lo @param {number} hi @returns {v is number} */
const finiteIn = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/**
 * A parent's `frame-info` answer, checked strictly: it comes through the page (which can forge
 * it), so it only ever places this frame's own rectangles and ring; the blur of the picture is
 * worked out again by the top frame at capture time and never shrinks because of this answer.
 * @param {any} d
 * @returns {boolean}
 */
function isFrameReply(d) {
  const vp = d.viewport;
  const vpOk =
    vp && typeof vp === 'object' && finiteIn(vp.width, 1, 20000) && finiteIn(vp.height, 1, 20000) &&
    finiteIn(vp.devicePixelRatio, 0.1, 10);
  if (!vpOk) return false;
  if (!finiteIn(d.x, -vp.width, vp.width) || !finiteIn(d.y, -vp.height, vp.height)) return false;
  const hopOk = (/** @type {any} */ h) =>
    h && typeof h === 'object' && typeof h.url === 'string' && h.url.length <= 8192 && Array.isArray(h.selectors) && h.selectors.length <= MAX_CANDIDATES;
  return Array.isArray(d.path) && d.path.length <= 15 && d.path.every(hopOk) && Array.isArray(d.selectors);
}

/**
 * Asks the parent frame's steps script for this frame's offset and path. The top frame answers
 * at once.
 * @returns {Promise<FrameInfo>}
 */
function frameInfo() {
  if (window.top === window) {
    return Promise.resolve({ x: 0, y: 0, path: [], viewport: ownViewport() });
  }
  const id = `${crypto.randomUUID()}-${(frameRequestId += 1)}`;
  const own = { url: cleanUrl(location.href), selectors: [] };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onReply, true);
      resolve({ x: 0, y: 0, path: [own], viewport: ownViewport() });
    }, FRAME_REPLY_MS);
    /** @param {MessageEvent} e */
    function onReply(e) {
      const d = e.data;
      if (e.source !== window.parent || !d || d[MSG_KEY] !== 1 || d.kind !== 'frame-info') return;
      if (d.id !== id) return;
      clearTimeout(timer);
      window.removeEventListener('message', onReply, true);
      if (!isFrameReply(d)) {
        resolve({ x: 0, y: 0, path: [own], viewport: ownViewport() });
        return;
      }
      const selectors = d.selectors.slice(0, MAX_CANDIDATES);
      resolve({
        x: d.x,
        y: d.y,
        path: [...d.path.slice(0, 15).map((/** @type {FrameHop} */ h) => ({ url: cleanUrl(h.url), selectors: h.selectors })), { url: own.url, selectors }],
        viewport: { width: d.viewport.width, height: d.viewport.height, devicePixelRatio: d.viewport.devicePixelRatio },
      });
    }
    window.addEventListener('message', onReply, true);
    window.parent.postMessage({ [MSG_KEY]: 1, kind: 'frame-info?', id }, '*');
  });
}

/**
 * Answers a child frame's question (see frameInfo).
 * @param {MessageEvent} e
 */
function onChildAsks(e) {
  const d = e.data;
  if (!d || d[MSG_KEY] !== 1 || d.kind !== 'frame-info?' || typeof d.id !== 'string') return;
  if (!e.source) return;
  const frame = deepElements(document).find(
    (el) =>
      (el.localName === 'iframe' || el.localName === 'frame') &&
      /** @type {HTMLIFrameElement} */ (el).contentWindow === e.source,
  );
  if (!frame) return;
  const box = contentBox(/** @type {HTMLIFrameElement} */ (frame));
  const selectors = collectCandidates(frame);
  const source = /** @type {Window} */ (e.source);
  void frameInfo().then((mine) => {
    source.postMessage(
      {
        [MSG_KEY]: 1,
        kind: 'frame-info',
        id: d.id,
        x: mine.x + box.x,
        y: mine.y + box.y,
        path: mine.path,
        selectors,
        viewport: mine.viewport,
      },
      '*',
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------------------------

/** @type {CaptureOptions|null} */
let active = null;
/** @type {{ el: Element, pointerId: number, x: number, y: number, target: TargetInfo, rects: Rect[], frame: Promise<FrameInfo>, view: string }|null} */
let pending = null;
/** @type {Element|null} */
let pendingEnter = null;
let navigatedInDocument = false;
let lastNavigateUrl = '';
/** @type {ReturnType<typeof setTimeout>|null} */
let navigateTimer = null;
const watchedRoots = new WeakSet();

const INTERACTIVE =
  'button, a[href], input, select, textarea, summary, label, [role], [onclick], [contenteditable]';

/**
 * @param {Event} e
 * @returns {Element|null} The closest interactive element of the event, crossing open shadow
 *   roots, or null when the click was not on anything that acts on clicks.
 */
function eventTarget(e) {
  const path = /** @type {Element[]} */ (e.composedPath().filter((n) => n instanceof Element));
  const hit = path.find((el) => el.matches(INTERACTIVE) && roleOf(el) !== 'presentation');
  if (hit) return hit;
  // Elements made clickable by script often only show a pointer cursor.
  const first = path[0];
  if (!first || first === document.documentElement || first === document.body) return null;
  let pointer = null;
  for (const el of path.slice(0, 6)) {
    if (el === document.body) break;
    if (getComputedStyle(el).cursor === 'pointer') pointer = el;
    else if (pointer) break;
  }
  return pointer;
}

/**
 * Clicks that another step already covers: typing in a field, choosing in a list, ticking a box.
 * @param {Element} el
 * @returns {boolean}
 */
function coveredByChange(el) {
  if (el.localName === 'label') {
    const control = /** @type {HTMLLabelElement} */ (el).control;
    return control ? coveredByChange(control) : false;
  }
  if (isTextField(el) || el.localName === 'select') return true;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  const t = inputType(el);
  return t === 'checkbox' || t === 'radio';
}

/**
 * @param {Event} e
 * @returns {boolean}
 */
function fromOwnUi(e) {
  const isOwn = active?.isOwnUi;
  if (!isOwn) return false;
  return e.composedPath().some((n) => isOwn(n));
}

/** @param {{ url: string, title: string }} [seen] The raw address and title. @returns {StepEvent['page']} */
function pageInfo(seen = { url: location.href, title: document.title }) {
  return { url: cleanUrl(seen.url), title: hideText(collapse(seen.title)).slice(0, 2000) };
}

/**
 * Builds and sends one step.
 * @param {{ action: StepEvent['action'], target: TargetInfo|null, rects: Rect[], value?: string|null, key?: string|null, redactedKind?: RedactedKind|null, frame?: Promise<FrameInfo>, typed?: { from: number, to: number, page: StepEvent['page'] }, view?: string, ownPage?: boolean }} s
 * @returns {Promise<void>}
 */
async function emit(s) {
  const run = active;
  if (!run) return;
  const page = s.typed?.page ?? pageInfo();
  const view = s.view ?? viewId();
  const ownPage = s.ownPage === true || performance.now() - askedAt < ASKED_MS;
  const where = await (s.frame ?? frameInfo());
  /** @type {StepEvent} */
  const event = {
    action: s.action,
    atMs: s.typed?.from ?? Date.now(),
    ...(s.typed ? { doneAtMs: s.typed.to } : {}),
    page,
    frame: where.path.length > 0 ? where.path : null,
    target: s.target
      ? { ...s.target, bbox: toRect(s.target.bbox, where.x, where.y) }
      : null,
    value: s.value ?? null,
    key: s.key ?? null,
    redactedKind: s.redactedKind ?? null,
    privateRects: s.rects.map((r) => toRect(r, where.x, where.y)),
    viewport: where.viewport,
  };
  try {
    if (run.beforeShot) await run.beforeShot();
    await run.send(event, { view, ownPage });
  } catch {
    // The service worker may be restarting; the step is lost, never retried with stale data.
  } finally {
    run.afterShot?.();
  }
}

/** @param {PointerEvent} e */
function onPointerDown(e) {
  pending = null;
  if (!active || !e.isTrusted || e.button !== 0 || fromOwnUi(e)) return;
  const el = eventTarget(e);
  if (!el || coveredByChange(el)) return;
  const top = window.top === window ? topRects() : null;
  pending = {
    el,
    pointerId: e.pointerId,
    x: e.screenX,
    y: e.screenY,
    target: describeTarget(el),
    rects: top ? top.rects : privateRects(document),
    frame: frameInfo(),
    view: viewId(),
  };
  // A link or a submit button opens the next page right after `pointerup`: the picture of this
  // click (and of a field's typing it ends) is taken now (pattern-format 3.4).
  if (top && opensPage(el)) takePreShot(top);
}

/**
 * @param {Element} el
 * @returns {boolean} True for a link, or a button that submits a form.
 */
function opensPage(el) {
  if (el.closest('a[href], area[href]')) return true;
  const control = el.closest('button, input');
  if (control instanceof HTMLButtonElement) return control.type === 'submit' && control.form !== null;
  return control instanceof HTMLInputElement && (control.type === 'submit' || control.type === 'image') && control.form !== null;
}

/** @param {PointerEvent} e */
function onPointerMove(e) {
  if (!pending || e.pointerId !== pending.pointerId) return;
  if (Math.hypot(e.screenX - pending.x, e.screenY - pending.y) > DRAG_PX) pending = null;
}

/** @param {PointerEvent} e */
function onPointerUp(e) {
  if (!pending || e.pointerId !== pending.pointerId || !e.isTrusted) return;
  const p = pending;
  pending = null;
  if (Math.hypot(e.screenX - p.x, e.screenY - p.y) > DRAG_PX) return;
  void emit({ action: 'click', target: p.target, rects: p.rects, frame: p.frame, view: p.view });
}

function onPointerCancel() {
  pending = null;
}

/** @param {MouseEvent} e */
function onClick(e) {
  if (!active || !e.isTrusted || e.detail !== 0 || fromOwnUi(e)) return;
  // A click from the keyboard (Enter or Space on a button, or the form's Enter submit).
  const el = eventTarget(e);
  if (!el || coveredByChange(el)) return;
  pendingEnter = null;
  void emit({ action: 'click', target: describeTarget(el), rects: privateRects(document) });
}

/** When a picture was last asked for before a step, and for how long that counts. */
let askedAt = -Infinity;
const ASKED_MS = 1000;

/** @param {TopState} r @returns {TopState} */
const stateOf = ({ rects, viewport, view, changes: n }) => ({ rects, viewport, view, changes: n });

/**
 * Asks for a picture before a click or key opens another page (top frame only). Not when the page
 * changed a moment ago: the screen may still show what was there before.
 * @param {ReturnType<typeof topRects>} [now]
 */
function takePreShot(now) {
  if (window.top !== window || !active?.preShot) return;
  const top = now ?? topRects();
  askedAt = performance.now();
  if (top.complete && top.visible && isSettled()) active.preShot(stateOf(top));
}

function onPageHide() {
  if (window.top !== window || !active?.left || performance.now() - askedAt >= ASKED_MS) return;
  const top = topRects();
  if (top.complete) active.left(stateOf(top));
}

/** @param {KeyboardEvent} e */
function onKeyDown(e) {
  if (!active || !e.isTrusted || e.isComposing || fromOwnUi(e)) return;
  const first = e.composedPath()[0];
  const el = first instanceof Element ? first : null;
  // Enter on a link or a submit button, or Space on the button, opens the next page like a click
  // of the mouse: the picture is taken now (the step itself comes with the `click`).
  if (el && !e.repeat && (e.key === 'Enter' || (e.key === ' ' && !el.closest('a[href], area[href]'))) && opensPage(el)) takePreShot();
  if (e.key !== 'Enter' && e.key !== 'Escape') return;
  const field = el && isField(el) ? el : null;
  if (e.key === 'Enter') {
    if (!field || !isTextField(field)) return;
    // Enter in a form's field submits it.
    if (field instanceof HTMLInputElement && field.form !== null) takePreShot();
    pendingEnter = field;
    // Read now: the page may open another view before the timer runs, and only a picture of the
    // page the key was pressed on will do.
    const view = viewId();
    setTimeout(() => {
      if (pendingEnter !== field) return;
      pendingEnter = null;
      void emit({
        action: 'press',
        key: 'Enter',
        target: describeTarget(field),
        rects: privateRects(document),
        view,
        ownPage: true,
      });
    }, 0);
    return;
  }
  void emit({
    action: 'press',
    key: 'Escape',
    target: field ? describeTarget(field) : null,
    rects: privateRects(document),
  });
}

/**
 * The first and last input (typing, a paste, autofill) in a text field whose `change` is still to
 * come: `change` fires when the field is left, which can be much later. The page and the text are
 * those of the last input: what shows up later belongs to a later moment, which may be cut.
 * `view`: a page that opens another view at Enter takes the field away, and `change` comes only then.
 * `past`: its texts of the last seconds.
 * @type {WeakMap<Element, { past: { to: number, value: string }[], from: number, to: number, url: string, title: string, value: string, view: string }>}
 */
let typing = new WeakMap();
/** The text of a field when it was entered, or at its last `change`. @type {WeakMap<Element, string>} */
let textBefore = new WeakMap();

/** @param {Element|null|undefined} el */
function noteText(el) {
  if (el && isTextField(el)) textBefore.set(el, /** @type {HTMLInputElement} */ (el).value);
}

/** @returns {Element|null} The focused element, inside open shadow roots too. */
function focused() {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/**
 * Text fields whose text must not be stored or shown in a picture: part of it was typed during a
 * pause, or was only half typed at Stop. Shared by the frames of the top page's site (their
 * isolated worlds reach each other), because the top frame works out the blur for all of them.
 * @returns {WeakSet<Element>}
 */
function veiled() {
  try {
    if (window.top?.document) return (/** @type {any} */ (window.top).shuttleVeiled ??= new WeakSet());
  } catch {
    // The top page is of another site: it blurs this frame as a whole.
  }
  return (/** @type {any} */ (globalThis).shuttleVeiled ??= new WeakSet());
}

/**
 * When the text now in a field was typed, across `change` and leaving it; `gone`: when the text it
 * replaced was typed (undo brings that back). Kept until Stop.
 * @type {Map<Element, { at: number[], gone: number[] }>}
 */
const typedAt = new Map();
/** The pauses of this recording (epoch ms). @type {{ from: number, to: number }[]} */
let pauses = [];
/** The field whose whole text the coming `input` replaces. @type {Element|null} */
let replacing = null;

/** @param {Element} el @returns {boolean} True when part of its text was typed during a pause. */
const typedInPause = (el) => (typedAt.get(el)?.at ?? []).some((t) => pauses.some((p) => t >= p.from && t <= p.to));

/** @param {Element} el */
function veilPaused(el) {
  if (typedInPause(el)) veiled().add(el);
  else veiled().delete(el);
}

/**
 * A pause is over (before any step is taken again): what was typed during it stays private.
 * @param {{ from: number, to: number }} pause Epoch ms.
 */
export function endPause(pause) {
  pauses.push(pause);
  for (const el of typedAt.keys()) veilPaused(el);
}

/**
 * Capture starts in a document that was open during a pause: its text may have been typed in it,
 * unseen, so all of it counts as that (an empty field: what undo may bring back). After Back, Forward
 * or a reload the browser may have put back what was typed in an earlier document, so there any pause
 * counts.
 */
function notePausedText() {
  const loadedAt = Math.min(performance.timeOrigin, Date.now() - performance.now());
  const type = /** @type {PerformanceNavigationTiming|undefined} */ (performance.getEntriesByType('navigation')[0])?.type;
  const restored = type === 'back_forward' || type === 'reload';
  const at = pauses.find((p) => restored || p.to >= loadedAt)?.to;
  if (at === undefined) return;
  for (const el of deepElements(document)) {
    if (!isTextField(el)) continue;
    typedAt.set(el, /** @type {HTMLInputElement} */ (el).value === '' ? { at: [], gone: [at] } : { at: [at], gone: [] });
    veilPaused(el);
  }
}

/** @param {InputEvent} e */
function onBeforeInput(e) {
  const el = e.composedPath()[0];
  replacing = null;
  if (!active || !e.isTrusted || !(el instanceof Element) || !isTextField(el)) return;
  const { value, selectionStart, selectionEnd } = /** @type {HTMLInputElement} */ (el);
  if (value === '' || (!e.isComposing && selectionStart === 0 && selectionEnd === value.length)) replacing = el;
}

/** How long the texts of a field are kept, to know the one at Stop. */
const PAST_MS = 3000;

/** @param {Event} e */
function onInput(e) {
  const el = e.composedPath()[0];
  if (!active || !e.isTrusted || !(el instanceof Element) || !isTextField(el)) return;
  const now = Date.now();
  const value = /** @type {HTMLInputElement} */ (el).value;
  let { at, gone } = typedAt.get(el) ?? { at: [], gone: [] };
  if (/^history/.test(/** @type {InputEvent} */ (e).inputType ?? '')) at = [...gone, ...at];
  else if (replacing === el) [at, gone] = [[], [...gone, ...at]];
  replacing = null;
  at.push(now);
  typedAt.set(el, { at, gone });
  veilPaused(el);
  const last = typing.get(el);
  const past = [...(last?.past ?? []), { to: now, value }];
  while (past[1] && past[1].to < now - PAST_MS) past.shift();
  typing.set(el, { past, from: last?.from ?? now, to: now, url: location.href, title: document.title, value, view: viewId() });
}

/**
 * Stop, with the field still focused: its typing becomes the step that leaving it would have made.
 * @param {number} stoppedAt Epoch ms: what was typed later is not in it.
 * @returns {Promise<void>|null} Settles when the step was handled; null when there is none.
 */
export function flushTyping(stoppedAt) {
  const el = focused();
  const last = el && typing.get(el);
  if (!active || !el || !last) return null;
  const late = last.to > stoppedAt;
  const value = late ? last.past.findLast((p) => p.to <= stoppedAt)?.value : /** @type {HTMLInputElement} */ (el).value;
  if (value === undefined || value === textBefore.get(el)) return null;
  // The field shows more than the step may say: blurred in its picture.
  if (late || hideUnfinished(value) !== value) veiled().add(el);
  return emitTyped(el, privateRects(document), value, hideUnfinished);
}

/**
 * A text cut off by Stop may end in half an email address or number, which no other rule knows.
 * @param {string} value
 * @returns {string}
 */
export function hideUnfinished(value) {
  const out = value.replace(/\d(?:[\s-]*\d){5,}[\s-]*$/, HIDDEN);
  return config.hideEmails ? out.replace(/\S*@\S*\s*$/, HIDDEN) : out;
}

/**
 * A field left without a `change` (its text is what it was): what was typed there is no step.
 * @param {FocusEvent} e
 */
function onFocusOut(e) {
  const el = e.composedPath()[0];
  // Still the active element when only the window lost the focus.
  if (el instanceof Element && /** @type {Document|ShadowRoot} */ (el.getRootNode()).activeElement !== el) typing.delete(el);
}

/** @param {Event} e */
function onChange(e) {
  if (!active || !e.isTrusted) return;
  const first = e.composedPath()[0];
  if (!(first instanceof Element)) return;
  const el = first;
  const rects = privateRects(document);
  if (el.localName === 'select') {
    const s = /** @type {HTMLSelectElement} */ (el);
    const text = [...s.selectedOptions].map((o) => collapse(o.textContent)).join(', ');
    const field = privateKindOf(el);
    const r = field ? { value: null, kind: field } : redactTyped(text, { ...config, fieldName: fieldNameOf(fieldInfo(el)) });
    void emit({
      action: 'select',
      target: describeTarget(el),
      rects,
      value: r.value,
      redactedKind: r.kind,
    });
    return;
  }
  const t = inputType(el);
  if (t === 'checkbox' || t === 'radio') {
    const checked = /** @type {HTMLInputElement} */ (el).checked;
    if (t === 'radio' && !checked) return;
    void emit({ action: checked ? 'check' : 'uncheck', target: describeTarget(el), rects });
    return;
  }
  if (isTextField(el)) void emitTyped(el, rects, /** @type {HTMLInputElement} */ (el).value);
}

/**
 * The `type` step of a text field. Text that was in part typed during a pause is hidden.
 * @param {Element} el
 * @param {Rect[]} rects
 * @param {string} value
 * @param {(value: string) => string} [hideMore] Applied to what the rules leave.
 * @returns {Promise<void>}
 */
function emitTyped(el, rects, value, hideMore = (v) => v) {
  noteText(el);
  const paused = value !== '' && typedInPause(el);
  const field = isPrivateField(fieldInfo(el), config.words) ?? (paused ? 'private-field' : null);
  // Secrets inside a longer value are hidden word by word; at most 80 characters are kept.
  const r = field ? { value: null, kind: field } : redactTyped(value, { ...config, fieldName: fieldNameOf(fieldInfo(el)) });
  if (r.value !== null) r.value = hideMore(r.value);
  if (r.value === HIDDEN && value !== HIDDEN) Object.assign(r, { value: null, kind: 'private-field' });
  const last = typing.get(el);
  typing.delete(el);
  // A text the page itself changed since (or that came without an input) is the text of now.
  const same = last !== undefined && last.value === value && !paused;
  const typed = { from: last?.from ?? Date.now(), to: same ? last.to : Date.now(), page: same ? pageInfo(last) : pageInfo() };
  return emit({
    action: 'type',
    typed,
    // Enter opens another view, or did: only a picture of the view that was typed in will do.
    ...(pendingEnter === el || (last && last.view !== viewId()) ? { view: last?.view ?? viewId(), ownPage: true } : {}),
    target: describeTarget(el),
    rects,
    value: r.value,
    redactedKind: r.kind,
  });
}

/**
 * `change` does not cross shadow boundaries, so the root of a focused field gets its own
 * listener.
 * @param {FocusEvent} e
 */
function onFocusIn(e) {
  const first = e.composedPath()[0];
  if (!(first instanceof Element)) return;
  if (inputType(first) === 'password') wasPassword.add(first);
  noteText(first);
  const root = first.getRootNode();
  if (root instanceof ShadowRoot && !watchedRoots.has(root)) {
    watchedRoots.add(root);
    root.addEventListener('change', onChange, true);
  }
}

/** Sends a `navigate` step for this page once it settled (top frame only). */
function scheduleNavigate() {
  if (window.top !== window) return;
  if (navigateTimer !== null) clearTimeout(navigateTimer);
  navigateTimer = setTimeout(() => {
    navigateTimer = null;
    if (!active) return;
    // A page in a background tab can navigate on its own; its step waits until the tab is seen
    // again, so its picture is never of whatever tab is in front.
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', onVisibleForNavigate);
      return;
    }
    const url = cleanUrl(location.href);
    if (url.split('#')[0] === lastNavigateUrl.split('#')[0]) return;
    lastNavigateUrl = url;
    void emit({ action: 'navigate', target: null, rects: privateRects(document) });
  }, NAVIGATE_SETTLE_MS);
}

function onVisibleForNavigate() {
  if (document.visibilityState !== 'visible') return;
  document.removeEventListener('visibilitychange', onVisibleForNavigate);
  scheduleNavigate();
}

function onLoadForNavigate() {
  window.removeEventListener('load', onLoadForNavigate);
  scheduleNavigate();
}

const LISTENERS = /** @type {const} */ ([
  ['pointerdown', onPointerDown],
  ['pointermove', onPointerMove],
  ['pointerup', onPointerUp],
  ['pointercancel', onPointerCancel],
  ['click', onClick],
  ['keydown', onKeyDown],
  ['beforeinput', onBeforeInput],
  ['input', onInput],
  ['change', onChange],
  ['focusin', onFocusIn],
  ['focusout', onFocusOut],
  ['scroll', onScroll],
  ['pagehide', onPageHide],
]);

/**
 * Starts capturing in this frame. A second start in the same document only updates the rules.
 * @param {CaptureOptions} options
 */
export function startCapture(options) {
  config.hideEmails = options.hideEmails;
  config.words = [...options.words];
  const wasActive = active !== null;
  active = options;
  // Also at a second start: a page that came back may have missed the end of a pause.
  for (const pause of options.pauses ?? []) endPause(pause);
  if (wasActive) return;
  notePausedText();
  for (const [type, fn] of LISTENERS) {
    window.addEventListener(type, /** @type {EventListener} */ (fn), true);
  }
  notePasswords(document);
  noteText(focused());
  viewId();
  if (window.top === window) topRects();
  typeWatch = new MutationObserver(onMutations);
  typeWatch.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['type', 'class', 'style', 'hidden', 'open'],
    attributeOldValue: true,
  });
  window.visualViewport?.addEventListener('resize', changed);
  window.visualViewport?.addEventListener('scroll', changed);
  window.addEventListener('message', onChildAsks, true);
  const nav = /** @type {any} */ (window).navigation;
  nav?.addEventListener?.('navigatesuccess', scheduleNavigate);
  nav?.addEventListener?.('currententrychange', viewId);
  if (!navigatedInDocument && window.top === window) {
    navigatedInDocument = true;
    if (document.readyState === 'complete') scheduleNavigate();
    else window.addEventListener('load', onLoadForNavigate);
  }
}

/** Stops capturing in this frame. */
export function stopCapture() {
  if (!active) return;
  active = null;
  guarded = null;
  pending = null;
  pendingEnter = null;
  typing = new WeakMap();
  textBefore = new WeakMap();
  for (const el of typedAt.keys()) veiled().delete(el);
  typedAt.clear();
  pauses = [];
  replacing = null;
  if (navigateTimer !== null) clearTimeout(navigateTimer);
  navigateTimer = null;
  for (const [type, fn] of LISTENERS) {
    window.removeEventListener(type, /** @type {EventListener} */ (fn), true);
  }
  window.visualViewport?.removeEventListener('resize', changed);
  window.visualViewport?.removeEventListener('scroll', changed);
  window.removeEventListener('message', onChildAsks, true);
  window.removeEventListener('load', onLoadForNavigate);
  document.removeEventListener('visibilitychange', onVisibleForNavigate);
  typeWatch?.disconnect();
  typeWatch = null;
  const nav = /** @type {any} */ (window).navigation;
  nav?.removeEventListener?.('navigatesuccess', scheduleNavigate);
  nav?.removeEventListener?.('currententrychange', viewId);
}
