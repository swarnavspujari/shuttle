// @ts-check
/**
 * IndexedDB database `shuttle`, version 1 (section 8.3 of docs/contracts.md). All IndexedDB
 * access in the extension goes through this folder (the policy check enforces it).
 *
 * Every function opens its own transaction and resolves when the transaction commits, so a caller
 * that awaits a write knows it is on disk.
 */

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */
/** @typedef {import('../shared/types.js').SegmentRecord} SegmentRecord */
/** @typedef {import('../shared/types.js').VideoPatch} VideoPatch */
/** @typedef {import('../shared/types.js').Job} Job */
/** @typedef {{ videoId: string, uploadId: string, n: number, etag: string, size: number }} PartRecord */

export const DB_NAME = 'shuttle';
export const DB_VERSION = 1;

/**
 * Index names for the two compound indexes: `videoId_order` is `[videoId, order]` on `steps`,
 * `videoId_uploadId` is `[videoId, uploadId]` on `parts`. The single-key indexes are named
 * after their key (`createdAt`, `videoId`, `state`).
 */

/**
 * Creates the stores of version 1.
 * @param {IDBDatabase} db
 */
function createSchema(db) {
  db.createObjectStore('videos', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');

  const steps = db.createObjectStore('steps', { keyPath: 'id' });
  steps.createIndex('videoId', 'videoId');
  steps.createIndex('videoId_order', ['videoId', 'order']);

  db.createObjectStore('segments', { keyPath: ['videoId', 'n'] }).createIndex(
    'videoId',
    'videoId',
  );

  db.createObjectStore('parts', { keyPath: ['videoId', 'uploadId', 'n'] }).createIndex(
    'videoId_uploadId',
    ['videoId', 'uploadId'],
  );

  const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
  jobs.createIndex('state', 'state');
  jobs.createIndex('videoId', 'videoId');

  db.createObjectStore('pending', { autoIncrement: true }).createIndex('videoId', 'videoId');

  db.createObjectStore('secrets', { keyPath: 'name' });
}

/** @type {Promise<IDBDatabase>|null} */
let opening = null;

/** @returns {Promise<IDBDatabase>} The open database, created on first use. */
export function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => createSchema(request.result);
    request.onsuccess = () => {
      const db = request.result;
      // Another context (a newer version) asked to upgrade: let it, and reopen next time.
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
    request.onblocked = () => {
      opening = null;
      reject(new Error('The Shuttle database is blocked by another tab.'));
    };
  });
  return opening;
}

/**
 * Runs `body` in one transaction and resolves with its result when the transaction commits.
 * @template T
 * @param {string[]} stores
 * @param {IDBTransactionMode} mode
 * @param {(tx: IDBTransaction) => Promise<T>|T} body
 * @returns {Promise<T>}
 */
async function inTx(stores, mode, body) {
  const db = await openDb();
  const tx = db.transaction(stores, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The database change was cancelled.'));
  });
  /** @type {T} */
  let result;
  try {
    result = await body(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // Already finished.
    }
    await done.catch(() => undefined);
    throw error;
  }
  await done;
  return result;
}

/**
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// --- videos -----------------------------------------------------------------------------------

/** @param {string} id @returns {Promise<VideoRecord|null>} */
export async function getVideo(id) {
  return inTx(['videos'], 'readonly', async (tx) => (await req(tx.objectStore('videos').get(id))) ?? null);
}

/** @param {VideoRecord} rec @returns {Promise<void>} */
export async function putVideo(rec) {
  await inTx(['videos'], 'readwrite', (tx) => req(tx.objectStore('videos').put(rec)));
}

/**
 * Reads, changes and writes one video in one transaction.
 * @param {string} id
 * @param {(rec: VideoRecord) => VideoRecord} fn
 * @returns {Promise<VideoRecord|null>} The new record, or null when there is no such video.
 */
export async function updateVideo(id, fn) {
  return inTx(['videos'], 'readwrite', async (tx) => {
    const store = tx.objectStore('videos');
    /** @type {VideoRecord|undefined} */
    const current = await req(store.get(id));
    if (!current) return null;
    const next = fn(structuredClone(current));
    await req(store.put(next));
    return next;
  });
}

/** @returns {Promise<VideoRecord[]>} Newest first. */
export async function listVideos() {
  const all = await inTx(['videos'], 'readonly', (tx) =>
    req(tx.objectStore('videos').index('createdAt').getAll()),
  );
  return /** @type {VideoRecord[]} */ (all).reverse();
}

