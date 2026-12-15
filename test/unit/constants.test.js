// @ts-check
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PATHS } from '../../src/shared/constants.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

test('every path in PATHS exists', () => {
  for (const path of Object.values(PATHS).flat()) {
    assert.ok(existsSync(join(ROOT, path)), `${path} is missing`);
  }
});

test('the manifest and package.json have the same version', async () => {
  const { default: manifest } = await import('../../manifest.json', { with: { type: 'json' } });
  const { default: pkg } = await import('../../package.json', { with: { type: 'json' } });
  assert.equal(manifest.version, pkg.version);
});

test('the paths of the manifest are the paths in PATHS', async () => {
  const { default: manifest } = await import('../../manifest.json', { with: { type: 'json' } });
  assert.equal(manifest.background.service_worker, PATHS.serviceWorker);
  assert.equal(manifest.action.default_popup, PATHS.popup);
  assert.equal(manifest.options_page, PATHS.options);
});

test('every HTML entry page links the three style sheets and one module script', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const [name, path] of Object.entries(PATHS)) {
    if (!path.endsWith('.html')) continue;
    const html = await readFile(join(ROOT, path), 'utf8');
    assert.match(html, /<title>[^<]+<\/title>/, `${name}: title`);
    for (const sheet of ['tokens', 'base', 'shuttle']) {
      assert.match(html, new RegExp(`<link rel="stylesheet" href="(?:\\.\\./)+ui/${sheet}\\.css"`), `${name}: ${sheet}.css`);
    }
    assert.equal(html.match(/<script type="module" src="[^"]+\.js"><\/script>/g)?.length, 1, `${name}: script`);
    const script = /<script type="module" src="\.\/([^"]+)"/.exec(html)?.[1] ?? '';
    assert.ok(existsSync(join(ROOT, path, '..', script)), `${name}: ${script} exists`);
  }
});

test('the badge colors are the light-theme values of the tokens (the first declaration of each token)', async () => {
  const { readFile } = await import('node:fs/promises');
  const { BADGE_COLORS } = await import('../../src/shared/constants.js');
  const css = await readFile(join(ROOT, 'src/ui/tokens.css'), 'utf8');
  /** @param {string} token */
  const value = (token) => new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1];
  assert.equal(BADGE_COLORS.recStrong, value('rec-strong'));
  assert.equal(BADGE_COLORS.accentText, value('accent-text'));
  assert.equal(BADGE_COLORS.muted, value('muted'));
  assert.equal(BADGE_COLORS.danger, value('danger'));
});

test('limits and sizes are the values of section 16.3', async () => {
  const c = await import('../../src/shared/constants.js');
  assert.equal(c.PART_SIZE, 8_388_608);
  assert.equal(c.MAX_DURATION_MS, 7_200_000);
  assert.deepEqual({ ...c.QUALITY.standard }, { width: 1280, height: 720, bps: 700_000 });
  assert.deepEqual({ ...c.QUALITY.high }, { width: 1920, height: 1080, bps: 1_200_000 });
  assert.deepEqual({ ...c.QUALITY.highest }, { width: 3840, height: 2160, bps: 4_000_000 });
  assert.equal(c.AUDIO_BPS, 64_000);
  assert.deepEqual({ ...c.BUBBLE_DIAMETER }, { S: 0.14, M: 0.2, L: 0.28 });
  assert.equal(c.MIME_PREFERENCE[0], 'video/webm;codecs=avc1.640028,opus');
  assert.equal(c.MIME_PREFERENCE[1], 'video/mp4;codecs=avc1.640028,mp4a.40.2');
  assert.equal(c.PASSWORD_ALPHABET.length, 31);
  assert.ok(Object.isFrozen(c.PATHS) && Object.isFrozen(c.RESTRICTED_SCHEMES));
});

test('APP_VERSION equals the manifest version', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(new URL('../../manifest.json', import.meta.url), 'utf8'));
  const { APP_VERSION } = await import('../../src/shared/constants.js');
  assert.equal(APP_VERSION, manifest.version);
});
