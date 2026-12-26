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
 * @param {{ tabActive?: boolean[], focused?: boolean, rects?: Record<string, unknown>|null|(Record<string, unknown>|null)[],
 *   docs?: (string|null)[], add?: () => Promise<void>, top?: { documentId: string, result: number|null } }} o
 *   `rects`: the top frame's answers to `page/steps-rects` (of a list, the last one repeats).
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
  let asks = 0;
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
        const answer = Array.isArray(rects) ? (rects[Math.min(asks, rects.length - 1)] ?? null) : rects;
        if (m['type'] === 'page/steps-rects') asks += 1;
        if (answer === null) throw new Error('no answer');
        if (m['type'] === 'page/ui-shot') {
          calls.log.push(m['hidden'] ? 'hide' : 'show');
          const doc = docs[Math.min(shots, docs.length - 1)];
          shots += 1;
          return { ok: true, doc };
        }
        return answer ?? state();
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

const VIEW = `${'a1'.repeat(12)}:0`;
const NEXT_VIEW = `${'a1'.repeat(12)}:1`;
/** What the top frame answers. @param {Record<string, unknown>} [o] */
const state = (o = {}) => ({
  ok: true,
  rects: [{ x: 10, y: 20, width: 100, height: 30 }],
  complete: true,
  visible: true,
  viewport: { width: 1280, height: 720, devicePixelRatio: 1 },
  view: VIEW,
  changes: 0,
  ...o,
});
/** The page a step was made on. */
const ON_VIEW = { view: VIEW, ownPage: false };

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
  const r = await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(r.accepted, true);
  assert.equal(calls.capture, 0);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], null);
  assert.equal(add?.['noPicture'], true);
});

test('review 1: no picture when the window has no focus', async () => {
  const calls = fakeChrome({ focused: false });
  const { onStepEvent } = await load();
  await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.capture, 0);
  assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
});

test('review 1: a capture is thrown away when the tab left the front during it', async () => {
  const calls = fakeChrome({ tabActive: [true, false] });
  const { onStepEvent } = await load();
  await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.capture, 1);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], null);
  assert.equal(add?.['noPicture'], true);
});

test('review 5: the picture carries the blur the top frame worked out, plus the event rectangles', async () => {
  const calls = fakeChrome();
  const { onStepEvent } = await load();
  await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  const ask = calls.page.find((m) => m['type'] === 'page/steps-rects');
  assert.deepEqual(ask?.['sessionId'], SESSION);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], PNG);
  assert.deepEqual(add?.['shotRects'], [{ x: 10, y: 20, width: 100, height: 30 }, { x: 1, y: 2, width: 3, height: 4 }]);
  assert.deepEqual(add?.['shotViewport'], { width: 1280, height: 720, devicePixelRatio: 1 });
  assert.ok(Math.abs(Number(add?.['shotAt']) - Date.now()) < 5000, 'when the picture was taken');
});

test('review 5 / second review D: no picture when the top frame cannot answer, ran out of time, or sent bad numbers', async () => {
  for (const rects of [
    null,
    { ok: true, rects: [], complete: false, visible: true, viewport: { width: 1280, height: 720, devicePixelRatio: 1 }, view: VIEW, changes: 0 },
    { ok: true, rects: [], complete: true, visible: false, viewport: { width: 1280, height: 720, devicePixelRatio: 1 }, view: VIEW, changes: 0 },
    { ok: true, rects: [{ x: Infinity, y: 0, width: 1, height: 1 }], complete: true, visible: true, viewport: { width: 1280, height: 720, devicePixelRatio: 1 }, view: VIEW, changes: 0 },
    { ok: true, rects: [], complete: true, visible: true, viewport: { width: 0, height: 720, devicePixelRatio: 1 }, view: VIEW, changes: 0 },
  ]) {
    const calls = fakeChrome({ rects });
    const { onStepEvent } = await load();
    await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
    assert.equal(calls.capture, 0, JSON.stringify(rects));
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
  }
});

test('UX 3: Shuttle\'s frames are hidden for the picture and shown again right after it', async () => {
  const calls = fakeChrome();
  const { onStepEvent } = await load();
  await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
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
  await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  assert.equal(calls.page.some((m) => m['type'] === 'page/ui-shot'), false);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
});

