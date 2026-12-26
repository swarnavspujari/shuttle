// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFolderLane } from '../../../src/offscreen/folder-lane.js';
import { contentTag } from '../../../src/store/folder-writer.js';
import { fakeFolder } from './fake-folder.js';

const DAY = new Date(2026, 11, 26, 10).getTime();
const D = '2026-12-26 Demo';

/** @param {{ before?: string[] }} [o] */
function setup({ before = [] } = {}) {
  const fake = fakeFolder();
  /** @type {any} */
  const folder = { id: 'f1', name: 'Videos', handle: fake.root, on: true, before };
  /** @type {Map<string, any>} */
  const rows = new Map();
  /** @type {Map<string, any>} */
  const recs = new Map();
  let clock = 1000;
  const store = {
    getCopyFolder: async () => (state.folder ? { ...state.folder } : null),
    listCopies: async () => [...rows.values()].map((r) => structuredClone(r)),
    getCopy: async (/** @type {string} */ id) => structuredClone(rows.get(id) ?? null),
    putCopy: async (/** @type {any} */ c) => void rows.set(c.videoId, structuredClone(c)),
    replaceCopy: async (/** @type {any} */ c) => rows.has(c.videoId) && !!rows.set(c.videoId, structuredClone(c)),
    deleteCopy: async (/** @type {string} */ id) => void rows.delete(id),
  };
  const source = {
    readiness: async (/** @type {any} */ r) => r.ready ?? 'ready',
    keyOf: async (/** @type {any} */ r) => JSON.stringify([r.title, r.files, r.finalEditsVersion]),
    filesOf: async (/** @type {any} */ r, /** @type {string} */ base, withVideo = true) =>
      Promise.all(
        Object.entries(r.files).filter(([path]) => withVideo || path !== 'video').map(async ([path, text]) => {
          const blob = new Blob([/** @type {string} */ (text)]);
          const isVideo = path === 'video';
          return { path: isVideo ? `${base}.mp4` : path === 'captions' ? `${base}.vtt` : path, blob: r.blob && isVideo ? r.blob : blob, tag: isVideo ? `v${r.finalEditsVersion}` : await contentTag(blob) };
        }),
      ),
    emptyFile: async (/** @type {string} */ path) => {
      const blob = new Blob([path.endsWith('.webp') ? 'BLANK' : '']);
      return { path, blob, tag: await contentTag(blob) };
    },
  };
  const make = () =>
    createFolderLane({
      store: /** @type {any} */ (store),
      videos: { listVideos: async () => [...recs.values()], getVideo: async (id) => recs.get(id) ?? null },
      source: /** @type {any} */ (source),
      now: () => clock,
      random: () => 0,
      pokeDelayMs: 0,
    });
  const state = {
    ...fake, folder, rows, recs,
    lane: make(),
    /** A new document (a restart). */
    restart() {
      state.lane.stop();
      state.lane = make();
      return state.lane.start();
    },
    /** @param {number} ms */
    async later(ms) {
      clock += ms;
      state.lane.stop();
      await state.lane.drain();
    },
    /** @param {string} id @param {any} change */
    async change(id, change) {
      recs.set(id, { ...recs.get(id), ...change });
      state.lane.poke(id);
      await new Promise((r) => setTimeout(r, 5));
      await state.lane.drain();
    },
    /** @param {string} id @param {any} [o] */
    async record(id, o = {}) {
      recs.set(id, { id, createdAt: DAY, title: 'Demo', finalEditsVersion: 0, files: { 'pattern.md': 'P', 'steps/step-01.webp': 'one', 'steps/step-02.webp': 'two', captions: 'C', video: 'VIDEO' }, ...o });
      await state.change(id, {});
    },
  };
  return state;
}

