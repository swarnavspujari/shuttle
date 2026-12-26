// @ts-check
/**
 * What a recording's copy in the owner's folder is made of (contracts 8.5): read from the same
 * store and built with the same code as "Save file", so hidden values stay hidden.
 */

import { APP_VERSION } from '../shared/constants.js';
import { finalFileName } from '../lib/containers.js';
import { editedDuration, finalIsCurrent, normalizeEdits } from '../lib/edits.js';
import { copyKey } from '../lib/folder-copy.js';
import { buildPattern, isBugReport } from '../lib/pattern.js';
import { patternFolder } from '../lib/pattern-folder.js';
import { mapTranscript, stitchSegments, toVtt } from '../lib/transcript.js';
import * as db from '../store/db.js';
import { contentTag } from '../store/folder-writer.js';
import * as opfs from '../store/opfs.js';
import { browserName, currentRedaction, linkOf, transcriptOf } from './tasks.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {{ path: string, blob: Blob, tag: string }} CopyFile */

/** A 1x1 white WebP: what stands in for the picture of a step that is gone. */
const BLANK_WEBP = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AA/uuuAAA=';

/** @param {string} path @returns {Promise<CopyFile>} The empty content for a file no longer in the copy. */
export async function emptyFile(path) {
  const blob = path.endsWith('.webp')
    ? new Blob([Uint8Array.from(atob(BLANK_WEBP), (c) => c.charCodeAt(0))], { type: 'image/webp' })
    : new Blob([path.endsWith('.vtt') ? 'WEBVTT\n' : '']);
  return { path, blob, tag: await contentTag(blob) };
}

/**
 * @param {VideoRecord} rec
 * @returns {Promise<'ready'|'preparing'|'unprepared'|'none'>} `none`: nothing will ever be copied.
 */
export async function readiness(rec) {
  if (rec.state === 'recording' || rec.state === 'failed') return 'none';
  if (rec.kind !== 'video') return 'ready';
  if (finalIsCurrent(rec)) return 'ready';
  const failed = (await db.listJobs(rec.id)).some((j) => (j.type === 'tidy' || j.type === 'render') && j.state === 'failed');
  return failed ? 'unprepared' : 'preparing';
}

/**
 * The words that are there: the whole transcript, or what was written before a recording was taken
 * off the server (the rest never comes, and the review page shows the same part).
 * @param {VideoRecord} rec
 */
async function wordsOf(rec) {
  const whole = await transcriptOf(rec);
  if (whole || !rec.keepHere) return whole;
  const done = (await db.getSegments(rec.id)).flatMap((s) => (s.result ? [s.result] : []));
  const d = rec.durationMs;
  return done.length > 0 ? mapTranscript(stitchSegments(done, d), normalizeEdits(rec.edits, d), d) : null;
}

/** @param {VideoRecord} rec */
async function parts(rec) {
  return { link: linkOf(rec), transcript: await wordsOf(rec), redaction: await currentRedaction() };
}

/** @param {VideoRecord} rec @returns {Promise<string>} See `copyKey`. */
export async function keyOf(rec) {
  return copyKey(rec, await parts(rec));
}

/**
 * The files of the copy, the small ones first: a value hidden or a step deleted since the last copy
 * is gone from the folder before a long video is written.
 * @param {VideoRecord} rec
 * @param {string} base
 * @param {boolean} [withVideo] False while the video of the newest edits is not ready.
 * @returns {Promise<CopyFile[]>}
 */
export async function filesOf(rec, base, withVideo = true) {
  const { link, transcript, redaction } = await parts(rec);
  /** @type {CopyFile[]} */
  const files = [];
  const add = async (/** @type {string} */ path, /** @type {Blob} */ blob) => {
    files.push({ path, blob, tag: await contentTag(blob) });
  };
  const steps = await db.getSteps(rec.id);
  const pattern =
    steps.length > 0 || isBugReport(rec)
      ? buildPattern({
          video: rec,
          steps,
          title: rec.title,
          goal: rec.goal ?? '',
          createdAt: new Date(rec.createdAt).toISOString(),
          appVersion: APP_VERSION,
          browser: browserName(),
          link,
          durationMs: rec.kind === 'video' ? editedDuration(rec.edits, rec.durationMs) : 0,
          transcript,
          redaction,
        })
      : null;
  if (pattern && (pattern.steps.length > 0 || isBugReport(rec))) {
    const { texts, pictures } = patternFolder(rec, steps, pattern);
    for (const t of texts) await add(t.path, new Blob([t.text], { type: t.type }));
    for (const p of pictures) {
      const shot = await opfs.getFile(rec.id, `steps/${p.file}`);
      if (shot) await add(p.path, shot);
    }
  }
  if (transcript && transcript.cues.length > 0) await add(`${base}.vtt`, new Blob([toVtt(transcript)], { type: 'text/vtt' }));
  if (rec.kind === 'video' && withVideo) {
    const name = finalFileName(rec);
    const file = await opfs.getFile(rec.id, name);
    if (!file) throw new Error('The video file is missing.');
    files.push({ path: `${base}.${name.split('.').pop()}`, blob: file, tag: `v${rec.finalEditsVersion}` });
  }
  return files;
}
