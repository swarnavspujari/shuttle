// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIG_FILE, copyFolderName, copyKey, copyName, copyProblem, copyRetryDelay, copyStatus } from '../../../src/lib/folder-copy.js';

const at = new Date(2026, 11, 6, 9, 5).getTime();

test('the folder is named by local date and title', () => {
  assert.equal(copyFolderName('Create a bucket', at), '2026-12-06 Create a bucket');
  assert.equal(copyFolderName('Create a bucket', at, 3), '2026-12-06 Create a bucket (3)');
});

test('names are safe for Windows and for Chrome', () => {
  assert.equal(copyName('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.equal(copyName('CON'), 'CON-');
  assert.equal(copyName('com1.report'), 'com1.report-');
  assert.equal(copyName('ends with dots...'), 'ends with dots---');
  assert.equal(copyName('ends with a space '), 'ends with a space-');
  assert.equal(copyName('..hidden'), 'hidden');
  assert.equal(copyName('PROGRA~1'), 'PROGRA-1');
  assert.equal(copyName('open me.lnk'), 'open me-lnk');
  assert.equal(copyName('x\u202egpj.exe\u200b'), 'xgpj.exe');
  assert.equal(copyName('broken \ud800 half'), 'broken  half');
  assert.equal(copyName(''), 'Shuttle video');
  assert.equal(copyName('...'), 'Shuttle video');
  assert.equal(copyName('Überprüfung 日本 🎬'), 'Überprüfung 日本 🎬');
  const long = copyName('word '.repeat(60));
  assert.ok(Array.from(long).length <= 60);
  assert.doesNotMatch(long, /[. ]$/);
});

test('retry waits grow to half an hour', () => {
  assert.equal(copyRetryDelay(0, 0), 5000);
  assert.equal(copyRetryDelay(3, 0), 40_000);
  assert.equal(copyRetryDelay(50, 0), 30 * 60_000);
  assert.equal(copyRetryDelay(0, 1), 6000);
});

test('the reasons', () => {
  /** @param {string} name */
  const err = (name) => new DOMException('x', name);
  assert.equal(copyProblem(err('NotAllowedError'), 0), 'permission');
  assert.equal(copyProblem(err('NotFoundError'), 0), 'missing');
  assert.equal(copyProblem(err('QuotaExceededError'), 1000), 'full');
  assert.equal(copyProblem(err('QuotaExceededError'), BIG_FILE), 'too-big');
  assert.equal(copyProblem(err('InvalidStateError'), 5 * 1024 ** 3), 'too-big');
  assert.equal(copyProblem(err('NotAllowedError'), BIG_FILE), 'permission');
  assert.equal(copyProblem(err('TimeoutError'), 10), 'slow');
  assert.equal(copyProblem(err('TimeoutError'), BIG_FILE), 'slow');
  assert.equal(copyProblem(Object.assign(new Error('x'), { name: 'SourceChangedError' }), BIG_FILE), 'write');
  assert.equal(copyProblem(err('InvalidStateError'), 10), 'write');
});

test('the key follows what the copy holds, and nothing else', () => {
  const rec = /** @type {any} */ ({ finalEditsVersion: 0, edits: { cuts: [] }, patternVersion: 1, title: 'A', warnings: [], bytes: 1 });
  const o = { link: null, transcript: null, redaction: { hideEmails: true, words: [] } };
  const key = copyKey(rec, o);
  assert.equal(copyKey({ ...rec, bytes: 2 }, o), key);
  for (const change of [{ title: 'B' }, { goal: 'g' }, { patternVersion: 2 }, { finalEditsVersion: 1 }, { doneWhen: 'x' }]) {
    assert.notEqual(copyKey({ ...rec, ...change }, o), key, JSON.stringify(change));
  }
  assert.notEqual(copyKey(rec, { ...o, link: 'l' }), key);
  assert.notEqual(copyKey(rec, { ...o, redaction: { hideEmails: false, words: [] } }), key);
});

test('what the pages say', () => {
  const folder = /** @type {any} */ ({ id: 'f', name: 'Videos', on: true });
  const copy = /** @type {any} */ ({ folderId: 'f', dir: 'd', state: 'saved', problem: null, kept: [] });
  assert.equal(copyStatus(copy, { ...folder, on: false }), null);
  assert.equal(copyStatus(null, folder), null);
  assert.equal(copyStatus({ ...copy, folderId: 'other' }, folder), null);
  assert.equal(copyStatus(copy, folder)?.state, 'saved');
  assert.match(copyStatus({ ...copy, kept: ['pattern.md'] }, folder)?.detail ?? '', /pattern\.md/);
  assert.deepEqual(
    ['permission', 'missing', 'preparing'].map((problem) => copyStatus({ ...copy, state: 'waiting', problem }, folder)?.action),
    ['allow', 'retry', null],
  );
  assert.equal(copyStatus({ ...copy, state: 'failed', problem: 'too-big' }, folder)?.state, 'failed');
});

test('a long title keeps the date that tells it apart', () => {
  const long = 'Cloudflare dashboard overview of every bucket and every worker in the account';
  const a = copyName(`${long} (Dec 14, 12:46 AM)`);
  assert.match(a, /… \(Dec 14, 12-46 AM\)$/);
  assert.ok(Array.from(a).length <= 60);
  assert.match(copyName(`${long} (Dec 14, 12:46 AM) 2`), /\(Dec 14, 12-46 AM\) 2$/);
});

test('the words say what happens next', () => {
  const folder = /** @type {any} */ ({ id: 'f', name: 'Videos', on: true });
  const copy = /** @type {any} */ ({ folderId: 'f', dir: null, state: 'waiting', problem: 'missing', kept: [], attempts: 9 });
  assert.match(copyStatus(copy, folder)?.detail ?? '', /keeps trying/);
  const late = copyStatus({ ...copy, attempts: 10 }, folder)?.detail ?? '';
  assert.doesNotMatch(late, /keeps trying/);
  assert.match(late, /when you open it or start Chrome/);
  assert.match(copyStatus({ ...copy, state: 'failed', problem: 'unprepared' }, folder)?.detail ?? '', /nothing to copy yet/);
  assert.match(copyStatus({ ...copy, dir: 'd', state: 'failed', problem: 'unprepared' }, folder)?.detail ?? '', /still has the one before/);
});
