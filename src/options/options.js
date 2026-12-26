// @ts-check
/**
 * Options (docs/product/screens.md section 10). Single column, every control saves at once and
 * the polite region says "Saved".
 */

import { PATHS } from '../shared/constants.js';
import { send } from '../shared/messaging.js';
import { MSG, TARGET } from '../shared/protocol.js';
import { loadSettings, saveSettings } from '../shared/settings.js';
import { h } from '../ui/dom.js';
import { formatBytes } from '../ui/format.js';
import { icon } from '../ui/icon.js';
import { confirmDialog } from '../ui/dialog.js';
import { announce, mountLiveRegions } from '../ui/live.js';
import { getApi } from '../net/api.js';
import { folderRows } from './folder-group.js';
import { hostOf } from '../ui/urls.js';
import {
  RETENTION_CHOICES,
  formatHideWords,
  parseHideWords,
  retentionConfirm,
  retentionPreviewText,
  serverText,
  shortcutsText,
  siteGrantsToRemove,
} from './options-model.js';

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
  // What is hidden in a Pattern's spoken words, notes and headings follows these two settings: the
  // Patterns already on the server are sent again (the Pattern files only).
  if ('hideEmails' in patch || 'hideWords' in patch) void send(TARGET.SW, MSG.JOB_HIDE, {}).catch(() => undefined);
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
 * @template {string|boolean|number|null} T
 * @param {{ label: string, hint?: string, value: T, options: { value: T, label: string }[],
 *   onChange: (v: T) => void|boolean|Promise<void|boolean> }} o A change handler that answers
 *   `false` (or a promise of `false`) puts the previous choice back.
 */
function segmentedRow(o) {
  const id = uid();
  let current = o.value;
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
  let busy = false;
  /** @param {boolean} on */
  const lock = (on) => {
    busy = on;
    for (const button of buttons) button.disabled = on;
    group.setAttribute('aria-busy', String(on));
  };
  /** @param {number} index */
  function choose(index) {
    const value = o.options[index]?.value;
    // A change that is still being checked or saved (the question, the request) is finished first,
    // so a second click cannot start another one and leave the radios out of step with the server.
    if (value === undefined || busy) return;
    const previous = current;
    current = value;
    sync(value);
    const settle = (/** @type {boolean} */ keep) => {
      if (!keep) current = previous;
      sync(current);
    };
    let result;
    try {
      result = o.onChange(value);
    } catch {
      settle(false);
      return;
    }
    if (!(result instanceof Promise)) {
      settle(result !== false);
      return;
    }
    const hadFocus = group.contains(document.activeElement);
    lock(true);
    void result.then(
      (keep) => keep !== false,
      () => false,
    ).then((keep) => {
      lock(false);
      settle(keep);
      if (hadFocus) buttons.find((x) => x.tabIndex === 0)?.focus();
    });
  }
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step || busy) return;
    event.preventDefault();
    const at = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = (at + step + buttons.length) % buttons.length;
    choose(next);
    buttons[next]?.focus();
  });
  sync(o.value);
  return row({ label: o.label, hint: o.hint, control: group, id });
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
        // Off means off: the all-pages access, and the single sites Check steps was allowed to
        // read. The address of the server stays.
        void (async () => {
          await chrome.permissions.remove(ALL_SITES).catch(() => false);
          try {
            const held = await chrome.permissions.getAll();
            const sites = siteGrantsToRemove(held.origins ?? [], origin);
            if (sites.length > 0) await chrome.permissions.remove({ origins: sites });
          } catch {
            // Chrome keeps what it cannot remove.
          }
          flashSaved();
        })();
      }
    },
  });

  const copyRows = await folderRows({ toggleRow, onSaved: flashSaved });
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
    group('Your copies', copyRows),
    group('Storage', [
      row({
        label: `Videos on this computer use ${formatBytes(used)}.`,
        control: h('button', { type: 'button', class: 'n-btn', onclick: () => openPage(PATHS.library) }, 'Open library'),
      }),
    ]),
  );
  document.body.replaceChildren(root);
  mountLiveRegions();
  // Added when the server answers and has the setting; the page does not wait for it.
  if (origin) void addServerStorage(root);
}

/**
 * "Server storage": remove videos after N days (contracts 10.8). Shown only when the server has
 * the setting; a 0.2 server answers 404 and the group stays out.
 * @param {HTMLElement} root
 */
async function addServerStorage(root) {
  const bytes = formatBytes;
  const api = await getApi().catch(() => null);
  const current = await api?.getSettings().catch(() => null);
  if (!api || !current) return;
  const note = h('p', { class: 'n-hint opt-note', id: 'opt-retention-note', role: 'status' });
  /** @param {import('../shared/types.js').RetentionDays} days */
  const showNote = async (days) => {
    if (days === null) {
      note.textContent = retentionPreviewText(null, null, bytes);
      return;
    }
    note.textContent = '';
    const preview = await api.previewRemoval(days).catch(() => null);
    note.textContent = retentionPreviewText(days, preview, bytes);
  };
  let saved = current.removeMediaAfterDays;
  const choice = segmentedRow({
    label: 'Remove videos after',
    hint: 'Steps, pictures and transcripts always stay. Pin a video in the library to keep it.',
    value: saved,
    options: RETENTION_CHOICES.map((c) => ({ value: c.value, label: c.label })),
    onChange: async (days) => {
      if (days === saved) return;
      if (days !== null) {
        const preview = await api.previewRemoval(days).catch(() => null);
        const yes = await confirmDialog(retentionConfirm(days, preview, bytes));
        if (!yes) return false;
      }
      try {
        await api.setRemoveMediaAfterDays(days);
      } catch {
        announce("Couldn't save. Try again.", { assertive: true });
        note.textContent = "Couldn't save. Try again.";
        return false;
      }
      saved = days;
      flashSaved();
      await showNote(days);
    },
  });
  const section = group('Server storage', [choice, h('div', { class: 'opt-row opt-row-note' }, note)]);
  const after = [...root.querySelectorAll('.opt-group')].find((g) => g.querySelector('.opt-group-title')?.textContent === 'Your server');
  if (after) after.after(section);
  else root.append(section);
  await showNote(saved);
}

void build();
