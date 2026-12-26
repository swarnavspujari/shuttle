// @ts-check
import { mapSpanToEdited, editedDuration } from './edits.js';
import { isLuhn, redactText } from './redact.js';
import { cleanLine } from './text.js';
import { formatDuration, formatVttTime } from './time.js';

/**
 * Transcripts (contracts 9.5, 10.6 and 16.6): stitching timed segments, mapping through edits,
 * WebVTT and plain text, search. Times are milliseconds.
 *
 * @typedef {import('../shared/types.js').Transcript} Transcript
 * @typedef {import('../shared/types.js').TranscriptSegment} TranscriptSegment
 * @typedef {import('../shared/types.js').Cue} Cue
 * @typedef {import('../shared/types.js').Edits} Edits
 */

/** Same limits as the server (contracts 10.4). */
const MAX_CUES = 20_000;
const MAX_CUE_TEXT = 2000;
const MAX_LANGUAGE = 16;
/** A cue with no length is shown for this long. */
const MIN_CUE_MS = 500;

/**
 * Joins transcript segments into one transcript. Cue times in a segment are already absolute
 * (the server adds the segment's `startMs`, contracts 10.6), so they are not offset again. Segments
 * are taken in order of `n`; cues are sorted by start, cleaned (one line, no control characters, at
 * most 2000 characters), kept inside `[0, durationMs]`, and trimmed so none overlaps the next.
 * @param {TranscriptSegment[]} segs
 * @param {number} durationMs Length of the original, which also bounds the cues.
 * @returns {Transcript}
 */
export function stitchSegments(segs, durationMs) {
  const limit = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : Infinity;
  const ordered = [...segs].sort((a, b) => a.n - b.n);

  /** @type {Cue[]} */
  const cues = [];
  /** @type {Map<string, number>} */
  const languages = new Map();
  for (const seg of ordered) {
    const language = cleanLine(seg.language, MAX_LANGUAGE);
    if (language !== '') languages.set(language, (languages.get(language) ?? 0) + 1);
    for (const cue of seg.cues ?? []) {
      const text = cleanLine(cue.text, MAX_CUE_TEXT);
      if (text === '') continue;
      const startMs = Math.max(0, Math.round(cue.startMs));
      if (!(startMs < limit)) continue;
      let endMs = Math.round(cue.endMs);
      if (!(endMs > startMs)) endMs = startMs + MIN_CUE_MS;
      endMs = Math.min(endMs, limit);
      if (endMs > startMs) cues.push({ startMs, endMs, text });
    }
  }
  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  for (let i = 0; i + 1 < cues.length; i++) {
    const cue = /** @type {Cue} */ (cues[i]);
    const next = /** @type {Cue} */ (cues[i + 1]);
    if (cue.endMs > next.startMs && next.startMs > cue.startMs) cue.endMs = next.startMs;
  }

  let language = 'und';
  let best = 0;
  for (const [name, count] of languages) {
    if (count > best) {
      language = name;
      best = count;
    }
  }
  return {
    version: 1,
    language,
    durationMs: Number.isFinite(limit) ? limit : (cues[cues.length - 1]?.endMs ?? 0),
    cues: cues.slice(0, MAX_CUES),
  };
}

/**
 * Moves a transcript onto the edited video: cues fully inside a cut or outside the trim are
 * dropped, a cue that is partly cut keeps the part that stays, and later cues shift earlier by the
 * length of what was cut.
 * @param {Transcript} t
 * @param {Partial<Edits>|null|undefined} e
 * @param {number} durationMs Length of the original.
 * @returns {Transcript}
 */
export function mapTranscript(t, e, durationMs) {
  /** @type {Cue[]} */
  const cues = [];
  for (const cue of t.cues) {
    const span = mapSpanToEdited(cue.startMs, cue.endMs, e, durationMs);
    if (span) cues.push({ startMs: span.startMs, endMs: span.endMs, text: cue.text });
  }
  return { version: 1, language: t.language, durationMs: editedDuration(e, durationMs), cues };
}

