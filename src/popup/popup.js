// @ts-check
/**
 * The popup (docs/product/screens.md section 1): one popover with the source, the camera and
 * microphone, "Capture steps" and a big Record button. Three views share the page:
 * ready (1.1 to 1.5, 1.7), the one-time all-pages ask (1.8) and recording in progress (1.6).
 */

import { DISK_WARN_BYTES, PATHS } from '../shared/constants.js';
import { MSG, ShuttleError, TARGET } from '../shared/protocol.js';
import { loadSettings, saveSettings, toRecOptions } from '../shared/settings.js';
import { send } from '../shared/messaging.js';
import { elapsedMs, getRecState, onRecState } from '../shared/state.js';
import { confirmDialog } from '../ui/dialog.js';
import { permissionState, listDevices, openStream, stopStream } from '../ui/devices.js';
import { h } from '../ui/dom.js';
import { formatBytes, formatClock, formatDate, formatDuration } from '../ui/format.js';
import { icon } from '../ui/icon.js';
import { dbToFraction, SilenceWatch } from '../ui/level.js';
import { announce, mountLiveRegions } from '../ui/live.js';
import { createMeter } from '../ui/meter.js';
import { watchMicLevel } from '../ui/mic-level.js';
import { showToast } from '../ui/toast.js';
import { hostOf, isRestrictedUrl } from '../ui/urls.js';
import { updateCommands } from './server-note.js';
import * as store from '../store/db.js';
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
} from './model.js';

/** @typedef {import('../shared/settings.js').Settings} Settings */
/** @typedef {import('../shared/types.js').RecState} RecState */
/** @typedef {import('./model.js').Notice} Notice */
/** @typedef {import('../ui/devices.js').Device} Device */

const ALL_SITES = { origins: ['<all_urls>'] };

const S = {
  /** @type {Settings} */
  settings: /** @type {Settings} */ ({}),
  /** @type {RecState|null} */
  rec: null,
  /** @type {{ id: number|null, windowId: number|null, title: string, url: string }|null} */
  tab: null,
  restricted: false,
  /** @type {PermissionState|null} */
  micPerm: null,
  /** @type {PermissionState|null} */
  camPerm: null,
  /** @type {{ cameras: Device[], mics: Device[] }} */
  devices: { cameras: [], mics: [] },
  /** @type {string|null} */
  serverOrigin: null,
  /** @type {import('../shared/types.js').ServerStatus|null} */
  serverStatus: null,
  /** @type {string[]} */
  shortcut: [],
  granted: false,
  /** @type {{ code: string, at: number }|null} */
  lastError: null,
  /** @type {{ id: string, createdAt: number, durationMs: number }|null} */
  recovered: null,
  /** @type {number|null} */
  freeBytes: null,
  /** @type {string|null} */
  shot: null,
  shotTried: false,
  /** @type {'ready'|'ask'|'recording'} */
  view: 'ready',
  /** @type {'video'|'steps'} */
  pendingKind: 'video',
  /** The pending steps capture narrates (started from the Steps only view, where Narrate shows). */
  pendingNarrate: false,
  starting: false,
  /** @type {boolean} */
  silent: false,
  /** @type {boolean} */
  injectedNotice: false,
};

// Live inputs: streams stay open only while the popup is open and are never recorded here.
const live = {
  /** @type {MediaStream|null} */ micStream: null,
  micKey: '',
  /** @type {(() => void)|null} */ stopLevel: null,
  silence: new SilenceWatch(),
  /** @type {MediaStream|null} */ camStream: null,
  camKey: '',
  /** @type {ReturnType<typeof createMeter>|null} */ meter: null,
  /** @type {HTMLVideoElement[]} */ videos: [],
  /** @type {(() => void)|null} */ onSilence: null,
};

/** @type {HTMLElement} */ let mainEl;
/** @type {HTMLElement} */ let footEl;
/** @type {(() => void)|null} */ let teardownView = null;

// ---------------------------------------------------------------------------------------------
// Small helpers

const fmt = {
  date: (/** @type {number} */ ms) => formatDate(ms, Date.now()),
  time: (/** @type {number} */ ms) =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(ms),
  duration: (/** @type {number} */ ms) => formatDuration(ms),
  bytes: (/** @type {number} */ n) => formatBytes(n),
};

/** @param {string} path @returns {string} */
const extUrl = (path) => chrome.runtime.getURL(path);

/** @param {string} path */
async function openPage(path) {
  await chrome.tabs.create({ url: extUrl(path) });
  window.close();
}

/** @returns {'tab'|'screen'|'camera'} */
function source() {
  return effectiveSource(S.settings.source, S.restricted);
}

/** @returns {boolean} The next recording goes to the server (one is set up, and it was not turned off). */
function sends() {
  return S.serverOrigin !== null && !S.settings.keepHere;
}

/** @returns {boolean} The microphone is wanted and allowed. */
function micActive() {
  return S.settings.micOn && S.micPerm === 'granted';
}

/** @param {HTMLElement|null} el */
function focusSoon(el) {
  queueMicrotask(() => el?.focus());
}

// ---------------------------------------------------------------------------------------------
// Live microphone and camera

async function syncMic() {
  const wanted = S.view === 'ready' && micActive() && (readyKind() === 'video' || sends());
  const key = wanted ? (S.settings.micDeviceId ?? 'default') : '';
  if (key === live.micKey) return;
  live.micKey = key;
  live.stopLevel?.();
  live.stopLevel = null;
  stopStream(live.micStream);
  live.micStream = null;
  live.meter?.reset();
  setSilent(false);
  if (!wanted) return;
  const stream = await openStream('audio', S.settings.micDeviceId);
  if (live.micKey !== key || !stream) {
    stopStream(stream);
    if (!stream) live.micKey = '';
    return;
  }
  live.micStream = stream;
  live.silence.reset();
  live.stopLevel = watchMicLevel(stream, (db) => {
    live.meter?.set(dbToFraction(db));
    setSilent(live.silence.update(db, Date.now()));
  });
}

