// @ts-check
/**
 * The message protocol between the service worker, the offscreen document, the extension pages
 * and the page scripts, plus the error codes (sections 5, 6 and 16.1 of docs/contracts.md).
 *
 * Every receiver calls `routeCheck` first. A message is accepted only when its version, type,
 * sender and exact set of fields are all valid. The sender is read from the `sender` object that
 * the browser supplies, never from a field of the message.
 */

/** @typedef {import('./types.js').RecOptions} RecOptions */
/** @typedef {import('./types.js').RecState} RecState */
/** @typedef {import('./types.js').StepEvent} StepEvent */
/** @typedef {import('./types.js').JobProgress} JobProgress */
/** @typedef {import('./types.js').Command} Command */
/** @typedef {import('./types.js').StopReason} StopReason */
/** @typedef {import('./types.js').JobType} JobType */
/** @typedef {import('./types.js').SenderKind} SenderKind */
/** @typedef {import('./types.js').ErrorResponse} ErrorResponse */
/** @typedef {import('./types.js').SelectorCandidate} SelectorCandidate */
/** @typedef {import('./types.js').TargetInfo} TargetInfo */
/** @typedef {import('./types.js').Rect} Rect */

export const PROTOCOL_VERSION = 1;

export const TARGET = Object.freeze({ SW: 'sw', OFFSCREEN: 'offscreen', PAGE: 'page' });

/** Message types (section 5.2). The part before the `/` is the target. */
export const MSG = Object.freeze({
  REC_START: 'sw/rec-start',
  OPEN_RECORDER: 'sw/open-recorder',
  REC_STATE: 'sw/rec-state',
  PROGRESS: 'sw/progress',
  STEP_EVENT: 'sw/step-event',
  STEP_PRESHOT: 'sw/step-preshot',
  STEP_LEFT: 'sw/step-left',
  CHECK_STEP: 'sw/check-step',
  INJECT_UI: 'sw/inject-ui',
  FOCUS_RECORDING: 'sw/focus-recording',
  ENSURE_OFFSCREEN: 'sw/ensure-offscreen',
  OFFSCREEN_IDLE: 'sw/offscreen-idle',
  LIFECYCLE: 'sw/lifecycle',
  FRAME_HELLO: 'sw/frame-hello',
  FRAME_LAYOUT: 'sw/frame-layout',
  JOB_KICK: 'sw/kick',
  JOB_HIDE: 'sw/hide-changed',
  JOB_RETRY: 'sw/retry',
  JOB_DELETE: 'sw/delete-video',
  JOB_SEND: 'sw/send',
  JOB_UNSEND: 'sw/remove-from-server',
  FOLDER_SAVE: 'sw/folder-save',
  FOLDER_STATE: 'sw/folder-state',
  REC_BEGIN: 'off/rec-begin',
  COUNTDOWN_DONE: 'off/countdown-done',
  COUNTDOWN_CANCEL: 'off/countdown-cancel',
  COMMAND: 'off/command',
  BUBBLE_LAYOUT: 'off/bubble-layout',
  STEP_ADD: 'off/step-add',
  KICK: 'off/kick',
  HIDE_CHANGED: 'off/hide-changed',
  RETRY: 'off/retry',
  DELETE_VIDEO: 'off/delete-video',
  SEND: 'off/send',
  UNSEND: 'off/remove-from-server',
  FOLDER_COPY: 'off/folder-copy',
  RECOVER: 'off/recover',
  PING: 'off/ping',
  UI_MOUNT: 'page/ui-mount',
  UI_UPDATE: 'page/ui-update',
  UI_UNMOUNT: 'page/ui-unmount',
  STEPS_START: 'page/steps-start',
  STEPS_STOP: 'page/steps-stop',
  STEPS_PAUSED: 'page/steps-paused',
  STEPS_FLUSH: 'page/steps-flush',
  STEPS_RECTS: 'page/steps-rects',
  UI_FRAME_HELLO: 'page/frame-hello',
  UI_FRAME_LAYOUT: 'page/frame-layout',
  UI_SHOT: 'page/ui-shot',
});

// ---------------------------------------------------------------------------------------------
// Errors (section 6)
// ---------------------------------------------------------------------------------------------

