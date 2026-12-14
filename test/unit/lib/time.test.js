// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addExpiry, formatBytes, formatClock, formatDate, formatDuration, formatLongDate, formatVttTime, nextUtcMidnight } from '../../../src/lib/time.js';

test('formatDuration: m:ss under an hour, h:mm:ss from an hour, floor to the second', () => {
  assert.equal(formatDuration(177_000), '2:57');
  assert.equal(formatDuration(184_000), '3:04');
  assert.equal(formatDuration(3_723_000), '1:02:03');
  assert.equal(formatDuration(59_999), '0:59');
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(-5), '0:00');
  assert.equal(formatDuration(Number.NaN), '0:00');
});

test('formatClock: padded minutes under an hour', () => {
  assert.equal(formatClock(134_000), '02:14');
  assert.equal(formatClock(3_734_000), '1:02:14');
  assert.equal(formatClock(0), '00:00');
});

test('formatVttTime: hh:mm:ss.mmm', () => {
  assert.equal(formatVttTime(30_000), '00:00:30.000');
  assert.equal(formatVttTime(3_723_456), '01:02:03.456');
  assert.equal(formatVttTime(-1), '00:00:00.000');
  assert.equal(formatVttTime(1.6), '00:00:00.002');
});

test('formatBytes: whole numbers below 1 GB, one decimal from 1 GB (screens 0.1)', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(999), '999 B');
  assert.equal(formatBytes(1500), '2 KB');
  assert.equal(formatBytes(812_000_000), '812 MB');
  assert.equal(formatBytes(1_234_000_000), '1.2 GB');
  assert.equal(formatBytes(9_000_000_000), '9.0 GB');
  assert.equal(formatBytes(-4), '0 B');
});

test('formatDate: no year in the current year, year otherwise', () => {
  const now = Date.UTC(2026, 5, 20, 12);
  assert.equal(formatDate(Date.UTC(2026, 5, 13, 12), now, 'en-GB'), '13 Jun');
  assert.equal(formatDate(Date.UTC(2025, 5, 13, 12), now, 'en-GB'), '13 Jun 2025');
});

test('formatLongDate: fixed English UTC date used inside pattern files', () => {
  assert.equal(formatLongDate('2026-12-13T15:04:11.000Z'), '13 Dec 2026');
  assert.equal(formatLongDate(Date.UTC(2026, 0, 2)), '2 Jan 2026');
  assert.equal(formatLongDate('nonsense'), '');
});

test('nextUtcMidnight: the next 00:00 UTC, strictly after now', () => {
  assert.equal(nextUtcMidnight(Date.UTC(2026, 11, 13, 15)), Date.UTC(2026, 11, 14));
  assert.equal(nextUtcMidnight(Date.UTC(2026, 11, 14)), Date.UTC(2026, 11, 15));
});

test('addExpiry: presets in days, never is null', () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(addExpiry('never', now), null);
  assert.equal(addExpiry('1d', now), '2026-01-02T00:00:00.000Z');
  assert.equal(addExpiry('7d', now), '2026-01-08T00:00:00.000Z');
  assert.equal(addExpiry('30d', now), '2026-01-31T00:00:00.000Z');
});
