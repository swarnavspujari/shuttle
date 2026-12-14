// @ts-check
/**
 * The pure rules copied into src/page/steps-core.js (it cannot import src/lib in the page; see
 * the comment there). Cases from docs/product/pattern-format.md 1.4, 3.1-3.3 and user stories
 * S-11 AC7, S-12 AC1-AC2.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  classifyValue,
  cleanUrl,
  isGeneratedToken,
  isLuhn,
  isPrivateField,
  isStableClass,
} from '../../../src/page/steps-core.js';

/** @param {Partial<import('../../../src/page/steps-core.js').FieldInfo>} o */
const field = (o) => ({
  tag: 'input',
  type: 'text',
  autocomplete: '',
  name: '',
  id: '',
  label: '',
  placeholder: '',
  ariaLabel: '',
  attributes: [],
  classes: [],
  ...o,
});

test('generated ids are recognised, readable ones are kept (S-11 AC7)', () => {
  for (const id of ['r-8f3a9c2e1b', ':r1:', 'radix-12', 'ember123', 'row-12345',
    '0b8c7a52-8a51-4c3e-9d7b-0a1b2c3d4e5f']) {
    assert.equal(isGeneratedToken(id), true, id);
  }
  for (const id of ['create-bucket', 'bucket-name', 'h1', 'step2', 'email']) {
    assert.equal(isGeneratedToken(id), false, id);
  }
});

test('unstable classes are not used in CSS paths', () => {
  for (const c of ['css-1x2y3z', 'sc-bdVaJa', 'jsx-123', '_a1b2c3', 'Button__primary___a1B2c']) {
    assert.equal(isStableClass(c), false, c);
  }
  for (const c of ['btn-primary', 'card', 'nav-link']) assert.equal(isStableClass(c), true, c);
});

test('private fields by type, autocomplete, names, attributes, classes and words (S-12 AC1)', () => {
  assert.equal(isPrivateField(field({ type: 'password' })), 'password');
  assert.equal(isPrivateField(field({ autocomplete: 'current-password' })), 'password');
  assert.equal(isPrivateField(field({ autocomplete: 'new-password' })), 'password');
  for (const a of ['cc-number', 'cc-csc', 'cc-exp']) {
    assert.equal(isPrivateField(field({ autocomplete: a })), 'card', a);
  }
  assert.equal(isPrivateField(field({ autocomplete: 'one-time-code' })), 'code');
  assert.equal(isPrivateField(field({ name: 'otp' })), 'code');
  assert.equal(isPrivateField(field({ label: 'Card number' })), 'card');
  assert.equal(isPrivateField(field({ id: 'api_key' })), 'private-field');
  assert.equal(isPrivateField(field({ placeholder: 'Your SSN' })), 'private-field');
  assert.equal(isPrivateField(field({ ariaLabel: 'IBAN' })), 'private-field');
  assert.equal(isPrivateField(field({ attributes: ['data-private'] })), 'private-field');
  assert.equal(isPrivateField(field({ classes: ['fs-exclude'] })), 'private-field');
  assert.equal(isPrivateField(field({ classes: ['rr-mask'] })), 'private-field');
  assert.equal(isPrivateField(field({ label: 'Customer ref' }), ['customer']), 'custom');
  assert.equal(isPrivateField(field({ label: 'Bucket name', name: 'bucket' })), null);
});

test('private values: cards, codes, tokens, keys, emails, words (S-12 AC2)', () => {
  const o = { hideEmails: true, words: ['acme-internal'] };
  assert.equal(isLuhn('4242424242424242'), true);
  assert.equal(isLuhn('4242424242424241'), false);
  assert.equal(classifyValue('4242 4242 4242 4242', o), 'card');
  assert.equal(classifyValue('1234 5678 9012 3456', o), null);
  assert.equal(classifyValue('493817', { ...o, fieldName: 'verification code' }), 'code');
  assert.equal(classifyValue('493817', o), null);
  assert.equal(classifyValue('eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM', o), 'secret');
  for (const v of ['sk-abc', 'sk_live_51H', 'pk_live_x', 'AKIAIOSFODNN7', 'ghp_x', 'xoxb-1']) {
    assert.equal(classifyValue(v, o), 'secret', v);
  }
  assert.equal(classifyValue('a'.repeat(20) + '1'.repeat(12), o), 'secret');
  assert.equal(classifyValue('deadbeef'.repeat(4), o), 'secret');
  assert.equal(classifyValue('founder@example.com', o), 'email');
  assert.equal(classifyValue('founder@example.com', { ...o, hideEmails: false }), null);
  assert.equal(classifyValue('see ACME-internal docs', o), 'custom');
  assert.equal(classifyValue('team-videos', o), null);
});

test('URLs lose credentials, secret query values and token fragments (pattern-format 3.3)', () => {
  const out = cleanUrl('https://user:pw@example.com/a?token=abc&page=2#access_token=x');
  const u = new URL(out);
  assert.equal(u.username, '');
  assert.equal(u.password, '');
  assert.equal(u.searchParams.has('token'), false);
  assert.equal(u.searchParams.get('page'), '2');
  assert.equal(u.hash, '');
  assert.equal(cleanUrl('not a url'), ''); // src/lib/redact.js: an invalid address is dropped
});

test('the page scripts stay classic scripts and the steps core imports nothing', async () => {
  const read = (/** @type {string} */ f) => readFile(new URL(`../../../src/page/${f}`, import.meta.url), 'utf8');
  for (const file of ['host.js', 'steps.js']) {
    const code = await read(file);
    assert.doesNotMatch(code, /^\s*(import|export)\s/m, file);
  }
  const core = await read('steps-core.js');
  assert.doesNotMatch(core, /^\s*import\s/m, 'steps-core.js has no static imports');
});
