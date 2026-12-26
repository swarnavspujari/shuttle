// @ts-check
import { UNDO_LIMIT } from '../shared/constants.js';

/**
 * Edit-list math (contracts 9.4 and 16.6). An edit list holds a trim of both ends and any number
 * of cuts, all in original time. Everything here is pure and returns new objects.
 *
 * @typedef {import('../shared/types.js').Edits} Edits
 * @typedef {import('../shared/types.js').Range} Range
 */

/** At least this much of the video must stay (contracts 9.4). */
export const MIN_KEPT_MS = 1000;

/** No edits. */
export const EMPTY_EDITS = /** @type {Edits} */ (
  /** @type {unknown} */ (Object.freeze({ trimStartMs: 0, trimEndMs: null, cuts: Object.freeze([]) }))
);

/**
 * @param {unknown} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number} `v` rounded and clamped; `lo` when it is not a number.
 */
function clampInt(v, lo, hi) {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : lo;
  return Math.min(Math.max(n, lo), Math.max(lo, hi));
}

/**
 * Cleans an edit list: whole milliseconds, trims inside the video, cuts clamped to the kept span,
 * sorted and merged, and at least one second left. A trim end at or after the end becomes null.
 * When the cuts would leave under a second, the last cuts are dropped until it fits.
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs Length of the original.
 * @returns {Edits}
 */
export function normalizeEdits(e, durationMs) {
  return normalizeCore(e, durationMs, true);
}

/**
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @param {boolean} enforceMinimum Drop trailing cuts until at least a second is left.
 * @returns {Edits}
 */
