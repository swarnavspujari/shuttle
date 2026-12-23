// @ts-check
/**
 * Offscreen document: message router (section 5). It owns the live recording (session.js) and
 * the job queue (jobs.js). It has `chrome.runtime` only; everything else goes through the
 * service worker.
 */

import { OFFSCREEN_IDLE_MS } from '../shared/constants.js';
import { ERR, MSG, ShuttleError, TARGET, routeCheck, toErrorResponse } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import * as db from '../store/db.js';
import * as opfs from '../store/opfs.js';
import { createJobQueue } from './jobs.js';
import * as session from './session.js';
import { cancelSend, catchUp, createHandlers, hideSettingsChanged, kick, reportProgress, startSend } from './tasks.js';
import { addStep } from './step-store.js';

const env = {
  extensionId: chrome.runtime.id,
  swUrl: chrome.runtime.getURL('src/sw/service-worker.js'),
};

/** Messages for one session: only the document that hosts it answers. */
const SESSION_TYPES = new Set([MSG.COUNTDOWN_DONE, MSG.COUNTDOWN_CANCEL, MSG.COMMAND, MSG.BUBBLE_LAYOUT, MSG.STEP_ADD]);

/** @type {ReturnType<typeof setTimeout>|null} */
let idleTimer = null;
let jobsOpen = false;

/** Asks the service worker to close this document after 60 s with nothing to do. */
function scheduleIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (session.isLive() || jobsOpen) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (session.isLive() || jobsOpen) return;
    send(TARGET.SW, MSG.OFFSCREEN_IDLE).catch(() => undefined);
  }, OFFSCREEN_IDLE_MS);
}

const queue = createJobQueue({
  store: db,
  handlers: createHandlers({ queue: () => queue }),
  onLifecycle: (event) => {
    jobsOpen = event === 'jobs-pending';
    send(TARGET.SW, MSG.LIFECYCLE, { event }).catch(() => undefined);
    scheduleIdle();
  },
  onChange: (job) => void reportProgress(job.videoId),
});

session.configure({ jobs: queue, onIdleChange: scheduleIdle });

/**
 * @param {Record<string, any>} msg Already checked by routeCheck.
 * @returns {Promise<Record<string, unknown>>}
 */
async function handle(msg) {
  switch (msg['type']) {
    case MSG.REC_BEGIN:
      return session.begin(/** @type {any} */ (msg));
    case MSG.COUNTDOWN_DONE:
      return session.countdownDone(msg['sessionId']);
    case MSG.COUNTDOWN_CANCEL:
      return session.countdownCancel(msg['sessionId']);
    case MSG.COMMAND:
      return session.command(msg['sessionId'], msg['command'], msg['reason']);
    case MSG.BUBBLE_LAYOUT:
      return session.bubbleLayout(/** @type {any} */ (msg));
    case MSG.KICK:
      await kick(queue, msg['videoId']);
      return {};
    case MSG.HIDE_CHANGED:
      await hideSettingsChanged(queue);
      return {};
    case MSG.RETRY:
      await queue.retry(msg['videoId'], msg['job']);
      return {};
    case MSG.DELETE_VIDEO: {
      const videoId = msg['videoId'];
      if (session.liveVideoId() === videoId) {
        throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'This video is still being recorded.');
      }
      const rec = await db.getVideo(videoId);
      await opfs.deleteVideoFiles(videoId);
      await db.deleteVideoRecords(videoId);
      if (rec?.remote) await queue.queue(videoId, 'delete-remote');
      return {};
    }
    case MSG.SEND: {
      const videoId = msg['videoId'];
      if (session.liveVideoId() === videoId) {
        throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'This video is still being recorded.');
      }
      if (msg['cancel']) await cancelSend(queue, videoId);
      else await startSend(queue, videoId);
      return {};
    }
    case MSG.RECOVER:
      return session.recover(msg['closedVideoId']);
    case MSG.PING:
      return { recording: session.isLive(), pendingJobs: await queue.openCount() };
    case MSG.STEP_ADD:
      return session.trackStep(addStep(/** @type {any} */ (msg)));
    default:
      throw new ShuttleError(ERR.E_BAD_MESSAGE, 'This message type is not known.');
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const check = routeCheck(msg, sender, TARGET.OFFSCREEN, env);
  if (check === null) return false;
  if (check.ok !== true) {
    sendResponse(check);
    return false;
  }
  // A screen recording lives in its control window: messages for that session are answered there.
  if (SESSION_TYPES.has(msg.type) && !session.owns(msg.sessionId)) return false;
  if (idleTimer) clearTimeout(idleTimer);
  handle(msg)
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((error) => sendResponse(toErrorResponse(error)))
    .finally(scheduleIdle);
  return true;
});

// Jobs left by a closed document or browser run again, and saved changes whose `off/kick` was lost
// are queued (the queue lives in IndexedDB, so nothing waits for the page that made the change).
void queue.start().then(() => catchUp(queue)).finally(scheduleIdle);
