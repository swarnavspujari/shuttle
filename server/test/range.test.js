// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange } from '../src/range.js';

test('no header, other units and multiple ranges give the full object', () => {
  assert.deepEqual(parseRange(null, 1000), { kind: 'full' });
  assert.deepEqual(parseRange('items=0-5', 1000), { kind: 'full' });
  assert.deepEqual(parseRange('bytes=0-1,5-9', 1000), { kind: 'full' });
});

test('bytes=a-b, a-, -n', () => {
  assert.deepEqual(parseRange('bytes=100-199', 1000), { kind: 'range', offset: 100, length: 100 });
  assert.deepEqual(parseRange('bytes=900-', 1000), { kind: 'range', offset: 900, length: 100 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { kind: 'range', offset: 900, length: 100 });
  assert.deepEqual(parseRange('bytes=0-0', 1000), { kind: 'range', offset: 0, length: 1 });
  assert.deepEqual(parseRange(' bytes = 5-9 ', 1000), { kind: 'range', offset: 5, length: 5 });
});

test('end past the object is clamped; a suffix larger than the object is the whole object', () => {
  assert.deepEqual(parseRange('bytes=990-5000', 1000), { kind: 'range', offset: 990, length: 10 });
  assert.deepEqual(parseRange('bytes=-5000', 1000), { kind: 'range', offset: 0, length: 1000 });
});

test('unsatisfiable or malformed ranges', () => {
  for (const h of ['bytes=1000-', 'bytes=1000-1001', 'bytes=-0', 'bytes=200-100', 'bytes=abc', 'bytes=-', 'bytes', 'bytes=1-2-3']) {
    assert.deepEqual(parseRange(h, 1000), { kind: 'unsatisfiable' }, h);
  }
  assert.deepEqual(parseRange('bytes=0-1', 0), { kind: 'unsatisfiable' });
});
