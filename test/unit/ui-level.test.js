// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOOR_DB, SilenceWatch, dbToFraction, levelWord, rmsToDb } from '../../src/ui/level.js';

test('rmsToDb: silence is the floor, full scale is 0 dBFS', () => {
  assert.equal(rmsToDb(0), FLOOR_DB);
  assert.equal(rmsToDb(1), 0);
  assert.ok(Math.abs(rmsToDb(0.1) - -20) < 1e-9);
  assert.equal(rmsToDb(1e-9), FLOOR_DB);
});

test('dbToFraction: empty at the floor, full at 0, rising in between', () => {
  assert.equal(dbToFraction(FLOOR_DB), 0);
  assert.equal(dbToFraction(-80), 0);
  assert.equal(dbToFraction(0), 1);
  assert.equal(dbToFraction(6), 1);
  assert.equal(dbToFraction(Number.NaN), 0);
  assert.ok(dbToFraction(-30) > 0.2 && dbToFraction(-30) < 0.5);
  assert.ok(dbToFraction(-20) > dbToFraction(-30));
});

test('levelWord gives plain words', () => {
  assert.equal(levelWord(0), 'No sound');
  assert.equal(levelWord(0.2), 'Quiet');
  assert.equal(levelWord(0.5), 'Good');
  assert.equal(levelWord(0.95), 'Loud');
});

test('SilenceWatch: quiet for 3 s sets it, sound clears it', () => {
  const watch = new SilenceWatch();
  assert.equal(watch.update(-70, 1000), false);
  assert.equal(watch.update(-70, 3999), false);
  assert.equal(watch.update(-70, 4000), true);
  assert.equal(watch.update(-70, 9000), true);
  assert.equal(watch.update(-30, 9050), false);
  assert.equal(watch.update(-70, 9100), false, 'the timer starts again');
  assert.equal(watch.update(-70, 12100), true);
  watch.reset();
  assert.equal(watch.update(-70, 12200), false);
});

test('SilenceWatch: a level exactly at the threshold counts as quiet', () => {
  const watch = new SilenceWatch(-50, 100);
  watch.update(-50, 0);
  assert.equal(watch.update(-50, 100), true);
});