/** @param {boolean} silent */
function setSilent(silent) {
  if (silent === S.silent) return;
  S.silent = silent;
  live.onSilence?.();
  if (silent) announce("We can't hear you. Check your microphone.");
}

async function syncCamera() {
  const wanted =
    S.view === 'ready' && readyKind() === 'video' && S.camPerm === 'granted' &&
    ((source() === 'tab' && S.settings.cameraOn) || source() === 'camera');
  const key = wanted ? (S.settings.cameraDeviceId ?? 'default') : '';
  if (key === live.camKey) {
    bindCamera();
    return;
  }
  live.camKey = key;
  stopStream(live.camStream);
  live.camStream = null;
  bindCamera();
  if (!wanted) return;
  const stream = await openStream('video', S.settings.cameraDeviceId);
  if (live.camKey !== key || !stream) {
    stopStream(stream);
    if (!stream) live.camKey = '';
    return;
  }
  live.camStream = stream;
  bindCamera();
}

function bindCamera() {
  for (const video of live.videos) {
    if (video.srcObject !== live.camStream) video.srcObject = live.camStream;
    if (live.camStream) void video.play().catch(() => undefined);
    video.closest('.pop-cam, .pop-preview')?.toggleAttribute('data-live', live.camStream !== null);
  }
}

function stopAllInputs() {
  live.stopLevel?.();
  live.stopLevel = null;
  stopStream(live.micStream);
  stopStream(live.camStream);
  live.micStream = live.camStream = null;
  live.micKey = live.camKey = '';
}

// ---------------------------------------------------------------------------------------------
// Header, footer, notices

/** Where the kind choice (Video, Steps only) sits: in the bar, so it costs no height. */
const kindSlot = h('div', { class: 'pop-kind-slot' });

function buildHeader() {
  return h(
    'header',
    { class: 'pop-bar' },
    h('img', { class: 'n-glyph', src: '../../icons/logo.svg', alt: '' }),
    h('span', { class: 'n-appname' }, 'Shuttle'),
    h('span', { class: 'n-spacer' }),
    kindSlot,
    h(
      'button',
      {
        type: 'button',
        class: 'n-iconbtn',
        'aria-label': 'Library',
        title: 'Library',
        onclick: () => void openPage(PATHS.library),
      },
      icon('library'),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'n-iconbtn',
        'aria-label': 'Settings',
        title: 'Settings',
        onclick: () => {
          void chrome.runtime.openOptionsPage();
          window.close();
        },
      },
      icon('settings'),
    ),
  );
}

function renderFooter() {
  footEl.replaceChildren();
  footEl.hidden = S.view !== 'ready';
  if (S.view !== 'ready') return;
  footEl.toggleAttribute('data-dest', S.serverOrigin !== null);
  if (S.serverOrigin) {
    footEl.append(
      destination(),
      sends()
        ? h('p', { class: 'pop-foot-text', id: 'pop-dest-hint' }, 'Links go to ', h('span', { class: 'n-strong' }, hostOf(S.serverOrigin)))
        : h('p', { id: 'pop-dest-hint' }, `No link, transcript or ${readyKind() === 'steps' ? 'narration' : 'narrated steps'}: your server makes those. If you remove Shuttle the recording goes too: Save file keeps a copy.`),
    );
  } else {
    footEl.append(
      icon('server', { size: 16 }),
      h('span', { class: 'pop-foot-text' }, 'Saving to this computer only.'),
      h('button', { type: 'button', class: 'n-btn n-btn-link', onclick: () => void openPage(PATHS.setup) }, 'Set up your server'),
    );
  }
}

/** @param {string} id */
async function runNoticeAction(id) {
  if (id === 'open-setup') await openPage(PATHS.setup);
  else if (id === 'open-update') await openPage(`${PATHS.setup}#update`);
  else if (id === 'open-library') await openPage(PATHS.library);
  else if (id === 'open-recovered' && S.recovered) await openPage(`${PATHS.review}?id=${encodeURIComponent(S.recovered.id)}`);
  else if (id === 'delete-recovered' && S.recovered) {
    const recovered = S.recovered;
    const yes = await confirmDialog({
      title: 'Delete the cut-short recording?',
      body: `It's ${formatDuration(recovered.durationMs)} long. This can't be undone.`,
      confirmLabel: 'Delete',
      cancelLabel: 'Keep it',
      danger: true,
    });
    if (!yes) return;
    try {
      await send(TARGET.SW, MSG.JOB_DELETE, { videoId: recovered.id, origin: null });
      S.recovered = null;
      render();
    } catch {
      showToast('Something went wrong. Try again.', { tone: 'danger' });
    }
  } else if (id === 'keep-everywhere') {
    await requestAllSites();
  }
}

/** @returns {Promise<boolean>} */
async function requestAllSites() {
  const answer = chrome.permissions.request(ALL_SITES);
  await saveSettings({ allSitesAsked: true });
  S.settings.allSitesAsked = true;
  const granted = await answer.catch(() => false);
  S.granted = granted;
  render();
  return granted;
}

/**
 * @param {Notice} notice
 * @returns {HTMLElement}
 */
function noticeEl(notice) {
  const lead = notice.tone === 'info' ? 'info' : notice.tone === 'danger' ? 'error' : 'warning';
  return h(
    'div',
    { class: `n-notice n-notice-${notice.tone} pop-notice`, 'data-notice': notice.id },
    icon(lead),
    h(
      'div',
      { class: 'pop-notice-body' },
      h('p', {}, notice.text),
      notice.id === 'server-version' ? updateCommands() : null,
      notice.actions.length
        ? h(
            'div',
            { class: 'pop-notice-actions' },
            ...notice.actions.map((a) =>
              h(
                'button',
                { type: 'button', class: 'n-btn n-btn-sm', onclick: () => void runNoticeAction(a.id) },
                a.label,
              ),
            ),
          )
        : null,
    ),
  );
}

