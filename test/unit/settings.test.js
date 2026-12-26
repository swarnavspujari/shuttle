// @ts-check
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { isRecOptions } from '../../src/shared/protocol.js';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  saveSettings,
  toRecOptions,
} from '../../src/shared/settings.js';

/** A tiny `chrome.storage.local` that keeps its data in a Map. */
function installFakeChrome() {
  /** @type {Map<string, unknown>} */
  const data = new Map();
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async (/** @type {string} */ key) => (data.has(key) ? { [key]: data.get(key) } : {}),
          set: async (/** @type {Record<string, unknown>} */ items) => {
            for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value));
          },
        },
      },
    },
  });
  return data;
}

/** @type {Map<string, unknown>} */
let data;
beforeEach(() => {
  data = installFakeChrome();
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
});

test('the defaults are the values of section 16.4', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), {
    version: 1,
    source: 'tab',
    cameraOn: true,
    cameraDeviceId: null,
    micOn: true,
    micDeviceId: null,
    captureSteps: false,
    countdown: true,
    shrinkControls: true,
    quality: 'high',
    tabAudio: true,
    copyLinkOnStop: true,
    linkExpiry: 'never',
    linkPassword: false,
    linkDownload: false,
    hideEmails: true,
    hideWords: [],
    allSitesAsked: false,
    lastKind: 'video',
    keepHere: false,
    stepsHintSeen: false,
    screenBubble: { corner: 'bottom-left', size: 'M' },
  });
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS.screenBubble));
});

test('normalizeSettings turns anything that is not an object into the defaults', () => {
  for (const raw of [undefined, null, 'x', 5, [], true]) {
    assert.deepEqual(normalizeSettings(raw), DEFAULT_SETTINGS, String(raw));
  }
});

test('normalizeSettings returns a new object each time, never the frozen defaults', () => {
  const a = normalizeSettings({});
  a.hideWords.push('x');
  a.screenBubble.size = 'L';
  assert.deepEqual(normalizeSettings({}).hideWords, []);
  assert.equal(normalizeSettings({}).screenBubble.size, 'M');
  assert.notEqual(normalizeSettings({}).screenBubble, DEFAULT_SETTINGS.screenBubble);
});

test('normalizeSettings keeps valid values and is idempotent', () => {
  const raw = {
    version: 1,
    source: 'screen',
    cameraOn: false,
    cameraDeviceId: 'cam-1',
    micOn: false,
    micDeviceId: 'mic-1',
    captureSteps: true,
    countdown: false,
    shrinkControls: false,
    quality: 'highest',
    tabAudio: false,
    copyLinkOnStop: false,
    linkExpiry: '7d',
    linkPassword: true,
    linkDownload: true,
    hideEmails: false,
    hideWords: ['acme', 'project x'],
    allSitesAsked: true,
    lastKind: 'steps',
    keepHere: true,
    stepsHintSeen: true,
    screenBubble: { corner: 'top-right', size: 'S' },
  };
  assert.deepEqual(normalizeSettings(raw), raw);
  assert.deepEqual(normalizeSettings(normalizeSettings(raw)), raw);
});

test('normalizeSettings drops unknown keys and replaces bad values with the default', () => {
  const result = normalizeSettings({
    evil: 1,
    version: 7,
    source: 'window',
    cameraOn: 'yes',
    cameraDeviceId: '',
    micDeviceId: 12,
    quality: '8k',
    linkExpiry: '2d',
    hideWords: 'x',
    screenBubble: { corner: 'middle', size: 'XL', extra: 1 },
  });
  assert.deepEqual(result, DEFAULT_SETTINGS);
  assert.ok(!('evil' in result));
  assert.deepEqual(normalizeSettings({ screenBubble: 'x' }).screenBubble, { corner: 'bottom-left', size: 'M' });
  assert.deepEqual(normalizeSettings({ screenBubble: { corner: 'top-left' } }).screenBubble, { corner: 'top-left', size: 'M' });
});

