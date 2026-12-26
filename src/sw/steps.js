// @ts-check
/**
 * Step capture in the service worker (contracts 3.6 and 5.4): injects the steps script into the
 * recorded tab, checks every `sw/step-event` (sender tab, session, state), takes the screenshot
 * with `captureVisibleTab` (at most one every 500 ms; in between the last one of the same page is reused) and
 * hands the step to the recorder (`off/step-add`). Nothing is kept in variables: the time and tab
 * of the last capture are in `chrome.storage.session`.
 *
 * A picture is taken only when the step's tab is the active tab of a focused window, checked
 * right before and right after the capture (otherwise `captureVisibleTab` would show whatever
 * tab is in front); and only with the blur the top frame of that tab works out right before the
 * capture (`page/steps-rects`: its own private fields, same-origin frames, other-origin frames
 * whole), when that page reports the same after it (`sameState`). When any fails the step is kept
 * without a picture (`noPicture`).
 */

import { CAPTURE_MIN_GAP_MS, PATHS } from '../shared/constants.js';
import { ERR, MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { loadSettings, moveHideWords } from '../shared/settings.js';
import { getRecState } from '../shared/state.js';
import { isRestrictedUrl } from '../shared/lib.js';
import { combineFindings, originPattern, urlMatches } from '../lib/replay-check.js';

/** @typedef {import('../shared/types.js').RecState} RecState */
/** @typedef {import('../shared/types.js').StepEvent} StepEvent */

const LAST_SHOT_KEY = 'lastShotAt';
const LAST_SHOT_TAB_KEY = 'lastShotTab';
/** The page the last picture shows (`viewId()` of its top frame). */
const LAST_SHOT_VIEW_KEY = 'lastShotView';
/**
 * Captures asked for, dropped ones too, counted as Chrome does: two within a second of the first,
 * a third is refused. `{ from: number, count: number }`.
 */
const CAPTURES_KEY = 'captures';
const CAPTURES_PER_WINDOW = 2;
/** Chrome's second, and a little more for the way there. */
const CAPTURE_WINDOW_MS = 1010;
/** How long the top frame may take to answer `page/steps-rects`. */
const RECTS_REPLY_MS = 1500;
const MAX_RECTS = 500;

/**
 * True when the tab is the one in front: active in its window, and the window has focus.
 * @param {number} tabId
 * @returns {Promise<boolean>}
 */
export async function isTabInFront(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || tab.discarded) return false;
    const win = await chrome.windows.get(tab.windowId);
    return win.focused === true && win.state !== 'minimized';
  } catch {
    return false;
  }
}

/** @param {unknown} v @returns {v is number} */
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Rectangles from a page, kept only when every number is finite, at most 500.
 * @param {unknown} list
 * @returns {{ x: number, y: number, width: number, height: number }[]|null}
 */
function cleanRects(list) {
  if (!Array.isArray(list) || list.length > MAX_RECTS) return null;
  const out = [];
  for (const r of list) {
    if (!r || typeof r !== 'object' || ![r.x, r.y, r.width, r.height].every(finite)) return null;
    out.push({ x: r.x, y: r.y, width: Math.max(0, r.width), height: Math.max(0, r.height) });
  }
  return out;
}

/** @typedef {import('../page/steps-core.js').TopState} TopState */

/**
 * True when nothing the blur depends on changed between two answers of the top frame: a picture
 * taken in between shows private fields only where the blur is.
 * @param {TopState} a
 * @param {TopState} b
 */
const sameState = (a, b) =>
  a.view === b.view && a.changes === b.changes &&
  a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height &&
  a.viewport.devicePixelRatio === b.viewport.devicePixelRatio &&
  JSON.stringify(cleanRects(a.rects)) === JSON.stringify(cleanRects(b.rects));

/** @param {string} view @returns {string} The document part of a `viewId()`. */
const docOf = (view) => view.slice(0, view.indexOf(':'));

/**
 * Asks the top frame of the tab for the blur of a picture.
 * @param {number} tabId
 * @param {string} sessionId
 * @param {boolean} settled True before a picture: the answer comes when the state is on the screen.
 * @returns {Promise<TopState|null>}
 *   null when the picture must not be taken (no answer, page too big to finish in time, tab
 *   hidden, or a bad answer).
 */
