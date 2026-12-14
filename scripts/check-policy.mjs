// @ts-check
/**
 * Policy check: manifest baseline and the security rules for src/ (see CONTRIBUTING.md), the
 * checksums of vendor/, plus the two simple rules for server/ (no eval or new Function, no
 * http:// text outside server/test/).
 * Prints `file:line: message` for each finding and exits with code 1 if there is any.
 * Run it with `npm run policy`.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import {
  MANIFEST_FILE,
  SCANNED_EXTENSIONS,
  SERVER_EXTENSIONS,
  VENDOR_CHECKSUMS_FILE,
  VENDOR_DIR,
  checkManifest,
  checkPackagedFileTypes,
  checkSourceFile,
  checkServerFile,
  checkSvg,
  checkVendor,
  formatFinding,
  isPackagedSourceFile,
} from './lib/policy.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const BASELINE_FILE = 'scripts/permissions-baseline.json';

/** @param {string} path Relative to the repository root. @returns {any} */
function readJson(path) {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
}

/** @param {string} path Relative to the repository root. @returns {boolean} */
function isFile(path) {
  try {
    return statSync(join(ROOT, path)).isFile();
  } catch {
    return false;
  }
}

/** @param {string} dir Relative to the repository root. @returns {string[]} Files, sorted. */
function listFiles(dir) {
  if (!existsSync(join(ROOT, dir))) return [];
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/**
 * Like listFiles, but does not enter `node_modules` and `.wrangler` (installed packages and build
 * output of the server are not reviewed source).
 * @param {string} dir Relative to the repository root.
 * @returns {string[]} Files, sorted.
 */
function listServerFiles(dir) {
  if (!existsSync(join(ROOT, dir))) return [];
  /** @type {string[]} */
  const files = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== '.wrangler') {
        files.push(...listServerFiles(path));
      }
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files.sort();
}

/**
 * Icon files that the manifest names and the repository does not have yet. Outside CI they are a
 * warning, so the first scaffold can pass `npm run check` before the icons exist. In CI (the CI
 * variable is set) they are findings. `npm run package` always fails on a missing file.
 * @type {string[]}
 */
const pendingIcons = [];

/** @param {string} path Relative to the repository root. @returns {boolean} */
function isFileOrPendingIcon(path) {
  if (isFile(path)) return true;
  if (path.startsWith('icons/') && !process.env['CI']) {
    pendingIcons.push(path);
    return true;
  }
  return false;
}

function main() {
  const findings = checkManifest(
    readJson(MANIFEST_FILE),
    readJson(BASELINE_FILE),
    isFileOrPendingIcon,
  );
  for (const path of pendingIcons) {
    console.warn(`policy: warning: ${path} is referenced but missing (an error in CI)`);
  }
  const all = listFiles('src');
  findings.push(...checkPackagedFileTypes(all.filter(isPackagedSourceFile)));
  const sources = all.filter((file) => SCANNED_EXTENSIONS.includes(extname(file).toLowerCase()));
  for (const file of sources) {
    findings.push(...checkSourceFile(file, readFileSync(join(ROOT, file), 'utf8')));
  }

  // server/ is not part of the extension. It gets its own two rules, never the extension rules.
  const serverFiles = listServerFiles('server').filter((file) =>
    SERVER_EXTENSIONS.includes(extname(file).toLowerCase()),
  );
  for (const file of serverFiles) {
    findings.push(...checkServerFile(file, readFileSync(join(ROOT, file), 'utf8')));
  }

  // vendor/ holds pinned third-party files. They are not scanned, but each must match CHECKSUMS.
  const vendorFiles = listFiles(VENDOR_DIR)
    .filter((file) => file !== VENDOR_CHECKSUMS_FILE)
    .map((file) => ({
      file,
      sha256: createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex'),
    }));
  findings.push(
    ...checkVendor(
      vendorFiles,
      isFile(VENDOR_CHECKSUMS_FILE) ? readFileSync(join(ROOT, VENDOR_CHECKSUMS_FILE), 'utf8') : null,
    ),
  );

  // The package ships icons/*.svg, so they get the SVG rules too (PNG files are data).
  const svgIcons = listFiles('icons').filter((file) => extname(file).toLowerCase() === '.svg');
  for (const file of svgIcons) findings.push(...checkSvg(file, readFileSync(join(ROOT, file), 'utf8')));

  if (findings.length === 0) {
    console.log(
      `policy: ok (manifest, ${sources.length} source files, ${svgIcons.length} svg icons and ` +
        `${serverFiles.length} server files, ${vendorFiles.length} vendored files)`,
    );
    return;
  }
  findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  for (const finding of findings) console.error(formatFinding(finding));
  console.error(`policy: ${findings.length} finding${findings.length === 1 ? '' : 's'}`);
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`policy: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
