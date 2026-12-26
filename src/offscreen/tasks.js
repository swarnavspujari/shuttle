// @ts-check
/**
 * The work behind each job type (section 9.6), what `off/kick` queues, and the progress the
 * pages show (`sw/progress`).
 */

import { ERR, MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { APP_VERSION, MAX_STEPS, PART_SIZE } from '../shared/constants.js';
import { containerOf, finalContainer, finalFileName } from '../lib/containers.js';
import { editedDuration, finalIsCurrent, hasChanges, hasCuts, keptRanges } from '../lib/edits.js';
import { authorTexts, buildPattern, isBugReport, patternSteps, pictureOf, screenshotName, serializePattern } from '../lib/pattern.js';
import { renderPatternMarkdown } from '../lib/pattern-md.js';
import { renderAiText } from '../lib/ai-text.js';
import { linkReady, removalState } from '../lib/send-state.js';
import { narrationKey, publishPlan, redactionKey } from '../lib/publish-plan.js';
import { titleToSend } from '../lib/names.js';
import { serverLinkOrNull } from '../lib/urls.js';
import { mapTranscript, stitchSegments, toVtt } from '../lib/transcript.js';
import * as db from '../store/db.js';
import { INCOMPLETE_TEXT, localCopyComplete } from '../store/local-copy.js';
import * as opfs from '../store/opfs.js';
import { createLiveUpload } from './live-upload.js';
import { NoServerError } from './jobs.js';
import { makePoster, makeWaveform, readMonoAudio, render, tidy } from './prepare.js';
import { createSegmenter } from './segments.js';
import { getApi } from './server.js';

/** @typedef {import('../shared/types.js').Job} Job */
/** @typedef {import('../shared/types.js').JobType} JobType */
/** @typedef {import('../shared/types.js').JobProgress} JobProgress */
/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').Transcript} Transcript */
/** @typedef {import('./server.js').Api} Api */
/** @typedef {import('./jobs.js').JobQueue} JobQueue */

/** Running render per video: a newer edit aborts it (section 9.4). */
/** @type {Map<string, AbortController>} */
const renders = new Map();

/**
 * A running `create-remote` ("Send link"): what the pages show as "Sending to your server… N%",
 * and what "Cancel" stops.
 * @typedef {Object} Sending
 * @property {number} sentBytes
 * @property {number} totalBytes 0 until the file is being sent.
 * @property {import('./live-upload.js').LiveUpload|null} upload
 * @property {Promise<void>} done Settles when the job's handler returned.
 */
/** @type {Map<string, Sending>} */
const sendings = new Map();
/** Files on their way to the server, so "Remove from server" can stop one. */
/** @type {Map<string, import('./live-upload.js').LiveUpload>} */
const uploads = new Map();
/** Videos whose send was cancelled, or that were removed from the server: a handler that still runs
 * for one stops at its next request. */
/** @type {Set<string>} */
const cancelled = new Set();

/** Thrown inside a job when its send was cancelled; the handler then ends quietly. */
class SendCancelled extends Error {}

/** Jobs that only make sense once the video is on the server: "Cancel" drops them. */
/** @type {Set<JobType>} */
const SEND_JOBS = new Set(['create-remote', 'send-final', 'transcribe', 'stitch', 'publish', 'patch']);
/** Every job that sends something of a video. */
/** @type {Set<JobType>} */
const SERVER_JOBS = new Set([...SEND_JOBS, 'finish-live']);

/** @param {string} videoId */
function checkCancelled(videoId) {
  if (cancelled.has(videoId)) throw new SendCancelled('The send was cancelled.');
}

/**
 * The server client for a job about one video. Every request first checks that the send was not
 * cancelled, so a job that runs while the video is taken off the server sends nothing more.
 * @param {string} videoId
 * @returns {Promise<Api>}
 */
async function api(videoId) {
  const client = await getApi().catch(() => null);
  if (!client) throw new NoServerError();
  return new Proxy(client, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== 'function') return value;
      return (/** @type {unknown[]} */ ...args) => {
        checkCancelled(videoId);
        return value.apply(target, args);
      };
    },
  });
}

/** @param {string} videoId @returns {Promise<VideoRecord>} */
async function video(videoId) {
  const rec = await db.getVideo(videoId);
  if (!rec) throw new ShuttleError(ERR.E_NOT_FOUND, 'This video is not on this computer.');
  return rec;
}

/** @param {VideoRecord} rec @returns {string} `final.mp4` or `final.webm` (src/lib/containers.js). */
const finalName = finalFileName;

/** @param {VideoRecord} rec @returns {string|null} */
export const linkOf = (rec) => (rec.remote && !rec.remote.revoked ? serverLinkOrNull(rec.remote.link, rec.remote.origin) : null);

/** @returns {string} "Chrome 131". */
export function browserName() {
  const brands = /** @type {{ brands?: { brand: string, version: string }[] }} */ (
    /** @type {any} */ (navigator).userAgentData ?? {}
  ).brands;
  const chrome = brands?.find((b) => b.brand === 'Google Chrome' || b.brand === 'Chromium');
  return chrome ? `Chrome ${chrome.version}` : 'Chrome';
}

/**
 * Sends a whole file (or the rest of a live upload) as parts and completes the upload.
 * @param {{ client: Api, rec: VideoRecord, uploadId: string, partSize: number, file: string,
 *   final: boolean, durationMs?: number, sending?: Sending }} o With `sending`, the bytes sent
 *   are reported as progress and "Cancel" can stop the upload.
 * @returns {Promise<Record<string, any>>} VideoInfo.
 */