async function topFrameBlur(tabId, sessionId, settled) {
  /** @type {Record<string, unknown>} */
  let reply;
  try {
    reply = await Promise.race([
      send(TARGET.PAGE, MSG.STEPS_RECTS, { sessionId, settled }, { tabId, frameId: 0 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), RECTS_REPLY_MS)),
    ]);
  } catch {
    return null;
  }
  if (reply['complete'] !== true || reply['visible'] !== true) return null;
  const rects = cleanRects(reply['rects']);
  const vp = /** @type {Record<string, unknown>|null} */ (reply['viewport'] ?? null);
  const vpOk =
    vp !== null && typeof vp === 'object' &&
    finite(vp['width']) && vp['width'] >= 1 && vp['width'] <= 20000 &&
    finite(vp['height']) && vp['height'] >= 1 && vp['height'] <= 20000 &&
    finite(vp['devicePixelRatio']) && vp['devicePixelRatio'] > 0 && vp['devicePixelRatio'] <= 10;
  const view = reply['view'];
  const changes = reply['changes'];
  if (!rects || !vpOk || typeof view !== 'string' || typeof changes !== 'number') return null;
  return {
    rects,
    view,
    changes,
    viewport: {
      width: /** @type {number} */ (vp['width']),
      height: /** @type {number} */ (vp['height']),
      devicePixelRatio: /** @type {number} */ (vp['devicePixelRatio']),
    },
  };
}

/**
 * Step events are handled one at a time, in the order they arrive: a typed value (sent at
 * `change`, when the field loses focus) and the click that moved focus arrive together, and the
 * click reuses the screenshot taken for the typing. The chain lives as long as the worker; it
 * holds no state.
 *
 * Two chains: pictures (`chain`) and `off/step-add` (`adds`), each in arrival order. A picture
 * never waits for the step before it to be stored (blur, encoding, database): a click on a link
 * that opens a page right after another step must be taken before the new page replaces this one.
 */
let chain = Promise.resolve();
/** @type {Promise<unknown>} */
let adds = Promise.resolve();
/** Pictures asked for that have not begun: a second try never makes them wait. */
let waiting = 0;

/**
 * Runs `take` when the pictures before it are done.
 * @template T
 * @param {() => Promise<T>} take
 * @returns {Promise<T>}
 */
