// @ts-check
/**
 * Step capture in the service worker (contracts 3.6 and 5.4): injects the steps script into the
 * recorded tab, checks every `sw/step-event` (sender tab, session, state), takes the screenshot
 * with `captureVisibleTab` (at most one every 500 ms; in between the last one is reused) and
 * hands the step to the recorder (`off/step-add`). Nothing is kept in variables: the time and tab
 * of the last capture are in `chrome.storage.session`.
 *
 * A picture is taken only when the step's tab is the active tab of a focused window, checked
 * right before and right after the capture (otherwise `captureVisibleTab` would show whatever
 * tab is in front); and only with the blur the top frame of that tab works out right before the
 * capture (`page/steps-rects`: its own private fields, same-origin frames, other-origin frames
 * whole). When either fails the step is kept without a picture (`noPicture`).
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

/**
 * Asks the top frame of the tab for the blur of a picture taken now.
 * @param {number} tabId
 * @param {string} sessionId
 * @returns {Promise<{ rects: { x: number, y: number, width: number, height: number }[], viewport: { width: number, height: number, devicePixelRatio: number } }|null>}
 *   null when the picture must not be taken (no answer, page too big to finish in time, tab
 *   hidden, or a bad answer).
 */
async function topFrameBlur(tabId, sessionId) {
  /** @type {Record<string, unknown>} */
  let reply;
  try {
    reply = await Promise.race([
      send(TARGET.PAGE, MSG.STEPS_RECTS, { sessionId }, { tabId, frameId: 0 }),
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
  if (!rects || !vpOk) return null;
  return {
    rects,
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
/** How long the page host may take to hide Shuttle's frames for a picture. */
const UI_HIDE_REPLY_MS = 400;
/** How long a picture taken at `pointerdown` (`sw/step-preshot`) waits for its step. */
const PRESHOT_MS = 1000;

/**
 * The picture taken at the last `pointerdown` or Enter, for the step it makes (and the typing it
 * ends). Held for at most PRESHOT_MS; a restarted worker simply takes a new picture. `reuse`: no
 * picture was taken because one of this tab was taken under CAPTURE_MIN_GAP_MS before (Chrome
 * allows 2 a second); the step reuses that one, also when its page is gone by the time it arrives.
 * @type {{ tabId: number, documentId: string, at: number } & ({ reuse: true } | { reuse: false, png: string,
 *   rects: { x: number, y: number, width: number, height: number }[],
 *   viewport: { width: number, height: number, devicePixelRatio: number } })|null}
 */
let preshot = null;
/** When the last preshot was asked for (at most one every CAPTURE_MIN_GAP_MS). */
let preshotAskedAt = 0;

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
 * @param {{ sessionId: string, rects: { x: number, y: number, width: number, height: number }[],
 *   uiRects: { x: number, y: number, width: number, height: number }[],
 *   viewport: { width: number, height: number, devicePixelRatio: number } }} msg
 * @param {chrome.runtime.MessageSender} sender A content script (checked by routeCheck).
 * @returns {Promise<Record<string, never>>}
 */
export function onStepPreshot(msg, sender) {
  const run = chain.then(() => takePreshot(msg, sender));
  chain = run.then(() => undefined, () => undefined);
  return run.then(() => ({}));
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
  const [rec, inFront, stored] = await Promise.all([
    getRecState(),
    isTabInFront(tab.id),
    chrome.storage.session.get([LAST_SHOT_KEY, LAST_SHOT_TAB_KEY]),
  ]);
  if (!rec || rec.sessionId !== msg.sessionId || !rec.captureSteps || rec.state !== 'recording' || !inFront) return;
  if (rec.tabId !== null ? tab.id !== rec.tabId : !tab.active) return;
  // A picture this recent (Chrome allows 2 a second): the step reuses it, even when a link opens
  // the next page before the step arrives. The frames the page hid for the picture come back.
  const recentShot = asked - Number(stored[LAST_SHOT_KEY] ?? 0) < CAPTURE_MIN_GAP_MS && stored[LAST_SHOT_TAB_KEY] === tab.id;
  if (recentShot || asked - preshotAskedAt < CAPTURE_MIN_GAP_MS) {
    preshot = { tabId: tab.id, documentId, at: asked, reuse: true };
    if (rec.tabId !== null) void shotUi(rec.sessionId, tab.id, false);
    return;
  }
  const rects = cleanRects(msg.rects);
  const uiRects = cleanRects(msg.uiRects);
  if (!rects || !uiRects) return;
  preshotAskedAt = asked;
  preshot = null;
  // At once: the next page can replace this one within 20 ms, so there is no waiting for the page
  // to paint Shuttle's frames hidden (it hid them when it asked); their place is painted over.
  // JPEG: encoded several times faster than PNG, so the picture is known to be done sooner (it
  // goes on as PNG; the stored step picture is WebP anyway).
  const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 95 }).catch(() => null);
  const doneAt = Date.now();
  if (rec.tabId !== null) void shotUi(rec.sessionId, tab.id, false);
  if (!png || !(await isTabInFront(tab.id)) || !(await onlyShows(tab.id, documentId, doneAt))) return;
  // Shuttle's frames may not be painted hidden yet: their place is painted over.
  const clean = await coverRects(png, uiRects, msg.viewport.width).catch(() => null);
  if (!clean) return;
  preshot = { tabId: tab.id, documentId, reuse: false, png: clean, rects, viewport: msg.viewport, at: doneAt };
}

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
    await Promise.all(
      frames.map((frameId) =>
        send(
          TARGET.PAGE,
          MSG.STEPS_START,
          // The user's words go to the top frame only (frames of other sites never see them); the
          // recorder applies them again to every step (recheckStepEvent).
          { sessionId: rec.sessionId, hideEmails: settings.hideEmails, words: frameId === 0 ? settings.hideWords : [] },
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
 * @param {{ sessionId: string, event: StepEvent }} msg
 * @param {chrome.runtime.MessageSender} sender A content script (checked by routeCheck).
 * @returns {Promise<{ accepted: boolean }>}
 */
export function onStepEvent(msg, sender) {
  const shot = chain.then(() => takeShot(msg, sender));
  chain = shot.then(() => undefined, () => undefined);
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
 * Checks a step event and takes its picture.
 * @param {{ sessionId: string, event: StepEvent }} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, unknown>|null>} The fields of `off/step-add`, or null when the
 *   event is not accepted.
 */
async function takeShot(msg, sender) {
  const rec = await getRecState();
  const tab = sender.tab;
  if (!rec || !tab || typeof tab.id !== 'number' || rec.sessionId !== msg.sessionId) return null;
  if (!rec.captureSteps || rec.state !== 'recording') return null;
  // Tab and steps-only sessions: the recorded tab only. Screen mode: the active tab only.
  if (rec.tabId !== null ? tab.id !== rec.tabId : !tab.active) return null;

  /** @type {string|null} */
  let screenshot = null;
  /** @type {{ x: number, y: number, width: number, height: number }[]|null} */
  let shotRects = null;
  /** @type {{ width: number, height: number, devicePixelRatio: number }|null} */
  let shotViewport = null;
  let reuseLast = false;
  const now = Date.now();
  const [stored, inFront] = await Promise.all([
    chrome.storage.session.get([LAST_SHOT_KEY, LAST_SHOT_TAB_KEY]),
    isTabInFront(tab.id),
  ]);
  const last = Number(stored[LAST_SHOT_KEY] ?? 0);
  const pre = preshot;
  if (pre && pre.tabId === tab.id && pre.documentId === sender.documentId && now - pre.at < PRESHOT_MS) {
    // The picture taken at this step's `pointerdown` (or Enter), on this same page: the page may
    // be gone by now (a link or a form opened the next one).
    preshot = null;
    if (pre.reuse) {
      reuseLast = true;
    } else {
      screenshot = pre.png;
      const own = cleanRects(msg.event.privateRects) ?? [];
      shotRects = [...pre.rects, ...own].slice(0, 2 * MAX_RECTS);
      shotViewport = pre.viewport;
      await chrome.storage.session.set({ [LAST_SHOT_KEY]: now, [LAST_SHOT_TAB_KEY]: tab.id });
    }
  } else if (inFront && now - last < CAPTURE_MIN_GAP_MS && stored[LAST_SHOT_TAB_KEY] === tab.id) {
    reuseLast = true;
  } else if (inFront) {
    // Tab and steps-only sessions show Shuttle's frames in the tab: hidden for the picture (in a
    // tab video they vanish for the few frames this takes; a clean picture matters more).
    const ownUi = rec.tabId !== null;
    const [blur, hiddenIn] = await Promise.all([
      topFrameBlur(tab.id, rec.sessionId),
      ownUi ? shotUi(rec.sessionId, tab.id, true) : null,
    ]);
    /** @type {string|null} */
    let png = null;
    if (blur) {
      // A step without a picture when this fails (restricted page, window not visible).
      png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }).catch(() => null);
    }
    const doneAt = Date.now();
    if (ownUi) {
      // The page that hid the frames must still be there after the picture: otherwise a link may
      // have opened another page in between, and the picture could show it with this page's blur.
      const shownIn = await shotUi(rec.sessionId, tab.id, false);
      if (hiddenIn === null || shownIn !== hiddenIn) png = null;
    }
    // A step of the top page: the picture must be of that page (a new page that answered for it
    // would give a picture of itself).
    if (png && sender.frameId === 0 && !(await onlyShows(tab.id, sender.documentId, doneAt))) png = null;
    if (blur && png) {
      try {
        // Still the tab in front? Otherwise the picture may be of another tab: dropped.
        if (await isTabInFront(tab.id)) {
          screenshot = png;
          // The blur of this picture: the top frame's, plus the event's own (never less).
          const own = cleanRects(msg.event.privateRects) ?? [];
          shotRects = [...blur.rects, ...own].slice(0, 2 * MAX_RECTS);
          shotViewport = blur.viewport;
          await chrome.storage.session.set({ [LAST_SHOT_KEY]: now, [LAST_SHOT_TAB_KEY]: tab.id });
        }
      } catch {
        screenshot = null; // A step without a picture (restricted page, window not visible).
      }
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
