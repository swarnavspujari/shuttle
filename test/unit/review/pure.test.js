// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterByQuery,
  historyPush,
  historyRedo,
  historyStart,
  historyUndo,
  initialCut,
  moveItem,
  msAtX,
  presetFor,
  rulerTicks,
  shortUrl,
  skipTarget,
  sliderKey,
  splitMatches,
  spokenDuration,
} from '../../../src/review/pure.js';

test('history: undo and redo walk back and forth, a new change drops the redo side', () => {
  let h = historyStart('a', 50);
  h = historyPush(h, 'b');
  h = historyPush(h, 'c');
  h = historyUndo(h);
  assert.equal(h.present, 'b');
  h = historyRedo(h);
  assert.equal(h.present, 'c');
  h = historyUndo(historyUndo(h));
  assert.equal(h.present, 'a');
  assert.equal(historyUndo(h), h, 'nothing to undo');
  h = historyPush(h, 'z');
  assert.deepEqual(h.future, []);
});

test('history keeps at most `limit` undo steps', () => {
  let h = historyStart(0, 3);
  for (let i = 1; i <= 10; i++) h = historyPush(h, i);
  assert.deepEqual(h.past, [7, 8, 9]);
});

test('spokenDuration reads like the readout label', () => {
  assert.equal(spokenDuration(184_000), '3 minutes 4 seconds');
  assert.equal(spokenDuration(177_000), '2 minutes 57 seconds');
  assert.equal(spokenDuration(61_000), '1 minute 1 second');
  assert.equal(spokenDuration(3_600_000), '1 hour');
  assert.equal(spokenDuration(400), '0 seconds');
});

test('sliderKey: arrows 0.1 s, Shift 1 s, Home/End to the limits (S-06 AC6)', () => {
  assert.equal(sliderKey({ key: 'ArrowRight', shiftKey: false }, 3000, 0, 10_000), 3100);
  assert.equal(sliderKey({ key: 'ArrowRight', shiftKey: true }, 3000, 0, 10_000), 4000);
  assert.equal(sliderKey({ key: 'ArrowLeft', shiftKey: false }, 50, 0, 10_000), 0);
  assert.equal(sliderKey({ key: 'Home', shiftKey: false }, 3000, 200, 10_000), 200);
  assert.equal(sliderKey({ key: 'End', shiftKey: false }, 3000, 200, 9000), 9000);
  assert.equal(sliderKey({ key: 'a', shiftKey: false }, 3000, 0, 1), null);
});

test('msAtX maps a pointer to the track and clamps', () => {
  const rect = { left: 100, width: 1000 };
  assert.equal(msAtX(600, rect, 184_000), 92_000);
  assert.equal(msAtX(0, rect, 184_000), 0);
  assert.equal(msAtX(5000, rect, 184_000), 184_000);
});

test('initialCut is 3 s around the playhead, inside the kept video', () => {
  assert.deepEqual(initialCut(70_000, 3000, 178_000), { startMs: 68_500, endMs: 71_500 });
  assert.deepEqual(initialCut(3500, 3000, 178_000), { startMs: 3000, endMs: 6000 });
  assert.deepEqual(initialCut(177_900, 3000, 178_000), { startMs: 175_000, endMs: 178_000 });
});

test('rulerTicks picks a round step with at most 7 labels', () => {
  assert.deepEqual(rulerTicks(6000), [0, 1000, 2000, 3000, 4000, 5000]);
  assert.deepEqual(rulerTicks(184_000), [0, 30_000, 60_000, 90_000, 120_000, 150_000, 180_000]);
});

test('skipTarget jumps over trims and cuts and stops at the end', () => {
  const kept = [{ startMs: 3000, endMs: 70_000 }, { startMs: 74_000, endMs: 178_000 }];
  assert.deepEqual(skipTarget(0, kept), { seekMs: 3000, ended: false });
  assert.equal(skipTarget(5000, kept), null);
  assert.deepEqual(skipTarget(71_000, kept), { seekMs: 74_000, ended: false });
  assert.deepEqual(skipTarget(69_990, kept, 15), { seekMs: 74_000, ended: false });
  assert.deepEqual(skipTarget(179_000, kept), { seekMs: 178_000, ended: true });
});

test('moveItem moves one item and keeps the others in order (S-14 AC2)', () => {
  assert.deepEqual(moveItem([1, 2, 3, 4, 5], 4, 3), [1, 2, 3, 5, 4]);
  assert.deepEqual(moveItem([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.deepEqual(moveItem([1, 2, 3], 5, 0), [1, 2, 3]);
});

test('shortUrl drops middle folders', () => {
  assert.equal(shortUrl('https://dash.cloudflare.com/8f2c41d9e0a7b3c5/r2/new', 32), 'dash.cloudflare.com/…/new');
  assert.equal(shortUrl('https://a.io/x'), 'a.io/x');
  assert.equal(shortUrl('not a url'), 'not a url');
});

test('presetFor shows the preset a link was set with', () => {
  const now = Date.parse('2026-12-13T15:04:00Z');
  assert.equal(presetFor(null, now), 'never');
  assert.equal(presetFor('2026-12-20T15:04:00Z', now), '7d');
  assert.equal(presetFor('2026-12-14T15:04:00Z', now), '1d');
  assert.equal(presetFor('2027-01-12T15:04:00Z', now), '30d');
});

test('filterByQuery matches every word, case and accent insensitive (S-16 AC2)', () => {
  const items = [{ text: 'Create an R2 Bucket' }, { text: 'Weekly update' }, { text: 'Café bucket list' }];
  assert.deepEqual(filterByQuery(items, 'bucket'), [items[0], items[2]]);
  assert.deepEqual(filterByQuery(items, 'cafe BUCKET'), [items[2]]);
  assert.equal(filterByQuery(items, '  ').length, 3);
});

test('splitMatches splits text for <mark> pieces', () => {
  assert.deepEqual(splitMatches('Make a bucket, any Bucket', 'bucket'), [
    { text: 'Make a ', match: false },
    { text: 'bucket', match: true },
    { text: ', any ', match: false },
    { text: 'Bucket', match: true },
  ]);
  assert.deepEqual(splitMatches('abc', ''), [{ text: 'abc', match: false }]);
});