/** @returns {HTMLElement[]} */
function permissionNotice() {
  const state = devicePermissionState(S.micPerm, S.camPerm);
  if (state === 'ask') {
    return [
      h(
        'div',
        { class: 'n-notice n-notice-info pop-notice', 'data-notice': 'allow-devices' },
        icon('info'),
        h(
          'div',
          { class: 'pop-notice-body' },
          h('p', { class: 'n-strong' }, 'Let Shuttle use your microphone and camera. Chrome will ask once.'),
          h(
            'div',
            { class: 'pop-notice-actions' },
            h(
              'button',
              { type: 'button', class: 'n-btn n-btn-primary n-btn-sm', onclick: () => void openPage(`${PATHS.welcome}#devices`) },
              'Allow',
            ),
          ),
        ),
      ),
    ];
  }
  if (state === 'blocked') {
    return [
      h(
        'div',
        { class: 'n-notice n-notice-warn pop-notice', 'data-notice': 'mic-blocked' },
        icon('warning'),
        h(
          'div',
          { class: 'pop-notice-body' },
          h('p', { class: 'n-strong' }, 'The microphone is blocked for Shuttle.'),
          h(
            'div',
            { class: 'pop-notice-actions' },
            h('button', { type: 'button', class: 'n-btn n-btn-sm', onclick: () => void openPage(`${PATHS.welcome}#blocked`) }, 'How to fix'),
          ),
        ),
      ),
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Ready view (1.1 to 1.5, 1.7)

/** @param {Partial<Settings>} patch */
async function change(patch) {
  Object.assign(S.settings, patch);
  await saveSettings(patch);
}

const SOURCES = /** @type {const} */ ([
  { id: 'tab', label: 'This tab', icon: 'tab' },
  { id: 'screen', label: 'Screen or window', icon: 'screen' },
  { id: 'camera', label: 'Camera only', icon: 'camera' },
]);

function sourcePicker() {
  const current = source();
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  const choose = async (/** @type {'tab'|'screen'|'camera'} */ id) => {
    if (id === current) return;
    await change({ source: id });
    render();
    focusSoon(mainEl.querySelector('[role="radio"][aria-checked="true"]'));
  };
  const group = h('div', { class: 'n-seg n-seg-block pop-source', role: 'radiogroup', 'aria-label': 'What to record' });
  for (const option of SOURCES) {
    const disabled = option.id === 'tab' && S.restricted;
    const button = /** @type {HTMLButtonElement} */ (
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(option.id === current),
          'aria-disabled': disabled ? 'true' : null,
          tabindex: option.id === current ? '0' : '-1',
          'data-source': option.id,
          onclick: () => {
            if (!disabled) void choose(option.id);
          },
        },
        icon(option.icon),
        h('span', {}, option.label),
      )
    );
    buttons.push(button);
    group.append(button);
  }
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const enabled = SOURCES.filter((o) => !(o.id === 'tab' && S.restricted));
    const at = enabled.findIndex((o) => o.id === current);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    if (next) void choose(next.id);
  });
  return group;
}

function previewEl() {
  const mode = source();
  const box = h('div', { class: 'pop-preview', 'data-mode': mode });
  if (mode === 'tab') {
    if (S.shot) box.append(h('img', { class: 'pop-shot', src: S.shot, alt: 'Preview of this tab' }));
    else if (S.shotTried) box.append(h('div', { class: 'pop-art', role: 'img', 'aria-label': 'Preview of this tab' }, icon('tab', { size: 24 })));
    else box.append(h('div', { class: 'n-skeleton pop-skeleton', role: 'img', 'aria-label': 'Preview of this tab' }));
    if (S.tab?.title) box.append(h('p', { class: 'pop-chip', title: S.tab.title }, icon('tab', { size: 16 }), h('span', {}, S.tab.title)));
    if (S.settings.cameraOn) box.append(cameraCircle());
  } else if (mode === 'screen') {
    box.append(
      h(
        'div',
        { class: 'pop-art pop-art-screen' },
        icon('screen', { size: 24 }),
        h('p', {}, "You'll pick a screen or window next."),
        S.settings.cameraOn && S.camPerm === 'granted' ? h('p', {}, 'Your camera is added to the video. You can pick its corner next.') : null,
      ),
    );
  } else {
    const video = /** @type {HTMLVideoElement} */ (
      h('video', { class: 'pop-live', muted: true, playsinline: true, autoplay: true, 'aria-label': 'Camera preview' })
    );
    video.muted = true;
    live.videos.push(video);
    box.append(video, h('div', { class: 'pop-art pop-live-fallback', 'aria-hidden': 'true' }, icon(S.camPerm === 'granted' ? 'camera' : 'camera-off', { size: 24 })));
  }
  return box;
}

function cameraCircle() {
  const video = /** @type {HTMLVideoElement} */ (h('video', { class: 'pop-cam-video', muted: true, playsinline: true, autoplay: true, 'aria-hidden': 'true', tabindex: '-1' }));
  video.muted = true;
  live.videos.push(video);
  return h('div', { class: 'pop-cam', 'aria-hidden': 'true' }, video, icon(S.camPerm === 'granted' ? 'camera' : 'camera-off'));
}

/**
 * One device row: icon, device name with a menu, switch.
 * @param {{ kind: 'camera'|'mic', on: boolean, enabled: boolean, devices: Device[], selectedId: string|null,
 *   onToggle: (on: boolean) => void, onSelect: (id: string|null) => void, extra?: HTMLElement|null,
 *   name?: string }} o `name` replaces "Microphone" (steps-only capture: "Narrate").
 */
