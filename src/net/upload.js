// @ts-check
import { partCount, partRange } from '../lib/parts.js';
import { PART_SIZE } from '../shared/constants.js';
import { ERR } from '../shared/protocol.js';
import { netError } from './errors.js';

/**
 * Resumable sending of a media file in parts (contracts 9.1 and 10.5).
 * @typedef {import('./client.js').Api} Api
 */

/**
 * Sends every part of a file that the server does not have yet, then returns the list that
 * `completeUpload` needs. The server's own list (`getUpload`) decides what is missing, so the same
 * call works for a first send, after a dropped connection, and after the extension was restarted.
 * A part counts as received only when its size matches. Parts are read one at a time, at most
 * `concurrency` at once, so memory stays at a few parts.
 * @param {Api} api
 * @param {string} videoId
 * @param {string} uploadId
 * @param {{ totalBytes: number, readPart: (n: number, start: number, end: number) => Promise<Blob>,
 *   partSize?: number, concurrency?: number, signal?: AbortSignal,
 *   onProgress?: (p: { sentBytes: number, totalBytes: number }) => void }} o
 *   `readPart` returns the bytes `[start, end)` of the file for part `n` (1-based).
 * @returns {Promise<{ partNumber: number, etag: string }[]>} All parts, ascending by number.
 * @throws {import('./errors.js').NetError} When the upload is not open any more (`E_SERVER_REJECTED`)
 *   or a part cannot be sent (the error of `putPart`).
 */
export async function uploadParts(api, videoId, uploadId, { totalBytes, readPart, partSize = PART_SIZE, concurrency = 2, signal, onProgress }) {
  const info = await api.getUpload(videoId, uploadId);
  if (info.state !== 'open') throw netError(ERR.E_SERVER_REJECTED, 'This upload is not open any more.');
  const have = new Map(info.parts.map((p) => [p.partNumber, p]));
  const count = partCount(totalBytes, partSize);

  /** @type {Map<number, { partNumber: number, etag: string }>} */
  const done = new Map();
  /** @type {number[]} */
  const todo = [];
  let sent = 0;
  for (let n = 1; n <= count; n++) {
    const { start, end } = partRange(n, partSize, totalBytes);
    const existing = have.get(n);
    if (existing && existing.size === end - start) {
      done.set(n, { partNumber: n, etag: existing.etag });
      sent += end - start;
    } else {
      todo.push(n);
    }
  }
  onProgress?.({ sentBytes: sent, totalBytes });

  let failure = /** @type {unknown} */ (null);
  const worker = async () => {
    for (;;) {
      const n = failure === null ? todo.shift() : undefined;
      if (n === undefined) return;
      try {
        const { start, end } = partRange(n, partSize, totalBytes);
        const blob = await readPart(n, start, end);
        if (blob.size !== end - start) throw netError(ERR.E_SERVER_REJECTED, 'A part of the file is not the size it should be.');
        const part = await api.putPart(videoId, uploadId, n, blob, signal ? { signal } : {});
        done.set(n, { partNumber: n, etag: part.etag });
        sent += end - start;
        onProgress?.({ sentBytes: sent, totalBytes });
      } catch (e) {
        failure ??= e;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, worker));
  if (failure !== null) throw failure;
  return [...done.values()].sort((a, b) => a.partNumber - b.partNumber);
}