async function sendFile({ client, rec, uploadId, partSize, file, final, durationMs, sending }) {
  const data = await opfs.getFile(rec.id, file);
  if (!data || data.size === 0) throw new ShuttleError(ERR.E_NOT_FOUND, 'The video file is missing.');
  const upload = createLiveUpload({
    api: client,
    videoId: rec.id,
    uploadId,
    partSize,
    readRange: async (start, end) => data.slice(start, end),
    putPart: db.putPart,
    listParts: () => db.listParts(rec.id, uploadId),
    deleteParts: () => db.deleteParts(rec.id, uploadId),
    // Inside a job one try per part: the queue does the backoff.
    sleep: async () => {
      throw new ShuttleError(ERR.E_SERVER_UNREACHABLE, "Can't reach your server.");
    },
    onSent: (sentBytes) => {
      if (!sending) return;
      sending.sentBytes = sentBytes;
      void reportProgress(rec.id);
    },
  });
  uploads.set(rec.id, upload);
  if (sending) {
    sending.upload = upload;
    sending.totalBytes = data.size;
    sending.sentBytes = await db.listParts(rec.id, uploadId).then((parts) => parts.reduce((n, p) => n + p.size, 0));
    void reportProgress(rec.id);
  }
  try {
    return await upload.finish(data.size, {
      durationMs: Math.round(durationMs ?? rec.durationMs),
      width: rec.width,
      height: rec.height,
      final,
    });
  } finally {
    uploads.delete(rec.id);
    if (sending) sending.upload = null;
  }
}

/**
 * Transcript parts for a video recorded while no server was connected (only a recording with a
 * server cuts them as it goes): the saved file's audio, cut like a live recording's. The rows are
 * stored only when every part is written, so a send that stopped midway makes them again.
 * @param {string} videoId
 * @returns {Promise<void>}
 */
async function segmentsFromFile(videoId) {
  /** @type {import('../shared/types.js').SegmentRecord[]} */
  const rows = [];
  /** @type {ReturnType<typeof createSegmenter>|null} */
  let segmenter = null;
  const hasAudio = await readMonoAudio(
    videoId,
    (block, sampleRate) => {
      segmenter ??= createSegmenter({
        sampleRate,
        sink: {
          async write(n, wav, startMs, durationMs) {
            await opfs.writeFile(videoId, `audio/${n}.wav`, new Blob([/** @type {BlobPart} */ (wav)], { type: 'audio/wav' }));
            rows.push({ videoId, n, startMs, durationMs, state: 'pending', result: null });
          },
        },
      });
      segmenter.push(block);
    },
    () => cancelled.has(videoId),
  );
  checkCancelled(videoId);
  if (!hasAudio || !segmenter) return;
  const s = /** @type {ReturnType<typeof createSegmenter>} */ (segmenter);
  await s.close();
  await s.idle();
  checkCancelled(videoId);
  if (rows.length === 0) return;
  for (const row of rows) await db.putSegment(row);
  await db.updateVideo(videoId, (r) => ({
    ...r,
    transcript: { ...r.transcript, wanted: true, done: 0, total: rows.length, state: 'running' },
  }));
}

/**
 * The parts of the original recording the edits remove (trimmed start and end, cuts).
 * @param {import('../shared/types.js').Edits} edits
 * @param {number} durationMs
 * @returns {{ startMs: number, endMs: number }[]}
 */
function removedRanges(edits, durationMs) {
  /** @type {{ startMs: number, endMs: number }[]} */
  const out = [];
  let at = 0;
  for (const r of keptRanges(edits, durationMs)) {
    if (r.startMs > at) out.push({ startMs: Math.round(at), endMs: Math.round(r.startMs) });
    at = r.endMs;
  }
  if (durationMs > at) out.push({ startMs: Math.round(at), endMs: Math.round(durationMs) });
  return out.filter((g) => g.endMs > g.startMs);
}

/**
 * The stitched transcript of a video in edited time, or null when it is not complete.
 * @param {VideoRecord} rec
 * @returns {Promise<Transcript|null>}
 */
export async function transcriptOf(rec) {
  const segments = await db.getSegments(rec.id);
  if (segments.length === 0 || segments.some((s) => s.state !== 'done' || !s.result)) return null;
  const stitched = stitchSegments(segments.map((s) => /** @type {any} */ (s.result)), rec.durationMs);
  return mapTranscript(stitched, rec.edits, rec.durationMs);
}

/**
 * Hides the copy the link serves while it still shows parts the edits remove (T-15): an upload
 * opened with `hidePrevious` makes the link "almost ready" until `send-final` replaces the media.
 * The review page asks for this at the first trim (`remote.hide`); when it could not open the
 * upload itself (the live copy was still being completed, or another upload was open), it is
 * opened here as soon as a copy is served. Saved edits that the served copy does not have count
 * too (a copy sent from another state, or before the edits were rendered).
 * @param {Api} client
 * @param {string} videoId
 */
async function hideStaleCopy(client, videoId) {
  const rec = await video(videoId);
  const remote = rec.remote;
  if (!remote || rec.kind !== 'video') return;
  const hide = remote.hide ?? null;
  if (hide?.uploadId) return;
  const stale = hasCuts(rec.edits) && remote.sentEditsVersion !== rec.editsVersion;
  if (!hide && !stale) return;
  // Never completed: `send-final` replaces it with the final file, so it has the final's container.
  const upload = await client.startUpload(rec.id, { mimeType: finalContainer(rec), hidePrevious: true });
  await db.updateVideo(rec.id, (r) => ({
    ...r,
    remote: r.remote ? { ...r.remote, hide: { uploadId: upload.uploadId, minVersion: hide?.minVersion ?? r.editsVersion } } : null,
  }));
}

