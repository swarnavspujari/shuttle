// @ts-check
/**
 * The recording state machine (section 3) and owner of the live state. Only this module decides
 * the state; it sends the full `RecState` to the service worker after every change and every 10 s
 * while recording (single writer rule, 3.2).
 *
 * Chunks are written to `original.*` as they arrive (1 s each, flushed), so a crash keeps
 * everything up to the last second. With a server, parts are sent while recording
 * (live-upload.js); after Stop the `finish-live` job sends the rest and completes the upload.
 */

import {
  CHUNK_MS,
  DISK_STOP_BYTES,
  LAST_MINUTES_WARN_MS,
  MAX_DURATION_MS,
  PART_SIZE,
} from '../shared/constants.js';
import { ERR, MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { autoTitle } from '../shared/lib.js';
import { activeAtMs } from '../shared/state.js';
import * as db from '../store/db.js';
import * as opfs from '../store/opfs.js';
import { containerOf, extensionOf } from '../lib/containers.js';
import { acquire, acquireNarration, createRecorder, pickMimeType } from './media.js';
import { createLiveUpload, stopState } from './live-upload.js';
import { createSegmenter } from './segments.js';
import { getApi } from './server.js';

/** @typedef {import('../shared/types.js').RecState} RecState */
/** @typedef {import('../shared/types.js').RecOptions} RecOptions */
/** @typedef {import('../shared/types.js').RecExtras} RecExtras */
/** @typedef {import('../shared/types.js').StopReason} StopReason */
/** @typedef {import('../shared/types.js').Command} Command */
/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('./media.js').Media} Media */
/** @typedef {import('./media.js').Narration} Narration */
/** @typedef {import('./media.js').Layout} Layout */
/** @typedef {import('./live-upload.js').LiveUpload} LiveUpload */
/** @typedef {import('./segments.js').Segmenter} Segmenter */
/** @typedef {import('./server.js').Api} Api */
/**
 * Where the session queues follow-up work. In the offscreen document it is the job queue; in the
 * control window (screen mode) it writes the job to IndexedDB and asks the offscreen document to
 * run it (the window closes after Stop).
 * @typedef {{ queue: (videoId: string, type: import('../shared/types.js').JobType, n?: number, o?: { first?: boolean, origin?: string }) => Promise<unknown> }} JobSink
 */

/**
 * Values the end-to-end build may change (e2e/build-extension.mjs adds the hook that does it).
 * Production code never writes them.
 * @type {{ limitMs: number|null, freeBytes: number|null }}
 */
export const overrides = { limitMs: null, freeBytes: null };

const STATE_REFRESH_MS = 10_000;
const DISK_CHECK_MS = 30_000;
const TICK_MS = 250;
/** How long Stop waits for the service worker (it waits at most 2 s for the steps it still has). */
const LATE_STEPS_MS = 2500;
const SILENT_DB = -50;

/**
 * @typedef {Object} Live
 * @property {RecState} rec
 * @property {RecOptions} options
 * @property {string|null} streamId
 * @property {Media|null} media
 * @property {Narration|null} narration Steps-only capture with the microphone on: heard for the transcript, never recorded.
 * @property {MediaRecorder|null} recorder
 * @property {{ at: number, activeMs: number }[]} runs When this take started and went on after each pause (`activeAtMs`).
 * @property {number} take Bumped on every start over: chunks of an older take are dropped.
 * @property {Promise<void>} appending
 * @property {number} size Bytes in original.*.
 * @property {string} mimeType
 * @property {Api|null} api
 * @property {Promise<void>} remote Settles when the server video exists (or creating it failed).
 * @property {LiveUpload|null} upload
 * @property {Segmenter|null} segmenter
 * @property {AudioWorkletNode|null} tap
 * @property {Layout} layout
 * @property {number} micPeakDb
 * @property {ReturnType<typeof setInterval>[]} timers
 * @property {boolean} micLost The narration microphone went away (unplugged) before Stop.
 * @property {boolean} warned
 * @property {boolean} ending
 * @property {Promise<unknown>} stopping Settles when a Stop that began is over.
 * @property {Promise<void>|null} discarding Set when the recording is being deleted: Stop then ends early.
 * @property {boolean} takesLateSteps Stopping: steps made before Stop are still taken in.
 * @property {boolean} hideEmails Step capture: hide email addresses (from the settings).
 * @property {string[]} words Step capture: words that mark private fields.
 * @property {{ expiresAt: string|null, allowDownload: boolean }} link Link settings at create.
 */

/** @type {Live|null} */
let live = null;
/** @type {JobSink|null} */
let jobs = null;
/** @type {() => void} */
let onIdleChange = () => undefined;

/**
 * Wires the job queue (jobs need the session to know whether a recording is live).
 * @param {{ jobs: JobSink, onIdleChange: () => void }} o
 */
