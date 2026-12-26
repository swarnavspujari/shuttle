// @ts-check
/**
 * Builds the extension copy that the end-to-end tests load.
 *
 * The production files are never changed. This script copies `manifest.json`, `icons/`, `vendor/` and `src/`
 * to a temporary folder and patches only the copy:
 *
 *  - The name is "Shuttle TEST BUILD - do not install (v<version>-e2e)", and the short name and the
 *    toolbar title say the same, so a wrong click in "Load unpacked" cannot give a person this
 *    build by accident.
 *  - `version_name` is "<version>-e2e-test".
 *  - A marker file, `.shuttle-e2e-build`, sits in the root of the copy.
 *  - Icon files that do not exist yet are dropped from the copy's manifest, so the smoke test also
 *    runs before the icons are in the repository. The real manifest is not touched, and
 *    `npm run policy` and `npm run package` still fail when an icon is missing.
 *
 * The folder is below `os.tmpdir()`, in `shuttle-e2e/build-<random>`, never in the repository. A
 * build in the default folder is deleted when the process that built it exits. A build in a folder
 * that the caller named (`outDir`) stays, and an existing folder is replaced only when it has the
 * marker file of an earlier test build.
 *
 * Feature specs that need hooks in the service worker add them here, to the copy, never to `src/`
 * (the policy check forbids the names of test hooks in `src/`). For the recorder specs the copy
 * also gets:
 *
 *  - A `key` (made per build), so the extension ID is known before Chromium starts. The fixtures
 *    pass it to `--allowlisted-extension-id`, which lets `chrome.tabCapture` capture a tab without
 *    a click on the toolbar button (Playwright cannot click it).
 *  - All-pages access (`host_permissions: ["<all_urls>"]`, unless `allSites: false`) and `connect-src
 *    http://127.0.0.1:*` in its CSP.
 *  - `LOCAL_HTTP_PORTS` in `src/lib/urls.js` set to any port (the real build allows only the one
 *    port of the CSP).
 *  - The files in `e2e/copy/src/`: inert pages whose sender kind is "popup" or "recorder" and the
 *    offscreen test hooks (`e2e-hooks.js`, added to offscreen.html).
 *  - `e2e-folder.js` in the pages that use the owner's folder: a folder in the origin private file
 *    system stands in for the picked one.
 */

import crypto from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Repository root. */
export const REPO_ROOT = path.resolve(HERE, '..');
/** Parent of the build folders: below the temporary folder of the OS, outside the repository. */
export const BUILD_PARENT = path.join(os.tmpdir(), 'shuttle-e2e');
/** Environment variable that carries the built folder from the global setup to the workers. */
export const EXTENSION_DIR_ENV = 'SHUTTLE_E2E_EXTENSION_DIR';
/** The start of the name of every test build. */
export const TEST_BUILD_NAME = 'Shuttle TEST BUILD - do not install';
/** A file in the root of a test build. A folder without it is not replaced (see buildExtension). */
export const BUILD_MARKER_FILE = '.shuttle-e2e-build';
/** Environment variable that carries the extension ID of the test build to the workers. */
export const EXTENSION_ID_ENV = 'SHUTTLE_E2E_EXTENSION_ID';
/** Files that go into the copy only (test pages, hooks, a stand-in network client). */
const COPY_DIR = path.join(HERE, 'copy');

/**
 * The extension ID Chrome derives from a public key: the first 16 bytes of the SHA-256 of the
 * DER key, written with the letters a–p.
 * @param {Buffer} der
 * @returns {string}
 */
export function extensionIdOf(der) {
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/**
 * The source of `src/lib/urls.js` with the allowed local http ports widened to any port. Used for
 * the copy of the extension (here) and for the unit tests that talk to a real local server.
 * @param {string} source
 * @returns {string}
 */
export function patchLocalPorts(source) {
  const line = /export const LOCAL_HTTP_PORTS = Object\.freeze\(\[[^\]]*\]\);/;
  if (!line.test(source)) throw new Error('src/lib/urls.js has no LOCAL_HTTP_PORTS line to patch');
  return source.replace(line, "export const LOCAL_HTTP_PORTS = Object.freeze(['*']);");
}

/**
 * Adds the recorder test support to the copy in `dir` (see the file comment).
 * @param {string} dir
 * @param {Record<string, any>} manifest Patched in place.
 * @param {boolean} allSites Grant `<all_urls>` in the copy.
 * @returns {Promise<string>} The extension ID of the copy.
 */
