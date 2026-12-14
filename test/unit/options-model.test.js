// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatHideWords, parseHideWords, serverText, shortcutsText } from '../../src/options/options-model.js';

test('parseHideWords: trims, drops empties and repeats, keeps order', () => {
  assert.deepEqual(parseHideWords(' salary,, Account Number ,salary, SALARY '), ['salary', 'Account Number']);
  assert.deepEqual(parseHideWords(''), []);
  assert.deepEqual(parseHideWords(' , , '), []);
});

test('parseHideWords: 40 characters a word, 50 words', () => {
  assert.equal(parseHideWords('x'.repeat(60))[0]?.length, 40);
  const many = Array.from({ length: 80 }, (_, i) => `w${i}`).join(',');
  assert.equal(parseHideWords(many).length, 50);
});

test('formatHideWords round-trips', () => {
  const words = ['salary', 'account number'];
  assert.equal(formatHideWords(words), 'salary, account number');
  assert.deepEqual(parseHideWords(formatHideWords(words)), words);
});

test('shortcutsText shows the real keys or "Not set" (S-18)', () => {
  assert.equal(
    shortcutsText([{ name: 'toggle-recording', shortcut: 'Alt+Shift+R' }, { name: 'toggle-pause', shortcut: 'Alt+Shift+P' }]),
    'Start or stop: Alt+Shift+R. Pause: Alt+Shift+P.',
  );
  assert.equal(shortcutsText([{ name: 'toggle-recording', shortcut: '' }]), 'Start or stop: Not set. Pause: Not set.');
});

test('serverText', () => {
  assert.equal(serverText('shuttle.acme.workers.dev'), 'Connected to shuttle.acme.workers.dev');
  assert.equal(serverText(null), 'Not connected');
});