export function configure(o) {
  jobs = o.jobs;
  onIdleChange = o.onIdleChange;
}

/** @returns {boolean} True while a session exists (any state). */
export function isLive() {
  return live !== null;
}

/**
 * @param {unknown} sessionId
 * @returns {boolean} True when this document hosts that session (else another host answers).
 */
export function owns(sessionId) {
  return live !== null && live.rec.sessionId === sessionId;
}

/**
 * What a new step needs to know about the session (contracts 5.4): only while recording, and for a
 * step made before Stop until Stop has waited for it.
 * @param {string} sessionId
 * @param {number} atMs When the step was made (epoch ms).
 * @returns {{ videoId: string, activeMs: number, activeAt: (epochMs: number) => number, hideEmails: boolean, words: string[] }|null}
 */
export function stepContext(sessionId, atMs) {
  if (!live || live.rec.sessionId !== sessionId || !live.rec.captureSteps || live.discarding) return null;
  if (live.rec.state !== 'recording' && !(live.takesLateSteps && atMs <= live.rec.clockAt)) return null;
  const { runs } = live;
  return { videoId: live.rec.videoId, activeMs: elapsed(live, Date.now()), activeAt: (at) => activeAtMs(runs, at), hideEmails: live.hideEmails, words: live.words };
}

/** Steps that were taken in and are still being written. @type {Promise<unknown>} */
let storing = Promise.resolve();

/**
 * Stop waits for the steps handed over here before it sends the capture.
 * @template T
 * @param {Promise<T>} step
 * @returns {Promise<T>}
 */
export function trackStep(step) {
  storing = Promise.allSettled([storing, step]);
  return step;
}

/**
 * @param {string} sessionId
 * @param {number} count Steps stored for the session.
 */
export function setStepCount(sessionId, count) {
  if (!live || live.rec.sessionId !== sessionId || live.rec.stepCount === count) return;
  live.rec.stepCount = count;
  void publish();
}

/** @returns {string|null} */
export function liveVideoId() {
  return live?.rec.videoId ?? null;
}

/** @returns {number} Bytes written to `original.*` of the live session (0 when idle). */
export function liveBytes() {
  return live?.size ?? 0;
}

/** @returns {RecState|null} A copy of the live state. */
export function currentState() {
  return live ? { ...live.rec } : null;
}

/** @param {Live} l @param {number} t @returns {number} Active ms at time t. */
function elapsed(l, t) {
  return l.rec.activeMs + (l.rec.state === 'recording' ? t - l.rec.clockAt : 0);
}

/** Sends the state to the service worker. Never throws (the SW may be waking up). */
async function publish() {
  const state = live ? { ...live.rec } : null;
  try {
    await send(TARGET.SW, MSG.REC_STATE, { state });
  } catch {
    // The next change or the 10 s refresh sends it again.
  }
}

/** @param {Live} l */
function clearTimers(l) {
  for (const timer of l.timers) clearInterval(timer);
  l.timers = [];
}

/**
 * @param {string} sessionId
 * @returns {Live}
 */
function requireSession(sessionId) {
  if (!live || live.rec.sessionId !== sessionId) {
    throw new ShuttleError(ERR.E_NOT_RECORDING, 'There is no recording to control.');
  }
  return live;
}

// --- start ------------------------------------------------------------------------------------

/**
 * `off/rec-begin`: opens the streams and moves to countdown (or straight to recording).
 * @param {{ sessionId: string, videoId: string, options: RecOptions, streamId: string|null,
 *   tabId: number|null, windowId: number|null, extras: RecExtras, pageTitle?: string|null,
 *   tabSize?: { width: number, height: number }|null }} msg
 *   `pageTitle`: the recorded tab's title (the video's first title).
 *   `tabSize`: tab videos, the tab's size in device pixels (the video is never bigger).
 * @returns {Promise<Record<string, never>>}
 */
