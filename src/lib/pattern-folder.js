// @ts-check
/**
 * The files of a Pattern folder: what "Save file > Pattern (folder)" downloads and what the copy
 * in the owner's folder holds, made in one place so both hide the same values.
 */

import { patternSteps, pictureOf, screenshotName, serializePattern } from './pattern.js';
import { renderPatternMarkdown } from './pattern-md.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */

/**
 * @param {VideoRecord} video
 * @param {StepRecord[]} steps Ordered, without deleted ones.
 * @param {import('./pattern.js').Pattern} pattern Built from the same steps.
 * @returns {{ texts: { path: string, text: string, type: string }[], pictures: { path: string, file: string }[] }}
 *   `file`: the picture's name in the recording's `steps/`. Pictures are named by position in the
 *   Pattern (trimmed-out steps and caused navigations are not in it).
 */
export function patternFolder(video, steps, pattern) {
  return {
    texts: [
      { path: 'pattern.md', text: renderPatternMarkdown(pattern), type: 'text/markdown' },
      { path: 'pattern.json', text: serializePattern(pattern), type: 'application/json' },
    ],
    pictures: patternSteps(video, steps).flatMap((step, i) => {
      const file = pictureOf(video, step);
      return file ? [{ path: screenshotName(i + 1), file }] : [];
    }),
  };
}
