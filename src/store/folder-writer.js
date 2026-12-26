// @ts-check
/**
 * Writes into the folder the owner picked (contracts 8.5). The rules it keeps:
 *
 * - It never replaces, empties or removes a file that Shuttle did not write. A file is Shuttle's
 *   when it is in the recording's own list (`FolderCopy.files`) and still has the content that
 *   was written: small files are compared by SHA-256, the video by size.
 * - `createWritable` writes next to the file (`{name}.crswap`) and swaps on close, so a write that
 *   stops halfway leaves the old file whole. The list says what is about to be written before
 *   the write starts, so a crash cannot make Shuttle forget its own unfinished file.
 * - Every call can hang on a network drive, so each has a time limit.
 */

/** @typedef {import('../shared/types.js').FolderFile} FolderFile */

const CHUNK_BYTES = 8 * 1024 * 1024;
const STEP_LIMIT_MS = 60_000;
/** Closing moves the finished file into place; on a network drive that can take a while. */
const CLOSE_LIMIT_MS = 10 * 60_000;

/** The folder reported another size than was written. */
export class WrongSizeError extends Error {
  constructor() {
    super('The file did not arrive complete.');
    this.name = 'WrongSizeError';
  }
}

/** The file to copy could not be read (it was replaced while it was copied). */
export class SourceChangedError extends Error {
  constructor() {
    super('The file changed while it was copied.');
    this.name = 'SourceChangedError';
  }
}

/**
 * @template T
 * @param {Promise<T>} work
 * @param {number} ms
 * @returns {Promise<T>}
 */
function within(work, ms) {
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('The folder does not answer.', 'TimeoutError')), ms);
  });
  return /** @type {Promise<T>} */ (Promise.race([work, limit])).finally(() => clearTimeout(timer));
}

/** @param {unknown} error @param {string} name */
const isNamed = (error, name) => error instanceof Error && error.name === name;

/** @param {Blob} blob @returns {Promise<string>} */
export async function contentTag(blob) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {FileSystemDirectoryHandle} parent
 * @param {string} name
 * @returns {Promise<FileSystemDirectoryHandle|null>} Null when there is none.
 */
export async function findDir(parent, name) {
  try {
    return await within(parent.getDirectoryHandle(name), STEP_LIMIT_MS);
  } catch (error) {
    if (!isNamed(error, 'NotFoundError')) throw error;
    // The folder above may be what is gone (the drive is not connected): that is an error.
    if (!(await exists(parent))) throw error;
    return null;
  }
}

/** @param {FileSystemDirectoryHandle} dir @returns {Promise<boolean>} */
async function exists(dir) {
  try {
    await within(dir.keys().next(), STEP_LIMIT_MS);
    return true;
  } catch (error) {
    if (isNamed(error, 'NotFoundError')) return false;
    throw error;
  }
}

/** @param {FileSystemDirectoryHandle} parent @param {string} name */
export const makeDir = (parent, name) => within(parent.getDirectoryHandle(name, { create: true }), STEP_LIMIT_MS);

/**
 * @param {FileSystemDirectoryHandle} parent
 * @param {string} name
 * @returns {Promise<boolean>} True when nothing (no folder and no file) has this name.
 */
export async function isFree(parent, name) {
  try {
    return (await findDir(parent, name)) === null;
  } catch (error) {
    if (isNamed(error, 'TypeMismatchError')) return false;
    throw error;
  }
}

/** @param {FileSystemDirectoryHandle} dir @param {string} name */
async function findFile(dir, name) {
  try {
    return await within(dir.getFileHandle(name), STEP_LIMIT_MS);
  } catch (error) {
    if (isNamed(error, 'NotFoundError')) return null;
    throw error;
  }
}

/**
 * @param {File} file What is in the folder now.
 * @param {FolderFile|undefined} entry
 * @returns {Promise<{ size: number, tag: string }|null>} Which of the versions that Shuttle wrote it
 *   is, or null when it is not Shuttle's.
 */