export async function begin(msg) {
  if (live) throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'A recording is already running.');
  const { options } = msg;
  const now = Date.now();
  /** @type {Live} */
  const l = {
    rec: {
      sessionId: msg.sessionId,
      videoId: msg.videoId,
      kind: options.kind,
      source: options.kind === 'steps' ? null : options.source,
      state: 'starting',
      tabId: msg.tabId,
      windowId: msg.windowId,
      startedAt: 0,
      activeMs: 0,
      clockAt: now,
      limitMs: overrides.limitMs ?? MAX_DURATION_MS,
      micOn: options.kind === 'video' && options.mic,
      micMuted: false,
      cameraOn: options.kind === 'video' && options.camera,
      cameraHidden: false,
      captureSteps: options.captureSteps,
      stepCount: 0,
      server: 'none',
      link: null,
      stopReason: null,
      warning: null,
    },
    options,
    streamId: msg.streamId,
    media: null,
    narration: null,
    recorder: null,
    take: 0,
    runs: [],
    appending: Promise.resolve(),
    size: 0,
    mimeType: pickMimeType(),
    api: null,
    remote: Promise.resolve(),
    upload: null,
    segmenter: null,
    tap: null,
    layout: { corner: 'bottom-left', size: 'M', hidden: false },
    micPeakDb: -Infinity,
    micLost: false,
    timers: [],
    warned: false,
    ending: false,
    stopping: Promise.resolve(),
    discarding: null,
    takesLateSteps: false,
    hideEmails: msg.extras.hideEmails,
    words: msg.extras.words,
    link: { expiresAt: msg.extras.expiresAt, allowDownload: msg.extras.allowDownload },
  };
  live = l;
  onIdleChange();
  await publish();

  if (options.kind === 'video') {
    try {
      const media = await acquire({
        options,
        streamId: msg.streamId,
        tabSize: msg.tabSize ?? null,
        layout: l.layout,
        onCameraLost: () => {
          if (live !== l) return;
          l.rec.cameraOn = false;
          void publish();
        },
      });
      // Cancelled or discarded while the streams opened: nothing is kept, so close them again.
      if (live !== l) {
        media.release();
        return {};
      }
      l.media = media;
    } catch (error) {
      live = null;
      onIdleChange();
      await publish();
      throw error;
    }
    l.rec.micOn = l.media.micOn;
    // Tab mode: the bubble is a frame in the page, so the camera state is the option.
    if (options.source !== 'tab') l.rec.cameraOn = l.media.cameraOn;
    l.media.sourceTrack.addEventListener('ended', () => {
      if (live !== l) return;
      const reason = options.source === 'tab' ? 'tab-closed' : options.source === 'screen' ? 'source-ended' : 'stopped';
      void stop(l, reason).catch(() => undefined);
    });
    await opfs.createOriginal(l.rec.videoId, extensionOf(l.mimeType));
  }

  if (options.kind === 'steps' && options.mic) {
    // Narration is for the transcript, which the server makes: without one the mic stays closed.
    if (await serverOf(l)) {
      const narration = await acquireNarration(options.micDeviceId);
      // Cancelled or discarded while the mic opened: close it again, keep nothing.
      if (live !== l) {
        narration?.release();
        return {};
      }
      l.narration = narration;
      narration?.onEnded(() => {
        if (live === l && l.narration === narration) void endNarration(l);
      });
    }
    if (live !== l) return {};
    l.rec.micOn = l.narration !== null;
  }

  const existing = await db.listVideos().then((list) => list.map((v) => v.title), () => []);
  const withServer = (await serverOf(l)) !== null;
  await db.putVideo({
    ...newVideoRecord(l, now, { pageTitle: msg.pageTitle ?? null, existing }),
    withServer,
    ...(options.keepHere ? { keepHere: true } : {}),
  });
  l.remote = startRemote(l);
  await setupSegments(l);
  if (l.narration && !l.segmenter) {
    // The transcript tap could not be set up: no segments, so no reason to keep listening.
    l.narration.release();
    l.narration = null;
    l.rec.micOn = false;
  }

  if (options.kind === 'video' && options.countdown) {
    l.rec.state = 'countdown';
    await publish();
  } else {
    await startTake(l);
  }
  return {};
}

/**
 * The server this recording goes to: none when there is none, or when the owner keeps this one on
 * this computer. Everything the session sends starts from here.
 * @param {Live} l
 * @returns {Promise<Api|null>}
 */
async function serverOf(l) {
  return l.options.keepHere ? null : getApi().catch(() => null);
}

/**
 * @param {Live} l
 * @param {number} now
 * @param {{ pageTitle: string|null, existing: string[] }} names The recorded tab's title and the
 *   other videos' titles (a short date is added only to tell two apart).
 * @returns {VideoRecord}
 */
function newVideoRecord(l, now, names) {
  const size = l.media?.size() ?? { width: 0, height: 0 };
  return {
    id: l.rec.videoId,
    kind: l.rec.kind,
    source: l.rec.source,
    title: autoTitle({
      source: l.rec.source,
      kind: l.rec.kind,
      pageTitle: names.pageTitle,
      dateText: new Date(now).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      timeText: new Date(now).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
      existing: names.existing,
      redaction: { hideEmails: l.hideEmails, words: l.words },
    }),
    titleEdited: false,
    createdAt: now,
    state: 'recording',
    stopReason: null,
    warnings: [],
    mimeType: l.rec.kind === 'video' ? containerOf(l.mimeType) : null,
    durationMs: 0,
    width: size.width,
    height: size.height,
    bytes: 0,
    edits: { trimStartMs: 0, trimEndMs: null, cuts: [] },
    editsVersion: 0,
    finalEditsVersion: -1,
    viewport: null,
    remote: null,
    transcript: { wanted: false, done: 0, total: 0, state: 'none' },
    patternVersion: 0,
    sentPatternVersion: 0,
  };
}

