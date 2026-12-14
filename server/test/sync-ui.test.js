// @ts-check
/** The committed design-system copies in public/assets/v1 match the extension's src/ui and icons. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drift, transformCss, buildOutputs, assetVersion, versionModule } from '../scripts/sync-ui.mjs';

test('public/assets/v1 copies match src/ui/*.css and icons/*.svg (run: node scripts/sync-ui.mjs)', () => {
  assert.deepEqual(drift(), []);
});

test('icon URLs are rewritten for /assets/v1/ and every icon the CSS uses is copied', () => {
  assert.equal(transformCss('x.css', '.a{mask:url(../../icons/lock.svg)}').split('\n')[1], '.a{mask:url(icons/lock.svg)}');
  const out = buildOutputs();
  for (const name of ['tokens.css', 'base.css', 'shuttle.css']) {
    const css = /** @type {string} */ (out.get(name));
    assert.doesNotMatch(css, /\.\.\/\.\.\/icons\//);
    for (const m of css.matchAll(/url\(icons\/([a-z0-9-]+\.svg)\)/g)) assert.ok(out.has(`icons/${m[1]}`), m[1]);
  }
  for (const icon of ['lock', 'agent', 'download', 'search', 'copy', 'close', 'chevron-down', 'external', 'link', 'calendar-expiry', 'timer', 'warning', 'glyph', 'logo']) {
    assert.ok(out.has(`icons/${icon}.svg`), icon);
  }
});

test('L3: the asset version changes with any served file and ignores line endings', () => {
  const files = new Map([['viewer.js', 'export const a = 1;\n'], ['icons/lock.svg', '<svg/>']]);
  const v = assetVersion(files);
  assert.match(v, /^[0-9a-f]{12}$/);
  assert.equal(assetVersion(new Map([['icons/lock.svg', '<svg/>'], ['viewer.js', 'export const a = 1;\r\n']])), v);
  assert.notEqual(assetVersion(new Map([...files, ['viewer.js', 'export const a = 2;\n']])), v, 'a fix to viewer.js gets a new address');
  assert.notEqual(assetVersion(new Map([...files, ['viewer.css', '']])), v);
  assert.match(versionModule(v), new RegExp(`^export const ASSET_VERSION = '${v}';$`, 'm'));
});
