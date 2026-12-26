// @ts-check
/**
 * User settings in `chrome.storage.local` key `settings` (sections 7.1 and 16.4 of
 * docs/contracts.md). Every value that is read goes through `normalizeSettings`, so a damaged
 * or older record never reaches the rest of the code.
 *
 * The "also hide" words are the exception: content scripts can read `chrome.storage.local`, so
 * they live in the extension's own IndexedDB (`src/store/db.js`), and the `settings` record keeps
 * an empty list. An older record that still has words keeps working until the next save moves
 * them (`moveHideWords`).
 */

import { getHideWords, setHideEmails, setHideWords } from '../store/db.js';

/** @typedef {import('./types.js').RecOptions} RecOptions */

/**
 * @typedef {Object} Settings
 * @property {1} version
 * @property {'tab'|'screen'|'camera'} source
 * @property {boolean} cameraOn
 * @property {string|null} cameraDeviceId
 * @property {boolean} micOn
 * @property {string|null} micDeviceId
 * @property {boolean} captureSteps
 * @property {boolean} countdown
 * @property {boolean} shrinkControls
 * @property {'standard'|'high'|'highest'} quality
 * @property {boolean} tabAudio
 * @property {boolean} copyLinkOnStop
 * @property {'never'|'1d'|'7d'|'30d'} linkExpiry
 * @property {boolean} linkPassword
 * @property {boolean} linkDownload
 * @property {boolean} hideEmails
 * @property {string[]} hideWords (at most 50, each 1 to 40 characters)
 * @property {boolean} allSitesAsked true once the all-pages ask (section 3.6) was shown
 * @property {'video'|'steps'} lastKind The kind the popup preselects (the last one started or picked).
 * @property {boolean} keepHere The popup's "Keep on this computer": new recordings are not sent to the server.
 * @property {boolean} stepsHintSeen true once the "Steps + narration" hint was closed or a steps capture started
 * @property {{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right',
 *   size: 'S'|'M'|'L' }} screenBubble
 */

export const SETTINGS_KEY = 'settings';
export const MAX_HIDE_WORDS = 50;
export const MAX_HIDE_WORD_LENGTH = 40;
const MAX_DEVICE_ID_LENGTH = 512;

export const DEFAULT_SETTINGS = Object.freeze({
  version: /** @type {1} */ (1),
  source: /** @type {Settings['source']} */ ('tab'),
  cameraOn: true,
  cameraDeviceId: /** @type {string|null} */ (null),
  micOn: true,
  micDeviceId: /** @type {string|null} */ (null),
  captureSteps: false,
  countdown: true,
  shrinkControls: true,
  quality: /** @type {Settings['quality']} */ ('high'),
  tabAudio: true,
  copyLinkOnStop: true,
  linkExpiry: /** @type {Settings['linkExpiry']} */ ('never'),
  linkPassword: false,
  linkDownload: false,
  hideEmails: true,
  hideWords: /** @type {readonly string[]} */ (Object.freeze([])),
  allSitesAsked: false,
  lastKind: /** @type {Settings['lastKind']} */ ('video'),
  keepHere: false,
  stepsHintSeen: false,
  screenBubble: Object.freeze({
    corner: /** @type {Settings['screenBubble']['corner']} */ ('bottom-left'),
    size: /** @type {Settings['screenBubble']['size']} */ ('M'),
  }),
});

const SOURCES = /** @type {const} */ (['tab', 'screen', 'camera']);
const QUALITIES = /** @type {const} */ (['standard', 'high', 'highest']);
const EXPIRIES = /** @type {const} */ (['never', '1d', '7d', '30d']);
const CORNERS = /** @type {const} */ (['top-left', 'top-right', 'bottom-left', 'bottom-right']);
const SIZES = /** @type {const} */ (['S', 'M', 'L']);
const KINDS = /** @type {const} */ (['video', 'steps']);

/**
 * @template {string} T
 * @param {unknown} value
 * @param {readonly T[]} allowed
 * @param {T} fallback
 * @returns {T}
 */
function oneOf(value, allowed, fallback) {
  return typeof value === 'string' && /** @type {readonly string[]} */ (allowed).includes(value)
    ? /** @type {T} */ (value)
    : fallback;
}

/** @param {unknown} value @param {boolean} fallback @returns {boolean} */
function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** @param {unknown} value @returns {string|null} A device id, or null for "default". */
function deviceId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_DEVICE_ID_LENGTH
    ? value
    : null;
}

/** @param {unknown} value @returns {string[]} The valid words, trimmed, at most 50. */
function words(value) {
  if (!Array.isArray(value)) return [];
  /** @type {string[]} */
  const kept = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const word = item.trim();
    if (word.length >= 1 && word.length <= MAX_HIDE_WORD_LENGTH) kept.push(word);
    if (kept.length === MAX_HIDE_WORDS) break;
  }
  return kept;
}

/**
 * Turns anything into valid settings: unknown keys are dropped and a bad value becomes the
 * default for that key.
 * @param {unknown} raw
 * @returns {Settings} A new object that the caller may change.
 */