/**
 * Creates the server video and the live upload (section 9.1). Runs in the background: the
 * countdown does not wait for the server.
 * @param {Live} l
 * @returns {Promise<void>}
 */
async function startRemote(l) {
  const api = await serverOf(l);
  if (!api || live !== l) return;
  l.api = api;
  l.rec.server = 'connecting';
  void publish();
  const mimeType = containerOf(l.mimeType);
  try {
    const reply = await api.createVideo({
      id: l.rec.videoId,
      title: (await db.getVideo(l.rec.videoId))?.title ?? 'Recording',
      kind: l.rec.kind,
      media: l.rec.kind === 'video' ? { mimeType } : null,
      link: { password: null, expiresAt: l.link.expiresAt, allowDownload: l.link.allowDownload },
    });
    if (live !== l) {
      // Discarded while the server answered: the discard path deletes it.
      return;
    }
    const video = reply.video;
    const upload = reply.upload;
    l.rec.link = typeof video['link'] === 'string' && video['link'] !== '' ? video['link'] : null;
    await db.updateVideo(l.rec.videoId, (rec) => ({
      ...rec,
      remote: {
        origin: l.rec.link ? new URL(l.rec.link).origin : '',
        slug: String(video['slug'] ?? ''),
        link: l.rec.link ?? '',
        liveUploadId: upload?.uploadId ?? null,
        finalUploadId: null,
        sentEditsVersion: -1,
        hasPassword: false,
        expiresAt: l.link.expiresAt,
        allowDownload: l.link.allowDownload,
        revoked: false,
        viewCount: 0,
        partSize: upload?.partSize ?? PART_SIZE,
        triedSteps: 0,
      },
    }));
    if (upload) startUpload(l, api, upload.uploadId, upload.partSize);
    l.rec.server = 'sending';
  } catch (error) {
    l.rec.server = stopState(error) ?? 'offline';
  }
  void publish();
}

/**
 * @param {Live} l
 * @param {Api} api
 * @param {string} uploadId
 * @param {number} partSize
 */
function startUpload(l, api, uploadId, partSize) {
  const videoId = l.rec.videoId;
  l.upload = createLiveUpload({
    api,
    videoId,
    uploadId,
    partSize,
    readRange: (start, end) => opfs.readSlice(videoId, 'original', start, end),
    putPart: db.putPart,
    listParts: () => db.listParts(videoId, uploadId),
    deleteParts: () => db.deleteParts(videoId, uploadId),
    onServer: (state) => {
      if (live !== l || l.rec.server === state) return;
      l.rec.server = state;
      void publish();
    },
  });
  if (l.size > 0) void l.upload.onSize(l.size);
}

/**
 * Transcript segments: only with audio and a server (section 4.2).
 * @param {Live} l
 */
async function setupSegments(l) {
  const ctx = l.media ? l.media.audioContext : (l.narration?.audioContext ?? null);
  const mixBus = l.media ? l.media.mixBus : (l.narration?.mixBus ?? null);
  if (!ctx || !mixBus) return;
  if (!(await serverOf(l))) return;
  try {
    await ctx.audioWorklet.addModule(new URL('./pcm-tap.worklet.js', import.meta.url));
  } catch {
    return;
  }
  const videoId = l.rec.videoId;
  const segmenter = createSegmenter({
    sampleRate: ctx.sampleRate,
    sink: {
      async write(n, wav, startMs, durationMs) {
        await opfs.writeFile(videoId, `audio/${n}.wav`, new Blob([/** @type {BlobPart} */ (wav)], { type: 'audio/wav' }));
        await db.putSegment({ videoId, n, startMs, durationMs, state: 'pending', result: null });
        await db.updateVideo(videoId, (rec) => ({
          ...rec,
          transcript: { ...rec.transcript, wanted: true, total: Math.max(rec.transcript.total, n + 1), state: 'running' },
        }));
        await jobs?.queue(videoId, 'transcribe', n);
      },
    },
  });
  const tap = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  tap.port.onmessage = (event) => {
    if (event.data instanceof Float32Array && live === l) segmenter.push(event.data);
  };
  mixBus.connect(tap);
  // The tap writes silence; connecting it keeps the graph pulling it.
  tap.connect(ctx.destination);
  l.segmenter = segmenter;
  l.tap = tap;
}

/**
 * The narration mic ended (unplugged): what was heard is kept as segments, the capture goes on
 * without narration, and the review page says so (`mic-lost`).
 * @param {Live} l
 */
async function endNarration(l) {
  const narration = l.narration;
  if (!narration) return;
  l.micLost = true;
  setTap(l, false);
  if (l.segmenter) {
    await flushTap(l);
    await l.segmenter.close();
  }
  if (live !== l || l.narration !== narration) return;
  l.narration = null;
  l.tap = null;
  narration.release();
  l.rec.micOn = false;
  void publish();
}

