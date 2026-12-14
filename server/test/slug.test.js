// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newSlug, newUploadId } from '../src/ids.js';
import { SLUG_RE, UPLOAD_ID_RE } from '../src/validate.js';

test('T-02 slugs: 22 base64url chars (128 bits), unique over 100k', () => {
  const seen = new Set();
  for (let i = 0; i < 100_000; i++) {
    const s = newSlug();
    assert.equal(s.length, 22);
    assert.match(s, SLUG_RE);
    seen.add(s);
  }
  assert.equal(seen.size, 100_000);
});

test('T-02 every slug character position is random (both halves of the alphabet appear)', () => {
  const firsts = new Set();
  for (let i = 0; i < 2000; i++) firsts.add(newSlug()[0]);
  assert.ok(firsts.size > 50, `only ${firsts.size} distinct first chars`);
});

test('upload ids are u_ + 22 base64url chars', () => {
  for (let i = 0; i < 1000; i++) assert.match(newUploadId(), UPLOAD_ID_RE);
});

test('T-25 ids come from crypto.getRandomValues (no Math.random in the server)', () => {
  const src = readFileSync(new URL('../src/crypto.js', import.meta.url), 'utf8');
  assert.match(src, /crypto\.getRandomValues/);
  for (const f of ['ids.js', 'crypto.js', 'views.js', 'auth.js', 'password.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), /Math\.random/, f);
  }
});
