// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALLOWED_SENDERS,
  ERR,
  FIELDS,
  frameKindOf,
  MSG,
  PROTOCOL_VERSION,
  ShuttleError,
  TARGET,
  errorResponse,
  isCommand,
  isJobProgress,
  isJobType,
  isRecOptions,
  isRecState,
  isSessionId,
  isStepEvent,
  isVideoId,
  makeMessage,
  routeCheck,
  senderKind,
  targetOf,
  toErrorResponse,
} from '../../src/shared/protocol.js';

const ID = 'abcdefghijklmnopqrstuvwxyz';
const ENV = { extensionId: ID, swUrl: `chrome-extension://${ID}/src/sw/service-worker.js` };
const SESSION = '3f1c9d2e-7a4b-4c8e-9b1a-5d6e7f809a1b';
const VIDEO = 'v_AAAAAAAAAAAAAAAAAAAAAA';
const url = (/** @type {string} */ path) => `chrome-extension://${ID}/${path}`;

/** Senders by kind, as the browser would report them. */
const SENDERS = {
  sw: { id: ID, url: ENV.swUrl },
  popup: { id: ID, url: url('src/popup/popup.html') },
  recorder: { id: ID, url: url('src/recorder/recorder.html'), tab: { id: 2 } },
  frame: { id: ID, url: url('src/page/frames/pill.html#x'), tab: { id: 3 } },
  review: { id: ID, url: url('src/review/review.html?id=v'), tab: { id: 4 } },
  library: { id: ID, url: url('src/library/library.html') },
  setup: { id: ID, url: url('src/setup/setup.html') },
  options: { id: ID, url: url('src/options/options.html') },
  welcome: { id: ID, url: url('src/welcome/welcome.html') },
  offscreen: { id: ID, url: url('src/offscreen/offscreen.html') },
  content: { id: ID, url: 'https://example.com/a', tab: { id: 5 }, frameId: 0 },
};

/** @returns {import('../../src/shared/types.js').RecOptions} */
const recOptions = () => ({
  kind: 'video',
  source: 'tab',
  camera: true,
  cameraDeviceId: null,
  mic: true,
  micDeviceId: 'mic-1',
  tabAudio: true,
  captureSteps: false,
  quality: 'high',
  countdown: true,
  keepHere: false,
});

/** @returns {import('../../src/shared/types.js').RecState} */
const recState = () => ({
  sessionId: SESSION,
  videoId: VIDEO,
  kind: 'video',
  source: 'tab',
  state: 'recording',
  tabId: 7,
  windowId: 1,
  startedAt: 1_700_000_000_000,
  activeMs: 5000,
  clockAt: 1_700_000_005_000,
  limitMs: 7_200_000,
  micOn: true,
  micMuted: false,
  cameraOn: true,
  cameraHidden: false,
  captureSteps: false,
  stepCount: 0,
  server: 'sending',
  link: null,
  stopReason: null,
  warning: null,
});

/** @returns {import('../../src/shared/types.js').StepEvent} */
const stepEvent = () => ({
  action: 'click',
  atMs: 1_700_000_001_000,
  page: { url: 'https://example.com/a', title: 'Example' },
  frame: null,
  target: {
    role: 'button',
    name: 'Create bucket',
    tag: 'button',
    text: null,
    label: null,
    placeholder: null,
    inputType: null,
    bbox: { x: 10, y: 20, width: 100, height: 30 },
    inShadowDom: false,
    candidates: [
      { kind: 'role', role: 'button', name: 'Create bucket', matches: 1 },
      { kind: 'css', css: 'main > button', matches: 2, nth: 1 },
    ],
  },
  value: null,
  key: null,
  redactedKind: null,
  privateRects: [{ x: 0, y: 0, width: 5, height: 5 }],
  viewport: { width: 1280, height: 720, devicePixelRatio: 2 },
});

/** @type {import('../../src/shared/types.js').JobProgress} */
const PROGRESS = {
  sending: { sentBytes: 10, totalBytes: 100 },
  preparing: false,
  removal: 'none',
  transcript: { done: 1, total: 3, state: 'running', retryAt: null },
  edit: 'idle',
  server: 'sending',
  link: null,
};

/**
 * A valid message of every type and the sender that may send it.
 * @type {Record<string, { fields: Record<string, unknown>, from: keyof typeof SENDERS }>}
 */
