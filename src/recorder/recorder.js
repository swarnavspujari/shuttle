// @ts-check
/**
 * The control window for screen and camera-only recording (docs/product/screens.md 3;
 * docs/contracts.md 3.5 and 4.1). It picks the screen (`chrome.desktopCapture`), shows the
 * camera and where it goes in the video, runs the countdown and holds the controls. In screen
 * mode it is also the recorder (`recordScreenHere`, src/offscreen/window-host.js): the stream id
 * from the picker works only in this page. Camera-only recordings run in the offscreen document.
 *
 * The service worker opens it as `recorder.html?source=screen` or `?source=camera`; without the
 * parameter the saved source is used.
 */

import { MSG, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { loadSettings, saveSettings, toRecOptions } from '../shared/settings.js';
import { getRecState, onRecState } from '../shared/state.js';
import { runCountdown } from '../page/components/countdown.js';
import { mountPill } from '../page/components/pill.js';
import { createLive, h, icon } from '../page/components/ui.js';
import { recordScreenHere } from '../offscreen/window-host.js';

/** @typedef {import('../shared/types.js').RecState} RecState */
/** @typedef {import('../shared/settings.js').Settings} Settings */
/** @typedef {'top-left'|'top-right'|'bottom-left'|'bottom-right'} Corner */
/** @typedef {'S'|'M'|'L'} Size */

const COUNTDOWN_SECONDS = 3;
/** @type {{ value: Corner, label: string }[]} */
const CORNERS = [
  { value: 'top-left', label: 'Top left' },
  { value: 'top-right', label: 'Top right' },
  { value: 'bottom-left', label: 'Bottom left' },
  { value: 'bottom-right', label: 'Bottom right' },
];
/** @type {{ value: Size, label: string }[]} */
const SIZES = [
  { value: 'S', label: 'Small' },
  { value: 'M', label: 'Medium' },
  { value: 'L', label: 'Large' },
];
const WINDOW_SIZES = {
  ready: { width: 400, height: 420 },
  recording: { width: 400, height: 200 },
  // With the camera: the corner and size rows are written in words and need a second line.
  recordingWithCamera: { width: 400, height: 244 },
  camera: { width: 720, height: 520 },
};

const live = createLive();
const main = h('main', { class: 'rc' });
document.body.prepend(main);

/** @type {Settings} */
let settings;
/** @type {'screen'|'camera'} */
let source = 'screen';
/** @type {string|null} */
let sessionId = null;
/** @type {MediaStream|null} */
let cameraStream = null;
let sawSession = false;
let pickerCancelled = false;
/** True once a recording is being started (the picker may answer before the camera opens). */
let starting = false;
/** Set when this window hosts the recording (screen mode). @type {Awaited<ReturnType<typeof recordScreenHere>>['control']|null} */
let control = null;

/**
 * Sends a session message: to this window's own recorder in screen mode (a page does not get
 * its own runtime messages), else to the offscreen document.
 * @param {'countdown-done'|'countdown-cancel'|'command'|'layout'} what
 * @param {Record<string, any>} [fields]
 * @returns {Promise<unknown>}
 */
async function toSession(what, fields = {}) {
  if (!sessionId) return;
  if (control) {
    if (what === 'countdown-done') return control.countdownDone();
    if (what === 'countdown-cancel') return control.countdownCancel();
    if (what === 'command') return control.command(fields['command'], fields['reason'] ?? null);
    return control.bubbleLayout(/** @type {any} */ (fields));
  }
  const type = { 'countdown-done': MSG.COUNTDOWN_DONE, 'countdown-cancel': MSG.COUNTDOWN_CANCEL, command: MSG.COMMAND, layout: MSG.BUBBLE_LAYOUT }[what];
  return send(TARGET.OFFSCREEN, type, { sessionId, ...fields });
}

// --- helpers --------------------------------------------------------------------------------

/** @param {string} title */
function setTitle(title) {
  document.title = title;
}

/** @param {{ width: number, height: number }} size */
async function resizeWindow(size) {
  try {
    const win = await chrome.windows.getCurrent();
    if (win.type === 'popup' && typeof win.id === 'number') {
      await chrome.windows.update(win.id, size);
    }
  } catch {
    // A tab (tests) or a window that is closing: the layout still fits.
  }
}

/**
 * A segmented control as a radio group (screens.md 0.2): arrows move the choice.
 * @template {string} T
 * @param {{ label: string, options: { value: T, label: string }[], value: T, wide?: boolean, onChange: (value: T) => void }} o
 * @returns {{ element: HTMLElement, set: (value: T) => void }}
 */
function segmented(o) {
  const group = h('div', {
    class: `n-seg rc-seg${o.wide ? ' rc-seg-wide' : ''}`,
    role: 'radiogroup',
    'aria-label': o.label,
  });
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  let current = o.value;
  const sync = () => {
    for (const b of buttons) {
      const on = b.dataset['value'] === current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  /** @param {T} value @param {boolean} focus */
  const choose = (value, focus) => {
    const changed = value !== current;
    current = value;
    sync();
    if (focus) buttons.find((b) => b.dataset['value'] === value)?.focus();
    if (changed) o.onChange(value);
  };
  for (const opt of o.options) {
    const b = /** @type {HTMLButtonElement} */ (
      h(
        'button',
        { type: 'button', role: 'radio', 'data-value': opt.value },
        opt.label,
      )
    );
    b.addEventListener('click', () => choose(opt.value, false));
    b.addEventListener('keydown', (e) => {
      const i = o.options.findIndex((x) => x.value === current);
      let next = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % o.options.length;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        next = (i - 1 + o.options.length) % o.options.length;
      }
      if (e.key === 'Home') next = 0;
      if (e.key === 'End') next = o.options.length - 1;
      const opt2 = o.options[next];
      if (!opt2) return;
      e.preventDefault();
      choose(opt2.value, true);
    });
    buttons.push(b);
    group.append(b);
  }
  sync();
  return { element: group, set: (v) => ((current = v), sync()) };
}

/** @returns {Promise<MediaStream|null>} */
async function openCamera() {
  try {
    const deviceId = settings.cameraDeviceId;
    return await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : true,
      audio: false,
    });
  } catch {
    return null;
  }
}

