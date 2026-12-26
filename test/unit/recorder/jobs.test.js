// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoServerError, createJobQueue } from '../../../src/offscreen/jobs.js';
import { ERR, ShuttleError } from '../../../src/shared/protocol.js';

/** @typedef {import('../../../src/shared/types.js').Job} Job */

/** In-memory store with the same queueing rule as src/store/db.js. */
function memoryStore() {
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  return {
    jobs,
    /** @param {Job} job */
    async queueJob(job) {
      const current = jobs.get(job.id);
      /** @type {Job} */
      let next;
      if (current && current.state !== 'done' && current.state !== 'failed') {
        next = { ...current, version: current.version + 1, runAfter: Math.min(current.runAfter, job.runAfter) };
        if (next.state === 'waiting') next.state = 'pending';
      } else {
        next = job;
      }
      if (job.origin) next.origin = job.origin;
      jobs.set(job.id, next);
      return next;
    },
    /** @param {string} [videoId] */
    async listJobs(videoId) {
      return [...jobs.values()].filter((j) => !videoId || j.videoId === videoId).map((j) => ({ ...j }));
    },
    /** @param {Job} job */
    async putJob(job) {
      jobs.set(job.id, { ...job });
    },
  };
}

test('runs a queued job to done and reports the lifecycle', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const ran = [];
  /** @type {string[]} */
  const life = [];
  const queue = createJobQueue({
    store,
    handlers: { tidy: async (job) => void ran.push(job.id) },
    onLifecycle: (e) => void life.push(e),
  });
  await queue.queue('v_a', 'tidy');
  await queue.drain();
  assert.deepEqual(ran, ['v_a:tidy']);
  assert.equal(store.jobs.get('v_a:tidy')?.state, 'done');
  assert.equal(life.at(-1), 'jobs-done');
});

test('without a server a job waits until kick, then runs', async () => {
  const store = memoryStore();
  let server = false;
  let runs = 0;
  const queue = createJobQueue({
    store,
    handlers: {
      'finish-live': async () => {
        runs += 1;
        if (!server) throw new NoServerError();
      },
    },
  });
  await queue.queue('v_a', 'finish-live');
  await queue.drain();
  assert.equal(store.jobs.get('v_a:finish-live')?.state, 'waiting');
  server = true;
  await queue.kick(null);
  assert.equal(store.jobs.get('v_a:finish-live')?.state, 'done');
  assert.equal(runs, 2);
});

test('network errors back off, rejected requests fail, auth waits', async () => {
  const store = memoryStore();
  let now = 1000;
  const queue = createJobQueue({
    store,
    now: () => now,
    random: () => 0,
    handlers: {
      transcribe: async () => {
        throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, 'down');
      },
      'delete-remote': async () => {
        throw new ShuttleError(ERR.E_SERVER_REJECTED, 'no');
      },
      'create-remote': async () => {
        throw new ShuttleError(ERR.E_SERVER_AUTH, 'key');
      },
    },
  });
  await queue.queue('v_a', 'transcribe', 0);
  await queue.queue('v_b', 'delete-remote');
  await queue.queue('v_c', 'create-remote');
  await queue.drain();
  const t = store.jobs.get('v_a:transcribe:0');
  assert.equal(t?.state, 'pending');
  assert.equal(t?.runAfter, 2000); // 1 s after the first failure
  assert.equal(store.jobs.get('v_b:delete-remote')?.state, 'failed');
  assert.equal(store.jobs.get('v_c:create-remote')?.state, 'waiting');
  assert.equal(store.jobs.get('v_c:create-remote')?.error?.code, ERR.E_SERVER_AUTH);
  queue.stop();
});