const VALID = {
  [MSG.REC_START]: { fields: { options: recOptions(), tabId: 7, streamId: 'stream-1' }, from: 'popup' },
  [MSG.OPEN_RECORDER]: { fields: { options: recOptions() }, from: 'popup' },
  [MSG.REC_STATE]: { fields: { state: recState() }, from: 'offscreen' },
  [MSG.PROGRESS]: { fields: { videoId: VIDEO, progress: PROGRESS }, from: 'offscreen' },
  [MSG.STEP_EVENT]: { fields: { sessionId: SESSION, event: stepEvent(), view: `${'a1'.repeat(12)}:0`, ownPage: false }, from: 'content' },
  [MSG.STEP_PRESHOT]: {
    fields: { sessionId: SESSION, rects: [{ x: 1, y: 2, width: 3, height: 4 }], uiRects: [], viewport: { width: 1280, height: 720, devicePixelRatio: 1 }, view: `${'a1'.repeat(12)}:0`, changes: 0 },
    from: 'content',
  },
  [MSG.STEP_LEFT]: {
    fields: { sessionId: SESSION, rects: [], viewport: { width: 1280, height: 720, devicePixelRatio: 1 }, view: `${'a1'.repeat(12)}:3`, changes: 2 },
    from: 'content',
  },
  [MSG.INJECT_UI]: { fields: { tabId: 7 }, from: 'popup' },
  [MSG.FOCUS_RECORDING]: { fields: {}, from: 'popup' },
  [MSG.ENSURE_OFFSCREEN]: { fields: {}, from: 'review' },
  [MSG.OFFSCREEN_IDLE]: { fields: {}, from: 'offscreen' },
  [MSG.LIFECYCLE]: { fields: { event: 'jobs-pending' }, from: 'offscreen' },
  [MSG.REC_BEGIN]: {
    fields: { sessionId: SESSION, videoId: VIDEO, options: recOptions(), streamId: null, tabId: 7, windowId: null, extras: { hideEmails: true, words: ['acme'], expiresAt: null, allowDownload: false }, tabSize: { width: 1280, height: 720 }, pageTitle: 'Sign in · Acme Admin' },
    from: 'sw',
  },
  [MSG.COUNTDOWN_DONE]: { fields: { sessionId: SESSION }, from: 'frame' },
  [MSG.COUNTDOWN_CANCEL]: { fields: { sessionId: SESSION }, from: 'recorder' },
  [MSG.COMMAND]: { fields: { sessionId: SESSION, command: 'stop', reason: 'stopped' }, from: 'frame' },
  [MSG.BUBBLE_LAYOUT]: {
    fields: { sessionId: SESSION, corner: 'top-left', size: 'L', hidden: false },
    from: 'recorder',
  },
  [MSG.STEP_ADD]: {
    fields: {
      sessionId: SESSION,
      event: stepEvent(),
      screenshot: 'data:image/png;base64,AAAA',
      reuseLast: false,
      shotRects: [{ x: 1, y: 2, width: 3, height: 4 }],
      shotViewport: { width: 1280, height: 720, devicePixelRatio: 1 },
      shotAt: 1_700_000_000_000,
      noPicture: false,
    },
    from: 'sw',
  },
  [MSG.KICK]: { fields: { videoId: null }, from: 'sw' },
  [MSG.HIDE_CHANGED]: { fields: {}, from: 'sw' },
  [MSG.RETRY]: { fields: { videoId: VIDEO, job: 'send-final' }, from: 'sw' },
  [MSG.DELETE_VIDEO]: { fields: { videoId: VIDEO, origin: null }, from: 'sw' },
  [MSG.FOLDER_COPY]: { fields: { videoId: null }, from: 'sw' },
  [MSG.FOLDER_SAVE]: { fields: { videoId: VIDEO }, from: 'options' },
  [MSG.FOLDER_STATE]: { fields: { videoId: VIDEO }, from: 'offscreen' },
  [MSG.SEND]: { fields: { videoId: VIDEO, cancel: false }, from: 'sw' },
  [MSG.UNSEND]: { fields: { videoId: VIDEO }, from: 'sw' },
  [MSG.JOB_UNSEND]: { fields: { videoId: VIDEO }, from: 'library' },
  [MSG.JOB_KICK]: { fields: { videoId: null }, from: 'library' },
  [MSG.JOB_HIDE]: { fields: {}, from: 'options' },
  [MSG.JOB_RETRY]: { fields: { videoId: VIDEO, job: 'send-final' }, from: 'review' },
  [MSG.JOB_DELETE]: { fields: { videoId: VIDEO, origin: null }, from: 'popup' },
  [MSG.JOB_SEND]: { fields: { videoId: VIDEO, cancel: true }, from: 'library' },
  [MSG.RECOVER]: { fields: { closedVideoId: null }, from: 'sw' },
  [MSG.PING]: { fields: {}, from: 'sw' },
  [MSG.CHECK_STEP]: {
    fields: {
      tabId: 12,
      step: {
        urlPattern: 'https://dash.example/*/r2/new',
        frame: null,
        role: 'button',
        name: 'Create',
        selectors: [{ kind: 'role', role: 'button', name: 'Create', matches: 1 }, { kind: 'css', css: 'main > button', matches: 1 }],
      },
      highlight: true,
    },
    from: 'review',
  },
  [MSG.UI_MOUNT]: {
    fields: { sessionId: SESSION, kind: 'video', countdown: true, pill: true, bubble: true },
    from: 'sw',
  },
  [MSG.UI_UPDATE]: { fields: { sessionId: SESSION, cameraHidden: false, collapsed: null }, from: 'sw' },
  [MSG.UI_UNMOUNT]: { fields: { sessionId: SESSION }, from: 'sw' },
  [MSG.STEPS_START]: { fields: { sessionId: SESSION, hideEmails: true, words: ['secret'], pauses: [{ from: 1, to: 2 }] }, from: 'sw' },
  [MSG.STEPS_STOP]: { fields: { sessionId: SESSION }, from: 'sw' },
  [MSG.STEPS_PAUSED]: { fields: { sessionId: SESSION, from: 1, to: 2 }, from: 'sw' },
  [MSG.STEPS_FLUSH]: { fields: { sessionId: SESSION, stoppedAt: 2 }, from: 'sw' },
  [MSG.STEPS_RECTS]: { fields: { sessionId: SESSION, settled: true }, from: 'sw' },
  [MSG.FRAME_HELLO]: { fields: {}, from: 'frame' },
  [MSG.FRAME_LAYOUT]: { fields: { sessionId: SESSION, op: 'move', x: -12, y: 3 }, from: 'frame' },
  [MSG.UI_FRAME_HELLO]: { fields: { sessionId: SESSION, frame: 'pill' }, from: 'sw' },
  [MSG.UI_FRAME_LAYOUT]: { fields: { sessionId: SESSION, frame: 'bubble', op: 'size', x: 200, y: 200 }, from: 'sw' },
  [MSG.UI_SHOT]: { fields: { sessionId: SESSION, hidden: true }, from: 'sw' },
};