/** @param {Live} l @param {boolean} on */
function setTap(l, on) {
  l.tap?.port.postMessage({ on });
}

/**
 * Waits until the tap has handed over everything it buffered.
 * @param {Live} l
 * @returns {Promise<void>}
 */
function flushTap(l) {
  const tap = l.tap;
  if (!tap) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 500);
    const previous = tap.port.onmessage;
    tap.port.onmessage = (event) => {
      if (event.data && /** @type {any} */ (event.data).flushed) {
        clearTimeout(timer);
        tap.port.onmessage = previous;
        resolve();
        return;
      }
      previous?.call(tap.port, event);
    };
    tap.port.postMessage({ on: false, flush: true });
  });
}

// --- recording --------------------------------------------------------------------------------

/**
 * Starts a MediaRecorder (first take or after start over) and the active clock.
 * @param {Live} l
 */
async function startTake(l) {
  const now = Date.now();
  l.take += 1;
  const take = l.take;
  if (l.media) {
    const recorder = createRecorder(l.media, l.options.quality, l.mimeType);
    recorder.ondataavailable = (event) => {
      if (l.take !== take || event.data.size === 0) return;
      const chunk = event.data;
      l.appending = l.appending.then(async () => {
        if (l.take !== take) return;
        try {
          l.size = await opfs.appendOriginal(l.rec.videoId, chunk);
        } catch {
          if (live === l && !l.ending) void stop(l, 'disk-low').catch(() => undefined);
          return;
        }
        void l.upload?.onSize(l.size);
        // Kept per chunk: if the host goes away (control window closed, crash) the record still
        // says how long and how big the recording is.
        const activeMs = elapsed(l, Date.now());
        await db.updateVideo(l.rec.videoId, (rec) => ({ ...rec, durationMs: activeMs, bytes: l.size })).catch(() => null);
      });
    };
    recorder.start(CHUNK_MS);
    l.recorder = recorder;
    setTap(l, true);
    // The first frame at once, so the picture starts with the sound.
    await l.media.compositor.kick();
  } else {
    // Steps only: no file, just the transcript of the narration.
    setTap(l, true);
  }
  if (l.rec.startedAt === 0) l.rec.startedAt = now;
  l.rec.clockAt = now;
  l.runs = [{ at: now, activeMs: l.rec.activeMs }];
  l.rec.state = 'recording';
  startTimers(l);
  await publish();
}

/** @param {Live} l */
function startTimers(l) {
  clearTimers(l);
  l.timers.push(
    setInterval(() => {
      if (live !== l || l.rec.state !== 'recording') return;
      const now = Date.now();
      l.rec.activeMs = elapsed(l, now);
      l.rec.clockAt = now;
      void publish();
      void db.updateVideo(l.rec.videoId, (rec) => ({ ...rec, durationMs: l.rec.activeMs, bytes: l.size }));
    }, STATE_REFRESH_MS),
  );
  l.timers.push(setInterval(() => tick(l), TICK_MS));
  l.timers.push(setInterval(() => void checkDisk(l), DISK_CHECK_MS));
}

/** Limit, last-minutes warning, mic level. @param {Live} l */
function tick(l) {
  if (live !== l || l.rec.state !== 'recording' || l.ending) return;
  const active = elapsed(l, Date.now());
  if (active >= l.rec.limitMs) {
    void stop(l, 'limit').catch(() => undefined);
    return;
  }
  if (!l.warned && active >= l.rec.limitMs - LAST_MINUTES_WARN_MS) {
    l.warned = true;
    l.rec.warning = 'last-5-min';
    void publish();
  }
  const audio = l.media ?? l.narration;
  if (audio && l.rec.micOn && !l.rec.micMuted) {
    l.micPeakDb = Math.max(l.micPeakDb, audio.micLevelDb());
  }
}

/** @param {Live} l @returns {Promise<void>} */
async function checkDisk(l) {
  if (live !== l || l.ending || (l.rec.state !== 'recording' && l.rec.state !== 'paused')) return;
  let free = overrides.freeBytes;
  if (free === null) {
    const estimate = await navigator.storage.estimate();
    free = (estimate.quota ?? Infinity) - (estimate.usage ?? 0);
  }
  if (free < DISK_STOP_BYTES) await stop(l, 'disk-low');
}

/** Runs the disk check at once (used by the end-to-end hook). @returns {Promise<void>} */
export async function checkDiskNow() {
  if (live) await checkDisk(live);
}

/**
 * Stops the current MediaRecorder and waits for its last chunk to be written.
 * @param {Live} l
 * @param {boolean} keep False to drop what it still delivers (start over, delete).
 * @returns {Promise<void>}
 */