/** Extension error codes (section 6.2). Each value equals its key. */
export const ERR = Object.freeze({
  E_BAD_MESSAGE: 'E_BAD_MESSAGE',
  E_FORBIDDEN_SENDER: 'E_FORBIDDEN_SENDER',
  E_INTERNAL: 'E_INTERNAL',
  E_NO_MIC_PERMISSION: 'E_NO_MIC_PERMISSION',
  E_MIC_BLOCKED: 'E_MIC_BLOCKED',
  E_NO_CAMERA: 'E_NO_CAMERA',
  E_RESTRICTED_PAGE: 'E_RESTRICTED_PAGE',
  E_PICKER_CANCELLED: 'E_PICKER_CANCELLED',
  E_CAPTURE_FAILED: 'E_CAPTURE_FAILED',
  E_ALREADY_RECORDING: 'E_ALREADY_RECORDING',
  E_NOT_RECORDING: 'E_NOT_RECORDING',
  E_TAB_CLOSED: 'E_TAB_CLOSED',
  E_SOURCE_ENDED: 'E_SOURCE_ENDED',
  E_TOO_LONG: 'E_TOO_LONG',
  E_DISK_LOW: 'E_DISK_LOW',
  E_PERMISSION_REFUSED: 'E_PERMISSION_REFUSED',
  E_NOT_FOUND: 'E_NOT_FOUND',
  E_PREPARE_FAILED: 'E_PREPARE_FAILED',
  E_SERVER_UNREACHABLE: 'E_SERVER_UNREACHABLE',
  E_SERVER_AUTH: 'E_SERVER_AUTH',
  E_SERVER_FULL: 'E_SERVER_FULL',
  E_SERVER_VERSION: 'E_SERVER_VERSION',
  E_EXTENSION_OLD: 'E_EXTENSION_OLD',
  E_SERVER_NOT_SHUTTLE: 'E_SERVER_NOT_SHUTTLE',
  E_SERVER_OTHER: 'E_SERVER_OTHER',
  E_SERVER_RATE_LIMITED: 'E_SERVER_RATE_LIMITED',
  E_SERVER_REJECTED: 'E_SERVER_REJECTED',
  E_SERVER_CONFLICT: 'E_SERVER_CONFLICT',
  E_AI_LIMIT: 'E_AI_LIMIT',
  E_AI_FAILED: 'E_AI_FAILED',
});

export class ShuttleError extends Error {
  /**
   * @param {string} code One of ERR.
   * @param {string} message Plain English for people.
   */
  constructor(code, message) {
    super(message);
    this.name = 'ShuttleError';
    this.code = code;
    /** Epoch ms. `src/net` sets it on rate-limit errors (`E_SERVER_RATE_LIMITED`, `E_AI_LIMIT`). */
    this.retryAt = /** @type {number|undefined} */ (undefined);
  }
}

/**
 * @param {string} code One of ERR.
 * @param {string} message
 * @returns {ErrorResponse}
 */
export function errorResponse(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * A ShuttleError keeps its code and message. Anything else becomes `E_INTERNAL` with a fixed
 * message, so internals never leak into a reply.
 * @param {unknown} e
 * @returns {ErrorResponse}
 */
export function toErrorResponse(e) {
  if (e instanceof ShuttleError) return errorResponse(e.code, e.message);
  return errorResponse(ERR.E_INTERNAL, 'Something went wrong. Try again.');
}

// ---------------------------------------------------------------------------------------------
// Small validators
// ---------------------------------------------------------------------------------------------

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VIDEO_ID = /^v_[A-Za-z0-9_-]{22}$/;
const PNG_DATA_URL = /^data:image\/png;base64,/;
const MAX_SCREENSHOT_CHARS = 40 * 1024 * 1024;
const MAX_WORDS = 50;
const MAX_WORD_LENGTH = 40;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {unknown} v @returns {v is number} */
const isNonNeg = (v) => isNum(v) && v >= 0;
/** @param {unknown} v @returns {v is number} */
const isId = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** @param {unknown} v @returns {v is boolean} */
const isBool = (v) => typeof v === 'boolean';
/** @param {unknown} v @param {number} max @returns {v is string} */
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
/** @param {unknown} v @param {number} max @returns {boolean} */
const isStrOrNull = (v, max) => v === null || isStr(v, max);
/** @param {unknown} v @param {readonly string[]} allowed @returns {boolean} */
const isOneOf = (v, allowed) => typeof v === 'string' && allowed.includes(v);
/** @param {unknown} v @param {(item: unknown) => boolean} check @param {number} max @returns {boolean} */
const isListOf = (v, check, max) => Array.isArray(v) && v.length <= max && v.every(check);

/**
 * @param {Record<string, unknown>} obj
 * @param {readonly string[]} keys
 * @returns {boolean} True when the object has exactly these own keys.
 */
function hasExactKeys(obj, keys) {
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(obj, key));
}

const SOURCES = ['tab', 'screen', 'camera'];
const QUALITIES = ['standard', 'high', 'highest'];
const STATES = ['starting', 'countdown', 'recording', 'paused', 'stopping', 'stopped'];
const SERVER_STATES = ['none', 'connecting', 'sending', 'offline', 'full', 'auth'];
const STOP_REASONS = ['stopped', 'tab-closed', 'source-ended', 'limit', 'disk-low'];
const WARNINGS = ['disk-low', 'last-5-min'];
const COMMANDS = [
  'pause',
  'resume',
  'stop',
  'restart',
  'discard',
  'mute',
  'unmute',
  'camera-hide',
  'camera-show',
];
const REMOVAL_STATES = ['none', 'removing', 'waiting'];
const JOB_TYPES = [
  'create-remote',
  'finish-live',
  'tidy',
  'render',
  'send-final',
  'transcribe',
  'stitch',
  'publish',
  'patch',
  'delete-remote',
];
const ACTIONS = ['click', 'type', 'select', 'check', 'uncheck', 'press', 'navigate'];
const REDACTED_KINDS = ['password', 'card', 'code', 'secret', 'email', 'custom', 'private-field'];
const SELECTOR_KINDS = ['role', 'testid', 'label', 'id', 'text', 'css', 'xpath'];
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const SIZES = ['S', 'M', 'L'];
const LIFECYCLE_EVENTS = ['jobs-pending', 'jobs-done'];
const UI_KINDS = ['video', 'steps'];
const TRANSCRIPT_STATES = ['running', 'limit', 'failed', 'done', 'none'];
const EDIT_STATES = ['idle', 'saving', 'saved', 'failed'];
const FRAME_KINDS = ['countdown', 'pill', 'bubble'];
const FRAME_OPS = ['size', 'move', 'focus-page'];
/** Largest layout number a frame may send (px), section 5.3. */
const MAX_LAYOUT = 4000;