/** @param {string} type @param {Record<string, unknown>} fields */
const msg = (type, fields) => makeMessage(/** @type {any} */ (targetOf(type)), type, fields);

test('the protocol version is 1 and MSG has the types of section 5.2, each with a sample here', () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(Object.keys(MSG).length, Object.keys(VALID).length);
  assert.equal(MSG.REC_START, 'sw/rec-start');
  assert.equal(MSG.REC_BEGIN, 'off/rec-begin');
  assert.equal(MSG.UI_MOUNT, 'page/ui-mount');
  assert.deepEqual(Object.values(TARGET).sort(), ['offscreen', 'page', 'sw']);
});

test('every type has fields, allowed senders and a valid sample message', () => {
  for (const type of Object.values(MSG)) {
    assert.ok(FIELDS[type], `FIELDS ${type}`);
    assert.ok(ALLOWED_SENDERS[type]?.length, `ALLOWED_SENDERS ${type}`);
    assert.ok(VALID[type], `sample for ${type}`);
    assert.deepEqual(Object.keys(VALID[type]?.fields ?? {}).sort(), Object.keys(FIELDS[type] ?? {}).sort(), type);
  }
});

test('routeCheck accepts a valid message of every type from an allowed sender', () => {
  for (const [type, { fields, from }] of Object.entries(VALID)) {
    const target = /** @type {any} */ (targetOf(type));
    assert.deepEqual(routeCheck(msg(type, fields), SENDERS[from], target, ENV), { ok: true }, type);
  }
});

test('routeCheck rejects every sender kind that is not in the table of allowed senders', () => {
  const kinds = /** @type {(keyof typeof SENDERS)[]} */ (Object.keys(SENDERS));
  for (const [type, { fields }] of Object.entries(VALID)) {
    const target = /** @type {any} */ (targetOf(type));
    for (const kind of kinds) {
      const allowed = ALLOWED_SENDERS[type]?.includes(kind);
      const result = routeCheck(msg(type, fields), SENDERS[kind], target, ENV);
      assert.deepEqual(
        result,
        allowed ? { ok: true } : errorResponse(ERR.E_FORBIDDEN_SENDER, 'This message is not allowed.'),
        `${type} from ${kind}`,
      );
    }
  }
});

test('routeCheck returns null when the message is for another target or is not a message', () => {
  const m = msg(MSG.PING, {});
  assert.equal(routeCheck(m, SENDERS.sw, TARGET.SW, ENV), null);
  assert.equal(routeCheck(m, SENDERS.sw, TARGET.PAGE, ENV), null);
  for (const junk of [null, undefined, 'x', 7, [], {}, { target: 'sw' }]) {
    const result = routeCheck(junk, SENDERS.popup, TARGET.SW, ENV);
    assert.ok(result === null || result.ok === false, String(JSON.stringify(junk)));
  }
  assert.equal(routeCheck('x', SENDERS.popup, TARGET.SW, ENV), null);
  assert.equal(routeCheck({ v: 1, target: 'offscreen', type: 'off/ping' }, SENDERS.sw, TARGET.SW, ENV), null);
});

