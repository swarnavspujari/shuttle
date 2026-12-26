// @ts-check
/**
 * Shared JSDoc typedefs (sections 3.2, 5.4, 7.2, 8.3, 9.4, 9.6 and 16.2 of docs/contracts.md).
 * This file has no code. Other files use a type with
 * `/** @typedef {import('../shared/types.js').RecState} RecState *\/`.
 */

/** @typedef {'tab'|'screen'|'camera'} CaptureSource */
/** @typedef {'standard'|'high'|'highest'} Quality */
/** @typedef {'top-left'|'top-right'|'bottom-left'|'bottom-right'} BubbleCorner */
/** @typedef {'S'|'M'|'L'} BubbleSize */

/**
 * @typedef {Object} RecOptions
 * @property {'video'|'steps'} kind
 * @property {CaptureSource|null} source null for kind 'steps'
 * @property {boolean} camera
 * @property {string|null} cameraDeviceId
 * @property {boolean} mic
 * @property {string|null} micDeviceId
 * @property {boolean} tabAudio
 * @property {boolean} captureSteps
 * @property {Quality} quality
 * @property {boolean} countdown
 * @property {boolean} keepHere Nothing of this recording goes to the server (popup, "Keep on this computer").
 */

/**
 * @typedef {Object} RecExtras What the recorder needs from the settings it cannot read itself
 *   (the offscreen document has no `chrome.storage`); sent with `off/rec-begin`.
 * @property {boolean} hideEmails Step capture: hide email addresses.
 * @property {string[]} words Step capture: words that mark private fields.
 * @property {string|null} expiresAt Link expiry for the server video (from `settings.linkExpiry`).
 * @property {boolean} allowDownload Link download switch (from `settings.linkDownload`).
 */

/** @typedef {'stopped'|'tab-closed'|'source-ended'|'limit'|'disk-low'} StopReason */
/** @typedef {'none'|'connecting'|'sending'|'offline'|'full'|'auth'} ServerState */

/**
 * @typedef {Object} RecState Value of `chrome.storage.session` key `rec` (null when idle).
 * @property {string} sessionId UUID v4
 * @property {string} videoId 'v_' + 22 base64url
 * @property {'video'|'steps'} kind
 * @property {CaptureSource|null} source null for kind 'steps'
 * @property {'starting'|'countdown'|'recording'|'paused'|'stopping'|'stopped'} state
 * @property {number|null} tabId
 * @property {number|null} windowId
 * @property {number} startedAt epoch ms when 'recording' was first entered (0 before)
 * @property {number} activeMs recorded time up to clockAt (paused time excluded)
 * @property {number} clockAt epoch ms of the last activeMs update
 * @property {number} limitMs
 * @property {boolean} micOn
 * @property {boolean} micMuted
 * @property {boolean} cameraOn
 * @property {boolean} cameraHidden
 * @property {boolean} captureSteps
 * @property {number} stepCount
 * @property {ServerState} server
 * @property {string|null} link
 * @property {StopReason|null} stopReason
 * @property {'disk-low'|'last-5-min'|null} warning
 */

/** @typedef {'pause'|'resume'|'stop'|'restart'|'discard'|'mute'|'unmute'|'camera-hide'|'camera-show'} Command */

/**
 * @typedef {'create-remote'|'finish-live'|'tidy'|'render'|'send-final'|'transcribe'|'stitch'
 *   |'publish'|'patch'|'delete-remote'} JobType
 */

/**
 * @typedef {Object} Job
 * @property {string} id `${videoId}:${type}` or `${videoId}:transcribe:${n}`
 * @property {string} videoId
 * @property {JobType} type
 * @property {'pending'|'running'|'waiting'|'failed'|'done'} state
 * @property {number} attempts
 * @property {number} runAfter epoch ms
 * @property {number} version
 * @property {{ code: string, message: string }|null} error
 * @property {boolean} [first] Runs before the transcript parts.
 * @property {string} [origin] `delete-remote`: the server that has the copy (another server's "not
 *   found" would say nothing about it). `create-remote`: the server that "Send link" was asked for.
 */

/**
 * @typedef {Object} JobProgress Value of `chrome.storage.session` key `progress`, per video.
 * @property {{ sentBytes: number, totalBytes: number }|null} sending
 * @property {boolean} preparing
 * @property {{ done: number, total: number, state: 'running'|'limit'|'failed'|'done'|'none',
 *   retryAt: number|null }|null} transcript
 * @property {'idle'|'saving'|'saved'|'failed'} edit
 * @property {ServerState} server
 * @property {'none'|'removing'|'waiting'} removal A server copy that still has to be deleted (send-state.js).
 * @property {string|null} link
 */

