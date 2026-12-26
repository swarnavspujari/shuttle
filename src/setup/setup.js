// @ts-check
/**
 * Set up your server (docs/product/screens.md section 9): two commands to copy, then the server
 * address and the owner key. The owner key is a password field, is never shown after it is
 * entered, never logged and never put in a URL.
 */

import { send } from '../shared/messaging.js';
import { MSG, TARGET } from '../shared/protocol.js';
import { confirmDialog } from '../ui/dialog.js';
import { h } from '../ui/dom.js';
import { formatBytes } from '../ui/format.js';
import { icon } from '../ui/icon.js';
import { announce, mountLiveRegions } from '../ui/live.js';
import { hostOf, normalizeServerOrigin } from '../ui/urls.js';
import { HTTPS, cleanPastedKey, connectFlow, connectedText, previewText, splitCode } from './setup-core.js';
import { serverNet } from './server-net.js';
import { codeBlock } from './code-block.js';
import { serverUpdateNote, updateCommands } from '../popup/server-note.js';

const REPO = `${HTTPS}github.com/swarnavspujari/shuttle`;
const COMMANDS = [`git clone ${REPO}`, 'cd shuttle/server', 'npm install', 'npm run setup'];

/** @typedef {import('../shared/types.js').Usage} Usage */

/** @param {string} text @returns {(Node|string)[]} Text with `code` spans built as elements. */
function rich(text) {
  return splitCode(text).map((part) => (part.code ? h('code', { class: 'n-mono' }, part.text) : part.text));
}

/** @type {HTMLInputElement} */ let addressInput;
/** @type {HTMLInputElement} */ let keyInput;
/** @type {HTMLButtonElement} */ let connectButton;
/** @type {HTMLElement} */ let resultSlot;
/** @type {HTMLElement} */ let updateSlot;
/** @type {import('../shared/types.js').ServerStatus|null} */ let status = null;
let connected = false;
/** @type {HTMLElement} */ let addressError;
/** @type {HTMLElement} */ let addressPreview;
/** @type {HTMLElement} */ let keyError;
let busy = false;

/**
 * @param {HTMLInputElement} input
 * @param {HTMLElement} slot
 * @param {string|null} message
 */
function setError(input, slot, message) {
  slot.replaceChildren();
  slot.hidden = message === null;
  if (message === null) {
    input.removeAttribute('aria-invalid');
    return;
  }
  input.setAttribute('aria-invalid', 'true');
  slot.append(icon('error'), h('span', {}, ...rich(message)));
}

function clearErrors() {
  setError(addressInput, addressError, null);
  setError(keyInput, keyError, null);
}

/** True when a server is connected and the extension found it older than it can use. */
const serverIsOld = () => connected && status?.code === 'E_SERVER_VERSION';

/**
 * "Update your server" is for people who already have a server: it shows when one is connected
 * (or the page was opened to update, `#update`), never to someone setting up for the first time.
 * An older server gets the note with the same commands instead.
 */
function syncUpdate() {
  const wanted = (connected || location.hash === '#update') && !serverIsOld();
  updateSlot.replaceChildren(
    ...(wanted
      ? [
          h(
            'section',
            { class: 'setup-update', id: 'update', 'aria-labelledby': 'setup-update-title' },
            h('h2', { class: 'setup-step-title', id: 'setup-update-title' }, 'Update your server'),
            h('p', { class: 'setup-text' }, 'When Shuttle asks for an update, run these in the folder you cloned.'),
            updateCommands(),
          ),
        ]
      : []),
  );
}

