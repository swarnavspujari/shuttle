// @ts-check
/**
 * Screen mode records in the control window (`src/recorder/`), not in the offscreen document:
 * a stream id from `chrome.desktopCapture.chooseDesktopMedia` works only in the page that opened
 * the picker. The window runs the same recorder (session.js: state, chunk persistence, live
 * upload, camera bubble, transcript segments) and answers the session's messages
 * (`off/countdown-done`, `off/countdown-cancel`, `off/command`, `off/bubble-layout`) that other
 * pages send. Follow-up jobs are written to IndexedDB and run by the offscreen document, because
 * the window closes after Stop.
 *
 * The one call the control window makes, after the picker returned `streamId`:
 *
 *   const { sessionId, videoId, control } = await recordScreenHere({ options, streamId });
 *
 * `control` sends the window's own commands to the session (a page does not receive its own
 * `runtime.sendMessage`): `control.countdownDone()`, `control.countdownCancel()`,
 * `control.command(command, reason)`, `control.bubbleLayout({ corner, size, hidden })`.
 * Closing the window stops the recording; the service worker finishes and opens it.
 */

import { MSG, TARGET, routeCheck, toErrorResponse } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { loadSettings, toRecExtras } from '../shared/settings.js';
import * as db from '../store/db.js';
import { jobId } from './jobs.js';
import * as session from './session.js';
import { addStep } from './step-store.js';

/** @typedef {import('../shared/types.js').RecOptions} RecOptions */
/** @typedef {import('../shared/types.js').Command} Command */
/** @typedef {import('../shared/types.js').StopReason} StopReason */
/** @typedef {import('./media.js').Layout} Layout */

const SESSION_TYPES = new Set([MSG.COUNTDOWN_DONE, MSG.COUNTDOWN_CANCEL, MSG.COMMAND, MSG.BUBBLE_LAYOUT, MSG.STEP_ADD]);

let listening = false;

/** Answers messages for the session this window hosts; leaves every other message alone. */
function listen() {
  if (listening) return;
  listening = true;
  const env = { extensionId: chrome.runtime.id, swUrl: chrome.runtime.getURL('src/sw/service-worker.js') };
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== TARGET.OFFSCREEN || !SESSION_TYPES.has(msg.type)) return false;
    if (!session.owns(msg.sessionId)) return false;
    const check = routeCheck(msg, sender, TARGET.OFFSCREEN, env);
    if (check === null) return false;
    if (check.ok !== true) {
      sendResponse(check);
      return false;
    }
    run(msg)
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((error) => sendResponse(toErrorResponse(error)));
    return true;
  });
}

/**
 * @param {Record<string, any>} msg
 * @returns {Promise<Record<string, unknown>>}
 */
async function run(msg) {
  switch (msg['type']) {
    case MSG.COUNTDOWN_DONE:
      return session.countdownDone(msg['sessionId']);
    case MSG.COUNTDOWN_CANCEL:
      return session.countdownCancel(msg['sessionId']);
    case MSG.COMMAND:
      return session.command(msg['sessionId'], msg['command'], msg['reason']);
    case MSG.STEP_ADD:
      return session.trackStep(addStep(/** @type {any} */ (msg)));
    default:
      return session.bubbleLayout(/** @type {any} */ (msg));
  }
}

/** Jobs: written to IndexedDB here, run by the offscreen document. */
const jobSink = {
  /**
   * @param {string} videoId
   * @param {import('../shared/types.js').JobType} type
   * @param {number} [n]
   * @param {{ first?: boolean, origin?: string }} [o]
   */
  async queue(videoId, type, n, { first, origin } = {}) {
    const id = jobId(videoId, type, n, origin);
    const job = await db.queueJob({ id, videoId, type, state: 'pending', attempts: 0, runAfter: Date.now(), version: 0, error: null, ...(first ? { first } : {}), ...(origin ? { origin } : {}) });
    await send(TARGET.SW, MSG.JOB_KICK, { videoId }).catch(() => undefined);
    return job;
  },
};

/**
 * Starts a screen recording in this page (the control window).
 * @param {{ options: RecOptions, streamId: string }} o `streamId` from `chooseDesktopMedia` in
 *   this page; `options.source` must be 'screen'.
 * @returns {Promise<{ sessionId: string, videoId: string, control: {
 *   countdownDone(): Promise<unknown>, countdownCancel(): Promise<unknown>,
 *   command(command: Command, reason?: StopReason|null): Promise<unknown>,
 *   bubbleLayout(layout: Layout): Promise<unknown> } }>}
 */
export async function recordScreenHere({ options, streamId }) {
  session.configure({ jobs: jobSink, onIdleChange: () => undefined });
  listen();
  const reply = await send(TARGET.SW, MSG.REC_START, { options: { ...options, source: 'screen' }, tabId: null, streamId: null });
  const sessionId = String(reply['sessionId']);
  const videoId = String(reply['videoId']);
  const win = await chrome.windows.getCurrent().catch(() => null);
  const settings = await loadSettings();
  await session.begin({
    sessionId,
    videoId,
    options: { ...options, source: 'screen' },
    streamId,
    tabId: null,
    windowId: typeof win?.id === 'number' ? win.id : null,
    extras: toRecExtras(settings, Date.now()),
  });
  // The corner and size chosen in this window before the picker closed.
  if (session.owns(sessionId)) session.bubbleLayout({ sessionId, ...settings.screenBubble, hidden: false });
  return {
    sessionId,
    videoId,
    control: {
      countdownDone: () => session.countdownDone(sessionId),
      countdownCancel: () => session.countdownCancel(sessionId),
      command: (command, reason = null) => session.command(sessionId, command, command === 'stop' ? (reason ?? 'stopped') : null),
      bubbleLayout: (layout) => Promise.resolve(session.bubbleLayout({ sessionId, ...layout })),
    },
  };
}
