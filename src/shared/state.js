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
/** Which copy in the owner's folder changed last (`sw/folder-state`). */
export const FOLDER_COPY_KEY = 'folderCopy';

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
 * A wall-clock moment on the recording clock (paused time excluded).
 * @param {{ at: number, activeMs: number }[]} runs When recording started and each time it went on
 *   after a pause, with the recording clock at that moment.
 * @param {number} at Epoch ms. While paused: the moment of the pause. Before the start: 0.
 * @returns {number}
 */
export function activeAtMs(runs, at) {
  const i = runs.findLastIndex((r) => r.at <= at);
  const run = runs[i];
  if (!run) return 0;
  return Math.min(run.activeMs + (at - run.at), runs[i + 1]?.activeMs ?? Infinity);
}

/**
 * The times of a new step on the recording clock.
 * @param {{ typed: boolean, atMs: number, doneAtMs?: number }} event Epoch ms: when it happened (typing:
 *   the first input) and, for typing, the last input.
 * @param {{ nowMs: number, prevMs: number, activeAt: (epochMs: number) => number }} o `nowMs`: the
 *   recording clock now; `prevMs`: `timestampMs` of the step before.
 * @returns {{ timestampMs: number, doneMs: number, leftMs?: number }} `timestampMs`: typing has the
 *   time it began, but never before the step in front of it, so the steps stay in time order.
 *   `doneMs`: the real moment (typing: its last input), never moved, because a trim or a cut is
 *   compared with it. `leftMs`: typing, when the field was left.
 */
export function stepTimes({ typed, atMs, doneAtMs }, { nowMs, prevMs, activeAt }) {
  /** @param {number} at */
  const clock = (at) => Math.min(Math.max(0, Math.round(activeAt(at))), nowMs);
  if (!typed) return { timestampMs: nowMs, doneMs: clock(atMs) };
  return { timestampMs: Math.min(Math.max(clock(atMs), prevMs), nowMs), doneMs: clock(doneAtMs ?? atMs), leftMs: nowMs };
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
