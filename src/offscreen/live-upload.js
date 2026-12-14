// @ts-check
/**
 * Live multipart upload of `original.*` while it is being recorded (section 9.1).
 *
 * Part `n` (1-based) is bytes [(n-1)·partSize, n·partSize) of the file. Every part but the last is
 * exactly `partSize` long. While recording, a part is sent as soon as the file is long enough;
 * at most two parts are in flight. Failed sends are retried with backoff and nothing is lost: the
 * parts are read back from the file. Confirmed parts are kept in the `parts` store, so a later
 * `finish-live` job (after Stop, after a crash) sends only what is missing.
 *
 * Everything outside this module comes in through `deps`, so it runs in unit tests.
 */

import { ERR, ShuttleError } from '../shared/protocol.js';
import { fullPartsAvailable, partCount, partRange, retryDelay } from '../shared/lib.js';

/** @typedef {import('./server.js').Api} Api */
/** @typedef {import('../shared/types.js').ServerState} ServerState */
/** @typedef {{ videoId: string, uploadId: string, n: number, etag: string, size: number }} PartRecord */

/**
 * @typedef {Object} LiveUploadDeps
 * @property {Api} api
 * @property {string} videoId
 * @property {string} uploadId
 * @property {number} partSize
 * @property {(start: number, end: number) => Promise<Blob>} readRange Reads bytes of `original.*`.
 * @property {(rec: PartRecord) => Promise<void>} putPart
 * @property {() => Promise<PartRecord[]>} listParts Confirmed parts of this upload.
 * @property {() => Promise<void>} deleteParts
 * @property {(state: ServerState) => void} [onServer]
 * @property {(sentBytes: number) => void} [onSent]
 * @property {(ms: number, signal: AbortSignal) => Promise<void>} [sleep]
 * @property {() => number} [random]
 * @property {number} [maxInFlight]
 */

/** Errors after which retrying cannot help until the user acts (setup, more space). */
/** @type {Set<string>} */
const STOP_CODES = new Set([ERR.E_SERVER_AUTH, ERR.E_SERVER_FULL, ERR.E_SERVER_VERSION, ERR.E_EXTENSION_OLD]);

/**
 * @param {unknown} error
 * @returns {boolean} True for errors worth retrying (network, timeouts, 5xx, unknown).
 */
export function isRetryable(error) {
  if (error instanceof ShuttleError) {
    return error.code === ERR.E_SERVER_UNREACHABLE || error.code === ERR.E_SERVER_RATE_LIMITED || error.code === ERR.E_INTERNAL;
  }
  return true;
}

/**
 * @param {unknown} error
 * @returns {ServerState|null} 'auth' or 'full' when the server refuses for good.
 */
export function stopState(error) {
  if (!(error instanceof ShuttleError) || !STOP_CODES.has(error.code)) return null;
  return error.code === ERR.E_SERVER_FULL ? 'full' : 'auth';
}

/** @param {number} ms @param {AbortSignal} signal @returns {Promise<void>} */
function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/**
 * @param {LiveUploadDeps} deps
 */
