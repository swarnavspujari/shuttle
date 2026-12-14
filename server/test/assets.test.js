// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, call } from './helpers.js';
import { ASSET_BASE } from '../src/viewer/layout.js';
import { ASSET_VERSION } from '../src/viewer/asset-version.js';
import { assetVersion, servedFiles } from '../scripts/sync-ui.mjs';

test('GET /assets/{version}/{file}: allowlisted files with their types; anything else 404', async () => {
  const { env } = makeEnv();
  for (const [file, type] of [
    ['viewer.js', 'text/javascript; charset=utf-8'], ['player.js', 'text/javascript; charset=utf-8'], ['viewer.css', 'text/css; charset=utf-8'],
    ['tokens.css', 'text/css; charset=utf-8'], ['base.css', 'text/css; charset=utf-8'],
    ['shuttle.css', 'text/css; charset=utf-8'], ['icons/lock.svg', 'image/svg+xml'],
  ]) {
    const res = await call(env, 'GET', `${ASSET_BASE}/${file}`);
    assert.equal(res.status, 200, file);
    assert.equal(res.headers.get('Content-Type'), type, file);
    assert.equal(res.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
    assert.equal(await res.text(), readFileSync(new URL(`../public/assets/v1/${file}`, import.meta.url), 'utf8'));
  }
  for (const file of ['../src/index.js', 'nope.js', 'icons/NOPE.svg', 'viewer.js.map', '%2e%2e/x']) {
    const res = await call(env, 'GET', `${ASSET_BASE}/${file}`);
    assert.equal(res.status, 404, file);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal((await call(env, 'GET', '/assets/v2/viewer.js')).status, 404);
});

test('L3: assets are addressed by a content hash; the old /assets/v1/ path and other versions are 404', async () => {
  const { env } = makeEnv();
  assert.match(ASSET_VERSION, /^[0-9a-f]{12}$/);
  assert.equal(ASSET_BASE, `/assets/${ASSET_VERSION}`);
  // The hash is of what is served now (the sync-ui test also checks the generated module).
  assert.equal(assetVersion(servedFiles()), ASSET_VERSION);
  for (const path of ['/assets/v1/viewer.js', '/assets/v1/icons/lock.svg', '/assets/000000000000/viewer.js', `/assets/${ASSET_VERSION.toUpperCase()}/viewer.js`]) {
    const res = await call(env, 'GET', path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('Cache-Control'), 'no-store', path);
  }
  const page = await (await call(env, 'GET', '/')).text();
  assert.ok(!page.includes('/assets/v1/'), 'no page links the old path');
});
