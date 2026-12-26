// @ts-check
/**
 * "Remove from server, keep here" (library menu, Link settings): checks that this computer has the
 * whole recording, asks, then hands the removal to the offscreen document (contracts 9.7).
 */

import { INCOMPLETE_TEXT, localCopyComplete } from '../store/local-copy.js';
import { send } from '../shared/messaging.js';
import { ERR, MSG, TARGET } from '../shared/protocol.js';
import { db, net, ui } from './deps.js';

export const REMOVE_LABEL = 'Remove from server, keep here';

/**
 * @param {string} videoId
 * @returns {Promise<boolean>} True when the link is gone from this computer's side and the server
 *   copy is being deleted (or waits for the server).
 */
export async function removeFromServer(videoId) {
  const video = await db.getVideo(videoId);
  if (!video?.remote) return false;
  if (!(await localCopyComplete(video))) {
    ui.showToast(INCOMPLETE_TEXT);
    return false;
  }
  const origin = video.remote.origin;
  if (origin && (await net.getApi())?.origin !== origin) {
    ui.showToast(`This copy is on ${new URL(origin).host}. Connect that server first.`);
    return false;
  }
  const yes = await ui.confirmDialog({
    title: `Remove "${video.title}" from your server?`,
    body: 'The link stops working and the copy on your server is deleted. The recording stays on this computer with its edits, notes and steps, and can be sent again with a new link. Removing Shuttle deletes it, so use Save file if you want a real file.',
    confirmLabel: 'Remove from server',
    cancelLabel: 'Cancel',
    danger: true,
  });
  if (!yes) return false;
  try {
    await send(TARGET.SW, MSG.JOB_UNSEND, { videoId });
  } catch (error) {
    ui.showToast(/** @type {any} */ (error)?.code === ERR.E_NOT_FOUND ? INCOMPLETE_TEXT : "Couldn't remove it. Try again.");
    return false;
  }
  ui.showToast('Removing it from your server. The recording stays on this computer.');
  return true;
}

/** Tries a removal that still waits for the server again, now. @param {string} videoId */
export async function retryRemoval(videoId) {
  await send(TARGET.SW, MSG.JOB_UNSEND, { videoId }).catch(() => ui.showToast('Something went wrong. Try again.'));
}