/**
 * Deletes a video and every row that belongs to it (steps, segments, parts, jobs, pending). An
 * unfinished `delete-remote` stays: the server copy still has to go.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteVideoRecords(id) {
  const stores = ['videos', 'steps', 'segments', 'parts', 'jobs', 'pending'];
  await inTx(stores, 'readwrite', async (tx) => {
    await req(tx.objectStore('videos').delete(id));
    for (const name of ['steps', 'segments', 'jobs', 'pending']) {
      const keys = await req(tx.objectStore(name).index('videoId').getAllKeys(IDBKeyRange.only(id)));
      for (const key of keys) {
        if (name === 'jobs') {
          /** @type {Job|undefined} */
          const job = await req(tx.objectStore(name).get(key));
          if (job?.type === 'delete-remote' && job.state !== 'done') continue;
        }
        await req(tx.objectStore(name).delete(key));
      }
    }
    const parts = tx.objectStore('parts');
    const range = IDBKeyRange.bound([id], [id, []]);
    await req(parts.delete(range));
  });
}

/**
 * "Remove from server, keep here", in one transaction, so a crash can never leave a video that
 * looks removed while its server copy stays: forgets the link, marks the video `keepHere`, drops
 * every job and saved change meant for the server, and queues `delete-remote`.
 * @param {string} id
 * @param {(job: Job) => boolean} dropsJob
 * @param {number} now
 * @param {string} [origin] The server, when the video has no link yet (a cancelled send).
 * @returns {Promise<void>}
 */
export async function forgetRemote(id, dropsJob, now, origin) {
  await inTx(['videos', 'jobs', 'pending', 'parts'], 'readwrite', async (tx) => {
    const videos = tx.objectStore('videos');
    /** @type {VideoRecord|undefined} */
    const rec = await req(videos.get(id));
    if (!rec) return;
    // The notices are about the link that goes: a new link says them again.
    const { cutNoticeShown: _cut, removedNoticeShown: _removed, ...kept } = rec;
    await req(videos.put({ ...kept, remote: null, keepHere: true, withServer: false, sentPatternVersion: 0 }));
    const jobs = tx.objectStore('jobs');
    /** @type {Job[]} */
    const rows = await req(jobs.index('videoId').getAll(IDBKeyRange.only(id)));
    for (const job of rows) if (dropsJob(job)) await req(jobs.delete(job.id));
    const from = rec.remote?.origin || origin;
    await req(jobs.put({ id: from ? `${id}:delete-remote:${from}` : `${id}:delete-remote`, videoId: id, type: 'delete-remote', state: 'pending', attempts: 0, runAfter: now, version: now, error: null, ...(from ? { origin: from } : {}) }));
    const pending = tx.objectStore('pending');
    for (const key of await req(pending.index('videoId').getAllKeys(IDBKeyRange.only(id)))) await req(pending.delete(key));
    await req(tx.objectStore('parts').delete(IDBKeyRange.bound([id], [id, []])));
  });
}

// --- steps ------------------------------------------------------------------------------------

/** @param {string} videoId @returns {Promise<StepRecord[]>} Ordered, without soft-deleted steps. */
export async function getSteps(videoId) {
  const rows = await inTx(['steps'], 'readonly', (tx) =>
    req(
      tx
        .objectStore('steps')
        .index('videoId_order')
        .getAll(IDBKeyRange.bound([videoId, -Infinity], [videoId, Infinity])),
    ),
  );
  return /** @type {StepRecord[]} */ (rows).filter((s) => !s.deleted);
}

/** @param {StepRecord} rec @returns {Promise<void>} */
export async function putStep(rec) {
  await inTx(['steps'], 'readwrite', (tx) => req(tx.objectStore('steps').put(rec)));
}

/**
 * Removes a step row for good (a deleted step after its undo time). Its picture in OPFS is the
 * caller's to delete.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteStep(id) {
  await inTx(['steps'], 'readwrite', (tx) => req(tx.objectStore('steps').delete(id)));
}

/**
 * Removes for good the soft-deleted steps of a video that `keep` does not keep, and returns them
 * (their pictures in OPFS are the caller's to delete).
 * @param {string} videoId
 * @param {(rec: StepRecord) => boolean} [keep] A step still inside its undo time.
 * @returns {Promise<StepRecord[]>}
 */
export async function takeDeletedSteps(videoId, keep = () => false) {
  return inTx(['steps'], 'readwrite', async (tx) => {
    const store = tx.objectStore('steps');
    /** @type {StepRecord[]} */
    const rows = await req(store.index('videoId').getAll(IDBKeyRange.only(videoId)));
    const gone = rows.filter((s) => s.deleted && !keep(s));
    for (const s of gone) await req(store.delete(s.id));
    return gone;
  });
}

