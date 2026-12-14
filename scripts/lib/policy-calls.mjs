// @ts-check
/**
 * Call-site rules for the extension APIs that can open a URL or run code in the page's own world.
 * Used by checkJs in policy.mjs on JS with comments removed (strings are still in the text). This
 * is a lint, not a parser: it follows the few shapes that real code uses and flags every shape
 * it cannot follow, so a bypass has to be written in a way that review sees at once.
 *
 * The rules (CONTRIBUTING.md, "Security rules"):
 *
 * 1. Direct calls only. `chrome.tabs.create/update`, `chrome.windows.create`,
 *    `chrome.scripting.executeScript/registerContentScripts/updateContentScripts` and
 *    `chrome.downloads.download` must be called as `chrome.<ns>.<method>(...)`. An alias
 *    (`const c = chrome.tabs.create`, `chrome.tabs['create']`, `.call/.apply/.bind`,
 *    `Reflect.apply`, `const { tabs } = chrome`) is a finding, because the argument rules below
 *    cannot follow it.
 * 2. URL rule (tabs.create, tabs.update with `url`, windows.create, also every `url` in a window
 *    `url: [...]` list). The `url` value must be a "safe URL expression":
 *      - a string literal without `${}`;
 *      - a call to `chrome.runtime.getURL(...)`: its result is always inside the extension, so
 *        any argument is fine;
 *      - a call to a validator: `serverLinkOrNull`, `safeServerLink` or `validServerLink`;
 *      - a call to a local wrapper, that is `const name = (...) => <safe call>` or
 *        `function name(...) { return <safe call>; }` (so `const safeLink = (l) =>
 *        serverLinkOrNull(l, origin)` counts);
 *      - an identifier whose every assignment in the file is a safe URL expression (and which
 *        has at least one);
 *      - `a ?? b` or `a || b` of safe URL expressions.
 *    The argument may be an object literal, or an identifier that is declared with an object
 *    literal in the file (`props.url = x` assignments are checked too). Spread, computed keys,
 *    `Object.assign(props, ...)` and `props[...]` make the argument unverifiable and are findings.
 *    A call without a `url` key is fine. A validated value stays an assumption: the lint checks
 *    the name of the validator, and review checks the validator.
 * 3. World rule (scripting.*). A `world` key must be the literal 'ISOLATED' (the default is
 *    isolated too). A variable, a spread or a computed key is a finding, and 'MAIN' stays
 *    forbidden by the JS rule in policy.mjs.
 * 4. Downloads: the `url` must come from `URL.createObjectURL(...)` (directly or through a
 *    variable), in addition to the same-file check in policy.mjs.
 * 5. Content-script code (src/page/): `.src`, `.href`, `.srcset`, `.poster`, `.data` and
 *    `.action` assignments, and `setAttribute` with those names, need a safe URL expression.
 *    A page script is not covered by the extension-page CSP, so a made-up image URL would be a
 *    way to send data out.
 * 6. `chrome` itself is never aliased (`const c = chrome`, `{ tabs } = chrome`).
 *
 * Known limits: a parameter or an inner scope that reuses a variable name is not told apart from
 * the validated one (names are matched per file); a `.push()` onto a declared array is a finding
 * for scripting calls. This is why the rules are a tripwire in front of code review, not a
 * replacement for it.
 */

/** Calls whose result is a URL that stays inside the extension. */
const EXTENSION_URL_CALLEES = ['chrome.runtime.getURL', 'browser.runtime.getURL', 'runtime.getURL'];
/** The validators for a link to the user's own server. */
const SERVER_LINK_VALIDATORS = ['serverLinkOrNull', 'safeServerLink', 'validServerLink'];
/** `new Set(...)` of the callee names that make a URL safe to open. */
const OPEN_URL_CALLEES = Object.freeze([...EXTENSION_URL_CALLEES, ...SERVER_LINK_VALIDATORS]);
const DOWNLOAD_CALLEES = Object.freeze(['URL.createObjectURL']);