/** @param {unknown} v @returns {v is string} Lowercase UUID v4. */
export const isSessionId = (v) => typeof v === 'string' && UUID_V4.test(v);
/** @param {unknown} v @returns {v is string} `v_` + 22 base64url characters. */
export const isVideoId = (v) => typeof v === 'string' && VIDEO_ID.test(v);
/** @param {unknown} v @returns {v is Command} */
export const isCommand = (v) => isOneOf(v, COMMANDS);
/** @param {unknown} v @returns {v is JobType} */
export const isJobType = (v) => isOneOf(v, JOB_TYPES);
/** @param {unknown} v @returns {v is StopReason} */
const isStopReason = (v) => isOneOf(v, STOP_REASONS);

/** @param {unknown} v @returns {boolean} A device id: 1 to 512 characters, or null. */
const isDeviceId = (v) => v === null || (isStr(v, 512) && v.length >= 1);

/** @param {unknown} v @returns {v is RecOptions} */
export function isRecOptions(v) {
  if (!isRecord(v)) return false;
  const keys = [
    'kind',
    'source',
    'camera',
    'cameraDeviceId',
    'mic',
    'micDeviceId',
    'tabAudio',
    'captureSteps',
    'quality',
    'countdown',
    'keepHere',
  ];
  if (!hasExactKeys(v, keys)) return false;
  if (!isOneOf(v['kind'], UI_KINDS)) return false;
  // A steps-only session has no capture source, and a video always has one (section 3.5).
  if (v['kind'] === 'steps' ? v['source'] !== null : !isOneOf(v['source'], SOURCES)) return false;
  return (
    isBool(v['camera']) &&
    isDeviceId(v['cameraDeviceId']) &&
    isBool(v['mic']) &&
    isDeviceId(v['micDeviceId']) &&
    isBool(v['tabAudio']) &&
    isBool(v['captureSteps']) &&
    isBool(v['keepHere']) &&
    isOneOf(v['quality'], QUALITIES) &&
    isBool(v['countdown'])
  );
}

/** @param {unknown} v @returns {v is RecState} */
export function isRecState(v) {
  if (!isRecord(v)) return false;
  const keys = [
    'sessionId',
    'videoId',
    'kind',
    'source',
    'state',
    'tabId',
    'windowId',
    'startedAt',
    'activeMs',
    'clockAt',
    'limitMs',
    'micOn',
    'micMuted',
    'cameraOn',
    'cameraHidden',
    'captureSteps',
    'stepCount',
    'server',
    'link',
    'stopReason',
    'warning',
  ];
  if (!hasExactKeys(v, keys)) return false;
  return (
    isSessionId(v['sessionId']) &&
    isVideoId(v['videoId']) &&
    isOneOf(v['kind'], UI_KINDS) &&
    (v['source'] === null || isOneOf(v['source'], SOURCES)) &&
    isOneOf(v['state'], STATES) &&
    (v['tabId'] === null || isId(v['tabId'])) &&
    (v['windowId'] === null || isId(v['windowId'])) &&
    isNonNeg(v['startedAt']) &&
    isNonNeg(v['activeMs']) &&
    isNonNeg(v['clockAt']) &&
    isNum(v['limitMs']) &&
    v['limitMs'] > 0 &&
    isBool(v['micOn']) &&
    isBool(v['micMuted']) &&
    isBool(v['cameraOn']) &&
    isBool(v['cameraHidden']) &&
    isBool(v['captureSteps']) &&
    isId(v['stepCount']) &&
    isOneOf(v['server'], SERVER_STATES) &&
    isStrOrNull(v['link'], 2048) &&
    (v['stopReason'] === null || isStopReason(v['stopReason'])) &&
    (v['warning'] === null || isOneOf(v['warning'], WARNINGS))
  );
}