function deviceRow(o) {
  const isCam = o.kind === 'camera';
  const offLabel = isCam ? 'Camera off' : 'Microphone off';
  const showing = o.on && o.enabled;
  const lead = h('span', { class: `n-row-lead pop-lead${showing ? ' is-on' : ''}` }, icon(showing ? (isCam ? 'camera' : 'mic') : isCam ? 'camera-off' : 'mic-off'));
  let middle;
  if (showing) {
    const devices = o.devices.length ? o.devices : [{ id: '', label: isCam ? 'Default camera' : 'Default microphone' }];
    const select = /** @type {HTMLSelectElement} */ (
      h(
        'select',
        {
          class: 'pop-select',
          'aria-label': isCam ? 'Choose camera' : 'Choose microphone',
          onchange: () => o.onSelect(select.value || null),
        },
        ...devices.map((d) => h('option', { value: d.id }, d.label)),
      )
    );
    select.value = o.selectedId && devices.some((d) => d.id === o.selectedId) ? o.selectedId : (devices[0]?.id ?? '');
    middle = h('div', { class: 'pop-select-wrap' }, select);
  } else {
    middle = h('span', { class: 'pop-off' }, o.name ?? (o.enabled ? offLabel : isCam ? 'Camera' : 'Microphone'));
  }
  const toggle = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'checkbox',
      role: 'switch',
      class: 'n-switch',
      'aria-label': o.name ?? (isCam ? 'Camera' : 'Microphone'),
      checked: o.on && o.enabled,
      disabled: !o.enabled,
      onchange: () => o.onToggle(toggle.checked),
    })
  );
  toggle.checked = o.on && o.enabled;
  return h('div', { class: 'pop-row', 'data-row': o.kind }, lead, h('div', { class: 'pop-mid' }, middle, showing ? (o.extra ?? null) : null), toggle);
}

/**
 * The level meter and "We can't hear you" line under the microphone row (null when the mic is off).
 * @param {boolean} locked
 * @returns {HTMLElement|null}
 */
function micMeter(locked) {
  if (!micActive() || locked) {
    live.meter = null;
    live.onSilence = null;
    return null;
  }
  const meter = createMeter({ label: 'Microphone level' });
  live.meter = meter;
  const hint = h(
    'p',
    { class: 'pop-silence', hidden: true, 'data-silence': '' },
    icon('warning', { size: 16 }),
    h('span', {}, "We can't hear you. Check your microphone."),
  );
  live.onSilence = () => {
    hint.hidden = !S.silent;
    meter.el.hidden = S.silent;
  };
  return h('div', { class: 'pop-meter' }, meter.el, hint);
}

/** @typedef {{ el: HTMLElement, focus: HTMLElement|null, actions?: HTMLElement|null }} View */

const KINDS = /** @type {const} */ ([
  { id: 'video', label: 'Video', icon: 'video' },
  { id: 'steps', label: 'Steps only', icon: null },
]);

/** @returns {'video'|'steps'} What the popup is set up for: the last kind used (steps needs a tab). */
function readyKind() {
  return S.restricted ? 'video' : S.settings.lastKind;
}

/** @param {'video'|'steps'} current */
function kindPicker(current) {
  const group = h('div', { class: 'n-seg pop-kind', role: 'radiogroup', 'aria-label': 'What to capture' });
  const choose = async (/** @type {'video'|'steps'} */ id) => {
    if (id === current) return;
    await change({ lastKind: id });
    render();
    focusSoon(kindSlot.querySelector('[role="radio"][aria-checked="true"]'));
  };
  for (const option of KINDS) {
    const disabled = option.id === 'steps' && S.restricted;
    group.append(
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(option.id === current),
          'aria-disabled': disabled ? 'true' : null,
          tabindex: option.id === current ? '0' : '-1',
          'data-kind': option.id,
          onclick: () => {
            if (!disabled) void choose(option.id);
          },
        },
        ...(option.icon ? [icon(option.icon, { size: 16 })] : []),
        option.label,
      ),
    );
  }
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const other = KINDS.find((o) => o.id !== current);
    if (other && !(other.id === 'steps' && S.restricted)) void choose(other.id);
  });
  return group;
}

const DESTINATIONS = /** @type {const} */ ([
  { keepHere: false, id: 'server', label: 'Send to my server' },
  { keepHere: true, id: 'here', label: 'Keep on this computer' },
]);

/**
 * Where the recording goes, with a server set up: sent to it (makes a link) or kept on this
 * computer. In the footer, so it is always in view. Remembered; sending is the default.
 * @returns {HTMLElement}
 */
function destination() {
  const keep = S.settings.keepHere;
  const group = h('div', { class: 'n-seg n-seg-block pop-dest', role: 'radiogroup', 'aria-label': 'Where it goes', 'aria-describedby': 'pop-dest-hint' });
  const choose = async (/** @type {boolean} */ keepHere) => {
    if (keepHere === keep) return;
    await change({ keepHere });
    render();
    focusSoon(footEl.querySelector('.pop-dest [aria-checked="true"]'));
  };
  for (const d of DESTINATIONS) {
    const on = d.keepHere === keep;
    group.append(
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(on), tabindex: on ? '0' : '-1', 'data-dest': d.id, onclick: () => void choose(d.keepHere) }, d.label),
    );
  }
  group.addEventListener('keydown', (event) => {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    void choose(!keep);
  });
  return group;
}

/** @returns {HTMLElement|null} The one-time "Steps + narration" hint, until it is closed or a steps capture started. */
function stepsHint() {
  if (S.settings.stepsHintSeen) return null;
  return h(
    'div',
    { class: 'pop-hint', 'data-hint': 'steps' },
    icon('info', { size: 16 }),
    h('span', {}, 'Steps + narration use about a tenth of the storage of a video'),
    h(
      'button',
      {
        type: 'button',
        class: 'n-iconbtn n-iconbtn-sm',
        'aria-label': 'Dismiss hint',
        title: 'Dismiss hint',
        onclick: () => {
          void change({ stepsHintSeen: true }).then(() => {
            render();
            // Not the primary button (that would jump): the next control after the hint, which
            // is where Tab would have gone.
            focusSoon(mainEl.querySelector('.pop-scroll [role="radio"][aria-checked="true"], .pop-scroll input, .pop-scroll select'));
          });
        },
      },
      icon('close', { size: 16 }),
    ),
  );
}