function normalizeCore(e, durationMs, enforceMinimum) {
  const dur = clampInt(durationMs, 0, Number.MAX_SAFE_INTEGER);
  const minKeep = Math.min(MIN_KEPT_MS, dur);
  const start = clampInt(e?.trimStartMs, 0, dur - minKeep);
  const rawEnd = e?.trimEndMs;
  const end = rawEnd === null || rawEnd === undefined ? dur : clampInt(rawEnd, start + minKeep, dur);

  /** @type {Range[]} */
  const cuts = [];
  const input = Array.isArray(e?.cuts) ? e.cuts : [];
  const clipped = input
    .map((c) => ({
      startMs: Math.max(start, clampInt(c?.startMs, 0, dur)),
      endMs: Math.min(end, clampInt(c?.endMs, 0, dur)),
    }))
    .filter((c) => c.endMs > c.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  for (const c of clipped) {
    const last = cuts[cuts.length - 1];
    if (last && c.startMs <= last.endMs) last.endMs = Math.max(last.endMs, c.endMs);
    else cuts.push({ startMs: c.startMs, endMs: c.endMs });
  }
  const removed = () => cuts.reduce((sum, c) => sum + (c.endMs - c.startMs), 0);
  while (enforceMinimum && cuts.length > 0 && end - start - removed() < minKeep) cuts.pop();

  return { trimStartMs: start, trimEndMs: end >= dur ? null : end, cuts };
}

/**
 * The parts of the original that stay, in order.
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @returns {Range[]}
 */
export function keptRanges(e, durationMs) {
  const n = normalizeEdits(e, durationMs);
  const end = n.trimEndMs ?? clampInt(durationMs, 0, Number.MAX_SAFE_INTEGER);
  /** @type {Range[]} */
  const ranges = [];
  let at = n.trimStartMs;
  for (const c of n.cuts) {
    if (c.startMs > at) ranges.push({ startMs: at, endMs: c.startMs });
    at = c.endMs;
  }
  if (end > at) ranges.push({ startMs: at, endMs: end });
  return ranges;
}

/**
 * Length of the video after the edits.
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @returns {number}
 */
export function editedDuration(e, durationMs) {
  return keptRanges(e, durationMs).reduce((sum, r) => sum + (r.endMs - r.startMs), 0);
}

/**
 * Original time to edited time. Null when the moment is cut away or outside the trim. A moment at
 * the start of a cut counts as cut; the very end of the video counts as kept.
 * @param {number} ms
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @returns {number|null}
 */
export function toEdited(ms, e, durationMs) {
  const ranges = keptRanges(e, durationMs);
  let before = 0;
  for (let i = 0; i < ranges.length; i++) {
    const r = /** @type {Range} */ (ranges[i]);
    const isLast = i === ranges.length - 1;
    if (ms >= r.startMs && (ms < r.endMs || (isLast && ms === r.endMs))) return before + (ms - r.startMs);
    before += r.endMs - r.startMs;
  }
  return null;
}

/**
 * Edited time back to original time (the inverse of `toEdited`). Values outside the edited video
 * land on its first or last moment. At a join between two kept ranges the later range wins.
 * @param {number} ms
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @returns {number}
 */
export function toOriginal(ms, e, durationMs) {
  const ranges = keptRanges(e, durationMs);
  const first = ranges[0];
  const last = ranges[ranges.length - 1];
  if (!first || !last) return 0;
  if (!(ms > 0)) return first.startMs;
  let left = ms;
  for (const r of ranges) {
    const length = r.endMs - r.startMs;
    if (left < length) return r.startMs + left;
    left -= length;
  }
  return last.endMs;
}

/**
 * Maps a span of original time to edited time: the part of it that stays, joined into one span.
 * Null when the whole span is cut away.
 * @param {number} startMs
 * @param {number} endMs
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs
 * @returns {Range|null}
 */
export function mapSpanToEdited(startMs, endMs, e, durationMs) {
  let before = 0;
  /** @type {number|null} */
  let from = null;
  /** @type {number|null} */
  let to = null;
  for (const r of keptRanges(e, durationMs)) {
    const lo = Math.max(startMs, r.startMs);
    const hi = Math.min(endMs, r.endMs);
    if (hi > lo) {
      if (from === null) from = before + (lo - r.startMs);
      to = before + (hi - r.startMs);
    }
    before += r.endMs - r.startMs;
  }
  return from === null || to === null ? null : { startMs: from, endMs: to };
}

/**
 * True when the list differs from "no edits" (after cleaning).
 * @param {Partial<Edits>|null|undefined} e
 * @returns {boolean}
 */
export function hasChanges(e) {
  return Boolean(e) && ((e?.trimStartMs ?? 0) > 0 || (e?.trimEndMs ?? null) !== null || (e?.cuts?.length ?? 0) > 0);
}

/**
 * True when the video has to be rendered again: any trim or any cut.
 * @param {Partial<Edits>|null|undefined} e
 * @returns {boolean}
 */
export function hasCuts(e) {
  return hasChanges(e);
}

/**
 * @param {Edits} e
 * @param {number} ms Where the video now starts, in original time.
 * @param {number} durationMs
 * @returns {Edits}
 */
export function setTrimStart(e, ms, durationMs) {
  return normalizeEdits({ ...e, trimStartMs: ms }, durationMs);
}

/**
 * @param {Edits} e
 * @param {number} ms Where the video now ends, in original time.
 * @param {number} durationMs
 * @returns {Edits}
 */
export function setTrimEnd(e, ms, durationMs) {
  return normalizeEdits({ ...e, trimEndMs: ms }, durationMs);
}

/**
 * Adds a cut. When it would leave less than a second of video, the list is returned unchanged.
 * @param {Edits} e
 * @param {Range} range
 * @param {number} durationMs
 * @returns {Edits}
 */
export function addCut(e, range, durationMs) {
  const base = normalizeEdits(e, durationMs);
  const next = normalizeCore(
    { ...base, cuts: [...base.cuts, { startMs: range.startMs, endMs: range.endMs }] },
    durationMs,
    false,
  );
  const kept =
    (next.trimEndMs ?? durationMs) - next.trimStartMs - next.cuts.reduce((sum, c) => sum + (c.endMs - c.startMs), 0);
  return kept < Math.min(MIN_KEPT_MS, durationMs) ? base : next;
}

/**
 * Brings a cut back.
 * @param {Edits} e
 * @param {number} index Position in `e.cuts`.
 * @returns {Edits}
 */
export function removeCut(e, index) {
  return { ...e, cuts: e.cuts.filter((_, i) => i !== index) };
}

/**
 * True when `final.*` shows the newest edits. Without edits that is the tidied file, version 0,
 * whatever `editsVersion` counted up to (a trim that was undone).
 * @param {{ edits: Edits, editsVersion: number, finalEditsVersion: number }} video
 * @returns {boolean}
 */
export function finalIsCurrent(video) {
  if (video.finalEditsVersion < 0) return false;
  return video.finalEditsVersion === video.editsVersion || (video.finalEditsVersion === 0 && !hasChanges(video.edits));
}

/**
 * Undo history. Immutable: every function returns a new history.
 * @typedef {{ past: Edits[], present: Edits, future: Edits[] }} History
 */

/**
 * @param {Edits} e
 * @returns {History}
 */
export function createHistory(e) {
  return { past: [], present: e, future: [] };
}

/**
 * @param {Edits} a
 * @param {Edits} b
 * @returns {boolean}
 */
function sameEdits(a, b) {
  return (
    a.trimStartMs === b.trimStartMs &&
    a.trimEndMs === b.trimEndMs &&
    a.cuts.length === b.cuts.length &&
    a.cuts.every((c, i) => c.startMs === b.cuts[i]?.startMs && c.endMs === b.cuts[i]?.endMs)
  );
}

/**
 * Records a new edit list. A list equal to the current one changes nothing. Redo is cleared and
 * the past is capped at `UNDO_LIMIT` steps.
 * @param {History} h
 * @param {Edits} e
 * @returns {History}
 */
export function pushHistory(h, e) {
  if (sameEdits(h.present, e)) return h;
  const past = [...h.past, h.present].slice(-UNDO_LIMIT);
  return { past, present: e, future: [] };
}

/** @param {History} h @returns {boolean} */
export const canUndo = (h) => h.past.length > 0;

/** @param {History} h @returns {boolean} */
export const canRedo = (h) => h.future.length > 0;

/** @param {History} h @returns {History} */
export function undo(h) {
  const previous = h.past[h.past.length - 1];
  if (!previous) return h;
  return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] };
}

/** @param {History} h @returns {History} */
export function redo(h) {
  const [next, ...rest] = h.future;
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: rest };
}