/** @param {unknown} v @returns {v is JobProgress} */
export function isJobProgress(v) {
  if (!isRecord(v)) return false;
  if (!hasExactKeys(v, ['sending', 'preparing', 'transcript', 'edit', 'server', 'removal', 'link'])) {
    return false;
  }
  const sending = v['sending'];
  const transcript = v['transcript'];
  const sendingOk =
    sending === null ||
    (isRecord(sending) &&
      hasExactKeys(sending, ['sentBytes', 'totalBytes']) &&
      isNonNeg(sending['sentBytes']) &&
      isNonNeg(sending['totalBytes']));
  const transcriptOk =
    transcript === null ||
    (isRecord(transcript) &&
      hasExactKeys(transcript, ['done', 'total', 'state', 'retryAt']) &&
      isId(transcript['done']) &&
      isId(transcript['total']) &&
      isOneOf(transcript['state'], TRANSCRIPT_STATES) &&
      (transcript['retryAt'] === null || isNonNeg(transcript['retryAt'])));
  return (
    sendingOk &&
    transcriptOk &&
    isBool(v['preparing']) &&
    isOneOf(v['edit'], EDIT_STATES) &&
    isOneOf(v['removal'], REMOVAL_STATES) &&
    isOneOf(v['server'], SERVER_STATES) &&
    isStrOrNull(v['link'], 2048)
  );
}

/** @param {unknown} v @returns {v is Rect} */
function isRect(v) {
  return (
    isRecord(v) &&
    hasExactKeys(v, ['x', 'y', 'width', 'height']) &&
    isNum(v['x']) &&
    isNum(v['y']) &&
    isNum(v['width']) &&
    isNum(v['height'])
  );
}

const SELECTOR_STRING_KEYS = ['role', 'name', 'attribute', 'value', 'css', 'xpath'];
const SELECTOR_KEYS = [...SELECTOR_STRING_KEYS, 'kind', 'exact', 'matches', 'nth'];

/** @param {unknown} v @returns {v is SelectorCandidate} */
function isSelectorCandidate(v) {
  if (!isRecord(v) || !isOneOf(v['kind'], SELECTOR_KINDS)) return false;
  return Object.entries(v).every(([key, value]) => {
    if (!SELECTOR_KEYS.includes(key)) return false;
    if (key === 'kind') return true;
    if (key === 'exact') return isBool(value);
    if (key === 'matches' || key === 'nth') return isId(value);
    return isStr(value, 2000);
  });
}

/**
 * One step of "Check steps" (section 5.2): where the step starts, the frames above its target, the
 * target's role and name and its ranked selectors. Page text only ever stays data in it.
 * @param {unknown} v
 * @returns {boolean}
 */
function isCheckStep(v) {
  return (
    isRecord(v) &&
    hasExactKeys(v, ['urlPattern', 'frame', 'role', 'name', 'selectors']) &&
    isStr(v['urlPattern'], 8192) &&
    (v['frame'] === null || isListOf(v['frame'], (url) => isStr(url, 8192), 16)) &&
    isStrOrNull(v['role'], 64) &&
    isStrOrNull(v['name'], 2000) &&
    isListOf(v['selectors'], isSelectorCandidate, 5)
  );
}

/** @param {unknown} v @returns {v is TargetInfo} */
function isTargetInfo(v) {
  if (!isRecord(v)) return false;
  const keys = [
    'role',
    'name',
    'tag',
    'text',
    'label',
    'placeholder',
    'inputType',
    'bbox',
    'inShadowDom',
    'candidates',
  ];
  return (
    hasExactKeys(v, keys) &&
    isStr(v['role'], 64) &&
    isStr(v['name'], 2000) &&
    isStr(v['tag'], 64) &&
    isStrOrNull(v['text'], 2000) &&
    isStrOrNull(v['label'], 2000) &&
    isStrOrNull(v['placeholder'], 2000) &&
    isStrOrNull(v['inputType'], 64) &&
    isRect(v['bbox']) &&
    isBool(v['inShadowDom']) &&
    isListOf(v['candidates'], isSelectorCandidate, 20)
  );
}

/** @param {unknown} v @returns {boolean} */
function isFramePath(v) {
  return isListOf(
    v,
    (hop) =>
      isRecord(hop) &&
      hasExactKeys(hop, ['url', 'selectors']) &&
      isStr(hop['url'], 8192) &&
      isListOf(hop['selectors'], isSelectorCandidate, 20),
    16,
  );
}

/** @param {unknown} v @returns {v is StepEvent} */
export function isStepEvent(v) {
  if (!isRecord(v)) return false;
  const keys = [
    'action',
    'atMs',
    'page',
    'frame',
    'target',
    'value',
    'key',
    'redactedKind',
    'privateRects',
    'viewport',
  ];
  if (!hasExactKeys(v, 'doneAtMs' in v ? [...keys, 'doneAtMs'] : keys)) return false;
  const page = v['page'];
  const viewport = v['viewport'];
  return (
    isOneOf(v['action'], ACTIONS) &&
    isNonNeg(v['atMs']) &&
    (!('doneAtMs' in v) || isNonNeg(v['doneAtMs'])) &&
    isRecord(page) &&
    hasExactKeys(page, ['url', 'title']) &&
    isStr(page['url'], 8192) &&
    isStr(page['title'], 2000) &&
    (v['frame'] === null || isFramePath(v['frame'])) &&
    (v['target'] === null || isTargetInfo(v['target'])) &&
    isStrOrNull(v['value'], 10_000) &&
    isStrOrNull(v['key'], 64) &&
    (v['redactedKind'] === null || isOneOf(v['redactedKind'], REDACTED_KINDS)) &&
    isListOf(v['privateRects'], isRect, 500) &&
    isRecord(viewport) &&
    hasExactKeys(viewport, ['width', 'height', 'devicePixelRatio']) &&
    isNonNeg(viewport['width']) &&
    isNonNeg(viewport['height']) &&
    isNonNeg(viewport['devicePixelRatio'])
  );
}