test('a finished recording gets its own folder with every file', async () => {
  const s = setup();
  await s.record('a');
  assert.deepEqual(await s.tree(), {
    [`${D}/pattern.md`]: 'P', [`${D}/steps/step-01.webp`]: 'one', [`${D}/steps/step-02.webp`]: 'two', [`${D}/Demo.vtt`]: 'C', [`${D}/Demo.mp4`]: 'VIDEO',
  });
  assert.equal(s.rows.get('a').state, 'saved');
  assert.equal(s.lane.busy(), false);
});

test('off, or recorded before it was turned on: nothing is written; asked for: it is', async () => {
  const s = setup({ before: ['a'] });
  await s.record('a');
  assert.deepEqual(await s.tree(), {});
  await s.lane.request('a');
  await s.lane.drain();
  assert.equal(s.rows.get('a').state, 'saved');
  s.folder.on = false;
  await s.record('b');
  assert.equal(s.rows.has('b'), false);
});

test('a running or failed recording is never copied', async () => {
  const s = setup();
  await s.record('a', { ready: 'none' });
  assert.equal(s.rows.has('a'), false);
  await s.lane.request('a');
  await s.lane.drain();
  assert.equal(s.rows.has('a'), false);
  assert.deepEqual(await s.tree(), {});
});

test('an existing folder is never used, whatever its case, nor a file of that name', async () => {
  const s = setup();
  const theirs = await s.root.getDirectoryHandle('2026-12-26 demo', { create: true });
  (await theirs.getFileHandle('pattern.md', { create: true })).data = new Blob(['mine']);
  await s.root.getFileHandle(`${D} (2)`, { create: true });
  await s.record('a');
  const tree = await s.tree();
  assert.equal(tree['2026-12-26 demo/pattern.md'], 'mine');
  assert.equal(tree[`${D} (3)/pattern.md`], 'P');
});

test('a rename and a new caption update the same folder; the video is not written again', async () => {
  const s = setup();
  await s.record('a');
  s.disk.log.length = 0;
  await s.change('a', { title: 'New name', files: { ...s.recs.get('a').files, 'pattern.md': 'P2', captions: 'C2' } });
  assert.deepEqual(s.disk.log.sort(), ['write Demo.vtt', 'write pattern.md']);
  assert.equal((await s.tree())[`${D}/pattern.md`], 'P2');
  assert.equal(s.root.items.size, 1);
});

test('a trim replaces the video; a deleted step has its picture emptied, not removed', async () => {
  const s = setup();
  await s.record('a');
  await s.change('a', { finalEditsVersion: 1, files: { 'pattern.md': 'P', 'steps/step-01.webp': 'two', video: 'VID' } });
  assert.deepEqual(await s.tree(), {
    [`${D}/pattern.md`]: 'P', [`${D}/steps/step-01.webp`]: 'two', [`${D}/steps/step-02.webp`]: 'BLANK', [`${D}/Demo.vtt`]: '', [`${D}/Demo.mp4`]: 'VID',
  });
  assert.equal(s.disk.log.some((l) => l.startsWith('remove')), false);
});

test('a file changed or put there by the owner is left alone, and the rest is updated', async () => {
  const s = setup();
  await s.record('a');
  const dir = await s.root.getDirectoryHandle(D);
  (await dir.getFileHandle('pattern.md')).data = new Blob(['my own notes']);
  (await dir.getFileHandle('pattern.json', { create: true })).data = new Blob(['theirs']);
  await s.change('a', { files: { ...s.recs.get('a').files, 'pattern.md': 'P2', 'pattern.json': 'J', captions: 'C2' } });
  const tree = await s.tree();
  assert.equal(tree[`${D}/pattern.md`], 'my own notes');
  assert.equal(tree[`${D}/pattern.json`], 'theirs');
  assert.equal(tree[`${D}/Demo.vtt`], 'C2');
  assert.deepEqual(s.rows.get('a').kept.sort(), ['pattern.json', 'pattern.md']);
});

