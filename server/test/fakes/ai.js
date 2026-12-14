// @ts-check
/**
 * FakeAI: the Workers AI binding for Whisper. Returns a fixed transcript shaped like
 * `@cf/openai/whisper-large-v3-turbo` output, or throws a daily-limit / generic error.
 */

export class FakeAI {
  constructor() {
    /** @type {{ model: string, input: any }[]} */
    this.calls = [];
    /** @type {'ok'|'limit'|'fail'|'empty'} */
    this.mode = 'ok';
    this.result = {
      transcription_info: { language: 'en', language_probability: 0.99, duration: 30, duration_after_vad: 28 },
      text: 'So today I am going to show you. First, open the R2 page.',
      word_count: 12,
      segments: [
        { start: 0.0, end: 2.4, text: ' So today I am going to show you.' },
        { start: 7.0, end: 9.8, text: ' First, open the R2 page.' },
      ],
      vtt: 'WEBVTT',
    };
  }

  /** @param {boolean} on */
  setLimit(on) {
    this.mode = on ? 'limit' : 'ok';
  }

  /** @param {string} model @param {any} input */
  async run(model, input) {
    this.calls.push({ model, input });
    if (this.mode === 'limit') {
      throw new Error('AiError: 4006: you have used up your daily free allocation of 10,000 neurons, please upgrade');
    }
    if (this.mode === 'fail') throw new Error('AiError: 3010: internal error');
    if (this.mode === 'empty') return { text: '', segments: [], transcription_info: { language: 'en' } };
    return structuredClone(this.result);
  }
}
