// @ts-check
/**
 * Starting and controlling a recording from the service worker (sections 3.1, 3.4, 3.5):
 * `sw/rec-start`, `sw/open-recorder`, the keyboard commands, and the events that end a session
 * (recorded tab closed, control window closed).
 *
 * The service worker mints the tab stream id (`tabCapture`, which needs the user's click on the
 * extension or the command shortcut, i.e. `activeTab`) and hands everything to the offscreen
 * document, which owns the session from then on.
 */

import { PATHS } from '../shared/constants.js';
import { ERR, MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { getRecState } from '../shared/state.js';
import { loadSettings, toRecExtras, toRecOptions } from '../shared/settings.js';
import { isRestrictedUrl, newVideoId } from '../shared/lib.js';
import { ensureOffscreen, hasOffscreen, recoverNow } from './offscreen.js';
import { flashStartFailed, openReview, setBadge } from './ui.js';

/** @typedef {import('../shared/types.js').RecOptions} RecOptions */
/** @typedef {import('../shared/types.js').RecState} RecState */

/** Control window sizes (screens.md 3). */
const RECORDER_WINDOW = Object.freeze({
  screen: { width: 420, height: 560 },
  camera: { width: 720, height: 520 },
});

/**
 * The tab's viewport in device pixels (CSS size times devicePixelRatio, which includes the page
 * zoom): a tab video is recorded at this size, capped at the quality size. Without it Chrome
 * scales the tab up to the quality size (a 1280x720 tab became a 1920x1080 video).
 * @param {number} tabId
 * @returns {Promise<{ width: number, height: number }|null>} null when the page cannot be asked.
 */
async function tabSize(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => [window.innerWidth, window.innerHeight, window.devicePixelRatio],
    });
    const [w, h, dpr] = /** @type {unknown[]} */ (result?.result ?? []);
    const ok = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
    if (!ok(w) || !ok(h) || !ok(dpr)) return null;
    const px = (/** @type {number} */ v) => Math.min(20000, Math.max(2, Math.round(v * /** @type {number} */ (dpr))));
    return { width: px(/** @type {number} */ (w)), height: px(/** @type {number} */ (h)) };
  } catch {
    return null;
  }
}

/** @param {string} code @returns {Promise<void>} */
async function noteStartError(code) {
  await chrome.storage.session.set({ lastError: { code, at: Date.now() } });
  await flashStartFailed();
}

/** @returns {Promise<boolean>} True when a session exists (stored or in the offscreen document). */
async function sessionExists() {
  if (await getRecState()) return true;
  if (!(await hasOffscreen())) return false;
  try {
    const reply = await send(TARGET.OFFSCREEN, MSG.PING);
    return reply['recording'] === true;
  } catch {
    return false;
  }
}

/**
 * `sw/rec-start`.
 * @param {{ options: RecOptions, tabId: number|null, streamId: string|null }} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<{ sessionId: string, videoId: string }>}
 */
export async function startRecording(msg, sender) {
  const { options } = msg;
  if (await sessionExists()) throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'A recording is already running.');

  let tabId = msg.tabId;
  /** @type {number|null} */
  let windowId = null;
  /** The recorded tab's title: the video's first title (names.js `autoTitle`). @type {string|null} */
  let pageTitle = null;
  let streamId = msg.streamId;
  /** @type {{ width: number, height: number }|null} */
  let size = null;
  try {
    if (options.kind === 'steps' || options.source === 'tab') {
      if (tabId === null) {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = active?.id ?? null;
      }
      if (tabId === null) throw new ShuttleError(ERR.E_CAPTURE_FAILED, 'There is no tab to record.');
      const tab = await chrome.tabs.get(tabId);
      if (tab.url && isRestrictedUrl(tab.url)) {
        throw new ShuttleError(ERR.E_RESTRICTED_PAGE, "Chrome doesn't let extensions record this page.");
      }
      windowId = tab.windowId;
      pageTitle = typeof tab.title === 'string' && tab.title !== '' ? tab.title.slice(0, 1000) : null;
      if (options.kind === 'video') {
        try {
          streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
        } catch {
          throw new ShuttleError(ERR.E_CAPTURE_FAILED, "Shuttle couldn't record this tab.");
        }
        size = await tabSize(tabId);
      } else {
        streamId = null;
      }
    } else {
      tabId = null;
      windowId = sender.tab?.windowId ?? null;
      if (options.source === 'camera') streamId = null;
    }

    const sessionId = crypto.randomUUID();
    const videoId = newVideoId(crypto.getRandomValues(new Uint8Array(16)));
    // The offscreen document runs the jobs after Stop in every mode.
    await ensureOffscreen();
    // Screen mode records in the control window itself (a desktop stream id works only in the
    // page that opened the picker): it starts the session with these ids (window-host.js).
    if (options.kind === 'video' && options.source === 'screen') return { sessionId, videoId };
    const extras = toRecExtras(await loadSettings(), Date.now());
    await send(TARGET.OFFSCREEN, MSG.REC_BEGIN, { sessionId, videoId, options, streamId, tabId, windowId, extras, pageTitle, tabSize: size });
    return { sessionId, videoId };
  } catch (error) {
    const code = error instanceof ShuttleError ? error.code : ERR.E_CAPTURE_FAILED;
    if (code !== ERR.E_ALREADY_RECORDING) await noteStartError(code);
    if (error instanceof ShuttleError) throw error;
    throw new ShuttleError(ERR.E_CAPTURE_FAILED, "Shuttle couldn't start recording.");
  }
}