/** Methods that are called only directly, per `chrome` namespace. */
const WATCHED = Object.freeze({
  tabs: ['create', 'update'],
  windows: ['create'],
  scripting: ['executeScript', 'registerContentScripts', 'updateContentScripts'],
  downloads: ['download'],
});

const UNVERIFIED = 'the argument cannot be verified here: pass an object literal (or a variable declared with one)';

/**
 * @typedef {object} CallFinding
 * @property {number} index Index in the code text.
 * @property {string} message
 */

/** @param {string} name @returns {string} */
function escapeRegex(name) {
  return name.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&');
}

/** @param {string} text @param {number} start Index of the opening quote. @returns {number} Index after the string. */
function skipQuoted(text, start) {
  const quote = text.charAt(start);
  let i = start + 1;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === '\\') i += 2;
    else if (char === quote) return i + 1;
    else if (char === '\n') return i;
    else i++;
  }
  return text.length;
}

/** @param {string} text @param {number} start Index of the opening backtick. @returns {number} Index of the closing backtick. */
function skipTemplate(text, start) {
  let i = start + 1;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === '\\') i += 2;
    else if (char === '`') return i;
    else if (char === '$' && text.charAt(i + 1) === '{') {
      const close = matchClose(text, i + 1);
      if (close === -1) return text.length;
      i = close + 1;
    } else i++;
  }
  return text.length;
}

