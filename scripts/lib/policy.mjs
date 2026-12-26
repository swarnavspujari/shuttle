// @ts-check
/**
 * Policy checks for the extension. Pure functions: they take file text and return findings, so
 * they run in unit tests without a file system. scripts/check-policy.mjs reads the files.
 * The rules are listed in CONTRIBUTING.md ("Security rules").
 *
 * Limits: this is a regex lint that catches mistakes and plain misuse, not a sandbox. Computed
 * names, aliases and string tricks get past it, so code review stays the control for hostile code.
 */

import { extname } from 'node:path';

import { checkGlobalObjects, checkRiskyCalls } from './policy-calls.mjs';

/**
 * @typedef {object} Finding
 * @property {string} file Path relative to the repository root, with forward slashes.
 * @property {number} line 1-based line number.
 * @property {string} message
 */

/**
 * @typedef {object} Baseline Reviewed manifest values (scripts/permissions-baseline.json).
 * @property {string[]} permissions Sorted.
 * @property {string} csp The exact `content_security_policy.extension_pages` string.
 * @property {string[]} [optionalHostPermissions] The only value that `optional_host_permissions`
 *   may have. Without it the key is forbidden.
 * @property {WebAccessibleEntry[]} [webAccessibleResources] The only value that
 *   `web_accessible_resources` may have. Without it the key is forbidden.
 */

/**
 * @typedef {object} WebAccessibleEntry One entry of `web_accessible_resources`.
 * @property {string[]} resources
 * @property {string[]} matches
 * @property {boolean} use_dynamic_url
 */

/** @typedef {Record<string, any>} JsonObject Parsed JSON. The checks verify its shape. */

export const MANIFEST_FILE = 'manifest.json';

/** File types under src/ that the policy scans. The package may ship no other type from src/. */
export const SCANNED_EXTENSIONS = Object.freeze(['.js', '.mjs', '.html', '.css', '.svg']);

/** The only value of `incognito` that keeps captures out of private windows. */
const REQUIRED_INCOGNITO = 'not_allowed';

/**
 * Top-level manifest keys that must not exist. Each one adds a way in or a surface that no review
 * has covered: host access, other code entry points, a fixed extension ID (`key`), or UI that
 * replaces browser pages. Page scripts are injected with `chrome.scripting`, never declared.
 *
 * Two keys are not here because they are allowed in one reviewed form only: `optional_host_permissions`
 * (`<all_urls>`, asked once at run time) and `web_accessible_resources` (the frames and the few
 * pure modules that the page scripts import). `checkManifest` compares them with the baseline.
 */
const FORBIDDEN_MANIFEST_KEYS = Object.freeze([
  'host_permissions',
  'optional_permissions',
  'content_scripts',
  'externally_connectable',
  'sandbox',
  'oauth2',
  'update_url',
  'key',
  'chrome_url_overrides',
  'devtools_page',
  'side_panel',
  'sidebar_action', // The name of the side panel in Firefox and Opera.
  'declarative_net_request',
]);

/** The only folder that may call `fetch`. */
const NET_DIR = 'src/net/';
/** The only folder that may touch IndexedDB and the origin private file system. */
const STORE_DIR = 'src/store/';
/** The only file that may open a folder picker: "Also save a copy to a folder". */
const FOLDER_PICKER_FILE = 'src/ui/folder-access.js';

const CREATE_DOM_HINT = 'build DOM with createElement and textContent';
const NO_NETWORK_HINT =
  "only src/net/ talks to the network (to the user's own server), and the server address comes " +
  'from the settings, never from code';

/**
 * Checked against JS with comments removed. Every pattern needs the `g` flag.
 * @type {ReadonlyArray<{ pattern: RegExp, message: string }>}
 */
