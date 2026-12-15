// @ts-check
/**
 * "Save file": the edited video, the Pattern folder and the captions, saved with
 * chrome.downloads into Downloads/Shuttle/ (contracts 17 B5, screens.md 6.1, S-07).
 *
 * The video file is `final.*`, which is the edited render (cut parts are not in it). While
 * `final.*` does not match the newest edits, the page offers no video file (screens.md 6.1:
 * "Preparing your video…").
 */

import { extensionOf, finalContainer } from '../lib/containers.js';
import { serverLinkOrNull } from '../lib/urls.js';
import { aiText, db, edits, names, opfs, patternMd, patterns, transcripts, ui } from './deps.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */
/** @typedef {import('../shared/types.js').Transcript} Transcript */

const FOLDER = 'Shuttle';

/**
 * The extension of the saved video: that of `final.*`, which can differ from the original's
 * (H.264 recorded in WebM is tidied into MP4).
 * @param {VideoRecord} video
 * @returns {'mp4'|'webm'}
 */
export function videoExtension(video) {
  return extensionOf(finalContainer(video));
}

/**
 * True when `final.*` is the file of the newest edits (so "Video" can be saved).
 * @param {VideoRecord} video
 * @returns {boolean}
 */
export function finalIsCurrent(video) {
  return video.finalEditsVersion >= 0 && video.finalEditsVersion === video.editsVersion;
}

/** @param {VideoRecord} video @returns {string} */
export function safeTitle(video) {
  return names.safeFileName(video.title || 'Shuttle video');
}

/**
 * Starts one download and resolves when Chrome finished or interrupted it.
 * @param {Blob} blob
 * @param {string} filename Relative to Downloads.
 * @returns {Promise<boolean>} true when the file was saved completely.
 */
function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve) => {
    /** @type {number|null} */
    let id = null;
    /** @param {chrome.downloads.DownloadDelta} delta */
    const onChanged = (delta) => {
      if (delta.id !== id || !delta.state?.current) return;
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
        chrome.downloads.onChanged.removeListener(onChanged);
        URL.revokeObjectURL(url);
        resolve(delta.state.current === 'complete');
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads
      .download({ url, filename, conflictAction: 'uniquify', saveAs: false })
      .then((downloadId) => {
        id = downloadId;
      })
      .catch(() => {
        chrome.downloads.onChanged.removeListener(onChanged);
        URL.revokeObjectURL(url);
        resolve(false);
      });
  });
}

/**
 * @param {() => Promise<boolean>} run
 * @param {string} doneText
 */
async function withToasts(run, doneText) {
  const ok = await run().catch(() => false);
  if (ok) ui.showToast(doneText);
  else {
    ui.showToast("The file didn't finish saving. Try again.", {
      action: { label: 'Try again', onClick: () => void withToasts(run, doneText) },
    });
  }
}

/**
 * Saves the edited video as Downloads/Shuttle/{title}.{ext}.
 * @param {VideoRecord} video
 */
export async function saveVideoFile(video) {
  const ext = videoExtension(video);
  await withToasts(async () => {
    const file = await opfs.getFile(video.id, `final.${ext}`);
    if (!file) return false;
    return download(file, `${FOLDER}/${safeTitle(video)}.${ext}`);
  }, 'Saved to Downloads/Shuttle');
}

/**
 * Builds the Pattern of a video from its stored steps.
 * @param {VideoRecord} video
 * @param {StepRecord[]} steps Ordered, without deleted ones.
 * @returns {import('../lib/pattern.js').Pattern}
 */
export function buildPatternFor(video, steps) {
  const durationMs = video.kind === 'video' ? edits.editedDuration(video.edits, video.durationMs) : null;
  return patterns.buildPattern({
    video,
    steps,
    title: video.title,
    goal: video.goal ?? '',
    createdAt: new Date(video.createdAt).toISOString(),
    appVersion: chrome.runtime.getManifest().version,
    browser: browserName(),
    link: video.remote && !video.remote.revoked ? serverLinkOrNull(video.remote.link, video.remote.origin) : null,
    durationMs: durationMs ?? 0,
  });
}

/** @returns {string} "Chrome 131". */
function browserName() {
  const brands = /** @type {{ brands?: { brand: string, version: string }[] }} */ (
    /** @type {any} */ (navigator).userAgentData ?? {}
  ).brands;
  const chrome = brands?.find((b) => b.brand === 'Google Chrome' || b.brand === 'Chromium');
  return chrome ? `Chrome ${chrome.version}` : 'Chrome';
}