/**
 * `create-remote`: makes the video on the server, sends its file (the edited copy when there is
 * one), then queues its transcript parts and `publish`. Used when the server could not be reached
 * at the start of a recording, and for "Send link" (a video recorded before a server was
 * connected). Safe to run again after a restart: the server answers 409 with the video it has,
 * and the file is sent again in a new upload.
 * @param {Job} job
 * @param {Sending} sending
 * @param {() => JobQueue} queue
 */
async function createRemoteWith(job, sending, queue) {
  const client = await api(job.videoId);
  const videoId = job.videoId;
  let rec = await video(videoId);
  // A video recorded while no server was connected has no transcript parts: make them now.
  if (rec.kind === 'video' && !rec.transcript.wanted && (await db.getSegments(videoId)).length === 0) {
    await segmentsFromFile(videoId).catch((error) => {
      if (error instanceof SendCancelled) throw error;
      // No transcript is better than no link.
    });
    rec = await video(videoId);
  }
  // Before the first request, and stored: every file made from now on has this title.
  const redaction = await currentRedaction();
  if (titleToSend(rec, redaction) !== rec.title) rec = (await db.updateVideo(videoId, (r) => ({ ...r, title: titleToSend(r, redaction) }))) ?? rec;
  checkCancelled(videoId);
  // The file to send: the edited or tidied copy when there is one (its container can differ from
  // the original's: H.264 recorded in WebM is sent as MP4), else the original.
  const hasFinal = rec.kind === 'video' && rec.finalEditsVersion >= 0 && (await opfs.getFile(rec.id, finalName(rec))) !== null;
  const mimeType = hasFinal ? finalContainer(rec) : containerOf(rec.mimeType);
  const reply = await client.createVideo({
    id: rec.id,
    title: rec.title,
    kind: rec.kind,
    media: rec.kind === 'video' ? { mimeType } : null,
    link: { password: null, expiresAt: null, allowDownload: false },
  });
  checkCancelled(videoId);
  // Deleted here while the server made it: it goes there too.
  if (!(await db.getVideo(videoId))) {
    await queue().queue(videoId, 'delete-remote', undefined, { origin: client.origin });
    return;
  }
  const info = /** @type {Record<string, any>} */ (reply.video);
  const upload = rec.kind === 'video' ? await client.startUpload(rec.id, { mimeType, hidePrevious: false }) : null;
  checkCancelled(videoId);
  const link = String(info['link'] ?? '');
  // An upload left by an earlier try (a restart, "Try again") is not used again.
  const stale = rec.remote?.liveUploadId;
  if (stale && stale !== upload?.uploadId) await db.deleteParts(rec.id, stale);
  await db.updateVideo(rec.id, (r) => r.keepHere ? r : ({
    ...r,
    remote: {
      origin: link ? new URL(link).origin : '',
      slug: String(info['slug'] ?? ''),
      link,
      liveUploadId: upload?.uploadId ?? null,
      finalUploadId: null,
      sentEditsVersion: -1,
      hasPassword: Boolean(info['hasPassword']),
      expiresAt: info['expiresAt'] ?? null,
      allowDownload: Boolean(info['allowDownload']),
      revoked: Boolean(info['revoked']),
      viewCount: Number(info['viewCount'] ?? 0),
      partSize: upload?.partSize ?? PART_SIZE,
      // Nothing was sent, unless this is another try after a publish.
      triedSteps: r.remote ? Math.max(r.remote.triedSteps ?? 0, r.remote.sentSteps ?? 0) : 0,
      triedReport: Boolean(r.remote?.triedReport || r.remote?.sentReport),
    },
  }));
  if (upload) {
    await sendFile({
      client,
      rec,
      uploadId: upload.uploadId,
      partSize: upload.partSize,
      file: hasFinal ? finalName(rec) : 'original',
      final: hasFinal,
      durationMs: hasFinal ? editedDuration(rec.edits, rec.durationMs) : rec.durationMs,
      sending,
    });
    checkCancelled(videoId);
    if (hasFinal) {
      await db.updateVideo(rec.id, (r) => ({
        ...r,
        remote: r.remote ? { ...r.remote, finalUploadId: upload.uploadId, sentEditsVersion: rec.finalEditsVersion } : null,
      }));
    } else if ((await video(rec.id)).finalEditsVersion >= 0) {
      // The tidy or render pass finished while the original was sent: send its file too.
      await queue().queue(rec.id, 'send-final');
    }
  }
  if (upload) await hideStaleCopy(client, rec.id);
  checkCancelled(videoId);
  // Transcript parts recorded while the server could not be reached (or just made from the file).
  const segments = await db.getSegments(rec.id);
  for (const s of segments) if (s.state !== 'done') await queue().queue(rec.id, 'transcribe', s.n);
  // Every part was written before (a send that was cancelled, then sent again): the server still
  // needs the whole transcript.
  if (segments.length > 0 && segments.every((s) => s.state === 'done')) await queue().queue(rec.id, 'stitch');
  // Steps make the link work: before the transcript. A video's transcript goes first, in one send.
  await queue().queue(rec.id, 'publish', undefined, { first: rec.kind === 'steps' });
}

/**
 * @param {{ queue: () => JobQueue }} o `queue` gives the job queue (to chain follow-up jobs).
 * @returns {Partial<Record<JobType, (job: Job) => Promise<void>>>}
 */
