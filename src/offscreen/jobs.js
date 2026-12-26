// @ts-check
/**
 * Persistent job queue (section 9.6). Jobs live in the IndexedDB store `jobs`, so work that was
 * queued survives a closed offscreen document, a crash or a restart of Chrome.
 *
 * One job runs at a time. A job id is `${videoId}:${type}` (or `${videoId}:transcribe:${n}`);
 * queueing an id that has not finished bumps its version instead of adding a second job.
 * Outcomes: success → `done`; owner key, full server, wrong server version or no server →
 * `waiting` until `off/kick`; transcript budget used → `waiting` until `retryAt`; a request the
 * server rejects → `failed` (shown with "Try again"); anything else → retried with backoff.
 */

import { ERR, ShuttleError } from '../shared/protocol.js';
import { retryDelay } from '../shared/lib.js';

/** @typedef {import('../shared/types.js').Job} Job */
/** @typedef {import('../shared/types.js').JobType} JobType */

/**
 * @param {string} videoId
 * @param {JobType} type
 * @param {number} [n] Segment number for `transcribe`.
 * @param {string} [origin] The server, for `delete-remote`: a removal from one never replaces one from another.
 * @returns {string}
 */
export function jobId(videoId, type, n, origin) {
  if (type === 'transcribe') return `${videoId}:transcribe:${n}`;
  return type === 'delete-remote' && origin ? `${videoId}:${type}:${origin}` : `${videoId}:${type}`;
}

/** @param {{ origin?: string }} a @param {{ origin?: string }} b @returns {boolean} True unless both name a server and they differ. */
export const sameServer = (a, b) => !a.origin || !b.origin || a.origin === b.origin;

/** Thrown by a handler when it needs a server and none is set up. */
export class NoServerError extends Error {
  constructor() {
    super('No server is set up.');
    this.name = 'NoServerError';
  }
}

/** Lower runs first. */
const PRIORITY = /** @type {Record<JobType, number>} */ ({
  'delete-remote': 0,
  'finish-live': 1,
  'create-remote': 2,
  transcribe: 3,
  tidy: 4,
  render: 4,
  'send-final': 5,
  stitch: 6,
  publish: 7,
  patch: 8,
});
/** `first`: before the transcript parts. */
const FIRST = 2.5;
/** @param {Job} job @returns {number} */
const priorityOf = (job) => (job.first ? FIRST : (PRIORITY[job.type] ?? 9));

/** @type {Set<string>} */
const WAIT_CODES = new Set([
  ERR.E_SERVER_AUTH,
  ERR.E_SERVER_FULL,
  ERR.E_SERVER_VERSION,
  ERR.E_EXTENSION_OLD,
  ERR.E_SERVER_NOT_SHUTTLE,
  ERR.E_SERVER_OTHER,
]);

/**
 * @typedef {Object} JobStore
 * @property {(job: Job) => Promise<Job>} queueJob
 * @property {(videoId?: string) => Promise<Job[]>} listJobs
 * @property {(job: Job) => Promise<void>} putJob
 */

/**
 * @typedef {(job: Job) => Promise<void>} JobHandler
 */

/**
 * @param {{ store: JobStore, handlers: Partial<Record<JobType, JobHandler>>, now?: () => number,
 *   random?: () => number, onLifecycle?: (event: 'jobs-pending'|'jobs-done') => void,
 *   onChange?: (job: Job) => void }} deps
 */