test('routeCheck rejects a sender from another extension or without an id', () => {
  const m = msg(MSG.FOCUS_RECORDING, {});
  const other = { id: 'zzzz', url: url('src/popup/popup.html') };
  const none = { url: url('src/popup/popup.html') };
  for (const sender of [other, none, null, undefined]) {
    const result = routeCheck(m, sender, TARGET.SW, ENV);
    assert.equal(result && 'error' in result ? result.error.code : null, ERR.E_FORBIDDEN_SENDER);
  }
});

test('routeCheck rejects a wrong version, an unknown type and a type for another target', () => {
  const code = (/** @type {unknown} */ m, /** @type {any} */ target = TARGET.SW) => {
    const result = routeCheck(m, SENDERS.popup, target, ENV);
    return result && 'error' in result ? result.error.code : result;
  };
  assert.equal(code({ ...msg(MSG.FOCUS_RECORDING, {}), v: 2 }), ERR.E_BAD_MESSAGE);
  assert.equal(code({ ...msg(MSG.FOCUS_RECORDING, {}), v: undefined }), ERR.E_BAD_MESSAGE);
  assert.equal(code({ v: 1, target: 'sw', type: 'sw/nope' }), ERR.E_BAD_MESSAGE);
  assert.equal(code({ v: 1, target: 'sw', type: 'toString' }), ERR.E_BAD_MESSAGE);
  assert.equal(code({ v: 1, target: 'sw', type: 7 }), ERR.E_BAD_MESSAGE);
  assert.equal(code({ v: 1, target: 'sw', type: MSG.PING }), ERR.E_BAD_MESSAGE, 'off/ping sent to sw');
});

test('routeCheck rejects missing, extra and malformed fields', () => {
  const code = (/** @type {Record<string, unknown>} */ m) => {
    const result = routeCheck(m, SENDERS.popup, TARGET.SW, ENV);
    return result && 'error' in result ? result.error.code : result;
  };
  const good = msg(MSG.INJECT_UI, { tabId: 7 });
  assert.deepEqual(code(good), { ok: true });
  assert.equal(code({ ...good, extra: 1 }), ERR.E_BAD_MESSAGE, 'extra');
  const { tabId: _tabId, ...missing } = good;
  assert.equal(code(missing), ERR.E_BAD_MESSAGE, 'missing');
  for (const bad of ['7', -1, 1.5, null, NaN, undefined]) {
    assert.equal(code({ ...good, tabId: bad }), ERR.E_BAD_MESSAGE, String(bad));
  }
  assert.equal(code({ ...msg(MSG.FOCUS_RECORDING, {}), x: 1 }), ERR.E_BAD_MESSAGE, 'field on a type with none');
});