const JS_RULES = [
  { pattern: /\beval\s*\(/g, message: 'eval() is forbidden' },
  {
    pattern: /\bnew\s+Function\b|\bFunction\s*\(/g,
    message: 'the Function constructor is forbidden',
  },
  {
    pattern: /\b(?:setTimeout|setInterval)\s*\(\s*['"`]/g,
    message: 'a string argument to setTimeout or setInterval is forbidden',
  },
  {
    pattern: /\b(?:innerHTML|outerHTML)\b/g,
    message: `innerHTML and outerHTML are forbidden: ${CREATE_DOM_HINT}`,
  },
  {
    pattern: /\binsertAdjacentHTML\b/g,
    message: `insertAdjacentHTML is forbidden: ${CREATE_DOM_HINT}`,
  },
  { pattern: /\bdocument\s*\.\s*write(?:ln)?\b/g, message: 'document.write is forbidden' },
  {
    pattern: /\b(?:XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/g,
    message: `network API is forbidden (fetch is allowed only in src/net/): ${NO_NETWORK_HINT}`,
  },
  { pattern: /\bimportScripts\b/g, message: 'importScripts is forbidden: no dynamic code loading' },
  {
    // The end-to-end build adds these in its own copy (e2e/build-extension.mjs). Production code
    // must not have a hook that returns capture data or starts a capture.
    pattern: /\b(?:shuttleDebug|__shuttleTest)\b/g,
    message: 'test hooks are forbidden in src/: only e2e/build-extension.mjs adds them to its copy',
  },
  {
    // `obj.import(x)` is a method call, not the keyword, so a `.` before the word is skipped.
    pattern: /(?<![.\w$])import\s*\(/g,
    message: 'dynamic import() is forbidden: no dynamic code loading, use static imports',
  },
  {
    // Without `externally_connectable` web pages cannot send messages to the extension, but every
    // other extension can. Only a listener lets a message in, so no code may register one.
    pattern: /\b(?:onMessageExternal|onConnectExternal)\b/g,
    message:
      'runtime.onMessageExternal and runtime.onConnectExternal are forbidden: no other ' +
      'extension may send Shuttle messages',
  },
  {
    // `world: 'MAIN'` (also as a quoted key, and with " or `) runs a script in the page's own
    // JavaScript world, where the page can read and change it. Page scripts stay in the isolated
    // world, which is the default.
    pattern: /\bworld\b['"`]?\s*:\s*['"`]MAIN['"`]/g,
    message:
      "world: 'MAIN' is forbidden: page scripts run in the isolated world, never in the " +
      "page's own",
  },
  {
    // Saving goes through chrome.downloads in the review and library pages, never through a file
    // picker. The one exception is the owner's folder (FOLDER_PICKER_FILE, in RESTRICTED_APIS).
    pattern: /\b(?:showSaveFilePicker|showOpenFilePicker)\b/g,
    message: 'file pickers are forbidden: saving uses chrome.downloads',
  },
  {
    // The control window picks the screen with chrome.desktopCapture and records it itself (the stream
    // id works only in that page). getDisplayMedia would add a second, unreviewed way to capture, and the
    // Document Picture-in-Picture window is not part of the design (the bubble is drawn into the
    // video).
    pattern: /\b(?:getDisplayMedia|documentPictureInPicture)\b/g,
    message:
      'getDisplayMedia and documentPictureInPicture are forbidden: screens are chosen with ' +
      'chrome.desktopCapture in src/recorder/',
  },
  {
    // The session storage area stays readable by extension pages and frames only. Opening it to
    // content scripts would hand the recording state to every page script, and storage.sync would
    // send settings to Google.
    pattern: /\bsetAccessLevel\b|\bstorage\s*(?:\?\.|\.)\s*sync\b/g,
    message:
      'setAccessLevel and chrome.storage.sync are forbidden: storage.session stays ' +
      'trusted-contexts only and nothing is synced to an account',
  },
];

/**
 * The only places that may listen for runtime messages (`runtime.onMessage`): the service worker,
 * the offscreen document and the two page scripts that receive `page/*` messages. Every other
 * file in src/ reads the state from `chrome.storage.session` instead. A path that ends in `/` is
 * a folder, any other path is one file. A new folder in src/ is forbidden until it is listed.
 *
 * Why: the service worker and the offscreen document broadcast with `runtime.sendMessage`, and
 * every extension page with an `onMessage` listener receives the broadcast, including pages and
 * frames that have no reason to see it.
 */
const MESSAGE_LISTENER_PLACES = Object.freeze([
  'src/sw/',
  'src/offscreen/',
  'src/page/host.js',
  'src/page/steps.js',
]);

/**
 * `runtime.onMessage` (also `?.`, spaces and line breaks), and a bare `onMessage` name, for
 * example `const { onMessage } = chrome.runtime` or `runtime['onMessage']`. `port.onMessage` is
 * not a runtime message listener, so it stays allowed. Needs the `g` flag. The external events
 * (`onMessageExternal`, `onConnectExternal`) are forbidden in all of `src/` by a JS rule.
 */
const MESSAGE_LISTENER_PATTERN = /\bruntime\s*(?:\?\.|\.)\s*onMessage\b|(?<![.\w$])onMessage\b/g;
const MESSAGE_LISTENER_MESSAGE =
  'runtime.onMessage is allowed only in src/sw/, src/offscreen/, src/page/host.js and ' +
  'src/page/steps.js: pages read the state from chrome.storage.session';

/** The one file that may use dynamic `import()`, and the one exact form it may use. */
const STEPS_SCRIPT = 'src/page/steps.js';
const STEPS_IMPORT = /(?<![.\w$])import\(chrome\.runtime\.getURL\('src\/page\/steps-core\.js'\)\)/;

/**
 * APIs that only some places may use. A file or folder in `allowed` may use the API. A path that
 * ends in `/` is a folder, any other path is one file. An empty list means that no file may.
 * Every pattern needs the `g` flag. The files are scanned with comments removed.
 *
 * The rules keep recordings, steps and the owner key where they were reviewed (CONTRIBUTING.md):
 * storage only in src/store/, the key only where the server connection lives, capture APIs only
 * in the parts that own a capture, permission prompts only in pages with a user click, and
 * synthetic paste and drop events out of every file.
 * @type {ReadonlyArray<{ pattern: RegExp, allowed: readonly string[], message: string }>}
 */
const RESTRICTED_APIS = [
  {
    // The one audited network module. XMLHttpRequest, WebSocket, EventSource and sendBeacon stay
    // forbidden everywhere (JS_RULES).
    // Any use of the name, not only a call: `fetch.call(...)`, `const f = globalThis.fetch`,
    // `Reflect.apply(fetch, ...)`, `window['fetch']`, `fetch?.()` and `{ fetch: f } = self` all
    // contain the word.
    pattern: /\bfetch\b/g,
    allowed: [NET_DIR],
    message: `fetch is allowed only in ${NET_DIR} (the one audited network module; no alias, call, apply, bind or reference elsewhere): ${NO_NETWORK_HINT}`,
  },
  {
    pattern: /\b(?:indexedDB|webkitIndexedDB|IDBFactory)\b/g,
    allowed: [STORE_DIR],
    message: `IndexedDB is allowed only in ${STORE_DIR} (all local data goes through the store)`,
  },
  {
    // The origin private file system holds the recordings. Appends use a sync access handle in
    // a worker of src/store/, so a crash keeps everything that was flushed.
    pattern: /\bgetDirectory\s*\(|\bcreateSyncAccessHandle\b|\bcreateWritable\b/g,
    allowed: [STORE_DIR],
    message:
      `the origin private file system is allowed only in ${STORE_DIR} ` +
      '(getDirectory, createSyncAccessHandle, createWritable)',
  },
  {
    pattern: /\b(?:localStorage|sessionStorage|openDatabase|CacheStorage)\b|\bcaches\s*\./g,
    allowed: [],
    message:
      'web storage and Cache Storage are forbidden: use chrome.storage or the store in src/store/',
  },
  {
    // The folder the owner picks is a second place where recordings go, so exactly one reviewed
    // file can choose it. What is written there goes through src/store/folder-writer.js.
    pattern: /\bshowDirectoryPicker\b/g,
    allowed: [FOLDER_PICKER_FILE],
    message: `showDirectoryPicker is allowed only in ${FOLDER_PICKER_FILE} (the owner's folder for copies)`,
  },
  {
    pattern: /\brequestPermission\b/g,
    allowed: ['src/options/', 'src/result/', 'src/ui/'],
    message:
      'requestPermission is allowed only in src/options/, src/result/ and src/ui/ (it needs a ' +
      'click on an extension page)',
  },
  {
    // The permission prompt needs a click on an extension page. The popup asks for the
    // all-pages access once, options has the switch, and setup asks for the server address.
    pattern: /\bpermissions\s*(?:\?\.|\.)\s*request\b/g,
    allowed: ['src/popup/', 'src/options/', 'src/setup/', 'src/review/check-panel.js'],
    message:
      'permissions.request is allowed only in src/popup/, src/options/, src/setup/ and ' +
      'src/review/check-panel.js',
  },
  {
    pattern: /\bpermissions\s*(?:\?\.|\.)\s*remove\b/g,
    allowed: ['src/options/', 'src/net/server-config.js'],
    message:
      'permissions.remove is allowed only in src/options/ and src/net/server-config.js (the ' +
      'switch for all-pages access, and "forget this server")',
  },
  {
    // A screenshot of the page for a step: the service worker takes it. The popup may take one
    // too, because opening it grants activeTab.
    pattern: /\bcaptureVisibleTab\b/g,
    allowed: ['src/sw/', 'src/popup/'],
    message: 'tabs.captureVisibleTab is allowed only in src/sw/ and src/popup/',
  },
  {
    pattern: /\btabCapture\s*(?:\?\.|\.)/g,
    allowed: ['src/sw/'],
    message: 'chrome.tabCapture is allowed only in src/sw/ (it mints the stream id)',
  },
  {
    pattern: /\bdesktopCapture\s*(?:\?\.|\.)/g,
    allowed: ['src/recorder/'],
    message: 'chrome.desktopCapture is allowed only in src/recorder/ (the control window)',
  },
  {
    // Frame processing and audio worklets belong to the recorder modules in src/offscreen/ (the
    // offscreen document runs them, and the control window in screen mode).
    pattern: /\b(?:MediaStreamTrackProcessor|MediaStreamTrackGenerator|AudioWorklet\w*|audioWorklet)\b/g,
    allowed: ['src/offscreen/'],
    message:
      'MediaStreamTrackProcessor, MediaStreamTrackGenerator and AudioWorklet are allowed only ' +
      'in src/offscreen/',
  },
  {
    // The check that the URL comes from URL.createObjectURL is in checkJs.
    pattern: /\bchrome\s*(?:\?\.|\.)\s*downloads\b|\bdownloads\s*(?:\?\.|\.)\s*download\s*\(/g,
    allowed: ['src/review/', 'src/library/'],
    message: 'chrome.downloads is allowed only in src/review/ and src/library/',
  },
  {
    // The owner key is the one secret. Only the network client, the store that holds it and the
    // setup page that asks for it may name it.
    pattern: /\bownerKey\b|\bgetSecret\s*\(/g,
    allowed: [NET_DIR, STORE_DIR, 'src/setup/'],
    message: `ownerKey and getSecret() are allowed only in ${NET_DIR}, ${STORE_DIR} and src/setup/`,
  },
  {
    // `new Image().src = url` loads a URL without any DOM node. The extension pages CSP allows
    // only 'self', blob: and data: images, but a page script is not under that CSP.
    pattern: /\bnew\s+(?:Image|Audio)\b/g,
    allowed: [],
    message:
      'new Image() and new Audio() are forbidden: create the element with createElement and ' +
      'set only extension, blob: or data: URLs',
  },
  {
    pattern: /\bclipboard\s*(?:\?\.|\.)\s*read(?:Text)?\b/g,
    allowed: [],
    message: 'reading the clipboard is forbidden: Shuttle only writes it',
  },
  {
    // The user pastes with their own key, and a page script only writes the clipboard. A made-up
    // paste or drop event would be a way to insert data into a page.
    pattern: /\bnew\s+(?:ClipboardEvent|DragEvent|DataTransfer)\b/g,
    allowed: [],
    message:
      'synthetic paste and drop events are forbidden: the user pastes, Shuttle only writes the ' +
      'clipboard',
  },
];

/** `return /x/` and similar: a `/` after one of these words starts a regex literal. */
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'yield', 'await', 'delete',
  'instanceof', 'throw', 'new',
]);
/** A `/` after one of these characters starts a regex literal. Otherwise it divides. */
const REGEX_PREFIX_CHARS = '(,=:[!&|?{};+-*%<>~^';
/**
 * `if (a) /x/.test(s)`: the `)` that closes the head of one of these statements ends a condition,
 * not a value, so a `/` after it starts a regex literal. A `)` that closes a call or a group
 * (`f(a) / 2`, `(a + b) / 2`) is the end of a value, and the `/` after it divides.
 */
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

/** @param {string} text @returns {string} The text with every character but line breaks blanked. */
function blank(text) {
  return text.replace(/[^\n\r]/g, ' ');
}

/** @param {string} char @returns {boolean} */
function isIdentifierChar(char) {
  return /[\w$]/.test(char);
}

/** @param {string} text @param {number} index @returns {number} 1-based line of `index`. */
function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

/**
 * @param {string} file
 * @param {string} text
 * @param {RegExp} pattern Needs the `g` flag.
 * @param {string} message
 * @returns {Finding[]}
 */
function findMatches(file, text, pattern, message) {
  return [...text.matchAll(pattern)].map((match) => ({
    file,
    line: lineAt(text, match.index),
    message,
  }));
}

/** @param {string} source @param {number} from @returns {number} Index of the next line break. */
function lineEndIndex(source, from) {
  const lineBreak = /[\n\r]/g;
  lineBreak.lastIndex = from;
  const match = lineBreak.exec(source);
  return match ? match.index : source.length;
}

/**
 * @param {string} source
 * @param {number} start Index of the opening quote.
 * @returns {number} Index after the closing quote. An unterminated string ends at the line end.
 */
function quotedEnd(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const char = source[i];
    if (char === '\\') i += 2;
    else if (char === quote) return i + 1;
    else if (char === '\n' || char === '\r') return i;
    else i++;
  }
  return source.length;
}

/**
 * @param {string} source
 * @param {number} start Index of the opening `/`.
 * @returns {number} Index after the closing `/` and flags, or -1 when the line has no closing `/`
 *   (then the `/` was a division after all).
 */
function regexEnd(source, start) {
  let inClass = false;
  let i = start + 1;
  while (i < source.length) {
    const char = source[i];
    if (char === '\n' || char === '\r') return -1;
    if (char === '\\') i += 2;
    else if (char === '/' && !inClass) {
      i++;
      while (i < source.length && /[a-z]/i.test(source[i] ?? '')) i++;
      return i;
    } else {
      if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      i++;
    }
  }
  return -1;
}

/**
 * @param {string} source
 * @param {number} start First character after the opening backtick or after the `}` that
 *   closes a `${...}`.
 * @returns {{ end: number, opensExpr: boolean }} `end` is after the closing backtick or after
 *   the next `${`.
 */
function templateTextEnd(source, start) {
  let i = start;
  while (i < source.length) {
    const char = source[i];
    if (char === '\\') i += 2;
    else if (char === '`') return { end: i + 1, opensExpr: false };
    else if (char === '$' && source[i + 1] === '{') return { end: i + 2, opensExpr: true };
    else i++;
  }
  return { end: source.length, opensExpr: false };
}

/**
 * The word that ends `code` (white space at the end is skipped), or '' when it ends in another
 * character. A word after a dot (`x.if`) is a property name, not a keyword: it gives ''.
 * @param {string} code
 * @returns {string}
 */
function lastWord(code) {
  let end = code.length;
  while (end > 0 && /\s/.test(code[end - 1] ?? '')) end--;
  let start = end;
  while (start > 0 && isIdentifierChar(code[start - 1] ?? '')) start--;
  if (start === end) return '';
  let before = start;
  while (before > 0 && /\s/.test(code[before - 1] ?? '')) before--;
  return code[before - 1] === '.' ? '' : code.slice(start, end);
}

/**
 * Guesses whether a `/` that follows `code` starts a regex literal (true) or divides (false).
 * @param {string} code Output so far.
 * @param {number} controlCloseAt Index in `code` just after the last `)` that closed the head of
 *   an `if`, `while`, `for` or `with` (-1 when there is none).
 * @returns {boolean}
 */
function startsRegex(code, controlCloseAt) {
  let end = code.length;
  while (end > 0 && /\s/.test(code[end - 1] ?? '')) end--;
  const previous = code[end - 1];
  if (previous === undefined || REGEX_PREFIX_CHARS.includes(previous)) return true;
  if (previous === ')') return end === controlCloseAt;
  if (!isIdentifierChar(previous)) return false;
  return REGEX_KEYWORDS.has(lastWord(code));
}

/**
 * Replaces JS comments with spaces. Line breaks stay, so line numbers do not change. Strings,
 * template literals (also nested `${}`) and regex literals keep their text, and `//` or `/*`
 * inside them do not start a comment. Regex literals are found by a heuristic, and an unusual
 * one can be read as code. A `/` after the `)` of `if`, `while`, `for` and `with` starts a regex
 * (the lexer pairs each `)` with its `(`). A string that has no closing quote ends at the line end.
 * @param {string} source
 * @returns {string}
 */
export function stripComments(source) {
  let out = '';
  let i = 0;
  /** @type {number[]} One entry per open `${`: the count of its unclosed `{`. */
  const exprBraces = [];
  /** @type {boolean[]} One entry per open `(`: it follows `if`, `while`, `for` or `with`. */
  const parens = [];
  /** Index in `out` just after the last `)` that closed such a head. */
  let controlCloseAt = -1;

  /** @param {number} end Copies source[i, end) unchanged. */
  const copyTo = (end) => {
    out += source.slice(i, end);
    i = end;
  };
  /** Copies one template part. source[i] is the opening backtick or the `}` that ends a `${`. */
  const copyTemplatePart = () => {
    const { end, opensExpr } = templateTextEnd(source, i + 1);
    copyTo(end);
    if (opensExpr) exprBraces.push(0);
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    const open = exprBraces.length - 1;
    if (char === '/' && next === '/') {
      const end = lineEndIndex(source, i);
      out += blank(source.slice(i, end));
      i = end;
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? source.length : close + 2;
      out += blank(source.slice(i, end));
      i = end;
    } else if (char === '"' || char === "'") {
      copyTo(quotedEnd(source, i));
    } else if (char === '`') {
      copyTemplatePart();
    } else if (char === '/' && startsRegex(out, controlCloseAt)) {
      const end = regexEnd(source, i);
      copyTo(end === -1 ? i + 1 : end);
    } else if (char === '(') {
      parens.push(CONTROL_KEYWORDS.has(lastWord(out)));
      copyTo(i + 1);
    } else if (char === ')') {
      const control = parens.pop() === true;
      copyTo(i + 1);
      if (control) controlCloseAt = out.length;
    } else if (char === '{' && open >= 0) {
      exprBraces[open]++;
      copyTo(i + 1);
    } else if (char === '}' && open >= 0 && exprBraces[open] === 0) {
      exprBraces.pop();
      copyTemplatePart();
    } else if (char === '}' && open >= 0) {
      exprBraces[open]--;
      copyTo(i + 1);
    } else {
      copyTo(i + 1);
    }
  }
  return out;
}

/**
 * @param {string} file
 * @param {string} source
 * @returns {Finding[]} A finding when the first line is not `// @ts-check`.
 */
export function checkTsCheckHeader(file, source) {
  const firstLine = source.replace(/^﻿/, '').split(/\r?\n/, 1)[0];
  return firstLine === '// @ts-check'
    ? []
    : [{ file, line: 1, message: 'the first line must be "// @ts-check"' }];
}

/**
 * @param {string} path Path relative to the repository root, with forward slashes.
 * @param {readonly string[]} places Folders (end in `/`) and files.
 * @returns {boolean}
 */
function isIn(path, places) {
  return places.some((place) => (place.endsWith('/') ? path.startsWith(place) : path === place));
}

/** `chrome.downloads.download(` and the same through a name for `chrome.downloads`. */
const DOWNLOAD_CALL = /\bdownloads\s*(?:\?\.|\.)\s*download\s*\(/g;
const OBJECT_URL = /\bURL\s*(?:\?\.|\.)\s*createObjectURL\s*\(/;

/**
 * Forbidden APIs in JS code. Comments are ignored, strings are not. Only some places may listen
 * for runtime messages (MESSAGE_LISTENER_PLACES), dynamic `import()` has one exact form in one
 * file (STEPS_SCRIPT), `chrome.downloads.download` needs a blob URL from the same file, and some
 * APIs are allowed in some places only (RESTRICTED_APIS).
 * @param {string} file Path relative to the repository root, with forward slashes.
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkJs(file, source) {
  const path = file.replaceAll('\\', '/');
  let code = stripComments(source);
  // The content script that loads the step-capture module may import it in this one form.
  if (path === STEPS_SCRIPT) code = code.replace(STEPS_IMPORT, blank);
  const findings = JS_RULES.flatMap(({ pattern, message }) =>
    findMatches(file, code, pattern, message),
  );
  if (!isIn(path, MESSAGE_LISTENER_PLACES)) {
    findings.push(...findMatches(file, code, MESSAGE_LISTENER_PATTERN, MESSAGE_LISTENER_MESSAGE));
  }
  for (const { pattern, allowed, message } of RESTRICTED_APIS) {
    if (!isIn(path, allowed)) findings.push(...findMatches(file, code, pattern, message));
  }
  const callFindings = [...checkRiskyCalls(code, path)];
  if (!path.startsWith(NET_DIR)) callFindings.push(...checkGlobalObjects(code));
  for (const { index, message } of callFindings) {
    findings.push({ file, line: lineAt(code, index), message });
  }
  if (!OBJECT_URL.test(code)) {
    findings.push(
      ...findMatches(
        file,
        code,
        DOWNLOAD_CALL,
        'chrome.downloads.download needs a URL from URL.createObjectURL() in the same file',
      ),
    );
  }
  return findings;
}

/** File types in server/ that the server rules scan. */
export const SERVER_EXTENSIONS = Object.freeze(['.js', '.mjs', '.cjs']);

/**
 * The simple rules for the server code in server/ (a Cloudflare Worker, plain JS modules): no
 * `eval`, no `new Function`, and no `http://` text (comments and strings included). The
 * extension rules (no fetch, no innerHTML, the `@ts-check` header) do not apply there. Tests in
 * `server/test/` may use `http://`, because they start a local server on `http://127.0.0.1`.
 * The stricter rule for `server/src/` and `server/public/` (no URL text at all) is in
 * `server/test/policy.test.js`.
 * @param {string} file Path relative to the repository root, with forward slashes.
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkServerFile(file, source) {
  const code = stripComments(source);
  const isTest = file.replaceAll('\\', '/').startsWith('server/test/');
  return [
    ...findMatches(file, code, /\beval\s*\(/g, 'eval() is forbidden'),
    ...findMatches(
      file,
      code,
      /\bnew\s+Function\b|\bFunction\s*\(/g,
      'the Function constructor is forbidden',
    ),
    ...(isTest
      ? []
      : findMatches(file, source, /http:\/\//gi, 'http:// URLs are forbidden: use https://')),
  ];
}

/**
 * `http://` or `https://` anywhere, comments and strings included.
 * @param {string} file
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkRemoteUrls(file, source) {
  return findMatches(
    file,
    source,
    /https?:\/\//gi,
    `http(s):// URLs are forbidden: ${NO_NETWORK_HINT}`,
  );
}

/**
 * Inline code, event handlers, `javascript:` URLs and non-module scripts in HTML.
 * The extension pages CSP blocks them, and this check finds them before the browser does.
 * HTML comments are ignored. Character references in attribute values are not decoded.
 * @param {string} file
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkHtml(file, source) {
  const html = source.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  // A tag name, then attributes. Quoted values may contain `>`.
  const tags = html.matchAll(/<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g);
  /** @type {Finding[]} */
  const findings = [];
  for (const tag of tags) {
    const name = (tag[1] ?? '').toLowerCase();
    const attributes = parseAttributes(tag[2] ?? '');
    const line = lineAt(html, tag.index);
    /** @param {string} message */
    const add = (message) => findings.push({ file, line, message });

    if (name === 'script') {
      if (!attributes.has('src')) add('inline <script> is forbidden: use a module file');
      if ((attributes.get('type') ?? '').trim().toLowerCase() !== 'module') {
        add('<script> must have type="module"');
      }
    }
    if (name === 'style') add('<style> is forbidden: use a stylesheet file');
    for (const [attribute, value] of attributes) {
      if (attribute === 'style') add('style="..." attribute is forbidden: use a stylesheet file');
      if (/^on[a-z]/.test(attribute)) add(`${attribute}="..." handler is forbidden`);
      // Browsers ignore tabs, line breaks and spaces inside the scheme.
      if (/^javascript:/i.test(value.replace(/[\u0000- ]/g, ''))) {
        add('javascript: URLs are forbidden');
      }
    }
  }
  return findings;
}

/**
 * @param {string} text The part of a tag after its name.
 * @returns {Map<string, string>} Attribute values by lower-case name. The first one wins.
 */
function parseAttributes(text) {
  const attributes = new Map();
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of text.matchAll(pattern)) {
    const name = (match[1] ?? '').toLowerCase();
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

/**
 * `@import` and remote `url()` in CSS. CSS comments are ignored.
 * @param {string} file
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkCss(file, source) {
  const css = source.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, blank);
  return [
    ...findMatches(file, css, /@import\b/gi, '@import is forbidden: the CSP allows own files only'),
    // Also protocol-relative URLs (//host), which the generic http(s):// rule does not see.
    ...findMatches(file, css, /url\(\s*["']?\s*(?:https?:)?\/\//gi, 'remote url() is forbidden'),
  ];
}

/**
 * Scripts, foreign content, handlers, `javascript:` URLs and references to other files in SVG.
 * The xmlns declarations are namespace names, not requests, so they are ignored.
 * @param {string} file
 * @param {string} source
 * @returns {Finding[]}
 */
export function checkSvg(file, source) {
  const svg = source
    .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/\sxmlns(?::[\w-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/g, blank);
  /** @type {Finding[]} */
  const findings = [];
  const tags = svg.matchAll(/<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g);
  for (const tag of tags) {
    const name = (tag[1] ?? '').toLowerCase();
    const attributes = parseAttributes(tag[2] ?? '');
    const line = lineAt(svg, tag.index);
    /** @param {string} message */
    const add = (message) => findings.push({ file, line, message });
    if (name === 'script') add('<script> is forbidden in SVG');
    if (name === 'foreignobject') add('<foreignObject> is forbidden in SVG');
    if (name === 'style') add('<style> is forbidden in SVG: use attributes or a stylesheet file');
    for (const [attribute, value] of attributes) {
      if (/^on[a-z]/.test(attribute)) add(`${attribute}="..." handler is forbidden`);
      // Browsers ignore tabs, line breaks and spaces inside the scheme.
      if (/^javascript:/i.test(value.replace(/[\u0000- ]/g, ''))) {
        add('javascript: URLs are forbidden');
      }
      if (/^(?:xlink:)?href$/.test(attribute) && !value.trim().startsWith('#')) {
        add(`${attribute} may point only inside the file (#id) in SVG`);
      }
    }
  }
  findings.push(...findMatches(file, svg, /<!ENTITY\b/gi, 'XML entity declarations are forbidden'));
  findings.push(...checkRemoteUrls(file, svg));
  return findings;
}

/**
 * Fails for every file that the package would ship from src/ and that no rule scans, so a file
 * cannot reach the zip unchecked (a `.json`, a `.wasm`, or a stray `.DS_Store`).
 * @param {string[]} files Paths relative to the repository root, with forward slashes. The files
 *   under src/ that go into the zip (declaration files do not).
 * @returns {Finding[]}
 */
export function checkPackagedFileTypes(files) {
  return files
    .filter((file) => !SCANNED_EXTENSIONS.includes(extname(file).toLowerCase()))
    .map((file) => ({
      file,
      line: 1,
      message:
        `the package would ship this file type, but the policy does not scan it: remove the ` +
        `file, or add a scanner for ${extname(file) || 'files without an extension'}`,
    }));
}

/**
 * Whether the package ships a file of src/. Declaration files are only for the type check, and a
 * README.md only explains a folder to the developer.
 * @param {string} file Path relative to the repository root, with forward slashes.
 * @returns {boolean}
 */
export function isPackagedSourceFile(file) {
  return !file.endsWith('.d.ts') && !file.endsWith('/README.md');
}

/**
 * Runs every rule that applies to one file under src/.
 * @param {string} file Path relative to the repository root, with forward slashes.
 * @param {string} source
 * @returns {Finding[]} Empty for file types that are not scanned.
 */
export function checkSourceFile(file, source) {
  switch (extname(file).toLowerCase()) {
    case '.js':
    case '.mjs':
      return [
        ...checkTsCheckHeader(file, source),
        ...checkJs(file, source),
        ...checkRemoteUrls(file, source),
      ];
    case '.html':
      return [...checkHtml(file, source), ...checkRemoteUrls(file, source)];
    case '.css':
      return [...checkCss(file, source), ...checkRemoteUrls(file, source)];
    case '.svg':
      return checkSvg(file, source);
    default:
      return [];
  }
}

/**
 * Extension-relative paths that the manifest points to (icons, service worker, pages).
 * @param {JsonObject} manifest
 * @returns {string[]} Without duplicates, in manifest order.
 */
export function manifestReferencedFiles(manifest) {
  /** @param {unknown} icons A path, or an object whose values are paths. @returns {unknown[]} */
  const iconPaths = (icons) => {
    if (typeof icons === 'string') return [icons];
    return icons !== null && typeof icons === 'object' ? Object.values(icons) : [];
  };
  const references = [
    ...iconPaths(manifest.icons),
    ...iconPaths(manifest.action?.default_icon),
    manifest.action?.default_popup,
    manifest.background?.service_worker,
    manifest.options_ui?.page,
    manifest.options_page,
  ];
  const paths = references.filter((path) => typeof path === 'string' && path !== '');
  return [...new Set(paths)];
}

/**
 * Compares the manifest with the reviewed baseline and the rules for the manifest.
 * @param {JsonObject} manifest
 * @param {Baseline} baseline
 * @param {(path: string) => boolean} exists Tells whether an extension-relative file exists.
 * @returns {Finding[]}
 */
export function checkManifest(manifest, baseline, exists) {
  /** @type {Finding[]} */
  const findings = [];
  /** @param {string} message */
  const add = (message) => findings.push({ file: MANIFEST_FILE, line: 1, message });

  if (manifest.manifest_version !== 3) add('manifest_version must be 3');
  if (manifest.background?.type !== 'module') add('background.type must be "module"');
  if (isObject(manifest.background) && Object.hasOwn(manifest.background, 'scripts')) {
    add('"background.scripts" is forbidden: the only background code is "service_worker"');
  }
  if (manifest.incognito !== REQUIRED_INCOGNITO) {
    add(`"incognito" must be "${REQUIRED_INCOGNITO}": captures must not run in private windows`);
  }

  const permissions = toStrings(manifest.permissions).sort();
  const reviewed = toStrings(baseline.permissions);
  if (permissions.join('\n') !== reviewed.join('\n')) {
    add(
      `permissions must equal the baseline [${reviewed.join(', ')}] but are ` +
        `[${permissions.join(', ')}]. Change the baseline only after a security review.`,
    );
  }
  if (manifest.content_security_policy?.extension_pages !== baseline.csp) {
    add('content_security_policy.extension_pages must equal the baseline CSP');
  }
  for (const key of FORBIDDEN_MANIFEST_KEYS) {
    if (Object.hasOwn(manifest, key)) add(`"${key}" is forbidden`);
  }
  if (Object.hasOwn(manifest, 'optional_host_permissions')) {
    const reviewedHosts = baseline.optionalHostPermissions;
    if (
      reviewedHosts === undefined ||
      !sameStrings(manifest.optional_host_permissions, reviewedHosts)
    ) {
      add(
        '"optional_host_permissions" must equal the baseline ' +
          `[${(reviewedHosts ?? []).join(', ')}]: the extension may only ask for all pages, once, ` +
          'at run time',
      );
    }
  }
  if (Object.hasOwn(manifest, 'web_accessible_resources')) {
    for (const message of checkWebAccessibleResources(
      manifest.web_accessible_resources,
      baseline.webAccessibleResources,
    )) {
      add(message);
    }
  }
  for (const path of manifestReferencedFiles(manifest)) {
    if (!exists(path)) add(`the file "${path}" is referenced but missing`);
  }
  return findings;
}

/**
 * @param {unknown} actual
 * @param {readonly string[]} expected
 * @returns {boolean} True when `actual` is a list with the same strings, in any order.
 */
function sameStrings(actual, expected) {
  if (!Array.isArray(actual) || actual.some((item) => typeof item !== 'string')) return false;
  return actual.length === expected.length && [...actual].sort().join('\n') === [...expected].sort().join('\n');
}

/**
 * `web_accessible_resources` may have exactly the entries of the baseline: the frames, the
 * components and the three pure modules that the page scripts import, for `<all_urls>`, with
 * `use_dynamic_url: true` (a page cannot guess the URL, so it cannot embed a frame itself).
 * @param {unknown} actual The manifest value.
 * @param {WebAccessibleEntry[]|undefined} reviewed The baseline value.
 * @returns {string[]} Messages, empty when it is the reviewed value.
 */
function checkWebAccessibleResources(actual, reviewed) {
  const key = '"web_accessible_resources"';
  if (reviewed === undefined) return [`${key} is forbidden`];
  if (!Array.isArray(actual) || actual.length !== reviewed.length) {
    return [`${key} must have exactly the ${reviewed.length} entry of the baseline`];
  }
  /** @type {string[]} */
  const messages = [];
  reviewed.forEach((entry, index) => {
    const found = actual[index];
    if (!isObject(found)) {
      messages.push(`${key} entry ${index + 1} must be an object`);
      return;
    }
    if (found['use_dynamic_url'] !== true) {
      messages.push(`${key} must have "use_dynamic_url": true`);
    }
    if (!sameStrings(found['resources'], entry.resources)) {
      messages.push(`${key} "resources" must equal the baseline list`);
    }
    if (!sameStrings(found['matches'], entry.matches)) {
      messages.push(`${key} "matches" must equal the baseline (${entry.matches.join(', ')})`);
    }
    const extra = Object.keys(found).filter(
      (name) => name !== 'resources' && name !== 'matches' && name !== 'use_dynamic_url',
    );
    if (extra.length > 0) messages.push(`${key} must not have ${extra.join(', ')}`);
  });
  return messages;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null;
}

/** @param {unknown} value @returns {string[]} A copy, or an empty list for a non-array. */
function toStrings(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

/** The folder of vendored third-party files, and the list of the SHA-256 of every one. */
export const VENDOR_DIR = 'vendor';
export const VENDOR_CHECKSUMS_FILE = 'vendor/CHECKSUMS';

/**
 * Vendored files are not scanned by the JS rules (they are third-party code), so each one must be
 * a reviewed, pinned file: its SHA-256 is in `vendor/CHECKSUMS`. Any other file in `vendor/` fails.
 * `CHECKSUMS` has one `<64 hex characters>  <file name>` line per file (the output of
 * `sha256sum`), and `#` starts a comment line.
 * @param {{ file: string, sha256: string }[]} files Every file in `vendor/` except `CHECKSUMS`:
 *   the path relative to the repository root (`vendor/x.js`) and the SHA-256 (hex) of its bytes.
 * @param {string|null} checksums The text of `vendor/CHECKSUMS`, or null when the file is missing.
 * @returns {Finding[]}
 */
export function checkVendor(files, checksums) {
  /** @type {Finding[]} */
  const findings = [];
  /** @type {Map<string, string>} */
  const listed = new Map();
  (checksums ?? '').split(/\r?\n/).forEach((line, index) => {
    const text = line.trim();
    if (text === '' || text.startsWith('#')) return;
    const match = /^([0-9a-fA-F]{64}) [ *]([^\s/\\][^\s]*)$/.exec(text);
    if (match === null) {
      findings.push({
        file: VENDOR_CHECKSUMS_FILE,
        line: index + 1,
        message: 'a line must be "<64 hex characters>  <file name>" (the sha256sum format)',
      });
    } else if (listed.has(`${VENDOR_DIR}/${match[2]}`)) {
      findings.push({
        file: VENDOR_CHECKSUMS_FILE,
        line: index + 1,
        message: `${match[2]} is listed twice`,
      });
    } else {
      listed.set(`${VENDOR_DIR}/${match[2]}`, (match[1] ?? '').toLowerCase());
    }
  });
  const present = new Set(files.map((entry) => entry.file));
  for (const { file, sha256 } of files) {
    const expected = listed.get(file);
    if (expected === undefined) {
      findings.push({
        file,
        line: 1,
        message: `${file} is not listed in ${VENDOR_CHECKSUMS_FILE}: only reviewed, pinned files may be vendored`,
      });
    } else if (expected !== sha256.toLowerCase()) {
      findings.push({
        file,
        line: 1,
        message: `${file} does not match its SHA-256 in ${VENDOR_CHECKSUMS_FILE}`,
      });
    }
  }
  for (const file of listed.keys()) {
    if (!present.has(file)) {
      findings.push({
        file: VENDOR_CHECKSUMS_FILE,
        line: 1,
        message: `${file} is listed but missing`,
      });
    }
  }
  return findings;
}

/**
 * @param {Finding} finding
 * @returns {string} `file:line: message`
 */
export function formatFinding({ file, line, message }) {
  return `${file}:${line}: ${message}`;
}
