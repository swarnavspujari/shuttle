// @ts-check
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { activeAtMs, elapsedMs, getProgress, getRecState, onProgress, onRecState, stepTimes } from '../../src/shared/state.js';

/** @typedef {(changes: Record<string, { oldValue?: any, newValue?: any }>, area: string) => void} ChangeListener */

/** A fake `chrome.storage.session` and `chrome.storage.onChanged`. */
function installFakeChrome() {
  /** @type {Map<string, any>} */
  const session = new Map();
  /** @type {Set<ChangeListener>} */
  const listeners = new Set();
  Object.assign(globalThis, {
    chrome: {
      storage: {
        session: { get: async (/** @type {string} */ key) => (session.has(key) ? { [key]: session.get(key) } : {}) },
        onChanged: {
          addListener: (/** @type {ChangeListener} */ f) => listeners.add(f),
          removeListener: (/** @type {ChangeListener} */ f) => listeners.delete(f),
        },
      },
    },
  });
  return {
    session,
    listeners,
    /** @param {string} key @param {any} value @param {string} [area] */
    change(key, value, area = 'session') {
      const oldValue = session.get(key);
      session.set(key, value);
      for (const f of [...listeners]) f({ [key]: { oldValue, newValue: value } }, area);
    },
  };
}

/** @type {ReturnType<typeof installFakeChrome>} */
let fake;
beforeEach(() => {
  fake = installFakeChrome();
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
});

const REC = /** @type {any} */ ({ state: 'recording', activeMs: 5000, clockAt: 100_000 });

test('elapsedMs adds the running time only while recording', () => {
  assert.equal(elapsedMs(REC, 103_000), 8000);
  assert.equal(elapsedMs({ ...REC, state: 'paused' }, 103_000), 5000);
  assert.equal(elapsedMs({ ...REC, state: 'countdown', activeMs: 0 }, 103_000), 0);
  assert.equal(elapsedMs({ ...REC, state: 'stopped' }, 103_000), 5000);
});

test('getRecState is null when idle and the stored value otherwise', async () => {
  assert.equal(await getRecState(), null);
  fake.session.set('rec', REC);
  assert.deepEqual(await getRecState(), REC);
});

test('onRecState reports changes of the session area only, and stops when asked', () => {
  /** @type {unknown[]} */
  const seen = [];
  const stop = onRecState((rec) => seen.push(rec));
  fake.change('rec', REC);
  fake.change('rec', null);
  fake.change('rec', { other: 1 }, 'local');
  fake.change('progress', {});
  assert.deepEqual(seen, [REC, null]);
  stop();
  assert.equal(fake.listeners.size, 0);
  fake.change('rec', REC);
  assert.equal(seen.length, 2);
});

test('getProgress reads one video from the progress map', async () => {
  assert.equal(await getProgress('v_a'), null);
  fake.session.set('progress', { v_a: { preparing: true } });
  assert.deepEqual(await getProgress('v_a'), { preparing: true });
  assert.equal(await getProgress('v_b'), null);
});

test('onProgress reports only changes of that video', () => {
  /** @type {unknown[]} */
  const seen = [];
  const stop = onProgress('v_a', (progress) => seen.push(progress));
  fake.change('progress', { v_a: { n: 1 } });
  fake.change('progress', { v_a: { n: 1 }, v_b: { n: 9 } });
  fake.change('progress', { v_a: { n: 2 }, v_b: { n: 9 } });
  fake.change('progress', { v_b: { n: 9 } });
  assert.deepEqual(seen, [{ n: 1 }, { n: 2 }, null]);
  stop();
  assert.equal(fake.listeners.size, 0);
});

test('activeAtMs: a wall-clock moment on the recording clock, across pauses', () => {
  // Started at 1000, paused at 6000 (5 s in), resumed at 20 000.
  const runs = [{ at: 1000, activeMs: 0 }, { at: 20_000, activeMs: 5000 }];
  assert.equal(activeAtMs(runs, 4000), 3000);
  assert.equal(activeAtMs(runs, 22_000), 7000);
  assert.equal(activeAtMs(runs, 12_000), 5000, 'while paused: the moment of the pause');
  assert.equal(activeAtMs(runs, 500), 0, 'before the start');
  assert.equal(activeAtMs([], 500), 0);
});

test('stepTimes: only the shown time is moved behind the step before, never the moment a cut is compared with', () => {
  const o = { nowMs: 9000, prevMs: 6000, activeAt: (/** @type {number} */ at) => at - 100_000 };
  // Typed 4 to 5 s; another step was stored at 6 s; the field was left at 9 s.
  assert.deepEqual(stepTimes({ typed: true, atMs: 104_000, doneAtMs: 105_000 }, o), { timestampMs: 6000, doneMs: 5000, leftMs: 9000 });
  assert.deepEqual(stepTimes({ typed: true, atMs: 107_000, doneAtMs: 108_000 }, o), { timestampMs: 7000, doneMs: 8000, leftMs: 9000 });
  assert.deepEqual(stepTimes({ typed: false, atMs: 108_400 }, o), { timestampMs: 9000, doneMs: 8400 });
  assert.deepEqual(stepTimes({ typed: true, atMs: 190_000 }, o), { timestampMs: 9000, doneMs: 9000, leftMs: 9000 });
});