export function createJobQueue(deps) {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  /** @type {Promise<void>|null} */
  let draining = null;
  let again = false;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  /** @type {'jobs-pending'|'jobs-done'|null} */
  let lastLifecycle = null;
  let started = false;

  /**
   * @param {Job} job
   * @param {Job[]} all
   * @returns {boolean} True when another job of the same video must run first.
   */
  function blocked(job, all) {
    const open = (/** @type {JobType} */ type) =>
      all.some((j) => j.videoId === job.videoId && j.type === type && j.state !== 'done' && j.state !== 'failed');
    // Also a refused one: until the old copy is gone, sending again to that server would bring its
    // link back.
    const removing = all.some((j) => j.videoId === job.videoId && j.type === 'delete-remote' && j.state !== 'done' && sameServer(j, job));
    if (job.type === 'send-final') return open('tidy') || open('render') || open('create-remote') || open('finish-live');
    if (job.type === 'transcribe' || job.type === 'stitch' || job.type === 'publish') return open('create-remote');
    // A cancelled send deletes its server copy first, or it would delete the new one.
    if (job.type === 'create-remote') return removing;
    return false;
  }

  /**
   * @param {Job} job
   * @param {number} t
   */
  function runnable(job, t) {
    if (job.state === 'pending') return job.runAfter <= t;
    // A transcript job that hit the daily budget waits for its retry time on its own.
    return job.state === 'waiting' && job.error?.code === ERR.E_AI_LIMIT && job.runAfter <= t;
  }

  /** @param {Job} job */
  async function save(job) {
    await deps.store.putJob(job);
    deps.onChange?.(job);
  }

  /**
   * @param {Job} job
   * @param {unknown} error
   * @returns {Job}
   */
  function outcome(job, error) {
    const attempts = job.attempts + 1;
    if (error instanceof NoServerError) {
      return { ...job, state: 'waiting', attempts, error: { code: ERR.E_SERVER_UNREACHABLE, message: error.message } };
    }
    if (error instanceof ShuttleError) {
      const info = { code: error.code, message: error.message };
      if (error.code === ERR.E_AI_LIMIT) {
        const retryAt = Number(/** @type {any} */ (error).retryAt) || now() + 3_600_000;
        return { ...job, state: 'waiting', attempts, runAfter: retryAt, error: info };
      }
      if (WAIT_CODES.has(error.code)) return { ...job, state: 'waiting', attempts, error: info };
      if (error.code === ERR.E_SERVER_REJECTED || error.code === ERR.E_PREPARE_FAILED) {
        return { ...job, state: 'failed', attempts, error: info };
      }
      if (error.code === ERR.E_SERVER_RATE_LIMITED) {
        const retryAt = Number(/** @type {any} */ (error).retryAt) || 0;
        return { ...job, state: 'pending', attempts, runAfter: Math.max(retryAt, now() + retryDelay(job.attempts, random())), error: info };
      }
      return { ...job, state: 'pending', attempts, runAfter: now() + retryDelay(job.attempts, random()), error: info };
    }
    return {
      ...job,
      state: 'pending',
      attempts,
      runAfter: now() + retryDelay(job.attempts, random()),
      error: { code: ERR.E_INTERNAL, message: 'Something went wrong. Try again.' },
    };
  }

  /** @param {Job[]} all */
  function report(all) {
    const open = all.some((j) => j.state === 'pending' || j.state === 'running' || j.state === 'waiting');
    const event = open ? 'jobs-pending' : 'jobs-done';
    if (event !== lastLifecycle) {
      lastLifecycle = event;
      deps.onLifecycle?.(event);
    }
  }

  async function drainOnce() {
    for (;;) {
      const all = await deps.store.listJobs();
      const t = now();
      const ready = all
        .filter((j) => runnable(j, t) && !blocked(j, all))
        .sort((a, b) => priorityOf(a) - priorityOf(b) || a.runAfter - b.runAfter);
      const job = ready[0];
      if (!job) {
        report(all);
        const later = all
          .filter((j) => j.state === 'pending' || (j.state === 'waiting' && j.error?.code === ERR.E_AI_LIMIT))
          .map((j) => j.runAfter)
          .filter((at) => at > t);
        if (later.length > 0) schedule(Math.min(...later) - t);
        return;
      }
      const handler = deps.handlers[job.type];
      if (!handler) {
        // Another part of the extension does this job (not built here): leave it for later.
        await save({ ...job, state: 'waiting', error: { code: ERR.E_INTERNAL, message: 'Not available yet.' } });
        continue;
      }
      const version = job.version;
      /** @type {Job} */
      const running = { ...job, state: 'running' };
      await save(running);
      report([running]);
      /** @type {Job} */
      let finished;
      try {
        await handler(running);
        finished = { ...running, state: 'done', attempts: running.attempts + 1, error: null };
      } catch (error) {
        finished = outcome(running, error);
      }
      // Queued again while it ran: run the newest version too.
      const latest = (await deps.store.listJobs(job.videoId)).find((j) => j.id === job.id);
      if (latest && latest.version !== version && finished.state === 'done') {
        finished = { ...latest, state: 'pending', runAfter: now(), error: null };
      } else if (!latest) {
        continue; // Deleted while it ran (the video was deleted).
      }
      await save(finished);
    }
  }

  /** @param {number} ms */
  function schedule(ms) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, Math.max(0, Math.min(ms, 2_147_000_000)));
  }

  /** @returns {Promise<void>} Runs jobs until none is ready. */
  function drain() {
    if (draining) {
      again = true;
      return draining;
    }
    draining = (async () => {
      try {
        do {
          again = false;
          await drainOnce();
        } while (again);
      } finally {
        draining = null;
      }
    })();
    return draining;
  }

  return {
    /**
     * Adds a job (or bumps the open one with the same id) and starts the queue.
     * @param {string} videoId
     * @param {JobType} type
     * @param {number} [n] Segment number for `transcribe`.
     * @param {{ first?: boolean, origin?: string }} [o] `origin`: see `Job`. `first`: run it before the transcript parts (the steps of
     *   a capture make its link work; the transcript follows).
     * @returns {Promise<Job>}
     */
    async queue(videoId, type, n, { first = false, origin } = {}) {
      const id = jobId(videoId, type, n, origin);
      const job = await deps.store.queueJob({
        id,
        videoId,
        type,
        state: 'pending',
        attempts: 0,
        runAfter: now(),
        version: 0,
        error: null,
        ...(first ? { first } : {}),
        ...(origin ? { origin } : {}),
      });
      void drain();
      return job;
    },

    /**
     * Moves waiting jobs back to pending (after setup, or when the user asks) and runs the queue.
     * @param {string|null} videoId Null for every video.
     * @returns {Promise<void>}
     */
    async kick(videoId) {
      const all = await deps.store.listJobs(videoId ?? undefined);
      for (const job of all) {
        if (job.state === 'waiting' && job.error?.code !== ERR.E_AI_LIMIT) {
          await save({ ...job, state: 'pending', runAfter: now() });
        }
      }
      await drain();
    },

    /**
     * Runs this video's stuck jobs now ("Send link", "Try again"): waiting ones and ones backing
     * off after a failed try. The daily transcript limit still waits for its time.
     * @param {string} videoId
     * @returns {Promise<void>} Resolves once they are re-armed, not when they finish.
     */
    async wake(videoId) {
      for (const job of await deps.store.listJobs(videoId)) {
        const stuck = job.state === 'waiting' || (job.state === 'pending' && job.error !== null);
        if (stuck && job.error?.code !== ERR.E_AI_LIMIT) await save({ ...job, state: 'pending', runAfter: now() });
      }
      // Not awaited: the caller answers at once, and the pages follow the progress.
      void drain();
    },

    /**
     * Runs a failed job again (review "Try again").
     * @param {string} videoId
     * @param {JobType} type
     * @returns {Promise<void>}
     */
    async retry(videoId, type) {
      const all = await deps.store.listJobs(videoId);
      for (const job of all) {
        if (job.type === type && (job.state === 'failed' || job.state === 'waiting')) {
          await save({ ...job, state: 'pending', runAfter: now(), attempts: 0, error: null });
        }
      }
      await drain();
    },

    /**
     * Resets jobs left `running` by a crash, then runs the queue. A removal that waits (a refused key,
     * no server) is tried again each time: its link still works, and no page may be left to ask.
     * @returns {Promise<void>}
     */
    async start() {
      if (!started) {
        started = true;
        for (const job of await deps.store.listJobs()) {
          if (job.state === 'running' || (job.type === 'delete-remote' && job.state === 'waiting')) await save({ ...job, state: 'pending' });
        }
      }
      await drain();
    },

    drain,

    /** Cancels the timer of the next delayed run (the queue runs again on the next call). */
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },

    /** @returns {Promise<number>} Jobs not done or failed. */
    async openCount() {
      return (await deps.store.listJobs()).filter((j) => j.state !== 'done' && j.state !== 'failed').length;
    },
  };
}

/** @typedef {ReturnType<typeof createJobQueue>} JobQueue */
