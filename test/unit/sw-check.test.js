// @ts-check
/**
 * `sw/check-step` in the service worker against a fake `chrome`: what is a refusal and what is
 * only passing, and what a step without a usable selector reports.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

const URL_NOW = 'https://app.example/team/new';
const SEL = [{ kind: 'role', role: 'button', name: 'Save', matches: 1 }, { kind: 'css', css: 'main > button', matches: 1 }];

/**
 * @param {{ url?: string|undefined, allowed?: boolean, scripting?: 'ok'|'throw', counts?: number[], highlightDone?: boolean }} o
 *   `allowed`: the answer of `permissions.contains`. `scripting`: whether `executeScript` works.
 */
function fakeChrome({ url = URL_NOW, allowed = true, scripting = 'ok', counts = [1, 0], highlightDone = true } = {}) {
  const calls = /** @type {string[]} */ ([]);
  /** @type {any} */ (globalThis).chrome = {
    runtime: { id: 'ext', getURL: (/** @type {string} */ p) => `chrome-extension://ext/${p}` },
    tabs: { get: async (/** @type {number} */ id) => ({ id, url }) },
    permissions: { contains: async () => allowed },
    scripting: {
      executeScript: async (/** @type {any} */ o) => {
        if (scripting === 'throw') throw new Error('Frame with ID 0 was removed.');
        if (o.files) {
          calls.push('inject');
          return [];
        }
        const op = o.args?.[0]?.op;
        calls.push(op);
        if (op === 'highlight') return [{ frameId: 0, result: { done: highlightDone } }];
        return [{ frameId: 0, result: { href: url, depth: 0, counts } }];
      },
    },
  };
  return calls;
}

/** @returns {Promise<typeof import('../../src/sw/steps.js')>} */
const load = () => import(`../../src/sw/steps.js?${Math.random()}`);
/** @param {Record<string, unknown>} [over] */
const step = (over = {}) => ({ urlPattern: 'https://app.example/team/*', frame: null, role: 'button', name: 'Save', selectors: SEL, ...over });
/** @param {Promise<unknown>} p @returns {Promise<string>} */
const codeOf = (p) => p.then(() => 'none', (e) => e.code);

test('an address that does not fit is page-mismatch, without injecting anything', async () => {
  const calls = fakeChrome({ url: 'https://app.example/other' });
  const { checkStep } = await load();
  const { result } = await checkStep({ tabId: 1, step: step(), highlight: true });
  assert.equal(result.status, 'page-mismatch');
  assert.deepEqual(calls, []);
});

test('a hidden address is a refusal only while the step\'s own site is not allowed', async () => {
  fakeChrome({ url: '', allowed: false });
  let { checkStep } = await load();
  assert.equal(await codeOf(checkStep({ tabId: 1, step: step(), highlight: false })), 'E_PERMISSION_REFUSED');
  // Allowed, yet the tab shows no address: it is on another site, so not this step's page.
  fakeChrome({ url: '', allowed: true });
  ({ checkStep } = await load());
  assert.equal((await checkStep({ tabId: 1, step: step(), highlight: false })).result.status, 'page-mismatch');
});

test('an injection error is a refusal only when the permission is missing; otherwise it is passing', async () => {
  fakeChrome({ scripting: 'throw', allowed: false });
  let { checkStep } = await load();
  assert.equal(await codeOf(checkStep({ tabId: 1, step: step(), highlight: false })), 'E_PERMISSION_REFUSED');
  fakeChrome({ scripting: 'throw', allowed: true });
  ({ checkStep } = await load());
  assert.equal(await codeOf(checkStep({ tabId: 1, step: step(), highlight: false })), 'E_INTERNAL');
});

test('a step with a target but no usable selector is missing; one with no target is ok by its address', async () => {
  const calls = fakeChrome();
  const { checkStep } = await load();
  assert.equal((await checkStep({ tabId: 1, step: step({ selectors: [] }), highlight: true })).result.status, 'missing');
  assert.equal((await checkStep({ tabId: 1, step: step({ selectors: [], role: null, name: null }), highlight: true })).result.status, 'ok');
  assert.deepEqual(calls, []);
});

test('a found element is outlined only when asked, and one out of view is reported as such', async () => {
  let calls = fakeChrome();
  let { checkStep } = await load();
  let { result } = await checkStep({ tabId: 1, step: step(), highlight: true });
  assert.deepEqual(result, { status: 'ok', rank: 1, kind: 'role', matches: 1 });
  assert.deepEqual(calls, ['inject', 'find', 'highlight']);
  calls = fakeChrome();
  ({ checkStep } = await load());
  await checkStep({ tabId: 1, step: step(), highlight: false });
  assert.deepEqual(calls, ['inject', 'find']);
  fakeChrome({ highlightDone: false });
  ({ checkStep } = await load());
  ({ result } = await checkStep({ tabId: 1, step: step(), highlight: true }));
  assert.equal(result.offscreen, true);
});
