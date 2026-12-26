// @ts-check
/**
 * Service worker entry. Every listener is registered at the top level, on every start, because
 * Chrome stops the worker whenever it is idle. The worker keeps nothing in variables between
 * events: the session lives in the offscreen document, and the copy the pages read is in
 * `chrome.storage.session` (written here, verbatim from the offscreen document).
 */

import { PATHS } from '../shared/constants.js';
import { migrateSettings } from '../shared/settings.js';
import { MSG, TARGET, routeCheck, toErrorResponse } from '../shared/protocol.js';
import { FOLDER_COPY_KEY, PROGRESS_KEY, REC_KEY, getRecState } from '../shared/state.js';
import { closeIfIdle, ensureOffscreen, forwardJob, recoverIfNeeded } from './offscreen.js';
import {
  focusRecording,
  onCommand,
  onTabRemoved,
  onWindowRemoved,
  openRecorder,
  startRecording,
} from './record.js';
import { frameHello, frameLayout, isTabSession, mountUi, openReview, setBadge, unmountUi, updateUi } from './ui.js';
import { checkStep, drainSteps, endPause, onStepEvent, onStepLeft, onStepPreshot, startSteps, stopSteps } from './steps.js';

/** @typedef {import('../shared/types.js').RecState} RecState */

const env = {
  extensionId: chrome.runtime.id,
  swUrl: chrome.runtime.getURL(PATHS.serviceWorker),
};

/**
 * State changes are applied one at a time, in the order they arrive (each one compares with the
 * stored state before it). This chain lives only as long as the worker; it holds no state.
 */
let stateChain = Promise.resolve();

/**
 * `sw/rec-state`: stores the state verbatim and does the side effects of the transition (3.1).
 * @param {RecState|null} next
 * @returns {Promise<void>}
 */
async function applyRecState(next) {
  const prev = await getRecState();
  if (prev?.state === 'paused' && prev.captureSteps && prev.sessionId === next?.sessionId && (next.state === 'recording' || next.state === 'countdown')) {
    await endPause(prev, next.clockAt);
  }
  await chrome.storage.session.set({ [REC_KEY]: next });
  await setBadge(next).catch(() => undefined);

  if (!next) {
    if (prev && isTabSession(prev)) {
      await stopSteps(prev);
      await unmountUi(prev);
    }
    return;
  }
  const tabSession = isTabSession(next);
  const sameSession = prev?.sessionId === next.sessionId;
  if (tabSession) {
    const wasStarting = !sameSession || prev?.state === 'starting';
    const wasRunning = sameSession && (prev?.state === 'recording' || prev?.state === 'paused');
    if ((wasStarting && (next.state === 'countdown' || next.state === 'recording')) || (wasRunning && next.state === 'countdown')) {
      await mountUi(next, next.state === 'countdown');
      if (wasStarting) await startSteps(next);
    } else if (sameSession && prev && prev.cameraHidden !== next.cameraHidden) {
      await updateUi(next);
    }
  }
  if (next.state === 'stopped') {
    if (tabSession) {
      await stopSteps(next);
      await unmountUi(next);
    }
    await openReview(next).catch(() => undefined);
    await setBadge(null).catch(() => undefined);
    await chrome.storage.session.set({ [REC_KEY]: null });
  }
}

/**
 * `sw/progress`.
 * @param {string} videoId
 * @param {import('../shared/types.js').JobProgress|null} progress
 */
async function applyProgress(videoId, progress) {
  const stored = await chrome.storage.session.get(PROGRESS_KEY);
  /** @type {Record<string, unknown>} */
  const all = { ...(stored[PROGRESS_KEY] ?? {}) };
  if (progress) all[videoId] = progress;
  else delete all[videoId];
  await chrome.storage.session.set({ [PROGRESS_KEY]: all });
}

/**
 * @param {Record<string, any>} msg Checked by routeCheck.
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, unknown>>}
 */