/** @returns {View} */
function buildReady() {
  live.videos = [];
  const mode = source();
  const permission = devicePermissionState(S.micPerm, S.camPerm);
  const locked = permission !== 'ready';
  const notices = pickNotices({
    lastError: S.lastError,
    recovered: S.recovered,
    configured: sends(),
    serverStatus: S.serverStatus,
    freeBytes: S.freeBytes,
    diskWarnBytes: DISK_WARN_BYTES,
    fmt,
  });

  const frag = h('div', { class: 'pop-stack' });
  const stack = [...permissionNotice(), ...notices.map(noticeEl)];
  if (S.restricted) {
    stack.unshift(
      h(
        'div',
        { class: 'n-notice n-notice-info pop-notice', 'data-notice': 'restricted' },
        icon('info'),
        h('div', { class: 'pop-notice-body' }, h('p', {}, "Chrome doesn't let extensions record this page. Pick Screen or window, or go to another tab.")),
      ),
    );
  }
  frag.append(...stack.slice(0, stack.length));

  const current = readyKind();
  // The one-time hint is a short line under the bar; it waits while a notice already needs the room.
  const hint = locked || notices.length > 0 || S.restricted ? null : stepsHint();
  if (hint) frag.prepend(hint);
  if (current === 'steps') return buildStepsReady(frag, locked);

  frag.append(sourcePicker(), previewEl());

  // Camera, microphone, Capture steps
  const card = h('div', { class: 'pop-card' });
  const cameraRow = deviceRow({
    kind: 'camera',
    on: mode === 'camera' ? true : S.settings.cameraOn,
    enabled: !locked && S.camPerm === 'granted',
    devices: S.devices.cameras,
    selectedId: S.settings.cameraDeviceId,
    onToggle: (on) => {
      void change({ cameraOn: on }).then(() => render());
    },
    onSelect: (id) => {
      void change({ cameraDeviceId: id }).then(() => syncCamera());
    },
  });
  if (mode === 'camera') {
    // Camera only needs the camera: on and fixed.
    const toggle = /** @type {HTMLInputElement} */ (cameraRow.querySelector('input'));
    toggle.checked = S.camPerm === 'granted';
    toggle.disabled = true;
  }
  card.append(cameraRow);
  if (mode === 'camera') {
    card.append(h('p', { class: 'pop-row-hint' }, 'Camera only needs the camera.'));
  }

  const micExtra = micMeter(locked);
  const micRow = deviceRow({
    kind: 'mic',
    on: S.settings.micOn,
    enabled: !locked && S.micPerm === 'granted',
    devices: S.devices.mics,
    selectedId: S.settings.micDeviceId,
    extra: micExtra,
    onToggle: (on) => {
      void change({ micOn: on }).then(() => {
        render();
      });
    },
    onSelect: (id) => {
      void change({ micDeviceId: id }).then(() => syncMic());
    },
  });
  card.append(micRow);

  if (mode !== 'camera') {
    const label = 'Capture steps';
    const toggle = /** @type {HTMLInputElement} */ (
      h('input', {
        type: 'checkbox',
        role: 'switch',
        class: 'n-switch',
        id: 'pop-steps',
        'aria-describedby': 'pop-steps-hint',
        onchange: () => {
          void change({ captureSteps: toggle.checked }).then(() => render());
        },
      })
    );
    toggle.checked = S.settings.captureSteps;
    const stepsRow = (
      h(
        'div',
        { class: 'pop-row pop-row-top', 'data-row': 'steps' },
        h('span', { class: 'n-row-lead pop-lead' }, icon('steps')),
        h(
          'div',
          { class: 'pop-steps-text' },
          h('label', { class: 'n-strong', for: 'pop-steps' }, label),
          h(
            'span',
            { class: 'n-hint', id: 'pop-steps-hint' },
            mode === 'screen'
              ? 'Also make a Pattern: step-by-step guide of every click. Steps are captured in Chrome tabs only.'
              : 'Also make a Pattern: step-by-step guide of every click.',
          ),
        ),
        toggle,
      )
    );
    // While a notice asks for the microphone and camera, their rows are off and the notice is
    // tall, so Capture steps (the one switch that works) goes first and stays in view.
    if (locked) card.prepend(stepsRow);
    else card.append(stepsRow);
  }
  frag.append(card);

  if (showSiteOnlyLine({ source: mode, cameraOn: S.settings.cameraOn, captureSteps: S.settings.captureSteps, granted: S.granted, asked: S.settings.allSitesAsked })) {
    frag.append(
      h(
        'p',
        { class: 'pop-sites' },
        icon('info', { size: 16 }),
        h('span', {}, 'Your camera and controls stay on this site only. '),
        h('button', { type: 'button', class: 'n-btn n-btn-link', onclick: () => void requestAllSites() }, 'Keep them on every page'),
      ),
    );
  }

  // Record
  const noSound = !micActive() && (locked || S.micPerm !== 'granted');
  const cameraBlocked = mode === 'camera' && S.camPerm !== 'granted';
  const keys = S.shortcut.map((key) => h('kbd', { class: 'n-kbd' }, key));
  const record = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        id: 'pop-record',
        class: `n-btn n-btn-lg n-btn-block ${noSound ? '' : 'n-btn-rec'}`,
        'aria-label': noSound ? 'Record without sound' : recordLabel(mode),
        disabled: cameraBlocked || S.starting,
        onclick: () => void onRecord('video'),
      },
      noSound ? icon('record') : h('span', { class: 'n-rec-dot', 'aria-hidden': 'true' }),
      h('span', {}, noSound ? 'Record without sound' : 'Record'),
      h('span', { class: 'n-spacer' }),
      !noSound && keys.length ? h('span', { class: 'n-keys', 'aria-hidden': 'true' }, ...keys) : null,
    )
  );
  const actions = h('div', { class: 'pop-actions' }, record);
  if (mode !== 'camera') {
    actions.append(
      h(
        'button',
        { type: 'button', class: 'n-btn n-btn-quiet n-btn-sm pop-steps-only', onclick: () => void onRecord('steps') },
        icon('steps'),
        'Capture steps only',
      ),
    );
  }
  return { el: frag, actions, focus: record };
}

