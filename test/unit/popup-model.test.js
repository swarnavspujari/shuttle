// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  devicePermissionState,
  effectiveSource,
  needsAllSitesAsk,
  pickNotices,
  recordLabel,
  recordingHeading,
  showSiteOnlyLine,
  sourceName,
  splitShortcut,
  stepsText,
} from '../../src/popup/model.js';

const fmt = {
  date: () => '13 Dec',
  time: () => '14:05',
  duration: () => '2:57',
  bytes: (/** @type {number} */ n) => `${(n / 1e9).toFixed(1)} GB`,
};
const base = {
  lastError: null,
  recovered: null,
  configured: true,
  serverStatus: null,
  freeBytes: null,
  diskWarnBytes: 2_000_000_000,
  fmt,
};
/** @param {Record<string, unknown>} patch */
const notices = (patch) => pickNotices(/** @type {any} */ ({ ...base, ...patch }));
const GB = 1e9;

test('Record is named by its source, so the source is spoken', () => {
  assert.equal(recordLabel('tab'), 'Record this tab');
  assert.equal(recordLabel('screen'), 'Record screen or window');
  assert.equal(recordLabel('camera'), 'Record camera only');
});

test('splitShortcut splits the keys and tolerates no shortcut', () => {
  assert.deepEqual(splitShortcut('Alt+Shift+R'), ['Alt', 'Shift', 'R']);
  assert.deepEqual(splitShortcut(''), []);
  assert.deepEqual(splitShortcut(/** @type {any} */ (undefined)), []);
});

test('a restricted page turns "This tab" into "Screen or window"', () => {
  assert.equal(effectiveSource('tab', true), 'screen');
  assert.equal(effectiveSource('tab', false), 'tab');
  assert.equal(effectiveSource('camera', true), 'camera');
});

test('the one-time ask: S-02 AC12', () => {
  const on = { kind: /** @type {const} */ ('video'), source: /** @type {const} */ ('tab'), cameraOn: true, captureSteps: false, granted: false, asked: false };
  assert.equal(needsAllSitesAsk(on), true);
  assert.equal(needsAllSitesAsk({ ...on, cameraOn: false }), false, 'no camera and no steps: nothing to keep');
  assert.equal(needsAllSitesAsk({ ...on, cameraOn: false, captureSteps: true }), true);
  assert.equal(needsAllSitesAsk({ ...on, source: 'screen' }), false, 'screen mode draws the camera into the video');
  assert.equal(needsAllSitesAsk({ ...on, asked: true }), false, 'never again once shown');
  assert.equal(needsAllSitesAsk({ ...on, granted: true }), false);
  assert.equal(needsAllSitesAsk({ ...on, kind: 'steps', source: 'screen', cameraOn: false }), true);
});

test('the "site only" line needs the ask to have been shown', () => {
  const o = { source: /** @type {const} */ ('tab'), cameraOn: true, captureSteps: false, granted: false, asked: true };
  assert.equal(showSiteOnlyLine(o), true);
  assert.equal(showSiteOnlyLine({ ...o, asked: false }), false);
  assert.equal(showSiteOnlyLine({ ...o, granted: true }), false);
  assert.equal(showSiteOnlyLine({ ...o, cameraOn: false }), false);
});

test('device permission states pick the popup layout', () => {
  assert.equal(devicePermissionState('granted', 'granted'), 'ready');
  assert.equal(devicePermissionState('prompt', 'granted'), 'ask');
  assert.equal(devicePermissionState('granted', 'prompt'), 'ask');
  assert.equal(devicePermissionState('denied', 'granted'), 'blocked');
  assert.equal(devicePermissionState('granted', 'denied'), 'ready');
  assert.equal(devicePermissionState(null, null), 'ready');
});

test('notices: none when all is well', () => {
  assert.deepEqual(notices({}), []);
  assert.deepEqual(notices({ serverStatus: { ok: true, code: null, usage: { bytes: GB, videos: 1, capBytes: 9 * GB, maxVideoBytes: 4 * GB }, checkedAt: 1 } }), []);
});

