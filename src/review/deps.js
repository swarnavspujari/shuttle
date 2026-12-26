// @ts-check
/**
 * The one seam between the review and library pages and the modules other builders own
 * (docs/contracts.md 16.5 B4 UI helpers, 16.6 B6 `src/lib`, 16.7 `src/net`, 17 B2 store).
 *
 * Every other file in src/review/ and src/library/ imports those modules only through here, with
 * the types below. Typecheck compares them with the real modules; fix any difference here, in one
 * place.
 */

import * as editsModule from '../lib/edits.js';
import * as timeModule from '../lib/time.js';
import * as transcriptModule from '../lib/transcript.js';
import * as passwordModule from '../lib/password.js';
import * as namesModule from '../lib/names.js';
import * as patternModule from '../lib/pattern.js';
import * as patternMdModule from '../lib/pattern-md.js';
import * as aiTextModule from '../lib/ai-text.js';
import * as instructionsModule from '../lib/instructions.js';
import * as waveformModule from '../lib/waveform.js';
import * as sendStateModule from '../lib/send-state.js';
import * as apiModule from '../net/api.js';
import * as opfsModule from '../store/opfs.js';
import * as dbModule from '../store/db.js';
import * as domModule from '../ui/dom.js';
import * as iconModule from '../ui/icon.js';
import * as liveModule from '../ui/live.js';
import * as toastModule from '../ui/toast.js';
import * as dialogModule from '../ui/dialog.js';
import * as sheetModule from '../ui/sheet.js';
import * as menuModule from '../ui/menu.js';
import * as clipboardModule from '../ui/clipboard.js';

/** @typedef {import('../shared/types.js').Edits} Edits */
/** @typedef {import('../shared/types.js').Range} Range */
/** @typedef {import('../shared/types.js').Transcript} Transcript */
/** @typedef {import('../shared/types.js').TranscriptSegment} TranscriptSegment */
/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').StepRecord} StepRecord */
/** @typedef {import('../shared/types.js').SegmentRecord} SegmentRecord */
/** @typedef {import('../shared/types.js').VideoPatch} VideoPatch */
/** @typedef {import('../shared/types.js').VideoInfo} VideoInfo */
/** @typedef {import('../shared/types.js').Job} Job */
/** @typedef {import('../lib/pattern.js').Pattern} Pattern */
/** @typedef {{ salt: string, iterations: number, key: string }} LinkKey */

/**
 * @typedef {Object} EditsLib
 * @property {Edits} EMPTY_EDITS
 * @property {(e: Edits, durationMs: number) => Edits} normalizeEdits
 * @property {(e: Edits, durationMs: number) => Range[]} keptRanges
 * @property {(e: Edits, durationMs: number) => number} editedDuration
 * @property {(ms: number, e: Edits, durationMs: number) => number|null} toEdited
 * @property {(ms: number, e: Edits, durationMs: number) => number} toOriginal
 * @property {(e: Edits) => boolean} hasChanges
 * @property {(e: Edits) => boolean} hasCuts
 * @property {(e: Edits, ms: number, durationMs: number) => Edits} setTrimStart
 * @property {(e: Edits, ms: number, durationMs: number) => Edits} setTrimEnd
 * @property {(e: Edits, range: Range, durationMs: number) => Edits} addCut
 * @property {(e: Edits, index: number) => Edits} removeCut
 */
/**
 * @typedef {Object} TimeLib
 * @property {(ms: number) => string} formatDuration
 * @property {(ms: number) => string} formatClock
 * @property {(n: number) => string} formatBytes
 * @property {(epochMs: number, nowMs: number, locale?: string) => string} formatDate
 * @property {(nowMs: number) => number} nextUtcMidnight
 * @property {(preset: 'never'|'1d'|'7d'|'30d', nowMs: number) => string|null} addExpiry
 */