/** @param {MediaStream|null} stream @param {string} className */
function cameraVideo(stream, className) {
  const video = /** @type {HTMLVideoElement} */ (
    h('video', { class: className, muted: true, autoplay: true, playsinline: true, 'aria-hidden': 'true' })
  );
  video.muted = true;
  video.srcObject = stream;
  void video.play().catch(() => undefined);
  return video;
}

/** @param {Corner} corner */
function cornerLabel(corner) {
  return CORNERS.find((c) => c.value === corner)?.label.toLowerCase() ?? corner;
}

// --- screen mode: choosing what to share (screens.md 3.1) ----------------------------------

/** The mini screen with the camera circle; it follows the corner and size choice. */
function miniScreen() {
  const circle = h('div', { class: 'rc-mini-cam' });
  if (cameraStream) circle.append(cameraVideo(cameraStream, 'rc-mini-video'));
  const screen = h('div', { class: 'rc-mini', 'aria-hidden': 'true' }, circle);
  const place = () => {
    screen.dataset['corner'] = settings.screenBubble.corner;
    screen.dataset['size'] = settings.screenBubble.size;
  };
  place();
  return { element: screen, place };
}

/**
 * Corner and size controls; they save to `settings.screenBubble` and, while recording, move the
 * bubble in the video.
 * @param {boolean} compact
 * @param {() => void} [after]
 */
function layoutControls(compact, after) {
  /** @param {Partial<Settings['screenBubble']>} patch */
  const change = async (patch) => {
    const screenBubble = { ...settings.screenBubble, ...patch };
    settings = { ...settings, screenBubble };
    after?.();
    try {
      settings = await saveSettings({ screenBubble });
    } catch {
      // Kept for this window; saved next time.
    }
    if (sessionId) {
      const rec = await getRecState();
      try {
        await toSession('layout', {
          corner: screenBubble.corner,
          size: screenBubble.size,
          hidden: Boolean(rec?.cameraHidden),
        });
        if (patch.corner) live.polite(`Camera moved to ${cornerLabel(patch.corner)}`);
        if (patch.size) {
          const name = SIZES.find((s) => s.value === patch.size)?.label ?? patch.size;
          live.polite(`Camera size ${name.toLowerCase()}`);
        }
      } catch {
        live.assertive('Something went wrong. Try again.');
      }
    }
  };
  const corner = segmented({
    label: 'Corner',
    options: CORNERS,
    value: settings.screenBubble.corner,
    wide: !compact,
    onChange: (value) => void change({ corner: value }),
  });
  const size = segmented({
    label: 'Size',
    options: SIZES,
    value: settings.screenBubble.size,
    onChange: (value) => void change({ size: value }),
  });
  return { corner: corner.element, size: size.element };
}