async function endTake(l, keep) {
  const recorder = l.recorder;
  l.recorder = null;
  if (!keep) l.take += 1;
  if (recorder && recorder.state !== 'inactive') {
    // A last frame now, so the picture lasts as long as the sound.
    if (keep && recorder.state === 'recording') await l.media?.compositor.kick();
    await new Promise((resolve) => {
      recorder.addEventListener('stop', resolve, { once: true });
      recorder.stop();
    });
  }
  await l.appending;
}

/** @param {Live} l */
function stopClock(l) {
  const now = Date.now();
  l.rec.activeMs = elapsed(l, now);
  l.rec.clockAt = now;
}

/**
 * Stop (and every automatic stop reason).
 * @param {Live} l
 * @param {StopReason} reason
 * @returns {Promise<RecState>}
 */
async function stop(l, reason) {
  if (l.ending) return { ...l.rec };
  if (l.rec.state === 'countdown' || l.rec.state === 'starting') {
    await discard(l);
    return { ...l.rec, state: 'stopped', stopReason: reason };
  }
  const done = keep(l, reason);
  l.stopping = done;
  return done;
}

/**
 * The work of Stop: keeps the video, finishes the upload in a job, queues the tidy pass and reports
 * `stopped`. When the recording is deleted meanwhile it ends early; `discard` waits for that and
 * then removes everything, jobs too.
 * @param {Live} l
 * @param {StopReason} reason
 * @returns {Promise<RecState>}
 */
async function keep(l, reason) {
  l.ending = true;
  // Stopped while paused: a step that arrives now was made during the pause.
  l.takesLateSteps = l.rec.captureSteps && l.rec.state === 'recording';
  clearTimers(l);
  stopClock(l);
  l.rec.state = 'stopping';
  l.rec.stopReason = reason;
  l.rec.warning = null;
  setTap(l, false);
  // The media ends now; meanwhile the steps made before Stop come in (the service worker answers
  // once it handed them over).
  const taken = endTake(l, true);
  taken.catch(() => undefined); // Thrown below.
  await Promise.race([publish(), new Promise((resolve) => setTimeout(resolve, LATE_STEPS_MS))]);

  // Steps make the link work: they go at once, ahead of the narration, whose transcript follows
  // when it is done (it can wait a day for the free transcript minutes).
  await storing;
  l.takesLateSteps = false;
  if (l.discarding) return { ...l.rec };
  const stepsQueued = l.rec.kind === 'steps' && l.rec.link !== null;
  if (stepsQueued) await jobs?.queue(l.rec.videoId, 'publish', undefined, { first: true });

  await taken;
  if (l.segmenter) {
    await flushTap(l);
    await l.segmenter.close();
    await l.segmenter.idle();
  }
  if (l.discarding) return { ...l.rec };
  l.media?.release();
  l.narration?.release();
  const videoId = l.rec.videoId;
  await opfs.closeWriter(videoId).catch(() => undefined);
  const size = l.media?.size() ?? { width: 0, height: 0 };
  const silent = l.rec.micOn && l.micPeakDb < SILENT_DB;
  // Nothing reached the disk (a very short recording of a still, silent tab can give no bytes):
  // never `ready`. The review page says nothing was recorded and offers Delete.
  const empty = l.rec.kind === 'video' && l.size === 0;
  await db.updateVideo(videoId, (rec) => ({
    ...rec,
    state: empty ? 'failed' : 'ready',
    stopReason: reason,
    durationMs: l.rec.activeMs,
    bytes: l.size,
    width: size.width || rec.width,
    height: size.height || rec.height,
    warnings: [...new Set([...rec.warnings, ...(silent ? ['mic-silent'] : []), ...(l.micLost ? ['mic-lost'] : [])])],
  }));

  await l.remote;
  if (l.discarding) return { ...l.rec };
  if (empty) {
    // No file to send: the server video stays without one until the video is deleted.
    await l.upload?.abort().catch(() => undefined);
  } else if (l.upload) {
    await l.upload.detach();
    await jobs?.queue(videoId, 'finish-live');
  } else if (l.api && l.rec.kind === 'video') {
    // The server could not be reached at start: create it and send the file later.
    await jobs?.queue(videoId, 'create-remote');
  } else if (l.rec.kind === 'steps' && l.api && !l.rec.link && (l.rec.stepCount > 0 || (l.segmenter?.count ?? 0) > 0)) {
    // Steps recorded while the server could not be reached: send them, and the transcript parts,
    // when it can be.
    await jobs?.queue(videoId, 'create-remote');
  } else if (l.rec.kind === 'steps' && l.rec.link && !stepsQueued) {
    // The server answered only after Stop.
    await jobs?.queue(videoId, 'publish', undefined, { first: true });
  }
  // The last transcript part can finish before the state above says "ready" (stopped while
  // paused: the part closed at the pause): its job then does not queue the transcript. It waits
  // for any part still open.
  if (!empty && l.rec.link && (l.segmenter?.count ?? 0) > 0) await jobs?.queue(videoId, 'stitch');
  if (l.rec.kind === 'video' && !empty) await jobs?.queue(videoId, 'tidy');

  if (l.discarding) return { ...l.rec };
  l.rec.state = 'stopped';
  const final = { ...l.rec };
  await publish();
  live = null;
  onIdleChange();
  return final;
}