/**
 * @param {string} text
 * @returns {string} Text safe inside a WebVTT cue: `&`, `<` and `>` are escaped.
 */
function vttText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A WebVTT file (`captions.vtt`).
 * @param {Transcript} t
 * @returns {string}
 */
export function toVtt(t) {
  let out = 'WEBVTT\n';
  for (const cue of t.cues) {
    out += `\n${formatVttTime(cue.startMs)} --> ${formatVttTime(cue.endMs)}\n${vttText(cue.text)}\n`;
  }
  return out;
}

/**
 * One line per cue, "[0:07] First, open the R2 page…", for the clipboard and the AI text.
 * @param {Transcript} t
 * @returns {string} Lines joined by newlines, no trailing newline.
 */
export function toPlainText(t) {
  return t.cues.map((cue) => `[${formatDuration(cue.startMs)}] ${cue.text}`).join('\n');
}

/**
 * Finds a phrase in the cues, ignoring case. Matches do not overlap.
 * @param {Transcript} t
 * @param {string} q
 * @returns {{ cueIndex: number, start: number, end: number }[]} `start` and `end` are positions in
 *   the cue text (end exclusive).
 */
export function searchTranscript(t, q) {
  const needle = q.trim();
  if (needle === '') return [];
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  /** @type {{ cueIndex: number, start: number, end: number }[]} */
  const found = [];
  t.cues.forEach((cue, cueIndex) => {
    for (const m of cue.text.matchAll(pattern)) {
      found.push({ cueIndex, start: m.index, end: m.index + m[0].length });
    }
  });
  return found;
}

/**
 * Checks a transcript object (what `transcript.json` holds) against the rules the server applies.
 * @param {unknown} obj
 * @returns {{ ok: true } | { ok: false, errors: string[] }}
 */
