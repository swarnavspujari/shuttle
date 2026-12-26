// @ts-check
/**
 * The owner's folder, from a Shuttle page (contracts 8.5): picking it and asking Chrome to allow
 * it again. The only file that opens a file picker (the policy check enforces it). Both prompts
 * need a click on an extension page.
 *
 * What Chrome does (tested in Chromium 158): the pick allows the folder until the last Shuttle page
 * closes. The next request offers "Allow on every visit", and after that the folder stays
 * allowed, in the offscreen document too, also after a restart.
 */

import { getCopyFolder, setCopyFolder } from '../store/folder-db.js';
import { listVideos } from '../store/db.js';

/** @typedef {import('../shared/types.js').CopyFolder} CopyFolder */

/** What to choose in Chrome's prompt, for every place that shows "Allow saving to …". */
export const EVERY_VISIT_HINT = 'When Chrome asks, choose "Allow on every visit".';

/**
 * Opens Chrome's folder picker and turns the option on for the folder. Call it from a click.
 * @returns {Promise<CopyFolder|null>} Null when the owner cancelled.
 */
export async function pickCopyFolder() {
  /** @type {FileSystemDirectoryHandle} */
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: 'shuttle-copies', mode: 'readwrite' });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  const old = await getCopyFolder();
  // The same folder again: Shuttle still knows which files there are its own.
  const same = old !== null && (await old.handle.isSameEntry(handle).catch(() => false));
  // Only recordings finished from now on are copied by themselves. Changing the folder while the
  // option is on does not start over: what was not copied yet still is.
  const before = old?.on ? old.before : (await listVideos()).filter((v) => v.state !== 'recording').map((v) => v.id);
  /** @type {CopyFolder} */
  const folder = { id: same ? old.id : crypto.randomUUID(), name: handle.name, handle, on: true, before };
  await setCopyFolder(folder);
  return folder;
}

/** Turns the option off. Files in the folder stay. @returns {Promise<void>} */
export async function turnOffCopies() {
  const folder = await getCopyFolder();
  if (folder) await setCopyFolder({ ...folder, on: false });
}

/** @param {CopyFolder} folder @returns {Promise<boolean>} True when Shuttle may write there now. */
export async function isAllowed(folder) {
  return (await folder.handle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt')) === 'granted';
}

/**
 * Asks Chrome to allow the folder again. Call it straight from a click.
 * @param {CopyFolder} folder
 * @returns {Promise<boolean>}
 */
export async function allowFolder(folder) {
  return (await folder.handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied')) === 'granted';
}