/**
 * Delete recording / cancel countdown: nothing is kept, here or on the server. Also when a Stop is
 * under way: that ends first, so nothing it queues or stores is left.
 * @param {Live} l
 * @returns {Promise<void>}
 */
function discard(l) {
  l.discarding ??= remove(l);
  return l.discarding;
}

/** @param {Live} l @returns {Promise<void>} */
async function remove(l) {
  l.ending = true;
  clearTimers(l);
  await Promise.allSettled([l.stopping, storing]);
  await endTake(l, false);
  l.segmenter?.reset();
  await l.segmenter?.idle();
  l.media?.release();
  l.narration?.release();
  const videoId = l.rec.videoId;
  await l.remote;
  const api = l.api;
  const hadRemote = Boolean(l.rec.link);
  if (l.upload) await l.upload.abort().catch(() => undefined);
  await opfs.deleteVideoFiles(videoId).catch(() => undefined);
  await db.deleteVideoRecords(videoId);
  if (api && hadRemote) {
    try {
      await api.deleteVideo(videoId);
    } catch {
      await jobs?.queue(videoId, 'delete-remote', undefined, { origin: api.origin });
    }
  }
  live = null;
  onIdleChange();
  await publish();
}

/**
 * Start over: drops the take (file, parts, audio segments), keeps the server video and link,
 * and runs the countdown again.
 * @param {Live} l
 * @returns {Promise<void>}
 */
async function restart(l) {
  clearTimers(l);
  await endTake(l, false);
  setTap(l, false);
  const videoId = l.rec.videoId;
  if (l.segmenter) {
    await flushTap(l);
    const count = l.segmenter.count;
    l.segmenter.reset();
    await l.segmenter.idle();
    for (let n = 0; n < count; n += 1) {
      await opfs.deleteFile(videoId, `audio/${n}.wav`).catch(() => undefined);
      await db.deleteJob(`${videoId}:transcribe:${n}`);
    }
    await db.deleteSegments(videoId);
    await db.updateVideo(videoId, (rec) => ({ ...rec, transcript: { wanted: false, done: 0, total: 0, state: 'none' } }));
  }
  await l.remote;
  if (l.upload && l.api) {
    const api = l.api;
    await l.upload.abort().catch(() => undefined);
    l.upload = null;
    try {
      const upload = await api.startUpload(videoId, { mimeType: containerOf(l.mimeType), hidePrevious: false });
      await db.updateVideo(videoId, (rec) => ({
        ...rec,
        remote: rec.remote ? { ...rec.remote, liveUploadId: upload.uploadId, partSize: upload.partSize } : null,
      }));
      startUpload(l, api, upload.uploadId, upload.partSize);
    } catch (error) {
      l.rec.server = stopState(error) ?? 'offline';
    }
  }
  if (l.rec.kind === 'video') await opfs.truncateOriginal(videoId);
  l.size = 0;
  l.rec.activeMs = 0;
  l.rec.startedAt = 0;
  l.rec.clockAt = Date.now();
  l.rec.warning = null;
  l.warned = false;
  l.micPeakDb = -Infinity;
  if (l.options.countdown) {
    l.rec.state = 'countdown';
    await publish();
  } else {
    await startTake(l);
  }
}

// --- messages ---------------------------------------------------------------------------------

/** @param {string} sessionId @returns {Promise<Record<string, never>>} */
export async function countdownDone(sessionId) {
  const l = requireSession(sessionId);
  if (l.rec.state !== 'countdown') return {};
  await startTake(l);
  return {};
}

/** @param {string} sessionId @returns {Promise<Record<string, never>>} */
export async function countdownCancel(sessionId) {
  const l = requireSession(sessionId);
  if (l.rec.state === 'countdown' || l.rec.state === 'starting') await discard(l);
  return {};
}

/**
 * `off/command`.
 * @param {string} sessionId
 * @param {Command} command
 * @param {StopReason|null} reason
 * @returns {Promise<{ state: RecState }>}
 */
