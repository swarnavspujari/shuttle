// @ts-check
/**
 * "Remove from server, keep here" may only run when this computer really has the whole recording:
 * the video file (all of its bytes, and the edited copy when one was made) and every step picture.
 * The page asks before it offers the removal; the offscreen document asks again before it does it.
 */

import { finalFileName } from '../lib/containers.js';
import * as db from './db.js';
import * as opfs from './opfs.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */

/** What the pages say when it is not. */
export const INCOMPLETE_TEXT = "Some files of this recording are missing on this computer, so it stays on your server.";

/** @param {VideoRecord} rec @returns {Promise<boolean>} */
export async function localCopyComplete(rec) {
  if (rec.state !== 'ready' && rec.state !== 'recovered') return false;
  if (rec.kind === 'video') {
    const original = await opfs.getFile(rec.id, 'original');
    if (!original || original.size === 0 || original.size < rec.bytes) return false;
    if (rec.finalEditsVersion >= 0) {
      const final = await opfs.getFile(rec.id, finalFileName(rec));
      if (!final || final.size === 0) return false;
    }
  }
  for (const step of await db.getSteps(rec.id)) {
    if (!step.shotFile) continue;
    const shot = await opfs.getFile(rec.id, `steps/${step.shotFile}`);
    if (!shot || shot.size === 0) return false;
  }
  return true;
}