/** @typedef {'password'|'card'|'code'|'secret'|'email'|'custom'|'private-field'} RedactedKind */

/**
 * A selector as in pattern-format 1.4. Candidates (before ranking) also carry `matches` and,
 * when `matches > 1`, `nth`.
 * @typedef {Object} Selector
 * @property {'role'|'testid'|'label'|'id'|'text'|'css'|'xpath'} kind
 * @property {number} [matches]
 * @property {number} [nth]
 * @property {string} [role]
 * @property {string} [name]
 * @property {string} [attribute]
 * @property {string} [value]
 * @property {string} [css]
 * @property {string} [xpath]
 * @property {boolean} [exact]
 */
/** @typedef {Selector} SelectorCandidate */

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/**
 * @typedef {Object} TargetInfo
 * @property {string} role
 * @property {string} name
 * @property {string} tag
 * @property {string|null} text
 * @property {string|null} label
 * @property {string|null} placeholder
 * @property {string|null} inputType
 * @property {Rect} bbox
 * @property {boolean} inShadowDom
 * @property {SelectorCandidate[]} candidates
 */

/**
 * @typedef {Object} StepEvent Built in src/page/steps-core.js; values are already hidden there.
 * @property {'click'|'type'|'select'|'check'|'uncheck'|'press'|'navigate'} action
 * @property {number} atMs When it happened (epoch ms); `type`: when typing in the field began.
 * @property {number} [doneAtMs] `type`: the last input in the field (epoch ms).
 * @property {{ url: string, title: string }} page
 * @property {{ url: string, selectors: SelectorCandidate[] }[]|null} frame
 * @property {TargetInfo|null} target
 * @property {string|null} value
 * @property {string|null} key
 * @property {RedactedKind|null} redactedKind
 * @property {Rect[]} privateRects
 * @property {{ width: number, height: number, devicePixelRatio: number }} viewport
 */

/**
 * @typedef {Object} Step A pattern step (docs/product/pattern-format.md 1.2). The exact shape is
 *   owned by src/lib/pattern.js; this open type lets callers pass steps around.
 * @property {number} index
 * @property {string} id
 * @property {StepEvent['action']} action
 * @property {string} instruction
 */
/** @typedef {Record<string, any>} Pattern A pattern.json object (pattern-format 1.1). */

/** @typedef {{ startMs: number, endMs: number, text: string }} Cue */
/** @typedef {{ startMs: number, endMs: number }} Range */
/**
 * @typedef {Object} TranscriptSegment
 * @property {number} n
 * @property {number} startMs
 * @property {number} durationMs
 * @property {string} language
 * @property {string} text
 * @property {Cue[]} cues cue times absolute in original time
 */
/**
 * @typedef {Object} Transcript
 * @property {1} version
 * @property {string} language
 * @property {number} durationMs
 * @property {Cue[]} cues
 */

/**
 * @typedef {Object} Edits
 * @property {number} trimStartMs
 * @property {number|null} trimEndMs
 * @property {Range[]} cuts
 */