export function validateTranscript(obj) {
  /** @type {string[]} */
  const errors = [];
  const t = /** @type {Record<string, any>} */ (obj);
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { ok: false, errors: ['transcript must be an object'] };
  }
  if (t['version'] !== 1) errors.push('version must be 1');
  if (typeof t['language'] !== 'string' || t['language'].length > MAX_LANGUAGE) {
    errors.push(`language must be a string of at most ${MAX_LANGUAGE} characters`);
  }
  if (!Number.isInteger(t['durationMs']) || t['durationMs'] < 0) errors.push('durationMs must be a whole number of milliseconds');
  if (!Array.isArray(t['cues'])) {
    errors.push('cues must be an array');
  } else {
    if (t['cues'].length > MAX_CUES) errors.push(`cues has more than ${MAX_CUES} items`);
    for (const [i, cue] of t['cues'].slice(0, MAX_CUES).entries()) {
      if (typeof cue !== 'object' || cue === null) {
        errors.push(`cues[${i}] must be an object`);
      } else if (!Number.isInteger(cue.startMs) || !Number.isInteger(cue.endMs) || cue.startMs < 0 || cue.endMs < cue.startMs) {
        errors.push(`cues[${i}] needs whole-number startMs and endMs, with endMs not before startMs`);
      } else if (typeof cue.text !== 'string' || cue.text.length > MAX_CUE_TEXT) {
        errors.push(`cues[${i}].text must be a string of at most ${MAX_CUE_TEXT} characters`);
      }
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/**
 * The cue playing at `ms` (start included, end excluded).
 * @param {Transcript} t
 * @param {number} ms
 * @returns {number} Its index, or -1 in a gap, before the first cue or after the last.
 */
export function activeCueIndex(t, ms) {
  let lo = 0;
  let hi = t.cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (/** @type {Cue} */ (t.cues[mid]).startMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found >= 0 && ms < /** @type {Cue} */ (t.cues[found]).endMs ? found : -1;
}

/** A cue is spoken around a step: one that starts up to this long after the step still belongs to it. */
const NARRATION_AHEAD_MS = 1000;
/** Cues after the last step attach to it only when they start within this long of it. */
const NARRATION_TRAILING_MS = 5000;
/** The longest `said` of a step (pattern-format 1.2). */
export const MAX_SAID = 600;

/**
 * @param {string} text
 * @param {number} max
 * @returns {string} At most `max` characters; a longer text is cut on a word boundary and ends with "…".
 */
function capWords(text, max) {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const head = chars.slice(0, max - 1).join('');
  // On a word boundary already when the next character is a space; else back to the last space.
  const space = /\s/.test(chars[max - 1] ?? '') ? -1 : head.search(/\s\S*$/);
  const cut = space > 0 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s,;:.\-]+$/, '')}\u2026`;
}

/** A 4 to 8 digit run (spaces, dots or dashes between digits) after a word that says it is a code. */
const SPOKEN_CODE = /\b(code|otp|pin|passcode|verification)\b([^\d]{0,30}?)(\d(?:(?:\s+|[.-])?\d){3,7})(?!\d)/gi;
/** A card number, also when a line break or more spaces come between its digits. */
const BROKEN_CARD = /(?<!\d)\d(?:(?:\s+|[.-])?\d){12,18}(?!\d)/g;
/** An email address with a line break next to its "@" or before a dot of its domain. */
const BROKEN_EMAIL = /[^\s@,;:"'<>()[\]{}]+(?:\s*\n\s*)?@(?:\s*\n\s*)?[^\s@,;:"'<>()[\]{}]+(?:\s*\n\s*)?\.[^\s@,;:"'<>()[\]{}]+/g;

/**
 * Hides the private parts of a text that a person wrote or said, the way a typed value is hidden
 * (`redactText`: card numbers, emails with `hideEmails`, tokens, the user's words), and also a
 * 4 to 8 digit number that follows "code", "OTP", "PIN", "passcode" or "verification" ("my code is
 * 482913"), which a typed value would have been caught by its field. A line break inside a private
 * part hides nothing less: "Copy for AI" puts the lines of a note on one line.
 * @param {string} text
 * @param {{ hideEmails?: boolean, words?: string[] }} [redaction] The user's settings.
 * @returns {string}
 */
export function hidePrivateText(text, redaction = {}) {
  // One of the user's phrases hides the whole text, as in `redactText`, whatever space is between its words.
  const oneLine = (/** @type {string} */ s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const line = oneLine(text);
  if ((redaction.words ?? []).some((w) => oneLine(w) !== '' && line.includes(oneLine(w)))) return '[hidden]';
  const spoken = text.replace(SPOKEN_CODE, (_m, word, gap) => `${word}${gap}[hidden]`)
    .replace(BROKEN_CARD, (m) => (isLuhn(m.replace(/\D/g, '')) ? '[hidden]' : m));
  return redactText(redaction.hideEmails === false ? spoken : spoken.replace(BROKEN_EMAIL, '[hidden]'), redaction).text;
}

/**
 * An address read out: "jane at example.com", "jane dot doe at example dot com", "jane at sign
 * example.com". Groups: the part before "at", the "at", the domain. In the joined narration a "\n"
 * is the edge between two cues, where the recogniser can add a comma or a full stop.
 */
const SPOKEN_EMAIL =
  /(?<![\p{L}\p{M}\p{N}_@.])([\p{L}\p{N}][\p{L}\p{M}\p{N}_+'-]*(?:(?:\.|\s+(?:dot|underscore|dash|hyphen|plus)\s+)[\p{L}\p{N}][\p{L}\p{M}\p{N}_+'-]*)*)((?:\s+|,\n)at(?:\s+sign)?(?:\s+|[.,…]+\n)|\s*@\s*)([\p{L}\p{N}][\p{L}\p{M}\p{N}-]*(?:(?:\n?\.|\s+dot\s+)[\p{L}\p{N}][\p{L}\p{M}\p{N}-]*)*(?:\n?\.|\s+dot\s+)\p{L}[\p{L}\p{M}]{1,23})(?![\p{L}\p{M}\p{N}_@])/giu;
/** A first name in front of the last name that comes before "at" ("Jane Doe at example.com"). */
const FIRST_NAME = /(?<![\p{L}\p{M}\p{N}_])\p{Lu}[\p{L}\p{M}'-]*\s$/u;
/** Words that come before "at" and an address in ordinary speech ("look at example.com"), not names. */
const BEFORE_AT = new Set(
  `look looks looking looked is are was were be been am it its it's that that's this these those there here them us me you him her we they he she
  i and or but not now then up in on out over back sign signed signing log logged logging login page pages site website web app dashboard form
  link links docs documentation guide file files button tab start starts started starting begin begins stay stop stops stopped arrive arrives
  arrived land lands landed click clicked open opens opened find finds found get gets go goes available live lives hosted runs run running
  work works working account everything all read seen see shown show shows point points pointing pointed online more details information data
  server address domain one ones both still again directly someone somewhere anything something store shop buy meet happens ends end`.split(/\s+/),
);
/** "server.js" and "index.html" are files, not addresses. */
const FILE_NAME = /\.(?:html?|m?js|tsx?|jsx|css|json|xml|ya?ml|txt|pdf|png|jpe?g|gif|svg|csv|xlsx?|docx?|pptx?|py|md|sql|log|php|exe)$/i;

/**
 * Email addresses that were read out: the speech recogniser writes "jane at example.com".
 * For speech only: in typed text these words are what they say. One plain word before "at" can be
 * a name or ordinary speech, so it is hidden unless it is a word people say there (`BEFORE_AT`): an
 * address shown by mistake is worse than a few hidden words. "@", "at sign" or a joined first part
 * ("jane dot doe") is always an address. A capitalised word before a capitalised name goes with it
 * ("Jane Doe at example.com"); in "jane doe at example.com" nothing tells a name from any other
 * word, so "jane" stays: without the rest it is no address.
 * @param {string} text
 * @returns {[number, number][]} Start and end of each.
 */
function spokenEmails(text) {
  /** @type {[number, number][]} */
  const out = [];
  for (const m of text.matchAll(SPOKEN_EMAIL)) {
    const [all, name = '', at = '', domain = ''] = m;
    const sure = /@|sign/i.test(at) || /[.\s]/.test(name);
    if (!sure && (BEFORE_AT.has(name.toLowerCase()) || FILE_NAME.test(domain))) continue;
    const first = /^\p{Lu}/u.test(name) ? FIRST_NAME.exec(text.slice(0, m.index)) : null;
    out.push([first ? first.index : m.index, m.index + all.length]);
  }
  return out;
}

/** Between two digits of one number: a space, dot or dash, or the edge of a cue. */
const DIGIT_GAP = '(?:[ .-]?|[ .,…]*\n)';
const NARRATED_CODE = new RegExp(`\\b(?:code|otp|pin|passcode|verification)\\b[^\\d]{0,30}?(\\d(?:${DIGIT_GAP}\\d){3,7})(?!\\d)`, 'dgi');
const NARRATED_CARD = new RegExp(`(?<!\\d)\\d(?:${DIGIT_GAP}\\d){12,18}(?!\\d)`, 'g');

/**
 * What to hide in the whole narration, before it is given to the steps: a pause splits "my code
 * is" from "482913", and each half alone looks harmless. Codes, card numbers, emails that were read
 * out and the user's words are looked for across the edges of the cues.
 * @param {string} text The cues joined with "\n".
 * @param {{ hideEmails?: boolean, words?: string[] }} redaction
 * @returns {[number, number][]} Sorted, without overlaps.
 */
function privateRanges(text, redaction) {
  /** @type {[number, number][]} */
  const found = redaction.hideEmails === false ? [] : spokenEmails(text);
  for (const m of text.matchAll(NARRATED_CODE)) {
    const digits = m.indices?.[1];
    if (digits) found.push([digits[0], digits[1]]);
  }
  for (const m of text.matchAll(NARRATED_CARD)) if (isLuhn(m[0].replace(/\D/g, ''))) found.push([m.index, m.index + m[0].length]);
  for (const word of redaction.words ?? []) {
    const parts = word.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // One word is found in its own cue (`hidePrivateText`, which then hides the whole text).
    if (parts.length < 2) continue;
    for (const m of text.matchAll(new RegExp(parts.join('(?:\\s+|[\\p{P}\\s]*\\n\\s*)'), 'giu'))) found.push([m.index, m.index + m[0].length]);
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  /** @type {[number, number][]} */
  const out = [];
  for (const [start, end] of found) {
    const last = out[out.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/**
 * Lines up the narration with the steps (pattern-format 1.2 `said`). Each cue goes to the first
 * step, in order of step time, with `cue.startMs <= stepTime + 1000`; a cue after the last step
 * goes to it when it starts within 5 s of it; a cue is used once. The cues of a step are joined
 * with spaces, hidden like a typed value (`hidePrivateText`; codes, card numbers, spoken emails and
 * the user's words are looked for in the whole narration first, `privateRanges`, so one that is
 * split between two cues is hidden in both, also when they go to different steps) and then cut to 600 characters on a word boundary. A spoken
 * email, card number, code or custom word is not published. Steps the author moved are matched
 * by their time, not by their place in the list.
 *
 * A step's time is its `videoMs` (the transcript is then in edited time, `mapTranscript`); when a
 * step has none (a Pattern without video) every step's `timestampMs` is used, and the cues are in
 * that clock.
 * @param {{ videoMs?: number|null, timestampMs: number }[]} steps In Pattern order.
 * @param {Cue[]|null|undefined} cues Sorted by start, in the clock of the step times.
 * @param {{ hideEmails?: boolean, words?: string[] }} [redaction] The user's settings.
 * @returns {{ said: (string|null)[], at: number[] }} `said[i]` is the text of step i (null when it
 *   has none); `at[j]` is the position of the step cue j went to, or -1 when it belongs to none.
 */
export function attachNarration(steps, cues, redaction = {}) {
  const list = cues ?? [];
  /** @type {(string|null)[]} */
  const said = steps.map(() => null);
  const at = list.map(() => -1);
  if (steps.length === 0 || list.length === 0) return { said, at };
  const useVideo = steps.every((s) => typeof s.videoMs === 'number');
  const times = steps.map((s) => (useVideo ? /** @type {number} */ (s.videoMs) : s.timestampMs));
  // Positions in time order (a tie keeps the Pattern's order), so a step moved to the top of the
  // list does not take the cues of the steps that really come first.
  const order = steps.map((_s, i) => i).sort((a, b) => /** @type {number} */ (times[a]) - /** @type {number} */ (times[b]) || a - b);
  const sorted = order.map((i) => /** @type {number} */ (times[i]));
  const texts = list.map((cue) => cleanLine(cue.text, 2000));
  const all = texts.join('\n');
  const hidden = privateRanges(all, redaction);
  // A step's cues follow each other, so its narration is one piece of the whole.
  /** @type {([number, number]|null)[]} */
  const pieces = steps.map(() => null);
  let from = 0;
  for (const [j, cue] of list.entries()) {
    const start = from;
    const end = start + /** @type {string} */ (texts[j]).length;
    from = end + 1;
    let k = sorted.findIndex((t) => cue.startMs <= t + NARRATION_AHEAD_MS);
    if (k < 0 && cue.startMs <= /** @type {number} */ (sorted[sorted.length - 1]) + NARRATION_TRAILING_MS) k = sorted.length - 1;
    if (k < 0) continue;
    const to = /** @type {number} */ (order[k]);
    at[j] = to;
    pieces[to] = [pieces[to]?.[0] ?? start, end];
  }
  for (const [i, piece] of pieces.entries()) {
    if (!piece) continue;
    let text = '';
    let done = piece[0];
    for (const [start, end] of hidden) {
      if (end <= piece[0] || start >= piece[1]) continue;
      text += `${all.slice(done, Math.max(done, start))}[hidden]`;
      done = Math.min(end, piece[1]);
    }
    text = (text + all.slice(done, piece[1])).replace(/\n+/g, ' ').trim();
    if (text !== '') said[i] = capWords(hidePrivateText(text, redaction), MAX_SAID);
  }
  return { said, at };
}