export function createHandlers({ queue }) {
  /** @param {Job} job @param {Sending} sending */
  const createRemote = (job, sending) => createRemoteWith(job, sending, queue);
  return onlySent({
    async 'finish-live'(job) {
      const client = await api(job.videoId);
      const rec = await video(job.videoId);
      const uploadId = rec.remote?.liveUploadId;
      if (!uploadId) {
        await queue().queue(job.videoId, 'create-remote');
        return;
      }
      await sendFile({ client, rec, uploadId, partSize: rec.remote?.partSize ?? PART_SIZE, file: 'original', final: false });
      // Trimmed before the live copy was complete: the link must not play the untrimmed copy.
      await hideStaleCopy(client, job.videoId);
      await queue().queue(job.videoId, 'publish');
    },

    async 'create-remote'(job) {
      const videoId = job.videoId;
      if (cancelled.has(videoId)) return;
      /** @type {() => void} */
      let finished = () => undefined;
      /** @type {Sending} */
      const sending = { sentBytes: 0, totalBytes: 0, upload: null, done: new Promise((resolve) => (finished = resolve)) };
      // Set before the first await, so a "Cancel" that comes in now waits for this handler.
      sendings.set(videoId, sending);
      try {
        await createRemote(job, sending);
      } catch (error) {
        if (!(error instanceof SendCancelled) && !cancelled.has(videoId)) throw error;
      } finally {
        sendings.delete(videoId);
        finished();
        void reportProgress(videoId);
      }
    },

    async tidy(job) {
      const made = await tidy(job.videoId);
      await makePoster(job.videoId).catch(() => null);
      await makeWaveform(job.videoId).catch(() => false);
      const rec = await db.getVideo(job.videoId);
      if (made && rec?.remote) await queue().queue(job.videoId, 'send-final');
      if (rec?.remote) await queue().queue(job.videoId, 'publish');
    },

    async render(job) {
      renders.get(job.videoId)?.abort();
      const controller = new AbortController();
      renders.set(job.videoId, controller);
      try {
        const { version } = await render(job.videoId, controller.signal);
        // Undone while it ran, back to no edits: nothing else asks for the whole video again.
        const now = await db.getVideo(job.videoId);
        if (now && now.editsVersion !== version && !finalIsCurrent(now)) await queue().queue(job.videoId, 'render');
      } finally {
        if (renders.get(job.videoId) === controller) renders.delete(job.videoId);
      }
      // The old poster may show a part that is cut now: without a new one there is none.
      const poster = await makePoster(job.videoId).catch(() => null);
      if (!poster) await opfs.deleteFile(job.videoId, 'poster.webp').catch(() => undefined);
      const rec = await db.getVideo(job.videoId);
      if (rec?.remote) {
        await queue().queue(job.videoId, 'send-final');
        await queue().queue(job.videoId, 'stitch');
        await queue().queue(job.videoId, 'publish');
      }
    },

    async 'send-final'(job) {
      const client = await api(job.videoId);
      const rec = await video(job.videoId);
      if (!rec.remote || rec.finalEditsVersion < 0) return;
      if (rec.remote.sentEditsVersion === rec.finalEditsVersion) return;
      // The link is hidden for a newer edit than this file has: the render of that edit sends it.
      const hide = rec.remote.hide ?? null;
      if (hide && rec.finalEditsVersion < hide.minVersion) return;
      const file = await opfs.getFile(rec.id, finalName(rec));
      if (!file) return;
      // The server removed the file to save space (contracts 10.8): sending it again would only be
      // deleted by the next run of the rule. A removed video stays removed; the edits stay here.
      if ((await client.getVideo(rec.id)).mediaRemovedAt) {
        await db.updateVideo(rec.id, (r) => ({
          ...r,
          remote: r.remote ? { ...r.remote, sentEditsVersion: rec.finalEditsVersion, hide: null } : null,
        }));
        return;
      }
      const upload = await client.startUpload(rec.id, { mimeType: finalContainer(rec), hidePrevious: hasCuts(rec.edits) || hide !== null });
      // Starting this upload closed the hiding one; this one keeps the copy hidden until it completes.
      await db.updateVideo(rec.id, (r) => ({ ...r, remote: r.remote ? { ...r.remote, finalUploadId: upload.uploadId, hide: null } : null }));
      await sendFile({
        client,
        rec,
        uploadId: upload.uploadId,
        partSize: upload.partSize,
        file: finalName(rec),
        final: true,
        durationMs: editedDuration(rec.edits, rec.durationMs),
      });
      await db.updateVideo(rec.id, (r) => ({
        ...r,
        remote: r.remote ? { ...r.remote, sentEditsVersion: rec.finalEditsVersion } : null,
      }));
      // Edited again while this was sent: hide what was just sent until that edit is sent too.
      await hideStaleCopy(client, rec.id);
    },

    async transcribe(job) {
      const client = await api(job.videoId);
      const n = Number(job.id.split(':').at(-1));
      const segment = (await db.getSegments(job.videoId)).find((s) => s.n === n);
      if (!segment || segment.state === 'done') return;
      const file = await opfs.getFile(job.videoId, `audio/${n}.wav`);
      if (!file) throw new ShuttleError(ERR.E_NOT_FOUND, 'The audio part is missing.');
      const result = await client.postSegment(job.videoId, n, file, {
        startMs: segment.startMs,
        durationMs: segment.durationMs,
      });
      await db.putSegment({ ...segment, state: 'done', result: /** @type {any} */ (result) });
      await opfs.deleteFile(job.videoId, `audio/${n}.wav`);
      const all = await db.getSegments(job.videoId);
      const done = all.filter((s) => s.state === 'done').length;
      const rec = await db.updateVideo(job.videoId, (r) => ({
        ...r,
        transcript: { ...r.transcript, done, total: Math.max(r.transcript.total, all.length), state: done >= Math.max(r.transcript.total, all.length) ? 'done' : 'running' },
      }));
      // The last part of a stopped recording: put the whole transcript together.
      if (rec && rec.state !== 'recording' && done === all.length) await queue().queue(job.videoId, 'stitch');
    },

    async stitch(job) {
      const client = await api(job.videoId);
      const rec = await video(job.videoId);
      const transcript = await transcriptOf(rec);
      if (!transcript) return;
      await client.putFile(rec.id, 'transcript.json', new Blob([JSON.stringify(transcript)], { type: 'application/json' }), 'application/json');
      await client.putFile(rec.id, 'captions.vtt', new Blob([toVtt(transcript)], { type: 'text/vtt' }), 'text/vtt');
      await queue().queue(rec.id, 'publish');
    },

    async publish(job) {
      const client = await api(job.videoId);
      const rec = await video(job.videoId);
      if (!rec.remote) return;
      const remote = /** @type {NonNullable<VideoRecord['remote']> & { sentTitle?: string, sentSteps?: number, sentPoster?: boolean, sentStepsEdits?: string, sentAi?: boolean, sentSegmentCuts?: string, sentText?: string, sentTranscript?: string, sentRedaction?: string, triedSteps?: number, sentReport?: boolean, triedReport?: boolean }} */ (rec.remote);
      if (remote.sentTitle !== rec.title) await client.updateVideo(rec.id, { title: rec.title });
      const steps = await db.getSteps(rec.id);
      // Steps inside a trimmed or cut part are not published (T-15), nor navigations a step caused;
      // pictures are named by position in this list (the Pattern's own).
      const published = patternSteps(rec, steps);
      const sentSteps = remote.sentSteps ?? 0;
      // The highest position that may have a picture on the server: an attempt that stopped half-way
      // counts too. Before 0.3.1 attempts were not noted: every change of the steps counted in
      // `patternVersion`, so there were never more positions than that.
      const tried = remote.triedSteps ?? Math.min(MAX_STEPS, rec.patternVersion);
      const reach = Math.max(sentSteps, tried);
      // A bug report has a Pattern also without steps, so its files are followed on their own.
      const bug = isBugReport(rec);
      const bugOnServer = Boolean(remote.sentReport || remote.triedReport);
      const stepsEdits = rec.kind === 'video' ? JSON.stringify(rec.edits) : '';
      const transcript = await transcriptOf(rec);
      const durationMs = rec.kind === 'video' ? editedDuration(rec.edits, rec.durationMs) : 0;
      const link = linkOf(rec);
      // The link needs a password: the AI text must not send an agent to files it cannot open.
      const locked = Boolean(rec.remote.hasPassword);
      // What the Pattern's text says besides the steps: a rename, a new goal, a new link, a
      // password change, the bug report or "Done when" re-renders it even when no version bump
      // reached this job.
      const sentText = JSON.stringify([rec.title, rec.goal ?? '', link, locked, ...authorTexts(rec)]);
      // The narration that goes into the steps (`said`): a transcript that arrives (or grows, or is
      // mapped again after an edit) after the Pattern was sent changes pattern.json and pattern.md
      // even though no step did; so does a change of the "hide" settings (publish-plan.js).
      const sentTranscript = narrationKey(transcript);
      // Spoken words, notes and headings are hidden like typed values, with the settings (the
      // offscreen document has no `chrome.storage`, so the same two settings are kept in IndexedDB).
      const redaction = await currentRedaction();
      const sentRedaction = redactionKey(redaction);
      const plan = publishPlan(
        { patternVersion: rec.sentPatternVersion, steps: sentSteps, edits: remote.sentStepsEdits ?? '', text: remote.sentText ?? '', narration: remote.sentTranscript ?? '', redaction: remote.sentRedaction },
        { patternVersion: rec.patternVersion, steps: published.length, edits: stepsEdits, text: sentText, narration: sentTranscript, redaction: sentRedaction },
      );
      // After an attempt that stopped half-way, nobody knows which step's picture is at a position.
      const stepsChanged = plan.pictures || (remote.triedSteps ?? 0) > 0;
      const patternChanged = plan.pattern || tried > 0 || Boolean(remote.triedReport);
      const pattern =
        published.length > 0 || bug
          ? buildPattern({
              video: rec,
              steps,
              title: rec.title,
              goal: rec.goal ?? '',
              createdAt: new Date(rec.createdAt).toISOString(),
              appVersion: APP_VERSION,
              browser: browserName(),
              link,
              durationMs,
              transcript,
              redaction,
            })
          : null;
      const sendsAi = Boolean(pattern || transcript);
      const poster = await opfs.getFile(rec.id, 'poster.webp');
      // Noted before anything is sent: what may be on the server from now on, whether or not this
      // attempt finishes (`sentSteps` says that the link works, so it is not touched here).
      await db.updateVideo(rec.id, (r) => ({
        ...r,
        remote: r.remote
          ? {
              ...r.remote,
              ...(stepsChanged || tried > 0 ? { triedSteps: Math.max(reach, published.length) } : {}),
              // Matches no setting: Pattern files of an unfinished attempt are sent again.
              ...(patternChanged && typeof remote.sentRedaction === 'string' ? { sentRedaction: '' } : {}),
              ...(bug || bugOnServer ? { triedReport: true } : {}),
              sentAi: sendsAi || tried > 0 || remote.sentAi,
              sentPoster: Boolean(poster) || tried > 0 || remote.sentPoster,
            }
          : null,
      }));
      if (patternChanged) {
        if (pattern) {
          await client.putFile(rec.id, 'pattern.json', new Blob([serializePattern(pattern)], { type: 'application/json' }), 'application/json');
          await client.putFile(rec.id, 'pattern.md', new Blob([renderPatternMarkdown(pattern)], { type: 'text/markdown' }), 'text/markdown');
        } else if (reach > 0 || bugOnServer) {
          // Every step was deleted or cut, or a bug report without steps is a guide again: the old Pattern must not stay on the server.
          await client.deleteFile(rec.id, 'pattern.json');
          await client.deleteFile(rec.id, 'pattern.md');
        }
      }
      if (stepsChanged) {
        for (const [i, step] of published.entries()) {
          const file = pictureOf(rec, step);
          const shot = file ? await opfs.getFile(rec.id, `steps/${file}`) : null;
          if (shot) await client.putFile(rec.id, screenshotName(i + 1), shot, 'image/webp');
          // A step without a picture at a position that had one: the old picture (another step's) goes.
          else if (i + 1 <= reach) await client.deleteFile(rec.id, screenshotName(i + 1));
        }
      }
      // Positions left over from steps deleted or cut since they were sent.
      for (let i = published.length + 1; i <= reach; i += 1) {
        await client.deleteFile(rec.id, screenshotName(i));
      }
      if (sendsAi) {
        const ai = renderAiText(pattern, {
          title: rec.title,
          createdAt: rec.createdAt,
          durationMs,
          transcript,
          link,
          filesBase: link,
          viewport: rec.viewport,
          locked,
        });
        await client.putFile(rec.id, 'ai.md', new Blob([ai], { type: 'text/markdown' }), 'text/markdown');
      } else if (remote.sentAi || tried > 0 || bugOnServer) {
        await client.deleteFile(rec.id, 'ai.md');
      }
      // Speech in trimmed or cut parts: the raw transcript parts on the server go too (review B).
      const removed = rec.kind === 'video' && hasChanges(rec.edits) ? removedRanges(rec.edits, rec.durationMs) : [];
      const removedKey = JSON.stringify(removed);
      if (removed.length > 0 && remote.sentSegmentCuts !== removedKey) await client.deleteSegments(rec.id, removed);
      if (poster) await client.putFile(rec.id, 'poster.webp', poster, 'image/webp');
      // No poster any more (an edit's poster could not be made): the old one may show a cut part.
      else if (remote.sentPoster || tried > 0) await client.deleteFile(rec.id, 'poster.webp');
      await db.updateVideo(rec.id, (r) => ({
        ...r,
        // Taken off the server meanwhile: nothing was sent.
        sentPatternVersion: r.remote ? rec.patternVersion : r.sentPatternVersion,
        remote: r.remote
          ? { ...r.remote, sentTitle: rec.title, sentSteps: published.length, sentStepsEdits: stepsEdits, sentPoster: Boolean(poster), sentAi: sendsAi, sentSegmentCuts: removedKey, sentText, sentTranscript, sentRedaction, triedSteps: 0, sentReport: bug, triedReport: false }
          : null,
      }));
    },

    async patch(job) {
      const client = await api(job.videoId);
      for (const row of await db.listPending(job.videoId)) {
        await client.updateVideo(job.videoId, /** @type {any} */ (row.patch));
        await db.deletePending(row.key);
      }
    },

    async 'delete-remote'(job) {
      const client = await getApi().catch(() => null);
      if (!client) throw new NoServerError();
      // The copy is on another server: this one's "not found" would only look like success.
      if (job.origin && job.origin !== client.origin) {
        throw new ShuttleError(ERR.E_SERVER_OTHER, 'The copy is on another server.');
      }
      await client.deleteVideo(job.videoId);
    },
  });
}