/**
 * @param {string} id
 * @param {(rec: StepRecord) => StepRecord} fn
 * @returns {Promise<StepRecord|null>}
 */
export async function updateStep(id, fn) {
  return inTx(['steps'], 'readwrite', async (tx) => {
    const store = tx.objectStore('steps');
    /** @type {StepRecord|undefined} */
    const current = await req(store.get(id));
    if (!current) return null;
    const next = fn(structuredClone(current));
    await req(store.put(next));
    return next;
  });
}

// --- segments ---------------------------------------------------------------------------------

/** @param {string} videoId @returns {Promise<SegmentRecord[]>} Ordered by `n`. */
export async function getSegments(videoId) {
  const rows = await inTx(['segments'], 'readonly', (tx) =>
    req(tx.objectStore('segments').index('videoId').getAll(IDBKeyRange.only(videoId))),
  );
  return /** @type {SegmentRecord[]} */ (rows).sort((a, b) => a.n - b.n);
}

/** @param {SegmentRecord} rec @returns {Promise<void>} */
export async function putSegment(rec) {
  await inTx(['segments'], 'readwrite', (tx) => req(tx.objectStore('segments').put(rec)));
}

/** @param {string} videoId @returns {Promise<void>} */
export async function deleteSegments(videoId) {
  await inTx(['segments'], 'readwrite', async (tx) => {
    const store = tx.objectStore('segments');
    const keys = await req(store.index('videoId').getAllKeys(IDBKeyRange.only(videoId)));
    for (const key of keys) await req(store.delete(key));
  });
}

// --- parts (live upload) ----------------------------------------------------------------------

/** @param {PartRecord} rec @returns {Promise<void>} */
export async function putPart(rec) {
  await inTx(['parts'], 'readwrite', (tx) => req(tx.objectStore('parts').put(rec)));
}

/**
 * @param {string} videoId
 * @param {string} uploadId
 * @returns {Promise<PartRecord[]>} Confirmed parts, ordered by `n`.
 */
export async function listParts(videoId, uploadId) {
  const rows = await inTx(['parts'], 'readonly', (tx) =>
    req(tx.objectStore('parts').index('videoId_uploadId').getAll(IDBKeyRange.only([videoId, uploadId]))),
  );
  return /** @type {PartRecord[]} */ (rows).sort((a, b) => a.n - b.n);
}

/** @param {string} videoId @param {string} uploadId @returns {Promise<void>} */
export async function deleteParts(videoId, uploadId) {
  await inTx(['parts'], 'readwrite', (tx) =>
    req(tx.objectStore('parts').delete(IDBKeyRange.bound([videoId, uploadId], [videoId, uploadId, []]))),
  );
}

// --- jobs -------------------------------------------------------------------------------------

/** @param {string} id @returns {Promise<Job|null>} */
export async function getJob(id) {
  return inTx(['jobs'], 'readonly', async (tx) => (await req(tx.objectStore('jobs').get(id))) ?? null);
}

/** @param {Job} job @returns {Promise<void>} */
export async function putJob(job) {
  await inTx(['jobs'], 'readwrite', (tx) => req(tx.objectStore('jobs').put(job)));
}

/**
 * Adds a job, or bumps the version of a job with the same id that has not finished (section 9.6).
 * A finished (`done` or `failed`) job with the same id is replaced by the new one.
 * @param {Job} job
 * @returns {Promise<Job>} The stored job.
 */
export async function queueJob(job) {
  return inTx(['jobs'], 'readwrite', async (tx) => {
    const store = tx.objectStore('jobs');
    /** @type {Job|undefined} */
    const current = await req(store.get(job.id));
    /** @type {Job} */
    let next;
    if (current && current.state !== 'done' && current.state !== 'failed') {
      next = { ...current, version: current.version + 1, runAfter: Math.min(current.runAfter, job.runAfter) };
      if (next.state === 'waiting') next.state = 'pending';
      if (job.first) next.first = true;
    } else {
      next = job;
    }
    if (job.origin) next.origin = job.origin;
    await req(store.put(next));
    return next;
  });
}

/**
 * @param {string} [videoId] Only this video's jobs.
 * @returns {Promise<Job[]>}
 */
export async function listJobs(videoId) {
  const rows = await inTx(['jobs'], 'readonly', (tx) => {
    const store = tx.objectStore('jobs');
    return req(videoId ? store.index('videoId').getAll(IDBKeyRange.only(videoId)) : store.getAll());
  });
  return /** @type {Job[]} */ (rows);
}