test('files the owner removed come back only when asked for', async () => {
  const s = setup();
  await s.record('a');
  const dir = await s.root.getDirectoryHandle(D);
  dir.items.delete('demo.mp4');
  await s.change('a', { files: { ...s.recs.get('a').files, captions: 'C2' } });
  assert.equal(`${D}/Demo.mp4` in (await s.tree()), false);
  await s.lane.request('a');
  await s.lane.drain();
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'VIDEO');
  // The whole folder is gone: all of it is written again under the same name.
  s.root.items.clear();
  await s.lane.request('a');
  await s.lane.drain();
  assert.equal(Object.keys(await s.tree()).length, 5);
});

test('deleted in Shuttle: the files stay, and only the row goes', async () => {
  const s = setup();
  await s.record('a');
  const before = await s.tree();
  s.recs.delete('a');
  await s.lane.forget('a');
  s.lane.poke(null);
  await s.lane.drain();
  assert.deepEqual(await s.tree(), before);
  assert.equal(s.rows.size, 0);
});

test('deleted while it is written: the write stops and the row stays gone', async () => {
  const s = setup();
  s.disk.onWrite = async () => {
    s.recs.delete('a');
    await s.lane.forget('a');
  };
  await s.record('a');
  assert.equal(s.rows.size, 0);
});

test('a write that fails halfway leaves the old file whole, takes its own unfinished file away, and is tried again', async () => {
  const s = setup();
  await s.record('a');
  s.disk.failWrite = 'InvalidStateError';
  await s.change('a', { finalEditsVersion: 1, files: { ...s.recs.get('a').files, video: 'LONGER VIDEO' } });
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'VIDEO');
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem], ['waiting', 'write']);
  assert.equal(s.lane.busy(), true);
  await s.record('b', { title: 'Second' });
  assert.equal(Object.keys(await s.tree()).some((p) => p.includes('Second')), false, 'no unfinished file stays');
  s.disk.failWrite = null;
  await s.later(1000);
  assert.equal(s.rows.get('a').state, 'waiting', 'not before its time');
  await s.later(60_000);
  assert.deepEqual([s.rows.get('a').state, s.rows.get('b').state], ['saved', 'saved']);
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'LONGER VIDEO');
  s.lane.stop();
});

test('a crash in the middle: the unfinished file is known as Shuttle\'s and finished after the restart', async () => {
  const s = setup();
  /** @type {(error: Error) => void} */
  let endHang = () => undefined;
  s.disk.onWrite = () => new Promise((_, reject) => (endHang = reject));
  void s.record('a');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.rows.get('a').state, 'copying');
  assert.equal((await s.tree())[`${D}/pattern.md`], '');
  s.disk.onWrite = null;
  await s.restart();
  assert.equal(s.rows.get('a').state, 'saved');
  assert.deepEqual(s.rows.get('a').kept, []);
  assert.equal((await s.tree())[`${D}/pattern.md`], 'P');
  assert.equal(s.root.items.size, 1);
  // Lets the first document's write end, so the test does too.
  s.rows.clear();
  endHang(new Error('closed'));
});

test('a full drive and a missing drive say so and are tried again', async () => {
  const s = setup();
  s.disk.failWrite = 'QuotaExceededError';
  await s.record('a');
  assert.equal(s.rows.get('a').problem, 'full');
  s.disk.failWrite = null;
  s.disk.absent = true;
  await s.later(10_000);
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem, s.rows.get('a').attempts], ['waiting', 'missing', 2]);
  s.disk.absent = false;
  await s.later(60_000);
  assert.equal(s.rows.get('a').state, 'saved');
  assert.equal(s.root.items.size, 1);
});

test('permission lost: every copy waits, survives a restart, and goes on after the click', async () => {
  const s = setup();
  s.disk.permission = 'prompt';
  await s.record('a');
  await s.record('b', { title: 'B' });
  assert.deepEqual([...s.rows.values()].map((r) => [r.state, r.problem]), [['waiting', 'permission'], ['waiting', 'permission']]);
  assert.equal(s.lane.busy(), false, 'the document may close');
  await s.restart();
  assert.equal(s.rows.get('b').problem, 'permission');
  s.disk.permission = 'granted';
  await s.lane.request(null);
  await s.lane.drain();
  assert.deepEqual([...s.rows.values()].map((r) => r.state), ['saved', 'saved']);
});

