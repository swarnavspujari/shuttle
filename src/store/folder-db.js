// @ts-check
/**
 * What "Also save a copy to a folder" remembers (contracts 8.5): the folder the owner picked and,
 * per recording, which files Shuttle wrote there and what is still to be written.
 *
 * Its own IndexedDB database, `shuttle-folder`, so the database of the recordings keeps its
 * version: an older Shuttle still opens that one, and an open tab cannot block an upgrade.
 */

/** @typedef {import('../shared/types.js').CopyFolder} CopyFolder */
/** @typedef {import('../shared/types.js').FolderCopy} FolderCopy */

export const FOLDER_DB_NAME = 'shuttle-folder';
const FOLDER_KEY = 'folder';

/** @type {Promise<IDBDatabase>|null} */
let opening = null;

/** @returns {Promise<IDBDatabase>} */
function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(FOLDER_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('config');
      request.result.createObjectStore('copies', { keyPath: 'videoId' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      db.onclose = () => {
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

/**
 * Runs `body` in one transaction and resolves with its result when the transaction commits.
 * @template T
 * @param {'config'|'copies'} name
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest<T>} body
 * @returns {Promise<T>}
 */
async function run(name, mode, body) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const request = body(tx.objectStore(name));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The database change was cancelled.'));
  });
}

/** @returns {Promise<CopyFolder|null>} The folder, also when the option is off (`on: false`). */
export async function getCopyFolder() {
  return (await run('config', 'readonly', (s) => s.get(FOLDER_KEY))) ?? null;
}

/** @param {CopyFolder} folder @returns {Promise<void>} */
export async function setCopyFolder(folder) {
  await run('config', 'readwrite', (s) => s.put(folder, FOLDER_KEY));
}

/** @returns {Promise<FolderCopy[]>} */
export async function listCopies() {
  return run('copies', 'readonly', (s) => s.getAll());
}

/** @param {string} videoId @returns {Promise<FolderCopy|null>} */
export async function getCopy(videoId) {
  return (await run('copies', 'readonly', (s) => s.get(videoId))) ?? null;
}

/** @param {FolderCopy} copy @returns {Promise<void>} */
export async function putCopy(copy) {
  await run('copies', 'readwrite', (s) => s.put(copy));
}

/**
 * Stores a copy that is being written, unless its recording was deleted meanwhile.
 * @param {FolderCopy} copy
 * @returns {Promise<boolean>} False when there is no such copy any more.
 */
export async function replaceCopy(copy) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('copies', 'readwrite');
    const store = tx.objectStore('copies');
    const count = store.count(copy.videoId);
    count.onsuccess = () => {
      if (count.result > 0) store.put(copy);
    };
    tx.oncomplete = () => resolve(count.result > 0);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The database change was cancelled.'));
  });
}

/** Forgets a copy. The files in the folder stay. @param {string} videoId @returns {Promise<void>} */
export async function deleteCopy(videoId) {
  await run('copies', 'readwrite', (s) => s.delete(videoId));
}

/** @returns {Promise<boolean>} True when a copy still has to be written. */
export async function hasOpenCopies() {
  const folder = await getCopyFolder();
  if (!folder?.on) return false;
  return (await listCopies()).some((c) => c.state !== 'saved' && c.state !== 'failed');
}