test('notices: texts are verbatim from screens.md 1.7', () => {
  const usage = (/** @type {number} */ bytes) => ({ bytes, videos: 1, capBytes: 9 * GB, maxVideoBytes: 4 * GB });
  assert.equal(
    notices({ serverStatus: { ok: false, code: 'E_SERVER_UNREACHABLE', usage: null, checkedAt: 1 } })[0]?.text,
    "Can't reach your server. You can still record; we'll send it later.",
  );
  const auth = notices({ serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 } })[0];
  assert.equal(auth?.text, "Your server didn't accept the owner key.");
  assert.deepEqual(auth?.actions, [{ id: 'open-setup', label: 'Fix it' }]);
  assert.equal(
    notices({ serverStatus: { ok: true, code: null, usage: usage(8.2 * GB), checkedAt: 1 } })[0]?.text,
    'Your server is almost full: 8.2 GB of 9.0 GB used.',
  );
  assert.equal(
    notices({ serverStatus: { ok: false, code: 'E_SERVER_FULL', usage: usage(9 * GB), checkedAt: 1 } })[0]?.text,
    'Your server is full (9.0 GB of 9.0 GB). New videos stay on this computer until you free up space.',
  );
  const version = notices({ serverStatus: { ok: false, code: 'E_SERVER_VERSION', usage: null, checkedAt: 1 } })[0];
  assert.equal(version?.text, 'Your server needs an update to work with this version of Shuttle.');
  assert.deepEqual(version?.actions, [{ id: 'open-update', label: 'How to update' }]);
  const newer = notices({ serverStatus: { ok: false, code: 'E_EXTENSION_OLD', usage: null, checkedAt: 1 } })[0];
  assert.equal(newer?.text, 'Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links.');
  assert.ok(!/server needs an update/.test(newer?.text ?? ''));
  assert.equal(notices({ freeBytes: 1.2 * GB })[0]?.text, 'This computer has 1.2 GB free. Long videos may stop early.');
  const cut = notices({ recovered: { id: 'v_x', createdAt: 1, durationMs: 1 } })[0];
  assert.equal(cut?.text, "A recording was cut short on 13 Dec at 14:05 (2:57). It's saved.");
  assert.deepEqual(cut?.actions.map((a) => a.label), ['Open', 'Delete']);
});

test('notices: no server notices when no server is set up', () => {
  assert.deepEqual(notices({ configured: false, serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 } }), []);
});

test('notices: at most two, most severe first', () => {
  const list = notices({
    freeBytes: 1 * GB, // warn
    recovered: { id: 'v_x', createdAt: 1, durationMs: 1 }, // warn
    serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 }, // danger
  });
  assert.equal(list.length, 2);
  assert.equal(list[0]?.id, 'server-auth');
  assert.equal(list[1]?.tone, 'warn');
});

test('notices: a failed start shows the capture text', () => {
  const list = notices({ lastError: { code: 'E_CAPTURE_FAILED', at: 1 } });
  assert.equal(list[0]?.text, "Shuttle couldn't start recording. Close other apps that record the screen, then try again.");
  assert.deepEqual(notices({ lastError: { code: 'E_SOMETHING_ELSE', at: 1 } }), []);
});

test('recording view words', () => {
  const rec = /** @type {any} */ ({ kind: 'video', state: 'recording', stepCount: 6 });
  assert.equal(recordingHeading(rec), 'Recording');
  assert.equal(recordingHeading({ ...rec, state: 'paused' }), 'Paused');
  assert.equal(recordingHeading({ ...rec, kind: 'steps' }), 'Capturing steps');
  assert.equal(stepsText(1), '1 step');
  assert.equal(stepsText(6), '6 steps');
  assert.equal(stepsText(0), '0 steps');
  assert.equal(sourceName('screen'), 'Screen or window');
  assert.equal(sourceName('tab'), 'This tab');
});
