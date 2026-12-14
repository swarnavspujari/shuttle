// @ts-check
/**
 * Read and watch the recording state and the job progress (section 7.2 of docs/contracts.md).
 * The service worker writes both to `chrome.storage.session`, which only extension pages and
 * frames can read (never content scripts).
 */

/** @typedef {import('./types.js').RecState} RecState */
/** @typedef {import('./types.js').JobProgress} JobProgress */

export const REC_KEY = 'rec';
export const PROGRESS_KEY = 'progress';

/** @returns {Promise<RecState|null>} The live session, or null when idle. */
export async function getRecState() {
  const stored = /** @type {Record<string, any>} */ (await chrome.storage.session.get(REC_KEY));
  return stored[REC_KEY] ?? null;
}

/**
 * @param {(rec: RecState|null) => void} callback Called on every change.
 * @returns {() => void} Stops listening.
 */
export function onRecState(callback) {
  /** @param {Record<string, { oldValue?: any, newValue?: any }>} changes @param {string} area */
  const listener = (changes, area) => {
    const change = changes[REC_KEY];
    if (area === 'session' && change) callback(change.newValue ?? null);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/**
 * @param {string} videoId
 * @returns {Promise<JobProgress|null>}
 */
export async function getProgress(videoId) {
  const stored = /** @type {Record<string, any>} */ (
    await chrome.storage.session.get(PROGRESS_KEY)
  );
  return stored[PROGRESS_KEY]?.[videoId] ?? null;
}

/**
 * @param {string} videoId
 * @param {(progress: JobProgress|null) => void} callback Called when this video's progress changes.
 * @returns {() => void} Stops listening.
 */
export function onProgress(videoId, callback) {
  /** @param {Record<string, { oldValue?: any, newValue?: any }>} changes @param {string} area */
  const listener = (changes, area) => {
    const change = changes[PROGRESS_KEY];
    if (area !== 'session' || !change) return;
    const before = change.oldValue?.[videoId] ?? null;
    const after = change.newValue?.[videoId] ?? null;
    if (JSON.stringify(before) !== JSON.stringify(after)) callback(after);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/**
 * Time on the recording clock: the active time plus the time since the last update while it is
 * running.
 * @param {RecState} rec
 * @param {number} now Epoch ms.
 * @returns {number}
 */
export function elapsedMs(rec, now) {
  return rec.activeMs + (rec.state === 'recording' ? now - rec.clockAt : 0);
}