/**
 * @param {unknown} v
 * @returns {boolean} A `RecExtras` (types.js).
 */
export function isRecExtras(v) {
  return (
    isRecord(v) &&
    hasExactKeys(v, ['hideEmails', 'words', 'expiresAt', 'allowDownload']) &&
    isBool(v['hideEmails']) &&
    isListOf(v['words'], (w) => isStr(w, MAX_WORD_LENGTH) && /** @type {string} */ (w).length >= 1, MAX_WORDS) &&
    (v['expiresAt'] === null || (isStr(v['expiresAt'], 40) && !Number.isNaN(Date.parse(/** @type {string} */ (v['expiresAt']))))) &&
    isBool(v['allowDownload'])
  );
}

// ---------------------------------------------------------------------------------------------
// Message table (section 5.2)
// ---------------------------------------------------------------------------------------------

/** @typedef {(value: unknown) => boolean} Validator */

const sessionId = isSessionId;
const videoId = isVideoId;
/** @type {Validator} */
const tabIdOrNull = (v) => v === null || isId(v);
/** @type {Validator} */
const streamIdOrNull = (v) => v === null || (isStr(v, 512) && v.length >= 1);
/** @type {Validator} */
const stopReasonOrNull = (v) => v === null || isStopReason(v);
/** Most rectangles in one picture's blur (top frame plus the event's own). */
const MAX_SHOT_RECTS = 500;
/** @param {unknown} v @returns {boolean} */
function isShotViewport(v) {
  return (
    isRecord(v) &&
    hasExactKeys(v, ['width', 'height', 'devicePixelRatio']) &&
    isNum(v['width']) && v['width'] >= 1 && v['width'] <= 20000 &&
    isNum(v['height']) && v['height'] >= 1 && v['height'] <= 20000 &&
    isNum(v['devicePixelRatio']) && v['devicePixelRatio'] > 0 && v['devicePixelRatio'] <= 10
  );
}
/**
 * The recorded tab's viewport in device pixels, measured when the recording starts.
 * @param {unknown} v
 * @returns {boolean}
 */
function isTabSize(v) {
  return (
    isRecord(v) &&
    hasExactKeys(v, ['width', 'height']) &&
    Number.isInteger(v['width']) && /** @type {number} */ (v['width']) >= 2 && /** @type {number} */ (v['width']) <= 20000 &&
    Number.isInteger(v['height']) && /** @type {number} */ (v['height']) >= 2 && /** @type {number} */ (v['height']) <= 20000
  );
}
/** @type {Validator} */
const screenshot = (v) =>
  v === null || (isStr(v, MAX_SCREENSHOT_CHARS) && PNG_DATA_URL.test(v));
/** @type {Validator} */
const layoutNum = (v) => isNum(v) && v >= -MAX_LAYOUT && v <= MAX_LAYOUT;
/** @type {Validator} */
const frameKind = (v) => isOneOf(v, FRAME_KINDS);
/** @type {Validator} */
const frameOp = (v) => isOneOf(v, FRAME_OPS);
/** @type {Validator} */
const wordList = (v) =>
  isListOf(v, (w) => isStr(w, MAX_WORD_LENGTH) && w.length >= 1, MAX_WORDS);

/** The page on screen, as `viewId()` in src/page/steps-core.js writes it. @type {Validator} */
const isView = (v) => typeof v === 'string' && /^[0-9a-f]{24}:\d{1,9}$/.test(v);
/** What the blur of a picture depends on (`TopState` in src/page/steps-core.js). */
const TOP_STATE = {
  rects: /** @type {Validator} */ ((v) => isListOf(v, isRect, MAX_SHOT_RECTS)),
  viewport: isShotViewport,
  view: isView,
  changes: /** @type {Validator} */ ((v) => Number.isSafeInteger(v) && Number(v) >= 0),
};

/**
 * Exact field validators per message type. A message must have exactly these fields (and `v`,
 * `target`, `type`), each passing its validator.
 * @type {Readonly<Record<string, Readonly<Record<string, Validator>>>>}
 */
