// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isGeneratedToken, isStableClass, rankSelectors, selectorText } from '../../../src/lib/selectors.js';
import { GOLDEN_PATTERN } from './golden.js';

/** @param {any} s */
const text = (s) => selectorText(s);

test('pattern-format 5.1 golden: step 5 candidates rank to the documented order', () => {
  const expected = /** @type {any} */ (GOLDEN_PATTERN.steps[4]).target.selectors;
  /** @type {import('../../../src/shared/types.js').SelectorCandidate[]} */
  const candidates = [
    { kind: 'xpath', xpath: '/html/body/div[1]/div/main/header/a', matches: 1 },
    { kind: 'text', value: 'Create bucket', exact: true, matches: 2, nth: 0 },
    { kind: 'css', css: 'main header > a.c_button', matches: 1 },
    { kind: 'testid', attribute: 'data-testid', value: 'r2-create-bucket', css: '[data-testid="r2-create-bucket"]', matches: 1 },
    { kind: 'role', role: 'button', name: 'Create bucket', matches: 1 },
  ];
  assert.deepEqual(rankSelectors(candidates), expected);
  assert.deepEqual(rankSelectors([...candidates].reverse()), expected);
});

test('pattern-format 5.1 golden: the other five steps keep their selectors in the documented order', () => {
  for (const step of GOLDEN_PATTERN.steps) {
    const selectors = /** @type {any} */ (step).target.selectors;
    const shuffled = [...selectors].reverse();
    assert.deepEqual(rankSelectors(shuffled), selectors, `step ${step.index}`);
  }
});

test('1.4 rule 1: role is skipped when the name is empty, text when over 80 chars or empty, label when empty', () => {
  const out = rankSelectors([
    { kind: 'role', role: 'button', name: '   ', matches: 1 },
    { kind: 'text', value: 'x'.repeat(81), exact: true, matches: 1 },
    { kind: 'text', value: '', exact: true, matches: 1 },
    { kind: 'label', value: '', matches: 1 },
    { kind: 'css', css: 'main > a', matches: 1 },
    { kind: 'xpath', xpath: '/html/body/a', matches: 1 },
  ]);
  assert.deepEqual(out.map((s) => s.kind), ['css', 'xpath']);
  assert.equal(rankSelectors([{ kind: 'text', value: 'x'.repeat(80), exact: true, matches: 1 }]).length, 1);
});

test('1.4 rule 2: generated ids and test ids are skipped', () => {
  const out = rankSelectors([
    { kind: 'id', css: '#r-8f3a9c2e1b', matches: 1 },
    { kind: 'id', css: '#:r1:', matches: 1 },
    { kind: 'id', css: '#radix-abc', matches: 1 },
    { kind: 'id', css: '#ember1234', matches: 1 },
    { kind: 'id', css: '#bucket-name', matches: 1 },
    { kind: 'testid', attribute: 'data-testid', value: '550e8400-e29b-41d4-a716-446655440000', css: '[data-testid="x"]', matches: 1 },
    { kind: 'testid', attribute: 'data-qa', value: 'save', css: '[data-qa="save"]', matches: 1 },
    { kind: 'testid', attribute: 'data-foo', value: 'save', css: '[data-foo="save"]', matches: 1 },
  ]);
  assert.deepEqual(out.map(text), ['css=[data-qa="save"]', 'css=#bucket-name']);
});

test('1.4 rule 2: css paths with generated classes are not used, stable classes are', () => {
  for (const bad of ['css-1a2b3c', 'sc-bdVaJa', 'jsx-123456', '_a1b2c', 'Button__label___x1y2z', 'item-12345']) {
    assert.equal(isStableClass(bad), false, bad);
    assert.deepEqual(rankSelectors([{ kind: 'css', css: `main .${bad} > a`, matches: 1 }]), [], bad);
  }
  for (const good of ['btn-primary', 'c_button', 'nav', 'Card']) assert.equal(isStableClass(good), true, good);
  assert.equal(isStableClass(''), false);
  assert.equal(rankSelectors([{ kind: 'css', css: 'main form > button.btn-primary', matches: 1 }]).length, 1);
  assert.equal(rankSelectors([{ kind: 'css', css: 'input[name="css-1a2b3c"]', matches: 1 }]).length, 1, 'attribute values are not classes');
  assert.equal(rankSelectors([{ kind: 'css', css: '#r-8f3a9c2e1b > a', matches: 1 }]).length, 0);
  assert.equal(rankSelectors([{ kind: 'css', css: '#bucket-name > a', matches: 1 }]).length, 1);
  assert.equal(isGeneratedToken('r-8f3a9c2e1b'), true);
});

