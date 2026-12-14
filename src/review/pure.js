// @ts-check
/**
 * Pure helpers of the review and library pages: no DOM, no chrome.*, no clock. Unit-tested in
 * test/unit/review/.
 */

/** @typedef {{ startMs: number, endMs: number }} Range */
/** @typedef {import('../shared/types.js').Edits} Edits */

// Undo history ----------------------------------------------------------------------------------

/**
 * @template T
 * @typedef {{ past: T[], present: T, future: T[], limit: number }} History
 */

/**
 * @template T
 * @param {T} present
 * @param {number} limit Most undo steps kept.
 * @returns {History<T>}
 */
export function historyStart(present, limit) {
  return { past: [], present, future: [], limit };
}

/**
 * @template T
 * @param {History<T>} h
 * @param {T} next
 * @returns {History<T>}
 */
export function historyPush(h, next) {
  const past = [...h.past, h.present].slice(-h.limit);
  return { past, present: next, future: [], limit: h.limit };
}

/** @template T @param {History<T>} h @returns {History<T>} */
export function historyUndo(h) {
  const previous = h.past.at(-1);
  if (h.past.length === 0) return h;
  return {
    past: h.past.slice(0, -1),
    present: /** @type {T} */ (previous),
    future: [h.present, ...h.future],
    limit: h.limit,
  };
}

/** @template T @param {History<T>} h @returns {History<T>} */
export function historyRedo(h) {
  if (h.future.length === 0) return h;
  const [next, ...rest] = h.future;
  return {
    past: [...h.past, h.present].slice(-h.limit),
    present: /** @type {T} */ (next),
    future: rest,
    limit: h.limit,
  };
}

// Time -------------------------------------------------------------------------------------------

/**
 * Spoken length for screen readers: "3 minutes 4 seconds", "1 hour 2 minutes", "5 seconds".
 * @param {number} ms
 * @returns {string}
 */
export function spokenDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  /** @param {number} n @param {string} unit */
  const part = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  /** @type {string[]} */
  const parts = [];
  if (h) parts.push(part(h, 'hour'));
  if (m) parts.push(part(m, 'minute'));
  if (s || parts.length === 0) parts.push(part(s, 'second'));
  return parts.join(' ');
}

/**
 * @param {number} value
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
export function clamp(value, lo, hi) {
  return Math.min(Math.max(value, lo), hi);
}

// Timeline geometry -----------------------------------------------------------------------------

/**
 * Original milliseconds at a pointer position on the track.
 * @param {number} clientX
 * @param {{ left: number, width: number }} rect Track box.
 * @param {number} durationMs
 * @returns {number} Rounded to 10 ms, inside [0, durationMs].
 */
export function msAtX(clientX, rect, durationMs) {
  if (rect.width <= 0) return 0;
  const fraction = clamp((clientX - rect.left) / rect.width, 0, 1);
  return Math.round((fraction * durationMs) / 10) * 10;
}

/**
 * @param {number} ms
 * @param {number} durationMs
 * @returns {number} Percent of the track, 0..100.
 */
export function pct(ms, durationMs) {
  return durationMs > 0 ? clamp((ms / durationMs) * 100, 0, 100) : 0;
}

/**
 * Ruler ticks: about six labels at a round step.
 * @param {number} durationMs
 * @returns {number[]} Tick times in ms, starting at 0.
 */
export function rulerTicks(durationMs) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * 1000);
  const step = steps.find((s) => durationMs / s <= 7) ?? 3_600_000;
  /** @type {number[]} */
  const ticks = [];
  for (let t = 0; t < durationMs; t += step) ticks.push(t);
  return ticks;
}

/**
 * The new value of a slider after a key press, or null when the key is not a slider key.
 * Arrows move 0.1 s, Shift+arrows 1 s, Page keys 10 s, Home/End go to the limits.
 * @param {{ key: string, shiftKey: boolean }} event
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number|null}
 */
export function sliderKey(event, value, min, max) {
  const step = event.shiftKey ? 1000 : 100;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clamp(value + step, min, max);
    case 'ArrowLeft':
    case 'ArrowDown':
      return clamp(value - step, min, max);
    case 'PageUp':
      return clamp(value + 10_000, min, max);
    case 'PageDown':
      return clamp(value - 10_000, min, max);
    case 'Home':
      return min;
    case 'End':
      return max;
    default:
      return null;
  }
}

/**
 * The cut selection that "Cut a part" places: 3 s centred on the playhead, kept inside [lo, hi].
 * @param {number} playheadMs
 * @param {number} lo Start of the kept video.
 * @param {number} hi End of the kept video.
 * @returns {Range}
 */