async function ourVersion(file, entry) {
  if (!entry) return null;
  if (!entry.done && (file.size === 0 || file.size === entry.seen)) return { size: file.size, tag: 'v' };
  /** @type {string|null} */
  let tag = null;
  for (const known of [entry, entry.prev]) {
    if (!known || known.size !== file.size) continue;
    if (known.tag.startsWith('v')) return { size: known.size, tag: known.tag };
    tag ??= await within(contentTag(file), STEP_LIMIT_MS);
    if (known.tag === tag) return { size: known.size, tag };
  }
  return null;
}

/**
 * Writes one file of a copy, unless the folder has it already.
 * @param {FileSystemDirectoryHandle} dir The recording's own folder.
 * @param {{ path: string, blob: Blob, tag: string, onlyIfThere?: boolean }} file `path` is a name
 *   or `steps/{name}`. `onlyIfThere`: do not make it when it is gone.
 * @param {FolderFile|undefined} entry What Shuttle wrote there before.
 * @param {{ note: (entry: FolderFile) => Promise<void>, again: boolean, stop: () => boolean|Promise<boolean> }} o
 *   `note` stores the new entry. `again`: write a file that is gone, also when its content did
 *   not change. `stop`: asked between the pieces of a long write.
 * @returns {Promise<'written'|'same'|'kept'>} `kept`: the file there is not Shuttle's.
 */
export async function writeOwned(dir, { path, blob, tag, onlyIfThere = false }, entry, { note, again, stop }) {
  const same = entry?.done === true && entry.size === blob.size && entry.tag === tag;
  if (same && !again) return 'same';
  const [name, folder] = /** @type {[string, string|undefined]} */ (path.split('/').reverse());
  if (folder && onlyIfThere && !(await findDir(dir, folder))) return 'same';
  const parent = folder ? await makeDir(dir, folder) : dir;
  const existing = await findFile(parent, name);
  if (!existing && onlyIfThere) return 'same';
  // What is there now, not what the list says: a write whose check timed out may have landed.
  /** @type {{ size: number, tag: string }|null} */
  let there = null;
  if (existing) {
    there = await ourVersion(await within(existing.getFile(), STEP_LIMIT_MS), entry);
    if (!there) return 'kept';
    if (same) return 'same';
    // The rest of a write that a crash cut short. Chrome makes it for Shuttle's own file.
    if (entry?.done === false) await within(parent.removeEntry(`${name}.crswap`), STEP_LIMIT_MS).catch(() => undefined);
  }
  /** @type {FolderFile} */
  const next = { size: blob.size, tag, done: false, prev: there };
  await note(next);

  const handle = existing ?? (await within(parent.getFileHandle(name, { create: true }), STEP_LIMIT_MS));
  // A file that was not there before and is not finished is Shuttle's own: it goes.
  const undo = async () => {
    if (!existing) await within(parent.removeEntry(name), STEP_LIMIT_MS).catch(() => undefined);
  };
  /** @type {FileSystemWritableFileStream|null} */
  let out = null;
  try {
    out = await within(handle.createWritable(), STEP_LIMIT_MS);
    for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
      if (await stop()) throw new SourceChangedError();
      const piece = await blob.slice(at, at + CHUNK_BYTES).arrayBuffer().catch(() => {
        throw new SourceChangedError();
      });
      await within(out.write(piece), STEP_LIMIT_MS);
    }
    await within(out.close(), CLOSE_LIMIT_MS);
  } catch (error) {
    if (out) await within(out.abort(), STEP_LIMIT_MS).catch(() => undefined);
    await undo();
    throw error;
  }
  const arrived = (await within(handle.getFile(), STEP_LIMIT_MS)).size;
  if (arrived !== blob.size) {
    await note({ ...next, seen: arrived });
    await undo();
    throw new WrongSizeError();
  }
  await note({ size: blob.size, tag, done: true, prev: null });
  return 'written';
}