/** @param {string} text @param {number} open Index of `(`, `[` or `{`. @returns {number} Index of its partner, or -1. */
function matchClose(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = skipQuoted(text, i) - 1;
    else if (char === '`') i = skipTemplate(text, i);
    else if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * @param {string} text
 * @param {(text: string, i: number) => number} separatorAt Length of the separator at `i`, or 0.
 * @returns {string[]} The parts outside every bracket and string.
 */
function splitTop(text, separatorAt) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' || char === "'") i = skipQuoted(text, i) - 1;
    else if (char === '`') i = skipTemplate(text, i);
    else if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth--;
    else if (depth === 0) {
      const length = separatorAt(text, i);
      if (length > 0) {
        parts.push(text.slice(start, i));
        i += length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** @type {(text: string, i: number) => number} */
const commaAt = (text, i) => (text.charAt(i) === ',' ? 1 : 0);
/** @type {(text: string, i: number) => number} */
const nullishAt = (text, i) => (text.startsWith('??', i) || text.startsWith('||', i) ? 2 : 0);

/**
 * Where the expression that starts at `from` ends: at a `;` or `,` outside brackets, at a closing
 * bracket that belongs to an outer part, or at a line break that does not continue the expression.
 * @param {string} code
 * @param {number} from
 * @returns {number}
 */
function expressionEnd(code, from) {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const char = code.charAt(i);
    if (char === '"' || char === "'") i = skipQuoted(code, i) - 1;
    else if (char === '`') i = skipTemplate(code, i);
    else if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (char === ';' || char === ',')) return i;
    else if (depth === 0 && char === '\n') {
      const before = code.slice(from, i).trimEnd().slice(-1);
      const after = code.slice(i).trimStart().charAt(0);
      if (before !== '' && !/[=?:+\-*/|&(,<>!%^]/.test(before) && !/[?:.+|&*<>=]/.test(after)) return i;
    }
  }
  return code.length;
}

/** @param {string} callee @returns {string} `chrome ?. runtime . getURL` as `chrome.runtime.getURL`. */
function normalizeCallee(callee) {
  return callee.replace(/\s+/g, '').replaceAll('?.', '.');
}

/** @param {string} text @returns {boolean} */
function isStringLiteral(text) {
  return /^(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`[^`$\\]*`)$/.test(text);
}

/** @param {string} text @returns {string} The text without the parentheses that wrap all of it. */
function unwrap(text) {
  let t = text.trim();
  while (t.startsWith('(') && matchClose(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  return t;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const CALL_HEAD = /^((?:[A-Za-z_$][\w$]*\s*(?:\?\.|\.)\s*)*[A-Za-z_$][\w$]*)\s*(?:\?\.)?\s*\(/;

/**
 * @typedef {object} Site One place where a variable is assigned.
 * @property {string} text The assigned expression.
 * @property {number} index Index of the expression in the whole code.
 */

/**
 * The `{ ... }` blocks of the code (also object literals: they are not told apart).
 * @param {string} code
 * @returns {Array<{ open: number, close: number }>}
 */
function findBlocks(code) {
  /** @type {Array<{ open: number, close: number }>} */
  const blocks = [];
  /** @type {number[]} */
  const stack = [];
  for (let i = 0; i < code.length; i++) {
    const char = code.charAt(i);
    if (char === '"' || char === "'") i = skipQuoted(code, i) - 1;
    else if (char === '`') i = skipTemplate(code, i);
    else if (char === '{') stack.push(i);
    else if (char === '}') {
      const open = stack.pop();
      if (open !== undefined) blocks.push({ open, close: i });
    }
  }
  return blocks;
}

/**
 * The scope that holds the variable `name` as seen from `index`: the innermost enclosing block
 * that declares it with const, let, var or function (a declaration in a nested block does not
 * count). A name that is a parameter or a loop variable of an enclosing function has no scope
 * here, because its value comes from outside.
 * @param {Context} ctx
 * @param {string} name
 * @param {number} index
 * @returns {{ text: string, base: number }|null}
 */
function scopeOf(ctx, name, index) {
  const n = escapeRegex(name);
  const { code } = ctx;
  const declaration = new RegExp(`\\b(?:const|let|var)\\s+${n}\\b|\\bfunction\\s+${n}\\b`);
  const enclosing = ctx.blocks
    .filter((block) => block.open < index && index <= block.close)
    .sort((x, y) => y.open - x.open);
  enclosing.push({ open: -1, close: code.length });
  for (const block of enclosing) {
    const inner = ctx.blocks
      .filter((other) => other.open > block.open && other.close < block.close)
      .sort((x, y) => x.open - y.open);
    let own = '';
    let at = block.open + 1;
    for (const nested of inner) {
      if (nested.open < at) continue;
      own += code.slice(at, nested.open + 1);
      at = nested.close;
    }
    own += code.slice(at, block.close);
    if (declaration.test(own)) return { text: code.slice(block.open + 1, block.close), base: block.open + 1 };
    if (block.open >= 0) {
      const header = code.slice(Math.max(0, block.open - 400), block.open).trimEnd();
      const control = /\b(?:if|while|switch|with)\s*\([^()]*\)$/.test(header);
      const parameter = new RegExp(`\\([^()]*\\b${n}\\b[^()]*\\)\\s*(?:=>)?$|(?<![.\\w$])${n}\\s*=>$`);
      const loop = new RegExp(`\\bfor\\s*\\(\\s*(?:const|let|var)\\s+${n}\\b[^()]*\\)$|\\bcatch\\s*\\(\\s*${n}\\b[^()]*\\)$`);
      if ((!control && parameter.test(header)) || loop.test(header)) return null;
    }
  }
  return null;
}

/**
 * Every place where `name` is assigned in the scope (a declaration with `=` counts).
 * @param {{ text: string, base: number }} scope
 * @param {string} name
 * @returns {{ sites: Site[], unsafe: boolean }} The assigned expressions. `unsafe` when the
 *   name is also bound in a way that cannot be followed (loop variable, destructuring, `+=` and
 *   the like).
 */
function bindingsOf(scope, name) {
  const n = escapeRegex(name);
  const { text, base } = scope;
  /** @type {Site[]} */
  const sites = [];
  let unsafe = false;
  const assignment = new RegExp(
    `(?<![.\\w$])${n}\\s*(=|[-+*/%&^]=|\\*\\*=|<<=|>>>?=|&&=|\\|\\|=|\\?\\?=|\\|=)(?![=>])`,
    'g',
  );
  for (const match of text.matchAll(assignment)) {
    const operator = match[1];
    if (operator !== '=' && operator !== '??=' && operator !== '||=') unsafe = true;
    const from = match.index + match[0].length;
    sites.push({ text: text.slice(from, expressionEnd(text, from)), index: base + from });
  }
  const otherBinding = new RegExp(
    [
      `\\b(?:const|let|var)\\s+${n}\\s+(?:of|in)\\b`,
      `\\b(?:const|let|var)\\s*[{[][^=;]*\\b${n}\\b[^=;]*[}\\]]\\s*=`,
      `\\bcatch\\s*\\(\\s*${n}\\b`,
      `\\bfunction\\b[^(]*\\([^)]*\\b${n}\\b`,
      `\\([^()]*\\b${n}\\b[^()]*\\)\\s*=>`,
      `(?<![.\\w$])${n}\\s*=>`,
    ].join('|'),
  );
  if (otherBinding.test(text)) unsafe = true;
  return { sites, unsafe };
}

/**
 * @typedef {object} Context
 * @property {string} code The comment-free source of the whole file.
 * @property {Set<string>} callees Names of the calls that make a value safe.
 * @property {boolean} literals Whether a string literal is safe.
 * @property {Array<{ open: number, close: number }>} blocks The `{ ... }` blocks of the code.
 */

/**
 * @param {string} code
 * @param {readonly string[]} base Callee names (normalized) that make a value safe.
 * @param {boolean} literals Whether a string literal is a safe value.
 * @returns {Context} With the file's local wrappers added to the callees.
 */
function makeContext(code, base, literals) {
  /** @type {Context} */
  const ctx = { code, callees: new Set(base), literals, blocks: findBlocks(code) };
  const wrapper = new RegExp(
    '(?<![.\\w$])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:async\\s+)?' +
      '(?:\\([^()]*\\)|[A-Za-z_$][\\w$]*)\\s*=>\\s*' +
      '|\\bfunction\\s+([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)\\s*\\{\\s*return\\s+',
    'g',
  );
  for (let pass = 0; pass < 4; pass++) {
    let added = false;
    for (const match of code.matchAll(wrapper)) {
      const name = match[1] ?? match[2];
      if (name === undefined || ctx.callees.has(name)) continue;
      const from = match.index + match[0].length;
      const body = code.slice(from, expressionEnd(code, from));
      if (CALL_HEAD.test(unwrap(body)) && isSafe(body, ctx, new Set(), from)) {
        ctx.callees.add(name);
        added = true;
      }
    }
    if (!added) break;
  }
  return ctx;
}

/**
 * @param {string} expression
 * @param {Context} ctx
 * @param {Set<string>} seen Variable names being resolved (stops a cycle).
 * @param {number} at Index in the code where the expression is (for the scope of its variables).
 * @returns {boolean} True when the expression is a safe value for `ctx`.
 */
function isSafe(expression, ctx, seen, at) {
  const e = unwrap(expression);
  if (e === '') return false;
  const alternatives = splitTop(e, nullishAt);
  if (alternatives.length > 1) return alternatives.every((part) => isSafe(part, ctx, seen, at));
  if (ctx.literals && isStringLiteral(e)) return true;
  const call = CALL_HEAD.exec(e);
  if (call) {
    const open = call[0].length - 1;
    return matchClose(e, open) === e.length - 1 && ctx.callees.has(normalizeCallee(call[1] ?? ''));
  }
  if (IDENTIFIER.test(e)) {
    if (seen.has(e)) return false;
    const scope = scopeOf(ctx, e, at);
    if (!scope) return false;
    const { sites, unsafe } = bindingsOf(scope, e);
    if (unsafe || sites.length === 0) return false;
    const next = new Set(seen).add(e);
    return sites.every((site) => isSafe(site.text, ctx, next, site.index));
  }
  return false;
}

/**
 * @typedef {object} Property
 * @property {string|null} key `null` when the property is a spread, a computed key or a method.
 * @property {string|null} value Source of the value (the key name for a shorthand property).
 * @property {boolean} spread
 * @property {boolean} computed
 * @property {boolean} method A method, getter or setter.
 */

/**
 * @param {string} text An object literal `{ ... }`.
 * @returns {Property[]|null} The top-level properties, or null when `text` is not one literal.
 */
function parseObject(text) {
  const t = text.trim();
  if (!t.startsWith('{') || matchClose(t, 0) !== t.length - 1) return null;
  /** @type {Property[]} */
  const props = [];
  for (const raw of splitTop(t.slice(1, -1), commaAt)) {
    const part = raw.trim();
    if (part === '') continue;
    if (part.startsWith('...')) {
      props.push({ key: null, value: part.slice(3), spread: true, computed: false, method: false });
    } else if (part.startsWith('[')) {
      props.push({ key: null, value: null, spread: false, computed: true, method: false });
    } else {
      const match = /^(?:([A-Za-z_$][\w$]*)|'([^'\\]*)'|"([^"\\]*)")\s*(?::([\s\S]*))?$/.exec(part);
      if (match) {
        const key = match[1] ?? match[2] ?? match[3] ?? null;
        const value = match[4] ?? match[1] ?? null;
        props.push({ key, value, spread: false, computed: false, method: false });
      } else {
        const name = /^(?:async\s+|get\s+|set\s+|\*\s*)*([A-Za-z_$][\w$]*)/.exec(part);
        props.push({ key: name?.[1] ?? null, value: null, spread: false, computed: false, method: true });
      }
    }
  }
  return props;
}