test('UX 2f: no picture when another page answers after it (a link opened it), or no page host answers', async () => {
  for (const docs of [['doc-1', 'doc-2'], [null]]) {
    const calls = fakeChrome({ docs });
    const { onStepEvent } = await load();
    const r = await onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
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
  const a = onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ (event()) }, sender);
  // The second step comes after the 0.5 s gap (no reuse of the first picture).
  const g = /** @type {any} */ (globalThis);
  const set = g.chrome.storage.session.set;
  g.chrome.storage.session.set = async (/** @type {any} */ v) => set({ ...v, lastShotAt: 0 });
  const b = onStepEvent({ ...ON_VIEW, sessionId: SESSION, event: /** @type {any} */ ({ ...event(), atMs: 2 }) }, sender);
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
  view: VIEW,
  changes: 0,
});

const GONE = { documentId: 'page-B', result: null };
/** Page A opened page B, which paints only later; page A's last state is `last`. */
const pageGone = (/** @type {Record<string, unknown>} */ last = {}) => ({
  chrome: { rects: null, top: { ...GONE, result: Date.now() + 60_000 } },
  last: /** @type {any} */ ({ ...preshotMsg(), ...last }),
});
const click = (/** @type {Record<string, unknown>} */ o = {}) => /** @type {any} */ ({ view: VIEW, ownPage: true, sessionId: SESSION, event: { ...event(), action: 'click' }, ...o });

/**
 * A preshot during which page A goes away.
 * @param {Awaited<ReturnType<typeof load>>} sw
 * @param {any} last
 */
async function preshotOfPageGone(sw, last) {
  const run = sw.onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  setTimeout(() => void sw.onStepLeft(last), 15);
  await run;
}

test('UX 2f: a step whose page is gone gets the picture taken at its pointerdown, with the blur worked out then and Shuttle\'s frames painted over', async () => {
  const gone = pageGone();
  const calls = fakeChrome(gone.chrome);
  const sw = await load();
  await preshotOfPageGone(sw, gone.last);
  assert.equal(calls.capture, 1);
  assert.ok(calls.log.includes('cover'));
  await sw.onStepEvent(click(), PAGE_A_SENDER);
  assert.equal(calls.capture, 1, 'no second picture');
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['screenshot'], COVERED);
  assert.equal(add?.['noPicture'], false);
  assert.deepEqual(add?.['shotRects'], [{ x: 40, y: 50, width: 200, height: 30 }, { x: 1, y: 2, width: 3, height: 4 }]);
});

test('UX 2f / review 1: a page that is gone gives no picture when its fields changed before it went, or it never said, or the next page had painted', async () => {
  for (const [what, last, painted] of /** @type {[string, Record<string, unknown>|null, boolean][]} */ ([
    ['a field changed', { changes: 1 }, false],
    ['a field moved', { rects: [{ x: 41, y: 50, width: 200, height: 30 }] }, false],
    ['another address', { view: NEXT_VIEW }, false],
    ['it never said', null, false],
    ['the next page had painted', {}, true],
  ])) {
    const gone = pageGone(last ?? {});
    const calls = fakeChrome({ rects: null, top: painted ? { ...GONE, result: 1 } : gone.chrome.top });
    const sw = await load();
    if (last) await preshotOfPageGone(sw, gone.last);
    else await sw.onStepPreshot(preshotMsg(), PAGE_A_SENDER);
    await sw.onStepEvent(click(), PAGE_A_SENDER);
    assert.equal(calls.offscreen.at(-1)?.['screenshot'], null, what);
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true, what);
  }
});

/** The page as `preshotMsg` describes it. @param {Record<string, unknown>} [o] */
const asAsked = (o = {}) => state({ rects: preshotMsg().rects, ...o });

test('review 1 (single-page app): a preshot is dropped when the page changed under it; the step gets a picture with the new blur, or none when the address changed', async () => {
  for (const [what, now, picture] of /** @type {[string, Record<string, unknown>, boolean][]} */ ([
    ['a field moved', { rects: [{ x: 700, y: 420, width: 320, height: 48 }] }, true],
    ['a field came and went', { changes: 2 }, true],
    ['the window was resized', { viewport: { width: 900, height: 720, devicePixelRatio: 1 } }, true],
    ['another address', { view: NEXT_VIEW }, false],
  ])) {
    const calls = fakeChrome({ rects: asAsked(now) });
    const sw = await load();
    await sw.onStepPreshot(preshotMsg(), PAGE_A_SENDER);
    await sw.onStepEvent(click(), PAGE_A_SENDER);
    const add = calls.offscreen.at(-1);
    assert.notEqual(add?.['screenshot'], COVERED, what);
    assert.equal(add?.['noPicture'], !picture, what);
    if (picture) assert.deepEqual(add?.['shotRects']?.[0], asAsked(now).rects[0], what);
  }
});

