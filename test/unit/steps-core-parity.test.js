// @ts-check
/**
 * `src/page/steps-core.js` carries its own copy of the redaction and selector rules of
 * `src/lib/redact.js` and `src/lib/selectors.js`: with `use_dynamic_url`, Chrome refuses imports
 * inside the web-accessible module that content scripts load. The copies are the blocks between
 * the "shared rules" markers; this test fails when a block differs by a single character, and
 * checks that both sides give the same answers.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as core from '../../src/page/steps-core.js';
import * as redact from '../../src/lib/redact.js';
import * as selectors from '../../src/lib/selectors.js';

/** @param {string} file @returns {string[]} */
function sharedBlocks(file) {
  const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  return [...text.matchAll(/\/\/ ---- shared rules: begin[^\n]*\n([\s\S]*?)\/\/ ---- shared rules: end ----\n/g)].map((m) => m[1] ?? '');
}

test('the shared rule blocks in steps-core.js are verbatim copies of src/lib/redact.js and src/lib/selectors.js', () => {
  const coreBlocks = sharedBlocks('src/page/steps-core.js');
  const [redactBlock] = sharedBlocks('src/lib/redact.js');
  const [selectorBlock] = sharedBlocks('src/lib/selectors.js');
  assert.equal(coreBlocks.length, 2);
  assert.ok(redactBlock && redactBlock.length > 1000);
  assert.equal(coreBlocks[0], redactBlock);
  assert.equal(coreBlocks[1], selectorBlock);
});

/** @type {import('../../src/lib/redact.js').FieldInfo[]} */
const FIELDS = [
  { tag: 'input', type: 'password', name: 'pw', classes: [], attributes: [] },
  { tag: 'input', type: 'text', autocomplete: 'cc-number', name: 'cardholder-data', classes: [], attributes: [] },
  { tag: 'input', type: 'text', name: 'card_number' },
  { tag: 'input', type: 'text', name: 'cardNo' },
  { tag: 'input', type: 'text', name: 'security_code' },
  { tag: 'input', type: 'text', label: 'Recovery phrase' },
  { tag: 'input', type: 'text', name: 'note', id: 'note', label: 'Note', classes: [], attributes: [] },
  { tag: 'input', type: 'text', name: 'project', label: 'Acme project', classes: [], attributes: [] },
];
const WORDS = [[], ['acme'], ['Project']];
const VALUES = [
  '', 'hello', 'Ship it on Monday', 'jane@example.com', '4242 4242 4242 4242', '123', 'sk_live_51HxQyTKrC9Rm2vXQ',
  'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', 'API_KEY=sk_live_51Habcdefghijklmnop',
  'card 4111 1111 1111 1111 exp 12/27 cvc 123', 'Signed in as bob@corp.com', 'Acme rocks',
];
const URLS = [
  'https://example.com/a?b=1', 'https://x.io/p?token=s3cr3t&page=2#frag', 'https://app.example/reset-password/Qm9iU2VjcmV0UmVzZXRUb2tlbg',
  'https://app.example/go?next=%2Fcb%3Faccess_token%3DSECRET123', 'https://app.example/cb#code=4%2F0AbcDEF&state=xyz', 'not a url',
];

test('the page copy gives the same answers as src/lib for fields, values, texts, links and class names', () => {
  for (const info of FIELDS) {
    for (const words of WORDS) assert.equal(core.isPrivateField(/** @type {any} */ (info), words), redact.isPrivateField(info, words));
  }
  for (const value of VALUES) {
    for (const words of WORDS) {
      for (const fieldName of ['', 'security code']) {
        const o = { hideEmails: true, words, fieldName };
        assert.equal(core.classifyValue(value, o), redact.classifyValue(value, o), value);
        assert.deepEqual(core.redactText(value, o), redact.redactText(value, o), value);
        assert.deepEqual(core.redactTyped(value, o), redact.redactTyped(value, o), value);
      }
    }
  }
  for (const url of URLS) assert.equal(core.cleanUrl(url), redact.cleanUrl(url), url);
  for (const t of ['css-1x2y3z', 'btn-primary', 'a8f3k2', 'sc-bdVaJa', 'save-button']) {
    assert.equal(core.isGeneratedToken(t), redact.isGeneratedToken(t), t);
    assert.equal(core.isStableClass(t), selectors.isStableClass(t), t);
  }
});

test('text cut off by Stop: an unfinished address or number at its end is hidden', () => {
  for (const [value, want] of [
    ['pat.smith@example', '[hidden]'],
    ['mail pat@', 'mail [hidden]'],
    ['4111 1111 1111', '[hidden]'],
    ['card 123-45-67', 'card [hidden]'],
    ['Room 12345', 'Room 12345'],
    ['Silver otter', 'Silver otter'],
    ['pat@example.com wrote', 'pat@example.com wrote'],
  ]) assert.equal(core.hideUnfinished(String(value)), want);
});