/**
 * @param {{ text: string, base: number }} scope
 * @param {string} name A variable name.
 * @param {string} property A property written as `name.property = x` or `name['property'] = x`.
 * @returns {Site[]} The assigned expressions.
 */
function propertyAssignments(scope, name, property) {
  const n = escapeRegex(name);
  const p = escapeRegex(property);
  const pattern = new RegExp(
    `(?<![.\\w$])${n}\\s*(?:\\?\\.|\\.)\\s*${p}\\s*=(?![=>])|(?<![.\\w$])${n}\\s*\\[\\s*['"\`]${p}['"\`]\\s*\\]\\s*=(?![=>])`,
    'g',
  );
  return [...scope.text.matchAll(pattern)].map((match) => {
    const from = match.index + match[0].length;
    return { text: scope.text.slice(from, expressionEnd(scope.text, from)), index: scope.base + from };
  });
}

/**
 * True when the variable is changed in a way the property checks cannot follow:
 * `name[x]`, `Object.assign(name, ...)`, and for arrays `name.push(`.
 * @param {{ text: string }} scope
 * @param {string} name
 * @param {boolean} arrays Also forbid `name.push(`, `name.unshift(`, `name.splice(`.
 * @returns {boolean}
 */
function hasOpaqueMutation(scope, name, arrays) {
  const n = escapeRegex(name);
  const parts = [`(?<![.\\w$])${n}\\s*(?:\\?\\.)?\\s*\\[`, `\\bassign\\s*\\(\\s*${n}\\b`];
  if (arrays) parts.push(`(?<![.\\w$])${n}\\s*(?:\\?\\.|\\.)\\s*(?:push|unshift|splice|concat)\\b`);
  return new RegExp(parts.join('|')).test(scope.text);
}