test('send-final waits for tidy of the same video', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const order = [];
  const queue = createJobQueue({
    store,
    handlers: {
      tidy: async () => void order.push('tidy'),
      'send-final': async () => void order.push('send-final'),
    },
  });
  await store.queueJob({ id: 'v_a:send-final', videoId: 'v_a', type: 'send-final', state: 'pending', attempts: 0, runAfter: 0, version: 0, error: null });
  await store.queueJob({ id: 'v_a:tidy', videoId: 'v_a', type: 'tidy', state: 'pending', attempts: 0, runAfter: 0, version: 0, error: null });
  await queue.drain();
  assert.deepEqual(order, ['tidy', 'send-final']);
});

test('a job queued again while it runs runs once more', async () => {
  const store = memoryStore();
  let runs = 0;
  /** @type {() => void} */
  let release = () => undefined;
  const queue = createJobQueue({
    store,
    handlers: {
      tidy: async () => {
        runs += 1;
        if (runs === 1) await new Promise((r) => (release = () => r(undefined)));
      },
    },
  });
  const first = queue.queue('v_a', 'tidy');
  await first;
  await new Promise((r) => setTimeout(r, 5));
  await queue.queue('v_a', 'tidy');
  release();
  await queue.drain();
  await new Promise((r) => setTimeout(r, 5));
  await queue.drain();
  assert.equal(runs, 2);
  assert.equal(store.jobs.get('v_a:tidy')?.state, 'done');
});

test('a transcript job over the daily budget waits until retryAt', async () => {
  const store = memoryStore();
  const queue = createJobQueue({
    store,
    now: () => 100,
    handlers: {
      transcribe: async () => {
        const e = new ShuttleError(ERR.E_AI_LIMIT, 'limit');
        Object.assign(e, { retryAt: 9999 });
        throw e;
      },
    },
  });
  await queue.queue('v_a', 'transcribe', 3);
  await queue.drain();
  const job = store.jobs.get('v_a:transcribe:3');
  assert.equal(job?.state, 'waiting');
  assert.equal(job?.runAfter, 9999);
  queue.stop();
});

test('a send waits for the delete of its cancelled server copy', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const ran = [];
  let online = false;
  const queue = createJobQueue({
    store,
    handlers: {
      'delete-remote': async (job) => {
        if (!online) throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, 'offline');
        ran.push(job.id);
      },
      'create-remote': async (job) => void ran.push(job.id),
    },
    random: () => 0,
  });
  await queue.queue('v_a', 'delete-remote');
  await queue.drain();
  await queue.queue('v_a', 'create-remote');
  await queue.drain();
  // The delete is backing off: the new send must not run before it.
  assert.deepEqual(ran, []);
  assert.equal(store.jobs.get('v_a:create-remote')?.state, 'pending');
  online = true;
  await queue.wake('v_a');
  await queue.drain();
  assert.deepEqual(ran, ['v_a:delete-remote', 'v_a:create-remote']);
  queue.stop();
});

test('wake runs stuck jobs of one video now, but not the daily transcript limit', async () => {
  const store = memoryStore();
  const later = Date.now() + 3_600_000;
  /** @type {Job} */
  const base = { id: '', videoId: 'v_a', type: 'publish', state: 'pending', attempts: 1, runAfter: later, version: 0, error: null };
  await store.putJob({ ...base, id: 'v_a:publish', error: { code: ERR.E_SERVER_UNREACHABLE, message: 'x' } });
  await store.putJob({ ...base, id: 'v_a:create-remote', type: 'create-remote', state: 'waiting', error: { code: ERR.E_SERVER_FULL, message: 'x' } });
  await store.putJob({ ...base, id: 'v_a:transcribe:0', type: 'transcribe', state: 'waiting', error: { code: ERR.E_AI_LIMIT, message: 'x' } });
  await store.putJob({ ...base, id: 'v_b:publish', videoId: 'v_b', error: { code: ERR.E_SERVER_UNREACHABLE, message: 'x' } });
  /** @type {string[]} */
  const ran = [];
  const queue = createJobQueue({
    store,
    handlers: {
      publish: async (job) => void ran.push(job.id),
      'create-remote': async (job) => void ran.push(job.id),
      transcribe: async (job) => void ran.push(job.id),
    },
  });
  await queue.wake('v_a');
  await queue.drain();
  assert.deepEqual(ran.sort(), ['v_a:create-remote', 'v_a:publish']);
  assert.equal(store.jobs.get('v_a:transcribe:0')?.state, 'waiting');
  assert.equal(store.jobs.get('v_b:publish')?.runAfter, later);
  queue.stop();
});