/**
 * @typedef {Object} TranscriptLib
 * @property {(segs: TranscriptSegment[], durationMs: number) => Transcript} stitchSegments
 * @property {(t: Transcript, e: Edits, durationMs: number) => Transcript} mapTranscript
 * @property {(t: Transcript) => string} toVtt
 * @property {(t: Transcript) => string} toPlainText
 * @property {(t: Transcript, q: string) => { cueIndex: number, start: number, end: number }[]} searchTranscript
 * @property {(text: string, redaction?: { hideEmails?: boolean, words?: string[] }) => string} hidePrivateText
 * @property {(t: Transcript, ms: number) => number} activeCueIndex
 */
/**
 * @typedef {Object} PasswordLib
 * @property {(randomBytes: (n: number) => Uint8Array) => string} generatePassword
 * @property {(p: string) => string} formatPassword
 * @property {(p: string) => string} normalizePassword
 * @property {(password: string, saltBytes: Uint8Array, iterations: number, subtle: SubtleCrypto) => Promise<LinkKey>} deriveLinkKey
 */
/**
 * @typedef {Object} PatternLib
 * @property {(o: { video: VideoRecord, steps: StepRecord[], title: string, createdAt: string,
 *   appVersion: string, browser: string, link?: string|null, durationMs: number, goal?: string,
 *   transcript?: Transcript|null, redaction?: { hideEmails?: boolean, words?: string[] } }) => Pattern} buildPattern
 * @property {(p: Pattern) => string} serializePattern
 * @property {(index: number) => string} screenshotName
 * @property {(video: VideoRecord, steps: StepRecord[]) => StepRecord[]} patternSteps The steps of
 *   the Pattern in order (position i is step i + 1 and its picture).
 * @property {(video: VideoRecord, steps: StepRecord[]) => StepRecord[]} keptSteps The steps outside the trimmed and cut parts.
 * @property {(video: VideoRecord, step: StepRecord) => string|null} pictureOf The step's picture, unless its moment was cut.
 * @property {(video: VideoRecord) => boolean} isBugReport The recording has a Pattern also without steps.
 * @property {(step: StepRecord, edits: Edits, durationMs: number) => number|null} stepVideoMs A kept step's time in the edited video.
 */
/**
 * @typedef {Object} Api Contracts 16.7 (the calls these pages make).
 * @property {string} origin The server origin; a server link is used only when it is on this origin.
 * @property {(id: string) => Promise<VideoInfo>} getVideo
 * @property {(cursor?: string|null) => Promise<{ videos: VideoInfo[], nextCursor: string|null }>} listVideos
 * @property {(id: string, patch: Record<string, unknown>) => Promise<VideoInfo>} updateVideo
 * @property {(id: string) => Promise<VideoInfo>} revoke
 * @property {(id: string) => Promise<VideoInfo>} newLink
 * @property {(id: string, o: { mimeType: 'video/mp4'|'video/webm', hidePrevious: boolean }) => Promise<{ uploadId: string, partSize: number }>} startUpload
 * @property {(id: string, uploadId: string) => Promise<void>} abortUpload
 */
/**
 * @typedef {Object} StoreDb Contracts 17, B2 "Provides".
 * @property {(id: string) => Promise<VideoRecord|null>} getVideo
 * @property {(id: string, fn: (rec: VideoRecord) => VideoRecord) => Promise<VideoRecord>} updateVideo
 * @property {() => Promise<VideoRecord[]>} listVideos
 * @property {(videoId: string) => Promise<StepRecord[]>} getSteps
 * @property {(rec: StepRecord) => Promise<void>} putStep
 * @property {(id: string, fn: (rec: StepRecord) => StepRecord) => Promise<StepRecord>} updateStep
 * @property {(id: string) => Promise<void>} deleteStep
 * @property {(videoId: string, keep?: (rec: StepRecord) => boolean) => Promise<StepRecord[]>} takeDeletedSteps
 * @property {(videoId: string) => Promise<SegmentRecord[]>} getSegments
 * @property {(videoId: string, patch: VideoPatch) => Promise<void>} queuePatch
 * @property {(videoId?: string) => Promise<Job[]>} listJobs
 */
