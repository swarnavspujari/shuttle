// @ts-check
/**
 * Media files in the origin private file system (section 8.4 of docs/contracts.md):
 *
 *   /videos/{videoId}/original.{mp4|webm}   live recording (appended through the writer worker)
 *   /videos/{videoId}/final.{mp4|webm}      tidy or edited output
 *   /videos/{videoId}/poster.webp, waveform.bin
 *   /videos/{videoId}/audio/{n}.wav         transcript segments until sent
 *   /videos/{videoId}/steps/{stepId}.webp
 *
 * Names may contain one folder (`audio/3.wav`, `steps/s_abc.webp`). Appends and reads of a file
 * that is being appended go through `opfs-writer.worker.js`, which holds the file's sync access
 * handle. Only the offscreen document appends, so only it starts the worker.
 */

const VIDEO_ID = /^v_[A-Za-z0-9_-]{22}$/;
const NAME = /^(?:(audio|steps)\/)?[\w.-]{1,64}$/;

/** @param {string} videoId */
function checkId(videoId) {
  if (!VIDEO_ID.test(videoId)) throw new Error('bad video id');
}

/** @param {string} name */
function checkName(name) {
  if (!NAME.test(name) || name.includes('..')) throw new Error('bad file name');
}

/**
 * @param {string} videoId
 * @param {boolean} create
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
async function videoDir(videoId, create) {
  checkId(videoId);
  const root = await navigator.storage.getDirectory();
  try {
    const videos = await root.getDirectoryHandle('videos', { create });
    return await videos.getDirectoryHandle(videoId, { create });
  } catch (error) {
    if (!create && error instanceof DOMException && error.name === 'NotFoundError') return null;
    throw error;
  }
}

/**
 * @param {string} videoId
 * @param {string} name
 * @param {boolean} create
 * @returns {Promise<FileSystemFileHandle|null>}
 */
async function fileHandle(videoId, name, create) {
  checkName(name);
  let dir = await videoDir(videoId, create);
  if (!dir) return null;
  const parts = name.split('/');
  try {
    if (parts.length === 2) dir = await dir.getDirectoryHandle(/** @type {string} */ (parts[0]), { create });
    return await dir.getFileHandle(/** @type {string} */ (parts.at(-1)), { create });
  } catch (error) {
    if (!create && error instanceof DOMException && error.name === 'NotFoundError') return null;
    throw error;
  }
}

// --- writer worker ----------------------------------------------------------------------------

/** @type {Worker|null} */
let worker = null;
let nextId = 1;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
const waiting = new Map();
/** Files that the worker has open in this context: `${videoId}/${name}`. */
const openInWorker = new Set();

/** @returns {Worker} */
function writer() {
  if (worker) return worker;
  const w = new Worker(new URL('./opfs-writer.worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (event) => {
    const { id, ok, result, error } = /** @type {Record<string, any>} */ (event.data);
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    if (ok) entry.resolve(result);
    else entry.reject(new Error(String(error)));
  };
  worker = w;
  return w;
}

/**
 * @param {Record<string, unknown>} msg
 * @param {Transferable[]} [transfer]
 * @returns {Promise<any>}
 */
function call(msg, transfer = []) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    writer().postMessage({ ...msg, id }, transfer);
  });
}

/** @param {string} videoId @returns {Promise<string>} `original.mp4` or `original.webm`. */
async function originalName(videoId) {
  for (const name of ['original.mp4', 'original.webm']) {
    if (openInWorker.has(`${videoId}/${name}`)) return name;
  }
  const dir = await videoDir(videoId, false);
  if (dir) {
    for (const name of ['original.mp4', 'original.webm']) {
      try {
        await dir.getFileHandle(name);
        return name;
      } catch {
        // Not this one.
      }
    }
  }
  return 'original.mp4';
}

/**
 * Starts the original file of a new recording (empty). Call before the first append so the
 * container type is known.
 * @param {string} videoId
 * @param {'mp4'|'webm'} ext
 * @returns {Promise<void>}
 */
export async function createOriginal(videoId, ext) {
  checkId(videoId);
  const name = `original.${ext}`;
  await call({ op: 'truncate', videoId, name });
  openInWorker.add(`${videoId}/${name}`);
}

/**
 * Appends a chunk to `original.*` and flushes it to disk.
 * @param {string} videoId
 * @param {Blob} chunk
 * @returns {Promise<number>} The new size of the file.
 */