test('hideWords: trimmed, 1 to 40 characters, at most 50, non-strings dropped', () => {
  const words = normalizeSettings({ hideWords: ['  a  ', '', '   ', 5, null, 'x'.repeat(40), 'x'.repeat(41), 'ok'] }).hideWords;
  assert.deepEqual(words, ['a', 'x'.repeat(40), 'ok']);
  const many = Array.from({ length: 60 }, (_, i) => `w${i}`);
  assert.equal(normalizeSettings({ hideWords: many }).hideWords.length, 50);
  assert.deepEqual(normalizeSettings({ hideWords: many }).hideWords.at(-1), 'w49');
});

test('device ids: 1 to 512 characters or null', () => {
  assert.equal(normalizeSettings({ cameraDeviceId: 'x'.repeat(512) }).cameraDeviceId, 'x'.repeat(512));
  assert.equal(normalizeSettings({ cameraDeviceId: 'x'.repeat(513) }).cameraDeviceId, null);
});

test('loadSettings returns the defaults when nothing is saved, and repairs a damaged record', async () => {
  assert.deepEqual(await loadSettings(), DEFAULT_SETTINGS);
  data.set('settings', { source: 'camera', quality: 'bogus', other: 1 });
  assert.deepEqual(await loadSettings(), { ...DEFAULT_SETTINGS, source: 'camera' });
});

test('saveSettings merges a patch, normalizes it, saves it and returns it', async () => {
  const first = await saveSettings({ source: 'screen', hideWords: ['acme'] });
  assert.equal(first.source, 'screen');
  assert.deepEqual(data.get('settings'), first);
  const second = await saveSettings({ quality: 'standard' });
  assert.equal(second.source, 'screen', 'earlier values are kept');
  assert.deepEqual(second.hideWords, ['acme']);
  assert.equal(second.quality, 'standard');
  const bad = await saveSettings(/** @type {any} */ ({ quality: 'nope', unknown: 1 }));
  assert.equal(bad.quality, 'high', 'a bad value falls back to the default');
  assert.ok(!('unknown' in /** @type {object} */ (data.get('settings'))));
});

test('toRecOptions: video options follow the settings and pass the protocol validator', () => {
  const options = toRecOptions(normalizeSettings({ source: 'screen', cameraOn: false, micDeviceId: 'm', captureSteps: true, quality: 'highest', countdown: false }), 'video');
  assert.deepEqual(options, {
    kind: 'video',
    source: 'screen',
    camera: false,
    cameraDeviceId: null,
    mic: true,
    micDeviceId: 'm',
    tabAudio: true,
    captureSteps: true,
    quality: 'highest',
    countdown: false,
    keepHere: false,
  });
  assert.ok(isRecOptions(options));
});

test('toRecOptions: camera-only always has the camera on', () => {
  const options = toRecOptions(normalizeSettings({ source: 'camera', cameraOn: false }), 'video');
  assert.equal(options.camera, true);
  assert.ok(isRecOptions(options));
});

test('toRecOptions: capture steps only has no source, camera, tab audio or countdown; the microphone is the narration', () => {
  const options = toRecOptions(normalizeSettings({ cameraDeviceId: 'c', micDeviceId: 'm' }), 'steps');
  assert.deepEqual(options, {
    kind: 'steps',
    source: null,
    camera: false,
    cameraDeviceId: null,
    mic: true,
    micDeviceId: 'm',
    tabAudio: false,
    captureSteps: true,
    quality: 'high',
    countdown: false,
    keepHere: false,
  });
  assert.ok(isRecOptions(options));
  assert.equal(toRecOptions(normalizeSettings({ micOn: false }), 'steps').mic, false, 'Narrate off: no microphone');
});

test('normalizeSettings: lastKind and stepsHintSeen default to video and false, bad values too', () => {
  assert.equal(normalizeSettings({}).lastKind, 'video');
  assert.equal(normalizeSettings({}).stepsHintSeen, false);
  assert.equal(normalizeSettings({ lastKind: 'camera', stepsHintSeen: 'yes' }).lastKind, 'video');
  assert.equal(normalizeSettings({ lastKind: 'camera', stepsHintSeen: 'yes' }).stepsHintSeen, false);
  assert.equal(normalizeSettings({ lastKind: 'steps' }).lastKind, 'steps');
});
