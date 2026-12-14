// @ts-check
/** viewer.js: pure helpers, and its source rules (T-06: textContent only, no HTML sinks). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatTime, toBase64url, fromBase64url, normalizePassword } from '../public/assets/v1/viewer.js';

const SRC = readFileSync(new URL('../public/assets/v1/viewer.js', import.meta.url), 'utf8');

test('formatTime', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(7000), '0:07');
  assert.equal(formatTime(177_000), '2:57');
  assert.equal(formatTime(3_723_000), '1:02:03');
});

test('base64url round trip', () => {
  const b = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
  assert.equal(toBase64url(b), 'AAH6-_z9_v8');
  assert.deepEqual(fromBase64url(toBase64url(b)), b);
});

test('normalizePassword matches contracts 13.2', () => {
  assert.equal(normalizePassword('  K7M2-X9QP-4TFA '), 'k7m2x9qp4tfa');
});

test('T-06 viewer.js uses no HTML sinks and builds text with textContent / text nodes only', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|srcdoc|\beval\b|new\s+Func(?:tion)/);
  assert.match(code, /textContent/);
  assert.match(code, /createTextNode/);
  // Posts only the derived key: the password field has no name and is cleared before submit.
  assert.match(code, /keyInput\.value = await deriveKey\(/);
  assert.match(code, /input\.value = '';\s*form\.submit\(\)/);
});
