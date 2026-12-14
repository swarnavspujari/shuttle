// @ts-check
/**
 * Options (docs/product/screens.md section 10). Single column, every control saves at once and
 * the polite region says "Saved".
 */

import { PATHS } from '../shared/constants.js';
import { loadSettings, saveSettings } from '../shared/settings.js';
import { h } from '../ui/dom.js';
import { formatBytes } from '../ui/format.js';
import { icon } from '../ui/icon.js';
import { announce, mountLiveRegions } from '../ui/live.js';
import { hostOf } from '../ui/urls.js';
import { formatHideWords, parseHideWords, serverText, shortcutsText } from './options-model.js';

/** @typedef {import('../shared/settings.js').Settings} Settings */

const ALL_SITES = { origins: ['<all_urls>'] };

/** @type {Settings} */
let settings;
/** @type {HTMLElement} */
let savedBadge;
/** @type {ReturnType<typeof setTimeout>|null} */
let savedTimer = null;

function flashSaved() {
  announce('Saved');
  savedBadge.hidden = false;
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    savedBadge.hidden = true;
  }, 1800);
}

/** @param {Partial<Settings>} patch */
async function save(patch) {
  Object.assign(settings, patch);
  await saveSettings(patch);
  flashSaved();
}

let counter = 0;
/** @returns {string} */
const uid = () => `opt-${++counter}`;

/**
 * @param {{ label: string, hint?: string, control: HTMLElement, labelFor?: string, id?: string }} o
 */
function row(o) {
  const id = o.id ?? uid();
  return h(
    'div',
    { class: 'opt-row' },
    h(
      'div',
      { class: 'opt-text' },
      o.labelFor
        ? h('label', { class: 'opt-label', for: o.labelFor, id: `${id}-l` }, o.label)
        : h('span', { class: 'opt-label', id: `${id}-l` }, o.label),
      o.hint ? h('span', { class: 'n-hint', id: `${id}-h` }, o.hint) : null,
    ),
    o.control,
  );
}

/**
 * A switch row: the whole label is the click target.
 * @param {{ label: string, hint?: string, checked: boolean, onChange: (on: boolean, input: HTMLInputElement) => void, id?: string }} o
 */
function toggleRow(o) {
  const id = o.id ?? uid();
  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'checkbox',
      role: 'switch',
      class: 'n-switch',
      id,
      'aria-describedby': o.hint ? `${id}-h` : null,
      onchange: () => o.onChange(input.checked, input),
    })
  );
  input.checked = o.checked;
  return row({ label: o.label, hint: o.hint, control: input, labelFor: id, id });
}

/**
 * @template {string|boolean} T
 * @param {{ label: string, value: T, options: { value: T, label: string }[], onChange: (v: T) => void }} o
 */
function segmentedRow(o) {
  const id = uid();
  const group = h('div', { class: 'n-seg', role: 'radiogroup', 'aria-labelledby': `${id}-l` });
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  const sync = (/** @type {T} */ value) => {
    buttons.forEach((button, index) => {
      const on = o.options[index]?.value === value;
      button.setAttribute('aria-checked', String(on));
      button.tabIndex = on ? 0 : -1;
    });
  };
  o.options.forEach((option, index) => {
    const button = /** @type {HTMLButtonElement} */ (
      h('button', { type: 'button', role: 'radio', onclick: () => choose(index) }, option.label)
    );
    buttons.push(button);
    group.append(button);
  });
  /** @param {number} index */
  function choose(index) {
    const value = o.options[index]?.value;
    if (value === undefined) return;
    sync(value);
    o.onChange(value);
  }
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = (at + step + buttons.length) % buttons.length;
    choose(next);
    buttons[next]?.focus();
  });
  sync(o.value);
  return row({ label: o.label, control: group, id });
}

/**
 * @param {string} title
 * @param {HTMLElement[]} rows
 */
function group(title, rows) {
  const id = uid();
  return h('section', { class: 'opt-group', 'aria-labelledby': id }, h('h2', { class: 'opt-group-title', id }, title), h('div', { class: 'n-card opt-card' }, ...rows));
}

/** @param {string} path */
function openPage(path) {
  void chrome.tabs.create({ url: chrome.runtime.getURL(path) });
}