test('field rules: sessionId, videoId, streamId, screenshot, words', () => {
  const ok = (/** @type {string} */ type, /** @type {Record<string, unknown>} */ fields, /** @type {keyof typeof SENDERS} */ from) => {
    const result = routeCheck(msg(type, fields), SENDERS[from], /** @type {any} */ (targetOf(type)), ENV);
    return result !== null && result.ok === true;
  };
  const start = VALID[MSG.REC_START]?.fields ?? {};
  assert.ok(ok(MSG.REC_START, { ...start, streamId: 'x'.repeat(512) }, 'popup'));
  assert.ok(!ok(MSG.REC_START, { ...start, streamId: 'x'.repeat(513) }, 'popup'));
  assert.ok(!ok(MSG.REC_START, { ...start, streamId: '' }, 'popup'));
  assert.ok(!ok(MSG.COUNTDOWN_DONE, { sessionId: SESSION.toUpperCase() }, 'frame'), 'lowercase only');
  assert.ok(!ok(MSG.COUNTDOWN_DONE, { sessionId: '3f1c9d2e-7a4b-1c8e-9b1a-5d6e7f809a1b' }, 'frame'), 'v4 only');
  assert.ok(!ok(MSG.JOB_DELETE, { videoId: 'v_short', origin: null }, 'popup'));
  assert.ok(!ok(MSG.JOB_DELETE, { videoId: `${VIDEO}\n`, origin: null }, 'popup'));
  // The server a recording that is only there is deleted from: an exact origin.
  assert.ok(ok(MSG.JOB_DELETE, { videoId: VIDEO, origin: 'https://shuttle.example.workers.dev' }, 'library'));
  assert.ok(ok(MSG.JOB_DELETE, { videoId: VIDEO, origin: 'http://127.0.0.1:8787' }, 'library'));
  for (const origin of ['', 'null', 'https://a.example/', 'https://a.example/x', 'https://u@a.example', 'file:///x', 'javascript:1', 5]) {
    assert.ok(!ok(MSG.JOB_DELETE, { videoId: VIDEO, origin }, 'library'), String(origin));
  }
  assert.ok(!ok(MSG.JOB_KICK, { videoId: 'nope' }, 'library'));
  const add = VALID[MSG.STEP_ADD]?.fields ?? {};
  const none = { screenshot: null, shotRects: null, shotViewport: null, shotAt: null };
  assert.ok(ok(MSG.STEP_ADD, { ...add, ...none, reuseLast: true }, 'sw'));
  assert.ok(ok(MSG.STEP_ADD, { ...add, ...none, noPicture: true }, 'sw'));
  assert.ok(!ok(MSG.STEP_ADD, { ...add, reuseLast: true }, 'sw'), 'reuseLast with a screenshot');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, shotRects: null }, 'sw'), 'a picture without its blur');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, ...none, shotRects: [] }, 'sw'), 'a blur without a picture');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, noPicture: true }, 'sw'), 'noPicture with a picture');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, shotRects: [{ x: Infinity, y: 0, width: 1, height: 1 }] }, 'sw'), 'rects must be finite');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, shotViewport: { width: 0, height: 720, devicePixelRatio: 1 } }, 'sw'), 'viewport must be real');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, screenshot: 'data:image/jpeg;base64,AAAA' }, 'sw'), 'png only');
  assert.ok(!ok(MSG.STEP_ADD, { ...add, screenshot: `data:image/png;base64,${'A'.repeat(40 * 1024 * 1024)}` }, 'sw'), '40 MB cap');
  const steps = { sessionId: SESSION, hideEmails: false, pauses: [] };
  assert.ok(ok(MSG.STEPS_START, { ...steps, words: Array.from({ length: 50 }, () => 'w') }, 'sw'));
  assert.ok(!ok(MSG.STEPS_START, { ...steps, words: Array.from({ length: 51 }, () => 'w') }, 'sw'));
  assert.ok(!ok(MSG.STEPS_START, { ...steps, words: [''] }, 'sw'));
  assert.ok(!ok(MSG.STEPS_START, { ...steps, words: ['x'.repeat(41)] }, 'sw'));
  assert.ok(ok(MSG.STEPS_START, { ...steps, words: ['x'.repeat(40)] }, 'sw'));
});

test('off/command: reason is required with stop and null otherwise', () => {
  const check = (/** @type {string} */ command, /** @type {unknown} */ reason) => {
    const result = routeCheck(msg(MSG.COMMAND, { sessionId: SESSION, command, reason }), SENDERS.frame, TARGET.OFFSCREEN, ENV);
    return result !== null && result.ok === true;
  };
  assert.ok(check('stop', 'tab-closed'));
  assert.ok(check('pause', null));
  assert.ok(!check('stop', null));
  assert.ok(!check('pause', 'stopped'));
  assert.ok(!check('stop', 'because'));
  assert.ok(!check('explode', null));
  for (const reason of ['stopped', 'tab-closed', 'source-ended', 'limit', 'disk-low']) assert.ok(check('stop', reason), reason);
});

test('senderKind reads the kind from the sender, not from fields', () => {
  for (const [kind, sender] of Object.entries(SENDERS)) {
    assert.equal(senderKind(sender, ENV), kind, kind);
  }
  assert.equal(senderKind({ id: ID, url: ENV.swUrl, tab: { id: 1 } }, ENV), 'unknown', 'a tab cannot be the sw');
  assert.equal(senderKind({ id: 'other', url: ENV.swUrl }, ENV), 'unknown');
  assert.equal(senderKind({ id: ID }, ENV), 'unknown');
  assert.equal(senderKind({ id: ID, url: 'not a url' }, ENV), 'unknown');
  assert.equal(senderKind({ id: ID, url: 'https://example.com/a' }, ENV), 'unknown', 'no tab, not extension');
  assert.equal(senderKind({ id: ID, url: url('src/page/steps.js') }, ENV), 'unknown');
  assert.equal(senderKind({ id: ID, url: url('src/popupx/a.html') }, ENV), 'unknown');
  assert.equal(senderKind(null, ENV), 'unknown');
  // A page cannot pass for an extension page by putting the path in its own URL.
  assert.equal(senderKind({ id: ID, url: 'https://evil.example/src/popup/popup.html', tab: { id: 1 } }, ENV), 'content');
});