test('permission lost in the middle of a write', async () => {
  const s = setup();
  s.disk.onWrite = async () => void (s.disk.permission = 'prompt');
  await s.record('a');
  assert.equal(s.rows.get('a').problem, 'permission');
  s.disk.onWrite = null;
  s.disk.permission = 'granted';
  await s.lane.request(null);
  await s.lane.drain();
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').kept], ['saved', []]);
});

test('a wrong size after the write is not "saved", and the next try replaces it', async () => {
  const s = setup();
  await s.record('a');
  s.disk.lose = 1;
  await s.change('a', { finalEditsVersion: 1, files: { ...s.recs.get('a').files, video: 'TRIMMED' } });
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem], ['waiting', 'size']);
  s.disk.lose = 0;
  await s.later(60_000);
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').kept], ['saved', []]);
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'TRIMMED');
});

test('4 GB or more that the drive refuses: failed, said plainly, tried again only when asked', async () => {
  const s = setup();
  const huge = /** @type {any} */ ({ size: 4 * 1024 ** 3, slice: () => new Blob(['x']) });
  s.disk.failWrite = 'InvalidStateError';
  await s.record('a', { blob: huge, files: { video: '' } });
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem], ['failed', 'too-big']);
  await s.restart();
  assert.equal(s.rows.get('a').state, 'failed');
});

test('a video that is not ready waits, and is copied when it is', async () => {
  const s = setup();
  await s.record('a', { ready: 'preparing' });
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem], ['waiting', 'preparing']);
  await s.change('a', { ready: 'ready' });
  assert.equal(s.rows.get('a').state, 'saved');
});

test('changed while it was written: written once more', async () => {
  const s = setup();
  s.disk.onWrite = async () => {
    s.disk.onWrite = null;
    s.recs.set('a', { ...s.recs.get('a'), files: { ...s.recs.get('a').files, 'pattern.md': 'P2' } });
  };
  await s.record('a');
  assert.equal((await s.tree())[`${D}/pattern.md`], 'P2');
  assert.equal(s.rows.get('a').state, 'saved');
});

test('another folder: what waited goes there, what was saved stays where it is', async () => {
  const s = setup();
  await s.record('a');
  s.disk.permission = 'prompt';
  await s.record('b', { title: 'B' });
  const other = fakeFolder();
  Object.assign(s.folder, { id: 'f2', handle: other.root });
  await s.change('a', { files: { ...s.recs.get('a').files, 'pattern.md': 'P2' } });
  await s.lane.request(null);
  await s.lane.drain();
  assert.deepEqual(Object.keys(await other.tree()).filter((p) => p.endsWith('.mp4')), ['2026-12-26 B/B.mp4']);
  assert.equal((await s.tree())[`${D}/pattern.md`], 'P');
});

test('after a refusal of 4 GB, a change (a trim) or another folder is tried by itself', async () => {
  const s = setup();
  const huge = /** @type {any} */ ({ size: 4 * 1024 ** 3, slice: () => new Blob(['x']) });
  s.disk.failWrite = 'InvalidStateError';
  await s.record('a', { blob: huge, files: { video: '' } });
  assert.equal(s.rows.get('a').state, 'failed');
  s.disk.failWrite = null;
  await s.change('a', {});
  assert.equal(s.rows.get('a').state, 'failed', 'not without a change');
  await s.change('a', { blob: null, finalEditsVersion: 1, files: { video: 'SHORT' } });
  assert.equal(s.rows.get('a').state, 'saved');

  await s.record('b', { title: 'B', files: { video: 'B' } });
  s.rows.set('b', { ...s.rows.get('b'), state: 'failed', problem: 'too-big' });
  const other = fakeFolder();
  Object.assign(s.folder, { id: 'f2', handle: other.root });
  await s.lane.request(null);
  await s.lane.drain();
  assert.equal(s.rows.get('b').state, 'saved');
  assert.deepEqual(Object.keys(await other.tree()), ['2026-12-26 B/B.mp4']);
});