test('review 1: an ordinary picture is dropped when the page answers differently after it', async () => {
  // Every try: another state after the picture than before it.
  for (const [after, tries] of /** @type {const} */ ([[null, 1], [state({ changes: 1 }), 2], [state({ view: NEXT_VIEW }), 2], [state({ rects: [] }), 2]])) {
    const calls = fakeChrome({ rects: [state(), after, state(), after] });
    const { onStepEvent } = await load();
    await onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
    assert.equal(calls.capture, tries);
    assert.equal(calls.offscreen.at(-1)?.['screenshot'], null, JSON.stringify(after));
    assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
  }
});

test('final review 3: a picture whose page changed around it is taken once more, with the new blur; never of another address', async () => {
  const moved = state({ changes: 1, rects: [{ x: 400, y: 20, width: 100, height: 30 }] });
  const calls = fakeChrome({ rects: [state(), moved] });
  const { onStepEvent } = await load();
  await onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
  assert.equal(calls.capture, 2);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
  assert.equal(calls.offscreen.at(-1)?.['shotRects'][0].x, 400);
  const next = fakeChrome({ rects: [state(), state({ view: NEXT_VIEW })] });
  await (await load()).onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
  assert.equal(next.capture, 1);
  assert.equal(next.offscreen.at(-1)?.['noPicture'], true);
});

test('final review 3: a second try never makes the picture of the next step wait', async () => {
  const calls = fakeChrome({ rects: [state(), state({ changes: 1 })] });
  const { onStepEvent } = await load();
  await Promise.all([onStepEvent(click({ ownPage: false }), PAGE_A_SENDER), onStepEvent(click({ ownPage: false }), PAGE_A_SENDER)]);
  assert.equal(calls.capture, 2);
  assert.deepEqual(calls.offscreen.map((m) => m['noPicture']), [true, false]);
});

test('final review 7: dropped captures count, so Chrome (2 a second) never refuses one', async () => {
  const calls = fakeChrome({ rects: [state(), state({ changes: 1 }), state({ changes: 2 }), state({ changes: 3 }), state({ changes: 4 })] });
  const chromeCapture = chrome.tabs.captureVisibleTab;
  let from = 0;
  let count = 0;
  /** @type {any} */ (chrome.tabs).captureVisibleTab = async () => {
    const now = Date.now();
    if (now - from >= 1000) [from, count] = [now, 0];
    count += 1;
    if (count > 2) throw new Error('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND');
    return /** @type {any} */ (chromeCapture)();
  };
  const { onStepEvent } = await load();
  await onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
  await onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
  assert.equal(calls.capture, 3);
  assert.deepEqual(calls.offscreen.map((m) => m['noPicture']), [true, false]);
});

test('final review 5: a step made before Stop is still taken while the recording stops, and Stop can wait for it', async () => {
  const calls = fakeChrome({ add: () => new Promise((resolve) => setTimeout(resolve, 50)) });
  const { onStepEvent, drainSteps } = await load();
  const stopped = { sessionId: SESSION, captureSteps: true, state: 'stopping', tabId: 7, clockAt: 5000 };
  await chrome.storage.session.set({ rec: stopped });
  const at = (/** @type {number} */ atMs) => click({ ownPage: false, event: { ...event(), action: 'click', atMs } });
  void onStepEvent(at(4990), PAGE_A_SENDER);
  void onStepEvent(at(5001), PAGE_A_SENDER);
  void onStepEvent(at(4995), PAGE_A_SENDER);
  await drainSteps();
  assert.deepEqual(calls.offscreen.map((m) => m['event'].atMs), [4990, 4995]);
  // A recorder that never answers does not hold Stop up.
  fakeChrome({ add: () => new Promise(() => undefined) });
  const stuck = await load();
  void stuck.onStepEvent(at(1), PAGE_A_SENDER);
  const from = Date.now();
  await stuck.drainSteps();
  assert.ok(Date.now() - from < 3000);
});

test('review 1: a step of the top page never gets a picture of another document', async () => {
  const calls = fakeChrome({ rects: state({ view: `${'b2'.repeat(12)}:0` }) });
  const { onStepEvent } = await load();
  await onStepEvent(click({ ownPage: false }), PAGE_A_SENDER);
  assert.equal(calls.capture, 0);
  assert.equal(calls.offscreen.at(-1)?.['noPicture'], true);
});

test('review 2: Enter that the page cancelled, then Enter again: the unused picture is kept, not swapped for an older one', async () => {
  const calls = fakeChrome({ rects: asAsked() });
  const { onStepPreshot, onStepEvent } = await load();
  // An older picture (over 0.5 s ago).
  await chrome.storage.session.set({ lastShotAt: Date.now() - 700, lastShotTab: 7, lastShotView: VIEW });
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  assert.equal(calls.capture, 1);
  await onStepEvent(click(), PAGE_A_SENDER);
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['reuseLast'], false);
  assert.equal(add?.['screenshot'], COVERED);
});