export async function command(sessionId, command, reason) {
  const l = requireSession(sessionId);
  const media = l.media;
  const audio = l.media ?? l.narration;
  switch (command) {
    case 'pause':
      if (l.rec.state === 'recording') {
        stopClock(l);
        l.recorder?.pause();
        setTap(l, false);
        l.rec.state = 'paused';
        if (l.segmenter) {
          await flushTap(l);
          void l.segmenter.close();
        }
        await publish();
      }
      break;
    case 'resume':
      if (l.rec.state === 'paused') {
        l.rec.clockAt = Date.now();
        l.runs.push({ at: l.rec.clockAt, activeMs: l.rec.activeMs });
        l.recorder?.resume();
        setTap(l, true);
        await media?.compositor.kick();
        l.rec.state = 'recording';
        await publish();
      }
      break;
    case 'stop':
      return { state: await stop(l, reason ?? 'stopped') };
    case 'restart':
      if (l.rec.state === 'recording' || l.rec.state === 'paused') await restart(l);
      break;
    case 'discard': {
      await discard(l);
      return { state: { ...l.rec } };
    }
    case 'mute':
    case 'unmute':
      l.rec.micMuted = command === 'mute';
      audio?.setMicMuted(l.rec.micMuted);
      await publish();
      break;
    case 'camera-hide':
    case 'camera-show':
      l.rec.cameraHidden = command === 'camera-hide';
      l.layout = { ...l.layout, hidden: l.rec.cameraHidden };
      media?.compositor.setLayout(l.layout);
      await publish();
      break;
    default:
      throw new ShuttleError(ERR.E_BAD_MESSAGE, 'This message is not valid.');
  }
  return { state: { ...l.rec } };
}

/**
 * `off/bubble-layout` (screen mode only).
 * @param {{ sessionId: string, corner: Layout['corner'], size: Layout['size'], hidden: boolean }} msg
 * @returns {Record<string, never>}
 */
export function bubbleLayout(msg) {
  const l = requireSession(msg.sessionId);
  if (l.rec.source !== 'screen') throw new ShuttleError(ERR.E_NOT_RECORDING, 'There is no screen recording.');
  l.layout = { corner: msg.corner, size: msg.size, hidden: msg.hidden };
  l.media?.compositor.setLayout(l.layout);
  if (l.rec.cameraHidden !== msg.hidden) {
    l.rec.cameraHidden = msg.hidden;
    void publish();
  }
  return {};
}

/**
 * Crash recovery (`off/recover`): videos left in state `recording` by a closed document are
 * marked `recovered`, their upload is finished and the tidy pass queued. `closedVideoId` is a
 * screen recording whose control window was closed: that is a normal Stop (state `ready`, reason
 * `stopped`), not a crash.
 * @param {string|null} [closedVideoId]
 * @returns {Promise<{ recovered: string[] }>}
 */
export async function recover(closedVideoId = null) {
  /** @type {string[]} */
  const recovered = [];
  for (const rec of await db.listVideos()) {
    if (rec.state !== 'recording' || rec.id === live?.rec.videoId) continue;
    const file = rec.kind === 'video' ? await opfs.getFile(rec.id, 'original') : null;
    const closed = rec.id === closedVideoId;
    // Nothing reached the disk before it ended: nothing to keep (the tidy pass also marks a file
    // it cannot read `failed`).
    const empty = rec.kind === 'video' && (!file || file.size === 0);
    const parts = await db.getSegments(rec.id);
    await db.updateVideo(rec.id, (r) => ({
      ...r,
      state: empty ? 'failed' : closed ? 'ready' : 'recovered',
      stopReason: closed ? 'stopped' : r.stopReason,
      bytes: file?.size ?? r.bytes,
      // Narrated steps: the clock stops at the end of the last part that reached the disk.
      durationMs: rec.kind === 'steps' ? Math.max(r.durationMs, ...parts.map((p) => p.startMs + p.durationMs)) : r.durationMs,
    }));
    recovered.push(rec.id);
    // Only what was meant for a server is sent: one connected since then does not count.
    const sends = !rec.keepHere && (rec.remote !== null || rec.withServer === true);
    // A part that was stored but whose `transcribe` was not queued yet (the document died between
    // the two) would never be transcribed: queue every part that is not done (safe to repeat).
    if (!empty && sends) for (const part of parts) if (part.state !== 'done') await jobs?.queue(rec.id, 'transcribe', part.n);
    if (rec.kind === 'steps' && sends && !rec.remote?.revoked) {
      // The steps are sent; once the parts closed before the crash are all done the transcript is
      // put together.
      if (rec.remote) {
        await jobs?.queue(rec.id, 'publish', undefined, { first: true });
        if (parts.length > 0) await jobs?.queue(rec.id, 'stitch');
      } else if (parts.length > 0 || (await db.getSteps(rec.id)).length > 0) {
        await jobs?.queue(rec.id, 'create-remote');
      }
    }
    if (rec.kind !== 'video' || empty || !file) continue;
    if (rec.remote?.liveUploadId) await jobs?.queue(rec.id, 'finish-live');
    else if (sends) await jobs?.queue(rec.id, 'create-remote');
    await jobs?.queue(rec.id, 'tidy');
  }
  return { recovered };
}

/**
 * Closes everything without saving state (the end-to-end "crash" hook uses this before the
 * document is closed).
 */
export function dropForCrash() {
  if (!live) return;
  clearTimers(live);
  live.media?.release();
  live.narration?.release();
  live = null;
}
