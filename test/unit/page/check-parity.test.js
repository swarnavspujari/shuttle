// @ts-check
/**
 * `src/page/check.js` is a classic script, so it cannot import `steps-core.js`. It carries copies
 * of the functions that read a role and an accessible name (the recorder and the check must read
 * a page the same way, or a step would "break" without the page changing). This test fails when a
 * copy differs from the original by a single character, like steps-core-parity.test.js.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const NAMES = [
  'collapse', 'cap', 'TEXT_TYPES', 'NAME_FROM_CONTENT', 'INPUT_ROLES', 'isHiddenNode', 'contentText',
  'inputType', 'roleOf', 'isFormControl', 'labelText', 'rawName', 'ownText', 'labelMap', 'deepElements', 'deepQuery',
];

/** @param {string} file @returns {string[]} */
const lines = (file) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n').split('\n');

/**
 * One top-level declaration with its comment, without `export` and without indentation.
 * @param {string[]} src
 * @param {string} name
 * @param {number} indent
 * @returns {string}
 */
function block(src, name, indent) {
  const pad = ' '.repeat(indent);
  const start = src.findIndex((l) => new RegExp(`^${pad}(export )?(function ${name}\\(|const ${name} =)`).test(l));
  assert.ok(start >= 0, `${name} not found`);
  let end = start;
  if (src[start]?.slice(indent).startsWith('const')) {
    if (!/;\s*$/.test(src[start] ?? '')) while (!new RegExp(`^${pad}[\\]})]+\\)?;\\s*$`).test(src[end] ?? '')) end += 1;
  } else {
    while (src[end] !== `${pad}}`) end += 1;
  }
  let from = start;
  if (src[from - 1]?.trim().endsWith('*/')) {
    from -= 1;
    while (!src[from]?.trim().startsWith('/**')) from -= 1;
  }
  return src
    .slice(from, end + 1)
    .map((l) => l.slice(indent))
    .join('\n')
    .replace(/^export /m, '');
}

test('check.js reads roles and names with verbatim copies of the functions in steps-core.js', () => {
  const core = lines('src/page/steps-core.js');
  const check = lines('src/page/check.js');
  for (const name of NAMES) {
    assert.equal(block(check, name, 2), block(core, name, 0), `${name} differs from steps-core.js`);
  }
});

test('check.js never clicks, types or submits', () => {
  const code = lines('src/page/check.js').join('\n');
  for (const word of ['.click(', '.submit(', 'dispatchEvent', '.focus(', 'requestSubmit', 'execCommand', 'scrollIntoView', 'scrollTo', 'scrollBy', 'scrollTop', 'sendMessage', 'fetch(']) {
    assert.ok(!code.includes(word), `check.js must not use ${word}`);
  }
  assert.ok(!/\.(value|checked|textContent|innerText|selectedIndex)\s*=(?!=)/.test(code), 'check.js must not write to the page');
});
