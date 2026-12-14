// @ts-check
/**
 * Renders the toolbar icons icons/icon-<size>.png from the logo SVGs, with Playwright's
 * Chromium. Each size has its own drawing, on a grid that keeps edges sharp at that size (as
 * Spool does): logo-16.svg for 16 px, logo-32.svg for 32 px, logo.svg for 48 and 128 px.
 *
 * Playwright is not a dependency of this repo. The script finds it in this order: the repo's
 * own node_modules, then NODE_PATH. Example:
 *   NODE_PATH=/path/to/node_modules node scripts/make-icons.mjs
 * If the headless shell is missing, it falls back to the full Chromium build Playwright
 * installed. It never downloads anything.
 */

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const ICON_DIR = join(ROOT, 'icons');
const SOURCES = { 16: 'logo-16.svg', 32: 'logo-32.svg', 48: 'logo.svg', 128: 'logo.svg' };

/** @returns {Promise<import('playwright').BrowserType>} */
async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch {
    const require = createRequire(join(ROOT, 'package.json'));
    return require('playwright').chromium;
  }
}

const chromium = await loadChromium();
let browser;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ channel: 'chromium' });
}

const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
// The first capture of a new headless page can fail on Windows; take a throwaway one.
for (let i = 0; i < 3; i++) {
  try {
    await page.screenshot({ timeout: 5000 });
    break;
  } catch {}
}

for (const [size, file] of Object.entries(SOURCES)) {
  const svg = readFileSync(join(ICON_DIR, file)).toString('base64');
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}img{display:block}</style><img id="i" width="${size}" height="${size}" src="data:image/svg+xml;base64,${svg}">`,
  );
  await page.locator('#i').evaluate((img) => /** @type {HTMLImageElement} */ (img).decode());
  const png = await page.locator('#i').screenshot({ omitBackground: true });
  writeFileSync(join(ICON_DIR, `icon-${size}.png`), png);
  console.log(`icons/icon-${size}.png: ${png.length} bytes`);
}

await browser.close();