export const FIELDS = Object.freeze({
  [MSG.REC_START]: { options: isRecOptions, tabId: tabIdOrNull, streamId: streamIdOrNull },
  [MSG.OPEN_RECORDER]: { options: isRecOptions },
  [MSG.REC_STATE]: { state: (v) => v === null || isRecState(v) },
  [MSG.PROGRESS]: { videoId, progress: (v) => v === null || isJobProgress(v) },
  [MSG.STEP_EVENT]: { sessionId, event: isStepEvent, view: isView, ownPage: isBool },
  [MSG.STEP_PRESHOT]: { sessionId, ...TOP_STATE, uiRects: (v) => isListOf(v, isRect, 4) },
  [MSG.STEP_LEFT]: { sessionId, ...TOP_STATE },
  [MSG.CHECK_STEP]: { tabId: isId, step: isCheckStep, highlight: isBool },
  [MSG.INJECT_UI]: { tabId: isId },
  [MSG.FOCUS_RECORDING]: {},
  [MSG.ENSURE_OFFSCREEN]: {},
  [MSG.OFFSCREEN_IDLE]: {},
  [MSG.LIFECYCLE]: { event: (v) => isOneOf(v, LIFECYCLE_EVENTS) },
  [MSG.FRAME_HELLO]: {},
  [MSG.FRAME_LAYOUT]: { sessionId, op: frameOp, x: layoutNum, y: layoutNum },
  [MSG.JOB_KICK]: { videoId: (v) => v === null || isVideoId(v) },
  [MSG.JOB_HIDE]: {},
  [MSG.FOLDER_SAVE]: { videoId: (v) => v === null || isVideoId(v) },
  [MSG.FOLDER_STATE]: { videoId: isVideoId },
  [MSG.JOB_RETRY]: { videoId, job: isJobType },
  [MSG.JOB_DELETE]: { videoId, origin: isOriginOrNull },
  [MSG.JOB_SEND]: { videoId, cancel: isBool },
  [MSG.JOB_UNSEND]: { videoId },
  [MSG.REC_BEGIN]: {
    sessionId,
    videoId,
    options: isRecOptions,
    streamId: streamIdOrNull,
    tabId: tabIdOrNull,
    windowId: tabIdOrNull,
    extras: isRecExtras,
    tabSize: (v) => v === null || isTabSize(v),
    // The recorded tab's title (the video's first title), null for screen and camera.
    pageTitle: (v) => v === null || isStr(v, 1000),
  },
  [MSG.COUNTDOWN_DONE]: { sessionId },
  [MSG.COUNTDOWN_CANCEL]: { sessionId },
  [MSG.COMMAND]: { sessionId, command: isCommand, reason: stopReasonOrNull },
  [MSG.BUBBLE_LAYOUT]: {
    sessionId,
    corner: (v) => isOneOf(v, CORNERS),
    size: (v) => isOneOf(v, SIZES),
    hidden: isBool,
  },
  [MSG.STEP_ADD]: {
    sessionId,
    event: isStepEvent,
    screenshot,
    reuseLast: isBool,
    shotRects: (v) => v === null || isListOf(v, isRect, 2 * MAX_SHOT_RECTS),
    shotViewport: (v) => v === null || isShotViewport(v),
    shotAt: (v) => v === null || isNonNeg(v),
    noPicture: isBool,
  },
  [MSG.KICK]: { videoId: (v) => v === null || isVideoId(v) },
  [MSG.HIDE_CHANGED]: {},
  [MSG.FOLDER_COPY]: { videoId: (v) => v === null || isVideoId(v) },
  [MSG.RETRY]: { videoId, job: isJobType },
  [MSG.DELETE_VIDEO]: { videoId, origin: isOriginOrNull },
  [MSG.SEND]: { videoId, cancel: isBool },
  [MSG.UNSEND]: { videoId },
  [MSG.RECOVER]: { closedVideoId: (v) => v === null || isVideoId(v) },
  [MSG.PING]: {},
  [MSG.UI_MOUNT]: {
    sessionId,
    kind: (v) => isOneOf(v, UI_KINDS),
    countdown: isBool,
    pill: isBool,
    bubble: isBool,
  },
  [MSG.UI_UPDATE]: {
    sessionId,
    cameraHidden: isBool,
    collapsed: (v) => v === null || isBool(v),
  },
  [MSG.UI_UNMOUNT]: { sessionId },
  [MSG.STEPS_START]: {
    sessionId,
    hideEmails: isBool,
    words: wordList,
    pauses: (v) => Array.isArray(v) && v.every((p) => isRecord(p) && hasExactKeys(p, ['from', 'to']) && isNonNeg(p['from']) && isNonNeg(p['to'])),
  },
  [MSG.STEPS_STOP]: { sessionId },
  [MSG.STEPS_PAUSED]: { sessionId, from: isNonNeg, to: isNonNeg },
  [MSG.STEPS_FLUSH]: { sessionId, stoppedAt: isNonNeg },
  [MSG.STEPS_RECTS]: { sessionId, settled: isBool },
  [MSG.UI_FRAME_HELLO]: { sessionId, frame: frameKind },
  [MSG.UI_FRAME_LAYOUT]: { sessionId, frame: frameKind, op: frameOp, x: layoutNum, y: layoutNum },
  [MSG.UI_SHOT]: { sessionId, hidden: isBool },
});

/**
 * Sender kinds allowed per message type (section 5.2).
 * @type {Readonly<Record<string, readonly SenderKind[]>>}
 */
