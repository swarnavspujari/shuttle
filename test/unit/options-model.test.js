// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RETENTION_CHOICES,
  formatHideWords,
  parseHideWords,
  retentionConfirm,
  retentionPeriod,
  retentionPreviewText,
  serverText,
  shortcutsText,
  siteGrantsToRemove,
} from '../../src/options/options-model.js';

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

const bytes = (/** @type {number} */ n) => `${n / 1e9} GB`;

test('retention choices: never first (the default), then 30 days, 90 days, 1 year', () => {
  assert.deepEqual(RETENTION_CHOICES.map((c) => [c.value, c.label]), [[null, 'Never'], [30, '30 days'], [90, '90 days'], [365, '1 year']]);
  assert.equal(retentionPeriod(365), '1 year');
  assert.equal(retentionPeriod(null), '');
});

test('retentionPreviewText: never, nothing yet, one, many, unknown', () => {
  assert.equal(retentionPreviewText(null, null, bytes), 'Videos stay on your server until you delete them.');
  assert.equal(retentionPreviewText(30, { videos: 0, bytes: 0 }, bytes), 'Nothing to remove yet.');
  assert.equal(retentionPreviewText(30, { videos: 1, bytes: 2e9 }, bytes), 'Would remove 1 video, 2 GB.');
  assert.equal(retentionPreviewText(90, { videos: 12, bytes: 3e9 }, bytes), 'Would remove 12 videos, 3 GB.');
  assert.equal(retentionPreviewText(90, null, bytes), '');
});

test('retentionConfirm says what is deleted and what stays, and that it can not be undone', () => {
  const c = retentionConfirm(30, { videos: 2, bytes: 1e9 }, bytes);
  assert.equal(c.title, 'Remove videos after 30 days?');
  assert.ok(c.body.startsWith("Videos older than 30 days will be deleted from your server. Steps, pictures and transcripts stay. This can't be undone."));
  assert.ok(c.body.endsWith('Would remove 2 videos, 1 GB.'));
  assert.equal(c.danger, true);
  assert.equal(retentionConfirm(365, { videos: 0, bytes: 0 }, bytes).body, "Videos older than 1 year will be deleted from your server. Steps, pictures and transcripts stay. This can't be undone.");
  assert.ok(!retentionConfirm(90, null, bytes).body.includes('Would remove'));
});

test('siteGrantsToRemove: the single sites Check steps was given go, the server address stays', () => {
  const held = ['https://dash.example/*', 'https://*.cloudflare.com/*', 'https://shuttle.acme.workers.dev/*', 'chrome://favicon/*'];
  assert.deepEqual(siteGrantsToRemove(held, 'https://shuttle.acme.workers.dev'), ['https://dash.example/*', 'https://*.cloudflare.com/*']);
  assert.deepEqual(siteGrantsToRemove(held, null), ['https://dash.example/*', 'https://*.cloudflare.com/*', 'https://shuttle.acme.workers.dev/*']);
  assert.deepEqual(siteGrantsToRemove([], 'https://s.example'), []);
});
