// @ts-check
/**
 * Review finding 1 (a step picture of another tab) and 5 (blur from the top frame): the service
 * worker's `sw/step-event` handling against a fake `chrome`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PNG = 'data:image/png;base64,AAAA';

/**
 * @param {{ tabActive?: boolean[], focused?: boolean, rects?: Record<string, unknown>|null,
 *   docs?: (string|null)[], add?: () => Promise<void>, top?: { documentId: string, result: number|null } }} o
 *   `tabActive`: the answers of successive `tabs.get` calls (the last one repeats). `docs`: the
 *   page host's document token in successive `page/ui-shot` answers (the last one repeats).
 *   `add`: awaited before `off/step-add` answers. `top`: what `scripting.executeScript` finds in
 *   the top frame after a preshot (its document and first paint).
 */
function fakeChrome({ tabActive = [true], focused = true, rects = undefined, docs = ['doc-1'], add = async () => undefined, top = { documentId: 'page-A', result: null } } = {}) {
  /** @type {Record<string, unknown>} */
  const session = {
    rec: { sessionId: SESSION, captureSteps: true, state: 'recording', tabId: 7 },
  };
  const calls = { capture: 0, offscreen: /** @type {Record<string, any>[]} */ ([]), page: /** @type {Record<string, any>[]} */ ([]), log: /** @type {string[]} */ ([]) };
  let gets = 0;
  let shots = 0;
  const g = /** @type {any} */ (globalThis);
  g.chrome = {
    runtime: {
      id: 'ext',
      getURL: (/** @type {string} */ p) => `chrome-extension://ext/${p}`,
      sendMessage: async (/** @type {Record<string, any>} */ m) => {
        calls.offscreen.push(m);
        await add();
        calls.log.push('stored');
        return { ok: true, index: 1 };
      },
    },
    storage: {
      session: {
        get: async (/** @type {string|string[]} */ keys) => {
          const out = /** @type {Record<string, unknown>} */ ({});
          for (const k of Array.isArray(keys) ? keys : [keys]) if (k in session) out[k] = session[k];
          return out;
        },
        set: async (/** @type {Record<string, unknown>} */ v) => void Object.assign(session, v),
      },
    },
    tabs: {
      get: async (/** @type {number} */ id) => {
        const active = tabActive[Math.min(gets, tabActive.length - 1)];
        gets += 1;
        return { id, windowId: 3, active };
      },
      sendMessage: async (/** @type {number} */ _tab, /** @type {Record<string, any>} */ m) => {
        calls.page.push(m);
        if (rects === null) throw new Error('no answer');
        if (m['type'] === 'page/ui-shot') {
          calls.log.push(m['hidden'] ? 'hide' : 'show');
          const doc = docs[Math.min(shots, docs.length - 1)];
          shots += 1;
          return { ok: true, doc };
        }
        return rects ?? {
          ok: true,
          rects: [{ x: 10, y: 20, width: 100, height: 30 }],
          complete: true,
          visible: true,
          viewport: { width: 1280, height: 720, devicePixelRatio: 1 },
        };
      },
      captureVisibleTab: async () => {
        calls.capture += 1;
        calls.log.push('capture');
        return PNG;
      },
    },
    windows: { get: async () => ({ id: 3, focused, state: 'normal' }) },
    scripting: {
      executeScript: async () => [{ frameId: 0, ...top }],
    },
  };
  // Enough of the canvas for the preshot's covering of Shuttle's frames.
  g.createImageBitmap = async () => ({ width: 1280, height: 720, close() {} });
  g.OffscreenCanvas = class {
    /** @param {number} w @param {number} h */
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        drawImage() {},
        fillRect: () => calls.log.push('cover'),
        getImageData: (/** @type {number} */ _x, /** @type {number} */ _y, /** @type {number} */ w, /** @type {number} */ h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      };
    }
    async convertToBlob() {
      return new Blob([new Uint8Array([1, 2, 3])]);
    }
  };
  return calls;
}

function event() {
  return {
    action: 'navigate',
    atMs: 1,
    page: { url: 'https://a.example/', title: 'A' },
    frame: null,
    target: null,
    value: null,
    key: null,
    redactedKind: null,
    privateRects: [{ x: 1, y: 2, width: 3, height: 4 }],
    viewport: { width: 1280, height: 720, devicePixelRatio: 1 },
  };
}

