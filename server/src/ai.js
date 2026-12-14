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
        .map((s) => ({ start: s.start, end: s.end, text: s.text }))
    : [];
  const info = out.transcription_info;
  const language = info && typeof info.language === 'string' ? info.language.slice(0, 16) : 'en';
  return { language, text: typeof out.text === 'string' ? out.text : '', segments };
}