test('makeMessage builds the envelope and refuses a type for the wrong target', () => {
  assert.deepEqual(makeMessage(TARGET.SW, MSG.INJECT_UI, { tabId: 3 }), { v: 1, target: 'sw', type: 'sw/inject-ui', tabId: 3 });
  assert.deepEqual(makeMessage(TARGET.OFFSCREEN, MSG.PING), { v: 1, target: 'offscreen', type: 'off/ping' });
  assert.throws(() => makeMessage(TARGET.SW, MSG.PING, {}), (e) => e instanceof ShuttleError && e.code === ERR.E_BAD_MESSAGE);
  assert.throws(() => makeMessage(TARGET.SW, 'sw/nope', {}), ShuttleError);
  // Fields cannot override the envelope.
  const forged = makeMessage(TARGET.SW, MSG.FOCUS_RECORDING, { v: 9, target: 'page', type: 'x' });
  assert.deepEqual([forged['v'], forged['target'], forged['type']], [1, 'sw', 'sw/focus-recording']);
});

test('ShuttleError, errorResponse and toErrorResponse', () => {
  const e = new ShuttleError(ERR.E_AI_LIMIT, 'Too much.');
  assert.equal(e.name, 'ShuttleError');
  assert.equal(e.code, 'E_AI_LIMIT');
  assert.equal(e.message, 'Too much.');
  assert.equal(e.retryAt, undefined);
  assert.ok(e instanceof Error);
  assert.deepEqual(errorResponse('E_X', 'm'), { ok: false, error: { code: 'E_X', message: 'm' } });
  assert.deepEqual(toErrorResponse(e), { ok: false, error: { code: 'E_AI_LIMIT', message: 'Too much.' } });
  for (const other of [new Error('secret path C:\\Users\\x'), 'text', null, { code: 'E_NOT_FOUND' }]) {
    assert.deepEqual(toErrorResponse(other), {
      ok: false,
      error: { code: 'E_INTERNAL', message: 'Something went wrong. Try again.' },
    });
  }
});

test('ERR has every extension code of section 6.2, each equal to its key', () => {
  const codes = [
    'E_BAD_MESSAGE', 'E_FORBIDDEN_SENDER', 'E_INTERNAL', 'E_NO_MIC_PERMISSION', 'E_MIC_BLOCKED',
    'E_NO_CAMERA', 'E_RESTRICTED_PAGE', 'E_PICKER_CANCELLED', 'E_CAPTURE_FAILED', 'E_ALREADY_RECORDING',
    'E_NOT_RECORDING', 'E_TAB_CLOSED', 'E_SOURCE_ENDED', 'E_TOO_LONG', 'E_DISK_LOW',
    'E_PERMISSION_REFUSED', 'E_NOT_FOUND', 'E_PREPARE_FAILED', 'E_SERVER_UNREACHABLE', 'E_SERVER_AUTH',
    'E_SERVER_FULL', 'E_SERVER_VERSION', 'E_EXTENSION_OLD', 'E_SERVER_NOT_SHUTTLE', 'E_SERVER_OTHER', 'E_SERVER_RATE_LIMITED',
    'E_SERVER_REJECTED', 'E_SERVER_CONFLICT', 'E_AI_LIMIT', 'E_AI_FAILED',
  ];
  assert.deepEqual(Object.keys(ERR).sort(), [...codes].sort());
  for (const [key, value] of Object.entries(ERR)) assert.equal(value, key);
  assert.ok(Object.isFrozen(ERR));
});

test('isSessionId and isVideoId', () => {
  assert.ok(isSessionId(SESSION));
  for (const bad of ['', 'x', SESSION.slice(1), `${SESSION}0`, `${SESSION}\n`, 7, null]) assert.ok(!isSessionId(bad), String(bad));
  assert.ok(isVideoId(VIDEO));
  assert.ok(isVideoId('v_abc-_ABC1234567890abcd'));
  for (const bad of ['', 'v_', `v_${'A'.repeat(21)}`, `v_${'A'.repeat(23)}`, `x_${'A'.repeat(22)}`, `v_${'A'.repeat(21)}+`, null]) {
    assert.ok(!isVideoId(bad), String(bad));
  }
});

test('isCommand and isJobType', () => {
  for (const c of ['pause', 'resume', 'stop', 'restart', 'discard', 'mute', 'unmute', 'camera-hide', 'camera-show']) assert.ok(isCommand(c), c);
  assert.ok(!isCommand('start') && !isCommand(null));
  for (const j of ['create-remote', 'finish-live', 'tidy', 'render', 'send-final', 'transcribe', 'stitch', 'publish', 'patch', 'delete-remote']) assert.ok(isJobType(j), j);
  assert.ok(!isJobType('upload') && !isJobType(1));
});