const sender = /** @type {chrome.runtime.MessageSender} */ ({ tab: /** @type {any} */ ({ id: 7, windowId: 3, active: true }) });

/** @returns {Promise<typeof import('../../src/sw/steps.js')>} A fresh copy of the module. */
async function load() {
  return import(`../../src/sw/steps.js?${Math.random()}`);
}

test('review 1: no picture when the recorded tab is not the one in front; the step is kept with noPicture', async () => {
  const calls = fakeChrome({ tabActive: [false] });
  const { onStepEvent } = await load();
  const r = await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(r.accepted, true);
  assert.equal(calls.capture, 0);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], null);
  assert.equal(add?.['noPicture'], true);
});

test('review 1: no picture when the window has no focus', async () => {
  const calls = fakeChrome({ focused: false });
  const { onStepEvent } = await load();
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.capture, 0);
  assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
});

test('review 1: a capture is thrown away when the tab left the front during it', async () => {
  const calls = fakeChrome({ tabActive: [true, false] });
  const { onStepEvent } = await load();
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.capture, 1);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], null);
  assert.equal(add?.['noPicture'], true);
});

test('review 5: the picture carries the blur the top frame worked out, plus the event rectangles', async () => {
  const calls = fakeChrome();
  const { onStepEvent } = await load();
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  const ask = calls.page.find((m) => m['type'] === 'page/steps-rects');
  assert.deepEqual(ask?.['sessionId'], SESSION);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], PNG);
  assert.deepEqual(add?.['shotRects'], [{ x: 10, y: 20, width: 100, height: 30 }, { x: 1, y: 2, width: 3, height: 4 }]);
  assert.deepEqual(add?.['shotViewport'], { width: 1280, height: 720, devicePixelRatio: 1 });
});

test('review 5 / second review D: no picture when the top frame cannot answer, ran out of time, or sent bad numbers', async () => {
  for (const rects of [
    null,
    { ok: true, rects: [], complete: false, visible: true, viewport: { width: 1280, height: 720, devicePixelRatio: 1 } },
    { ok: true, rects: [], complete: true, visible: false, viewport: { width: 1280, height: 720, devicePixelRatio: 1 } },
    { ok: true, rects: [{ x: Infinity, y: 0, width: 1, height: 1 }], complete: true, visible: true, viewport: { width: 1280, height: 720, devicePixelRatio: 1 } },
    { ok: true, rects: [], complete: true, visible: true, viewport: { width: 0, height: 720, devicePixelRatio: 1 } },
  ]) {
    const calls = fakeChrome({ rects });
    const { onStepEvent } = await load();
    await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
    assert.equal(calls.capture, 0, JSON.stringify(rects));
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
  }
});

test('UX 3: Shuttle\'s frames are hidden for the picture and shown again right after it', async () => {
  const calls = fakeChrome();
  const { onStepEvent } = await load();
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.deepEqual(calls.log, ['hide', 'capture', 'show', 'stored']);
  const shotMessages = calls.page.filter((m) => m['type'] === 'page/ui-shot');
  assert.deepEqual(shotMessages.map((m) => [m['sessionId'], m['hidden']]), [[SESSION, true], [SESSION, false]]);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
});

test('UX 3: screen mode (no page host in a tab) takes the picture without asking to hide', async () => {
  const calls = fakeChrome();
  const g = /** @type {any} */ (globalThis);
  const get = g.chrome.storage.session.get;
  g.chrome.storage.session.get = async (/** @type {any} */ k) => {
    const out = await get(k);
    if (out.rec) out.rec = { ...out.rec, tabId: null };
    return out;
  };
  const { onStepEvent } = await load();
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.page.some((m) => m['type'] === 'page/ui-shot'), false);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
});

test('UX 2f: no picture when another page answers after it (a link opened it), or no page host answers', async () => {
  for (const docs of [['doc-1', 'doc-2'], [null]]) {
    const calls = fakeChrome({ docs });
    const { onStepEvent } = await load();
    const r = await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
    assert.equal(r.accepted, true);
    assert.equal(calls.capture, 1, JSON.stringify(docs));
    assert.equal(calls.offscreen.at(-1)?.['screenshot'], null);
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
  }
});