test('review 2: a second ask right after one that gave no picture makes the step take its own', async () => {
  const calls = fakeChrome({ rects: [asAsked({ changes: 1 })] });
  const { onStepPreshot, onStepEvent } = await load();
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent(click(), PAGE_A_SENDER);
  assert.equal(calls.offscreen.at(-1)?.['reuseLast'], false);
  assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
});

test('UX 2f: a link clicked under 0.5 s after a picture of its page reuses that picture, even when its page is gone', async () => {
  const calls = fakeChrome({ rects: [asAsked(), null] });
  const { onStepPreshot, onStepEvent } = await load();
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent(click(), PAGE_A_SENDER);
  assert.equal(calls.capture, 1);
  // Right after it, a link: no second picture (Chrome allows 2 a second); the link opens the next
  // page before its step arrives, and the step reuses the picture before.
  await onStepPreshot(preshotMsg(), PAGE_A_SENDER);
  await onStepEvent(click(), PAGE_A_SENDER);
  assert.equal(calls.capture, 1, 'no second picture');
  const add = calls.offscreen.at(-1);
  assert.equal(add?.['reuseLast'], true);
  assert.equal(add?.['noPicture'], false);
  // Shuttle's frames, hidden by the page for the picture, are shown again.
  assert.ok(calls.page.some((m) => m['type'] === 'page/ui-shot' && m['hidden'] === false));
});

test('review 3: a step under 0.5 s after a picture of another page (or address) never reuses it, in the top page or a frame', async () => {
  const other = `${'b2'.repeat(12)}:0`;
  for (const [view, frameId] of /** @type {const} */ ([[other, 0], [NEXT_VIEW, 0], [other, 4]])) {
    const calls = fakeChrome({ rects: state({ view }) });
    const { onStepEvent } = await load();
    await chrome.storage.session.set({ lastShotAt: Date.now() - 50, lastShotTab: 7, lastShotView: VIEW });
    await onStepEvent(click({ view: frameId === 0 ? view : `${'c3'.repeat(12)}:0`, ownPage: false }), { ...PAGE_A_SENDER, frameId });
    assert.equal(calls.offscreen.at(-1)?.['reuseLast'], false);
    assert.equal(calls.offscreen.at(-1)?.['screenshot'], PNG);
  }
  // The same page: reused.
  const calls = fakeChrome();
  const { onStepEvent } = await load();
  await chrome.storage.session.set({ lastShotAt: Date.now() - 50, lastShotTab: 7, lastShotView: VIEW });
  await onStepEvent(click({ ownPage: false }), { ...PAGE_A_SENDER, frameId: 4 });
  assert.equal(calls.offscreen.at(-1)?.['reuseLast'], true);
});

/** `drainSteps` against a page that answers with `answer`. @param {(m: any) => Promise<any>} answer */
async function flushWith(answer) {
  const calls = fakeChrome();
  const g = /** @type {any} */ (globalThis);
  g.chrome.tabs.sendMessage = async (/** @type {number} */ _tab, /** @type {any} */ m) => {
    calls.page.push(m);
    return answer(m);
  };
  const { drainSteps, endPause } = await load();
  const rec = /** @type {any} */ ({ sessionId: SESSION, captureSteps: true, state: 'stopping', tabId: 7, clockAt: 10 });
  return { calls, drainSteps, endPause, rec };
}

test('the page hears of a pause that ended, and is asked for unsent typing only at Stop while recording', async () => {
  const { calls, drainSteps, endPause, rec } = await flushWith(async () => ({ ok: true }));
  await endPause(rec, 20);
  await drainSteps(null);
  await drainSteps(rec);
  assert.deepEqual(calls.page.map((m) => [m['type'], m['from'], m['to'], m['stoppedAt']]), [['page/steps-paused', 10, 20, undefined], ['page/steps-flush', undefined, undefined, 10]]);
});

test('Stop: a page that never answers, or is gone, does not hold it', async () => {
  const hung = await flushWith(() => new Promise(() => undefined));
  let at = Date.now();
  await hung.drainSteps(hung.rec);
  assert.ok(Date.now() - at < 1500);
  const gone = await flushWith(() => Promise.reject(new Error('gone')));
  at = Date.now();
  await gone.drainSteps(gone.rec);
  assert.ok(Date.now() - at < 300);
});