/**
 * The ready view for "Steps only": no video, so no source, preview or camera; the microphone is
 * "Narrate" (heard for the transcript only).
 * @param {HTMLElement} frag The view so far (notices and the kind picker).
 * @param {boolean} locked The microphone permission is not settled.
 * @returns {View}
 */
function buildStepsReady(frag, locked) {
  const card = h('div', { class: 'pop-card' });
  const hasServer = sends();
  const micRow = deviceRow({
    kind: 'mic',
    name: 'Narrate',
    on: S.settings.micOn && hasServer,
    enabled: !locked && S.micPerm === 'granted' && hasServer,
    devices: S.devices.mics,
    selectedId: S.settings.micDeviceId,
    extra: hasServer ? micMeter(locked) : null,
    onToggle: (on) => {
      void change({ micOn: on }).then(() => render());
    },
    onSelect: (id) => {
      void change({ micDeviceId: id }).then(() => syncMic());
    },
  });
  if (!hasServer) {
    live.meter = null;
    live.onSilence = null;
  }
  card.append(
    micRow,
    h(
      'p',
      { class: 'pop-row-hint', 'data-hint': 'narrate' },
      hasServer ? 'Narrate (audio is used for the transcript only)' : S.serverOrigin !== null ? 'To narrate, choose "Send to my server": it writes the transcript.' : 'Narrate needs your server, which writes the transcript. Set one up to use it.',
    ),
  );
  frag.append(
    h('p', { class: 'pop-row-hint' }, 'Captures every click as a step-by-step guide. No video is saved.'),
    card,
  );
  const noServerOrMic = !(micActive() && hasServer);
  const primary = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        id: 'pop-record',
        class: 'n-btn n-btn-lg n-btn-block n-btn-primary',
        'data-kind': 'steps',
        disabled: S.starting,
        onclick: () => void onRecord('steps', true),
      },
      icon('steps'),
      h('span', {}, noServerOrMic ? 'Capture steps' : 'Capture steps and narrate'),
    )
  );
  const actions = h(
    'div',
    { class: 'pop-actions' },
    primary,
    h(
      'button',
      { type: 'button', class: 'n-btn n-btn-quiet n-btn-sm pop-steps-only', 'data-kind': 'video', onclick: () => void onRecord('video') },
      icon('record'),
      'Record video instead',
    ),
  );
  return { el: frag, actions, focus: primary };
}

// ---------------------------------------------------------------------------------------------
// One-time all-pages ask (1.8)

/** @returns {View} */
function buildAsk() {
  const allow = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        class: 'n-btn n-btn-primary n-btn-lg n-btn-block',
        onclick: () => {
          // The permission prompt needs this click, so ask before any await.
          const answer = chrome.permissions.request(ALL_SITES);
          void (async () => {
            await saveSettings({ allSitesAsked: true });
            S.settings.allSitesAsked = true;
            S.granted = await answer.catch(() => false);
            await begin(S.pendingKind, S.pendingNarrate);
          })();
        },
      },
      'Allow and record',
    )
  );
  const heading = h('h2', { class: 'n-subtitle', id: 'pop-ask-title', tabindex: '-1' }, 'Keep your camera and controls with you');
  const el = h(
    'section',
    { class: 'pop-ask', 'aria-labelledby': 'pop-ask-title' },
    heading,
    h(
      'p',
      { class: 'pop-ask-body' },
      'When you move to another site while recording, Shuttle can keep your camera, controls and step capture with you. Chrome will ask to let Shuttle read and change sites. Shuttle only uses this while you record.',
    ),
    allow,
    h(
      'button',
      {
        type: 'button',
        class: 'n-btn n-btn-quiet n-btn-block',
        onclick: () => {
          void (async () => {
            await saveSettings({ allSitesAsked: true });
            S.settings.allSitesAsked = true;
            await begin(S.pendingKind, S.pendingNarrate);
          })();
        },
      },
      'Record without it',
    ),
  );
  return { el, focus: allow };
}

// ---------------------------------------------------------------------------------------------
// Recording view (1.6)