export const ALLOWED_SENDERS = Object.freeze({
  [MSG.REC_START]: ['popup', 'recorder'],
  [MSG.OPEN_RECORDER]: ['popup'],
  [MSG.REC_STATE]: ['offscreen', 'recorder'],
  [MSG.PROGRESS]: ['offscreen'],
  [MSG.STEP_EVENT]: ['content'],
  [MSG.STEP_PRESHOT]: ['content'],
  [MSG.STEP_LEFT]: ['content'],
  [MSG.CHECK_STEP]: ['review'],
  [MSG.INJECT_UI]: ['popup'],
  [MSG.FOCUS_RECORDING]: ['popup'],
  [MSG.ENSURE_OFFSCREEN]: ['popup', 'review', 'library', 'recorder'],
  [MSG.OFFSCREEN_IDLE]: ['offscreen'],
  [MSG.LIFECYCLE]: ['offscreen'],
  [MSG.FRAME_HELLO]: ['frame'],
  [MSG.FRAME_LAYOUT]: ['frame'],
  // Pages ask the service worker for jobs; it opens the offscreen document and passes them on.
  [MSG.JOB_KICK]: ['review', 'library', 'popup', 'setup', 'recorder', 'options'],
  // Options saved "hide emails" or "also hide": only the Pattern files of sent videos are sent again.
  [MSG.JOB_HIDE]: ['options'],
  [MSG.JOB_RETRY]: ['review'],
  [MSG.JOB_DELETE]: ['review', 'library', 'popup'],
  // "Send link" for a video recorded before a server was connected, and its "Cancel".
  [MSG.JOB_SEND]: ['review', 'library'],
  // "Remove from server, keep here".
  [MSG.JOB_UNSEND]: ['review', 'library'],
  // The owner's folder: go on with the copies that wait (null), or save this one; and "a copy changed".
  [MSG.FOLDER_SAVE]: ['review', 'library', 'options'],
  [MSG.FOLDER_STATE]: ['offscreen'],
  [MSG.REC_BEGIN]: ['sw'],
  [MSG.COUNTDOWN_DONE]: ['frame', 'recorder'],
  [MSG.COUNTDOWN_CANCEL]: ['frame', 'recorder'],
  [MSG.COMMAND]: ['frame', 'recorder', 'popup', 'sw'],
  [MSG.BUBBLE_LAYOUT]: ['recorder'],
  [MSG.STEP_ADD]: ['sw'],
  [MSG.KICK]: ['sw'],
  [MSG.HIDE_CHANGED]: ['sw'],
  [MSG.FOLDER_COPY]: ['sw'],
  [MSG.RETRY]: ['sw'],
  [MSG.DELETE_VIDEO]: ['sw'],
  [MSG.SEND]: ['sw'],
  [MSG.UNSEND]: ['sw'],
  [MSG.RECOVER]: ['sw'],
  [MSG.PING]: ['sw'],
  [MSG.UI_MOUNT]: ['sw'],
  [MSG.UI_UPDATE]: ['sw'],
  [MSG.UI_UNMOUNT]: ['sw'],
  [MSG.STEPS_START]: ['sw'],
  [MSG.STEPS_STOP]: ['sw'],
  [MSG.STEPS_PAUSED]: ['sw'],
  [MSG.STEPS_FLUSH]: ['sw'],
  [MSG.STEPS_RECTS]: ['sw'],
  [MSG.UI_FRAME_HELLO]: ['sw'],
  [MSG.UI_FRAME_LAYOUT]: ['sw'],
  [MSG.UI_SHOT]: ['sw'],
});

/**
 * Rules that span fields. Each returns true when the fields fit together.
 * @type {Readonly<Record<string, (msg: Record<string, unknown>) => boolean>>}
 */
const CROSS_CHECKS = Object.freeze({
  // `reason` is required (non-null) with `stop` and null with every other command (section 5.2).
  [MSG.COMMAND]: (m) => (m['command'] === 'stop') === (m['reason'] !== null),
  // A reused screenshot has no data of its own.
  [MSG.STEP_ADD]: (m) =>
    (m['reuseLast'] !== true || m['screenshot'] === null) &&
    // A new picture always comes with the blur worked out for it, and only with it.
    (m['screenshot'] === null) === (m['shotRects'] === null) &&
    (m['screenshot'] === null) === (m['shotViewport'] === null) &&
    (m['screenshot'] === null) === (m['shotAt'] === null) &&
    (m['noPicture'] !== true || (m['screenshot'] === null && m['reuseLast'] !== true)),
  [MSG.FRAME_LAYOUT]: (m) => isFrameLayout(m),
  [MSG.UI_FRAME_LAYOUT]: (m) => isFrameLayout(m),
});

/**
 * A size is never negative and `focus-page` carries zeros (section 5.3).
 * @param {Record<string, unknown>} m
 * @returns {boolean}
 */
function isFrameLayout(m) {
  if (m['op'] === 'size') return /** @type {number} */ (m['x']) >= 0 && /** @type {number} */ (m['y']) >= 0;
  if (m['op'] === 'focus-page') return m['x'] === 0 && m['y'] === 0;
  return true;
}

/**
 * The frame kind of an extension frame URL (`/src/page/frames/<kind>.html`), or null.
 * @param {string|undefined} url
 * @returns {'countdown'|'pill'|'bubble'|null}
 */
export function frameKindOf(url) {
  const parsed = typeof url === 'string' ? parseUrl(url) : null;
  const m = parsed ? /^\/src\/page\/frames\/(countdown|pill|bubble)\.html$/.exec(parsed.pathname) : null;
  return m ? /** @type {'countdown'|'pill'|'bubble'} */ (m[1]) : null;
}