/**
 * @typedef {Object} StoreOpfs Contracts 8.4.
 * @property {(videoId: string, name: string) => Promise<File|null>} getFile
 * @property {(videoId: string, name: string, blob: Blob) => Promise<void>} writeFile
 * @property {(videoId: string, name: string) => Promise<void>} deleteFile
 */
/**
 * @typedef {Object} Ui Contracts 16.5.
 * @property {(tag: string, attrs?: Record<string, string|boolean|EventListener|null|undefined>, ...children: (Node|string|null|undefined|false)[]) => HTMLElement} h
 * @property {(name: string, opts?: { label?: string, size?: 16|20|24 }) => HTMLSpanElement} icon
 * @property {(text: string, opts?: { assertive?: boolean }) => void} announce
 * @property {(text: string, opts?: { action?: { label: string, onClick: () => void }, timeoutMs?: number }) => void} showToast
 * @property {(o: { title: string, body: string, confirmLabel: string, cancelLabel: string, danger?: boolean }) => Promise<boolean>} confirmDialog
 * @property {(content: HTMLElement, o: { title: string, returnFocus: HTMLElement, onClose?: () => void }) => { close(): void }} openSheet
 * @property {(anchor: HTMLElement, items: { label: string, icon?: string, onSelect: () => void, disabled?: boolean, danger?: boolean }[]) => void} openMenu
 * @property {(text: string) => Promise<boolean>} copyText
 */

/** @type {EditsLib} */
export const edits = editsModule;
/** @type {TimeLib} */
export const time = timeModule;
/** @type {TranscriptLib} */
export const transcripts = transcriptModule;
/** @type {PasswordLib} */
export const passwords = passwordModule;
/** @type {{ safeFileName: (s: string) => string }} */
export const names = namesModule;
/** @type {PatternLib} */
export const patterns = patternModule;
/** @type {{ renderPatternMarkdown: (p: Pattern) => string }} */
export const patternMd = patternMdModule;
/** @type {{ renderAiText: (p: Pattern|null, o: { title: string, createdAt: string|number, durationMs: number,
 *   transcript: Transcript|null, link: string|null, filesBase: string|null,
 *   viewport?: { width: number, height: number }|null, locked?: boolean }) => string }} */
export const aiText = aiTextModule;
/** @type {{ kindWord: (role: string) => string, writeInstruction: (step: any) => string }} */
export const instructions = instructionsModule;
/** @type {{ peaksToPath: (peaks: Float32Array, width: number, height: number) => string }} */
export const waveform = waveformModule;
/** @type {{ sendState: typeof sendStateModule.sendState, sendProblem: typeof sendStateModule.sendProblem, linkReady: typeof sendStateModule.linkReady, removalState: typeof sendStateModule.removalState, removalText: typeof sendStateModule.removalText, hasUnsent: typeof sendStateModule.hasUnsent }} */
export const sending = sendStateModule;
/** @type {{ getApi: () => Promise<Api|null> }} */
export const net = apiModule;
/** @type {StoreDb} */
export const db = /** @type {StoreDb} */ (/** @type {unknown} */ (dbModule));
/** @type {StoreOpfs} */
export const opfs = opfsModule;
/** @type {Ui} */
export const ui = {
  // Skips empty children and attributes, so callers can write `cond && child`.
  h: (tag, attrs = {}, ...children) =>
    domModule.h(
      tag,
      Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== null && v !== undefined)),
      ...children.filter((c) => c !== null && c !== undefined && c !== false),
    ),
  icon: iconModule.icon,
  announce: liveModule.announce,
  showToast: toastModule.showToast,
  confirmDialog: dialogModule.confirmDialog,
  openSheet: sheetModule.openSheet,
  openMenu: menuModule.openMenu,
  copyText: clipboardModule.copyText,
};