test('UX 2f: a picture never waits for the step before it to be stored; steps are stored in order', async () => {
  /** @type {() => void} */
  let release = () => undefined;
  const held = new Promise((resolve) => (release = () => resolve(undefined)));
  let first = true;
  const calls = fakeChrome({
    add: async () => {
      if (first) {
        first = false;
        await held;
      }
    },
  });
  const { onStepEvent } = await load();
  const a = onStepEvent({ sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  // The second step comes after the 0.5 s gap (no reuse of the first picture).
  const g = /** @type {any} */ (globalThis);
  const set = g.chrome.storage.session.set;
  g.chrome.storage.session.set = async (/** @type {any} */ v) => set({ ...v, lastShotAt: 0 });
  const b = onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), atMs: 2 }) }, sender);
  for (let i = 0; i < 50 && calls.capture < 2; i += 1) await new Promise((r) => setTimeout(r, 2));
  assert.equal(calls.capture, 2, 'the second picture is taken while the first step is still being stored');
  assert.equal(calls.log.includes('stored'), false);
  release();
  await Promise.all([a, b]);
  assert.deepEqual(calls.offscreen.map((m) => m['event'].atMs), [1, 2]);
});

const PAGE_A_SENDER = /** @type {chrome.runtime.MessageSender} */ ({ tab: /** @type {any} */ ({ id: 7, windowId: 3, active: true }), frameId: 0, documentId: 'page-A' });
const COVERED = 'data:image/png;base64,AQID';
/** @param {number} [x] */
const preshotMsg = (x = 40) => ({
  sessionId: SESSION,
  rects: [{ x, y: 50, width: 200, height: 30 }],
  uiRects: [{ x: 12, y: 632, width: 371, height: 76 }],
  viewport: { width: 1280, height: 720, devicePixelRatio: 1 },
});

test('UX 2f: a step whose page is gone gets the picture taken at its pointerdown, with the blur worked out then and Shuttle\'s frames painted over', async () => {
  const calls = fakeChrome({ rects: null });
  const { onStepPreshot, onStepEvent } = await load();
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  assert.equal(calls.capture, 1);
  assert.ok(calls.log.includes('cover'));
  // The page answers nothing any more (a link opened the next page).
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), action: 'click' }) }, PAGE_A_SENDER);
  assert.equal(calls.capture, 1, 'no second picture');
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], COVERED);
  assert.equal(add?.['noPicture'], false);
  assert.deepEqual(add?.['shotRects'], [{ x: 40, y: 50, width: 200, height: 30 }, { x: 1, y: 2, width: 3, height: 4 }]);
});

test('UX 2f: no preshot when the next page had painted before the picture was done; none for another page', async () => {
  for (const [top, sender] of /** @type {const} */ ([
    [{ documentId: 'page-B', result: 1 }, PAGE_A_SENDER],
    [{ documentId: 'page-A', result: null }, { ...PAGE_A_SENDER, documentId: 'page-C' }],
  ])) {
    const calls = fakeChrome({ rects: null, top });
    const { onStepPreshot, onStepEvent } = await load();
    await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
    await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), action: 'click' }) }, /** @type {any} */ (sender));
    assert.equal(calls.offscreen.at(-1)?.['screenshot'], null, JSON.stringify(top));
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
  }
});

test('UX 2f: a page that replaced it but had not painted yet keeps the preshot', async () => {
  const calls = fakeChrome({ rects: null, top: { documentId: 'page-B', result: Date.now() + 60_000 } });
  const { onStepPreshot, onStepEvent } = await load();
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), action: 'click' }) }, PAGE_A_SENDER);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], COVERED);
});

test('UX 2f: a link clicked under 0.5 s after a picture reuses that picture, even when its page is gone', async () => {
  const calls = fakeChrome({ rects: null });
  const { onStepPreshot, onStepEvent } = await load();
  // A button click: a picture now.
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), action: 'click' }) }, PAGE_A_SENDER);
  assert.equal(calls.capture, 1);
  // Right after it, a link: no second picture (Chrome allows 2 a second); the link opens the next
  // page before its step arrives, and the step reuses the picture before.
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent({ sessionId: SESSION, event: /** @type {any} */ ({ ...event(), action: 'click' }) }, PAGE_A_SENDER);
  assert.equal(calls.capture, 1, 'no second picture');
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['reuseLast'], true);
  assert.equal(add?.['noPicture'], false);
  // Shuttle's frames, hidden by the page for the picture, are shown again.
  assert.ok(calls.page.some((m) => m['type'] === 'page/ui-shot' && m['hidden'] === false));
});