/**
 * `sw/open-recorder`: the control window for screen and camera modes.
 * @param {{ options: RecOptions }} msg
 * @returns {Promise<{ windowId: number }>}
 */
export async function openRecorder(msg) {
  if (await sessionExists()) throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'A recording is already running.');
  const mode = msg.options.source === 'camera' ? 'camera' : 'screen';
  const size = RECORDER_WINDOW[mode];
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL(`${PATHS.recorder}?source=${mode}`),
    type: 'popup',
    width: size.width,
    height: size.height,
    focused: true,
  });
  if (win?.id === undefined) throw new ShuttleError(ERR.E_INTERNAL, 'Something went wrong. Try again.');
  return { windowId: win.id };
}

/**
 * @param {RecState} rec
 * @param {import('../shared/types.js').Command} command
 * @param {import('../shared/types.js').StopReason|null} [reason]
 * @returns {Promise<void>}
 */
export async function sendCommand(rec, command, reason = null) {
  await send(TARGET.OFFSCREEN, MSG.COMMAND, { sessionId: rec.sessionId, command, reason });
}

/**
 * Keyboard commands (3.4).
 * @param {string} name
 * @param {chrome.tabs.Tab|undefined} tab
 * @returns {Promise<void>}
 */
export async function onCommand(name, tab) {
  const rec = await getRecState();
  if (name === 'toggle-pause') {
    if (rec?.state === 'recording') await sendCommand(rec, 'pause');
    else if (rec?.state === 'paused') await sendCommand(rec, 'resume');
    return;
  }
  if (name !== 'toggle-recording') return;
  if (rec) {
    if (rec.state === 'countdown' || rec.state === 'starting') await sendCommand(rec, 'discard');
    else if (rec.state === 'recording' || rec.state === 'paused') await sendCommand(rec, 'stop', 'stopped');
    return;
  }
  const options = toRecOptions(await loadSettings(), 'video');
  if (options.source === 'tab') {
    const tabId = tab?.id ?? null;
    await startRecording({ options, tabId, streamId: null }, {});
  } else {
    await openRecorder({ options });
  }
}

/**
 * The recorded tab was closed: stop (3.1, `tab-closed`).
 * @param {number} tabId
 * @returns {Promise<void>}
 */
export async function onTabRemoved(tabId) {
  const rec = await getRecState();
  if (!rec || rec.tabId !== tabId) return;
  if (rec.kind === 'video' && rec.source !== 'tab') return;
  if (rec.state === 'recording' || rec.state === 'paused') await sendCommand(rec, 'stop', 'tab-closed');
  else if (rec.state === 'countdown' || rec.state === 'starting') await sendCommand(rec, 'discard');
}

/**
 * The control window was closed: stop (screen and camera modes).
 * @param {number} windowId
 * @returns {Promise<void>}
 */
export async function onWindowRemoved(windowId) {
  const rec = await getRecState();
  if (!rec || rec.windowId !== windowId || rec.source === 'tab' || rec.kind === 'steps') return;
  if (rec.source === 'screen') {
    // The window was the recorder: what it wrote is on disk (flushed every second). Finish it in
    // the offscreen document as a normal Stop, then show it.
    const wasRecording = rec.state === 'recording' || rec.state === 'paused' || rec.state === 'stopping';
    await recoverNow(rec.videoId);
    await setBadge(null).catch(() => undefined);
    if (wasRecording) await openReview(rec).catch(() => undefined);
    return;
  }
  if (rec.state === 'recording' || rec.state === 'paused') await sendCommand(rec, 'stop', 'stopped');
  else if (rec.state === 'countdown' || rec.state === 'starting') await sendCommand(rec, 'discard');
}

/**
 * `sw/focus-recording`: brings the recorded tab or the control window to the front.
 * @returns {Promise<void>}
 */
export async function focusRecording() {
  const rec = await getRecState();
  if (!rec) return;
  if (rec.tabId !== null) {
    const tab = await chrome.tabs.update(rec.tabId, { active: true });
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  } else if (rec.windowId !== null) {
    await chrome.windows.update(rec.windowId, { focused: true, state: 'normal' });
  }
}