function renderReady() {
  setTitle('Shuttle – Ready to record');
  main.className = 'rc rc-ready';
  main.replaceChildren();
  if (settings.cameraOn && cameraStream) {
    const mini = miniScreen();
    const controls = layoutControls(false, () => mini.place());
    main.append(
      h('h1', { class: 'rc-heading' }, 'Where your camera goes'),
      mini.element,
      h('div', { class: 'rc-field' }, h('span', { class: 'rc-label', 'aria-hidden': 'true' }, 'Corner'), controls.corner),
      h('div', { class: 'rc-field' }, h('span', { class: 'rc-label', 'aria-hidden': 'true' }, 'Size'), controls.size),
    );
  } else {
    main.append(
      h('h1', { class: 'n-vh' }, 'Ready to record'),
      h('p', { class: 'rc-camera-off' }, icon('camera-off'), 'Camera off. Your screen and voice are recorded.'),
    );
  }
  const cancel = h('button', { type: 'button', class: 'n-btn n-btn-quiet' }, 'Cancel');
  cancel.addEventListener('click', () => window.close());
  main.append(h('div', { class: 'rc-actions' }, cancel));
  if (pickerCancelled) renderNothingShared();
}

function renderNothingShared() {
  const again = h('button', { type: 'button', class: 'n-btn n-btn-primary' }, icon('screen'), 'Choose again');
  const cancel = h('button', { type: 'button', class: 'n-btn n-btn-quiet' }, 'Cancel');
  again.addEventListener('click', () => pickScreen());
  cancel.addEventListener('click', () => window.close());
  const notice = h(
    'div',
    { class: 'n-notice n-notice-info rc-notice', role: 'status' },
    icon('info'),
    h('div', { class: 'rc-notice-body' }, h('p', {}, 'Nothing was shared.'), h('div', { class: 'rc-actions' }, again, cancel)),
  );
  main.querySelector('.rc-notice')?.remove();
  main.prepend(notice);
  again.focus();
}

function pickScreen() {
  main.querySelector('.rc-notice')?.remove();
  pickerCancelled = false;
  chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'tab', 'audio'], (streamId) => {
    if (!streamId) {
      pickerCancelled = true;
      renderNothingShared();
      return;
    }
    void startRecording(streamId);
  });
}

// --- recording ------------------------------------------------------------------------------

/** @param {string|null} streamId */
async function startRecording(streamId) {
  starting = true;
  const options = { ...toRecOptions(settings, 'video'), source };
  if (source === 'camera') options.camera = true;
  if (source === 'screen') renderScreenRecording();
  try {
    if (source === 'screen' && streamId) {
      const hosted = await recordScreenHere({ options, streamId });
      control = hosted.control;
      sessionId = hosted.sessionId;
    } else {
      const reply = await send(TARGET.SW, MSG.REC_START, { options, tabId: null, streamId });
      sessionId = typeof reply['sessionId'] === 'string' ? reply['sessionId'] : null;
    }
  } catch {
    live.assertive("Shuttle couldn't start recording. Close other apps that record the screen, then try again.");
    return;
  }
  const rec = await getRecState();
  if (rec) onState(rec);
}

/** @type {ReturnType<typeof mountPill>|null} */
let pill = null;
/** @type {{ cancel(): void }|null} */
let countdown = null;
/** @type {HTMLElement|null} */
let countdownHost = null;

/** @param {RecState} rec */
function controlRow(rec) {
  const row = h('div', { class: 'rc-controls' });
  pill = mountPill(row, {
    kind: 'video',
    variant: 'window',
    live,
    send: async (command, reason) => {
      await toSession('command', { command, reason });
    },
  });
  pill.update(rec);
  return row;
}