test('a job queued as first runs before the transcript parts and does not wait for the daily limit', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const ran = [];
  const queue = createJobQueue({
    store,
    handlers: {
      transcribe: async (job) => {
        ran.push(job.id);
        throw new ShuttleError(ERR.E_AI_LIMIT, 'limit');
      },
      publish: async (job) => void ran.push(job.id),
      stitch: async (job) => void ran.push(job.id),
    },
  });
  // Written before the queue runs, like parts that waited for the server.
  for (const n of [0, 1]) await store.queueJob({ id: `v_a:transcribe:${n}`, videoId: 'v_a', type: 'transcribe', state: 'pending', attempts: 0, runAfter: 0, version: 0, error: null });
  await queue.queue('v_a', 'publish', undefined, { first: true });
  await queue.drain();
  assert.deepEqual(ran, ['v_a:publish', 'v_a:transcribe:0', 'v_a:transcribe:1']);
  assert.equal(store.jobs.get('v_a:publish')?.state, 'done');
  // Queued again without it (by `stitch`): in its usual place, after the transcript.
  ran.length = 0;
  await store.queueJob({ id: 'v_a:stitch', videoId: 'v_a', type: 'stitch', state: 'pending', attempts: 0, runAfter: 0, version: 0, error: null });
  await queue.queue('v_a', 'publish');
  await queue.drain();
  assert.deepEqual(ran, ['v_a:stitch', 'v_a:publish']);
  queue.stop();
});

test('a removal that waits is tried again when the queue starts; other waiting jobs are not', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const ran = [];
  /** @param {string} type @returns {Job} */
  const waiting = (type) => ({ id: `v_a:${type}`, videoId: 'v_a', type: /** @type {any} */ (type), state: 'waiting', attempts: 1, runAfter: 0, version: 0, error: { code: ERR.E_SERVER_AUTH, message: '' } });
  await store.putJob(waiting('delete-remote'));
  await store.putJob(waiting('patch'));
  const queue = createJobQueue({ store, handlers: { 'delete-remote': async (j) => void ran.push(j.type), patch: async (j) => void ran.push(j.type) } });
  await queue.start();
  assert.deepEqual(ran, ['delete-remote']);
});

test('a new send waits for the old copy to be deleted, also after a refused delete', async () => {
  const store = memoryStore();
  /** @type {string[]} */
  const ran = [];
  let refuse = true;
  const queue = createJobQueue({
    store,
    handlers: {
      'delete-remote': async (j) => {
        if (refuse) throw new ShuttleError(ERR.E_SERVER_REJECTED, 'no');
        ran.push(j.type);
      },
      'create-remote': async (j) => void ran.push(j.type),
    },
  });
  await queue.queue('v_a', 'delete-remote', undefined, { origin: 'https://a.example' });
  await queue.queue('v_a', 'create-remote');
  await queue.drain();
  assert.equal(store.jobs.get('v_a:delete-remote:https://a.example')?.state, 'failed');
  assert.deepEqual(ran, []);
  // To another server it can go: nothing of the old copy is there.
  await queue.queue('v_a', 'create-remote', undefined, { origin: 'https://b.example' });
  await queue.drain();
  assert.deepEqual(ran, ['create-remote']);
  await queue.queue('v_a', 'create-remote', undefined, { origin: 'https://a.example' });
  await queue.drain();
  assert.deepEqual(ran, ['create-remote']);
  ran.length = 0;
  refuse = false;
  await queue.retry('v_a', 'delete-remote');
  assert.deepEqual(ran, ['delete-remote', 'create-remote']);
});