/**
 * The `url` of a createProperties/updateProperties object literal.
 * @param {string} text
 * @param {Context} ctx
 * @param {number} at Index of the text in the code.
 * @returns {string|null} A problem, or null.
 */
function checkUrlObject(text, ctx, at) {
  const props = parseObject(text);
  if (props === null) return UNVERIFIED;
  for (const prop of props) {
    if (prop.spread || prop.computed) return 'a spread or computed key can carry a url that is not checked here';
    if (prop.method && (prop.key === 'url' || prop.key === null)) return UNVERIFIED;
    if (prop.key !== 'url') continue;
    const value = unwrap(prop.value ?? '');
    const list = value.startsWith('[') && matchClose(value, 0) === value.length - 1
      ? splitTop(value.slice(1, -1), commaAt).filter((item) => item.trim() !== '')
      : [value];
    for (const item of list) if (!isSafe(item, ctx, new Set(), at)) return 'the url is not a string literal, chrome.runtime.getURL(...) or a validated server link';
  }
  return null;
}

/**
 * @param {string} arg Source of the argument.
 * @param {Context} ctx
 * @param {number} at Index of the call in the code.
 * @returns {string|null} A problem, or null.
 */
function checkUrlHolder(arg, ctx, at) {
  const a = unwrap(arg);
  if (a === '') return null;
  if (a.startsWith('{')) return checkUrlObject(a, ctx, at);
  if (!IDENTIFIER.test(a)) return UNVERIFIED;
  const scope = scopeOf(ctx, a, at);
  if (!scope) return UNVERIFIED;
  const { sites, unsafe } = bindingsOf(scope, a);
  if (unsafe || sites.length === 0 || hasOpaqueMutation(scope, a, false)) return UNVERIFIED;
  for (const site of sites) {
    if (!site.text.trim().startsWith('{')) return UNVERIFIED;
    const problem = checkUrlObject(site.text, ctx, site.index);
    if (problem) return problem;
  }
  for (const value of propertyAssignments(scope, a, 'url')) {
    if (!isSafe(value.text, ctx, new Set(), value.index)) return 'the url is not a string literal, chrome.runtime.getURL(...) or a validated server link';
  }
  return null;
}