test('isRecOptions', () => {
  assert.ok(isRecOptions(recOptions()));
  assert.ok(isRecOptions({ ...recOptions(), kind: 'steps', source: null, camera: false, mic: false }));
  assert.ok(isRecOptions({ ...recOptions(), source: 'camera' }));
  const { micDeviceId: _drop, ...missing } = recOptions();
  assert.ok(!isRecOptions(missing), 'missing key');
  assert.ok(!isRecOptions({ ...recOptions(), extra: 1 }), 'extra key');
  for (const patch of [
    { kind: 'audio' }, { source: 'window' }, { source: null }, { kind: 'steps' }, { camera: 'yes' },
    { quality: '4k' }, { cameraDeviceId: '' }, { cameraDeviceId: 5 }, { micDeviceId: 'x'.repeat(513) }, { countdown: 1 },
  ]) {
    assert.ok(!isRecOptions({ ...recOptions(), ...patch }), JSON.stringify(patch));
  }
  for (const bad of [null, [], 'x', 3]) assert.ok(!isRecOptions(bad));
});

test('isRecState', () => {
  assert.ok(isRecState(recState()));
  assert.ok(isRecState({ ...recState(), kind: 'steps', source: null, tabId: null, windowId: null, state: 'stopped', stopReason: 'limit', warning: 'last-5-min', link: 'https://x/v/y' }));
  assert.ok(!isRecState({ ...recState(), extra: 1 }));
  for (const patch of [
    { sessionId: 'x' }, { videoId: 'x' }, { kind: 'x' }, { source: 'x' }, { state: 'idle' }, { tabId: '1' },
    { tabId: -1 }, { windowId: 1.5 }, { startedAt: -1 }, { activeMs: NaN }, { clockAt: '1' }, { limitMs: 0 },
    { micOn: 1 }, { stepCount: -1 }, { stepCount: 1.5 }, { server: 'ok' }, { link: 5 }, { stopReason: 'x' }, { warning: 'x' },
  ]) {
    assert.ok(!isRecState({ ...recState(), ...patch }), JSON.stringify(patch));
  }
  const { server: _server, ...missing } = recState();
  assert.ok(!isRecState(missing));
  assert.ok(!isRecState(null));
});

test('isJobProgress', () => {
  assert.ok(isJobProgress(PROGRESS));
  assert.ok(isJobProgress({ ...PROGRESS, sending: null, transcript: null, link: 'https://x/v/y' }));
  assert.ok(!isJobProgress({ ...PROGRESS, extra: 1 }));
  assert.ok(!isJobProgress({ ...PROGRESS, edit: 'busy' }));
  assert.ok(!isJobProgress({ ...PROGRESS, sending: { sentBytes: 1 } }));
  assert.ok(!isJobProgress({ ...PROGRESS, transcript: { done: 1, total: 2, state: 'x', retryAt: null } }));
  assert.ok(!isJobProgress(null));
});

test('isStepEvent', () => {
  assert.ok(isStepEvent(stepEvent()));
  assert.ok(isStepEvent({ ...stepEvent(), action: 'navigate', target: null, frame: [{ url: 'https://x/f', selectors: [{ kind: 'xpath', xpath: '/html/body/iframe[1]' }] }] }));
  assert.ok(isStepEvent({ ...stepEvent(), action: 'type', value: null, redactedKind: 'password' }));
  const base = stepEvent();
  const target = /** @type {NonNullable<typeof base.target>} */ (base.target);
  for (const patch of [
    { action: 'hover' }, { atMs: -1 }, { atMs: '1' }, { page: { url: 'x' } }, { page: { url: 5, title: 't' } },
    { frame: 'x' }, { frame: [{ url: 'x' }] }, { target: {} }, { value: 5 }, { key: 5 },
    { redactedKind: 'pin' }, { privateRects: [{ x: 0 }] }, { privateRects: 'x' },
    { viewport: { width: 1, height: 1 } }, { viewport: { width: -1, height: 1, devicePixelRatio: 1 } }, { extra: 1 },
    { target: { ...target, bbox: { x: 'a', y: 0, width: 1, height: 1 } } },
    { target: { ...target, inShadowDom: 'no' } },
    { target: { ...target, candidates: [{ kind: 'magic' }] } },
    { target: { ...target, candidates: [{ kind: 'css', css: 5 }] } },
    { target: { ...target, candidates: [{ kind: 'css', evil: 'x' }] } },
    { target: { ...target, candidates: Array.from({ length: 21 }, () => ({ kind: 'css', css: 'a' })) } },
    { target: { ...target, role: 'x'.repeat(65) } },
  ]) {
    assert.ok(!isStepEvent({ ...base, ...patch }), JSON.stringify(patch).slice(0, 80));
  }
  assert.ok(!isStepEvent(null) && !isStepEvent([]));
});