/**
 * @param {string} type A message type.
 * @returns {'sw'|'offscreen'|'page'|null} Where messages of this type are handled, or null for an
 *   unknown type.
 */
export function targetOf(type) {
  if (!Object.hasOwn(FIELDS, type)) return null;
  const prefix = type.slice(0, type.indexOf('/'));
  if (prefix === 'sw') return TARGET.SW;
  if (prefix === 'off') return TARGET.OFFSCREEN;
  return TARGET.PAGE;
}

/**
 * Builds a message: `{ v: 1, target, type, ...fields }`.
 * @param {string} target One of TARGET.
 * @param {string} type One of MSG. Its target part must match `target`.
 * @param {Record<string, unknown>} [fields]
 * @returns {Record<string, unknown>}
 */
export function makeMessage(target, type, fields = {}) {
  if (targetOf(type) !== target) {
    throw new ShuttleError(ERR.E_BAD_MESSAGE, `Unknown message "${type}" for ${target}.`);
  }
  return { ...fields, v: PROTOCOL_VERSION, target, type };
}

/** @param {unknown} v @returns {boolean} A web origin exactly as `URL.origin` writes it, or null. */
function isOriginOrNull(v) {
  if (v === null) return true;
  const url = typeof v === 'string' && v.length <= 2048 ? parseUrl(v) : null;
  return url !== null && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === v;
}

/**
 * @param {string} url
 * @returns {URL|null}
 */
function parseUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Extension page folders and the sender kind of each (section 5.1). */
const KIND_BY_PATH = /** @type {const} */ ([
  ['/src/popup/', 'popup'],
  ['/src/recorder/', 'recorder'],
  ['/src/page/frames/', 'frame'],
  ['/src/review/', 'review'],
  ['/src/library/', 'library'],
  ['/src/setup/', 'setup'],
  ['/src/options/', 'options'],
  ['/src/welcome/', 'welcome'],
  ['/src/offscreen/', 'offscreen'],
]);

/**
 * Who sent a message, from the `sender` that the browser supplies (never from message fields).
 * @param {{ id?: string, url?: string, tab?: unknown }|null|undefined} sender
 * @param {{ extensionId: string, swUrl: string }} env `swUrl` is the full URL of the service worker.
 * @returns {SenderKind}
 */
export function senderKind(sender, env) {
  if (!sender || sender.id !== env.extensionId || typeof sender.url !== 'string') return 'unknown';
  const url = parseUrl(sender.url);
  if (url === null) return 'unknown';
  // `url.origin` is "null" for this scheme outside Chrome, so protocol and host are compared.
  if (url.protocol !== 'chrome-extension:' || url.host !== env.extensionId) {
    // A content script reports the URL of the page it runs in.
    return sender.tab ? 'content' : 'unknown';
  }
  const sw = parseUrl(env.swUrl);
  if (sw !== null && url.pathname === sw.pathname && !sender.tab) return 'sw';
  for (const [prefix, kind] of KIND_BY_PATH) {
    if (url.pathname.startsWith(prefix)) return kind;
  }
  return 'unknown';
}

/**
 * Checks an incoming message. Every receiver calls this before it does anything else.
 * @param {unknown} msg
 * @param {{ id?: string, url?: string, tab?: unknown }|null|undefined} sender
 * @param {'sw'|'offscreen'|'page'} target Who is checking.
 * @param {{ extensionId: string, swUrl: string }} env
 * @returns {null|ErrorResponse|{ ok: true }} `null`: not for this receiver (return false from the
 *   listener). An error response: reply with it. `{ ok: true }`: handle the message.
 */
export function routeCheck(msg, sender, target, env) {
  if (!isRecord(msg) || msg['target'] !== target) return null;
  if (!sender || sender.id !== env.extensionId) {
    return errorResponse(ERR.E_FORBIDDEN_SENDER, 'This message is not allowed.');
  }
  if (msg['v'] !== PROTOCOL_VERSION) {
    return errorResponse(ERR.E_BAD_MESSAGE, 'This message has the wrong version.');
  }
  const type = msg['type'];
  if (typeof type !== 'string' || targetOf(type) !== target) {
    return errorResponse(ERR.E_BAD_MESSAGE, 'This message type is not known.');
  }
  const kind = senderKind(sender, env);
  if (!ALLOWED_SENDERS[type]?.includes(kind)) {
    return errorResponse(ERR.E_FORBIDDEN_SENDER, 'This message is not allowed.');
  }
  const validators = FIELDS[type] ?? {};
  const names = Object.keys(validators);
  const own = Object.keys(msg).filter((key) => key !== 'v' && key !== 'target' && key !== 'type');
  const exact = own.length === names.length && names.every((name) => Object.hasOwn(msg, name));
  const valid = exact && names.every((name) => validators[name]?.(msg[name]) === true);
  if (!valid || CROSS_CHECKS[type]?.(msg) === false) {
    return errorResponse(ERR.E_BAD_MESSAGE, 'This message is not valid.');
  }
  return { ok: true };
}
