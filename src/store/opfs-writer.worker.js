// @ts-check
/**
 * Dedicated worker that owns the sync access handles of files being written (section 8.4).
 * `FileSystemSyncAccessHandle.write` + `flush()` per chunk keeps everything written before a crash
 * (a `createWritable` stream would lose it). While a handle is open the file is locked, so reads
 * of that file also go through this worker.
 *
 * Messages: `{ id, op, videoId, name, ... }` → reply `{ id, ok: true, result }` or
 * `{ id, ok: false, error }`. Ops: `append` (data: ArrayBuffer) → new size; `read` (start, end)
 * → ArrayBuffer; `truncate` → 0; `size` → size; `close` (one file) and `closeVideo` (all files of
 * a video) → null.
 */

/** @type {Map<string, FileSystemSyncAccessHandle>} */
const handles = new Map();

/** @param {string} videoId @param {string} name @returns {string} */
const keyOf = (videoId, name) => `${videoId}/${name}`;

/**
 * @param {string} videoId
 * @param {string} name A file name inside the video folder, e.g. `original.mp4`.
 * @returns {Promise<FileSystemSyncAccessHandle>}
 */
async function handleFor(videoId, name) {
  const key = keyOf(videoId, name);
  const open = handles.get(key);
  if (open) return open;
  const root = await navigator.storage.getDirectory();
  const videos = await root.getDirectoryHandle('videos', { create: true });
  const dir = await videos.getDirectoryHandle(videoId, { create: true });
  const file = await dir.getFileHandle(name, { create: true });
  const handle = await /** @type {any} */ (file).createSyncAccessHandle();
  handles.set(key, handle);
  return handle;
}

/** @param {string} key */
function closeKey(key) {
  const handle = handles.get(key);
  if (!handle) return;
  try {
    handle.flush();
    handle.close();
  } finally {
    handles.delete(key);
  }
}

/**
 * @param {Record<string, any>} msg
 * @returns {Promise<unknown>}
 */
async function run(msg) {
  const { op, videoId, name } = msg;
  if (typeof videoId !== 'string' || !/^v_[A-Za-z0-9_-]{22}$/.test(videoId)) {
    throw new Error('bad video id');
  }
  if (op === 'closeVideo') {
    for (const key of [...handles.keys()]) if (key.startsWith(`${videoId}/`)) closeKey(key);
    return null;
  }
  if (typeof name !== 'string' || !/^[\w.-]{1,64}$/.test(name)) throw new Error('bad file name');
  if (op === 'close') {
    closeKey(keyOf(videoId, name));
    return null;
  }
  const handle = await handleFor(videoId, name);
  switch (op) {
    case 'append': {
      const data = new Uint8Array(msg.data);
      let at = handle.getSize();
      let written = 0;
      while (written < data.byteLength) {
        written += handle.write(data.subarray(written), { at: at + written });
      }
      handle.flush();
      at += written;
      return at;
    }
    case 'read': {
      const size = handle.getSize();
      const start = Math.max(0, Math.min(size, Number(msg.start)));
      const end = Math.max(start, Math.min(size, Number(msg.end)));
      const buffer = new Uint8Array(end - start);
      let read = 0;
      while (read < buffer.byteLength) {
        const n = handle.read(buffer.subarray(read), { at: start + read });
        if (n <= 0) break;
        read += n;
      }
      return buffer.buffer;
    }
    case 'truncate':
      handle.truncate(0);
      handle.flush();
      return 0;
    case 'size':
      return handle.getSize();
    default:
      throw new Error('unknown op');
  }
}

/** Serial queue: one operation at a time, so appends never interleave. */
let chain = Promise.resolve();

self.onmessage = (event) => {
  const msg = /** @type {Record<string, any>} */ (event.data);
  chain = chain.then(async () => {
    try {
      const result = await run(msg);
      const transfer = result instanceof ArrayBuffer ? [result] : [];
      self.postMessage({ id: msg.id, ok: true, result }, { transfer });
    } catch (error) {
      self.postMessage({ id: msg.id, ok: false, error: String(error) });
    }
  });
};