async function handle(msg, sender) {
  switch (msg['type']) {
    case MSG.REC_START:
      return startRecording(/** @type {any} */ (msg), sender);
    case MSG.OPEN_RECORDER:
      return openRecorder(/** @type {any} */ (msg));
    case MSG.REC_STATE: {
      /** @type {RecState|null} */
      let prev = null;
      stateChain = stateChain
        .then(async () => {
          prev = await getRecState();
          await applyRecState(msg['state']);
        })
        .catch(() => undefined);
      await stateChain;
      const was = /** @type {RecState|null} */ (prev);
      // Stop waits for this answer: the steps made before it are on their way to the recorder first.
      if (msg['state']?.state === 'stopping' && msg['state'].captureSteps) {
        await drainSteps(was?.state === 'recording' && was.sessionId === msg['state'].sessionId ? msg['state'] : null);
      }
      return {};
    }
    case MSG.PROGRESS:
      await applyProgress(msg['videoId'], msg['progress']);
      return {};
    case MSG.STEP_EVENT:
      return onStepEvent(/** @type {any} */ (msg), sender);
    case MSG.STEP_PRESHOT:
      return onStepPreshot(/** @type {any} */ (msg), sender);
    case MSG.STEP_LEFT:
      return onStepLeft(/** @type {any} */ (msg));
    case MSG.CHECK_STEP:
      return checkStep(/** @type {any} */ (msg));
    case MSG.INJECT_UI: {
      const rec = await getRecState();
      if (!rec || rec.tabId !== msg['tabId'] || !isTabSession(rec)) return { injected: false };
      if (rec.state !== 'recording' && rec.state !== 'paused') return { injected: false };
      const injected = await mountUi(rec, false);
      if (injected) await startSteps(rec);
      return { injected };
    }
    case MSG.FRAME_HELLO:
      return frameHello(sender);
    case MSG.FRAME_LAYOUT:
      return frameLayout(/** @type {any} */ (msg), sender);
    case MSG.FOCUS_RECORDING:
      await focusRecording();
      return {};
    case MSG.ENSURE_OFFSCREEN:
      await recoverIfNeeded();
      await ensureOffscreen();
      return {};
    case MSG.JOB_KICK:
      return forwardJob(MSG.KICK, { videoId: msg['videoId'] });
    case MSG.JOB_HIDE:
      return forwardJob(MSG.HIDE_CHANGED, {});
    case MSG.JOB_RETRY:
      return forwardJob(MSG.RETRY, { videoId: msg['videoId'], job: msg['job'] });
    case MSG.JOB_DELETE:
      return forwardJob(MSG.DELETE_VIDEO, { videoId: msg['videoId'], origin: msg['origin'] });
    case MSG.JOB_SEND:
      return forwardJob(MSG.SEND, { videoId: msg['videoId'], cancel: msg['cancel'] });
    case MSG.JOB_UNSEND:
      return forwardJob(MSG.UNSEND, { videoId: msg['videoId'] });
    case MSG.FOLDER_SAVE:
      return forwardJob(MSG.FOLDER_COPY, { videoId: msg['videoId'] });
    case MSG.FOLDER_STATE:
      // The pages watch this key and read the copy from the store.
      await chrome.storage.session.set({ [FOLDER_COPY_KEY]: { videoId: msg['videoId'], at: Date.now() } });
      return {};
    case MSG.OFFSCREEN_IDLE:
      return closeIfIdle();
    case MSG.LIFECYCLE:
      // The document stays open while jobs are pending (it only asks to close when idle).
      return {};
    default:
      return {};
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const check = routeCheck(msg, sender, TARGET.SW, env);
  if (check === null) return false;
  if (check.ok !== true) {
    sendResponse(check);
    return false;
  }
  handle(msg, sender)
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((error) => sendResponse(toErrorResponse(error)));
  return true;
});

chrome.commands.onCommand.addListener((name, tab) => {
  void onCommand(name, tab).catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void onTabRemoved(tabId).catch(() => undefined);
});

chrome.windows.onRemoved.addListener((windowId) => {
  void onWindowRemoved(windowId).catch(() => undefined);
});

// All-pages access granted (3.6 rule 2): bring the page UI back after every navigation of the
// recorded tab.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== 'complete') return;
  void (async () => {
    const rec = await getRecState();
    if (!rec || rec.tabId !== tabId || !isTabSession(rec)) return;
    if (rec.state !== 'recording' && rec.state !== 'paused') return;
    if (!(await chrome.permissions.contains({ origins: ['<all_urls>'] }))) return;
    await mountUi(rec, false);
    await startSteps(rec);
  })().catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void recoverIfNeeded().catch(() => undefined);
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL(PATHS.welcome) });
  } else if (details.reason === 'update') {
    // The "hide emails" copy for the offscreen document (written on settings saves only before 0.3).
    // Then what an older version left unsent (0.3.0 did not send steps after Stop) goes out now.
    void migrateSettings()
      .catch(() => undefined)
      .then(() => recoverIfNeeded())
      .catch(() => undefined);
  }
});
