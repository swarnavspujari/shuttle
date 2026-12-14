// @ts-check
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { send } from '../../src/shared/messaging.js';
import { ERR, MSG, ShuttleError, TARGET } from '../../src/shared/protocol.js';

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
});

test('send returns the reply data without ok and throws a ShuttleError for an error reply', async () => {
  /** @type {unknown[]} */
  const sent = [];
  /** @type {any} */
  let reply = { ok: true, sessionId: 's', videoId: 'v' };
  Object.assign(globalThis, {
    chrome: { runtime: { sendMessage: async (/** @type {unknown} */ m) => (sent.push(m), reply) } },
  });
  assert.deepEqual(await send(TARGET.SW, MSG.FOCUS_RECORDING), { sessionId: 's', videoId: 'v' });
  assert.deepEqual(sent[0], { v: 1, target: 'sw', type: 'sw/focus-recording' });
  reply = { ok: false, error: { code: ERR.E_ALREADY_RECORDING, message: 'Busy.' } };
  await assert.rejects(send(TARGET.SW, MSG.FOCUS_RECORDING), (e) => e instanceof ShuttleError && e.code === ERR.E_ALREADY_RECORDING && e.message === 'Busy.');
  reply = undefined;
  await assert.rejects(send(TARGET.SW, MSG.FOCUS_RECORDING), (e) => e instanceof ShuttleError && e.code === ERR.E_INTERNAL);
  await assert.rejects(send(TARGET.SW, MSG.PING), (e) => e instanceof ShuttleError && e.code === ERR.E_BAD_MESSAGE);
});

test('send to a page needs a tab and uses tabs.sendMessage', async () => {
  /** @type {unknown[][]} */
  const calls = [];
  Object.assign(globalThis, {
    chrome: { tabs: { sendMessage: async (/** @type {unknown[]} */ ...args) => (calls.push(args), { ok: true }) } },
  });
  await assert.rejects(send(TARGET.PAGE, MSG.UI_UNMOUNT, { sessionId: 'x' }), ShuttleError);
  await send(TARGET.PAGE, MSG.UI_UNMOUNT, { sessionId: 'x' }, { tabId: 4, frameId: 0 });
  assert.deepEqual(calls[0]?.[0], 4);
  assert.deepEqual(calls[0]?.[2], { frameId: 0 });
});