/** @param {RecState} initial */
function buildRecording(initial) {
  /** @type {RecState} */
  let rec = initial;
  const steps = rec.kind === 'steps';
  const dot = h('span', { class: 'pop-dot', 'aria-hidden': 'true' });
  const heading = h('h2', { class: 'pop-rec-title' });
  const timer = h('span', { class: 'pop-timer', role: 'timer', 'aria-live': 'off', 'aria-label': 'Recording time' });
  const where = h('p', { class: 'pop-rec-where' });
  const count = h('p', { class: 'pop-rec-steps' });
  const noticeSlot = h('div', { class: 'pop-stack' });
  const offline = h('p', { class: 'pop-offline', hidden: true }, icon('cloud-off', { size: 16 }), h('span', {}, "Saving on this computer. We'll send it when your server is back."));

  const pauseIcon = icon('pause');
  const pauseLabel = h('span', {}, 'Pause');
  const pauseBtn = h('button', { type: 'button', class: 'n-btn n-btn-lg', onclick: () => void command(rec.state === 'paused' ? 'resume' : 'pause') }, pauseIcon, pauseLabel);
  const stopKeys = S.shortcut.map((key) => h('kbd', { class: 'n-kbd' }, key));
  const stopLabel = h('span', {}, steps ? 'Finish' : 'Stop');
  const stopBtn = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      { type: 'button', class: 'n-btn n-btn-primary n-btn-lg', onclick: () => void command('stop') },
      icon(steps ? 'check' : 'stop'),
      stopLabel,
      !steps && stopKeys.length ? h('span', { class: 'n-keys', 'aria-hidden': 'true' }, ...stopKeys) : null,
    )
  );
  const goTo = h('button', { type: 'button', class: 'n-btn n-btn-quiet n-btn-block', onclick: () => void send(TARGET.SW, MSG.FOCUS_RECORDING).then(() => window.close()).catch(() => undefined) }, steps || rec.source === 'tab' ? 'Go to the recording tab' : 'Go to the recorder');

  /** @param {'pause'|'resume'|'stop'|'discard'} name */
  async function command(name) {
    try {
      await send(TARGET.OFFSCREEN, MSG.COMMAND, { sessionId: rec.sessionId, command: name, reason: name === 'stop' ? 'stopped' : null });
      if (name === 'stop' || name === 'discard') window.close();
    } catch {
      showToast('Something went wrong. Try again.', { tone: 'danger' });
    }
  }

  function tick() {
    if (!steps) timer.textContent = formatClock(elapsedMs(rec, Date.now()));
  }

  /** @param {RecState} next */
  function update(next) {
    rec = next;
    const paused = rec.state === 'paused';
    heading.textContent = recordingHeading(rec);
    dot.className = `pop-dot${paused ? ' is-paused' : ''}${steps ? ' is-steps' : ''}`;
    dot.replaceChildren(paused ? icon('pause', { size: 16 }) : steps ? icon('steps', { size: 16 }) : '');
    where.textContent = steps ? 'Chrome tabs' : `${sourceName(rec.source)}${S.tab && rec.source === 'tab' && rec.tabId === S.tab.id && S.tab.title ? ` · ${S.tab.title}` : ''}`;
    count.textContent = stepsText(rec.stepCount);
    count.hidden = !(rec.captureSteps || steps);
    timer.toggleAttribute('data-paused', paused);
    pauseIcon.className = `n-icon n-i-${paused ? 'play' : 'pause'}`;
    pauseLabel.textContent = paused ? 'Resume' : 'Pause';
    offline.hidden = rec.server !== 'offline';
    const starting = rec.state === 'starting' || rec.state === 'countdown';
    pauseBtn.hidden = starting || rec.state === 'stopping' || rec.state === 'stopped';
    stopLabel.textContent = starting ? 'Cancel' : steps ? 'Finish' : 'Stop';
    tick();
  }

  const el = h(
    'section',
    { class: 'pop-rec', 'aria-labelledby': 'pop-rec-heading' },
    noticeSlot,
    h('div', { class: 'pop-rec-head' }, dot, h('div', { class: 'pop-rec-text' }, heading, where, count), steps ? null : timer),
    h('div', { class: 'pop-rec-buttons' }, pauseBtn, stopBtn),
    goTo,
    offline,
  );
  heading.id = 'pop-rec-heading';
  update(rec);
  const timerId = setInterval(tick, 250);
  teardownView = () => clearInterval(timerId);

  // Bring the controls back when this page lost them (screens.md 1.6).
  if (!steps && rec.source === 'tab' && S.tab?.id === rec.tabId && rec.tabId !== null) {
    void send(TARGET.SW, MSG.INJECT_UI, { tabId: rec.tabId })
      .then((reply) => {
        if (reply['injected'] === true && !S.granted) {
          noticeSlot.replaceChildren(
            h(
              'div',
              { class: 'n-notice n-notice-info pop-notice', 'data-notice': 'reinjected' },
              icon('info'),
              h(
                'div',
                { class: 'pop-notice-body' },
                h('p', {}, "Your camera and controls weren't on this page, because Shuttle can only work on sites you allow. They're back now."),
                h('div', { class: 'pop-notice-actions' }, h('button', { type: 'button', class: 'n-btn n-btn-sm', onclick: () => void runNoticeAction('keep-everywhere') }, 'Keep them on every page')),
              ),
            ),
          );
        }
      })
      .catch(() => undefined);
  }

  return { el, focus: stopBtn, update };
}

// ---------------------------------------------------------------------------------------------
// Starting a recording

/**
 * @param {'video'|'steps'} kind
 * @param {boolean} [narrate] Steps only: use the microphone (only the Steps only view, where the
 *   Narrate switch shows, asks for it; the quick button of the video view never does).
 */
async function onRecord(kind, narrate = false) {
  const mode = source();
  S.pendingKind = kind;
  S.pendingNarrate = narrate;
  if (
    needsAllSitesAsk({
      kind,
      source: kind === 'steps' ? 'tab' : mode,
      cameraOn: S.settings.cameraOn && S.camPerm === 'granted',
      captureSteps: S.settings.captureSteps,
      granted: S.granted,
      asked: S.settings.allSitesAsked,
    })
  ) {
    S.view = 'ask';
    render();
    announce('Shuttle asks one question before recording');
    return;
  }
  await begin(kind, narrate);
}

