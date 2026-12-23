// @ts-check
/**
 * Speech to text behind one small interface, so tests (and `wrangler dev` without an account)
 * can use a fake binding. Workers AI model: Whisper large v3 turbo (contracts 10.6).
 */
import { base64 } from './crypto.js';

export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

/** The daily free allocation is used up. */
export class AiLimitError extends Error {
  constructor() {
    super('daily allocation reached');
    this.name = 'AiLimitError';
  }
}

/** Any other Workers AI failure. */
export class AiFailedError extends Error {
  constructor() {
    super('transcription failed');
    this.name = 'AiFailedError';
  }
}

/**
 * @typedef {{ language: string, text: string, segments: { start: number, end: number, text: string }[] }} AiTranscript
 */

/** A silence this long always starts a new cue. */
const PAUSE_S = 1;
/** After the end of a sentence a shorter silence is enough, or none once the cue is this long. */
const SENTENCE_PAUSE_S = 0.3;
const LONG_CUE_S = 5;
const SENTENCE_END = /[.!?\u2026\u3002\uff01\uff1f]["'\u201d\u2019)\]]*$/;
const ABBREVIATION = /(?:^|\s)(?:[A-Za-z]|Mr|Mrs|Ms|Dr|St|No|vs|etc|e\.g|i\.e)\.$/;

/** @param {string} s */
const squash = (s) => s.replace(/\s+/g, '');

/**
 * Whisper sometimes gives one segment for several sentences, seconds of silence included. Its word
 * times (`segments[].words`) say where to split it: at a pause, and at the end of a sentence.
 * A segment without usable words (missing, bad times, or not the segment's text) stays whole.
 * @param {{ start: number, end: number, text: string, words?: unknown }} s
 * @returns {{ start: number, end: number, text: string }[]}
 */
function splitSegment(s) {
  const whole = [{ start: s.start, end: s.end, text: s.text }];
  const words = /** @type {{ word: string, start: number, end: number }[]} */ (Array.isArray(s.words) ? s.words : []);
  let last = 0;
  for (const w of words) {
    if (!w || typeof w.word !== 'string' || !(w.start >= last) || !(w.end >= w.start)) return whole;
    last = w.start;
  }
  if (squash(words.map((w) => w.word).join('')) !== squash(s.text)) return whole;
  const parts = [];
  /** @type {{ start: number, end: number, text: string }|null} */
  let part = null;
  for (const w of words) {
    if (part) {
      const gap = w.start - part.end;
      const ended = SENTENCE_END.test(part.text) && !ABBREVIATION.test(part.text) && /^\s/.test(w.word);
      if (gap >= PAUSE_S || (ended && (gap >= SENTENCE_PAUSE_S || part.end - part.start >= LONG_CUE_S))) part = null;
    }
    if (part) {
      part.text += w.word;
      part.end = w.end;
    } else {
      part = { start: w.start, end: w.end, text: w.word };
      parts.push(part);
    }
  }
  return parts;
}

/**
 * @param {import('./types.js').Ai|undefined} ai the AI binding
 * @param {Uint8Array} wav 16 kHz mono PCM WAV
 * @returns {Promise<AiTranscript>}
 */
export async function transcribe(ai, wav) {
  if (!ai || typeof ai.run !== 'function') throw new AiFailedError();
  let out;
  try {
    out = await ai.run(WHISPER_MODEL, { audio: base64(wav), task: 'transcribe', vad_filter: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/daily (free )?allocation|neurons|\b4006\b/i.test(msg)) throw new AiLimitError();
    throw new AiFailedError();
  }
  if (!out || typeof out !== 'object') throw new AiFailedError();
  const segments = Array.isArray(out.segments)
    ? out.segments
        .filter((s) => s && typeof s.start === 'number' && typeof s.end === 'number' && typeof s.text === 'string')
        .flatMap(splitSegment)
    : [];
  const info = out.transcription_info;
  const language = info && typeof info.language === 'string' ? info.language.slice(0, 16) : 'en';
  return { language, text: typeof out.text === 'string' ? out.text : '', segments };
}