export function normalizeSettings(raw) {
  const d = DEFAULT_SETTINGS;
  const r = /** @type {Record<string, unknown>} */ (
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}
  );
  const bubble = /** @type {Record<string, unknown>} */ (
    typeof r['screenBubble'] === 'object' && r['screenBubble'] !== null ? r['screenBubble'] : {}
  );
  return {
    version: 1,
    source: oneOf(r['source'], SOURCES, d.source),
    cameraOn: bool(r['cameraOn'], d.cameraOn),
    cameraDeviceId: deviceId(r['cameraDeviceId']),
    micOn: bool(r['micOn'], d.micOn),
    micDeviceId: deviceId(r['micDeviceId']),
    captureSteps: bool(r['captureSteps'], d.captureSteps),
    countdown: bool(r['countdown'], d.countdown),
    shrinkControls: bool(r['shrinkControls'], d.shrinkControls),
    quality: oneOf(r['quality'], QUALITIES, d.quality),
    tabAudio: bool(r['tabAudio'], d.tabAudio),
    copyLinkOnStop: bool(r['copyLinkOnStop'], d.copyLinkOnStop),
    linkExpiry: oneOf(r['linkExpiry'], EXPIRIES, d.linkExpiry),
    linkPassword: bool(r['linkPassword'], d.linkPassword),
    linkDownload: bool(r['linkDownload'], d.linkDownload),
    hideEmails: bool(r['hideEmails'], d.hideEmails),
    hideWords: words(r['hideWords']),
    allSitesAsked: bool(r['allSitesAsked'], d.allSitesAsked),
    lastKind: oneOf(r['lastKind'], KINDS, d.lastKind),
    keepHere: bool(r['keepHere'], d.keepHere),
    stepsHintSeen: bool(r['stepsHintSeen'], d.stepsHintSeen),
    screenBubble: {
      corner: oneOf(bubble['corner'], CORNERS, d.screenBubble.corner),
      size: oneOf(bubble['size'], SIZES, d.screenBubble.size),
    },
  };
}

/** @returns {Promise<Settings>} The saved settings, or the defaults when none are saved. */
export async function loadSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = normalizeSettings(stored[SETTINGS_KEY]);
  const saved = await privateWords();
  if (saved !== null) settings.hideWords = words(saved);
  return settings;
}

/** @returns {Promise<string[]|null>} The words from IndexedDB; null when there are none there or no IndexedDB (unit tests). */
async function privateWords() {
  try {
    return await getHideWords();
  } catch {
    return null;
  }
}

/**
 * Moves words still kept in `chrome.storage.local` (older versions) to IndexedDB. Called by
 * the service worker before step capture starts.
 * @returns {Promise<void>}
 */
export async function moveHideWords() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = /** @type {Record<string, unknown>|undefined} */ (stored[SETTINGS_KEY]);
  if (!raw || !Array.isArray(raw['hideWords']) || raw['hideWords'].length === 0) return;
  await saveSettings({});
}

/**
 * When the extension is updated (`runtime.onInstalled`, reason `update`): moves words still kept
 * in `chrome.storage.local` to IndexedDB (`moveHideWords`) and writes the copy of "hide emails"
 * that the offscreen document reads, so an upgraded install hides what its owner chose at once
 * (not only after the next settings save). A Pattern already on the server is sent again only
 * when its recorded "hide" settings differ from these (`queueStoredChanges`).
 * @returns {Promise<void>}
 */
export async function migrateSettings() {
  await moveHideWords();
  await saveSettings({});
}

/**
 * Merges `patch` into the saved settings, normalizes the result and saves it.
 * @param {Partial<Settings>} patch
 * @returns {Promise<Settings>} The settings as saved.
 */
export function saveSettings(patch) {
  // One save at a time in this page, so quick changes never overwrite each other.
  const run = saving.then(() => save(patch));
  saving = run.catch(() => undefined);
  return run;
}

/** @type {Promise<unknown>} */
let saving = Promise.resolve();

/** @param {Partial<Settings>} patch @returns {Promise<Settings>} */
async function save(patch) {
  const current = await loadSettings();
  const next = normalizeSettings({ ...current, ...patch });
  let kept = next;
  try {
    await setHideWords(next.hideWords);
    await setHideEmails(next.hideEmails);
    kept = { ...next, hideWords: [] };
  } catch {
    // No IndexedDB here (unit tests): the words stay in the record.
  }
  await chrome.storage.local.set({ [SETTINGS_KEY]: kept });
  return next;
}

/**
 * The options for a new recording (the `RecOptions` of the `sw/rec-start` message).
 * "Capture steps only" (`kind: 'steps'`) records no media: no camera, no tab audio, no countdown.
 * The microphone choice is honoured: it is "Narrate", heard only for the transcript (no audio is
 * stored). The camera-only source always has the camera on.
 * @param {Settings} settings
 * @param {'video'|'steps'} kind
 * @returns {RecOptions}
 */
export function toRecOptions(settings, kind) {
  if (kind === 'steps') {
    return {
      kind: 'steps',
      source: null,
      camera: false,
      cameraDeviceId: null,
      mic: settings.micOn,
      micDeviceId: settings.micDeviceId,
      tabAudio: false,
      captureSteps: true,
      quality: settings.quality,
      countdown: false,
      keepHere: settings.keepHere,
    };
  }
  return {
    kind: 'video',
    source: settings.source,
    camera: settings.cameraOn || settings.source === 'camera',
    cameraDeviceId: settings.cameraDeviceId,
    mic: settings.micOn,
    micDeviceId: settings.micDeviceId,
    tabAudio: settings.tabAudio,
    captureSteps: settings.captureSteps,
    quality: settings.quality,
    countdown: settings.countdown,
    keepHere: settings.keepHere,
  };
}

/**
 * The settings the recorder needs but cannot read (contracts 5.2, `off/rec-begin`).
 * @param {Settings} settings
 * @param {number} nowMs
 * @returns {import('./types.js').RecExtras}
 */
export function toRecExtras(settings, nowMs) {
  const days = { never: 0, '1d': 1, '7d': 7, '30d': 30 }[settings.linkExpiry] ?? 0;
  return {
    hideEmails: settings.hideEmails,
    words: settings.hideWords.slice(0, MAX_HIDE_WORDS),
    expiresAt: days > 0 ? new Date(nowMs + days * 86_400_000).toISOString() : null,
    allowDownload: settings.linkDownload,
  };
}
