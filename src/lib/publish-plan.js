// @ts-check
/**
 * What the `publish` job has to send again (contracts 9.3): the Pattern files, and the step
 * pictures. Pure, so a test can say what makes each one go. The pictures are the heavy part: they
 * are sent again only when the steps themselves changed, not when only the narration or the
 * "hide" settings did.
 *
 * @typedef {import('../shared/types.js').Transcript} Transcript
 */

/**
 * @param {Transcript|null|undefined} t The transcript in edited time.
 * @returns {string} "" without cues, else the cue count and the end of the last cue: a transcript
 *   that arrives, grows or is mapped again after an edit changes it.
 */
export function narrationKey(t) {
  const last = t?.cues[t.cues.length - 1];
  return t && last ? `${t.cues.length}:${last.endMs}` : '';
}

/**
 * @param {{ hideEmails: boolean, words: string[] }} settings The "hide" settings that decide what
 *   is hidden in `said`, `note` and `section`, in a bug report and in a typed "Done when".
 * @returns {string} A short fingerprint (not the words): it changes when the settings do.
 */
export function redactionKey({ hideEmails, words }) {
  const text = JSON.stringify([Boolean(hideEmails), words.map((w) => w.trim().toLowerCase()).filter(Boolean).sort()]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * @typedef {Object} SentState What the last `publish` recorded.
 * @property {number} patternVersion `sentPatternVersion` of the video.
 * @property {number} steps `remote.sentSteps`.
 * @property {string} edits `remote.sentStepsEdits`.
 * @property {string} text `remote.sentText` (title, goal, link, password, bug report, "Done when").
 * @property {string} narration `remote.sentTranscript`.
 * @property {string|undefined} redaction `remote.sentRedaction` (missing: sent by an older version).
 */

/**
 * @param {SentState} sent
 * @param {SentState} now What the video is like now (`patternVersion` is its `patternVersion`).
 * @returns {{ pictures: boolean, pattern: boolean }} `pictures`: the steps changed (the Pattern
 *   files and the pictures go again). `pattern`: the Pattern files go again; true too when only the
 *   narration or the "hide" settings changed.
 */
export function publishPlan(sent, now) {
  const pictures =
    sent.patternVersion !== now.patternVersion || sent.steps !== now.steps || sent.edits !== now.edits || sent.text !== now.text;
  const pattern = pictures || sent.narration !== now.narration || sent.redaction !== now.redaction;
  return { pictures, pattern };
}