async function build() {
  const [loaded, granted, stored, commands, estimate] = await Promise.all([
    loadSettings(),
    chrome.permissions.contains(ALL_SITES).catch(() => false),
    /** @type {Promise<Record<string, any>>} */ (chrome.storage.local.get('server')),
    chrome.commands.getAll().catch(() => []),
    navigator.storage?.estimate?.().catch(() => null),
  ]);
  settings = loaded;
  const origin = typeof stored['server']?.origin === 'string' ? stored['server'].origin : null;

  const quality = /** @type {HTMLSelectElement} */ (
    h(
      'select',
      { class: 'n-select', id: 'opt-quality', onchange: () => void save({ quality: /** @type {Settings['quality']} */ (quality.value) }) },
      h('option', { value: 'standard' }, 'Standard (720p)'),
      h('option', { value: 'high' }, 'High (1080p)'),
      h('option', { value: 'highest' }, 'Highest (screen size, up to 4K)'),
    )
  );
  quality.value = settings.quality;

  const words = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      class: 'n-input',
      id: 'opt-words',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-describedby': 'opt-words-h',
      onchange: () => {
        const list = parseHideWords(words.value);
        words.value = formatHideWords(list);
        void save({ hideWords: list });
      },
    })
  );
  words.value = formatHideWords(settings.hideWords);
  const wordsRow = h(
    'div',
    { class: 'opt-row opt-row-field' },
    h(
      'div',
      { class: 'n-field' },
      h('label', { class: 'opt-label', for: 'opt-words' }, 'Also hide fields that match'),
      words,
      h('span', { class: 'n-hint', id: 'opt-words-h' }, 'Comma-separated words, for example: salary, account number'),
    ),
  );

  const sitesRow = toggleRow({
    label: 'Keep camera and controls on every page',
    hint: 'Lets Shuttle follow you to other sites while you record. Chrome asks first.',
    checked: granted,
    id: 'opt-sites',
    onChange: (on, input) => {
      if (on) {
        // Ask straight from this click: the prompt needs the gesture.
        const answer = chrome.permissions.request(ALL_SITES);
        void answer.then(async (ok) => {
          input.checked = ok;
          if (ok) await save({ allSitesAsked: true });
          else announce('Chrome did not allow it', { assertive: true });
        });
      } else {
        void chrome.permissions.remove(ALL_SITES).then(() => flashSaved());
      }
    },
  });

  const used = estimate?.usage ?? 0;
  const root = h(
    'main',
    { class: 'opt' },
    h('div', { class: 'opt-head' }, h('h1', { class: 'n-title' }, 'Shuttle settings'), (savedBadge = h('span', { class: 'opt-saved', hidden: true, 'aria-hidden': 'true' }, icon('check', { size: 16 }), 'Saved'))),
    group('Recording', [
      segmentedRow({
        label: 'Count down before recording',
        value: settings.countdown,
        options: [
          { value: true, label: '3 seconds' },
          { value: false, label: 'Off' },
        ],
        onChange: (v) => void save({ countdown: v }),
      }),
      toggleRow({ label: 'Shrink the controls while recording', checked: settings.shrinkControls, onChange: (on) => void save({ shrinkControls: on }) }),
      row({ label: 'Video quality', control: h('div', { class: 'n-select-wrap' }, quality), labelFor: 'opt-quality' }),
      toggleRow({ label: "Record the tab's sound", checked: settings.tabAudio, onChange: (on) => void save({ tabAudio: on }) }),
      sitesRow,
    ]),
    group('Sharing', [
      toggleRow({ label: 'Copy the link when I stop recording', checked: settings.copyLinkOnStop, onChange: (on) => void save({ copyLinkOnStop: on }) }),
      segmentedRow({
        label: 'New links stop working',
        value: settings.linkExpiry,
        options: [
          { value: 'never', label: 'Never' },
          { value: '1d', label: '1 day' },
          { value: '7d', label: '7 days' },
          { value: '30d', label: '30 days' },
        ],
        onChange: (v) => void save({ linkExpiry: v }),
      }),
      toggleRow({ label: 'Require a password on new links', checked: settings.linkPassword, onChange: (on) => void save({ linkPassword: on }) }),
      toggleRow({ label: 'Allow download on new links', checked: settings.linkDownload, onChange: (on) => void save({ linkDownload: on }) }),
    ]),
    group('Steps', [
      toggleRow({ label: 'Hide email addresses I type', hint: 'Passwords, card numbers and codes are always hidden.', checked: settings.hideEmails, onChange: (on) => void save({ hideEmails: on }) }),
      wordsRow,
    ]),
    group('Your server', [
      row({
        label: serverText(origin ? hostOf(origin) : null),
        control: h('button', { type: 'button', class: 'n-btn', onclick: () => openPage(PATHS.setup) }, origin ? 'Manage' : 'Set up your server'),
      }),
    ]),
    group('Shortcuts', [
      row({
        label: shortcutsText(commands.map((c) => ({ name: c.name ?? '', shortcut: c.shortcut }))),
        control: h('button', { type: 'button', class: 'n-btn', onclick: () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Change shortcuts'),
      }),
    ]),
    group('Storage', [
      row({
        label: `Videos on this computer use ${formatBytes(used)}.`,
        control: h('button', { type: 'button', class: 'n-btn', onclick: () => openPage(PATHS.library) }, 'Open library'),
      }),
    ]),
  );
  document.body.replaceChildren(root);
  mountLiveRegions();
}

void build();