test('frame layout messages: bounded numbers, no negative size, focus-page carries zeros', () => {
  const frame = SENDERS.frame;
  const ok = (/** @type {Record<string, unknown>} */ f) => routeCheck(msg(MSG.FRAME_LAYOUT, { sessionId: SESSION, ...f }), frame, 'sw', ENV);
  assert.deepEqual(ok({ op: 'size', x: 0, y: 4000 }), { ok: true });
  assert.deepEqual(ok({ op: 'move', x: -4000, y: 4000 }), { ok: true });
  assert.deepEqual(ok({ op: 'focus-page', x: 0, y: 0 }), { ok: true });
  for (const bad of [
    { op: 'size', x: -1, y: 10 },
    { op: 'move', x: 4001, y: 0 },
    { op: 'move', x: Number.NaN, y: 0 },
    { op: 'focus-page', x: 1, y: 0 },
    { op: 'resize', x: 1, y: 1 },
    { op: 'move', x: 1 },
  ]) {
    assert.equal(/** @type {any} */ (ok(bad))?.error?.code, ERR.E_BAD_MESSAGE, JSON.stringify(bad));
  }
  const page = (/** @type {Record<string, unknown>} */ f) =>
    routeCheck(msg(MSG.UI_FRAME_LAYOUT, { sessionId: SESSION, op: 'move', x: 1, y: 1, ...f }), SENDERS.sw, 'page', ENV);
  assert.deepEqual(page({ frame: 'countdown' }), { ok: true });
  assert.equal(/** @type {any} */ (page({ frame: 'popup' }))?.error?.code, ERR.E_BAD_MESSAGE);
});

test('frameKindOf reads the frame kind from an extension frame URL only', () => {
  assert.equal(frameKindOf('chrome-extension://abc/src/page/frames/pill.html'), 'pill');
  assert.equal(frameKindOf('chrome-extension://abc/src/page/frames/bubble.html#x'), 'bubble');
  assert.equal(frameKindOf('chrome-extension://abc/src/page/frames/countdown.html?a=1'), 'countdown');
  assert.equal(frameKindOf('chrome-extension://abc/src/page/frames/pill.js'), null);
  assert.equal(frameKindOf('chrome-extension://abc/src/popup/popup.html'), null);
  assert.equal(frameKindOf('not a url'), null);
  assert.equal(frameKindOf(undefined), null);
});

test('sw/send takes a boolean cancel, from the review page and the library only', () => {
  for (const cancel of [true, false]) {
    assert.deepEqual(routeCheck(msg(MSG.JOB_SEND, { videoId: VIDEO, cancel }), SENDERS.review, TARGET.SW, ENV), { ok: true });
  }
  for (const cancel of ['yes', 1, null]) {
    const result = routeCheck(msg(MSG.JOB_SEND, { videoId: VIDEO, cancel }), SENDERS.review, TARGET.SW, ENV);
    assert.equal(result && 'error' in result ? result.error.code : null, ERR.E_BAD_MESSAGE, String(cancel));
  }
  assert.deepEqual([...(ALLOWED_SENDERS[MSG.JOB_SEND] ?? [])].sort(), ['library', 'review']);
  assert.deepEqual(ALLOWED_SENDERS[MSG.SEND], ['sw']);
});

test('sw/check-step comes from the review page only and takes a well-formed step', () => {
  const step = { urlPattern: 'https://a.example/*', frame: ['https://f.example/x'], role: null, name: null, selectors: [{ kind: 'css', css: 'a', matches: 1 }] };
  const send = (/** @type {Record<string, unknown>} */ f, kind = 'review') =>
    routeCheck(msg(MSG.CHECK_STEP, { tabId: 1, step, highlight: false, ...f }), /** @type {any} */ (SENDERS)[kind], TARGET.SW, ENV);
  assert.deepEqual(send({}), { ok: true });
  assert.deepEqual([...(ALLOWED_SENDERS[MSG.CHECK_STEP] ?? [])], ['review']);
  for (const kind of ['popup', 'library', 'content', 'frame', 'options']) {
    assert.equal(/** @type {any} */ (send({}, kind))?.error?.code, ERR.E_FORBIDDEN_SENDER, kind);
  }
  for (const bad of [
    { tabId: -1 },
    { tabId: '1' },
    { highlight: 'yes' },
    { step: { ...step, extra: 1 } },
    { step: { ...step, selectors: Array.from({ length: 6 }, () => step.selectors[0]) } },
    { step: { ...step, selectors: [{ kind: 'script', css: 'a' }] } },
    { step: { ...step, selectors: [{ kind: 'css', css: 'a', onclick: 'x' }] } },
    { step: { ...step, frame: [1] } },
    { step: { ...step, urlPattern: 5 } },
  ]) {
    assert.equal(/** @type {any} */ (send(bad))?.error?.code, ERR.E_BAD_MESSAGE, JSON.stringify(bad));
  }
});