/** @param {{ origin: string, usage: Usage|null }} info */
function showConnected(info) {
  connected = true;
  const host = hostOf(info.origin);
  const text = info.usage ? connectedText(host, info.usage, formatBytes) : `Connected to ${host}`;
  const params = new URLSearchParams(location.search);
  const back = params.get('from') === 'review' && params.get('id');
  const box = h(
    'section',
    { class: 'setup-ok', 'aria-labelledby': 'setup-ok-text', tabindex: '-1', id: 'setup-connected' },
    h('p', { class: 'setup-ok-line' }, icon('check'), h('span', { id: 'setup-ok-text' }, text)),
    h(
      'div',
      { class: 'setup-ok-actions' },
      back
        ? h(
            'a',
            { class: 'n-btn n-btn-primary', href: `../review/review.html?id=${encodeURIComponent(String(back))}` },
            'Back to your video',
          )
        : null,
      h(
        'button',
        {
          type: 'button',
          class: 'n-btn',
          onclick: async () => {
            const yes = await confirmDialog({
              title: 'Disconnect your server?',
              body: 'Videos already sent stay on your server and their links keep working. New videos stay on this computer.',
              confirmLabel: 'Disconnect',
              cancelLabel: 'Cancel',
              danger: true,
            });
            if (!yes) return;
            await serverNet.clearServer();
            connected = false;
            status = null;
            resultSlot.replaceChildren();
            syncUpdate();
            addressInput.value = '';
            syncPreview();
            keyInput.value = '';
            announce('Disconnected');
            addressInput.focus();
          },
        },
        'Disconnect',
      ),
    ),
  );
  resultSlot.replaceChildren(box, ...(serverIsOld() ? [serverUpdateNote()] : []));
  syncUpdate();
  return box;
}

/** Shows the origin that Connect would use for what is typed in the address box. */
function syncPreview() {
  const text = previewText(addressInput.value, normalizeServerOrigin);
  addressPreview.textContent = text;
  addressPreview.hidden = text === '';
}

/** @param {string} text */
function setLabel(text) {
  const label = connectButton.querySelector('span:last-child');
  if (label) label.textContent = text;
}

/** @param {SubmitEvent} event */
async function onConnect(event) {
  event.preventDefault();
  if (busy) return;
  clearErrors();
  busy = true;
  connectButton.setAttribute('aria-busy', 'true');
  setLabel('Connecting…');
  // connectFlow asks Chrome for permission first, straight from this click.
  const result = await connectFlow(
    { address: addressInput.value, key: keyInput.value },
    {
      normalizeServerOrigin,
      askHostPermission: (origins) => chrome.permissions.request({ origins }),
      connectServer: serverNet.connectServer,
      saveServer: serverNet.saveServer,
    },
  );
  busy = false;
  connectButton.removeAttribute('aria-busy');
  setLabel('Connect');
  if (result.ok) {
    keyInput.value = '';
    keyInput.type = 'password';
    syncEye();
    status = null; // connecting just worked, so the server is not too old
    const box = showConnected({ origin: result.origin, usage: result.usage });
    announce('Connected');
    box.focus();
    // What waited for a server or a right key goes on (contracts 9.6).
    void send(TARGET.SW, MSG.JOB_KICK, { videoId: null }).catch(() => undefined);
    return;
  }
  const input = result.field === 'key' ? keyInput : addressInput;
  const slot = result.field === 'key' ? keyError : addressError;
  setError(input, slot, result.message);
  announce(result.message.replaceAll('`', ''), { assertive: true });
  input.focus();
}

/** @type {HTMLButtonElement} */ let eye;
function syncEye() {
  const shown = keyInput.type === 'text';
  eye.setAttribute('aria-label', shown ? 'Hide owner key' : 'Show owner key');
  eye.title = shown ? 'Hide owner key' : 'Show owner key';
  eye.setAttribute('aria-pressed', String(shown));
  eye.replaceChildren(icon(shown ? 'eye-off' : 'eye'));
}

