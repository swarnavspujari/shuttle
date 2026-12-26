// @ts-check
/**
 * Pure parts of "Also save a copy to a folder" (contracts 8.5): names, retry times, what makes a
 * copy out of date, and the words the pages show.
 */

import { safeFileName } from './names.js';
import { authorTexts } from './pattern.js';
import { narrationKey, redactionKey } from './publish-plan.js';
import { truncate } from './text.js';

/** @typedef {import('../shared/types.js').FolderCopy} FolderCopy */
/** @typedef {import('../shared/types.js').CopyFolder} CopyFolder */
/** @typedef {import('../shared/types.js').CopyProblem} CopyProblem */

/** Short names: Windows programs stop at 260 characters for the whole path. */
const MAX_NAME = 60;
/** Files from here on do not fit on a FAT32 drive (4 GB minus 1 byte is its limit). */
export const BIG_FILE = 4 * 1024 ** 3 - 1;
const MAX_WAIT_MS = 30 * 60_000;
/** After this many failed tries Shuttle's hidden page may close; the next start tries again. */
export const STAY_OPEN_TRIES = 10;
/** The date `autoTitle` adds to tell recordings with one title apart: " (Dec 14, 12:46 AM)", also "… 2". */
const DATE_SUFFIX = / \([^()]{1,24}\)(?: \d{1,4})?$/;

/**
 * A title as a file or folder name that Windows and Chrome's folder access both accept: what
 * `safeFileName` does, without the characters Chrome refuses (`~`, invisible ones), without a
 * leading dot, and not ending like a shortcut or a system file.
 * @param {string} title
 * @returns {string} At most 60 characters. Never empty.
 */
export function copyName(title) {
  const plain = String(title ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\ufffd]/gu, '')
    .replace(/~/g, '-')
    .replace(/^[.\s]+/, '');
  const suffix = DATE_SUFFIX.exec(plain)?.[0] ?? '';
  const name = safeFileName(truncate(plain.slice(0, plain.length - suffix.length), MAX_NAME - suffix.length) + suffix);
  return /\.(?:lnk|url|scf|local|ini|crswap)$/i.test(name) ? name.replace(/\.(\w+)$/, '-$1') : name;
}

/**
 * The recording's folder: "2026-12-26 Create a bucket" (the local date it was recorded).
 * @param {string} title
 * @param {number} createdAt
 * @param {number} [n] From 2: the name was taken.
 * @returns {string}
 */
export function copyFolderName(title, createdAt, n = 1) {
  const d = new Date(createdAt);
  const two = (/** @type {number} */ v) => String(v).padStart(2, '0');
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return `${date} ${copyName(title)}${n > 1 ? ` (${n})` : ''}`;
}

/**
 * When to try again: 5 s, 10 s, 20 s … up to half an hour, plus up to 20%.
 * @param {number} attempts Failed tries so far, this one not counted.
 * @param {number} random01
 * @returns {number} Milliseconds.
 */
export function copyRetryDelay(attempts, random01) {
  return Math.round(Math.min(MAX_WAIT_MS, 5000 * 2 ** Math.min(attempts, 12)) * (1 + random01 * 0.2));
}

/**
 * Everything a copy is made from, as one string: when it changes, the copy is out of date.
 * @param {import('../shared/types.js').VideoRecord} rec
 * @param {{ link: string|null, transcript: import('../shared/types.js').Transcript|null,
 *   redaction: { hideEmails: boolean, words: string[] } }} o
 * @returns {string}
 */
export function copyKey(rec, { link, transcript, redaction }) {
  return JSON.stringify([
    rec.finalEditsVersion,
    rec.finalMimeType ?? '',
    rec.edits,
    rec.patternVersion,
    rec.title,
    rec.goal ?? '',
    link,
    narrationKey(transcript),
    redactionKey(redaction),
    ...authorTexts(rec),
  ]);
}

/**
 * Why a copy could not be written. `too-big`: a file of 4 GB or more was refused (a FAT32 drive
 * reports it as a full drive); no answer, or a file that changed meanwhile, says nothing about its size.
 * @param {unknown} error
 * @param {number} size Of the file that was being written (0: none).
 * @returns {CopyProblem}
 */
export function copyProblem(error, size) {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission';
  if (name === 'NotFoundError') return 'missing';
  if (name === 'TimeoutError') return 'slow';
  if (name === 'SourceChangedError') return 'write';
  if (size >= BIG_FILE) return 'too-big';
  if (name === 'QuotaExceededError') return 'full';
  if (name === 'WrongSizeError') return 'size';
  return 'write';
}

/** @param {FolderCopy} c @returns {string} When the next try is. */
const next = (c) => (c.attempts < STAY_OPEN_TRIES ? 'Shuttle keeps trying.' : 'Shuttle tries again when you open it or start Chrome.');

/** @type {Record<CopyProblem, (folder: string, copy: FolderCopy) => string>} */
const REASONS = {
  permission: (f) => `Chrome needs your permission to save to "${f}" again.`,
  missing: (f, c) => `"${f}" can't be found. Is the drive connected? ${next(c)}`,
  full: (f, c) => `There isn't enough space in "${f}". ${next(c)}`,
  'too-big': (f) => `This video is 4 GB or larger, and "${f}" didn't take it. The drive may be full, or can't hold files that big.`,
  preparing: (_, c) => (c.dir ? 'The video in the copy is replaced when your new version is ready.' : 'The copy is saved when your video is ready.'),
  unprepared: (_, c) =>
    c.dir ? "The new version of the video couldn't be prepared, so the copy still has the one before." : "The video couldn't be prepared, so there is nothing to copy yet.",
  size: (f, c) => `The copy in "${f}" didn't arrive complete. ${next(c)}`,
  slow: (f, c) => `"${f}" isn't answering. ${next(c)}`,
  write: (f, c) => `Couldn't save to "${f}". ${next(c)}`,
};

/**
 * What the pages say about one recording's copy.
 * @param {FolderCopy|null|undefined} copy
 * @param {CopyFolder|null|undefined} folder
 * @returns {{ state: 'saved'|'waiting'|'failed', label: string, detail: string, action: 'allow'|'retry'|null }|null}
 *   Null: the option is off, or there is no copy in this folder.
 */
export function copyStatus(copy, folder) {
  if (!folder?.on || !copy) return null;
  if (copy.state === 'saved') {
    if (copy.folderId !== folder.id || !copy.dir) return null;
    const kept = copy.kept.length > 0 ? ` Left as they are, because they were changed outside Shuttle: ${copy.kept.join(', ')}.` : '';
    return { state: 'saved', label: 'Copy saved', detail: `Saved in "${folder.name}", folder "${copy.dir}".${kept}`, action: null };
  }
  if (copy.state === 'copying') return { state: 'waiting', label: 'Saving copy…', detail: `Saving a copy to "${folder.name}".`, action: null };
  if (copy.state === 'queued' || !copy.problem) return { state: 'waiting', label: 'Copy waiting', detail: `Waiting to be saved to "${folder.name}".`, action: null };
  const detail = REASONS[copy.problem](folder.name, copy);
  if (copy.state === 'failed') return { state: 'failed', label: 'Copy failed', detail, action: 'retry' };
  const action = copy.problem === 'permission' ? 'allow' : copy.problem === 'preparing' ? null : 'retry';
  return { state: 'waiting', label: 'Copy waiting', detail, action };
}