/**
 * The one gate in front of every job that sends something: a recording the owner keeps on this
 * computer sends nothing, whatever queued the job. A job that was cancelled ends quietly.
 * @param {Partial<Record<JobType, (job: Job) => Promise<void>>>} handlers
 * @returns {Partial<Record<JobType, (job: Job) => Promise<void>>>}
 */
function onlySent(handlers) {
  /** @type {Partial<Record<JobType, (job: Job) => Promise<void>>>} */
  const out = { ...handlers };
  for (const type of SERVER_JOBS) {
    const handler = handlers[type];
    if (!handler) continue;
    out[type] = async (job) => {
      const rec = await db.getVideo(job.videoId);
      if (rec?.keepHere) return;
      // Its link is on another server than the connected one, which must not get any of it.
      // A send that has no link yet names the server it was asked for.
      const linked = rec?.remote?.origin || (type === 'create-remote' ? job.origin : undefined);
      const client = linked ? await getApi().catch(() => null) : null;
      if (client && client.origin !== linked) throw new ShuttleError(ERR.E_SERVER_OTHER, 'The link is on another server.');
      try {
        await handler(job);
      } catch (error) {
        if (!(error instanceof SendCancelled)) throw error;
      }
    };
  }
  return out;
}

/**
 * @returns {Promise<{ hideEmails: boolean, words: string[] }>} The "hide emails" and "also hide"
 *   settings as the offscreen document can read them (IndexedDB); emails are hidden when unknown.
 */