/**
 * Saves Downloads/Shuttle/{title}/pattern.md, pattern.json and steps/step-NN.webp.
 * @param {VideoRecord} video
 */
export async function savePatternFolder(video) {
  const dir = `${FOLDER}/${safeTitle(video)}`;
  await withToasts(async () => {
    const steps = await db.getSteps(video.id);
    const pattern = buildPatternFor(video, steps);
    // Named by position in the Pattern (trimmed-out steps and caused navigations are not in it).
    const listed = patterns.patternSteps(video, steps);
    const results = [
      await download(
        new Blob([patternMd.renderPatternMarkdown(pattern)], { type: 'text/markdown' }),
        `${dir}/pattern.md`,
      ),
      await download(
        new Blob([patterns.serializePattern(pattern)], { type: 'application/json' }),
        `${dir}/pattern.json`,
      ),
    ];
    for (const [i, step] of listed.entries()) {
      if (!step.shotFile) continue;
      const shot = await opfs.getFile(video.id, `steps/${step.shotFile}`);
      if (shot) results.push(await download(shot, `${dir}/${patterns.screenshotName(i + 1)}`));
    }
    return results.every(Boolean);
  }, `Pattern saved to Downloads/Shuttle/${safeTitle(video)}`);
}

/**
 * Saves the captions of the edited video as Downloads/Shuttle/{title}.vtt.
 * @param {VideoRecord} video
 * @param {Transcript} transcript Already in edited time.
 */
export async function saveCaptions(video, transcript) {
  await withToasts(
    () =>
      download(
        new Blob([transcripts.toVtt(transcript)], { type: 'text/vtt' }),
        `${FOLDER}/${safeTitle(video)}.vtt`,
      ),
    'Saved to Downloads/Shuttle',
  );
}

/**
 * The text for "Copy for AI" (pattern-format 4).
 * @param {VideoRecord} video
 * @param {StepRecord[]} steps
 * @param {Transcript|null} transcript In edited time.
 * @returns {string}
 */
export function textForAi(video, steps, transcript) {
  const pattern = steps.length > 0 ? buildPatternFor(video, steps) : null;
  const link = video.remote && !video.remote.revoked ? serverLinkOrNull(video.remote.link, video.remote.origin) : null;
  return aiText.renderAiText(pattern, {
    title: video.title,
    createdAt: video.createdAt,
    durationMs: edits.editedDuration(video.edits, video.durationMs),
    transcript,
    link,
    filesBase: link,
    viewport: video.viewport,
    // A link with a password: an agent cannot open the files behind it (the link's ai.md says the same).
    locked: Boolean(link && video.remote?.hasPassword),
  });
}

/**
 * The same "Copy for AI" text for a video that is not open (the library), built from what is
 * stored: its steps and its transcript in edited time.
 * @param {VideoRecord} video
 * @returns {Promise<{ text: string, stepCount: number, hasWords: boolean }>}
 */
export async function storedTextForAi(video) {
  const steps = await db.getSteps(video.id);
  const segs = (await db.getSegments(video.id)).map((s) => s.result).filter((r) => r !== null);
  const d = video.durationMs;
  const raw = segs.length > 0 ? transcripts.stitchSegments(/** @type {any} */ (segs), d) : null;
  const transcript = raw ? transcripts.mapTranscript(raw, edits.normalizeEdits(video.edits, d), d) : null;
  return {
    text: textForAi(video, steps, transcript),
    stepCount: aiStepCount(video, steps),
    hasWords: !!transcript && transcript.cues.length > 0,
  };
}

/**
 * How many steps the "Copy for AI" text has (steps cut out by the edits and navigations a step
 * caused are not steps of the Pattern), for the toast that says what was copied.
 * @param {VideoRecord} video
 * @param {StepRecord[]} steps
 * @returns {number}
 */
export function aiStepCount(video, steps) {
  return patterns.patternSteps(video, steps).length;
}

/**
 * The toast after "Copy for AI" (screens.md 6.5), or null when there was nothing to copy.
 * @param {number} stepCount
 * @param {boolean} hasWords
 * @returns {string|null}
 */
export function copiedForAiText(stepCount, hasWords) {
  if (stepCount === 0 && !hasWords) return null;
  const steps = `${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`;
  const what = stepCount > 0 && hasWords ? `${steps} and the transcript` : stepCount > 0 ? steps : 'the transcript';
  return `Copied for AI: ${what}. Paste it into your AI.`;
}
