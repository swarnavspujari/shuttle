// @ts-check
/**
 * An in-memory stand-in for a picked folder: the parts of FileSystemDirectoryHandle that Shuttle
 * uses, with Windows' case-insensitive names and faults that a test switches on.
 */

/** @param {string} name */
const err = (name) => new DOMException(name, name);

export function fakeFolder() {
  const disk = {
    permission: 'granted',
    /** The drive is not connected. */
    absent: false,
    /** Error name for the next writes, after `failAfter` bytes. @type {string|null} */
    failWrite: null,
    failAfter: 0,
    /** Bytes lost from each finished file. */
    lose: 0,
    /** Resolves before each write of a piece. @type {(() => Promise<void>)|null} */
    onWrite: null,
    /** @type {string[]} */
    log: [],
  };
  const check = () => {
    if (disk.permission !== 'granted') throw err('NotAllowedError');
    if (disk.absent) throw err('NotFoundError');
  };
  /** @param {string} name @returns {any} */
  const dir = (name) => {
    /** @type {Map<string, any>} */
    const items = new Map();
    /** @param {string} n @param {'file'|'directory'} kind @param {boolean} create @param {() => any} make */
    const get = (n, kind, create, make) => {
      check();
      if (/[<>:"/\\|?*~]|[. ]$/.test(n)) throw new TypeError('Name is not allowed.');
      const found = items.get(n.toLowerCase());
      if (found) {
        if (found.kind !== kind) throw err('TypeMismatchError');
        return found;
      }
      if (!create) throw err('NotFoundError');
      const made = make();
      items.set(n.toLowerCase(), made);
      return made;
    };
    return {
      kind: 'directory',
      name,
      items,
      async getDirectoryHandle(/** @type {string} */ n, /** @type {any} */ o) {
        return get(n, 'directory', o?.create, () => dir(n));
      },
      async getFileHandle(/** @type {string} */ n, /** @type {any} */ o) {
        return get(n, 'file', o?.create, () => file(n));
      },
      async removeEntry(/** @type {string} */ n) {
        check();
        if (!items.delete(n.toLowerCase())) throw err('NotFoundError');
        disk.log.push(`remove ${n}`);
      },
      keys: () => ({
        async next() {
          check();
          return { done: true };
        },
      }),
      queryPermission: async () => disk.permission,
    };
  };
  /** @param {string} name @returns {any} */
  const file = (name) => ({
    kind: 'file',
    name,
    data: new Blob([]),
    async getFile() {
      check();
      return this.data;
    },
    async createWritable() {
      check();
      /** @type {any[]} */
      const pieces = [];
      let size = 0;
      const self = this;
      return {
        async write(/** @type {ArrayBuffer} */ piece) {
          await disk.onWrite?.();
          check();
          size += piece.byteLength;
          if (disk.failWrite && size > disk.failAfter) throw err(disk.failWrite);
          pieces.push(piece);
        },
        async close() {
          check();
          const blob = new Blob(pieces);
          self.data = blob.slice(0, Math.max(0, blob.size - disk.lose));
          disk.log.push(`write ${name}`);
        },
        async abort() {},
      };
    },
  });
  const root = dir('Videos');
  return {
    disk,
    root,
    /** @returns {Promise<Record<string, string>>} Path → text of everything in the folder. */
    async tree() {
      /** @type {Record<string, string>} */
      const out = {};
      const walk = async (/** @type {any} */ d, /** @type {string} */ at) => {
        for (const item of d.items.values()) {
          if (item.kind === 'directory') await walk(item, `${at}${item.name}/`);
          else out[at + item.name] = await item.data.text();
        }
      };
      await walk(root, '');
      return out;
    },
  };
}