export async function currentRedaction() {
  return {
    hideEmails: (await db.getHideEmails().catch(() => null)) ?? true,
    words: (await db.getHideWords().catch(() => null)) ?? [],
  };
}

/**
 * Queues the jobs that stored changes still need (edits → render, steps and title → publish,
 * link settings saved offline → patch). A render that failed waits for "Try again".
 * @param {JobQueue} queue
 * @param {string|null} videoId Null for every video.
 * @param {{ retryFailed: boolean }} o
 * @returns {Promise<void>}
 */
async function queueStoredChanges(queue, videoId, { retryFailed }) {
  const videos = videoId ? [await db.getVideo(videoId)] : await db.listVideos();
  for (const rec of videos) {
    if (!rec || rec.state === 'recording') continue;
    const kept = rec.keepHere === true;
    const editsPending = rec.kind === 'video' && rec.editsVersion !== rec.finalEditsVersion && (hasChanges(rec.edits) || rec.finalEditsVersion > 0);
    const renderFailed = (await db.listJobs(rec.id)).some((j) => j.type === 'render' && j.state === 'failed');
    // Nobody asked for this one: a render that is on its way is not started over.
    const rendering = !retryFailed && (await db.listJobs(rec.id)).some((j) => j.type === 'render' && j.state !== 'done' && j.state !== 'failed');
    if (editsPending && !rendering && (retryFailed || !renderFailed)) {
      renders.get(rec.id)?.abort();
      await queue.queue(rec.id, 'render');
    }
    if (!kept && (await db.listPending(rec.id)).length > 0) await queue.queue(rec.id, 'patch');
    const remote = /** @type {any} */ (rec.remote);
    // Nobody asked for it and the link is off: only a stricter "hide" setting goes to the server.
    if (remote?.revoked && videoId === null && !(await hideChanged(rec))) continue;
    if (remote && (rec.sentPatternVersion !== rec.patternVersion || remote.sentTitle !== rec.title || (await hideChanged(rec)))) {
      await queue.queue(rec.id, 'publish');
    }
  }
}