async function addRecorderSupport(dir, manifest, allSites) {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = /** @type {Buffer} */ (publicKey.export({ type: 'spki', format: 'der' }));
  manifest.key = der.toString('base64');
  // All-pages access, as if the user allowed it at the first Record (contracts 3.6): page UI and
  // steps on the fixture pages, and captureVisibleTab for step screenshots (it needs `<all_urls>`
  // or activeTab, and a test cannot click the toolbar button). The popup specs build without it
  // (`allSites: false`), because they test the ask.
  manifest.host_permissions = allSites ? ['<all_urls>'] : ['http://127.0.0.1/*'];
  const csp = manifest.content_security_policy?.extension_pages;
  if (typeof csp === 'string') {
    manifest.content_security_policy.extension_pages = csp.replace('connect-src ', 'connect-src http://127.0.0.1:* ');
  }

  // The tests' servers listen on random local ports, so the copy accepts any port for plain http
  // on the two local hosts (the CSP above is widened the same way). The real file keeps the one
  // development port of the real CSP.
  const urlsFile = path.join(dir, 'src', 'lib', 'urls.js');
  await writeFile(urlsFile, patchLocalPorts(await readFile(urlsFile, 'utf8')));

  await cp(path.join(COPY_DIR, 'src'), path.join(dir, 'src'), { recursive: true });
  const offscreenHtml = path.join(dir, 'src', 'offscreen', 'offscreen.html');
  const html = await readFile(offscreenHtml, 'utf8');
  await writeFile(
    offscreenHtml,
    html.replace('</head>', '    <script type="module" src="./e2e-hooks.js"></script>\n  </head>'),
  );
  for (const page of ['options/options', 'review/review', 'library/library', 'offscreen/offscreen']) {
    const file = path.join(dir, 'src', `${page}.html`);
    const source = await readFile(file, 'utf8');
    // First, so it runs before the page's own module.
    await writeFile(file, source.replace(/<head>/, '<head>\n    <script type="module" src="../ui/e2e-folder.js"></script>'));
  }
  return extensionIdOf(der);
}

/**
 * @param {Record<string, any>} manifest
 * @returns {string[]} Icon paths of the manifest (extension-relative).
 */
function iconPaths(manifest) {
  return [manifest.icons, manifest.action?.default_icon]
    .filter((icons) => icons !== null && typeof icons === 'object')
    .flatMap((icons) => Object.values(icons))
    .map(String);
}

/**
 * Drops `icons` and `action.default_icon` entries whose file is missing in the repository.
 * @param {Record<string, any>} manifest Patched in place.
 */
function dropMissingIcons(manifest) {
  /** @param {Record<string, string> | undefined} icons @returns {Record<string, string> | undefined} */
  const present = (icons) => {
    if (icons === undefined) return undefined;
    const kept = Object.entries(icons).filter(([, file]) => existsSync(path.join(REPO_ROOT, file)));
    return kept.length > 0 ? Object.fromEntries(kept) : undefined;
  };
  if (manifest.icons) {
    const kept = present(manifest.icons);
    if (kept) manifest.icons = kept;
    else delete manifest.icons;
  }
  if (manifest.action?.default_icon) {
    const kept = present(manifest.action.default_icon);
    if (kept) manifest.action.default_icon = kept;
    else delete manifest.action.default_icon;
  }
}

/**
 * @param {{ outDir?: string, allSites?: boolean }} [options] `outDir`: build into this folder, and
 *   keep it. `allSites` (default true): the copy has all-pages access.
 * @returns {Promise<{ dir: string, extensionId: string }>} The folder of the built copy and its ID.
 */
export async function buildExtension({ outDir, allSites = true } = {}) {
  const manifest = JSON.parse(await readFile(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
  const version = String(manifest.version);

  /** @type {string} */
  let dir;
  if (outDir) {
    dir = path.resolve(outDir);
    const exists = await stat(dir).then(() => true, () => false);
    if (exists) {
      const marked = existsSync(path.join(dir, BUILD_MARKER_FILE));
      if (!marked) throw new Error(`${dir} exists and is not a test build; refusing to replace it`);
      await rm(dir, { recursive: true, force: true });
    }
    await mkdir(dir, { recursive: true });
  } else {
    await mkdir(BUILD_PARENT, { recursive: true });
    dir = await mkdtemp(path.join(BUILD_PARENT, 'build-'));
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  }

  await cp(path.join(REPO_ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
  if (existsSync(path.join(REPO_ROOT, 'vendor'))) {
    await cp(path.join(REPO_ROOT, 'vendor'), path.join(dir, 'vendor'), { recursive: true });
  }
  if (existsSync(path.join(REPO_ROOT, 'icons'))) {
    await cp(path.join(REPO_ROOT, 'icons'), path.join(dir, 'icons'), { recursive: true });
  }

  // Keep the list of icon paths only for the log line below.
  const wantedIcons = iconPaths(manifest);
  dropMissingIcons(manifest);
  const label = `${TEST_BUILD_NAME} (v${version}-e2e)`;
  manifest.name = label;
  manifest.short_name = TEST_BUILD_NAME;
  manifest.version_name = `${version}-e2e-test`;
  if (manifest.action) manifest.action.default_title = label;
  const extensionId = await addRecorderSupport(dir, manifest, allSites);
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(path.join(dir, BUILD_MARKER_FILE), `${new Date().toISOString()}\n`);

  const missing = [...new Set(wantedIcons)].filter((file) => !existsSync(path.join(REPO_ROOT, file)));
  if (missing.length > 0) {
    console.warn(`e2e build: ${missing.length} icon file(s) missing, dropped from the test copy`);
  }
  return { dir, extensionId };
}
