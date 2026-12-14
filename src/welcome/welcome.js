// @ts-check
/**
 * Welcome (docs/product/screens.md section 11), opened on install. Step 1 asks Chrome for the
 * microphone and camera once and proves they work with a live meter and a preview.
 */

import { permissionState, stopStream } from '../ui/devices.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icon.js';
import { dbToFraction } from '../ui/level.js';
import { announce, mountLiveRegions } from '../ui/live.js';
import { createMeter } from '../ui/meter.js';
import { watchMicLevel } from '../ui/mic-level.js';
import { describeDevices, requestDevices } from './devices-flow.js';

/** @type {HTMLElement} */ let resultSlot;
/** @type {HTMLButtonElement} */ let allowButton;
/** @type {HTMLElement} */ let allowedBadge;
/** @type {MediaStream|null} */ let stream = null;
/** @type {(() => void)|null} */ let stopLevel = null;

const BLOCKED_STEPS = [
  'Click the lock or tune icon left of the address.',
  'Set Microphone and Camera to Allow.',
  'Come back and click Allow again.',
];

function blockedHelp() {
  return h(
    'div',
    { class: 'n-notice n-notice-warn wel-blocked', id: 'blocked' },
    icon('warning'),
    h(
      'div',
      { class: 'wel-blocked-body' },
      h('p', { class: 'n-strong' }, 'Chrome blocked the microphone for Shuttle.'),
      h('ol', { class: 'wel-ol' }, ...BLOCKED_STEPS.map((text) => h('li', {}, text))),
    ),
  );
}

/** @param {MediaStream} live @param {boolean} withCamera */
function liveCheck(live, withCamera) {
  const meter = createMeter({ label: 'Microphone level' });
  stopLevel?.();
  stopLevel = watchMicLevel(live, (db) => meter.set(dbToFraction(db)));
  /** @type {HTMLElement|null} */
  let camera = null;
  if (withCamera) {
    const video = /** @type {HTMLVideoElement} */ (
      h('video', { class: 'wel-video', muted: true, playsinline: true, autoplay: true, 'aria-label': 'Camera preview' })
    );
    video.muted = true;
    video.srcObject = new MediaStream(live.getVideoTracks());
    void video.play().catch(() => undefined);
    camera = h('div', { class: 'wel-cam' }, video);
  }
  return h(
    'div',
    { class: 'wel-live' },
    camera,
    h('div', { class: 'wel-meter' }, h('span', { class: 'n-caption n-muted' }, 'Say something. The bar should move.'), meter.el),
  );
}

async function allow() {
  allowButton.setAttribute('aria-busy', 'true');
  const result = await requestDevices((c) => navigator.mediaDevices.getUserMedia(c));
  allowButton.removeAttribute('aria-busy');
  showResult(result);
}

/** @param {import('./devices-flow.js').DeviceResult} result */
function showResult(result) {
  stopStream(stream);
  stopLevel?.();
  stream = result.stream;
  const about = describeDevices(result);
  resultSlot.replaceChildren();
  const ok = result.mic === 'granted';
  allowedBadge.hidden = !ok;
  allowButton.textContent = ok ? 'Allow again' : 'Allow';
  allowButton.hidden = ok;
  if (ok && stream) {
    resultSlot.append(liveCheck(stream, result.camera === 'granted'));
    if (about.tone === 'warn') resultSlot.append(h('p', { class: 'wel-note' }, about.text));
  } else if (about.blocked) {
    resultSlot.append(blockedHelp());
  } else {
    resultSlot.append(h('p', { class: 'wel-note' }, about.text));
  }
  announce(ok && about.tone === 'ok' ? about.text : about.text);
}

/** @param {string} n @param {string} id @param {string} title @param {HTMLElement[]} body @param {HTMLElement|null} action */
function step(n, id, title, body, action) {
  return h(
    'li',
    { class: 'wel-step', 'aria-labelledby': id },
    h('span', { class: 'wel-num', 'aria-hidden': 'true' }, n),
    h('div', { class: 'wel-step-body' }, h('h2', { class: 'wel-step-title', id }, title), ...body),
    action,
  );
}

async function init() {
  allowButton = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'n-btn n-btn-primary', id: 'allow', onclick: () => void allow() }, 'Allow'));
  allowedBadge = h('span', { class: 'n-badge n-badge-success wel-allowed', hidden: true }, icon('check'), 'Allowed');
  resultSlot = h('div', { class: 'wel-result' });
  const commands = await chrome.commands.getAll().catch(() => []);
  const shortcut = (commands.find((c) => c.name === 'toggle-recording')?.shortcut ?? '').split('+').filter(Boolean);

  const page = h(
    'main',
    { class: 'wel' },
    h('div', { class: 'wel-brand' }, h('img', { class: 'wel-logo', src: '../../icons/logo.svg', alt: '' }), h('span', { class: 'n-appname' }, 'Shuttle')),
    h('h1', { class: 'n-display wel-title' }, 'Record. Trim. Send.'),
    h('p', { class: 'n-body-lg n-muted wel-lead' }, 'Record your screen, then send a link with a transcript and a step-by-step guide that people and AI can follow.'),
    h(
      'ol',
      { class: 'wel-steps' },
      step('1', 'wel-s1', 'Allow your microphone and camera', [resultSlot], h('div', { class: 'wel-action' }, allowButton, allowedBadge)),
      step('2', 'wel-s2', 'Pin Shuttle to the toolbar', [h('p', { class: 'wel-text' }, 'Click the puzzle piece, then the pin next to Shuttle.')], null),
      step(
        '3',
        'wel-s3',
        'Set up your server (optional)',
        [h('p', { class: 'wel-text' }, 'Needed for links and transcripts. Without it, you can still record and save files.')],
        h('a', { class: 'n-btn', href: '../setup/setup.html' }, 'Set up'),
      ),
    ),
    h(
      'p',
      { class: 'wel-try' },
      'Try it: click the Shuttle icon, then Record.',
      shortcut.length ? h('span', { class: 'n-keys' }, ...shortcut.map((key) => h('kbd', { class: 'n-kbd' }, key))) : null,
    ),
  );
  document.body.replaceChildren(page);
  mountLiveRegions();

  void navigator.storage?.persist?.().catch(() => false);

  const mic = await permissionState('microphone');
  if (location.hash === '#blocked' && mic !== 'denied') resultSlot.append(blockedHelp());
  if (mic === 'granted') await allow();
  else if (mic === 'denied') showResult({ mic: 'denied', camera: 'denied', stream: null });
  if (location.hash === '#devices' || location.hash === '#blocked') allowButton.focus();
  window.addEventListener('pagehide', () => {
    stopLevel?.();
    stopStream(stream);
  });
}

void init();