function renderScreenRecording() {
  setTitle('Shuttle – Recording');
  void resizeWindow(WINDOW_SIZES.recording);
  main.className = 'rc rc-recording';
  main.replaceChildren();
  cameraStream?.getTracks().forEach((t) => t.stop());
  cameraStream = null;
  countdownHost = h('div', { class: 'rc-stage' });
  main.append(countdownHost);
}

/** @param {RecState} rec */
function fillScreenRecording(rec) {
  if (!countdownHost || main.querySelector('.rc-controls')) return;
  main.append(controlRow(rec));
  if (rec.cameraOn) {
    void resizeWindow(WINDOW_SIZES.recordingWithCamera);
    const controls = layoutControls(true);
    main.append(
      h(
        'div',
        { class: 'rc-row rc-row-compact' },
        h('span', { class: 'rc-label', 'aria-hidden': 'true' }, 'Camera'),
        controls.corner,
        controls.size,
      ),
    );
  }
  main.append(
    h(
      'p',
      { class: 'rc-caption' },
      'This window shows in the video if it is on the screen you share. Minimize it; stop with Alt+Shift+R or the Shuttle icon.',
    ),
  );
}

async function renderCamera() {
  setTitle('Shuttle – Camera');
  void resizeWindow(WINDOW_SIZES.camera);
  main.className = 'rc rc-camera';
  main.replaceChildren();
  const stage = h('div', { class: 'rc-preview' });
  if (cameraStream) stage.append(cameraVideo(cameraStream, 'rc-preview-video'));
  else stage.append(h('p', { class: 'rc-camera-off' }, icon('camera-off'), 'Camera not available.'));
  countdownHost = stage;
  main.append(h('h1', { class: 'n-vh' }, 'Camera recording'), stage);
  await startRecording(null);
}

/**
 * Closes the window after the session ended. Not at once: in screen mode this window is the
 * recorder, and it still answers the Stop that ended the session.
 */
function closeSoon() {
  setTimeout(() => window.close(), 400);
}

/** @param {RecState|null} rec */
function onState(rec) {
  if (!rec || (sessionId && rec.sessionId !== sessionId)) {
    if (sawSession) closeSoon();
    return;
  }
  if (!sessionId) return;
  sawSession = true;
  if (rec.state === 'stopped' || rec.state === 'stopping') {
    if (rec.state === 'stopped') closeSoon();
    return;
  }
  if (rec.state === 'countdown' && !countdown && countdownHost) {
    countdown = runCountdown(countdownHost, {
      seconds: COUNTDOWN_SECONDS,
      variant: 'window',
      live,
      onDone: () => {
        countdown = null;
        void toSession('countdown-done').catch(() =>
          live.assertive('Something went wrong. Try again.'),
        );
      },
      onCancel: () => {
        countdown = null;
        void toSession('countdown-cancel')
          .catch(() => undefined)
          .finally(() => window.close());
      },
      onRememberSkip: (skip) => {
        void saveSettings({ countdown: !skip }).catch(() => live.assertive('Something went wrong. Try again.'));
      },
    });
  }
  if (source === 'screen') fillScreenRecording(rec);
  else if (!main.querySelector('.rc-controls')) main.append(controlRow(rec));
  pill?.update(rec);
}

// --- start ------------------------------------------------------------------------------------

async function start() {
  settings = await loadSettings();
  const wanted = new URLSearchParams(location.search).get('source');
  source = wanted === 'camera' || wanted === 'screen' ? wanted : settings.source === 'camera' ? 'camera' : 'screen';
  onRecState(onState);
  if (source === 'camera') {
    cameraStream = await openCamera();
    await renderCamera();
    return;
  }
  void resizeWindow(WINDOW_SIZES.ready);
  // The picker opens at once; the camera layout fills in behind it.
  pickScreen();
  const camera = settings.cameraOn ? await openCamera() : null;
  if (starting) {
    // The picker answered first: the recording owns the camera now.
    camera?.getTracks().forEach((t) => t.stop());
    return;
  }
  cameraStream = camera;
  renderReady();
}

void start();