/**
 * @typedef {Object} VideoRecord Row of the IndexedDB store `videos` (section 8.3).
 * @property {string} id
 * @property {'video'|'steps'} kind
 * @property {CaptureSource|null} source
 * @property {string} title
 * @property {boolean} titleEdited
 * @property {string} [goal] What the video shows how to do, one line, written by the author on the
 *   Steps tab (the Pattern's `goal`; empty or missing means the title).
 * @property {string} [doneWhen] The author's "Done when" (the Pattern's `expectedResult`), one line;
 *   empty or missing means the automatic text.
 * @property {{ on: boolean, expected: string, actual: string }} [bugReport] The recording is a bug
 *   report (`on`): "What I expected" and "What happened instead", as typed. Turned off, the texts
 *   stay here and nothing of them is published. Missing: a guide.
 * @property {number} createdAt
 * @property {boolean} [withServer] A server was set up when the recording started, so it is sent by
 *   itself, also after a crash. Missing: recorded by 0.3.0 or before (not known).
 * @property {boolean} [keepHere] The owner keeps it on this computer: recorded with "Keep on this
 *   computer", removed from the server, or its send cancelled. No job may send any of it (tasks.js);
 *   only "Send link" clears it.
 * @property {'recording'|'recovered'|'ready'|'failed'} state `failed`: nothing could be saved
 *   (an empty or unreadable file); the review page says so and offers Delete.
 * @property {StopReason|null} stopReason
 * @property {string[]} warnings
 * @property {string|null} mimeType Container of `original.*`.
 * @property {'video/mp4'|'video/webm'|null} [finalMimeType] Container of `final.*` (missing:
 *   the original's container; see src/lib/containers.js).
 * @property {number} durationMs
 * @property {number} width
 * @property {number} height
 * @property {number} bytes
 * @property {Edits} edits
 * @property {number} editsVersion
 * @property {number} finalEditsVersion -1 when there is no final file
 * @property {{ width: number, height: number, devicePixelRatio: number }|null} viewport
 * @property {{ origin: string, slug: string, link: string, liveUploadId: string|null,
 *   finalUploadId: string|null, sentEditsVersion: number, hasPassword: boolean,
 *   expiresAt: string|null, allowDownload: boolean, revoked: boolean,
 *   viewCount: number, partSize?: number, sentSteps?: number, triedSteps?: number,
 *   sentReport?: boolean, triedReport?: boolean,
 *   hide?: { uploadId: string|null, minVersion: number }|null }|null} remote `partSize`: of the
 *   live upload, as the server answered (resuming it after Stop or a crash needs the same part
 *   size). `hide`: the link is hidden ("almost ready") because an edit removes a part the served
 *   copy still shows (T-15): `uploadId` is the upload opened with `hidePrevious` (null until one
 *   could be opened); only a final file of `editsVersion` >= `minVersion` may replace the copy.
 *   `sentSteps`: steps of the last publish that finished. `triedSteps`: while a publish has not
 *   finished, the highest step position that may have a picture on the server; 0 after one that
 *   finished; missing on a link made before 0.3.1. `sentReport`, `triedReport`: the same for a bug
 *   report, whose Pattern is sent also without steps.
 * @property {{ wanted: boolean, done: number, total: number,
 *   state: 'none'|'running'|'limit'|'failed'|'done' }} transcript
 * @property {number} patternVersion
 * @property {number} sentPatternVersion
 * @property {boolean} [cutNoticeShown] The review page said once that people who opened the link
 *   before the first trim may have seen the whole video.
 * @property {boolean} [removedNoticeShown] The review page said once that the server removed the
 *   video file to save space, so edits stay on this computer (contracts 10.8).
 */

/**
 * @typedef {Object} StepRecord Row of the store `steps`: the pattern Step fields minus `index`
 *   and `screenshot` (see pattern-format 1.2), plus the fields below.
 * @property {string} id
 * @property {string} videoId
 * @property {number} order
 * @property {string|null} shotFile
 * @property {number} [doneMs] When it really happened (typing: the last input), on the clock of
 *   `timestampMs`: trims and cuts are compared with it. Missing on steps recorded by 0.3.0 and before.
 * @property {number} [shotMs] When its picture was taken, same clock (`pictureOf`).
 * @property {number} [leftMs] `type` steps: when the field was left (or Enter pressed), same clock.
 * @property {boolean} [noPicture] True when the step was kept without a picture (its tab was not
 *   in front, or its blur could not be worked out in time).
 * @property {boolean} deleted Deleted in the review page and still inside its undo time; the row
 *   and its picture are removed for good after it (T-15).
 * @property {number} [deletedAt] When it was deleted (epoch ms).
 * @property {string|null} [note] The author's tip or warning, set in the review page (pattern-format
 *   1.2). A missing key is the same as null.
 * @property {string|null} [section] A heading that starts a new section at this step.
 */

/**
 * @typedef {Object} SegmentRecord Row of the store `segments`.
 * @property {string} videoId
 * @property {number} n
 * @property {number} startMs
 * @property {number} durationMs
 * @property {'pending'|'sent'|'done'|'failed'} state
 * @property {TranscriptSegment|null} result
 */

/**
 * @typedef {Object} VideoPatch
 * @property {string} [title]
 * @property {string|null} [password]
 * @property {string|null} [expiresAt]
 * @property {boolean} [allowDownload]
 * @property {boolean} [keepMedia] Pin: the "remove videos after" rule keeps this video (server 0.3+).
 */