test('1.4 rule 3: unique candidates first by rank, then non-unique (2 to 5) by rank, more than 5 dropped', () => {
  const out = rankSelectors([
    { kind: 'role', role: 'link', name: 'Docs', matches: 3, nth: 1 },
    { kind: 'text', value: 'Docs', exact: true, matches: 1 },
    { kind: 'label', value: 'Docs', matches: 6, nth: 0 },
    { kind: 'css', css: 'nav > a', matches: 1 },
    { kind: 'id', css: '#docs', matches: 5, nth: 4 },
  ]);
  assert.deepEqual(out.map(text), ['text="Docs"', 'css=nav > a', 'role=link[name="Docs"]', 'css=#docs']);
  assert.deepEqual(out.map((s) => [s.matches, s.nth]), [[1, undefined], [1, undefined], [3, 1], [5, 4]]);
});

test('1.4 rule 3: a candidate that matched nothing is dropped', () => {
  assert.deepEqual(rankSelectors([{ kind: 'role', role: 'button', name: 'Go', matches: 0 }]), []);
});

test('1.4 rules 4 and 5: at most 5 are kept, the best 4 and then the xpath', () => {
  const out = rankSelectors([
    { kind: 'role', role: 'button', name: 'Go', matches: 1 },
    { kind: 'testid', attribute: 'data-testid', value: 'go', css: '[data-testid="go"]', matches: 1 },
    { kind: 'label', value: 'Go', matches: 1 },
    { kind: 'id', css: '#go', matches: 1 },
    { kind: 'text', value: 'Go', exact: true, matches: 1 },
    { kind: 'css', css: 'main > button', matches: 1 },
    { kind: 'xpath', xpath: '/html/body/main/button', matches: 1 },
  ]);
  assert.deepEqual(out.map((s) => s.kind), ['role', 'testid', 'label', 'id', 'xpath']);
  const noXpath = rankSelectors([
    { kind: 'role', role: 'button', name: 'Go', matches: 1 },
    { kind: 'testid', attribute: 'data-testid', value: 'go', css: '[data-testid="go"]', matches: 1 },
    { kind: 'label', value: 'Go', matches: 1 },
    { kind: 'id', css: '#go', matches: 1 },
    { kind: 'text', value: 'Go', exact: true, matches: 1 },
    { kind: 'css', css: 'main > button', matches: 1 },
  ]);
  assert.equal(noXpath.length, 5);
});

test('1.4: relative xpaths and unknown kinds are dropped, duplicates are removed, a missing css for a test id is built', () => {
  const out = rankSelectors([
    { kind: 'xpath', xpath: 'div/a', matches: 1 },
    { kind: /** @type {any} */ ('nope'), matches: 1 },
    { kind: 'testid', attribute: 'data-cy', value: 'say "hi"', matches: 1 },
    { kind: 'role', role: 'button', name: 'Go', matches: 1 },
    { kind: 'role', role: 'button', name: 'Go', matches: 1 },
  ]);
  assert.deepEqual(out.map(text), ['role=button[name="Go"]', 'css=[data-cy="say \\"hi\\""]']);
});

test('1.4 rule 6 / T-12: a selector that would contain a hidden value is dropped', () => {
  const out = rankSelectors([
    { kind: 'role', role: 'textbox', name: 'a@b.co', matches: 1 },
    { kind: 'label', value: '4242 4242 4242 4242', matches: 1 },
    { kind: 'text', value: 'sk-live-abcdef', exact: true, matches: 1 },
    { kind: 'role', role: 'textbox', name: '[hidden]', matches: 1 },
    { kind: 'css', css: 'input[value="[hidden]"]', matches: 1 },
    { kind: 'role', role: 'textbox', name: 'Email', matches: 1 },
  ]);
  assert.deepEqual(out.map(text), ['role=textbox[name="Email"]']);
  assert.equal(rankSelectors([{ kind: 'role', role: 'textbox', name: 'a@b.co', matches: 1 }], { hideEmails: false }).length, 1);
  assert.equal(rankSelectors([{ kind: 'label', value: 'Project Falcon', matches: 1 }], { words: ['falcon'] }).length, 0);
});

test('selectorText: the text forms of pattern-format 1.4', () => {
  assert.equal(text({ kind: 'role', role: 'button', name: 'Create bucket' }), 'role=button[name="Create bucket"]');
  assert.equal(text({ kind: 'role', role: 'button', name: 'Say "hi" \\ now' }), 'role=button[name="Say \\"hi\\" \\\\ now"]');
  assert.equal(text({ kind: 'testid', attribute: 'data-testid', value: 'x', css: '[data-testid="x"]' }), 'css=[data-testid="x"]');
  assert.equal(text({ kind: 'label', value: 'Bucket name' }), 'label="Bucket name"');
  assert.equal(text({ kind: 'id', css: '#bucket-name' }), 'css=#bucket-name');
  assert.equal(text({ kind: 'text', value: 'Create bucket', exact: true }), 'text="Create bucket"');
  assert.equal(text({ kind: 'css', css: 'main form > button.btn-primary' }), 'css=main form > button.btn-primary');
  assert.equal(text({ kind: 'xpath', xpath: '/html/body/div[2]' }), 'xpath=/html/body/div[2]');
});