export async function appendOriginal(videoId, chunk) {
  const name = await originalName(videoId);
  openInWorker.add(`${videoId}/${name}`);
  const data = await chunk.arrayBuffer();
  return call({ op: 'append', videoId, name, data }, [data]);
}

/** @param {string} videoId @returns {Promise<void>} Empties `original.*` (start over). */
export async function truncateOriginal(videoId) {
  const name = await originalName(videoId);
  openInWorker.add(`${videoId}/${name}`);
  await call({ op: 'truncate', videoId, name });
}

/**
 * Releases the writer's handles of a video (after Stop), so other pages can read its files.
 * @param {string} videoId
 * @returns {Promise<void>}
 */
export async function closeWriter(videoId) {
  checkId(videoId);
  if (![...openInWorker].some((k) => k.startsWith(`${videoId}/`))) return;
  await call({ op: 'closeVideo', videoId });
  for (const key of [...openInWorker]) if (key.startsWith(`${videoId}/`)) openInWorker.delete(key);
}

/**
 * @param {string} videoId
 * @param {string} name `original` is resolved to the real original file name.
 * @param {number} start
 * @param {number} end
 * @returns {Promise<Blob>}
 */
export async function readSlice(videoId, name, start, end) {
  const real = name === 'original' ? await originalName(videoId) : name;
  if (openInWorker.has(`${videoId}/${real}`)) {
    const buffer = await call({ op: 'read', videoId, name: real, start, end });
    return new Blob([buffer]);
  }
  const file = await getFile(videoId, real);
  if (!file) throw new Error('file not found');
  return file.slice(start, end);
}

/**
 * @param {string} videoId
 * @param {string} name `original` is resolved to the real original file name.
 * @returns {Promise<File|null>}
 */
export async function getFile(videoId, name) {
  const real = name === 'original' ? await originalName(videoId) : name;
  const handle = await fileHandle(videoId, real, false);
  return handle ? handle.getFile() : null;
}

/**
 * Writes a whole file (replacing it).
 * @param {string} videoId
 * @param {string} name
 * @param {Blob} blob
 * @returns {Promise<void>}
 */
export async function writeFile(videoId, name, blob) {
  const handle = /** @type {FileSystemFileHandle} */ (await fileHandle(videoId, name, true));
  const stream = await handle.createWritable();
  await stream.write(blob);
  await stream.close();
}

/**
 * A positioned-write stream for a file (it replaces the file when closed). For writers that
 * produce large files in pieces, such as the remux and render passes.
 * @param {string} videoId
 * @param {string} name
 * @returns {Promise<FileSystemWritableFileStream>}
 */
export async function openWritable(videoId, name) {
  const handle = /** @type {FileSystemFileHandle} */ (await fileHandle(videoId, name, true));
  return handle.createWritable();
}

/**
 * Renames a file inside the video folder (replaces the target).
 * @param {string} videoId
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export async function moveFile(videoId, from, to) {
  checkName(to);
  const handle = await fileHandle(videoId, from, false);
  if (!handle) throw new Error('file not found');
  await deleteFile(videoId, to);
  await /** @type {any} */ (handle).move(to);
}

/** @param {string} videoId @param {string} name @returns {Promise<void>} */
export async function deleteFile(videoId, name) {
  checkName(name);
  if (openInWorker.has(`${videoId}/${name}`)) {
    await call({ op: 'close', videoId, name });
    openInWorker.delete(`${videoId}/${name}`);
  }
  const parts = name.split('/');
  let dir = await videoDir(videoId, false);
  if (!dir) return;
  try {
    if (parts.length === 2) dir = await dir.getDirectoryHandle(/** @type {string} */ (parts[0]));
    await dir.removeEntry(/** @type {string} */ (parts.at(-1)));
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
  }
}

/**
 * Deletes every file of a video (the whole folder).
 * @param {string} videoId
 * @returns {Promise<void>}
 */
export async function deleteVideoFiles(videoId) {
  checkId(videoId);
  if (worker) await closeWriter(videoId);
  const root = await navigator.storage.getDirectory();
  try {
    const videos = await root.getDirectoryHandle('videos');
    await videos.removeEntry(videoId, { recursive: true });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
  }
}

/** @returns {Promise<number>} Bytes used by this extension's storage. */
export async function usage() {
  const estimate = await navigator.storage.estimate();
  return estimate.usage ?? 0;
}