/** @param {string} id @returns {Promise<void>} */
export async function deleteJob(id) {
  await inTx(['jobs'], 'readwrite', (tx) => req(tx.objectStore('jobs').delete(id)));
}

// --- pending link changes ---------------------------------------------------------------------

/**
 * Keeps a link-settings change made while the server could not be reached (job `patch`).
 * @param {string} videoId
 * @param {VideoPatch} patch
 * @returns {Promise<void>}
 */
export async function queuePatch(videoId, patch) {
  await inTx(['pending'], 'readwrite', (tx) =>
    req(tx.objectStore('pending').add({ videoId, patch, at: Date.now() })),
  );
}

/**
 * @param {string} videoId
 * @returns {Promise<{ key: IDBValidKey, patch: VideoPatch, at: number }[]>} Oldest first.
 */
export async function listPending(videoId) {
  return inTx(['pending'], 'readonly', async (tx) => {
    const index = tx.objectStore('pending').index('videoId');
    const keys = await req(index.getAllKeys(IDBKeyRange.only(videoId)));
    const rows = await req(index.getAll(IDBKeyRange.only(videoId)));
    return rows.map((row, i) => ({ key: /** @type {IDBValidKey} */ (keys[i]), patch: row.patch, at: row.at }));
  });
}

/** @param {IDBValidKey} key @returns {Promise<void>} */
export async function deletePending(key) {
  await inTx(['pending'], 'readwrite', (tx) => req(tx.objectStore('pending').delete(key)));
}

/**
 * The instruction of the n-th step (1-based, deleted steps skipped), for the pill's
 * "Step 7: Click Save" announcement.
 * @param {string} videoId
 * @param {number} n
 * @returns {Promise<string|null>}
 */
export async function getStepText(videoId, n) {
  const steps = await getSteps(videoId);
  const step = /** @type {Record<string, any>|undefined} */ (steps[n - 1]);
  return typeof step?.['instruction'] === 'string' ? step['instruction'] : null;
}

// --- secrets ----------------------------------------------------------------------------------

/** @param {string} name @returns {Promise<string|null>} */
export async function getSecret(name) {
  return inTx(['secrets'], 'readonly', async (tx) => {
    const row = await req(tx.objectStore('secrets').get(name));
    return row ? String(row.value) : null;
  });
}

/** @param {string} name @param {string} value @returns {Promise<void>} */
export async function setSecret(name, value) {
  await inTx(['secrets'], 'readwrite', (tx) => req(tx.objectStore('secrets').put({ name, value })));
}

/** @param {string} name @returns {Promise<void>} */
export async function deleteSecret(name) {
  await inTx(['secrets'], 'readwrite', (tx) => req(tx.objectStore('secrets').delete(name)));
}

// --- the user's hide words --------------------------------------------------------------------
// Kept here, in the extension's own IndexedDB, not in `chrome.storage.local`: content scripts in
// recorded pages can read `chrome.storage.local`, and the words describe what the user wants kept
// private.

const HIDE_WORDS = 'hideWords';

/** @returns {Promise<string[]|null>} The saved words, or null when none were ever saved here. */
export async function getHideWords() {
  return inTx(['secrets'], 'readonly', async (tx) => {
    const row = await req(tx.objectStore('secrets').get(HIDE_WORDS));
    if (!row) return null;
    const value = row.value;
    return Array.isArray(value) ? value.filter((w) => typeof w === 'string') : [];
  });
}

const HIDE_EMAILS = 'hideEmails';

/**
 * The "Hide email addresses" setting as the offscreen document can read it (it has no
 * `chrome.storage`): it hides spoken ones in a Pattern's narration.
 * @returns {Promise<boolean|null>} The saved choice, or null when none was saved here (then hide).
 */
export async function getHideEmails() {
  return inTx(['secrets'], 'readonly', async (tx) => {
    const row = await req(tx.objectStore('secrets').get(HIDE_EMAILS));
    return row && typeof row.value === 'boolean' ? row.value : null;
  });
}

/** @param {boolean} hide @returns {Promise<void>} */
export async function setHideEmails(hide) {
  await inTx(['secrets'], 'readwrite', (tx) => req(tx.objectStore('secrets').put({ name: HIDE_EMAILS, value: hide })));
}

/** @param {string[]} words @returns {Promise<void>} */
export async function setHideWords(words) {
  await inTx(['secrets'], 'readwrite', (tx) => req(tx.objectStore('secrets').put({ name: HIDE_WORDS, value: [...words] })));
}