/**
 * @param {string} text
 * @returns {boolean} True when `text` is the literal 'ISOLATED'.
 */
function isIsolated(text) {
  return /^(['"])ISOLATED\1$/.test(unwrap(text));
}

const WORLD_MESSAGE = "world must be the literal 'ISOLATED' (or left out): a variable could be 'MAIN'";

/**
 * @param {string} text An object literal.
 * @returns {string|null}
 */
function checkWorldObject(text) {
  const props = parseObject(text);
  if (props === null) return UNVERIFIED;
  for (const prop of props) {
    if (prop.spread || prop.computed) return 'a spread or computed key can carry a world that is not checked here';
    if (prop.key === 'world' && (prop.method || prop.value === null || !isIsolated(prop.value))) return WORLD_MESSAGE;
  }
  return null;
}

/**
 * @param {string} arg Source of the argument: an object, an array of objects, or a variable.
 * @param {Context} ctx
 * @param {Set<string>} seen
 * @param {number} at Index of the argument in the code.
 * @returns {string|null} A problem, or null.
 */
function checkWorldHolder(arg, ctx, seen, at) {
  const a = unwrap(arg);
  if (a === '') return null;
  if (a.startsWith('{')) return checkWorldObject(a);
  if (a.startsWith('[') && matchClose(a, 0) === a.length - 1) {
    for (const item of splitTop(a.slice(1, -1), commaAt)) {
      if (item.trim() === '') continue;
      const problem = checkWorldHolder(item, ctx, seen, at);
      if (problem) return problem;
    }
    return null;
  }
  if (!IDENTIFIER.test(a) || seen.has(a)) return UNVERIFIED;
  const scope = scopeOf(ctx, a, at);
  if (!scope) return UNVERIFIED;
  const { sites, unsafe } = bindingsOf(scope, a);
  if (unsafe || sites.length === 0 || hasOpaqueMutation(scope, a, true)) return UNVERIFIED;
  const next = new Set(seen).add(a);
  for (const site of sites) {
    const problem = checkWorldHolder(site.text, ctx, next, site.index);
    if (problem) return problem;
  }
  for (const value of propertyAssignments(scope, a, 'world')) {
    if (!isIsolated(value.text)) return WORLD_MESSAGE;
  }
  return null;
}

/**
 * The argument of a call: the text between its parentheses.
 * @param {string} code
 * @param {number} open Index of the `(`.
 * @returns {string[]|null} The top-level arguments, or null when the call is not closed.
 */
function callArguments(code, open) {
  const close = matchClose(code, open);
  if (close === -1) return null;
  const inner = code.slice(open + 1, close);
  return inner.trim() === '' ? [] : splitTop(inner, commaAt);
}

const URL_MESSAGE =
  'url must be a string literal, chrome.runtime.getURL(...), or a validated server link ' +
  '(serverLinkOrNull, safeServerLink, validServerLink)';
const DOWNLOAD_MESSAGE =
  'chrome.downloads.download needs a url that comes from URL.createObjectURL(...) (directly or ' +
  'through a variable)';

/**
 * The attributes that load or navigate to a URL.
 * `x.src = value`, `x.href = value` and `x.setAttribute('src', value)`.
 */
const URL_PROPERTY = /\.\s*(?:src|srcset|poster|href|data|action|formAction)\s*=(?![=>])/g;
const URL_ATTRIBUTE = /\bsetAttribute(?:NS)?\s*\(/g;

/**
 * @param {string} code Source with comments removed.
 * @param {string} path File path relative to the repository root, with forward slashes.
 * @returns {CallFinding[]}
 */
export function checkRiskyCalls(code, path) {
  /** @type {CallFinding[]} */
  const findings = [];
  /** @param {number} index @param {string} message */
  const add = (index, message) => findings.push({ index, message });

  const openCtx = makeContext(code, OPEN_URL_CALLEES, true);
  const downloadCtx = makeContext(code, DOWNLOAD_CALLEES, false);

  // Rule 6: `chrome` is not copied into a variable, a default or an argument.
  const chromeAlias = /(?<=[=(,[:?]|\breturn\b|\.\.\.)\s*(?:(?:globalThis|self|window)\s*\.\s*)?chrome\s*(?=[;,)\]}]|\s*$)/gm;
  for (const match of code.matchAll(chromeAlias)) {
    add(match.index, 'chrome must not be copied into a variable or passed on: call chrome.<api>.<method>(...) directly');
  }

  // Rules 1 to 4: the watched namespaces.
  const namespace = /\b(?:chrome|browser)\s*(?:\?\.|\.)\s*(tabs|windows|scripting|downloads)\b/g;
  for (const match of code.matchAll(namespace)) {
    const ns = /** @type {'tabs'|'windows'|'scripting'|'downloads'} */ (match[1]);
    const after = match.index + match[0].length;
    const member = /^\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/.exec(code.slice(after, after + 80));
    if (!member) {
      add(match.index, `chrome.${ns} must be used as chrome.${ns}.<method>(...), not copied or read with brackets`);
      continue;
    }
    const method = member[1] ?? '';
    if (!WATCHED[ns].includes(method)) continue;
    const callStart = after + member[0].length;
    const head = /^\s*(?:\?\.)?\s*\(/.exec(code.slice(callStart, callStart + 80));
    if (!head) {
      add(match.index, `chrome.${ns}.${method} must be called directly: no alias, bind, call, apply or Reflect.apply`);
      continue;
    }
    const args = callArguments(code, callStart + head[0].length - 1);
    if (args === null) {
      add(match.index, `chrome.${ns}.${method}(...) could not be read`);
      continue;
    }
    /** @type {string|null} */
    let problem = null;
    let message = URL_MESSAGE;
    if (ns === 'scripting') {
      problem = checkWorldHolder(args[0] ?? '', openCtx, new Set(), match.index);
      message = WORLD_MESSAGE;
    } else if (ns === 'downloads') {
      problem = checkUrlHolder(args[0] ?? '', downloadCtx, match.index);
      message = DOWNLOAD_MESSAGE;
    } else {
      const holder = ns === 'tabs' && method === 'update' && args.length >= 2 ? args[1] : args[0];
      problem = checkUrlHolder(holder ?? '', openCtx, match.index);
    }
    if (problem) add(match.index, `chrome.${ns}.${method}: ${problem === UNVERIFIED || problem.startsWith('a spread') ? problem : message}`);
  }

  // Rule 5: content-script code loads nothing it did not get from the extension.
  if (path.startsWith('src/page/')) {
    for (const match of code.matchAll(URL_PROPERTY)) {
      const from = match.index + match[0].length;
      if (!isSafe(code.slice(from, expressionEnd(code, from)), openCtx, new Set(), from)) {
        add(match.index, `in a page script, a URL property needs chrome.runtime.getURL(...) or a literal: ${NO_PAGE_LOAD_HINT}`);
      }
    }
    for (const match of code.matchAll(URL_ATTRIBUTE)) {
      const args = callArguments(code, match.index + match[0].length - 1);
      const name = unwrap(args?.[0] ?? '');
      const target = /^['"`](?:src|srcset|poster|href|data|action|formaction)['"`]$/i.test(name);
      if (target && !isSafe(args?.[1] ?? '', openCtx, new Set(), match.index)) {
        add(match.index, `in a page script, setAttribute of a URL needs chrome.runtime.getURL(...) or a literal: ${NO_PAGE_LOAD_HINT}`);
      }
    }
  }
  return findings;
}

const NO_PAGE_LOAD_HINT =
  'a page script is not under the extension CSP, so a loaded URL could carry data out';

/** @param {string} code @returns {string} The code with the text of every string blanked (same length). */
function blankStrings(code) {
  let out = '';
  for (let i = 0; i < code.length; i++) {
    const char = code.charAt(i);
    let end = -1;
    if (char === '"' || char === "'") end = skipQuoted(code, i);
    else if (char === '`') end = skipTemplate(code, i) + 1;
    if (end === -1) {
      out += char;
    } else {
      end = Math.min(end, code.length);
      out += char + code.slice(i + 1, end - 1).replace(/[^\n]/g, ' ') + (end - i > 1 ? code.charAt(end - 1) : '');
      i = end - 1;
    }
  }
  return out;
}

/**
 * The global objects. `fetch` is also forbidden by name, but a name can be built at run time
 * (`globalThis['fet' + 'ch']`), so a global object (or a variable that holds it) may only be read
 * as `name.property`, `name?.property`, `name['literal']`, in a comparison, or after `typeof`,
 * `in` or `instanceof`. Passing it on, returning it, assigning it to anything but a plain
 * `const`/`let` alias, and every computed key are findings. `frames`, `top` and `parent` are
 * common words, so only their bracket access is checked.
 * @param {string} code Source with comments removed.
 * @returns {CallFinding[]}
 */
export function checkGlobalObjects(code) {
  /** @type {CallFinding[]} */
  const findings = [];
  const blanked = blankStrings(code);
  const roots = new Set(['globalThis', 'window', 'self']);
  const bracketOnly = new Set(['frames', 'top', 'parent']);
  /** @type {Array<[number, number]>} The aliases being declared: allowed, and checked at each use. */
  const declarations = [];
  const alias = /(?<![.\w$])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\(?\s*(?:globalThis|window|self)\s*\)?\s*(?=[;,\n])/g;
  for (const match of blanked.matchAll(alias)) {
    if (match[1]) roots.add(match[1]);
    declarations.push([match.index, match.index + match[0].length]);
  }
  const names = [...roots, ...bracketOnly].map(escapeRegex).join('|');
  for (const match of blanked.matchAll(new RegExp(`(?<![.\\w$])(${names})\\b`, 'g'))) {
    const name = match[1] ?? '';
    const start = match.index;
    if (declarations.some(([from, to]) => start >= from && start < to)) continue;
    let at = start + name.length;
    while (blanked.charAt(at) === ' ' || blanked.charAt(at) === ')') at++;
    const tail = blanked.slice(at, at + 40);
    if (/^(?:\?\.|\.)\s*[A-Za-z_$#]/.test(tail)) continue;
    const bracket = /^(?:\?\.)?\s*\[/.exec(tail);
    if (bracket) {
      const open = at + bracket[0].length - 1;
      const close = matchClose(code, open);
      if (close !== -1 && isStringLiteral(code.slice(open + 1, close).trim())) continue;
      findings.push({
        index: start,
        message: `${name}[...] with a computed key is forbidden outside src/net/: names can be built at run time (use ${name}.property)`,
      });
      continue;
    }
    if (bracketOnly.has(name)) continue;
    const before = blanked.slice(Math.max(0, start - 14), start).trimEnd();
    if (/^(?:[=!]==?|&&|\|\||\?\?)/.test(tail) || /(?:[=!]==?|&&|\|\||\?\?|!|\btypeof|\bin|\binstanceof)$/.test(before)) continue;
    findings.push({
      index: start,
      message: `${name} must not be copied, passed on or returned outside src/net/: read properties with ${name}.property`,
    });
  }
  return findings;
}