/**
 * @typedef {Object} VideoInfo The server's view of one video (section 10.2).
 * @property {string} id
 * @property {string} slug
 * @property {string} link
 * @property {'video'|'steps'} kind
 * @property {string} title
 * @property {'recording'|'processing'|'ready'} status
 * @property {string|null} mimeType
 * @property {number} bytes
 * @property {number} durationMs
 * @property {number} width
 * @property {number} height
 * @property {boolean} hasPoster
 * @property {boolean} hasTranscript
 * @property {boolean} hasPattern
 * @property {number} stepCount
 * @property {boolean} hasPassword
 * @property {string|null} expiresAt
 * @property {boolean} allowDownload
 * @property {boolean} revoked
 * @property {boolean} [keepMedia] Pinned against the "remove videos after" rule. Absent on a server
 *   that does not have the rule (0.2): the pin is then not offered.
 * @property {string|null} [mediaRemovedAt] When the rule removed the video file (the steps stay).
 * @property {number} viewCount
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {30|90|365|null} RetentionDays "Remove videos after" in days; null = never (the default).
 */

/**
 * @typedef {Object} RetentionSettings The owner's settings on the server (section 10.3, `GET /api/settings`).
 * @property {RetentionDays} removeMediaAfterDays
 */

/**
 * @typedef {Object} RetentionPreview What a rule would remove now (`GET /api/settings/preview`).
 * @property {RetentionDays} removeMediaAfterDays
 * @property {number} videos
 * @property {number} bytes
 */

/**
 * @typedef {Object} Usage Server storage use (section 10.3, `GET /api/me`).
 * @property {number} bytes
 * @property {number} videos
 * @property {number} capBytes
 * @property {number} maxVideoBytes
 * @property {number} [freeableBytes] Video bytes the "remove videos after" rule would remove now
 *   (absent on a server that does not have the rule).
 */

/**
 * @typedef {Object} ServerStatus Value of `chrome.storage.local` key `serverStatus`.
 * @property {boolean} ok
 * @property {string|null} code
 * @property {Usage|null} usage
 * @property {number} checkedAt
 */

/**
 * @typedef {Object} CopyFolder The folder of "Also save a copy to a folder" (contracts 8.5).
 * @property {string} id Made when the folder is picked; the same folder picked again keeps it.
 * @property {string} name
 * @property {FileSystemDirectoryHandle} handle
 * @property {boolean} on Off keeps the handle, so the same folder can be recognized later.
 * @property {string[]} before Recordings that were finished when it was turned on: not copied by
 *   themselves.
 */

/**
 * @typedef {'permission'|'missing'|'full'|'too-big'|'preparing'|'unprepared'|'size'|'slow'|'write'} CopyProblem
 */

/**
 * @typedef {Object} FolderFile A file Shuttle wrote (or began to write: `done: false`).
 * @property {number} size
 * @property {string} tag SHA-256 of the content, or `v{editsVersion}` for the video.
 * @property {boolean} done
 * @property {{ size: number, tag: string }|null} prev While `done` is false: what was in the folder
 *   when the write began (tag `v`: known by its size only).
 * @property {number} [seen] The wrong size the folder reported after a write.
 */

/**
 * @typedef {Object} FolderCopy Row of the store `copies` in `shuttle-folder`: one recording's copy.
 * @property {string} videoId
 * @property {string} folderId `CopyFolder.id` of the folder that `dir` and `files` are in.
 * @property {string|null} dir The recording's own folder. Kept when the recording is renamed.
 * @property {string} base The name of the video and the captions, without the extension.
 * @property {Record<string, FolderFile>} files Path in `dir` → what Shuttle wrote there.
 * @property {'queued'|'copying'|'waiting'|'saved'|'failed'} state `failed`: not tried again until
 *   the owner asks.
 * @property {CopyProblem|null} problem Why it waits or failed.
 * @property {boolean} again The owner asked for it: files that are gone from the folder are written again.
 * @property {number} queuedAt
 * @property {number} attempts
 * @property {number} runAfter
 * @property {string|null} key What the recording was like when it was copied, or refused as
 *   `too-big` (`copyKey`).
 * @property {string[]} kept Files left alone, because they were changed or made outside Shuttle.
 */

/**
 * @typedef {import('./settings.js').Settings} Settings
 */

/** @typedef {{ code: string, message: string }} ErrorInfo */
/** @typedef {{ ok: false, error: ErrorInfo }} ErrorResponse */

/**
 * Who sent a message, from the `sender` object (see `senderKind` in protocol.js).
 * @typedef {'popup'|'recorder'|'frame'|'review'|'library'|'setup'|'options'|'welcome'|'offscreen'
 *   |'sw'|'content'|'unknown'} SenderKind
 */

export {};
