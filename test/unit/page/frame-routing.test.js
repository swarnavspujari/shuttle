// @ts-check
/**
 * The service worker side of the frame <-> host channel (contracts.md 5.3) and the badge that
 * shows every capture (src/sw/ui.js).
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { frameHello, frameLayout, setBadge } from '../../../src/sw/ui.js';

const SESSION = '3f0c2a52-8a51-4c3e-9d7b-0a1b2c3d4e5f';
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
});

/** @param {Record<string, unknown>} [over] */
function rec(over = {}) {
  return { sessionId: SESSION, kind: 'video', source: 'tab', state: 'recording', tabId: 7, stepCount: 0, captureSteps: false, ...over };
}

/**
 * @param {unknown} stored
 * @param {(msg: any) => unknown} [host] What the page host answers.
 */
function fakeChrome(stored, host = () => ({ ok: true, known: true })) {
  /** @type {{ tabId: number, msg: any, opts: unknown }[]} */
  const toPage = [];
  Object.assign(globalThis, {
    chrome: {
      storage: { session: { get: async () => ({ rec: stored }) } },
      tabs: {
        sendMessage: async (/** @type {number} */ tabId, /** @type {any} */ msg, /** @type {unknown} */ opts) => {
          toPage.push({ tabId, msg, opts });
          return host(msg);
        },
      },
    },
  });
  return toPage;
}

/** @param {Partial<chrome.runtime.MessageSender>} [over] */
const frame = (over = {}) =>
  /** @type {chrome.runtime.MessageSender} */ ({
    url: `${EXT}/src/page/frames/pill.html`,
    tab: /** @type {any} */ ({ id: 7 }),
    frameId: 3,
    ...over,
  });

test('frame-hello answers the session only to a child frame of the recorded tab that the host knows', async () => {
  const toPage = fakeChrome(rec());
  assert.deepEqual(await frameHello(frame()), { sessionId: SESSION });
  assert.deepEqual(toPage[0], {
    tabId: 7,
    msg: { sessionId: SESSION, frame: 'pill', v: 1, target: 'page', type: 'page/frame-hello' },
    opts: { frameId: 0 },
  });
  // Another tab, a top-level tab, the top frame, a non-frame page: null, and the host is not asked.
  for (const sender of [
    frame({ tab: /** @type {any} */ ({ id: 8 }) }),
    frame({ tab: undefined, frameId: undefined }),
    frame({ frameId: 0 }),
    frame({ url: `${EXT}/src/popup/popup.html` }),
  ]) {
    assert.deepEqual(await frameHello(sender), { sessionId: null });
  }
  assert.equal(toPage.length, 1);
});

test('frame-hello is null when the host has no such frame, nothing records, or the session is stopped', async () => {
  fakeChrome(rec(), () => ({ ok: true, known: false }));
  assert.deepEqual(await frameHello(frame()), { sessionId: null });
  fakeChrome(rec(), () => undefined);
  assert.deepEqual(await frameHello(frame()), { sessionId: null });
  fakeChrome(null);
  assert.deepEqual(await frameHello(frame()), { sessionId: null });
  fakeChrome(rec({ state: 'stopped' }));
  assert.deepEqual(await frameHello(frame()), { sessionId: null });
  fakeChrome(rec({ source: 'screen' }));
  assert.deepEqual(await frameHello(frame()), { sessionId: null });
});

test('frame-layout goes to the top frame of the recorded tab with the kind from the sender URL', async () => {
  const toPage = fakeChrome(rec());
  await frameLayout({ sessionId: SESSION, op: 'move', x: 5, y: -2 }, frame({ url: `${EXT}/src/page/frames/bubble.html` }));
  assert.deepEqual(toPage[0], {
    tabId: 7,
    msg: { sessionId: SESSION, frame: 'bubble', op: 'move', x: 5, y: -2, v: 1, target: 'page', type: 'page/frame-layout' },
    opts: { frameId: 0 },
  });
  // Wrong session, wrong tab: dropped.
  await frameLayout({ sessionId: '0b8c7a52-8a51-4c3e-9d7b-0a1b2c3d4e5f', op: 'move', x: 1, y: 1 }, frame());
  await frameLayout({ sessionId: SESSION, op: 'move', x: 1, y: 1 }, frame({ tab: /** @type {any} */ ({ id: 9 }) }));
  assert.equal(toPage.length, 1);
});

test('the badge is never empty while a steps-only session captures, even with 0 steps', async () => {
  /** @type {string[]} */
  const texts = [];
  Object.assign(globalThis, {
    chrome: {
      action: {
        setBadgeText: async (/** @type {{ text: string }} */ o) => void texts.push(o.text),
        setBadgeBackgroundColor: async () => undefined,
        setTitle: async () => undefined,
      },
    },
  });
  await setBadge(/** @type {any} */ (rec({ kind: 'steps', source: null, stepCount: 0 })));
  await setBadge(/** @type {any} */ (rec({ kind: 'steps', source: null, stepCount: 0, state: 'paused' })));
  await setBadge(/** @type {any} */ (rec({ kind: 'video', captureSteps: false })));
  assert.deepEqual(texts, ['0', '0', 'REC']);
});