export function initialCut(playheadMs, lo, hi) {
  const length = Math.min(3000, Math.max(hi - lo - 1000, 100));
  const start = clamp(Math.round(playheadMs - length / 2), lo, hi - length);
  return { startMs: start, endMs: start + length };
}

// Playback over the edit list -------------------------------------------------------------------

/**
 * Where the player must be when it is at `ms` on the original timeline: `null` when `ms` is in a
 * kept range, else the start of the next kept range, or `{ endMs }` of the last range when there
 * is none after it (the edited video ended).
 * @param {number} ms
 * @param {Range[]} kept Sorted.
 * @param {number} [toleranceMs] Treat this close to the end of a range as past it.
 * @returns {{ seekMs: number, ended: boolean } | null}
 */
export function skipTarget(ms, kept, toleranceMs = 0) {
  for (const range of kept) {
    if (ms < range.startMs) return { seekMs: range.startMs, ended: false };
    if (ms < range.endMs - toleranceMs) return null;
  }
  const last = kept.at(-1);
  return { seekMs: last ? last.endMs : 0, ended: true };
}

// Steps -------------------------------------------------------------------------------------------

/**
 * Moves the item at `from` to `to` and returns the new order (a copy).
 * @template T
 * @param {T[]} list
 * @param {number} from
 * @param {number} to
 * @returns {T[]}
 */
export function moveItem(list, from, to) {
  const copy = [...list];
  if (from < 0 || from >= copy.length) return copy;
  const [item] = copy.splice(from, 1);
  copy.splice(clamp(to, 0, copy.length), 0, /** @type {T} */ (item));
  return copy;
}

/**
 * "dash.cloudflare.com/…/r2/new": host and path with the middle folders dropped to fit `max`.
 * @param {string} url
 * @param {number} [max]
 * @returns {string}
 */
export function shortUrl(url, max = 40) {
  let host = '';
  let path = '';
  try {
    const u = new URL(url);
    host = u.host;
    path = u.pathname === '/' ? '' : u.pathname;
  } catch {
    return url.length > max ? `${url.slice(0, max - 1)}…` : url;
  }
  const full = host + path;
  if (full.length <= max) return full;
  const parts = path.split('/').filter(Boolean);
  const last = parts.at(-1) ?? '';
  const tail = `/…/${last}`;
  if (host.length + tail.length <= max) return host + tail;
  return `${full.slice(0, max - 1)}…`;
}

/**
 * The host of a URL, or '' when it is not one.
 * @param {string} url
 * @returns {string}
 */
export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

// Link expiry --------------------------------------------------------------------------------------

/** @typedef {'never'|'1d'|'7d'|'30d'} ExpiryPreset */
const DAY = 86_400_000;
/** @type {Record<Exclude<ExpiryPreset, 'never'>, number>} */
const PRESET_MS = { '1d': DAY, '7d': 7 * DAY, '30d': 30 * DAY };

/**
 * The preset that best describes an expiry date: the smallest preset that is at least the time
 * left (a link set to 7 days shows "7 days" until it has 1 day left).
 * @param {string|null} expiresAt
 * @param {number} nowMs
 * @returns {ExpiryPreset}
 */
export function presetFor(expiresAt, nowMs) {
  if (!expiresAt) return 'never';
  const left = Date.parse(expiresAt) - nowMs;
  if (!(left > 0)) return '1d';
  if (left <= PRESET_MS['1d'] + 60_000) return '1d';
  if (left <= PRESET_MS['7d'] + 60_000) return '7d';
  return '30d';
}

// Library search -------------------------------------------------------------------------------------

/**
 * Lowercase text without accents, for matching.
 * @param {string} s
 * @returns {string}
 */
export function foldText(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Items whose searchable text contains every word of the query (case and accent insensitive).
 * @template {{ text: string }} T
 * @param {T[]} items
 * @param {string} query
 * @returns {T[]}
 */
export function filterByQuery(items, query) {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const text = foldText(item.text);
    return words.every((w) => text.includes(w));
  });
}

// Transcript search highlight -----------------------------------------------------------------------

/**
 * Splits `text` into plain and matching pieces for `query` (case insensitive), for building
 * `<mark>` elements with text nodes.
 * @param {string} text
 * @param {string} query
 * @returns {{ text: string, match: boolean }[]}
 */
export function splitMatches(text, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [{ text, match: false }];
  const lower = text.toLowerCase();
  /** @type {{ text: string, match: boolean }[]} */
  const out = [];
  let at = 0;
  for (;;) {
    const i = lower.indexOf(q, at);
    if (i < 0) break;
    if (i > at) out.push({ text: text.slice(at, i), match: false });
    out.push({ text: text.slice(i, i + q.length), match: true });
    at = i + q.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), match: false });
  return out;
}