test('while a new video is prepared, the text and pictures of the copy are updated and the old video stays', async () => {
  for (const ready of ['preparing', 'unprepared']) {
    const s = setup();
    await s.record('a');
    const next = { ready, files: { 'pattern.md': '[hidden]', 'steps/step-01.webp': 'one', video: 'NEW' } };
    await s.change('a', next);
    const tree = await s.tree();
    assert.deepEqual(
      [tree[`${D}/pattern.md`], tree[`${D}/steps/step-02.webp`], tree[`${D}/Demo.vtt`], tree[`${D}/Demo.mp4`]],
      ['[hidden]', 'BLANK', '', 'VIDEO'],
    );
    assert.equal(s.rows.get('a').problem, ready);
    assert.equal(s.rows.get('a').state, ready === 'preparing' ? 'waiting' : 'failed');
    await s.change('a', { ready: 'ready', finalEditsVersion: 1 });
    assert.equal(s.rows.get('a').state, 'saved');
    assert.equal((await s.tree())[`${D}/Demo.mp4`], 'NEW');
  }
});

test('two recordings never share a folder, also when the owner moved the first one away', async () => {
  const s = setup();
  await s.record('a');
  s.root.items.delete(D.toLowerCase());
  await s.record('b', { files: { 'pattern.md': 'B' } });
  assert.equal(s.rows.get('b').dir, `${D} (2)`);
  await s.change('a', { files: { 'pattern.md': 'A2' } });
  const tree = await s.tree();
  assert.equal(tree[`${D} (2)/pattern.md`], 'B');
  assert.equal(tree[`${D}/pattern.md`], 'A2');
  // A row that already points at another recording's folder leaves it.
  s.rows.set('a', { ...s.rows.get('a'), dir: `${D} (2)` });
  await s.change('a', { files: { 'pattern.md': 'A3' } });
  assert.equal((await s.tree())[`${D} (2)/pattern.md`], 'B');
  assert.notEqual(s.rows.get('a').dir, `${D} (2)`);
});

test('a video that landed while its check got no answer is still Shuttle\'s after the next one failed', async () => {
  const s = setup();
  await s.record('a', { files: { video: 'V0' } });
  const file = await (await s.root.getDirectoryHandle(D)).getFileHandle('Demo.mp4');
  const real = file.getFile;
  let asked = 0;
  file.getFile = async function getFile() {
    asked += 1;
    if (asked === 2) throw new DOMException('x', 'TimeoutError');
    return real.call(this);
  };
  await s.change('a', { finalEditsVersion: 1, files: { video: 'V1 longer' } });
  assert.equal(s.rows.get('a').problem, 'slow');
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'V1 longer');
  s.disk.failWrite = 'InvalidStateError';
  await s.change('a', { finalEditsVersion: 2, files: { video: 'V2 the longest' } });
  await s.later(60_000);
  assert.equal(s.rows.get('a').problem, 'write');
  s.disk.failWrite = null;
  await s.later(600_000);
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').kept], ['saved', []]);
  assert.equal((await s.tree())[`${D}/Demo.mp4`], 'V2 the longest');
});

test('4 GB that gets no answer is tried again', async () => {
  const s = setup();
  const huge = /** @type {any} */ ({ size: 4 * 1024 ** 3, slice: () => new Blob(['x']) });
  s.disk.failWrite = 'TimeoutError';
  await s.record('a', { blob: huge, files: { video: '' } });
  assert.deepEqual([s.rows.get('a').state, s.rows.get('a').problem], ['waiting', 'slow']);
  s.lane.stop();
});
