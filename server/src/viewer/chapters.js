// @ts-check
/**
 * Chapters of a video link: one per section of its Pattern (`section` on a step, pattern-format.md).
 * Nothing is stored: the chapter list on the page and `GET /v/{slug}/chapters.vtt` are both made
 * from pattern.json when asked for.
 */

/**
 * @typedef {{ section: string|null, index: number, videoMs: number|null }} SectionStep the parts of a step that chapters need
 * @typedef {{ stepIndex: number, title: string, startMs: number, endMs: number }} Chapter
 */

/** A chapter starts this long before the step that opens the section, so the viewer sees the lead-in. */
export const CHAPTER_LEAD_MS = 1000;

/**
 * The chapters of a video: each section whose first step has a video time, in time order. A
 * chapter starts `CHAPTER_LEAD_MS` before that step (not before 0) and ends where the next one
 * starts, or at the video's end. Chapters that would start at the same instant keep the first, and
 * with a known duration a section that starts at or after the end (a trimmed video) is left out.
 * @param {SectionStep[]} steps
 * @param {number} durationMs
 * @returns {Chapter[]}
 */
export function chaptersFrom(steps, durationMs) {
  /** @type {Omit<Chapter, 'endMs'>[]} */
  const starts = [];
  for (const s of steps) {
    if (!s.section || s.videoMs === null) continue;
    const startMs = Math.max(0, s.videoMs - CHAPTER_LEAD_MS);
    if (durationMs > 0 && startMs >= durationMs) continue;
    starts.push({ stepIndex: s.index, title: s.section, startMs });
  }
  starts.sort((a, b) => a.startMs - b.startMs || a.stepIndex - b.stepIndex);
  const unique = starts.filter((c, i) => i === 0 || c.startMs > starts[i - 1].startMs);
  return unique.map((c, i) => {
    const next = i + 1 < unique.length ? unique[i + 1].startMs : durationMs;
    // A cue must end after it starts, even when the duration is unknown (0).
    return { ...c, endMs: next > c.startMs ? next : c.startMs + CHAPTER_LEAD_MS };
  });
}

/** "00:01:02.050". @param {number} ms */
export function vttTime(ms) {
  const t = Math.max(0, Math.round(ms));
  const h = String(Math.floor(t / 3600000)).padStart(2, '0');
  const m = String(Math.floor((t % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((t % 60000) / 1000)).padStart(2, '0');
  const f = String(t % 1000).padStart(3, '0');
  return `${h}:${m}:${s}.${f}`;
}

/**
 * Cue text: one line, and `& < >` written as WebVTT wants them (a `<` would start a tag).
 * @param {string} s
 */
function cueText(s) {
  return s.replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** @param {Chapter[]} chapters */
export function chaptersVtt(chapters) {
  const cues = chapters.map((c, i) => `${i + 1}\n${vttTime(c.startMs)} --> ${vttTime(c.endMs)}\n${cueText(c.title)}\n`);
  return `WEBVTT\n\n${cues.join('\n')}`;
}