/** @param {'video'|'steps'} kind @param {boolean} [narrate] */
async function begin(kind, narrate = false) {
  if (S.starting) return;
  S.starting = true;
  S.view = 'ready';
  try {
    const options = toRecOptions(S.settings, kind);
    // Remember the kind (the popup preselects it next time); a steps capture ends the one-time hint.
    await change(kind === 'steps' ? { lastKind: kind, stepsHintSeen: true } : { lastKind: kind });
    if (kind === 'steps') {
      // Narration needs the Narrate switch on, the microphone allowed and a server to write the transcript.
      options.mic = narrate && micActive() && sends();
    }
    if (kind === 'video') {
      options.source = source();
      options.camera = options.source === 'camera' ? true : S.settings.cameraOn && S.camPerm === 'granted';
      options.mic = micActive();
      options.tabAudio = options.source === 'tab' ? S.settings.tabAudio : false;
      options.captureSteps = options.source === 'camera' ? false : S.settings.captureSteps;
    }
    if (kind === 'steps' || options.source === 'tab') {
      if (S.tab?.id == null) throw new ShuttleError('E_RESTRICTED_PAGE', 'No tab.');
      await send(TARGET.SW, MSG.REC_START, { options, tabId: S.tab.id, streamId: null });
    } else {
      await send(TARGET.SW, MSG.OPEN_RECORDER, { options });
    }
    window.close();
  } catch (error) {
    S.starting = false;
    const code = error instanceof ShuttleError ? error.code : 'E_INTERNAL';
    if (code === 'E_ALREADY_RECORDING') {
      S.rec = await getRecState();
    } else if (code === 'E_RESTRICTED_PAGE') {
      S.restricted = true;
    } else {
      S.lastError = { code, at: Date.now() };
    }
    render();
  } finally {
    S.starting = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Rendering

/** @type {{ update?: (rec: RecState) => void }|null} */
let current = null;

function render() {
  teardownView?.();
  teardownView = null;
  current = null;
  const recording = S.rec !== null && S.rec.state !== undefined;
  S.view = recording ? 'recording' : S.view === 'ask' ? 'ask' : 'ready';
  /** @type {View} */
  let built;
  if (S.view === 'recording' && S.rec) {
    const recording = buildRecording(S.rec);
    current = recording;
    built = recording;
  } else if (S.view === 'ask') {
    built = buildAsk();
  } else {
    built = buildReady();
  }
  kindSlot.replaceChildren(...(S.view === 'ready' ? [kindPicker(readyKind())] : []));
  mainEl.replaceChildren(h('div', { class: 'pop-scroll' }, built.el), ...(built.actions ? [built.actions] : []));
  live.onSilence?.();
  renderFooter();
  void syncMic();
  void syncCamera();
  focusSoon(built.focus);
}

// ---------------------------------------------------------------------------------------------
// Loading

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  return { id: tab.id ?? null, windowId: tab.windowId ?? null, title: tab.title ?? '', url: tab.url ?? tab.pendingUrl ?? '' };
}

/** @returns {Promise<typeof S.recovered>} The newest recording that was cut short, if any. */
async function findRecovered() {
  const list = /** @type {any} */ (store).listVideos;
  if (typeof list !== 'function') return null;
  try {
    /** @type {{ id: string, state: string, createdAt: number, durationMs: number }[]} */
    const videos = await list();
    const cut = videos.filter((v) => v.state === 'recovered').sort((a, b) => b.createdAt - a.createdAt)[0];
    return cut ? { id: cut.id, createdAt: cut.createdAt, durationMs: cut.durationMs } : null;
  } catch {
    return null;
  }
}

async function init() {
  document.body.className = 'pop-page';
  const root = h('div', { class: 'pop' });
  mainEl = h('main', { class: 'pop-main' });
  footEl = h('footer', { class: 'pop-foot' });
  root.append(buildHeader(), mainEl, footEl);
  document.body.replaceChildren(root);
  mountLiveRegions();

  /** @type {[Settings, RecState|null, typeof S.tab, PermissionState|null, PermissionState|null, Record<string, any>, chrome.commands.Command[], boolean, Record<string, any>, Awaited<ReturnType<typeof listDevices>>, StorageEstimate|null, typeof S.recovered]} */
  const [settings, rec, tab, micPerm, camPerm, stored, commands, granted, session, devices, estimate, recovered] = await Promise.all([
    loadSettings(),
    getRecState(),
    activeTab(),
    permissionState('microphone'),
    permissionState('camera'),
    chrome.storage.local.get(['server', 'serverStatus']),
    chrome.commands.getAll().catch(() => []),
    chrome.permissions.contains(ALL_SITES).catch(() => false),
    chrome.storage.session.get('lastError'),
    listDevices(),
    navigator.storage?.estimate?.().catch(() => null) ?? null,
    findRecovered(),
  ]);
  S.settings = settings;
  S.rec = rec;
  S.tab = tab;
  S.restricted = tab ? tab.url === '' || isRestrictedUrl(tab.url) : false;
  S.micPerm = micPerm;
  S.camPerm = camPerm;
  S.serverOrigin = stored['server']?.origin ?? null;
  S.serverStatus = stored['serverStatus'] ?? null;
  S.shortcut = splitShortcut(commands.find((c) => c.name === 'toggle-recording')?.shortcut ?? '');
  S.granted = granted;
  S.lastError = session['lastError'] ?? null;
  S.devices = devices;
  S.freeBytes = estimate?.quota !== undefined && estimate.usage !== undefined ? estimate.quota - estimate.usage : null;
  S.recovered = recovered;
  if (S.lastError) void chrome.storage.session.remove('lastError');

  render();

  if (!S.restricted && source() === 'tab' && S.tab?.windowId != null) {
    void chrome.tabs
      .captureVisibleTab(S.tab.windowId, { format: 'jpeg', quality: 60 })
      .then((shot) => {
        S.shot = shot;
      })
      .catch(() => undefined)
      .finally(() => {
        S.shotTried = true;
        if (S.view === 'ready') {
          const box = mainEl.querySelector('.pop-preview');
          if (box && box.getAttribute('data-mode') === 'tab') {
            const next = previewEl();
            box.replaceWith(next);
            bindCamera();
          }
        }
      });
  }

  onRecState((next) => {
    S.rec = next;
    const was = S.view;
    if (next && was === 'recording' && current?.update) current.update(next);
    else if (!!next !== (was === 'recording')) render();
  });
  window.addEventListener('pagehide', stopAllInputs);
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    void listDevices().then((devices) => {
      S.devices = devices;
      if (S.view === 'ready') render();
    });
  });
}

void init();
