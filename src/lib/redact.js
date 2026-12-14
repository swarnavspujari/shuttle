// @ts-check
/**
 * Hiding private values (pattern-format 3 and contracts 16.6). Pure functions on plain data: no
 * DOM, no `chrome.*`. The page script (`src/page/steps-core.js`) carries a verbatim copy of the
 * block between the "shared rules" markers below (it cannot import anything); the recorder runs
 * the same rules again on every step before it is stored (`recheckStepEvent`).
 *
 * @typedef {import('../shared/types.js').RedactedKind} RedactedKind
 */

/**
 * What the page script gathers about a form field (pattern-format 3.1).
 * @typedef {Object} FieldInfo
 * @property {string} [tag]
 * @property {string|null} [type]
 * @property {string|null} [autocomplete]
 * @property {string|null} [name]
 * @property {string|null} [id]
 * @property {string|null} [label]
 * @property {string|null} [placeholder]
 * @property {string|null} [ariaLabel]
 * @property {string[]} [attributes] Names of the attributes on the element.
 * @property {string[]} [classes]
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

/**
 * @param {string} segment A path segment.
 * @returns {boolean} True when it looks like an id that differs between accounts or records.
 */
function looksLikeId(segment) {
  return isGeneratedToken(segment) || /^[0-9a-f]{16,}$/i.test(segment) || /^\d{6,}$/.test(segment);
}

/**
 * The address with the parts that differ between accounts replaced by `*`: id-like path segments
 * and query values (long hex strings, UUIDs, long numbers, generated tokens, hidden segments).
 * Query parameters whose value was hidden (`[hidden]`, from an address cleaned before this rule)
 * are left out whole, as `cleanUrl` leaves out private ones; the other parameters are kept. The
 * fragment and any user name or password are dropped. An address that cannot be parsed gives ''.
 * @param {string} url
 * @returns {string}
 */
export function urlPattern(url) {
  // Cleaned first, so a private value never reaches a pattern even when the caller forgot to.
  let u;
  try {
    u = new URL(cleanUrl(url));
  } catch {
    return '';
  }
  const search = u.search;
  u.username = '';
  u.password = '';
  u.hash = '';
  u.search = '';
  u.pathname = u.pathname
    .split('/')
    .map((segment) => (segment !== '' && (segment === HIDDEN || looksLikeId(segment)) ? '*' : segment))
    .join('/');
  let out = u.href;
  if (search.length > 1) {
    const parts = search
      .slice(1)
      .split('&')
      .filter((part) => part !== '' && decodeDeep(part.includes('=') ? part.slice(part.indexOf('=') + 1) : part) !== HIDDEN)
      .map((part) => {
        const eq = part.indexOf('=');
        if (eq < 0) return looksLikeId(decodeDeep(part)) ? '*' : part;
        return looksLikeId(decodeDeep(part.slice(eq + 1))) ? `${part.slice(0, eq)}=*` : part;
      });
    if (parts.length > 0) out += `?${parts.join('&')}`;
  }
  return out;
}

/**
 * @param {unknown} v
 * @param {{ hideEmails: boolean, words: string[] }} o
 * @returns {unknown} A string with its private parts hidden; anything else as it is.
 */
function hideIn(v, o) {
  return typeof v === 'string' && v !== '' ? redactText(v, o).text : v;
}

/**
 * The recorder's own pass over a step event from a page script (defence in depth: a frame may
 * not have the user's words, and a page script is never trusted to have hidden everything).
 * Returns a new event: the typed or chosen value is hidden as a whole when the field looks
 * private by its role, type, label or the user's words, or else has its private parts hidden and
 * is cut to `MAX_TYPED` characters; texts about the target and the page title have their private
 * parts hidden; frame addresses are cleaned.
 * @template {import('../shared/types.js').StepEvent} E
 * @param {E} event
 * @param {{ hideEmails: boolean, words: string[] }} o
 * @returns {E}
 */
export function recheckStepEvent(event, o) {
  const t = event.target;
  /** @type {RedactedKind|null} */
  let kind = event.redactedKind ?? null;
  /** @type {string|null} */
  let value = kind === null ? event.value ?? null : null;
  if (value !== null && t) {
    const fieldKind = isPrivateField(
      { tag: t.tag, type: t.inputType, name: '', id: '', label: t.label, placeholder: t.placeholder, ariaLabel: t.name },
      o.words,
    );
    if (fieldKind !== null) {
      kind = fieldKind;
      value = null;
    }
  }
  if (value !== null) {
    const fieldName = t ? `${t.name ?? ''} ${t.label ?? ''} ${t.placeholder ?? ''}` : '';
    const r = redactTyped(value, { ...o, fieldName });
    kind = r.kind;
    value = r.value;
  }
  const target = t
    ? {
        ...t,
        name: /** @type {string} */ (hideIn(t.name, o)),
        text: /** @type {string|null} */ (hideIn(t.text, o)),
        label: /** @type {string|null} */ (hideIn(t.label, o)),
        placeholder: /** @type {string|null} */ (hideIn(t.placeholder, o)),
      }
    : null;
  return {
    ...event,
    page: { url: cleanUrl(event.page.url), title: /** @type {string} */ (hideIn(event.page.title, o)) },
    frame: event.frame ? event.frame.map((hop) => ({ ...hop, url: cleanUrl(hop.url) })) : null,
    target,
    value,
    redactedKind: kind,
  };
}

/**
 * The noun used in instructions for a hidden value ("Type the password in the…").
 * @param {RedactedKind|null|undefined} kind
 * @returns {string}
 */
export function hiddenNoun(kind) {
  switch (kind) {
    case 'password':
      return 'password';
    case 'card':
      return 'card number';
    case 'code':
      return 'code';
    case 'secret':
      return 'secret value';
    case 'email':
      return 'email address';
    default:
      return 'private value';
  }
}
