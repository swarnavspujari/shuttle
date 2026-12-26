// @ts-check
/**
 * The queue of copies to the owner's folder (contracts 8.5). It is separate from the job queue
 * (jobs.js), which runs one job at a time: a slow or missing drive never holds up a send, a
 * render or Stop. One copy is written at a time.
 *
 * The rows in `shuttle-folder` are the queue, so a waiting copy survives a closed document and a
 * restart. Nothing here deletes a recording's folder, and a recording deleted in Shuttle only
 * loses its row.
 */

import { STAY_OPEN_TRIES, copyFolderName, copyName, copyProblem, copyRetryDelay } from '../lib/folder-copy.js';
import { SourceChangedError, findDir, isFree, makeDir, writeOwned } from '../store/folder-writer.js';

/** @typedef {import('../shared/types.js').CopyFolder} CopyFolder */
/** @typedef {import('../shared/types.js').FolderCopy} FolderCopy */
/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {{ path: string, blob: Blob, tag: string }} CopyFile */

/** @param {string} path */
const isVideo = (path) => /\.(?:mp4|webm)$/.test(path);

/** Changes come in bursts (an edit, its render, its publish): look once they are over. */
const POKE_DELAY_MS = 400;

/**
 * @param {{
 *   store: Pick<typeof import('../store/folder-db.js'), 'getCopyFolder'|'listCopies'|'getCopy'|'putCopy'|'replaceCopy'|'deleteCopy'>,
 *   videos: { listVideos: () => Promise<VideoRecord[]>, getVideo: (id: string) => Promise<VideoRecord|null> },
 *   source: Pick<typeof import('./folder-source.js'), 'readiness'|'keyOf'|'filesOf'|'emptyFile'>,
 *   onChange?: (videoId: string) => void, onIdleChange?: () => void,
 *   now?: () => number, random?: () => number, pokeDelayMs?: number }} deps
 */