/**
 * A Pattern that was sent with other "hide" settings is sent again (only the Pattern files:
 * `publishPlan`). A Pattern sent by an older version has no key and waits for its next publish.
 * @param {import('../shared/types.js').VideoRecord} rec
 * @returns {Promise<boolean>}
 */
async function hideChanged(rec) {
  const remote = /** @type {any} */ (rec.remote);
  return Boolean(remote && ((remote.sentSteps ?? 0) > 0 || remote.sentReport) && typeof remote.sentRedaction === 'string' && remote.sentRedaction !== redactionKey(await currentRedaction()));
}

/**
 * `off/hide-changed` (Options saved "hide emails" or "also hide"): queues `publish` for the videos
 * whose sent Pattern files were made with other settings, and runs it. Automatic titles are hidden
 * with the new settings first, also of recordings that were never sent. It never aborts or
 * re-queues a render and never retries a failed job.
 * @param {JobQueue} queue
 * @returns {Promise<void>}
 */
export async function hideSettingsChanged(queue) {
  const redaction = await currentRedaction();
  for (const rec of await db.listVideos()) {
    const title = titleToSend(rec, redaction) !== rec.title;
    if (title) await db.updateVideo(rec.id, (r) => ({ ...r, title: titleToSend(r, redaction) }));
    if (rec.state === 'recording' || !rec.remote || !(title || (await hideChanged(rec)))) continue;
    await queue.queue(rec.id, 'publish');
  }
}

/**
 * When the document opens: queues what stored changes still need, in case their `off/kick` was
 * lost (the document or the browser closed first). Never throws.
 * @param {JobQueue} queue
 * @returns {Promise<void>}
 */
export async function catchUp(queue) {
  try {
    await queueStoredChanges(queue, null, { retryFailed: false });
  } catch {
    // The next kick queues it.
  }
}

/**
 * `off/kick`: queues what the pages changed (edits → render, steps and title → publish, link
 * settings saved offline → patch), then runs the queue. For every video (null, a page that opens or
 * goes away): only what was not sent yet, as when the document opens.
 * @param {JobQueue} queue
 * @param {string|null} videoId
 * @returns {Promise<void>}
 */
export async function kick(queue, videoId) {
  await queueStoredChanges(queue, videoId, { retryFailed: videoId !== null });
  await queue.kick(videoId);
}

/** How long "Cancel" waits for the running send to stop before it goes on anyway. */
const CANCEL_WAIT_MS = 15_000;

/**
 * "Send link": queues `create-remote` for a video that has no link yet, or wakes the jobs of a
 * send that waits for the server ("Try again"). Safe to repeat.
 * @param {JobQueue} queue
 * @param {string} videoId
 * @returns {Promise<void>}
 */
export async function startSend(queue, videoId) {
  const rec = await video(videoId);
  if (rec.state === 'recording') throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'This video is still being recorded.');
  if (rec.keepHere) {
    // Asked for now, by its owner. Changes meant for an earlier link are not for the new one.
    for (const row of await db.listPending(videoId)) await db.deletePending(row.key);
    await db.updateVideo(videoId, (r) => ({ ...r, keepHere: false }));
  }
  cancelled.delete(videoId);
  const all = await db.listJobs(videoId);
  // The old copy goes first, or this would bring its link back.
  for (const j of all) if (j.type === 'delete-remote' && j.state === 'failed') await queue.queue(videoId, 'delete-remote', undefined, { origin: j.origin });
  const create = all.find((j) => j.type === 'create-remote');
  const sending = create && create.state !== 'done';
  if (!rec.remote || sending) await queue.queue(videoId, 'create-remote', undefined, { origin: (await getApi().catch(() => null))?.origin });
  else for (const j of all) if ((j.type === 'publish' || j.type === 'finish-live') && j.state === 'failed') await queue.queue(videoId, j.type);
  await queue.wake(videoId);
}

/**
 * "Cancel" while a video is being sent: stops the upload (the part on the wire is dropped), drops
 * the send's jobs, forgets the link and queues `delete-remote` for the half-made video on the server
 * (it waits when the server cannot be reached). The video stays on this computer, ready to
 * be sent again.
 * @param {JobQueue} queue
 * @param {string} videoId
 * @returns {Promise<void>}
 */
