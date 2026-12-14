// @ts-nocheck
/**
 * TEST BUILD ONLY. e2e/build-extension.mjs adds this module to its copy of offscreen.html.
 * Hooks of docs/contracts.md section 17 (B2): `globalThis.__shuttleTest` with `setLimitMs(ms)`,
 * `stubFreeBytes(n)`, `crash()` and `state()`.
 *
 * Specs reach the hooks with `chrome.runtime.sendMessage({ shuttleTestHook: name, args })` from
 * any extension page; the reply is `{ ok: true, result }` or `{ ok: false, error }`.
 */

import * as session from './session.js';

const hooks = {
  setLimitMs(ms) {
    session.overrides.limitMs = ms;
    return true;
  },
  async stubFreeBytes(n) {
    session.overrides.freeBytes = n;
    await session.checkDiskNow();
    return true;
  },
  crash() {
    session.dropForCrash();
    setTimeout(() => window.close(), 50);
    return true;
  },
  state() {
    return { rec: session.currentState(), bytes: session.liveBytes() };
  },
};

globalThis.__shuttleTest = hooks;

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.shuttleTestHook !== 'string' || sender.id !== chrome.runtime.id) return false;
  const hook = hooks[msg.shuttleTestHook];
  if (!hook) {
    reply({ ok: false, error: 'no such hook' });
    return false;
  }
  Promise.resolve()
    .then(() => hook(...(msg.args ?? [])))
    .then((result) => reply({ ok: true, result }), (error) => reply({ ok: false, error: String(error) }));
  return true;
});