export function createFolderLane({ store, videos, source, onChange, onIdleChange, now = Date.now, random = Math.random, pokeDelayMs = POKE_DELAY_MS }) {
  /** Videos to look at; null: all. @type {Set<string|null>} */
  const poked = new Set();
  /** @type {ReturnType<typeof setTimeout>|null} */
  let pokeTimer = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let retryTimer = null;
  /** @type {Promise<void>|null} */
  let draining = null;
  let again = false;
  let waitingToRetry = false;
  /** The recording that is being written. @type {string|null} */
  let active = null;
  /** Recordings the owner asked for while they were being written. @type {Set<string>} */
  const asked = new Set();

  /** @param {FolderCopy} copy */
  async function save(copy) {
    await store.putCopy(copy);
    onChange?.(copy.videoId);
  }

  /**
   * Stores the row of the copy that is being written. Stops the write when the recording was
   * deleted in Shuttle (its row is gone).
   * @param {FolderCopy} copy
   */
  async function keep(copy) {
    if (!(await store.replaceCopy(copy))) throw new SourceChangedError();
  }

  /**
   * @param {string} videoId
   * @param {CopyFolder} folder
   * @returns {FolderCopy}
   */
  const newCopy = (videoId, folder) => ({
    videoId, folderId: folder.id, dir: null, base: '', files: {}, state: 'queued', problem: null,
    again: false, queuedAt: now(), attempts: 0, runAfter: 0, key: null, kept: [],
  });

  /**
   * Queues what a change of one recording (or all) needs: a first copy of a recording finished
   * after the option was turned on, or a new version of a copy that is out of date.
   * @param {CopyFolder} folder
   * @param {string|null} videoId
   */
  async function look(folder, videoId) {
    const recs = videoId === null ? await videos.listVideos() : [await videos.getVideo(videoId)];
    const before = new Set(folder.before);
    for (const rec of recs) {
      if (!rec || (await source.readiness(rec)) === 'none') continue;
      const copy = await store.getCopy(rec.id);
      if (!copy) {
        if (!before.has(rec.id)) await save(newCopy(rec.id, folder));
      } else if (copy.state === 'saved') {
        if (copy.folderId === folder.id && copy.key !== (await source.keyOf(rec))) {
          await save({ ...copy, state: 'queued', problem: null, attempts: 0, runAfter: 0, queuedAt: now() });
        }
      } else if (copy.problem === 'too-big') {
        // Refused for good, but only as it was: a trim or another folder may do.
        if (copy.folderId !== folder.id || copy.key !== (await source.keyOf(rec))) {
          await save({ ...copy, state: 'queued', problem: null, attempts: 0, runAfter: 0, queuedAt: now() });
        }
      } else if (copy.problem === 'preparing' || copy.problem === 'unprepared') {
        await save({ ...copy, state: 'queued', problem: null, runAfter: 0 });
      }
    }
  }

  /**
   * Finds or makes the recording's own folder, and notes its name first.
   * @param {CopyFolder} folder
   * @param {FolderCopy} copy
   * @param {VideoRecord} rec
   * @returns {Promise<{ copy: FolderCopy, dir: FileSystemDirectoryHandle }>}
   */
  async function ownDir(folder, copy, rec) {
    // The owner may have moved a folder away: its name still belongs to that recording.
    const held = new Set(
      (await store.listCopies())
        .filter((c) => c.videoId !== copy.videoId && c.folderId === folder.id && c.dir)
        .map((c) => String(c.dir).toLowerCase()),
    );
    if (copy.dir && !held.has(copy.dir.toLowerCase())) {
      const there = await findDir(folder.handle, copy.dir);
      if (there) return { copy, dir: there };
      // The owner removed or renamed it (or it was never made): everything is written again.
      if (await isFree(folder.handle, copy.dir)) {
        const fresh = { ...copy, files: {}, kept: [] };
        await keep(fresh);
        return { copy: fresh, dir: await makeDir(folder.handle, copy.dir) };
      }
    }
    for (let n = 1, title = rec.title; ; n += 1) {
      const name = copyFolderName(title, rec.createdAt, n);
      try {
        if (held.has(name.toLowerCase()) || !(await isFree(folder.handle, name))) continue;
      } catch (error) {
        // Chrome refuses this name.
        if (!(error instanceof TypeError) || title === 'Recording') throw error;
        title = 'Recording';
        n = 0;
        continue;
      }
      const named = { ...copy, dir: name, base: copyName(title), files: {}, kept: [] };
      await keep(named);
      return { copy: named, dir: await makeDir(folder.handle, name) };
    }
  }

  /**
   * Writes one copy.
   * @param {CopyFolder} folder
   * @param {FolderCopy} queued
   * @returns {Promise<void>}
   */
  async function write(folder, queued) {
    const { videoId } = queued;
    const rec = await videos.getVideo(videoId);
    const ready = rec ? await source.readiness(rec) : 'none';
    if (!rec || ready === 'none') {
      await store.deleteCopy(videoId);
      onChange?.(videoId);
      return;
    }
    // Queued for a folder that was changed since: the new folder gets all of it.
    let copy = queued.folderId === folder.id ? { ...queued } : { ...newCopy(videoId, folder), again: queued.again };
    // The new video is not there yet. A copy that exists gets its other files now, so a value that is
    // hidden or a step that is deleted does not stay in the folder until then.
    const withVideo = ready === 'ready';
    if (!withVideo && !copy.dir) {
      await finish({ ...copy, state: ready === 'unprepared' ? 'failed' : 'waiting', problem: ready });
      return;
    }
    copy = { ...copy, state: 'copying' };
    await finish(copy);
    let size = 0;
    /** @type {string|null} */
    let key = null;
    try {
      key = await source.keyOf(rec);
      const probe = copy.dir ? null : await source.filesOf(rec, 'x');
      if (probe?.length === 0) {
        // A recording without steps, words or video: nothing to copy (yet).
        await finish({ ...copy, state: 'saved', problem: null, again: false, key });
        return;
      }
      const own = await ownDir(folder, copy, rec);
      copy = own.copy;
      /** @type {(CopyFile & { onlyIfThere?: boolean })[]} */
      const files = await source.filesOf(rec, copy.base, withVideo);
      const wanted = new Set(files.map((f) => f.path));
      // A file Shuttle wrote that is not part of the recording any more (the picture of a deleted
      // step): files are never removed, so it is emptied.
      const gone = await Promise.all(Object.keys(copy.files).filter((p) => !wanted.has(p) && (withVideo || !isVideo(p))).map((p) => source.emptyFile(p)));
      /** @type {string[]} */
      const kept = [];
      for (const file of [...gone.map((f) => ({ ...f, onlyIfThere: true })), ...files]) {
        size = file.blob.size;
        const result = await writeOwned(own.dir, file, copy.files[file.path], {
          again: copy.again,
          note: async (entry) => {
            copy = { ...copy, files: { ...copy.files, [file.path]: entry } };
            await keep(copy);
          },
          stop: async () => {
            const [fresh, now2] = await Promise.all([videos.getVideo(videoId), store.getCopyFolder()]);
            return !fresh || !now2?.on || now2.id !== folder.id || fresh.finalEditsVersion !== rec.finalEditsVersion;
          },
        });
        if (result === 'kept') kept.push(file.path);
      }
      if (ready === 'ready') await finish({ ...copy, state: 'saved', problem: null, again: false, attempts: 0, runAfter: 0, key, kept });
      else await finish({ ...copy, state: ready === 'unprepared' ? 'failed' : 'waiting', problem: ready, attempts: 0, runAfter: 0, kept });
    } catch (error) {
      if (error instanceof SourceChangedError && copy.attempts < 3) {
        await finish({ ...copy, state: 'queued', problem: null, attempts: copy.attempts + 1 });
        return;
      }
      let problem = copyProblem(error, size);
      // Refused although the permission is there: the folder itself says no.
      if (problem === 'permission' && (await allowed(folder))) problem = 'write';
      await finish({
        ...copy,
        state: problem === 'too-big' ? 'failed' : 'waiting',
        problem,
        ...(problem === 'too-big' ? { key } : {}),
        attempts: copy.attempts + 1,
        runAfter: now() + copyRetryDelay(copy.attempts, random()),
      });
    }
  }

  /**
   * Stores a new state of the copy that is written, unless the recording was deleted meanwhile.
   * @param {FolderCopy} copy
   */
  async function finish(copy) {
    if (!(await store.replaceCopy(copy))) return;
    onChange?.(copy.videoId);
    // Changed while it was written: `look` compares it with the recording once more.
    if (copy.state === 'saved') poked.add(copy.videoId);
  }

  /** "Save to your folder": all of it, also files that are gone. @param {CopyFolder} folder @param {string} videoId */
  async function ask(folder, videoId) {
    const copy = (await store.getCopy(videoId)) ?? newCopy(videoId, folder);
    await save({ ...copy, again: true, state: 'queued', problem: null, attempts: 0, runAfter: 0, queuedAt: now() });
  }

  /** @param {CopyFolder} folder */
  const allowed = async (folder) => (await folder.handle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt')) === 'granted';

  /** @param {FolderCopy} c */
  const isOpen = (c) => c.state !== 'saved' && c.state !== 'failed' && c.problem !== 'preparing';

  async function drainOnce() {
    const folder = await store.getCopyFolder();
    waitingToRetry = false;
    if (!folder?.on) {
      poked.clear();
      return;
    }
    const ids = [...poked];
    poked.clear();
    for (const id of asked) await ask(folder, id);
    asked.clear();
    for (const id of ids.includes(null) ? [null] : ids) await look(folder, id);

    const open = (await store.listCopies()).filter(isOpen).sort((a, b) => a.queuedAt - b.queuedAt);
    if (open.length === 0) return;
    if (!(await allowed(folder))) {
      // Only a click on a Shuttle page can ask Chrome: the pages show the button.
      for (const copy of open) if (copy.problem !== 'permission') await save({ ...copy, state: 'waiting', problem: 'permission' });
      return;
    }
    const t = now();
    const next = open.find((c) => c.problem === 'permission' || c.runAfter <= t);
    if (next) {
      active = next.videoId;
      try {
        await write(folder, next);
      } finally {
        active = null;
      }
      again = true;
      return;
    }
    waitingToRetry = open.some((c) => c.attempts < STAY_OPEN_TRIES);
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void drain(), Math.max(0, Math.min(...open.map((c) => c.runAfter)) - t));
  }

  /** @returns {Promise<void>} Resolves when nothing is left to do now. */
  function drain() {
    if (draining) {
      again = true;
      return draining;
    }
    draining = (async () => {
      try {
        onIdleChange?.();
        do {
          again = false;
          await drainOnce();
        } while (again || poked.size > 0);
      } catch (error) {
        console.error(error);
      } finally {
        draining = null;
        onIdleChange?.();
      }
    })();
    return draining;
  }

  /** @param {string|null} videoId A recording changed (null: look at all of them). */
  function poke(videoId) {
    poked.add(videoId);
    if (pokeTimer) return;
    pokeTimer = setTimeout(() => {
      pokeTimer = null;
      void drain();
    }, pokeDelayMs);
  }

  return {
    poke,
    drain,

    /** The document opened: what a crash or a restart left goes on, without the rest of its wait. */
    async start() {
      for (const copy of await store.listCopies()) {
        if (copy.state === 'copying' || (copy.state === 'waiting' && copy.runAfter > 0)) {
          await save({ ...copy, state: 'queued', problem: null, runAfter: 0 });
        }
      }
      poked.add(null);
      await drain();
    },

    /**
     * `off/folder-copy`: goes on with the copies that wait (the permission was given, or "Try
     * again"), or saves one recording because the owner asked ("Save to your folder").
     * @param {string|null} videoId
     * @returns {Promise<void>} Resolves once it is queued.
     */
    async request(videoId) {
      const folder = await store.getCopyFolder();
      if (!folder?.on) return;
      if (videoId === null) {
        for (const c of await store.listCopies()) if (c.state === 'waiting') await save({ ...c, state: 'queued', problem: null, runAfter: 0 });
      } else {
        // While it is being written only the wish is noted: it is checked once more after that.
        if (active !== videoId) await ask(folder, videoId);
        if (active === videoId) asked.add(videoId);
      }
      poked.add(null);
      void drain();
    },

    /** The recording was deleted in Shuttle: its files stay. @param {string} videoId */
    async forget(videoId) {
      await store.deleteCopy(videoId);
      onChange?.(videoId);
    },

    /** @returns {boolean} True while the document must stay open for the copies. */
    busy: () => draining !== null || pokeTimer !== null || waitingToRetry,

    stop() {
      if (pokeTimer) clearTimeout(pokeTimer);
      if (retryTimer) clearTimeout(retryTimer);
    },
  };
}

/** @typedef {ReturnType<typeof createFolderLane>} FolderLane */
