// @ts-check
/**
 * The offscreen document's lifecycle, from the service worker side (sections 2, 3.1 and 9.6):
 * create it on demand, close it when it is idle, and recover after it (or Chrome) went away
 * during a recording.
 */

import { hasChanges } from '../lib/edits.js';
import { hasUnsent } from '../lib/send-state.js';
import { PATHS } from '../shared/constants.js';
import { ERR, MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { REC_KEY } from '../shared/state.js';
import * as db from '../store/db.js';
import { hasOpenCopies } from '../store/folder-db.js';

const REASONS = /** @type {chrome.offscreen.Reason[]} */ (['USER_MEDIA', 'DISPLAY_MEDIA', 'AUDIO_PLAYBACK', 'BLOBS']);

/** @type {Promise<void>|null} */
let creating = null;

/** @returns {Promise<boolean>} */
export async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [/** @type {chrome.runtime.ContextType} */ ('OFFSCREEN_DOCUMENT')],
  });
  return contexts.length > 0;
}

/** Creates the offscreen document unless it exists. @returns {Promise<void>} */
export async function ensureOffscreen() {
  // It exists before it can answer: wait for the one that is loading.
  if (creating) return creating;
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: PATHS.offscreen,
        reasons: REASONS,
        justification: 'Records the tab, screen or camera with the microphone, and sends it to your server.',
      })
      .catch(async (error) => {
        // Two callers raced: the other one created it.
        if (!(await hasOffscreen())) throw error;
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

/**
 * `sw/offscreen-idle`: closes the document when no recording is live.
 * @returns {Promise<{ closed: boolean }>}
 */
export async function closeIfIdle() {
  const stored = await chrome.storage.session.get(REC_KEY);
  if (stored[REC_KEY]) return { closed: false };
  if (!(await hasOffscreen())) return { closed: true };
  await chrome.offscreen.closeDocument();
  return { closed: true };
}

/**
 * Passes a job request of a page (`sw/kick`, `sw/retry`, `sw/delete-video`, `sw/send`,
 * `sw/remove-from-server`) to the
 * offscreen document. The document closes after a minute with nothing to do, so it is opened
 * first; when it closed between the check and the message (nobody answered), it is opened again and
 * the request is sent once more. Each request may run twice: all are safe to repeat.
 * @param {string} type The offscreen message: MSG.KICK, MSG.RETRY, MSG.DELETE_VIDEO, MSG.SEND
 *   or MSG.UNSEND.
 * @param {Record<string, unknown>} fields
 * @returns {Promise<Record<string, unknown>>}
 */
export async function forwardJob(type, fields) {
  for (let attempt = 1; ; attempt += 1) {
    await recoverIfNeeded().catch(() => undefined);
    await ensureOffscreen();
    try {
      return await send(TARGET.OFFSCREEN, type, fields);
    } catch (error) {
      const unanswered = error instanceof ShuttleError && error.code === ERR.E_INTERNAL;
      if (!unanswered || attempt >= 3) throw error;
    }
  }
}

/**
 * True when stored work waits for the offscreen document: an open job, or saved edits, steps or a
 * title that were not rendered or sent yet (their `off/kick` may have been lost when the browser or
 * the document closed). A video whose render failed waits for "Try again" instead.
 * @param {import('../shared/types.js').VideoRecord[]} videos
 * @param {import('../shared/types.js').Job[]} jobs
 * @returns {boolean}
 */
export function hasStoredWork(videos, jobs) {
  if (jobs.some((j) => j.state !== 'done' && j.state !== 'failed')) return true;
  return videos.some((v) => {
    if (v.state === 'recording') return false;
    const renderFailed = jobs.some((j) => j.videoId === v.id && j.type === 'render' && j.state === 'failed');
    const edits =
      v.kind === 'video' && v.editsVersion !== v.finalEditsVersion && (hasChanges(v.edits) || v.finalEditsVersion > 0) && !renderFailed;
    // A link that is off gets nothing by itself.
    return edits || hasUnsent(v);
  });
}

/**
 * After a crash or a restart of Chrome: when a recording was cut short or jobs are left, opens the
 * offscreen document and lets it recover (section 3.1, last row). A `rec` left in the session
 * storage without a document is cleared (that session is gone).
 * @returns {Promise<string[]>} Ids of recovered videos.
 */
export async function recoverIfNeeded() {
  const alive = await hasOffscreen();
  if (alive) return [];
  return recoverNow(null);
}

/**
 * Finds recordings cut short and lets the offscreen document finish them.
 * @param {string|null} closedVideoId A screen recording whose control window was closed (a Stop).
 * @returns {Promise<string[]>}
 */
export async function recoverNow(closedVideoId) {
  const stored = await chrome.storage.session.get(REC_KEY);
  /** @type {import('../shared/types.js').RecState|null} */
  const rec = /** @type {any} */ (stored[REC_KEY]) ?? null;
  // A screen recording runs in its control window: while that window is open it is alive.
  if (rec && rec.source === 'screen' && rec.videoId !== closedVideoId && typeof rec.windowId === 'number') {
    const open = await chrome.windows.get(rec.windowId).then(() => true, () => false);
    if (open) {
      await ensureOffscreen();
      return [];
    }
  }
  if (rec) {
    await chrome.storage.session.set({ [REC_KEY]: null });
    await chrome.action.setBadgeText({ text: '' });
  }
  const videos = await db.listVideos();
  const cutShort = videos.some((v) => v.state === 'recording');
  const open = hasStoredWork(videos, await db.listJobs()) || (await hasOpenCopies().catch(() => false));
  if (!cutShort && !open) return [];
  await ensureOffscreen();
  if (!cutShort) return [];
  const reply = await send(TARGET.OFFSCREEN, MSG.RECOVER, { closedVideoId });
  return /** @type {string[]} */ (reply['recovered'] ?? []);
}
