// @ts-check
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { elapsedMs, getProgress, getRecState, onProgress, onRecState } from '../../src/shared/state.js';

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