function build() {
  addressInput = /** @type {HTMLInputElement} */ (
    h('input', {
      id: 'setup-address',
      class: 'n-input',
      type: 'url',
      inputmode: 'url',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'off',
      placeholder: `${HTTPS}shuttle.yourname.workers.dev`,
      'aria-describedby': 'setup-address-hint setup-address-preview setup-address-error',
    })
  );
  keyInput = /** @type {HTMLInputElement} */ (
    h('input', {
      id: 'setup-key',
      class: 'n-input setup-key-input',
      type: 'password',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'off',
      'aria-describedby': 'setup-key-hint setup-key-error',
    })
  );
  keyInput.addEventListener('paste', () => {
    // A copied key often carries a space or a line break at the end.
    setTimeout(() => {
      keyInput.value = cleanPastedKey(keyInput.value);
    }, 0);
  });
  eye = /** @type {HTMLButtonElement} */ (
    h('button', { type: 'button', class: 'n-iconbtn setup-eye', onclick: () => {
      keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
      syncEye();
    } })
  );
  addressError = h('p', { class: 'n-error', id: 'setup-address-error', hidden: true });
  addressPreview = h('p', { class: 'n-hint', id: 'setup-address-preview', hidden: true });
  addressInput.addEventListener('input', syncPreview);
  keyError = h('p', { class: 'n-error', id: 'setup-key-error', hidden: true });
  connectButton = /** @type {HTMLButtonElement} */ (
    h('button', { type: 'submit', class: 'n-btn n-btn-primary n-btn-lg setup-connect' }, icon('link'), h('span', {}, 'Connect'))
  );
  resultSlot = h('div', { class: 'setup-result', 'aria-live': 'off' });
  updateSlot = h('div', { class: 'setup-update-slot' });

  const form = h(
    'form',
    { class: 'setup-form', novalidate: true, onsubmit: (/** @type {Event} */ e) => void onConnect(/** @type {SubmitEvent} */ (e)) },
    h(
      'div',
      { class: 'n-field' },
      h('label', { class: 'n-label', for: 'setup-address' }, 'Server address'),
      addressInput,
      h('p', { class: 'n-hint', id: 'setup-address-hint' }, 'Printed at the end of setup.'),
      addressPreview,
      addressError,
    ),
    h(
      'div',
      { class: 'n-field' },
      h('label', { class: 'n-label', for: 'setup-key' }, 'Owner key'),
      h('div', { class: 'setup-keywrap' }, keyInput, eye),
      h('p', { class: 'n-hint', id: 'setup-key-hint' }, 'Keep it secret. Anyone with it can manage your videos.'),
      keyError,
    ),
    h('div', { class: 'setup-actions' }, connectButton),
  );
  syncEye();

  const step = (/** @type {string} */ n, /** @type {string} */ id, /** @type {string} */ title, /** @type {Node[]} */ body) =>
    h('li', { class: 'setup-step', 'aria-labelledby': id }, h('span', { class: 'setup-num', 'aria-hidden': 'true' }, n), h('div', { class: 'setup-step-body' }, h('h2', { class: 'setup-step-title', id }, title), ...body));

  const page = h(
    'main',
    { class: 'setup' },
    h('h1', { class: 'n-title' }, 'Send links from your own Cloudflare account'),
    h('p', { class: 'n-body-lg n-muted setup-lead' }, 'Free for most people. Your videos never leave your account.'),
    h(
      'ol',
      { class: 'setup-steps' },
      step('1', 'setup-s1', 'Create your server (about 5 minutes)', [
        codeBlock(COMMANDS, 'Commands to create your server'),
        h(
          'p',
          { class: 'setup-text' },
          'It asks you to sign in to Cloudflare, then prints your server address and owner key. ',
          ...rich("`npm install` makes sure the right version of Cloudflare's tool is used. "),
          h(
            'a',
            { class: 'setup-ext', href: `${REPO}#set-up-your-server`, target: '_blank', rel: 'noopener noreferrer' },
            'Or set it up from the Cloudflare website',
            icon('external', { size: 16 }),
          ),
        ),
        h(
          'details',
          { class: 'setup-details' },
          h('summary', {}, icon('chevron-right', { size: 16 }), 'What it costs'),
          h(
            'p',
            {},
            "Cloudflare's free plan includes 10 GB of video storage and about 3 hours of transcripts a day. Shuttle stops new videos before you go over 9 GB, so you are never charged by surprise.",
          ),
        ),
      ]),
      step('2', 'setup-s2', 'Connect it', [form, resultSlot]),
    ),
    updateSlot,
  );

  const bar = h(
    'header',
    { class: 'n-appbar' },
    h(
      'div',
      { class: 'n-appbar-inner setup-bar' },
      h('img', { class: 'n-glyph', src: '../../icons/logo.svg', alt: '' }),
      h('span', { class: 'n-appname' }, 'Shuttle'),
      h('span', { class: 'setup-bar-sep', 'aria-hidden': 'true' }, '·'),
      h('span', { class: 'setup-bar-title' }, 'Set up your server'),
    ),
  );
  document.body.replaceChildren(bar, page);
  mountLiveRegions();
}

async function init() {
  build();
  const stored = /** @type {Record<string, any>} */ (await chrome.storage.local.get(['server', 'serverStatus']));
  const origin = stored['server']?.origin;
  status = stored['serverStatus'] ?? null;
  if (typeof origin === 'string') {
    addressInput.value = origin;
    syncPreview();
    showConnected({ origin, usage: stored['serverStatus']?.usage ?? null });
  }
  syncUpdate();
  if (location.hash === '#update') document.getElementById('update')?.scrollIntoView();
}

void init();