function inTurn(take) {
  waiting += 1;
  const run = chain.then(() => {
    waiting -= 1;
    return take();
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

/** How long Stop waits for the steps still here (contracts 5.4). */
const DRAIN_MS = 2000;

/** How long Stop and Resume wait for the page (it can hang). */
const PAGE_REPLY_MS = 1000;

/**
 * Sends to every frame of the recorded tab; settles at the first answer, or when none comes.
 * @param {RecState} rec
 * @param {string} type
 * @param {Record<string, unknown>} fields
 * @returns {Promise<void>}
 */
async function tellFrames(rec, type, fields) {
  if (rec.tabId === null) return;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  await Promise.race([
    send(TARGET.PAGE, type, { sessionId: rec.sessionId, ...fields }, { tabId: rec.tabId }).catch(() => undefined),
    new Promise((resolve) => (timer = setTimeout(resolve, PAGE_REPLY_MS))),
  ]);
  clearTimeout(timer);
}

/**
 * A pause is over: the page keeps what was typed during it private. Before the new state is stored,
 * so before any step is taken again.
 * @param {RecState} paused
 * @param {number} to Epoch ms.
 * @returns {Promise<void>}
 */
export async function endPause(paused, to) {
  const pause = { from: paused.clockAt, to };
  const list = [...(await pausesOf(paused.sessionId)), pause];
  await chrome.storage.session.set({ [PAUSES_KEY]: { sessionId: paused.sessionId, list } });
  await tellFrames(paused, MSG.STEPS_PAUSED, pause);
}

/** The pauses that ended, for pages that load later: `{ sessionId, list: { from, to }[] }` (epoch ms). */
const PAUSES_KEY = 'stepPauses';

/** @param {string} sessionId @returns {Promise<{ from: number, to: number }[]>} */
async function pausesOf(sessionId) {
  const stored = /** @type {any} */ ((await chrome.storage.session.get(PAUSES_KEY))[PAUSES_KEY]);
  return stored?.sessionId === sessionId ? stored.list : [];
}

/**
 * Stop: waits until every step that arrived was handed to the recorder, at most DRAIN_MS.
 * @param {RecState|null} [typingIn] Stopped while recording: text still being typed comes first.
 * @returns {Promise<void>}
 */
export async function drainSteps(typingIn = null) {
  const end = Date.now() + DRAIN_MS;
  // Without any, no frame answers and this ends at once.
  if (typingIn) await tellFrames(typingIn, MSG.STEPS_FLUSH, { stoppedAt: typingIn.clockAt });
  /** @type {Promise<unknown>|null} */
  let seen = null;
  // Again when another one arrived meanwhile.
  while (seen !== adds && Date.now() < end) {
    seen = adds;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    await Promise.race([seen, new Promise((resolve) => (timer = setTimeout(resolve, end - Date.now())))]);
    clearTimeout(timer);
  }
}

/** @param {number} now @returns {Promise<{ from: number, count: number }>} The captures of this second. */
async function capturesAt(now) {
  const last = /** @type {{ from: number, count: number }|undefined} */ ((await chrome.storage.session.get(CAPTURES_KEY))[CAPTURES_KEY]);
  return last && Math.abs(now - last.from) < CAPTURE_WINDOW_MS ? last : { from: now, count: 0 };
}

/** @returns {Promise<number>} How long until Chrome allows another capture (0: now). */
async function captureWait() {
  const now = Date.now();
  const { from, count } = await capturesAt(now);
  return count < CAPTURES_PER_WINDOW ? 0 : from + CAPTURE_WINDOW_MS - now;
}

/**
 * `captureVisibleTab`, counted. Captures are taken one at a time (`chain`).
 * @param {number} windowId
 * @param {chrome.extensionTypes.ImageDetails} options
 * @returns {Promise<string|null>} null when Chrome refuses (restricted page, window not visible).
 */
async function capture(windowId, options) {
  const at = Date.now();
  const png = chrome.tabs.captureVisibleTab(windowId, options).catch(() => null);
  const { from, count } = await capturesAt(at);
  await chrome.storage.session.set({ [CAPTURES_KEY]: { from, count: count + 1 } });
  return png;
}
/** How long the page host may take to hide Shuttle's frames for a picture. */
const UI_HIDE_REPLY_MS = 400;
/** How long a picture taken at `pointerdown` (`sw/step-preshot`) waits for its step. */
const PRESHOT_MS = 1000;

/**
 * The picture taken at the last `pointerdown` or Enter, for the step it makes (and the typing it
 * ends). Held for at most PRESHOT_MS; a restarted worker simply takes a new picture. `reuse`: no
 * picture was taken because one of this page was taken under CAPTURE_MIN_GAP_MS before (Chrome
 * allows 2 a second); the step reuses that one, also when its page is gone by the time it arrives.
 * @type {{ tabId: number, view: string, at: number } & ({ reuse: true } | { reuse: false, png: string,
 *   rects: { x: number, y: number, width: number, height: number }[],
 *   viewport: { width: number, height: number, devicePixelRatio: number } })|null}
 */
let preshot = null;
/** When the last preshot was asked for (at most one every CAPTURE_MIN_GAP_MS). */
let preshotAskedAt = 0;
/** The last state of the page that went away after its preshot was asked for (`sw/step-left`). @type {TopState|null} */
let left = null;
/** How long that state may take to arrive. */
const LEFT_REPLY_MS = 200;

/**
 * `sw/step-left`.
 * @param {TopState} msg
 * @returns {Promise<Record<string, never>>}
 */
export async function onStepLeft(msg) {
  left = msg;
  return {};
}

/**
 * True when a preshot finished at `doneAt` can only show the page as it was when it was asked for:
 * the page says so now, or it is gone, said so when it went, and the next one had not painted yet.
 * @param {number} tabId
 * @param {string} documentId
 * @param {string} sessionId
 * @param {TopState} asked
 * @param {number} doneAt Epoch ms.
 * @returns {Promise<boolean>}
 */
async function unchangedSince(tabId, documentId, sessionId, asked, doneAt) {
  const now = await topFrameBlur(tabId, sessionId, false);
  if (now && docOf(now.view) === docOf(asked.view)) return sameState(now, asked);
  if (!(await onlyShows(tabId, documentId, doneAt))) return false;
  for (let waited = 0; waited < LEFT_REPLY_MS && left?.view !== asked.view; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return left !== null && sameState(left, asked);
}

/**
 * True when a picture finished at `doneAt` can only show the page `documentId`: it is still the
 * top page, or the page that replaced it painted for the first time after `doneAt` (until then
 * Chrome keeps the old page's picture on screen, or shows nothing). The first paint is waited for
 * (it is known some milliseconds after it happens), up to 1 s; without it, false. False too when
 * the top frame cannot be asked.
 * @param {number} tabId
 * @param {string|undefined} documentId
 * @param {number} doneAt Epoch ms.
 * @returns {Promise<boolean>}
 */
async function onlyShows(tabId, documentId, doneAt) {
  if (typeof documentId !== 'string') return false;
  /** @param {chrome.scripting.InjectionTarget} target */
  const firstPaint = async (target) => {
    const [result] = await chrome.scripting.executeScript({
      target,
      injectImmediately: true,
      func: () => {
        const paint = performance.getEntriesByName('first-paint')[0];
        return paint ? performance.timeOrigin + paint.startTime : null;
      },
    });
    return result ?? null;
  };
  try {
    const now = await firstPaint({ tabId, frameIds: [0] });
    if (!now) return false;
    if (now.documentId === documentId) return true;
    const next = now.documentId;
    for (let tries = 0; tries < 10; tries += 1) {
      const r = tries === 0 ? now : await firstPaint({ tabId, documentIds: [next] });
      const painted = r?.result;
      if (typeof painted === 'number') return painted > doneAt;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Paints each rectangle over with the colour around it (the median of a thin ring just outside):
 * Shuttle's frames in a picture taken before the page could paint them hidden.
 * @param {string} png An image data URL (PNG or JPEG).
 * @param {{ x: number, y: number, width: number, height: number }[]} rects CSS px.
 * @param {number} cssWidth The page's width in CSS px.
 * @returns {Promise<string>} A PNG data URL.
 */
async function coverRects(png, rects, cssWidth) {
  const binaryIn = atob(png.slice(png.indexOf(',') + 1));
  const bytesIn = new Uint8Array(binaryIn.length);
  for (let i = 0; i < binaryIn.length; i += 1) bytesIn[i] = binaryIn.charCodeAt(i);
  const bitmap = await createImageBitmap(new Blob([bytesIn]));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(bitmap, 0, 0);
  const k = bitmap.width / cssWidth;
  bitmap.close();
  const ring = 4;
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x * k) - ring);
    const y0 = Math.max(0, Math.floor(r.y * k) - ring);
    const x1 = Math.min(canvas.width, Math.ceil((r.x + r.width) * k) + ring);
    const y1 = Math.min(canvas.height, Math.ceil((r.y + r.height) * k) + ring);
    if (x1 <= x0 || y1 <= y0) continue;
    const px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    /** @type {number[][]} */
    const channels = [[], [], []];
    const w = x1 - x0;
    for (let i = 0; i < px.length; i += 4) {
      const x = (i / 4) % w;
      const y = Math.floor(i / 4 / w);
      if (x >= ring && x < w - ring && y >= ring && y < y1 - y0 - ring) continue;
      for (let c = 0; c < 3; c += 1) channels[c]?.push(px[i + c] ?? 0);
    }
    const median = channels.map((list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 255);
    ctx.fillStyle = `rgb(${median.join(',')})`;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(binary)}`;
}

/**
 * `sw/step-preshot`: the top frame of the recorded tab is about to make a step (`pointerdown`, or
 * Enter in a text field) and may open another page right after; the picture is taken now, with the
 * blur the page worked out now.
 * @param {TopState & { sessionId: string,
 *   uiRects: { x: number, y: number, width: number, height: number }[] }} msg
 * @param {chrome.runtime.MessageSender} sender A content script (checked by routeCheck).
 * @returns {Promise<Record<string, never>>}
 */
export function onStepPreshot(msg, sender) {
  return inTurn(() => takePreshot(msg, sender)).then(() => ({}));
}

/**
 * @param {Parameters<typeof onStepPreshot>[0]} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<void>}
 */
async function takePreshot(msg, sender) {
  const tab = sender.tab;
  const documentId = sender.documentId;
  if (!tab || typeof tab.id !== 'number' || sender.frameId !== 0 || typeof documentId !== 'string') return;
  const asked = Date.now();
  const [rec, inFront, stored, wait] = await Promise.all([
    getRecState(),
    isTabInFront(tab.id),
    chrome.storage.session.get([LAST_SHOT_KEY, LAST_SHOT_TAB_KEY, LAST_SHOT_VIEW_KEY]),
    captureWait(),
  ]);
  if (!rec || rec.sessionId !== msg.sessionId || !rec.captureSteps || rec.state !== 'recording' || !inFront) return;
  if (rec.tabId !== null ? tab.id !== rec.tabId : !tab.active) return;
  // A picture of this page this recent (Chrome allows 2 a second): the step reuses it, even when a
  // link opens the next page before the step arrives. The frames the page hid for the picture come
  // back. Without one, a preshot of this page that no step used yet (the page cancelled the key)
  // stays; otherwise the step takes its own picture.
  const recentShot = isRecent(stored, tab.id, msg.view, asked);
  if (recentShot || wait > 0 || asked - preshotAskedAt < CAPTURE_MIN_GAP_MS) {
    if (recentShot) preshot = { tabId: tab.id, view: msg.view, at: asked, reuse: true };
    else if (preshot?.reuse || preshot?.view !== msg.view) preshot = null;
    if (rec.tabId !== null) void shotUi(rec.sessionId, tab.id, false);
    return;
  }
  const rects = cleanRects(msg.rects);
  const uiRects = cleanRects(msg.uiRects);
  if (!rects || !uiRects) return;
  preshotAskedAt = asked;
  preshot = null;
  left = null;
  // At once: the next page can replace this one within 20 ms, so there is no waiting for the page
  // to paint Shuttle's frames hidden (it hid them when it asked); their place is painted over.
  // JPEG: encoded several times faster than PNG, so the picture is known to be done sooner (it
  // goes on as PNG; the stored step picture is WebP anyway).
  const png = await capture(tab.windowId, { format: 'jpeg', quality: 95 });
  const doneAt = Date.now();
  if (rec.tabId !== null) void shotUi(rec.sessionId, tab.id, false);
  if (!png || !(await isTabInFront(tab.id)) || !(await unchangedSince(tab.id, documentId, rec.sessionId, msg, doneAt))) return;
  // Shuttle's frames may not be painted hidden yet: their place is painted over.
  const clean = await coverRects(png, uiRects, msg.viewport.width).catch(() => null);
  if (!clean) return;
  preshot = { tabId: tab.id, view: msg.view, reuse: false, png: clean, rects, viewport: msg.viewport, at: doneAt };
}

/**
 * True when the last picture is of this page and under 500 ms old: a step reuses it.
 * @param {Record<string, unknown>} stored
 * @param {number} tabId
 * @param {string|undefined} view The page of the step.
 * @param {number} now
 */
const isRecent = (stored, tabId, view, now) =>
  now - Number(stored[LAST_SHOT_KEY] ?? 0) < CAPTURE_MIN_GAP_MS && stored[LAST_SHOT_TAB_KEY] === tabId &&
  view !== undefined && stored[LAST_SHOT_VIEW_KEY] === view;

/**
 * Hides (or shows again) Shuttle's own frames in the tab (pill, bubble) for a step picture, so
 * they are never in it. Hidden: the reply comes once a frame without them is painted.
 * @param {string} sessionId
 * @param {number} tabId
 * @param {boolean} hidden
 * @returns {Promise<string|null>} The answering document's token (`page/ui-shot`), or null.
 */
async function shotUi(sessionId, tabId, hidden) {
  try {
    const reply = await Promise.race([
      send(TARGET.PAGE, MSG.UI_SHOT, { sessionId, hidden }, { tabId, frameId: 0 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), UI_HIDE_REPLY_MS)),
    ]);
    return typeof reply['doc'] === 'string' ? reply['doc'] : null;
  } catch {
    return null; // No page host, or it did not answer in time.
  }
}

/**
 * Injects `steps.js` into every frame of the recorded tab that Shuttle may script, and starts
 * capture there. Shuttle's own frames (pill, bubble) are extension pages: they are never
 * injected, so they never get `page/steps-start`.
 * @param {RecState} rec
 * @returns {Promise<boolean>}
 */
export async function startSteps(rec) {
  if (!rec.captureSteps || rec.tabId === null) return false;
  try {
    const tab = await chrome.tabs.get(rec.tabId);
    if (tab.url && isRestrictedUrl(tab.url)) return false;
    const results = await chrome.scripting.executeScript({
      target: { tabId: rec.tabId, allFrames: true },
      files: [PATHS.stepsScript],
    });
    await moveHideWords().catch(() => undefined);
    const settings = await loadSettings();
    const frames = [...new Set(results.map((r) => r.frameId))];
    const pauses = await pausesOf(rec.sessionId);
    const now = await getRecState();
    if (now?.sessionId === rec.sessionId && now.state === 'paused') pauses.push({ from: now.clockAt, to: Date.now() });
    await Promise.all(
      frames.map((frameId) =>
        send(
          TARGET.PAGE,
          MSG.STEPS_START,
          // The user's words go to the top frame only (frames of other sites never see them); the
          // recorder applies them again to every step (recheckStepEvent).
          { sessionId: rec.sessionId, hideEmails: settings.hideEmails, words: frameId === 0 ? settings.hideWords : [], pauses },
          { tabId: /** @type {number} */ (rec.tabId), frameId },
        ).catch(() => undefined),
      ),
    );
    return frames.length > 0;
  } catch {
    return false;
  }
}

/** @param {RecState} rec @returns {Promise<void>} */
export async function stopSteps(rec) {
  if (!rec.captureSteps || rec.tabId === null) return;
  await send(TARGET.PAGE, MSG.STEPS_STOP, { sessionId: rec.sessionId }, { tabId: rec.tabId }).catch(() => undefined);
}

/**
 * `sw/step-event` from a steps script.
 * @param {{ sessionId: string, event: StepEvent, view: string, ownPage: boolean }} msg
 * @param {chrome.runtime.MessageSender} sender A content script (checked by routeCheck).
 * @returns {Promise<{ accepted: boolean }>}
 */
export function onStepEvent(msg, sender) {
  const shot = inTurn(() => takeShot(msg, sender));
  const run = adds.then(() => shot).then((fields) => (fields ? addStep(fields) : { accepted: false }));
  adds = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * @param {Record<string, unknown>} fields The fields of `off/step-add`.
 * @returns {Promise<{ accepted: boolean }>}
 */
async function addStep(fields) {
  try {
    const reply = await send(TARGET.OFFSCREEN, MSG.STEP_ADD, fields);
    return { accepted: typeof reply['index'] === 'number' };
  } catch {
    return { accepted: false };
  }
}

/**
 * Takes one picture of the tab in front.
 * @param {RecState} rec
 * @param {chrome.tabs.Tab} tab
 * @param {{ view: string, ownPage: boolean }} msg The page the step was made on.
 * @param {boolean} top The step was made in the top frame.
 * @returns {Promise<{ png: string, at: number, blur: TopState }|'changed'|null>} 'changed': the
 *   page was not the same before and after it.
 */
async function takePicture(rec, tab, msg, top) {
  const tabId = /** @type {number} */ (tab.id);
  const wait = await captureWait();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  // Tab and steps-only sessions show Shuttle's frames in the tab: hidden for the picture (in a
  // tab video they vanish for the few frames this takes; a clean picture matters more).
  const ownUi = rec.tabId !== null;
  const [blur, hiddenIn] = await Promise.all([
    topFrameBlur(tabId, rec.sessionId, true),
    ownUi ? shotUi(rec.sessionId, tabId, true) : null,
  ]);
  /** @type {string|null} */
  let png = null;
  // A step of the top page: the picture must be of that document (a new page that answered for it
  // would give a picture of itself) and, for a step that can open a page, of the same address.
  const ownPage = blur && (!top || (docOf(blur.view) === docOf(msg.view) && (!msg.ownPage || blur.view === msg.view)));
  // A step without a picture when this fails (restricted page, window not visible).
  if (blur && ownPage) png = await capture(tab.windowId, { format: 'png' });
  const at = Date.now();
  // The page must say the same after the picture as before it: otherwise a private field may be
  // where the blur is not.
  const after = png ? await topFrameBlur(tabId, rec.sessionId, false) : null;
  // The page that hid the frames must still be there after the picture: otherwise a link may
  // have opened another page in between, and the picture could show it with this page's blur.
  const samePage = !ownUi || ((await shotUi(rec.sessionId, tabId, false)) === hiddenIn && hiddenIn !== null);
  // Still the tab in front? Otherwise the picture may be of another tab: dropped.
  if (!blur || !png || !after || !samePage || !(await isTabInFront(tabId))) return null;
  return sameState(blur, after) ? { png, at, blur } : 'changed';
}

/**
 * Checks a step event and takes its picture.
 * @param {{ sessionId: string, event: StepEvent, view: string, ownPage: boolean }} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, unknown>|null>} The fields of `off/step-add`, or null when the
 *   event is not accepted.
 */
async function takeShot(msg, sender) {
  const rec = await getRecState();
  const tab = sender.tab;
  if (!rec || !tab || typeof tab.id !== 'number' || rec.sessionId !== msg.sessionId) return null;
  // A step made before Stop is still taken while the recording stops (`clockAt`: the moment of Stop).
  if (!rec.captureSteps || !(rec.state === 'recording' || (rec.state === 'stopping' && msg.event.atMs <= rec.clockAt))) return null;
  // Tab and steps-only sessions: the recorded tab only. Screen mode: the active tab only.
  if (rec.tabId !== null ? tab.id !== rec.tabId : !tab.active) return null;

  /** @type {string|null} */
  let screenshot = null;
  /** @type {{ x: number, y: number, width: number, height: number }[]|null} */
  let shotRects = null;
  /** @type {{ width: number, height: number, devicePixelRatio: number }|null} */
  let shotViewport = null;
  /** When the picture was taken (epoch ms). @type {number|null} */
  let shotAt = null;
  let reuseLast = false;
  const now = Date.now();
  const top = sender.frameId === 0;
  const [stored, inFront] = await Promise.all([
    chrome.storage.session.get([LAST_SHOT_KEY, LAST_SHOT_TAB_KEY, LAST_SHOT_VIEW_KEY]),
    isTabInFront(tab.id),
  ]);
  // A step in a frame does not know the top page: that one is asked, only when it matters.
  const view = top
    ? msg.view
    : now - Number(stored[LAST_SHOT_KEY] ?? 0) < CAPTURE_MIN_GAP_MS
      ? (await topFrameBlur(tab.id, rec.sessionId, false))?.view
      : undefined;
  const pre = preshot;
  if (pre && pre.tabId === tab.id && top && pre.view === msg.view && now - pre.at < PRESHOT_MS) {
    // The picture taken at this step's `pointerdown` (or Enter), on this same page: the page may
    // be gone by now (a link or a form opened the next one).
    preshot = null;
    if (pre.reuse) {
      reuseLast = true;
    } else {
      screenshot = pre.png;
      shotAt = pre.at;
      const own = cleanRects(msg.event.privateRects) ?? [];
      shotRects = [...pre.rects, ...own].slice(0, 2 * MAX_RECTS);
      shotViewport = pre.viewport;
      await chrome.storage.session.set({ [LAST_SHOT_KEY]: now, [LAST_SHOT_TAB_KEY]: tab.id, [LAST_SHOT_VIEW_KEY]: pre.view });
    }
  } else if (inFront && isRecent(stored, tab.id, view, now)) {
    reuseLast = true;
  } else if (inFront) {
    let taken = await takePicture(rec, tab, msg, top);
    // The page changed around the picture: once more, unless another step waits for its own. Only
    // of the page (address) the step was made on: the second one is later.
    if (taken === 'changed' && waiting === 0) taken = await takePicture(rec, tab, { ...msg, ownPage: true }, top);
    if (taken !== null && taken !== 'changed') {
      screenshot = taken.png;
      shotAt = taken.at;
      // The blur of this picture: the top frame's, plus the event's own (never less).
      const own = cleanRects(msg.event.privateRects) ?? [];
      shotRects = [...taken.blur.rects, ...own].slice(0, 2 * MAX_RECTS);
      shotViewport = taken.blur.viewport;
      await chrome.storage.session.set({ [LAST_SHOT_KEY]: taken.at, [LAST_SHOT_TAB_KEY]: tab.id, [LAST_SHOT_VIEW_KEY]: taken.blur.view });
    }
  }
  const noPicture = !reuseLast && screenshot === null;
  return {
    sessionId: rec.sessionId,
    event: msg.event,
    screenshot,
    reuseLast,
    shotRects,
    shotViewport,
    shotAt,
    noPicture,
  };
}

// ---------------------------------------------------------------------------------------------
// Check steps (contracts 5.5): look for a recorded step's element in a tab. Find only.
// ---------------------------------------------------------------------------------------------

/** The page script of the check (a classic script, injected with chrome.scripting). */
const CHECK_SCRIPT = 'src/page/check.js';

/**
 * `sw/check-step`: does the tab show the page of this step, and does exactly one element match
 * one of the step's selectors? Never clicks, types or changes anything: the page script only
 * counts matches, and outlines the element it found for a moment.
 * @param {{ tabId: number, step: import('../lib/replay-check.js').CheckStep, highlight: boolean }} msg
 * @returns {Promise<{ result: import('../lib/replay-check.js').CheckResult }>}
 */
export async function checkStep(msg) {
  const { tabId, step } = msg;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new ShuttleError(ERR.E_TAB_CLOSED, 'That tab is closed.');
  // Without access to the tab's site the browser leaves its address out. When the step's own site
  // is allowed, an address that is missing means the tab is on another site: not this step's page.
  const url = tab.url;
  const own = originPattern(step.urlPattern);
  const allowed = async () => (own ? chrome.permissions.contains({ origins: [own] }).catch(() => false) : false);
  if (typeof url !== 'string' || url === '') {
    if (await allowed()) return { result: { status: 'page-mismatch', rank: null, kind: null, matches: 0 } };
    throw new ShuttleError(ERR.E_PERMISSION_REFUSED, 'Shuttle needs access to the page to look at it.');
  }
  if (!urlMatches(url, step.urlPattern)) {
    return { result: { status: 'page-mismatch', rank: null, kind: null, matches: 0 } };
  }
  if (isRestrictedUrl(url)) throw new ShuttleError(ERR.E_RESTRICTED_PAGE, "Shuttle can't look at this page.");
  // A step with no target (a page that opened, a key pressed on the page) is checked by its
  // address alone. A step with a target but no usable selector (all were private) cannot be found.
  if (step.selectors.length === 0) {
    const none = step.role === null && step.name === null;
    return { result: { status: none ? 'ok' : 'missing', rank: null, kind: null, matches: 0 } };
  }
  const depth = step.frame?.length ?? 0;
  const arg = { op: 'find', selectors: step.selectors, role: step.role, name: step.name, depth };
  /** @type {import('../lib/replay-check.js').FrameFinding[]} */
  const frames = [];
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [CHECK_SCRIPT] });
    const runs = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (/** @type {any} */ a) => /** @type {any} */ (globalThis).shuttleCheckRun?.(a) ?? null,
      args: [arg],
    });
    for (const run of runs) {
      const r = /** @type {any} */ (run.result);
      if (!r || typeof r.href !== 'string' || !Number.isInteger(r.depth) || !Array.isArray(r.counts)) continue;
      frames.push({
        frameId: run.frameId,
        href: r.href,
        depth: r.depth,
        counts: step.selectors.map((_, i) => (Number.isInteger(r.counts[i]) ? r.counts[i] : 0)),
      });
    }
  } catch {
    // Only a missing permission is a refusal. A frame that went away or a page that is still
    // loading is passing: the panel looks again.
    if (!(await allowed())) {
      throw new ShuttleError(ERR.E_PERMISSION_REFUSED, 'Shuttle needs access to the page to look at it.');
    }
    throw new ShuttleError(ERR.E_INTERNAL, 'The page is not ready. Shuttle will look again.');
  }
  const { result, frameId } = combineFindings(step, frames);
  if (msg.highlight && result.status === 'ok' && result.rank !== null && frameId !== null) {
    const done = await chrome.scripting
      .executeScript({
        target: { tabId, frameIds: [frameId] },
        func: (/** @type {any} */ a) => /** @type {any} */ (globalThis).shuttleCheckRun?.(a) ?? null,
        args: [{ ...arg, op: 'highlight', index: result.rank - 1 }],
      })
      .catch(() => null);
    // Found but out of view: the page is not scrolled for it; the panel says so.
    if (done && done[0]?.result && /** @type {any} */ (done[0].result).done === false) result.offscreen = true;
  }
  return { result };
}