export function createLiveUpload(deps) {
  const { api, videoId, uploadId, partSize } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const maxInFlight = deps.maxInFlight ?? 2;
  const controller = new AbortController();

  /** Confirmed part number → record. */
  /** @type {Map<number, PartRecord>} */
  const confirmed = new Map();
  /** @type {Map<number, Promise<void>>} */
  const inFlight = new Map();
  /** Highest part number that may be sent (full parts while recording; all at finish). */
  let sendable = 0;
  let next = 1;
  /** @type {ShuttleError|null} */
  let fatal = null;
  let loaded = false;

  async function load() {
    if (loaded) return;
    loaded = true;
    for (const rec of await deps.listParts()) confirmed.set(rec.n, rec);
  }

  function sentBytes() {
    let total = 0;
    for (const rec of confirmed.values()) total += rec.size;
    return total;
  }

  /**
   * Sends part `n` until it is confirmed, the upload is stopped, or the server refuses for good.
   * @param {number} n
   * @param {number} end Byte offset where this part ends (shorter for the last part).
   */
  async function send(n, end) {
    const range = partRange(n, partSize);
    const stop = Math.min(range.end, end);
    let attempts = 0;
    while (!controller.signal.aborted && !fatal) {
      try {
        const blob = await deps.readRange(range.start, stop);
        const reply = await api.putPart(videoId, uploadId, n, blob, { signal: controller.signal });
        /** @type {PartRecord} */
        const rec = { videoId, uploadId, n, etag: reply.etag, size: blob.size };
        await deps.putPart(rec);
        confirmed.set(n, rec);
        deps.onServer?.('sending');
        deps.onSent?.(sentBytes());
        return;
      } catch (error) {
        if (controller.signal.aborted) return;
        const refused = stopState(error);
        if (refused) {
          fatal = /** @type {ShuttleError} */ (error);
          deps.onServer?.(refused);
          return;
        }
        if (!isRetryable(error)) {
          fatal = error instanceof ShuttleError ? error : new ShuttleError(ERR.E_INTERNAL, 'Something went wrong. Try again.');
          return;
        }
        deps.onServer?.('offline');
        try {
          await sleep(retryDelay(attempts, random()), controller.signal);
        } catch (stopError) {
          // The caller retries later itself (a job): give up on this part for now.
          fatal = stopError instanceof ShuttleError ? stopError : new ShuttleError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server.");
          return;
        }
        attempts += 1;
      }
    }
  }

  /** @param {number} fileSize */
  function pump(fileSize) {
    while (!fatal && !controller.signal.aborted && inFlight.size < maxInFlight && next <= sendable) {
      const n = next;
      next += 1;
      if (confirmed.has(n) || inFlight.has(n)) continue;
      const task = send(n, fileSize).finally(() => {
        inFlight.delete(n);
        pump(fileSize);
      });
      inFlight.set(n, task);
    }
  }

  return {
    /**
     * Call after every append with the new size of the file.
     * @param {number} fileSize
     * @returns {Promise<void>}
     */
    async onSize(fileSize) {
      await load();
      sendable = Math.max(sendable, fullPartsAvailable(fileSize, partSize));
      pump(fileSize);
    },

    /**
     * Sends every part that is still missing, including the short last part, then completes the
     * upload. Throws when the server cannot be reached (the caller retries as a job).
     * @param {number} fileSize
     * @param {{ durationMs: number, width: number, height: number, final?: boolean }} meta
     * @returns {Promise<Record<string, any>>} The `VideoInfo` from the server.
     */
    async finish(fileSize, meta) {
      await load();
      const total = partCount(fileSize, partSize);
      if (total === 0) throw new ShuttleError(ERR.E_INTERNAL, 'The recording is empty.');
      // A part confirmed with a different size (the file grew after it was sent short) is resent.
      for (const [n, rec] of confirmed) {
        const range = partRange(n, partSize);
        if (rec.size !== Math.min(range.end, fileSize) - range.start) confirmed.delete(n);
      }
      sendable = total;
      next = 1;
      for (;;) {
        pump(fileSize);
        if (inFlight.size === 0) break;
        await Promise.all(inFlight.values());
      }
      if (fatal) throw fatal;
      if (controller.signal.aborted) throw new ShuttleError(ERR.E_INTERNAL, 'The upload was stopped.');
      const parts = [];
      for (let n = 1; n <= total; n += 1) {
        const rec = confirmed.get(n);
        if (!rec) throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server.");
        parts.push({ partNumber: n, etag: rec.etag });
      }
      return api.completeUpload(videoId, uploadId, {
        parts,
        durationMs: meta.durationMs,
        width: meta.width,
        height: meta.height,
        bytes: fileSize,
        final: meta.final ?? false,
      });
    },

    /**
     * Stops sending (no new attempts); waits up to `graceMs` for parts already on the wire.
     * @param {number} [graceMs]
     * @returns {Promise<void>}
     */
    async detach(graceMs = 5000) {
      sendable = 0;
      const pending = Promise.allSettled(inFlight.values());
      const timer = new Promise((resolve) => setTimeout(resolve, graceMs));
      await Promise.race([pending, timer]);
      controller.abort();
      await pending;
    },

    /**
     * Stops everything and tells the server to drop the upload (start over, delete).
     * @returns {Promise<void>}
     */
    async abort() {
      controller.abort();
      await Promise.allSettled(inFlight.values());
      try {
        await api.abortUpload(videoId, uploadId);
      } finally {
        await deps.deleteParts();
      }
    },

    sentBytes,
    get failed() {
      return fatal;
    },
  };
}

/** @typedef {ReturnType<typeof createLiveUpload>} LiveUpload */