export async function cancelSend(queue, videoId) {
  await video(videoId);
  const create = (await db.listJobs(videoId)).find((j) => j.type === 'create-remote');
  // Only a send that "Send link" (or a recording that could not reach the server) started.
  if (!create || create.state === 'done') return;
  cancelled.add(videoId);
  const dropJobs = async () => {
    for (const j of await db.listJobs(videoId)) if (SEND_JOBS.has(j.type)) await db.deleteJob(j.id);
  };
  await dropJobs();
  const running = sendings.get(videoId);
  if (running) {
    const stopped = running.upload ? running.upload.detach(0) : Promise.resolve();
    const wait = new Promise((resolve) => setTimeout(resolve, CANCEL_WAIT_MS));
    await Promise.race([Promise.allSettled([stopped, running.done]), wait]);
    // Jobs the send queued while it was being stopped.
    await dropJobs();
  }
  // The server may have the video even when this computer never stored its link (cancelled right
  // after the server made it): it is deleted there in any case (a missing one counts as deleted).
  const client = await getApi().catch(() => null);
  await db.forgetRemote(videoId, (job) => SERVER_JOBS.has(job.type), Date.now(), create.origin ?? client?.origin);
  await queue.wake(videoId);
  await reportProgress(videoId);
}

/**
 * "Remove from server, keep here": the link and the server copy go, the recording stays complete on
 * this computer. The local side changes first and at once (`db.forgetRemote`), so nothing more is
 * sent whatever happens next; the server copy is deleted by a job, which waits when the server
 * cannot be reached. Safe to repeat: when only that job is left, it is tried again now.
 * @param {JobQueue} queue
 * @param {string} videoId
 * @returns {Promise<void>}
 */
export async function removeFromServer(queue, videoId) {
  const rec = await video(videoId);
  if (rec.state === 'recording') throw new ShuttleError(ERR.E_ALREADY_RECORDING, 'This video is still being recorded.');
  if (rec.remote) {
    if (!(await localCopyComplete(rec))) throw new ShuttleError(ERR.E_NOT_FOUND, INCOMPLETE_TEXT);
    cancelled.add(videoId);
    await db.forgetRemote(videoId, (job) => SERVER_JOBS.has(job.type), Date.now());
    // A file on its way stops now; the job that sends it then ends, and `delete-remote` is next.
    void uploads.get(videoId)?.detach(0);
  } else {
    for (const j of await db.listJobs(videoId)) {
      if (j.type === 'delete-remote' && j.state !== 'done') await queue.queue(videoId, 'delete-remote', undefined, { origin: j.origin });
    }
  }
  await queue.wake(videoId);
  await reportProgress(videoId);
}

/**
 * The progress line of one video for the pages (section 7.2).
 * @param {string} videoId
 * @returns {Promise<JobProgress|null>}
 */
export async function progressOf(videoId) {
  const rec = await db.getVideo(videoId);
  const all = await db.listJobs(videoId);
  if (!rec) {
    // Not on this computer (any more), and its server copy still has to go: the library shows that.
    const removal = removalState(all);
    return removal === 'none' ? null : { sending: null, preparing: false, transcript: null, edit: 'idle', server: 'none', removal, link: null };
  }
  const open = all.filter((j) => j.state !== 'done' && j.state !== 'failed');
  // A removal from another server says nothing about a link that is there.
  const waitingCode = open.find((j) => j.state === 'waiting' && !(rec.remote && j.type === 'delete-remote'))?.error?.code ?? null;
  /** @type {JobProgress['server']} */
  let server = !rec.remote ? 'none' : linkReady(rec, all) ? 'sending' : 'connecting';
  if (waitingCode === ERR.E_SERVER_AUTH || waitingCode === ERR.E_SERVER_OTHER || waitingCode === ERR.E_SERVER_VERSION || waitingCode === ERR.E_EXTENSION_OLD) server = 'auth';
  else if (waitingCode === ERR.E_SERVER_FULL) server = 'full';
  else if (open.some((j) => j.error?.code === ERR.E_SERVER_UNREACHABLE || j.error?.code === ERR.E_INTERNAL)) server = 'offline';
  // Refused: not on its way any more (a change here is what makes the pages look at the jobs again).
  else if (server === 'connecting' && all.some((j) => (j.type === 'publish' || j.type === 'finish-live') && j.state === 'failed')) server = 'none';
  const limit = open.find((j) => j.type === 'transcribe' && j.error?.code === ERR.E_AI_LIMIT);
  const renderJob = all.find((j) => j.type === 'render');
  const sendFinal = all.find((j) => j.type === 'send-final');
  /** @type {JobProgress['edit']} */
  let edit = 'idle';
  if (renderJob?.state === 'failed') edit = 'failed';
  else if (renderJob && (renderJob.state === 'pending' || renderJob.state === 'running')) edit = 'saving';
  else if (hasChanges(rec.edits) && rec.finalEditsVersion === rec.editsVersion) {
    edit = !rec.remote || (sendFinal?.state === 'done' && rec.remote.sentEditsVersion === rec.finalEditsVersion) ? 'saved' : 'saving';
  }
  const transcriptFailed = all.some((j) => j.type === 'transcribe' && j.state === 'failed');
  const sending = sendings.get(videoId);
  return {
    sending: sending && sending.totalBytes > 0 ? { sentBytes: sending.sentBytes, totalBytes: sending.totalBytes } : null,
    preparing: renderJob?.state === 'running',
    transcript: rec.transcript.wanted
      ? {
          done: rec.transcript.done,
          total: rec.transcript.total,
          state: limit ? 'limit' : transcriptFailed ? 'failed' : rec.transcript.state,
          retryAt: limit ? limit.runAfter : null,
        }
      : null,
    edit,
    server,
    removal: removalState(all),
    link: serverLinkOrNull(rec.remote?.link, rec.remote?.origin),
  };
}

/**
 * Sends the progress of a video to the service worker. Never throws.
 * @param {string} videoId
 */
export async function reportProgress(videoId) {
  try {
    const progress = await progressOf(videoId);
    await send(TARGET.SW, MSG.PROGRESS, { videoId, progress });
  } catch {
    // The next change reports again.
  }
}
